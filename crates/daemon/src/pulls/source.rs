// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where a repository's pull requests are read from, and where a new one,
//! a merge or anything else you do to one goes. Each forge has its own
//! [`PullSource`], which reads that forge's API and answers in MaxHQ's own
//! terms, and [`Forges`] picks the one for a repository's forge. So the
//! watcher, the app's requests and the agent tools work on a [`RepoRef`] and
//! never name a forge. GitHub's source is [`super::github::Github`], and
//! GitLab's is [`super::gitlab::Gitlab`].

use std::sync::Arc;

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::pulls::cadence::Budget;
use maxhq_core::pulls::watch;
use maxhq_protocol::pulls::{
    ChecksState, MergeMethod, NewPull, PullCheck, PullComment, PullDetail, PullFile, PullKey,
    PullSnapshot, PullState, PullWatch, ReviewAsk, ReviewLine,
};
use maxhq_protocol::time::Timestamp;

use super::github::{Github, GithubPulls};
use super::gitlab::{Gitlab, GitlabReads};
use super::open::Opened;
use crate::forge::{self, ForgeError};
use crate::secrets::UserToken;

/// One forge's pull requests. Reads go through a cache, so asking twice in
/// a row costs at most a request the forge doesn't count.
pub trait PullSource: Send + Sync {
    /// The repository's open PRs, newest change first, one page, as its
    /// list gives them.
    fn open_list<'a>(&'a self, repo: &'a RepoRef)
        -> BoxFuture<'a, Result<Vec<Listed>, ForgeError>>;

    /// The open PRs as the app lists them, by number, each with its checks
    /// and reviews. A list may leave out whether each merges and its line
    /// counts, which the caller fills in from what the watcher read.
    fn summaries<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<(u64, PullSnapshot)>, ForgeError>>;

    /// One PR as a watch reads it. `before` is how it read last, and
    /// `remarks` whether what was said on it is read too.
    fn read<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        before: Option<&'a PullSnapshot>,
        remarks: bool,
    ) -> BoxFuture<'a, Result<ReadPull, ForgeError>>;

    /// One PR for the viewer, whose snapshot the watcher last read as
    /// `seen`. The agents it's linked to are the caller's to fill in.
    fn detail<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        seen: Option<&'a PullSnapshot>,
    ) -> BoxFuture<'a, Result<PullDetail, ForgeError>>;

    /// The checks on a PR's head and how they stand together, unknown
    /// where they couldn't be read.
    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<(ChecksState, Vec<PullCheck>), ForgeError>>;

    /// A PR's conversation: its comments and what its reviews said, oldest
    /// first.
    fn conversation<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<PullComment>, ForgeError>>;

    /// One page of the files a PR changes, from 1, and whether there are
    /// more.
    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>>;

    /// The repository's branches, one page, and its default branch where
    /// that can be read.
    fn branches<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Branches, ForgeError>>;

    /// Merges a PR as `user`, only while its head is still at `sha`. A
    /// refusal says why in words.
    fn merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: MergeMethod,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Runs failed checks on a PR's head again as `user`, only while it's
    /// still at `sha`: the one with ID `check`, or all of them. A refusal
    /// says why in words.
    fn rerun<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        check: Option<&'a str>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Has the forge merge a PR by itself as `user` once what it asks for
    /// is there, only while its head is still at `sha`, or stops that with
    /// no `method`. A refusal says why in words. The forge looks at `sha`
    /// only now: [`super::waits`] sees to what's pushed later.
    fn auto_merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: Option<MergeMethod>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Where a PR's own merge stands, asked anew.
    fn standing<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Standing, ForgeError>>;

    /// Comments on a PR as `user`, in `thread` or in its conversation. A
    /// refusal says why in words.
    fn comment<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        thread: Option<&'a str>,
        body: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Marks a thread on a PR resolved as `user`, or opens it again.
    fn resolve<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        thread: &'a str,
        resolved: bool,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Sends a review of a PR as `user`, once it has checked the PR is
    /// open, still at `sha`, and one the forge lets `user` judge that way. A
    /// refusal says why in words.
    fn review<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        review: ReviewOf<'a>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Opens a PR as `user`, or finds the one that's open for its branch,
    /// as [`super::open::open`] does it. A refusal says why in words.
    fn open<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        pull: &'a NewPull,
    ) -> BoxFuture<'a, Result<Opened, ForgeError>>;

    /// Whether a PR has merged, read again: a merge the forge took can
    /// still wait in a merge queue.
    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool>;

    /// How fast the repository may be read now, as the forge said.
    fn pacing(&self, repo: &RepoRef) -> Budget;

    /// Drops what's cached for the repository's list and, given a number,
    /// for that PR, so the next read asks the forge.
    fn forget(&self, repo: &RepoRef, number: Option<u64>);
}

/// Where a PR that merges by itself stands.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Standing {
    /// Its title.
    pub title: String,
    /// Whether it's open, merged or closed.
    pub state: PullState,
    /// The commit its branch is at.
    pub head_sha: String,
    /// Whether the forge still merges it by itself.
    pub waits: bool,
}

/// A review to send.
#[derive(Clone, Copy, Debug)]
pub struct ReviewOf<'a> {
    /// What it says of the PR.
    pub verdict: ReviewAsk,
    /// Its text, which may be empty.
    pub body: &'a str,
    /// Its comments on lines of the diff.
    pub lines: &'a [ReviewLine],
}

impl ReviewOf<'static> {
    /// An approval that says nothing else, as the Approve button sends.
    pub const APPROVAL: Self = Self {
        verdict: ReviewAsk::Approve,
        body: "",
        lines: &[],
    };
}

/// A repository's branches by name, and its default branch where that can
/// be read.
pub type Branches = (Vec<String>, Option<String>);

/// An open PR as a repository's list gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listed {
    /// Its number.
    pub number: u64,
    /// Its title.
    pub title: String,
    /// Who opened it, none for a deleted account.
    pub author: Option<String>,
    /// Whether it's a draft.
    pub draft: bool,
    /// When it last changed, ISO 8601, as the forge wrote it.
    pub updated_at: String,
    /// Its page.
    pub url: String,
    /// The branch it brings in.
    pub head: String,
    /// The branch it goes into.
    pub base: String,
    /// Whether its head branch is in the repository itself, not in a fork.
    pub here: bool,
}

/// A linked PR, as just read.
#[derive(Clone, Debug, PartialEq)]
pub struct ReadPull {
    /// Which PR.
    pub key: PullKey,
    /// Its page on its forge.
    pub url: String,
    /// How it stands.
    pub snapshot: PullSnapshot,
    /// Each of its checks.
    pub checks: Vec<PullCheck>,
    /// Its remarks, read only while it's watched.
    pub remarks: Vec<PullComment>,
    /// The logins of its remarks with a role on the repository, or that are
    /// bot accounts, whose words its agent reads.
    pub known: Vec<String>,
    /// The logins on the PR's own side, whose remarks don't wake: its
    /// author and the App's bot, which agents comment and review as.
    pub own: Vec<String>,
}

impl ReadPull {
    /// What came of the read for `watch`, whose PR last read as `before`.
    pub fn evaluate(
        &self,
        watch: &PullWatch,
        before: Option<&PullSnapshot>,
        now: Timestamp,
    ) -> watch::Report {
        let own: Vec<&str> = self.own.iter().map(String::as_str).collect();
        watch::evaluate(
            watch,
            before,
            &self.snapshot,
            &self.checks,
            &self.remarks,
            &own,
            now,
        )
    }
}

/// Every forge's pull requests on this device, each read by its own
/// source, picked by the repository's forge. A forge without a source here
/// reads as nothing to read it with.
pub struct Forges {
    github: Arc<dyn PullSource>,
    gitlab: Option<Arc<dyn PullSource>>,
}

/// The pull requests of every forge this device reads, with GitHub's read
/// through `github`.
pub fn forges(github: Arc<dyn GithubPulls>) -> Arc<dyn PullSource> {
    Arc::new(Forges {
        github: Arc::new(Github(github)),
        gitlab: None,
    })
}

/// The pull requests of GitHub, read through `github`, and of the GitLab
/// hosts `gitlab` reads.
pub fn forges_with(
    github: Arc<dyn GithubPulls>,
    gitlab: Arc<dyn GitlabReads>,
) -> Arc<dyn PullSource> {
    Arc::new(Forges {
        github: Arc::new(Github(github)),
        gitlab: Some(Arc::new(Gitlab(gitlab))),
    })
}

/// This device's pull requests on every forge, once its secrets are open.
pub fn here() -> Option<Arc<dyn PullSource>> {
    let github = crate::secrets::github_pulls()?;
    Some(match crate::secrets::gitlab_reads() {
        Some(gitlab) => forges_with(github, gitlab),
        None => forges(github),
    })
}

impl Forges {
    /// The source for the forge `repo` is on, or why there's none.
    fn of(&self, repo: &RepoRef) -> Result<&dyn PullSource, ForgeError> {
        match repo.forge() {
            Forge::Github => Ok(&*self.github),
            Forge::Gitlab => self.gitlab.as_deref().ok_or_else(|| forge::unread(repo)),
        }
    }

    /// `read` from the source for `repo`'s forge, or why there's none.
    fn with<'a, T: Send + 'a>(
        &'a self,
        repo: &'a RepoRef,
        read: impl FnOnce(&'a dyn PullSource) -> BoxFuture<'a, Result<T, ForgeError>>,
    ) -> BoxFuture<'a, Result<T, ForgeError>> {
        match self.of(repo) {
            Ok(source) => read(source),
            Err(err) => Box::pin(async move { Err(err) }),
        }
    }
}

impl PullSource for Forges {
    fn open_list<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<Listed>, ForgeError>> {
        self.with(repo, |source| source.open_list(repo))
    }

    fn summaries<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<(u64, PullSnapshot)>, ForgeError>> {
        self.with(repo, |source| source.summaries(repo))
    }

    fn read<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        before: Option<&'a PullSnapshot>,
        remarks: bool,
    ) -> BoxFuture<'a, Result<ReadPull, ForgeError>> {
        self.with(repo, |source| source.read(repo, number, before, remarks))
    }

    fn detail<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        seen: Option<&'a PullSnapshot>,
    ) -> BoxFuture<'a, Result<PullDetail, ForgeError>> {
        self.with(repo, |source| source.detail(repo, number, seen))
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<(ChecksState, Vec<PullCheck>), ForgeError>> {
        self.with(repo, |source| source.checks(repo, number))
    }

    fn conversation<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<PullComment>, ForgeError>> {
        self.with(repo, |source| source.conversation(repo, number))
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>> {
        self.with(repo, |source| source.files(repo, number, page))
    }

    fn branches<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Branches, ForgeError>> {
        self.with(repo, |source| source.branches(repo))
    }

    fn merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: MergeMethod,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.with(repo, |source| source.merge(user, repo, number, method, sha))
    }

    fn rerun<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        check: Option<&'a str>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.with(repo, |source| source.rerun(user, repo, number, check, sha))
    }

    fn auto_merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: Option<MergeMethod>,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.with(repo, |source| {
            source.auto_merge(user, repo, number, method, sha)
        })
    }

    fn standing<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Standing, ForgeError>> {
        self.with(repo, |source| source.standing(repo, number))
    }

    fn comment<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        thread: Option<&'a str>,
        body: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.with(repo, |source| {
            source.comment(user, repo, number, thread, body)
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
        self.with(repo, |source| {
            source.resolve(user, repo, number, thread, resolved)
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
        self.with(repo, |source| {
            source.review(user, repo, number, review, sha)
        })
    }

    fn open<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        pull: &'a NewPull,
    ) -> BoxFuture<'a, Result<Opened, ForgeError>> {
        self.with(repo, |source| source.open(user, repo, pull))
    }

    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool> {
        match self.of(repo) {
            Ok(source) => source.merged(repo, number),
            Err(_) => Box::pin(async { false }),
        }
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        self.of(repo)
            .map(|source| source.pacing(repo))
            .unwrap_or_default()
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        if let Ok(source) = self.of(repo) {
            source.forget(repo, number);
        }
    }
}
