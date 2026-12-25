// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A [`GithubPulls`] that answers from what a test puts in it, and keeps
//! what it was asked.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_protocol::pulls::{MergeMethod, NewPull, ReviewAsk, ReviewLine};

use super::rest::{
    Again, Branch, CheckRuns, Comment, File, GithubPulls, Pacing, Pull, Repo, RepoSettings, Review,
    Runs, Statuses, Thread, YourRepo,
};
use crate::pulls::source::ReviewOf;
use crate::secrets::{GithubError, UserToken};

/// How many files one page holds, small so tests reach a second page.
pub const FILES_PAGE: usize = 2;

/// A PR by its repository's lowercase "owner/name" and its number.
pub type Number = (String, u64);

/// What the fake answers with, and what it was asked.
#[derive(Default)]
pub struct State {
    /// Each repository's PRs, open or not. The open list is the open ones.
    pub pulls: HashMap<String, Vec<Pull>>,
    /// Each repository's merge settings, all allowed where unset.
    pub settings: HashMap<String, RepoSettings>,
    /// Each repository's branches.
    pub branches: HashMap<String, Vec<String>>,
    /// Check runs by commit.
    pub checks: HashMap<String, CheckRuns>,
    /// Statuses by commit.
    pub statuses: HashMap<String, Statuses>,
    /// Workflow runs by commit.
    pub runs: HashMap<String, Runs>,
    /// Reviews by PR.
    pub reviews: HashMap<Number, Vec<Review>>,
    /// Comments by PR.
    pub comments: HashMap<Number, Vec<Comment>>,
    /// Changed files by PR.
    pub files: HashMap<Number, Vec<File>>,
    /// What [`GithubPulls::pacing`] says.
    pub pacing: Pacing,
    /// What [`GithubPulls::bot`] says.
    pub bot: Option<String>,
    /// Each repository that's a fork.
    pub forks: Vec<String>,
    /// The branches with no commits their base lacks.
    pub level: Vec<String>,
    /// Each PR opened: the repository, what was asked and the login it was
    /// opened as.
    pub opened: Vec<(String, NewPull, String)>,
    /// A PR someone else opens just before the next one asked for.
    pub beaten: Option<Pull>,
    /// Whether the answer to the next PR opened gets lost.
    pub loses_answer: bool,
    /// What opening a PR is refused with, if anything.
    pub open_refused: Option<GithubError>,
    /// While set, every call fails with it.
    pub failing: Option<GithubError>,
    /// Each call, such as "pull owner/repo#12", in order.
    pub calls: Vec<String>,
    /// Each merge: the PR, the method, the login it was made as.
    pub merged: Vec<(Number, MergeMethod, String)>,
    /// Each approval: the PR, the commit, the login it was made as.
    pub approved: Vec<(Number, String, String)>,
    /// Each run or job that ran again.
    pub reran: Vec<Again>,
    /// Each time a PR was set to merge by itself or not: its GraphQL ID,
    /// how, and at which commit.
    pub auto_merges: Vec<(String, Option<MergeMethod>, String)>,
    /// Every PR's threads.
    pub threads: Vec<Thread>,
    /// Each comment: the one it replies to, if any, and what it says.
    pub said: Vec<(Option<u64>, String)>,
    /// Each thread resolved or opened again, by its GraphQL ID.
    pub resolved: Vec<(String, bool)>,
    /// Each review but an approval: what it says, its text and its lines.
    pub reviewed: Vec<(ReviewAsk, String, Vec<ReviewLine>)>,
    /// What anything but reading, merging and opening is refused with, if
    /// anything.
    pub act_refused: Option<GithubError>,
    /// What [`GithubPulls::may_rerun`] says.
    pub may_rerun: Option<bool>,
}

/// The fake.
#[derive(Default)]
pub struct FakePulls {
    state: Mutex<State>,
}

impl FakePulls {
    /// What it answers with and was asked, to change or check.
    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Notes a call, then answers it, or fails while `failing` is set.
    fn answer<'a, T: Send + 'a>(
        &self,
        call: String,
        answer: impl FnOnce(&mut State) -> Result<T, GithubError>,
    ) -> BoxFuture<'a, Result<T, GithubError>> {
        let mut state = self.state();
        state.calls.push(call);
        let result = match state.failing.clone() {
            Some(err) => Err(err),
            None => answer(&mut state),
        };
        Box::pin(async move { result })
    }
}

/// GitHub's answer for something that isn't there.
fn not_found() -> GithubError {
    GithubError::Refused {
        status: 404,
        message: "Not Found".to_owned(),
    }
}

/// The PR `number` in `repo`, to read or change.
fn find<'s>(
    state: &'s mut State,
    repo: &RepoRef,
    number: u64,
) -> Result<&'s mut Pull, GithubError> {
    state
        .pulls
        .get_mut(&repo.key())
        .and_then(|pulls| pulls.iter_mut().find(|pull| pull.number == number))
        .ok_or_else(not_found)
}

impl GithubPulls for FakePulls {
    fn open_list<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Vec<Pull>, GithubError>> {
        self.answer(format!("open_list {repo}"), |state| {
            let pulls = state.pulls.get(&repo.key()).into_iter().flatten();
            Ok(pulls.filter(|pull| pull.state == "open").cloned().collect())
        })
    }

    fn pull<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Pull, GithubError>> {
        self.answer(format!("pull {repo}#{number}"), |state| {
            find(state, repo, number).map(|pull| pull.clone())
        })
    }

    fn doubt(&self, _: &RepoRef, _: u64) {}

    fn settings<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<RepoSettings, GithubError>> {
        self.answer(format!("settings {repo}"), |state| {
            Ok(state.settings.get(&repo.key()).cloned().unwrap_or_default())
        })
    }

    fn branches<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<String>, GithubError>> {
        self.answer(format!("branches {repo}"), |state| {
            Ok(state.branches.get(&repo.key()).cloned().unwrap_or_default())
        })
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<CheckRuns, GithubError>> {
        self.answer(format!("checks {repo}@{sha}"), |state| {
            Ok(state.checks.get(sha).cloned().unwrap_or_default())
        })
    }

    fn statuses<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<Statuses, GithubError>> {
        self.answer(format!("statuses {repo}@{sha}"), |state| {
            Ok(state.statuses.get(sha).cloned().unwrap_or_default())
        })
    }

    fn runs<'a>(
        &'a self,
        repo: &'a RepoRef,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<Runs, GithubError>> {
        self.answer(format!("runs {repo}@{sha}"), |state| {
            Ok(state.runs.get(sha).cloned().unwrap_or_default())
        })
    }

    fn reviews<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Review>, GithubError>> {
        self.answer(format!("reviews {repo}#{number}"), |state| {
            Ok(state
                .reviews
                .get(&(repo.key(), number))
                .cloned()
                .unwrap_or_default())
        })
    }

    fn comments<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Comment>, GithubError>> {
        self.answer(format!("comments {repo}#{number}"), |state| {
            Ok(state
                .comments
                .get(&(repo.key(), number))
                .cloned()
                .unwrap_or_default())
        })
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<File>, bool), GithubError>> {
        self.answer(format!("files {repo}#{number} page {page}"), |state| {
            let files = state
                .files
                .get(&(repo.key(), number))
                .cloned()
                .unwrap_or_default();
            let start = (page.max(1) as usize - 1) * FILES_PAGE;
            let shown = files.iter().skip(start).take(FILES_PAGE).cloned().collect();
            Ok((shown, files.len() > start + FILES_PAGE))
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
        self.answer(format!("merge {repo}#{number}"), |state| {
            let pull = find(state, repo, number)?;
            if pull.head.sha != sha {
                return Err(GithubError::Refused {
                    status: 409,
                    message: "Head branch was modified. Review and try the merge again.".to_owned(),
                });
            }
            pull.state = "closed".to_owned();
            pull.merged_at = Some(pull.updated_at.clone());
            state
                .merged
                .push(((repo.key(), number), method, user.login.clone()));
            Ok(())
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
        self.answer(format!("review {repo}#{number}"), |state| {
            find(state, repo, number)?;
            if let Some(err) = state.act_refused.clone() {
                return Err(err);
            }
            let to = (repo.key(), number);
            if review.verdict == ReviewAsk::Approve {
                let approved = (to, sha.to_owned(), user.login.clone());
                state.approved.push(approved);
            } else {
                let sent = (
                    review.verdict,
                    review.body.to_owned(),
                    review.lines.to_vec(),
                );
                state.reviewed.push(sent);
            }
            Ok(())
        })
    }

    fn threads<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<Thread>, GithubError>> {
        self.answer(format!("threads {repo}#{number}"), |state| {
            Ok(state.threads.clone())
        })
    }

    fn comment<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        reply_to: Option<u64>,
        body: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        self.answer(format!("comment {repo}#{number}"), |state| {
            if let Some(err) = state.act_refused.clone() {
                return Err(err);
            }
            state.said.push((reply_to, body.to_owned()));
            Ok(())
        })
    }

    fn resolve<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        thread: &'a str,
        resolved: bool,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        self.answer(format!("resolve {repo}"), |state| {
            if let Some(err) = state.act_refused.clone() {
                return Err(err);
            }
            state.resolved.push((thread.to_owned(), resolved));
            Ok(())
        })
    }

    fn rerun<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        again: Again,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        self.answer(format!("rerun {repo}"), |state| {
            if let Some(err) = state.act_refused.clone() {
                return Err(err);
            }
            state.reran.push(again);
            Ok(())
        })
    }

    fn auto_merge<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        node: &'a str,
        method: Option<MergeMethod>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), GithubError>> {
        self.answer(format!("auto_merge {repo}"), |state| {
            if let Some(err) = state.act_refused.clone() {
                return Err(err);
            }
            let asked = (node.to_owned(), method, sha.to_owned());
            state.auto_merges.push(asked);
            Ok(())
        })
    }

    fn may_rerun(&self, _: &RepoRef) -> Option<bool> {
        self.state().may_rerun
    }

    fn your_repo<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<YourRepo, GithubError>> {
        self.answer(format!("your_repo {repo}"), |state| {
            Ok(YourRepo {
                fork: state.forks.contains(&repo.key()),
            })
        })
    }

    fn has_branch<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        branch: &'a str,
    ) -> BoxFuture<'a, Result<bool, GithubError>> {
        self.answer(format!("has_branch {repo} {branch}"), |state| {
            let branches = state.branches.get(&repo.key());
            Ok(branches.is_some_and(|all| all.iter().any(|name| name == branch)))
        })
    }

    fn open_from<'a>(
        &'a self,
        _: &'a UserToken,
        repo: &'a RepoRef,
        head: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Pull>, GithubError>> {
        self.answer(format!("open_from {repo} {head}"), |state| {
            let pulls = state.pulls.get(&repo.key()).into_iter().flatten();
            Ok(pulls
                .filter(|pull| pull.state == "open" && pull.head.branch == head)
                .cloned()
                .collect())
        })
    }

    fn open<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        pull: &'a NewPull,
    ) -> BoxFuture<'a, Result<Pull, GithubError>> {
        self.answer(format!("open {repo} {}", pull.head), |state| {
            if let Some(err) = state.open_refused.clone() {
                return Err(err);
            }
            let refused = |message: String| {
                Err(GithubError::Refused {
                    status: 422,
                    message,
                })
            };
            if state.level.contains(&pull.head) {
                let NewPull { base, head, .. } = pull;
                return refused(format!("No commits between {base} and {head}"));
            }
            let beaten = state.beaten.take();
            let pulls = state.pulls.entry(repo.key()).or_default();
            pulls.extend(beaten);
            let taken = pulls.iter().any(|open| {
                open.state == "open"
                    && open
                        .head
                        .repo
                        .as_ref()
                        .is_none_or(|head| head.full_name == repo.path())
                    && open.head.branch == pull.head
                    && open.base.branch == pull.base
            });
            if taken {
                let (owner, head) = (repo.owner(), &pull.head);
                return refused(format!("A pull request already exists for {owner}:{head}."));
            }
            let number = pulls.iter().map(|open| open.number).max().unwrap_or(0) + 1;
            let branch = |name: &str| Branch {
                branch: name.to_owned(),
                sha: "abc".to_owned(),
                repo: Some(Repo {
                    full_name: repo.path().to_owned(),
                }),
            };
            let opened = Pull {
                number,
                title: pull.title.clone(),
                state: "open".to_owned(),
                draft: pull.draft,
                head: branch(&pull.head),
                base: branch(&pull.base),
                body: Some(pull.body.clone()),
                html_url: repo.pull_url(number),
                ..Pull::default()
            };
            pulls.push(opened.clone());
            state
                .opened
                .push((repo.key(), pull.clone(), user.login.clone()));
            if std::mem::take(&mut state.loses_answer) {
                return Err(GithubError::Unreachable("the answer got lost".to_owned()));
            }
            Ok(opened)
        })
    }

    fn pacing(&self, _: &RepoRef) -> Pacing {
        self.state().pacing
    }

    fn bot(&self) -> Option<String> {
        self.state().bot.clone()
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        let call = match number {
            Some(number) => format!("forget {repo}#{number}"),
            None => format!("forget {repo}"),
        };
        self.state().calls.push(call);
    }
}
