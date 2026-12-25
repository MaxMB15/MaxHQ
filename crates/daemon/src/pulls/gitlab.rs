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
    AutoMerge, CheckRerun, CheckState, ChecksState, MergeMethod, Mergeable, NewPull, PullCheck,
    PullComment, PullDetail, PullFile, PullFileStatus, PullKey, PullReview, PullSide, PullSnapshot,
    PullSpot, PullState, PullSummary, PullThread, ReviewAsk, ReviewLine, ReviewState,
    ReviewVerdict,
};
use maxhq_protocol::time::Timestamp;
use reqwest::Method;
use serde_json::{json, Value};

use super::github::read::checks_state;
use super::github::{
    MOVED_APPROVE, MOVED_MERGE, MOVED_RERUN, MOVED_REVIEW, NOTHING_FAILED, NOT_OPEN, NO_THREAD,
};
use super::open::{self, encoded, sent_title, Found, Opened, Opening};
use super::source::{Branches, Listed, PullSource, ReadPull, ReviewOf};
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
/// Why jobs GitLab wouldn't run again didn't.
const NO_RIGHTS_RERUN: &str =
    "You need the Developer role or more on this project to run its jobs again.";
/// Why GitLab won't merge an MR by itself.
const NO_AUTO_MERGE: &str = "GitLab won't set this MR to merge by itself. Its pipeline may have nothing left to run, or it may be a draft.";
/// Why an approval GitLab turned down didn't happen.
const NO_APPROVE: &str = "GitLab didn't let you approve this MR. You may have approved it already, or the project doesn't let you.";

/// Why GitLab turned down a comment, a thread's end or a review.
const NO_RESOLVE: &str = "You need the Developer role or more on this project, or to have opened the MR, to resolve its threads.";
const NOT_A_REVIEWER: &str = "GitLab takes a request for changes only from a reviewer of the MR. Add yourself as one there first.";
const NO_REQUESTS: &str = "This GitLab is too old to ask for changes from here. Ask on its page.";
const LINE_GONE: &str = "One of the lines you commented on isn't in the MR's diff anymore. Reload its files, then send your review again.";

/// Asks for changes on an MR.
const REQUEST_CHANGES: &str = "mutation($path: ID!, $iid: String!) { mergeRequestRequestChanges(input: {projectPath: $path, iid: $iid}) { errors } }";
/// The most pages of a diff read to place a review's comments.
const PLACED_PAGES: u32 = 20;

/// The open MRs of a project, newest change first.
const LIST: &str = "query($path: ID!) { project(fullPath: $path) { mergeRequests(state: opened, sort: UPDATED_DESC, first: 50) { nodes { iid title draft webUrl updatedAt sourceBranch targetBranch diffHeadSha author { username } sourceProject { fullPath } detailedMergeStatus approved approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } } headPipeline { status } diffStatsSummary { additions deletions } } } } }";

/// One MR, with its pipeline's jobs.
const ONE: &str = "query($path: ID!, $iid: String!) { project(fullPath: $path) { mergeRequest(iid: $iid) { iid title state draft webUrl updatedAt mergedAt sourceBranch targetBranch diffHeadSha description author { username } sourceProject { fullPath } detailedMergeStatus approved approvedBy { nodes { username } } reviewers { nodes { username mergeRequestInteraction { reviewState } } } diffStatsSummary { additions deletions } autoMergeEnabled availableAutoMergeStrategies squashOnMerge mergeUser { username } headPipeline { id status jobs(first: 100) { nodes { id name status allowFailure webPath } } } } } }";

/// Where a GitLab's merge requests are read from, and where what you do to
/// one goes. The replies keep GitLab's shapes, so what reads GitLab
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

    /// The GraphQL `mutation` on the repository's host with `variables`, as
    /// `user`. The reply is its data.
    fn mutate<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        mutation: &'static str,
        variables: Value,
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

    /// An MR's comments, oldest first, each with its thread, without
    /// GitLab's own.
    async fn discussions(
        &self,
        repo: &RepoRef,
        number: u64,
        url: &str,
    ) -> Result<Vec<PullComment>, GitlabError> {
        let path = format!(
            "/projects/{}/merge_requests/{number}/discussions?per_page={NOTES_PAGE}",
            project_id(repo)
        );
        let found = self.0.get(repo, path, DETAIL_FRESH).await?;
        let mut said: Vec<PullComment> = list(&found)
            .iter()
            .flat_map(|one| thread(one, url))
            .collect();
        said.sort_by_key(|comment| comment.at);
        Ok(said)
    }

    /// `method` on what `path` names under MR `number`, as `user`.
    async fn on_mr(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        method: Method,
        path: &str,
        body: Value,
    ) -> Result<Value, GitlabError> {
        let path = format!(
            "/projects/{}/merge_requests/{number}{path}",
            project_id(repo)
        );
        self.0.send(user, repo, method, path, body).await
    }

    /// Where each of `lines` sits in the MR's diff, as GitLab names a place.
    async fn places(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        lines: &[ReviewLine],
    ) -> Result<Vec<Value>, ForgeError> {
        if lines.is_empty() {
            return Ok(Vec::new());
        }
        let mr = self
            .on_mr(user, repo, number, Method::GET, "", Value::Null)
            .await?;
        let mut files: Vec<Value> = Vec::new();
        for page in 1..=PLACED_PAGES {
            let path = diffs_path(repo, number, page);
            let read = self.0.get(repo, path, DETAIL_FRESH).await?;
            files.extend(list(&read).iter().cloned());
            let found = |line: &ReviewLine| files.iter().any(|file| is_file(file, &line.path));
            if list(&read).len() < FILES_PAGE || lines.iter().all(found) {
                break;
            }
        }
        let place = |line: &ReviewLine| {
            let file = files.iter().find(|file| is_file(file, &line.path))?;
            let (old, new) = line_numbers(file["diff"].as_str()?, line.end)?;
            let mut place = json!({
                "position_type": "text",
                "base_sha": mr["diff_refs"]["base_sha"],
                "start_sha": mr["diff_refs"]["start_sha"],
                "head_sha": mr["diff_refs"]["head_sha"],
                "old_path": file["old_path"],
                "new_path": file["new_path"],
            });
            if let Some(old) = old {
                place["old_line"] = json!(old);
            }
            if let Some(new) = new {
                place["new_line"] = json!(new);
            }
            Some(place)
        };
        lines
            .iter()
            .map(|line| place(line).ok_or_else(|| said(LINE_GONE)))
            .collect()
    }

    /// Writes `notes` as drafts only you see, and gives their IDs. Where
    /// GitLab refuses one, the ones before it go again.
    async fn draft(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        notes: Vec<Value>,
    ) -> Result<Vec<u64>, ForgeError> {
        let mut drafts = Vec::new();
        for note in notes {
            let made = self
                .on_mr(user, repo, number, Method::POST, "/draft_notes", note)
                .await
                .and_then(|draft| draft["id"].as_u64().ok_or(GitlabError::BadReply));
            match made {
                Ok(id) => drafts.push(id),
                Err(err) => {
                    self.drop_drafts(user, repo, number, &drafts).await;
                    return Err(err.into());
                }
            }
        }
        Ok(drafts)
    }

    /// Takes back drafts nobody saw. One that stays is yours to delete on
    /// GitLab.
    async fn drop_drafts(&self, user: &UserToken, repo: &RepoRef, number: u64, drafts: &[u64]) {
        for id in drafts {
            let path = format!("/draft_notes/{id}");
            let _ = self
                .on_mr(user, repo, number, Method::DELETE, &path, Value::Null)
                .await;
        }
    }

    /// Says what a review says of the MR itself.
    async fn give_verdict(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        verdict: ReviewAsk,
        sha: &str,
    ) -> Result<(), ForgeError> {
        match verdict {
            ReviewAsk::Comment => Ok(()),
            ReviewAsk::Approve => {
                let body = json!({ "sha": sha });
                match self
                    .on_mr(user, repo, number, Method::POST, "/approve", body)
                    .await
                {
                    Err(GitlabError::Refused { status: 409, .. }) => Err(said(MOVED_APPROVE)),
                    Err(GitlabError::Refused {
                        status: 401 | 403, ..
                    }) => Err(said(NO_APPROVE)),
                    done => Ok(done.map(drop)?),
                }
            }
            ReviewAsk::RequestChanges => {
                let variables = json!({ "path": repo.path(), "iid": number.to_string() });
                let asked = self.0.mutate(user, repo, REQUEST_CHANGES, variables).await;
                let reply = match asked {
                    Err(GitlabError::Refused { message, .. })
                        if message.contains("doesn't exist") =>
                    {
                        return Err(said(NO_REQUESTS));
                    }
                    asked => asked?,
                };
                match reply["mergeRequestRequestChanges"]["errors"][0].as_str() {
                    Some(why) if why.contains("eviewer") => Err(said(NOT_A_REVIEWER)),
                    Some(why) => Err(said(&format!("GitLab refused: {why}"))),
                    None => Ok(()),
                }
            }
        }
    }

    /// Merges an MR as `body` asks, now or once its pipeline passes.
    /// `cant` is why GitLab wouldn't take it as it is.
    async fn merge_with(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
        body: Value,
        cant: &str,
    ) -> Result<(), ForgeError> {
        let path = format!(
            "/projects/{}/merge_requests/{number}/merge",
            project_id(repo)
        );
        match self.0.send(user, repo, Method::PUT, path, body).await {
            Ok(_) => Ok(()),
            Err(GitlabError::Refused { status: 409, .. }) => Err(said(MOVED_MERGE)),
            Err(GitlabError::Refused {
                status: 401 | 403, ..
            }) => Err(said(NO_RIGHTS_MERGE)),
            Err(GitlabError::Refused { status: 405, .. }) => Err(said(cant)),
            Err(GitlabError::Refused { status: 406, .. }) => Err(said(CONFLICTS)),
            Err(err) => Err(err.into()),
        }
    }

    /// Has GitLab no longer merge an MR by itself.
    async fn keep_unmerged(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        number: u64,
    ) -> Result<(), ForgeError> {
        let path = format!(
            "/projects/{}/merge_requests/{number}/cancel_merge_when_pipeline_succeeds",
            project_id(repo)
        );
        match self
            .0
            .send(user, repo, Method::POST, path, Value::Null)
            .await
        {
            // GitLab says it couldn't in a reply that reads as a success.
            Ok(reply) if reply["status"] == "error" => {
                let message = reply["message"].as_str().unwrap_or("no reason given");
                Err(said(&format!("GitLab refused: {message}")))
            }
            Err(GitlabError::Refused {
                status: 401 | 403, ..
            }) => Err(said(NO_RIGHTS_MERGE)),
            done => Ok(done.map(drop)?),
        }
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
                auto_merge: auto_merge(&node),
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
        Box::pin(async move {
            Ok(self
                .discussions(repo, number, &repo.pull_url(number))
                .await?)
        })
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>> {
        Box::pin(async move {
            let path = diffs_path(repo, number, page.max(1));
            let diffs = self.0.get(repo, path, DETAIL_FRESH).await?;
            let diffs = list(&diffs);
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
            let body = json!({ "sha": sha, "squash": squash(method)? });
            self.merge_with(user, repo, number, body, NOT_MERGEABLE)
                .await
        })
    }

    fn comment<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        thread: Option<&'a str>,
        body: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let path = match thread {
                Some(thread) => format!("{}/notes", thread_path(thread)?),
                None => "/notes".to_owned(),
            };
            let body = json!({ "body": body });
            match self
                .on_mr(user, repo, number, Method::POST, &path, body)
                .await
            {
                Err(GitlabError::Refused { status: 404, .. }) if thread.is_some() => {
                    Err(said(NO_THREAD))
                }
                done => Ok(done.map(drop)?),
            }
        })
    }

    fn resolve<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        thread: &'a str,
        resolved: bool,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let path = thread_path(thread)?;
            let body = json!({ "resolved": resolved });
            match self
                .on_mr(user, repo, number, Method::PUT, &path, body)
                .await
            {
                Err(GitlabError::Refused { status: 404, .. }) => Err(said(NO_THREAD)),
                Err(GitlabError::Refused {
                    status: 401 | 403, ..
                }) => Err(said(NO_RESOLVE)),
                done => Ok(done.map(drop)?),
            }
        })
    }

    fn review<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        review: ReviewOf<'a>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let node = self.one(repo, number, Duration::ZERO).await?;
            if state(&node) != PullState::Open {
                return Err(said(NOT_OPEN));
            }
            if node["diffHeadSha"].as_str() != Some(sha) {
                return Err(said(match review.verdict {
                    ReviewAsk::Approve => MOVED_APPROVE,
                    _ => MOVED_REVIEW,
                }));
            }
            // GitLab has no one request for all of it. So each comment is a
            // draft first, which only you see, then comes the verdict, and
            // only then the comments go out. A refusal on the way leaves
            // nothing behind.
            let places = self.places(user, repo, number, review.lines).await?;
            let mut notes: Vec<Value> = review
                .lines
                .iter()
                .zip(places)
                .map(|(line, place)| json!({ "note": line.body, "position": place }))
                .collect();
            if !review.body.trim().is_empty() {
                notes.push(json!({ "note": review.body }));
            }
            let drafts = self.draft(user, repo, number, notes).await?;
            if let Err(err) = self
                .give_verdict(user, repo, number, review.verdict, sha)
                .await
            {
                self.drop_drafts(user, repo, number, &drafts).await;
                return Err(err);
            }
            for id in drafts {
                let path = format!("/draft_notes/{id}/publish");
                self.on_mr(user, repo, number, Method::PUT, &path, Value::Null)
                    .await?;
            }
            Ok(())
        })
    }

    fn rerun<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        check: Option<&'a str>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let node = self.one(repo, number, Duration::ZERO).await?;
            if node["diffHeadSha"].as_str() != Some(sha) {
                return Err(said(MOVED_RERUN));
            }
            let (_, checks) = checks(repo, &node);
            let mut failed = checks.iter().filter_map(|check| match &check.rerun {
                Some(CheckRerun::Ready { id }) => Some(id.as_str()),
                _ => None,
            });
            let retried = match check {
                Some(one) => failed.find(|id| *id == one).map(str::to_owned),
                // GitLab runs a pipeline's failed jobs again in one go.
                None => failed
                    .next()
                    .and_then(|_| last_number(&node["headPipeline"]["id"]))
                    .map(|id| format!("pipelines/{id}")),
            };
            let Some(retried) = retried else {
                return Err(said(NOTHING_FAILED));
            };
            let path = format!("/projects/{}/{retried}/retry", project_id(repo));
            match self
                .0
                .send(user, repo, Method::POST, path, Value::Null)
                .await
            {
                Err(GitlabError::Refused {
                    status: 401 | 403, ..
                }) => Err(said(NO_RIGHTS_RERUN)),
                done => Ok(done.map(drop)?),
            }
        })
    }

    fn auto_merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: Option<MergeMethod>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        Box::pin(async move {
            let Some(method) = method else {
                return self.keep_unmerged(user, repo, number).await;
            };
            let body = json!({
                "sha": sha,
                "squash": squash(method)?,
                "auto_merge": true,
                // What a GitLab before 17.11 calls it.
                "merge_when_pipeline_succeeds": true,
            });
            self.merge_with(user, repo, number, body, NO_AUTO_MERGE)
                .await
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

/// Whether GitLab squashes for `method`, or why it can't merge that way.
fn squash(method: MergeMethod) -> Result<bool, ForgeError> {
    match method {
        MergeMethod::Merge => Ok(false),
        MergeMethod::Squash => Ok(true),
        MergeMethod::Rebase => Err(said(NO_REBASE)),
    }
}

/// The number a global ID ends in, such as 46 of
/// "gid://gitlab/Ci::Pipeline/46", which REST names it by.
fn last_number(id: &Value) -> Option<u64> {
    id.as_str()?.rsplit('/').next()?.parse().ok()
}

/// Whether an open MR merges by itself, and whether GitLab offers that.
fn auto_merge(node: &Value) -> Option<AutoMerge> {
    if state(node) != PullState::Open {
        return None;
    }
    // One GitLab can't say it of has neither.
    let on = node["autoMergeEnabled"].as_bool()?;
    if on {
        return Some(AutoMerge::On {
            method: node["squashOnMerge"].as_bool().map(|squash| {
                if squash {
                    MergeMethod::Squash
                } else {
                    MergeMethod::Merge
                }
            }),
            by: node["mergeUser"]["username"].as_str().map(str::to_owned),
        });
    }
    let offered = node["availableAutoMergeStrategies"]
        .as_array()
        .is_some_and(|strategies| !strategies.is_empty());
    Some(if offered {
        AutoMerge::Off
    } else {
        AutoMerge::NothingToWaitFor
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

/// What a REST list holds.
fn list(reply: &Value) -> &[Value] {
    reply.as_array().map(Vec::as_slice).unwrap_or_default()
}

/// One page of the files an MR changes.
fn diffs_path(repo: &RepoRef, number: u64, page: u32) -> String {
    format!(
        "/projects/{}/merge_requests/{number}/diffs?page={page}&per_page={FILES_PAGE}",
        project_id(repo)
    )
}

/// Whether a changed file is at `path`, which one that's gone had before.
fn is_file(file: &Value, path: &str) -> bool {
    file["new_path"] == path || file["old_path"] == path
}

/// Where a thread is under its MR. GitLab's IDs are hex, and nothing else
/// goes in a path.
fn thread_path(id: &str) -> Result<String, ForgeError> {
    if id.is_empty() || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(said(NO_THREAD));
    }
    Ok(format!("/discussions/{id}"))
}

/// The numbers the line at `spot` has in the file before and after, as
/// GitLab names a line of a diff: a line that's in both by both.
fn line_numbers(patch: &str, spot: PullSpot) -> Option<(Option<u32>, Option<u32>)> {
    let start = |part: &str| part.split([',', ' ']).next()?.parse::<u32>().ok();
    let mut at: Option<(u32, u32)> = None;
    for text in patch.lines() {
        if let Some(hunk) = text.strip_prefix("@@ -") {
            let (before, after) = hunk.split_once(" +")?;
            at = Some((start(before)?, start(after)?));
            continue;
        }
        let Some((old, new)) = at.as_mut() else {
            continue;
        };
        let here = match text.as_bytes().first() {
            Some(b'\\') => continue,
            Some(b'+') => (None, Some(*new)),
            Some(b'-') => (Some(*old), None),
            _ => (Some(*old), Some(*new)),
        };
        let found = match spot.side {
            PullSide::Old => here.0,
            PullSide::New => here.1,
        };
        if found == Some(spot.line) {
            return Some(here);
        }
        *old += u32::from(here.0.is_some());
        *new += u32::from(here.1.is_some());
    }
    None
}

/// The comments of a thread, each with the thread, without GitLab's own
/// notes. It's resolved once every comment that can be is.
fn thread(discussion: &Value, url: &str) -> Vec<PullComment> {
    let notes = list(&discussion["notes"]);
    let mut resolvable = notes
        .iter()
        .filter(|note| note["resolvable"] == true)
        .peekable();
    let resolved = resolvable
        .peek()
        .is_some()
        .then(|| resolvable.all(|note| note["resolved"] == true));
    let id = discussion["id"].as_str();
    notes
        .iter()
        .filter(|note| note["system"] != true)
        .filter_map(|note| comment(note, url))
        .map(|comment| PullComment {
            thread: id.map(|id| PullThread {
                id: id.to_owned(),
                resolved,
            }),
            ..comment
        })
        .collect()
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
        .map(|job| {
            let state = job_state(job);
            PullCheck {
                name: job["name"].as_str().unwrap_or("job").to_owned(),
                state,
                url: job["webPath"].as_str().map(|path| page(repo, path)),
                rerun: last_number(&job["id"])
                    .filter(|_| state == CheckState::Failing)
                    .map(|id| CheckRerun::Ready {
                        id: format!("jobs/{id}"),
                    }),
            }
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
        thread: None,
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
