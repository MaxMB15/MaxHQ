// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's merge requests as PRs. [`Gitlab`] is GitLab's [`PullSource`]:
//! it asks a [`GitlabReads`], which is this device's secrets with their
//! cache or a fake in a test, and turns GitLab's replies into the same
//! snapshots, checks and remarks GitHub's give. An MR's number is its
//! number in its project, as `!12` names it.
//!
//! One GraphQL query reads a project's open MRs with their pipeline,
//! approvals, merge status and reviewers, and another reads one MR with
//! its pipeline's jobs, so a watch costs one request where nothing was
//! said. Each job is a check of its own, so an agent hears which one
//! failed. Notes, changed files, branches, merging and approving go
//! through REST.

use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::pulls::{
    CheckState, ChecksState, MergeMethod, Mergeable, NewPull, PullCheck, PullComment, PullDetail,
    PullFile, PullFileStatus, PullKey, PullReview, PullSnapshot, PullState, PullSummary,
    ReviewState, ReviewVerdict,
};
use maxhq_protocol::time::Timestamp;
use reqwest::Method;
use serde_json::{json, Value};

use super::github::read::checks_state;
use super::github::{MOVED_APPROVE, MOVED_MERGE, NOT_OPEN};
use super::open::{self, encoded, sent_title, Found, Opened, Opening};
use super::source::{Branches, Listed, PullSource, ReadPull};
use crate::forge::{gitlab_open, ForgeError};
use crate::observe::claude::time::parse_iso8601;
use crate::secrets::{GitlabError, UserToken};

#[cfg(test)]
mod tests;

/// How long the open list is used without asking.
const LIST_FRESH: Duration = Duration::from_secs(30);
/// How long one MR is.
const ONE_FRESH: Duration = Duration::from_secs(15);
/// How long notes, files and branches are.
const DETAIL_FRESH: Duration = Duration::from_secs(60);
/// How long the project's settings are.
const PROJECT_FRESH: Duration = Duration::from_secs(10 * 60);
/// Changed files a page.
const FILES_PAGE: usize = 30;
/// Notes a page.
const NOTES_PAGE: usize = 100;

/// Why a merge GitLab turned down didn't happen.
const NO_RIGHTS_MERGE: &str = "You need the Developer role or more on this project to merge.";
const NOT_MERGEABLE: &str = "GitLab won't merge this MR as it is. It may be a draft, wait on approvals or a pipeline, or have threads to resolve.";
const CONFLICTS: &str = "This MR conflicts with its target branch.";
const NO_REBASE: &str = "GitLab merges here with Merge or Squash only.";
/// Why an approval GitLab turned down didn't happen.
const NO_APPROVE: &str = "GitLab didn't let you approve this MR. You may have approved it already, or the project doesn't let you.";

/// The open MRs of a project, newest change first.
const LIST: &str = "query($path: ID!) { project(fullPath: $path) { mergeRequests(state: opened, sort: UPDATED_DESC, first: 50) { nodes { iid title draft webUrl updatedAt sourceBranch targetBranch diffHeadSha author { username } sourceProject { fullPath } detailedMergeStatus approved approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } } headPipeline { status } diffStatsSummary { additions deletions } } } } }";

/// One MR, with its pipeline's jobs.
const ONE: &str = "query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { iid title state draft webUrl updatedAt mergedAt sourceBranch targetBranch diffHeadSha description author { username } sourceProject { fullPath } detailedMergeStatus approved approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } } diffStatsSummary { additions deletions } headPipeline { status jobs(first: 100) { nodes { name status allowFailure webPath } } } } } }";

/// Where a GitLab's merge requests are read from, and where a merge or an
/// approval goes. The replies keep GitLab's shapes, so what reads GitLab
/// only fetches and caches.
pub trait GitlabReads: Send + Sync {
    /// `GET path` under the REST API on the repository's host, through a
    /// cache that keeps the reply for `fresh`.
    fn get<'a>(
        &'a self,
        repo: &'a RepoRef,
        path: String,
        fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>>;

    /// The GraphQL `query` named `name` on the repository's host, with
    /// string `variables`, through the cache. The reply is its data.
    fn query<'a>(
        &'a self,
        repo: &'a RepoRef,
        name: &'static str,
        query: &'static str,
        variables: Vec<(&'static str, String)>,
        fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>>;

    /// `method path` under the REST API with `body`, as `user`.
    fn send<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        method: Method,
        path: String,
        body: Value,
    ) -> BoxFuture<'a, Result<Value, GitlabError>>;

    /// How fast the repository's host may be read now.
    fn pacing(&self, repo: &RepoRef) -> Budget;

    /// Drops what's cached for the repository's list and, given a number,
    /// for that MR.
    fn forget(&self, repo: &RepoRef, number: Option<u64>);
}

/// A project's ID in a REST path: its full path, URL-encoded.
pub fn project_id(repo: &RepoRef) -> String {
    encoded(repo.path())
}

/// GitLab's merge requests, read through `S`.
pub struct Gitlab<S>(pub S);

impl<S> Gitlab<S>
where
    S: std::ops::Deref + Send + Sync,
    S::Target: GitlabReads,
{
    /// The project's open MRs.
    async fn open(&self, repo: &RepoRef) -> Result<Vec<Value>, GitlabError> {
        let variables = vec![("path", repo.path().to_owned())];
        let data = self
            .0
            .query(repo, "list", LIST, variables, LIST_FRESH)
            .await?;
        let project = &data["project"];
        if project.is_null() {
            return Err(not_found());
        }
        Ok(nodes(&project["mergeRequests"]).to_vec())
    }

    /// One MR, read again after `fresh` at most.
    async fn one(
        &self,
        repo: &RepoRef,
        number: u64,
        fresh: Duration,
    ) -> Result<Value, GitlabError> {
        let variables = vec![
            ("path", repo.path().to_owned()),
            ("iid", number.to_string()),
        ];
        let data = self.0.query(repo, "mr", ONE, variables, fresh).await?;
        let merge_request = &data["project"]["mergeRequest"];
        if merge_request.is_null() {
            return Err(not_found());
        }
        Ok(merge_request.clone())
    }

    /// An MR's notes, oldest first, without GitLab's own.
    async fn notes(
        &self,
        repo: &RepoRef,
        number: u64,
        url: &str,
    ) -> Result<Vec<PullComment>, GitlabError> {
        let path = format!(
            "/projects/{}/merge_requests/{number}/notes?sort=asc&order_by=created_at&per_page={NOTES_PAGE}",
            project_id(repo)
        );
        let notes = self.0.get(repo, path, DETAIL_FRESH).await?;
        Ok(notes
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .filter(|note| note["system"] != json!(true))
            .filter_map(|note| comment(note, url))
            .collect())
    }

    /// The project's settings: its default branch and how it merges.
    async fn project(&self, repo: &RepoRef) -> Result<Arc<Value>, GitlabError> {
        let path = format!("/projects/{}", project_id(repo));
        self.0.get(repo, path, PROJECT_FRESH).await
    }
}

impl<S> PullSource for Gitlab<S>
where
    S: std::ops::Deref + Send + Sync,
    S::Target: GitlabReads,
{
    fn open_list<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<Listed>, ForgeError>> {
        Box::pin(async move {
            let open = self.open(repo).await?;
            Ok(open.iter().filter_map(|node| listed(repo, node)).collect())
        })
    }

    fn summaries<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<(u64, PullSnapshot)>, ForgeError>> {
        Box::pin(async move {
            let open = self.open(repo).await?;
            Ok(open
                .iter()
                .filter_map(|node| {
                    let number = number_of(node)?;
                    let checks = pipeline_state(&node["headPipeline"]);
                    Some((number, snapshot(node, checks, None)))
                })
                .collect())
        })
    }

    fn read<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        before: Option<&'a PullSnapshot>,
        remarks: bool,
    ) -> BoxFuture<'a, Result<ReadPull, ForgeError>> {
        Box::pin(async move {
            let node = self.one(repo, number, ONE_FRESH).await?;
            let (checks_state, checks) = checks(repo, &node);
            let mut snapshot = snapshot(&node, checks_state, before);
            let url = snapshot
                .url
                .clone()
                .unwrap_or_else(|| repo.pull_url(number));
            let ended = snapshot.state != PullState::Open;
            if ended {
                // An ended MR's checks are as they last were.
                snapshot.checks = before.map_or(ChecksState::None, |before| before.checks);
            }
            let remarks = if remarks && !ended {
                self.notes(repo, number, &url).await?
            } else {
                Vec::new()
            };
            Ok(ReadPull {
                key: key(repo, number),
                url,
                known: members(&node),
                own: vec![snapshot.author.clone()],
                checks: if ended { Vec::new() } else { checks },
                remarks,
                snapshot,
            })
        })
    }

    fn detail<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        seen: Option<&'a PullSnapshot>,
    ) -> BoxFuture<'a, Result<PullDetail, ForgeError>> {
        Box::pin(async move {
            let (node, project) =
                tokio::join!(self.one(repo, number, ONE_FRESH), self.project(repo));
            let node = node?;
            let (state, checks) = checks(repo, &node);
            Ok(PullDetail {
                summary: PullSummary {
                    key: key(repo, number),
                    pull: snapshot(&node, state, seen),
                    agents: Vec::new(),
                },
                body: node["description"]
                    .as_str()
                    .filter(|text| !text.is_empty())
                    .map(str::to_owned),
                checks,
                reviews: reviews(&node),
                // Settings that can't be read offer both, and GitLab
                // refuses the one the project doesn't allow.
                merge_methods: project
                    .map(|project| methods(&project))
                    .unwrap_or_else(|_| vec![MergeMethod::Merge, MergeMethod::Squash]),
            })
        })
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<(ChecksState, Vec<PullCheck>), ForgeError>> {
        Box::pin(async move {
            let node = self.one(repo, number, ONE_FRESH).await?;
            Ok(checks(repo, &node))
        })
    }

    fn conversation<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<PullComment>, ForgeError>> {
        Box::pin(async move { Ok(self.notes(repo, number, &repo.pull_url(number)).await?) })
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/projects/{}/merge_requests/{number}/diffs?page={}&per_page={FILES_PAGE}",
                project_id(repo),
                page.max(1)
            );
            let diffs = self.0.get(repo, path, DETAIL_FRESH).await?;
            let diffs = diffs.as_array().map(Vec::as_slice).unwrap_or_default();
            Ok((diffs.iter().map(file).collect(), diffs.len() >= FILES_PAGE))
        })
    }

    fn branches<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Branches, ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/projects/{}/repository/branches?per_page=100",
                project_id(repo)
            );
            let (branches, project) =
                tokio::join!(self.0.get(repo, path, DETAIL_FRESH), self.project(repo));
            let names = branches?
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
                .iter()
                .filter_map(|branch| branch["name"].as_str().map(str::to_owned))
                .collect();
            let default_branch = project
                .ok()
                .and_then(|project| project["default_branch"].as_str().map(str::to_owned));
            Ok((names, default_branch))
        })
    }

    fn merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: MergeMethod,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let squash = match method {
                MergeMethod::Merge => false,
                MergeMethod::Squash => true,
                MergeMethod::Rebase => return Err(said(NO_REBASE)),
            };
            let path = format!(
                "/projects/{}/merge_requests/{number}/merge",
                project_id(repo)
            );
            let body = json!({ "sha": sha, "squash": squash });
            match self.0.send(user, repo, Method::PUT, path, body).await {
                Ok(_) => Ok(()),
                Err(GitlabError::Refused { status: 409, .. }) => Err(said(MOVED_MERGE)),
                Err(GitlabError::Refused {
                    status: 401 | 403, ..
                }) => Err(said(NO_RIGHTS_MERGE)),
                Err(GitlabError::Refused { status: 405, .. }) => Err(said(NOT_MERGEABLE)),
                Err(GitlabError::Refused { status: 406, .. }) => Err(said(CONFLICTS)),
                Err(err) => Err(err.into()),
            }
        })
    }

    fn approve<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let node = self.one(repo, number, Duration::ZERO).await?;
            if state(&node) != PullState::Open {
                return Err(said(NOT_OPEN));
            }
            if node["diffHeadSha"].as_str() != Some(sha) {
                return Err(said(MOVED_APPROVE));
            }
            let path = format!(
                "/projects/{}/merge_requests/{number}/approve",
                project_id(repo)
            );
            match self
                .0
                .send(user, repo, Method::POST, path, json!({ "sha": sha }))
                .await
            {
                Ok(_) => Ok(()),
                Err(GitlabError::Refused { status: 409, .. }) => Err(said(MOVED_APPROVE)),
                Err(GitlabError::Refused {
                    status: 401 | 403, ..
                }) => Err(said(NO_APPROVE)),
                Err(err) => Err(err.into()),
            }
        })
    }

    fn open<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        pull: &'a NewPull,
    ) -> BoxFuture<'a, Result<Opened, ForgeError>> {
        Box::pin(async move {
            let as_you = AsYou {
                gitlab: &*self.0,
                user,
                repo,
            };
            open::open(&as_you, repo, pull).await
        })
    }

    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            self.one(repo, number, Duration::ZERO)
                .await
                .is_ok_and(|node| state(&node) == PullState::Merged)
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        self.0.pacing(repo)
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        self.0.forget(repo, number);
    }
}

/// Opening an MR on a GitLab as you.
struct AsYou<'s, G: ?Sized> {
    gitlab: &'s G,
    user: &'s UserToken,
    repo: &'s RepoRef,
}

impl<G: GitlabReads + ?Sized> AsYou<'_, G> {
    /// `method` on what `path` names under the project, past the cache.
    async fn ask(&self, method: Method, path: &str, body: Value) -> Result<Value, ForgeError> {
        let path = format!("/projects/{}{path}", project_id(self.repo));
        self.gitlab
            .send(self.user, self.repo, method, path, body)
            .await
            .map_err(gitlab_open)
    }
}

impl<G: GitlabReads + ?Sized> Opening for AsYou<'_, G> {
    fn is_fork(&self) -> BoxFuture<'_, Result<bool, ForgeError>> {
        Box::pin(async move {
            let project = self.ask(Method::GET, "", Value::Null).await?;
            Ok(!project["forked_from_project"].is_null())
        })
    }

    fn has_branch<'a>(&'a self, branch: &'a str) -> BoxFuture<'a, Result<bool, ForgeError>> {
        Box::pin(async move {
            let path = format!("/repository/branches/{}", encoded(branch));
            match self.ask(Method::GET, &path, Value::Null).await {
                Ok(_) => Ok(true),
                Err(ForgeError::Refused { status: 404, .. }) => Ok(false),
                Err(err) => Err(err),
            }
        })
    }

    fn open_from<'a>(&'a self, head: &'a str) -> BoxFuture<'a, Result<Vec<Found>, ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/merge_requests?state=opened&source_branch={}&per_page=100",
                encoded(head)
            );
            let open = self.ask(Method::GET, &path, Value::Null).await?;
            // A fork's MR comes from another project, and its branch may
            // have the same name.
            Ok(open
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default()
                .iter()
                .filter(|mr| mr["source_project_id"] == mr["target_project_id"])
                .filter_map(found)
                .collect())
        })
    }

    fn has_commits<'a>(
        &'a self,
        base: &'a str,
        head: &'a str,
    ) -> BoxFuture<'a, Result<bool, ForgeError>> {
        // GitLab opens an MR with nothing in it, so it's asked first.
        Box::pin(async move {
            let range = encoded(&format!("{base}..{head}"));
            let path = format!("/repository/commits?ref_name={range}&per_page=1");
            let commits = self.ask(Method::GET, &path, Value::Null).await?;
            Ok(commits.as_array().is_none_or(|commits| !commits.is_empty()))
        })
    }

    fn no_commits(&self, _: &ForgeError) -> bool {
        false
    }

    fn create<'a>(&'a self, pull: &'a NewPull) -> BoxFuture<'a, Result<Found, ForgeError>> {
        Box::pin(async move {
            let body = json!({
                "source_branch": pull.head,
                "target_branch": pull.base,
                "title": sent_title(self.repo.forge(), pull),
                "description": pull.body,
            });
            let opened = self.ask(Method::POST, "/merge_requests", body).await?;
            found(&opened).ok_or_else(|| GitlabError::BadReply.into())
        })
    }
}

/// An MR from GitLab's REST API as opening one needs it.
fn found(mr: &Value) -> Option<Found> {
    Some(Found {
        number: mr["iid"].as_u64()?,
        url: mr["web_url"].as_str()?.to_owned(),
        base: mr["target_branch"].as_str()?.to_owned(),
    })
}

/// A refusal in words.
fn said(reason: &str) -> ForgeError {
    ForgeError::Failed(reason.to_owned())
}

/// What GitLab says of something that isn't there.
fn not_found() -> GitlabError {
    GitlabError::Refused {
        status: 404,
        message: "Not found".to_owned(),
    }
}

fn key(repo: &RepoRef, number: u64) -> PullKey {
    maxhq_core::pulls::key_in(repo, number)
}

/// A connection's nodes.
fn nodes(connection: &Value) -> &[Value] {
    connection["nodes"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// An MR's number, from its `iid`.
fn number_of(node: &Value) -> Option<u64> {
    node["iid"]
        .as_str()?
        .parse()
        .ok()
        .filter(|number| *number > 0)
}

/// An enum's value in lower case, as REST spells what GraphQL capitalizes.
fn word(value: &Value) -> Option<String> {
    value.as_str().map(str::to_ascii_lowercase)
}

/// A username, or "ghost" for an account that's gone, as GitLab names it.
fn username(user: &Value) -> String {
    user["username"].as_str().unwrap_or("ghost").to_owned()
}

/// An open MR as the list names it. Its source branch is here when it's in
/// the project itself, not in a fork.
fn listed(repo: &RepoRef, node: &Value) -> Option<Listed> {
    let here = node["sourceProject"]["fullPath"]
        .as_str()
        .is_some_and(|path| path.eq_ignore_ascii_case(repo.path()));
    Some(Listed {
        number: number_of(node)?,
        title: node["title"].as_str().unwrap_or_default().to_owned(),
        author: node["author"]["username"].as_str().map(str::to_owned),
        draft: node["draft"].as_bool().unwrap_or(false),
        updated_at: node["updatedAt"].as_str().unwrap_or_default().to_owned(),
        url: node["webUrl"].as_str().unwrap_or_default().to_owned(),
        head: node["sourceBranch"].as_str().unwrap_or_default().to_owned(),
        base: node["targetBranch"].as_str().unwrap_or_default().to_owned(),
        here,
    })
}

/// Open, closed or merged. A locked MR is open, as GitLab still counts it.
fn state(node: &Value) -> PullState {
    match word(&node["state"]).as_deref() {
        Some("merged") => PullState::Merged,
        Some("closed") => PullState::Closed,
        _ => PullState::Open,
    }
}

/// An MR's snapshot with its checks already worked out. While GitLab works
/// out whether it merges, the last answer for the same commit stands.
fn snapshot(node: &Value, checks: ChecksState, before: Option<&PullSnapshot>) -> PullSnapshot {
    let head_sha = node["diffHeadSha"].as_str().unwrap_or_default().to_owned();
    let state = state(node);
    let earlier = || {
        before
            .filter(|before| before.head_sha == head_sha)
            .map_or(Mergeable::Unknown, |before| before.mergeable)
    };
    let mergeable = match word(&node["detailedMergeStatus"]).as_deref() {
        _ if state != PullState::Open => earlier(),
        Some("conflict" | "need_rebase") => Mergeable::Conflicting,
        None | Some("checking" | "unchecked" | "preparing" | "approvals_syncing") => earlier(),
        Some(_) => Mergeable::Yes,
    };
    let count = |name: &str| {
        node["diffStatsSummary"][name]
            .as_u64()
            .and_then(|count| u32::try_from(count).ok())
            .unwrap_or(0)
    };
    PullSnapshot {
        title: node["title"].as_str().unwrap_or_default().to_owned(),
        state,
        draft: node["draft"].as_bool().unwrap_or(false),
        author: username(&node["author"]),
        head: node["sourceBranch"].as_str().unwrap_or_default().to_owned(),
        base: node["targetBranch"].as_str().unwrap_or_default().to_owned(),
        head_sha,
        checks,
        mergeable,
        review: review_state(node),
        additions: count("additions"),
        deletions: count("deletions"),
        updated_at: time(&node["updatedAt"]).unwrap_or(Timestamp(0)),
        merged_at: time(&node["mergedAt"]),
        url: node["webUrl"].as_str().map(str::to_owned),
    }
}

fn time(value: &Value) -> Option<Timestamp> {
    value.as_str().and_then(parse_iso8601)
}

/// Where an MR's reviews leave it: a reviewer who asked for changes
/// outweighs approvals.
fn review_state(node: &Value) -> ReviewState {
    let asked = nodes(&node["reviewers"]).iter().any(|reviewer| {
        word(&reviewer["mergeRequestInteraction"]["reviewState"]).as_deref()
            == Some("requested_changes")
    });
    if asked {
        ReviewState::ChangesRequested
    } else if node["approved"].as_bool() == Some(true) || !nodes(&node["approvedBy"]).is_empty() {
        ReviewState::Approved
    } else {
        ReviewState::None
    }
}

/// The reviews as the viewer shows them: each approval, and each reviewer
/// who asked for changes or reviewed, at the MR's head.
fn reviews(node: &Value) -> Vec<PullReview> {
    let sha = node["diffHeadSha"].as_str().unwrap_or_default();
    let review = |author: String, verdict| PullReview {
        author,
        verdict,
        commit_sha: sha.to_owned(),
        at: None,
    };
    let mut reviews: Vec<PullReview> = nodes(&node["approvedBy"])
        .iter()
        .map(|user| review(username(user), ReviewVerdict::Approved))
        .collect();
    for reviewer in nodes(&node["reviewers"]) {
        let author = username(reviewer);
        let verdict = match word(&reviewer["mergeRequestInteraction"]["reviewState"]).as_deref() {
            Some("requested_changes") => ReviewVerdict::ChangesRequested,
            Some("reviewed") => ReviewVerdict::Commented,
            Some("approved") => ReviewVerdict::Approved,
            _ => continue,
        };
        if !reviews.iter().any(|seen| seen.author == author) {
            reviews.push(review(author, verdict));
        }
    }
    reviews
}

/// Whose notes on an MR its agent reads as they are: the MR's author and
/// its reviewers and approvers, who are members of the project.
fn members(node: &Value) -> Vec<String> {
    let mut members = vec![username(&node["author"])];
    for user in nodes(&node["reviewers"])
        .iter()
        .chain(nodes(&node["approvedBy"]))
    {
        let name = username(user);
        if !members.contains(&name) {
            members.push(name);
        }
    }
    members
}

/// How a pipeline stands, from its status alone, as the list gives it.
fn pipeline_state(pipeline: &Value) -> ChecksState {
    match word(&pipeline["status"]).as_deref() {
        None => ChecksState::None,
        Some("success") => ChecksState::Passing,
        Some("failed" | "canceled") => ChecksState::Failing,
        Some("skipped") => ChecksState::None,
        Some(_) => ChecksState::Pending,
    }
}

/// How one job stands. A job that may fail counts as skipped when it
/// fails, and so does a manual one nothing waits on; a manual one the
/// pipeline waits on is pending.
fn job_state(job: &Value) -> CheckState {
    let allowed = job["allowFailure"].as_bool().unwrap_or(false);
    match word(&job["status"]).as_deref() {
        Some("success") => CheckState::Passing,
        Some("failed" | "canceled") if allowed => CheckState::Skipped,
        Some("failed" | "canceled") => CheckState::Failing,
        Some("skipped") => CheckState::Skipped,
        Some("manual") if allowed => CheckState::Skipped,
        _ => CheckState::Pending,
    }
}

/// The jobs of an MR's head pipeline, one check each, and how they stand
/// together. A pipeline whose jobs aren't listed stands as its status says.
fn checks(repo: &RepoRef, node: &Value) -> (ChecksState, Vec<PullCheck>) {
    let pipeline = &node["headPipeline"];
    let checks: Vec<PullCheck> = nodes(&pipeline["jobs"])
        .iter()
        .map(|job| PullCheck {
            name: job["name"].as_str().unwrap_or("job").to_owned(),
            state: job_state(job),
            url: job["webPath"].as_str().map(|path| page(repo, path)),
        })
        .collect();
    let state = if checks.is_empty() {
        pipeline_state(pipeline)
    } else {
        checks_state(&checks)
    };
    (state, checks)
}

/// The address of a page whose path GitLab gave, which carries the path a
/// GitLab under one is installed under.
fn page(repo: &RepoRef, path: &str) -> String {
    format!("https://{}{path}", repo.host())
}

/// A note as the conversation shows it, on its line where it's on one.
fn comment(note: &Value, url: &str) -> Option<PullComment> {
    let id = note["id"].as_u64()?;
    let position = &note["position"];
    Some(PullComment {
        id,
        author: username(&note["author"]),
        body: note["body"].as_str().unwrap_or_default().to_owned(),
        at: time(&note["created_at"]).unwrap_or(Timestamp(0)),
        path: position["new_path"].as_str().map(str::to_owned),
        line: position["new_line"]
            .as_u64()
            .and_then(|line| u32::try_from(line).ok()),
        url: format!("{url}#note_{id}"),
    })
}

/// A changed file as the viewer shows it, with its lines counted from its
/// diff.
fn file(diff: &Value) -> PullFile {
    let flag = |name: &str| diff[name].as_bool().unwrap_or(false);
    let status = if flag("new_file") {
        PullFileStatus::Added
    } else if flag("deleted_file") {
        PullFileStatus::Removed
    } else if flag("renamed_file") {
        PullFileStatus::Renamed
    } else {
        PullFileStatus::Modified
    };
    let patch = diff["diff"].as_str().filter(|patch| !patch.is_empty());
    let (mut additions, mut deletions) = (0, 0);
    for line in patch.unwrap_or_default().lines() {
        if line.starts_with('+') && !line.starts_with("+++") {
            additions += 1;
        } else if line.starts_with('-') && !line.starts_with("---") {
            deletions += 1;
        }
    }
    let path = diff["new_path"]
        .as_str()
        .or_else(|| diff["old_path"].as_str())
        .unwrap_or_default();
    PullFile {
        path: path.to_owned(),
        status,
        additions,
        deletions,
        patch: patch.map(str::to_owned),
    }
}

/// How the project lets MRs merge: with a merge commit, squashed, or as it
/// chooses, by its squash setting.
fn methods(project: &Value) -> Vec<MergeMethod> {
    match project["squash_option"].as_str() {
        Some("never") => vec![MergeMethod::Merge],
        Some("always") => vec![MergeMethod::Squash],
        _ => vec![MergeMethod::Merge, MergeMethod::Squash],
    }
}
