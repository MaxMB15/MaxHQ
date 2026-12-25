// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The PR viewer's reads, through the cache, and what you do to a PR, with
//! your own token. Reads go with the repo's installation token, or
//! through `gh` where the device has no App or its App doesn't reach the
//! repo. Each kind of reply is used for its own time without asking,
//! and asked for with its ETag after that.

use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::github_events::is_sha;
use maxhq_protocol::pulls::{MergeMethod, NewPull, PullSide, PullSpot, ReviewAsk, ReviewLine};
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::api::Access;
use super::cache::Reader;
use super::{lock, GithubError, RepoRef, UserToken};
use crate::pulls::github::rest::{
    Again, CheckRuns, Comment, File, GithubPulls, Nodes, Pacing, Pull, RepoSettings, Review, Runs,
    Statuses, Thread, YourRepo,
};
use crate::pulls::open::encoded;
use crate::pulls::source::ReviewOf;
use crate::secrets::Secrets;

/// How long the open list is used without asking.
const LIST_FRESH: Duration = Duration::from_secs(30);
/// How long an open PR is used without asking.
const PULL_FRESH: Duration = Duration::from_secs(60);
/// How long a merged PR is, since it doesn't change.
const MERGED_FRESH: Duration = Duration::from_secs(10 * 60);
/// How long an open PR is while GitHub works out whether it merges.
const MERGEABLE_FRESH: Duration = Duration::from_secs(5);
/// How long the repository's merge settings are.
const SETTINGS_FRESH: Duration = Duration::from_secs(10 * 60);
/// How long the repository's branches are.
const BRANCHES_FRESH: Duration = Duration::from_secs(60);
/// How long checks and statuses are.
const CHECKS_FRESH: Duration = Duration::from_secs(15);
/// How long reviews, comments and files are.
const DETAIL_FRESH: Duration = Duration::from_secs(60);
/// Items per page.
const PAGE: usize = 100;
/// The most files GitHub lists for a PR.
const MAX_FILES: usize = 3_000;

/// How long `pull` is used without asking.
fn pull_fresh(pull: &Value) -> Duration {
    if !pull["merged_at"].is_null() {
        MERGED_FRESH
    } else if pull["state"] == "open" && pull["mergeable"].is_null() {
        MERGEABLE_FRESH
    } else {
        PULL_FRESH
    }
}

/// Has a PR merge by itself, while its head is the one you saw.
const AUTO_MERGE_ON: &str = "mutation($id: ID!, $method: PullRequestMergeMethod!, $sha: GitObjectID!) { enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: $method, expectedHeadOid: $sha}) { clientMutationId } }";

/// Stops that.
const AUTO_MERGE_OFF: &str = "mutation($id: ID!) { disablePullRequestAutoMerge(input: {pullRequestId: $id}) { clientMutationId } }";

/// The threads on a PR's lines.
const THREADS: &str = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewThreads(first: 100) { nodes { id isResolved path line originalLine comments(first: 100) { nodes { databaseId author { login } body createdAt url } } } } } } }";

/// Resolves a thread, or opens it again.
const RESOLVE: &str =
    "mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { clientMutationId } }";
const UNRESOLVE: &str =
    "mutation($id: ID!) { unresolveReviewThread(input: {threadId: $id}) { clientMutationId } }";

/// A line comment as a review sends it: under the last of its lines, and
/// from the first where there's more than one.
fn line_comment(line: &ReviewLine) -> Value {
    let side = |spot: &PullSpot| match spot.side {
        PullSide::Old => "LEFT",
        PullSide::New => "RIGHT",
    };
    let mut comment = json!({
        "path": line.path,
        "body": line.body,
        "line": line.end.line,
        "side": side(&line.end),
    });
    if line.start != line.end {
        comment["start_line"] = json!(line.start.line);
        comment["start_side"] = json!(side(&line.start));
    }
    comment
}

/// The first error in a GraphQL reply, which comes with status 200.
fn graphql_error(reply: &Value) -> Option<GithubError> {
    let error = reply["errors"].as_array()?.first()?;
    let message = error["message"].as_str().unwrap_or("no reason given");
    Some(GithubError::Refused {
        status: if error["type"] == "FORBIDDEN" {
            403
        } else {
            422
        },
        message: message.chars().take(300).collect(),
    })
}

/// A branch in GitHub's list.
#[derive(Deserialize)]
struct Listed {
    name: String,
}

/// A merge method as GitHub's REST API spells it.
fn method_word(method: MergeMethod) -> &'static str {
    match method {
        MergeMethod::Merge => "merge",
        MergeMethod::Squash => "squash",
        MergeMethod::Rebase => "rebase",
    }
}

/// Whether `path` is `under` or something below it.
fn below(path: &str, under: &str) -> bool {
    path.strip_prefix(under)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with(['/', '?']))
}

impl Secrets {
    /// `GET path` on `repo` through the cache, read as `T`.
    async fn pull_read<T: DeserializeOwned>(
        &self,
        repo: &RepoRef,
        path: &str,
        ttl: impl Fn(&Value) -> Duration,
    ) -> Result<T, GithubError> {
        let reader = self.reader(repo).await?;
        let read = self.read(repo, &reader, path, ttl).await;
        let value = match (read, reader) {
            // No App and no `gh` is said as the App's problem, which
            // Settings fixes.
            (Err(GithubError::NoGh | GithubError::GhSignedOut), Reader::Gh(app)) => {
                return Err(app);
            }
            (read, _) => read?,
        };
        T::deserialize(&*value).map_err(|_| GithubError::BadReply)
    }

    /// `method path` with `body`, as you. When GitHub refuses your token
    /// with 401, it's refreshed and the request goes once more.
    async fn as_you(
        &self,
        user: &UserToken,
        method: Method,
        path: &str,
        body: Value,
    ) -> Result<Value, GithubError> {
        let api = &self.inner.github.api;
        let body = &body;
        self.again_if_refused(user.clone(), |user| {
            let method = method.clone();
            async move { api.send(method, path, &user.value, body).await }
        })
        .await
    }

    /// `GET path` as you, past the cache.
    async fn read_as_you<T: DeserializeOwned>(
        &self,
        user: &UserToken,
        path: &str,
    ) -> Result<T, GithubError> {
        let value = self.as_you(user, Method::GET, path, Value::Null).await?;
        T::deserialize(&value).map_err(|_| GithubError::BadReply)
    }
}

impl GithubPulls for Secrets {
    fn open_list<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Vec<Pull>, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!(
                "/repos/{owner}/{name}/pulls?state=open&sort=updated&direction=desc&per_page={PAGE}"
            );
            self.pull_read(repo, &path, |_| LIST_FRESH).await
        })
    }

    fn pull<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Pull, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/pulls/{number}");
            self.pull_read(repo, &path, pull_fresh).await
        })
    }

    fn doubt(&self, repo: &RepoRef, number: u64) {
        let path = format!("/repos/{}/{}/pulls/{number}", repo.owner(), repo.name());
        lock(&self.inner.github.cache_reads).doubt(&path);
    }

    fn settings<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<RepoSettings, GithubError>> {
        Box::pin(async move {
            let path = format!("/repos/{}/{}", repo.owner(), repo.name());
            self.pull_read(repo, &path, |_| SETTINGS_FRESH).await
        })
    }

    fn branches<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<String>, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/branches?per_page={PAGE}");
            let listed: Vec<Listed> = self.pull_read(repo, &path, |_| BRANCHES_FRESH).await?;
            Ok(listed.into_iter().map(|branch| branch.name).collect())
        })
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<CheckRuns, GithubError>> {
        Box::pin(async move {
            if !is_sha(sha) {
                return Err(GithubError::BadReply);
            }
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!(
                "/repos/{owner}/{name}/commits/{sha}/check-runs?filter=latest&per_page={PAGE}"
            );
            self.pull_read(repo, &path, |_| CHECKS_FRESH).await
        })
    }

    fn statuses<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<Statuses, GithubError>> {
        Box::pin(async move {
            if !is_sha(sha) {
                return Err(GithubError::BadReply);
            }
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/commits/{sha}/status?per_page={PAGE}");
            self.pull_read(repo, &path, |_| CHECKS_FRESH).await
        })
    }

    fn runs<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<Runs, GithubError>> {
        Box::pin(async move {
            if !is_sha(sha) {
                return Err(GithubError::BadReply);
            }
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!(
                "/repos/{owner}/{name}/actions/runs?head_sha={sha}&event=pull_request&per_page={PAGE}"
            );
            self.pull_read(repo, &path, |_| CHECKS_FRESH).await
        })
    }

    fn reviews<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Review>, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/pulls/{number}/reviews?per_page={PAGE}");
            self.pull_read(repo, &path, |_| DETAIL_FRESH).await
        })
    }

    fn comments<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Comment>, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/issues/{number}/comments?per_page={PAGE}");
            self.pull_read(repo, &path, |_| DETAIL_FRESH).await
        })
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<File>, bool), GithubError>> {
        Box::pin(async move {
            let page = page.max(1);
            let (owner, name) = (repo.owner(), repo.name());
            let path =
                format!("/repos/{owner}/{name}/pulls/{number}/files?per_page={PAGE}&page={page}");
            let files: Vec<File> = self.pull_read(repo, &path, |_| DETAIL_FRESH).await?;
            let read = usize::try_from(page)
                .unwrap_or(usize::MAX)
                .saturating_mul(PAGE);
            let more = files.len() == PAGE && read < MAX_FILES;
            Ok((files, more))
        })
    }

    fn merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: MergeMethod,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/pulls/{number}/merge");
            let body = json!({ "merge_method": method_word(method), "sha": sha });
            self.as_you(user, Method::PUT, &path, body).await.map(drop)
        })
    }

    fn review<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        review: ReviewOf<'a>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!("/repos/{owner}/{name}/pulls/{number}/reviews");
            let event = match review.verdict {
                ReviewAsk::Comment => "COMMENT",
                ReviewAsk::Approve => "APPROVE",
                ReviewAsk::RequestChanges => "REQUEST_CHANGES",
            };
            let mut body = json!({ "event": event, "commit_id": sha });
            if !review.body.trim().is_empty() {
                body["body"] = json!(review.body);
            }
            if !review.lines.is_empty() {
                body["comments"] = review.lines.iter().map(line_comment).collect();
            }
            self.as_you(user, Method::POST, &path, body).await.map(drop)
        })
    }

    fn threads<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Thread>, GithubError>> {
        Box::pin(async move {
            let token = self.github(&repo.to_string()).await?;
            let asked = json!({
                "query": THREADS,
                "variables": { "owner": repo.owner(), "name": repo.name(), "number": number },
            });
            let api = &self.inner.github.api;
            let reply = api
                .send(Method::POST, "/graphql", &token.value, &asked)
                .await?;
            if let Some(err) = graphql_error(&reply) {
                return Err(err);
            }
            let threads = &reply["data"]["repository"]["pullRequest"]["reviewThreads"];
            Nodes::deserialize(threads)
                .map(|threads| threads.nodes)
                .map_err(|_| GithubError::BadReply)
        })
    }

    fn comment<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        reply_to: Option<u64>,
        body: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            let base = format!("/repos/{}/{}", repo.owner(), repo.name());
            let path = match reply_to {
                Some(comment) => format!("{base}/pulls/{number}/comments/{comment}/replies"),
                None => format!("{base}/issues/{number}/comments"),
            };
            self.as_you(user, Method::POST, &path, json!({ "body": body }))
                .await
                .map(drop)
        })
    }

    fn resolve<'a>(
        &'a self,
        user: &'a UserToken,
        _: &'a RepoRef,
        thread: &'a str,
        resolved: bool,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            let query = if resolved { RESOLVE } else { UNRESOLVE };
            let asked = json!({ "query": query, "variables": { "id": thread } });
            let reply = self.as_you(user, Method::POST, "/graphql", asked).await?;
            graphql_error(&reply).map_or(Ok(()), Err)
        })
    }

    fn rerun<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        again: Again,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            let actions = format!("/repos/{}/{}/actions", repo.owner(), repo.name());
            let path = match again {
                Again::Job(job) => format!("{actions}/jobs/{job}/rerun"),
                Again::FailedOf(run) => format!("{actions}/runs/{run}/rerun-failed-jobs"),
            };
            self.as_you(user, Method::POST, &path, Value::Null)
                .await
                .map(drop)
        })
    }

    fn auto_merge<'a>(
        &'a self,
        user: &'a UserToken,
        _: &'a RepoRef,
        node: &'a str,
        method: Option<MergeMethod>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        Box::pin(async move {
            // Only GitHub's GraphQL API turns it on and off.
            let body = match method {
                Some(method) => json!({
                    "query": AUTO_MERGE_ON,
                    "variables": {
                        "id": node,
                        "method": method_word(method).to_ascii_uppercase(),
                        "sha": sha,
                    },
                }),
                None => json!({ "query": AUTO_MERGE_OFF, "variables": { "id": node } }),
            };
            let reply = self.as_you(user, Method::POST, "/graphql", body).await?;
            graphql_error(&reply).map_or(Ok(()), Err)
        })
    }

    fn may_rerun(&self, repo: &RepoRef) -> Option<bool> {
        let app = self.inner.github.current()?;
        let reach = lock(&app.found).installations.get(&repo.key()).copied()?;
        Some(reach.actions == Some(Access::Write))
    }

    fn your_repo<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<YourRepo, GithubError>> {
        Box::pin(async move {
            let path = format!("/repos/{}/{}", repo.owner(), repo.name());
            self.read_as_you(user, &path).await
        })
    }

    fn has_branch<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        branch: &'a str,
    ) -> BoxFuture<'a, Result<bool, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            // A branch's slashes are the path's own here. `branches/` would
            // follow a rename, and the old name opens no PR.
            let branch = encoded(branch).replace("%2F", "/");
            let path = format!("/repos/{owner}/{name}/git/ref/heads/{branch}");
            match self.as_you(user, Method::GET, &path, Value::Null).await {
                Ok(_) => Ok(true),
                Err(GithubError::Refused { status: 404, .. }) => Ok(false),
                Err(err) => Err(err),
            }
        })
    }

    fn open_from<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        head: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Pull>, GithubError>> {
        Box::pin(async move {
            let (owner, name) = (repo.owner(), repo.name());
            let path = format!(
                "/repos/{owner}/{name}/pulls?state=open&head={}&per_page={PAGE}",
                encoded(&format!("{owner}:{head}"))
            );
            self.read_as_you(user, &path).await
        })
    }

    fn open<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        pull: &'a NewPull,
    ) -> BoxFuture<'a, Result<Pull, GithubError>> {
        Box::pin(async move {
            let path = format!("/repos/{}/{}/pulls", repo.owner(), repo.name());
            let opened = self.as_you(user, Method::POST, &path, json!(pull)).await?;
            Pull::deserialize(&opened).map_err(|_| GithubError::BadReply)
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Pacing {
        let paced = lock(&self.inner.github.pacing)
            .get(&repo.key())
            .copied()
            .unwrap_or_default();
        let now = self.now().0;
        Pacing {
            poll_after: paced.poll_after,
            remaining: paced.remaining,
            limit: paced.limit,
            resets_in: paced
                .reset
                .map(|reset| Duration::from_millis(reset.saturating_mul(1000).saturating_sub(now))),
        }
    }

    fn bot(&self) -> Option<String> {
        let app = self.inner.github.current()?;
        let slug = lock(&app.found).slug.clone()?;
        Some(format!("{slug}[bot]"))
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        let base = format!("/repos/{}/{}", repo.owner(), repo.name()).to_ascii_lowercase();
        let list = format!("{base}/pulls?");
        // Its checks are kept by commit, and one run again reads anew.
        let numbered = number.map(|number| {
            [
                format!("{base}/pulls/{number}"),
                format!("{base}/issues/{number}"),
                format!("{base}/commits"),
                format!("{base}/actions/runs"),
            ]
        });
        lock(&self.inner.github.cache_reads).forget(|path| {
            path.starts_with(&list)
                || numbered
                    .as_ref()
                    .is_some_and(|paths| paths.iter().any(|under| below(path, under)))
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_commit_name_goes_in_a_path() {
        assert!(is_sha("0123abcdef"));
        assert!(!is_sha("../../user"));
        assert!(!is_sha("abc"));
        assert!(!is_sha(""));
    }

    #[test]
    fn below_takes_the_path_and_what_it_holds() {
        assert!(below("/repos/o/n/pulls/1", "/repos/o/n/pulls/1"));
        assert!(below(
            "/repos/o/n/pulls/1/files?page=2",
            "/repos/o/n/pulls/1"
        ));
        assert!(!below("/repos/o/n/pulls/12", "/repos/o/n/pulls/1"));
    }

    #[test]
    fn a_merged_pull_is_kept_longer_and_one_github_is_working_out_shorter() {
        let merged = json!({"state": "closed", "merged_at": "2026-10-31T12:00:00Z"});
        let working = json!({"state": "open", "merged_at": null, "mergeable": null});
        let open = json!({"state": "open", "merged_at": null, "mergeable": true});
        assert_eq!(pull_fresh(&merged), MERGED_FRESH);
        assert_eq!(pull_fresh(&working), MERGEABLE_FRESH);
        assert_eq!(pull_fresh(&open), PULL_FRESH);
    }
}
