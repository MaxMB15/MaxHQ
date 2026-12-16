// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitHub's pull requests in MaxHQ's terms. [`Github`] is GitHub's
//! [`PullSource`]: it asks a [`GithubPulls`], which is this device's
//! secrets with their cache or a fake in a test, and [`read`] turns
//! GitHub's REST replies into snapshots, checks and remarks.

use std::ops::Deref;

use futures::future::BoxFuture;
use futures::stream::{self, StreamExt};
use maxhq_core::forge::RepoRef;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::pulls::{
    ChecksState, MergeMethod, NewPull, PullCheck, PullComment, PullDetail, PullFile,
    PullFileStatus, PullKey, PullReview, PullSnapshot, PullState, PullSummary, ReviewState,
    ReviewVerdict,
};

pub use self::rest::GithubPulls;
use self::rest::{Pacing, Pull, Review};
use super::open::{self, Found, Opened, Opening};
use super::source::{Branches, Listed, PullSource, ReadPull};
use crate::forge::{github_open, ForgeError};
use crate::observe::claude::time::parse_iso8601;
use crate::secrets::{GithubError, UserToken};

#[cfg(test)]
pub mod fake;
pub mod read;
pub mod rest;
#[cfg(test)]
mod tests;

/// How many PRs of a list have their checks and reviews read at once.
const AT_ONCE: usize = 8;

/// Why a merge or an approval of a head you didn't see is refused.
pub const MOVED_MERGE: &str = "The PR changed since you looked. Reload it and merge again.";
pub const MOVED_APPROVE: &str = "The PR changed since you looked. Reload it and approve again.";
/// Why GitHub refused you a merge or an approval.
const NO_WRITE_MERGE: &str = "You need write access on this repository to merge.";
const NO_WRITE_APPROVE: &str = "You need write access on this repository to approve.";
pub const NOT_OPEN: &str = "This PR isn't open anymore.";
pub const YOUR_OWN: &str = "GitHub doesn't let you approve your own PR.";

/// GitHub's pull requests, read through `S`: this device's secrets or a
/// fake, behind any pointer to them.
pub struct Github<S>(pub S);

impl<S> PullSource for Github<S>
where
    S: Deref + Send + Sync,
    S::Target: GithubPulls,
{
    fn open_list<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<Listed>, ForgeError>> {
        Box::pin(async move {
            let pulls = self.0.open_list(repo).await?;
            Ok(pulls.iter().map(|pull| listed(repo, pull)).collect())
        })
    }

    fn summaries<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<(u64, PullSnapshot)>, ForgeError>> {
        Box::pin(async move { Ok(summaries(&*self.0, repo).await?) })
    }

    fn read<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        before: Option<&'a PullSnapshot>,
        remarks: bool,
    ) -> BoxFuture<'a, Result<ReadPull, ForgeError>> {
        Box::pin(async move { Ok(read_pull(&*self.0, repo, number, before, remarks).await?) })
    }

    fn detail<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        seen: Option<&'a PullSnapshot>,
    ) -> BoxFuture<'a, Result<PullDetail, ForgeError>> {
        Box::pin(async move { Ok(detail(&*self.0, repo, number, seen).await?) })
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<(ChecksState, Vec<PullCheck>), ForgeError>> {
        Box::pin(async move {
            let pull = self.0.pull(repo, number).await?;
            Ok(shown_checks(&*self.0, repo, &pull).await)
        })
    }

    fn conversation<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<PullComment>, ForgeError>> {
        Box::pin(async move {
            let (comments, reviews) =
                tokio::join!(self.0.comments(repo, number), self.0.reviews(repo, number));
            Ok(read::conversation(&reviews?, &comments?))
        })
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>> {
        Box::pin(async move {
            let (files, more) = self.0.files(repo, number, page).await?;
            Ok((files.into_iter().map(file).collect(), more))
        })
    }

    fn branches<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Branches, ForgeError>> {
        Box::pin(async move {
            let (branches, settings) = tokio::join!(self.0.branches(repo), self.0.settings(repo));
            let default_branch = settings.ok().and_then(|settings| settings.default_branch);
            Ok((branches?, default_branch))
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
            match self.0.merge(user, repo, number, method, sha).await {
                Ok(()) => Ok(()),
                Err(GithubError::Refused { status: 409, .. }) => Err(said(MOVED_MERGE)),
                Err(GithubError::Refused { status: 403, .. }) => Err(said(NO_WRITE_MERGE)),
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
            let pull = self.0.pull(repo, number).await?;
            if pull.state != "open" || pull.merged_at.is_some() {
                return Err(said(NOT_OPEN));
            }
            if pull.head.sha != sha {
                return Err(said(MOVED_APPROVE));
            }
            let author = pull.user.as_ref().map(|author| author.login.as_str());
            if author.is_some_and(|author| author.eq_ignore_ascii_case(&user.login)) {
                return Err(said(YOUR_OWN));
            }
            match self.0.approve(user, repo, number, sha).await {
                Ok(()) => Ok(()),
                Err(GithubError::Refused { status: 403, .. }) => Err(said(NO_WRITE_APPROVE)),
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
                github: &*self.0,
                user,
                repo,
            };
            open::open(&as_you, repo, pull).await
        })
    }

    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool> {
        Box::pin(async move {
            self.0
                .pull(repo, number)
                .await
                .is_ok_and(|pull| pull.merged_at.is_some())
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        budget(self.0.pacing(repo))
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        self.0.forget(repo, number);
    }
}

/// Opening a PR on GitHub as you.
struct AsYou<'s, G: ?Sized> {
    github: &'s G,
    user: &'s UserToken,
    repo: &'s RepoRef,
}

impl<G: GithubPulls + ?Sized> Opening for AsYou<'_, G> {
    fn is_fork(&self) -> BoxFuture<'_, Result<bool, ForgeError>> {
        Box::pin(async move {
            let repo = self.github.your_repo(self.user, self.repo).await;
            Ok(repo.map_err(github_open)?.fork)
        })
    }

    fn has_branch<'a>(&'a self, branch: &'a str) -> BoxFuture<'a, Result<bool, ForgeError>> {
        Box::pin(async move {
            let found = self.github.has_branch(self.user, self.repo, branch).await;
            found.map_err(github_open)
        })
    }

    fn open_from<'a>(&'a self, head: &'a str) -> BoxFuture<'a, Result<Vec<Found>, ForgeError>> {
        Box::pin(async move {
            let open = self.github.open_from(self.user, self.repo, head).await;
            let open = open.map_err(github_open)?;
            // GitHub finds them by the owner and the branch, and an owner
            // can have a fork of its own repository.
            Ok(open
                .iter()
                .filter(|pull| pull.head.branch == head && listed(self.repo, pull).here)
                .map(found)
                .collect())
        })
    }

    fn has_commits<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
    ) -> BoxFuture<'a, Result<bool, ForgeError>> {
        // GitHub says so itself when it's asked to open one.
        Box::pin(async { Ok(true) })
    }

    fn no_commits(&self, err: &ForgeError) -> bool {
        matches!(err, ForgeError::Refused { status: 422, message } if message.contains("No commits between"))
    }

    fn create<'a>(&'a self, pull: &'a NewPull) -> BoxFuture<'a, Result<Found, ForgeError>> {
        Box::pin(async move {
            let opened = self.github.open(self.user, self.repo, pull).await;
            Ok(found(&opened.map_err(github_open)?))
        })
    }
}

/// A PR as opening one needs it.
fn found(pull: &Pull) -> Found {
    Found {
        number: pull.number,
        url: pull.html_url.clone(),
        base: pull.base.branch.clone(),
    }
}

/// A refusal in words.
fn said(reason: &str) -> ForgeError {
    ForgeError::Failed(reason.to_owned())
}

/// An open PR as the list names it. Its head is here when it's a branch of
/// `repo` itself, not of a fork.
fn listed(repo: &RepoRef, pull: &Pull) -> Listed {
    let here = pull
        .head
        .repo
        .as_ref()
        .and_then(|head| RepoRef::parse(&head.full_name))
        .is_some_and(|head| head == *repo);
    Listed {
        number: pull.number,
        title: pull.title.clone(),
        author: pull.user.as_ref().map(|user| user.login.clone()),
        draft: pull.draft,
        updated_at: pull.updated_at.clone(),
        url: pull.html_url.clone(),
        head: pull.head.branch.clone(),
        base: pull.base.branch.clone(),
        here,
    }
}

/// The repository's open PRs, newest change first, each with its checks
/// and reviews.
async fn summaries<G: GithubPulls + ?Sized>(
    source: &G,
    repo: &RepoRef,
) -> Result<Vec<(u64, PullSnapshot)>, GithubError> {
    let open = source.open_list(repo).await?;
    let rows = stream::iter(open)
        .map(|pull| async move {
            let ((checks, _), reviews) = tokio::join!(
                shown_checks(source, repo, &pull),
                source.reviews(repo, pull.number),
            );
            let review = read::review_state(&reviews.unwrap_or_default());
            (pull.number, read::snapshot(&pull, checks, review, None))
        })
        .buffered(AT_ONCE)
        .collect()
        .await;
    Ok(rows)
}

/// Reads one PR for a watch, with its checks and reviews and, given
/// `remarks`, what was said on it.
async fn read_pull<G: GithubPulls + ?Sized>(
    source: &G,
    repo: &RepoRef,
    number: u64,
    before: Option<&PullSnapshot>,
    remarks: bool,
) -> Result<ReadPull, GithubError> {
    let pull = source.pull(repo, number).await?;
    let (checks, checks_state, review, remarks, known) = if read::state(&pull) == PullState::Open {
        let checks = read::head_checks(source, repo, &pull).await?;
        let checks_state = checks
            .as_deref()
            .map_or(ChecksState::Unknown, read::checks_state);
        let reviews = source.reviews(repo, number).await?;
        let (remarks, known) = if remarks {
            let comments = source.comments(repo, number).await?;
            (
                read::remarks(&reviews, &comments),
                read::known(&reviews, &comments),
            )
        } else {
            (Vec::new(), Vec::new())
        };
        let checks = checks.unwrap_or_default();
        (
            checks,
            checks_state,
            read::review_state(&reviews),
            remarks,
            known,
        )
    } else {
        // An ended PR's checks and reviews are as they last were.
        let checks = before.map_or(ChecksState::None, |before| before.checks);
        let review = before.map_or(ReviewState::None, |before| before.review);
        (Vec::new(), checks, review, Vec::new(), Vec::new())
    };
    let snapshot = read::snapshot(&pull, checks_state, review, before);
    let own = std::iter::once(snapshot.author.clone())
        .chain(source.bot())
        .collect();
    Ok(ReadPull {
        key: key(repo, number),
        url: pull.html_url,
        snapshot,
        checks,
        remarks,
        known,
        own,
    })
}

/// A PR for the viewer, whose snapshot the watcher last read as `seen`.
async fn detail<G: GithubPulls + ?Sized>(
    source: &G,
    repo: &RepoRef,
    number: u64,
    seen: Option<&PullSnapshot>,
) -> Result<PullDetail, GithubError> {
    let pull = source.pull(repo, number).await?;
    let ((state, checks), reviews, settings) = tokio::join!(
        shown_checks(source, repo, &pull),
        source.reviews(repo, number),
        source.settings(repo),
    );
    let reviews = reviews?;
    Ok(PullDetail {
        summary: PullSummary {
            key: key(repo, number),
            pull: read::snapshot(&pull, state, read::review_state(&reviews), seen),
            agents: Vec::new(),
        },
        body: pull.body,
        checks,
        reviews: reviews.iter().filter_map(review).collect(),
        // Settings that can't be read offer every method, and GitHub
        // refuses one the repository doesn't allow.
        merge_methods: settings.unwrap_or_default().methods(),
    })
}

/// The checks on a PR's head and how they stand together, unknown where
/// they couldn't be read.
pub async fn shown_checks<G: GithubPulls + ?Sized>(
    source: &G,
    repo: &RepoRef,
    pull: &Pull,
) -> (ChecksState, Vec<PullCheck>) {
    match read::head_checks(source, repo, pull).await {
        Ok(Some(checks)) => (read::checks_state(&checks), checks),
        _ => (ChecksState::Unknown, Vec::new()),
    }
}

/// A file a PR changes, as the viewer shows it.
fn file(file: rest::File) -> PullFile {
    PullFile {
        status: match file.status.as_str() {
            "added" => PullFileStatus::Added,
            "removed" => PullFileStatus::Removed,
            "renamed" => PullFileStatus::Renamed,
            "copied" => PullFileStatus::Copied,
            "changed" => PullFileStatus::Changed,
            "unchanged" => PullFileStatus::Unchanged,
            _ => PullFileStatus::Modified,
        },
        path: file.filename,
        additions: file.additions,
        deletions: file.deletions,
        patch: file.patch,
    }
}

/// A review as the viewer shows it. A review you haven't sent yet isn't.
fn review(review: &Review) -> Option<PullReview> {
    let verdict = match review.state.as_str() {
        "APPROVED" => ReviewVerdict::Approved,
        "CHANGES_REQUESTED" => ReviewVerdict::ChangesRequested,
        "COMMENTED" => ReviewVerdict::Commented,
        "DISMISSED" => ReviewVerdict::Dismissed,
        _ => return None,
    };
    Some(PullReview {
        author: read::author(review.user.as_ref()),
        verdict,
        commit_sha: review.commit_id.clone().unwrap_or_default(),
        at: review.submitted_at.as_deref().and_then(parse_iso8601),
    })
}

fn key(repo: &RepoRef, number: u64) -> PullKey {
    maxhq_core::pulls::key_in(repo, number)
}

/// What the cadence needs of a repository's pacing. GitHub reads at the
/// cadence's own pace and keeps its own reserve.
fn budget(pacing: Pacing) -> Budget {
    Budget {
        poll_after: pacing.poll_after,
        remaining: pacing.remaining,
        limit: pacing.limit,
        resets_in: pacing.resets_in,
        ..Budget::default()
    }
}
