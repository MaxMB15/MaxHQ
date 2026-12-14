// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where a repository's pull requests are read from, and where a merge or
//! an approval goes. Each forge has its own [`PullSource`], which reads
//! that forge's API and answers in MaxHQ's own terms, and [`Forges`] picks
//! the one for a repository's forge. So the watcher, the app's requests and
//! the agent tools work on a [`RepoRef`] and never name a forge. GitHub's
//! source is [`super::github::Github`].

use std::sync::Arc;

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::pulls::cadence::Budget;
use maxhq_core::pulls::watch;
use maxhq_protocol::pulls::{
    ChecksState, MergeMethod, PullCheck, PullComment, PullDetail, PullFile, PullKey, PullSnapshot,
    PullWatch,
};
use maxhq_protocol::time::Timestamp;

use super::github::{Github, GithubPulls};
use crate::forge::ForgeError;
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

    /// Approves a PR as `user` at `sha`, once it has checked the PR is
    /// open, still at `sha`, and one the forge lets `user` approve. A
    /// refusal says why in words.
    fn approve<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>>;

    /// Whether a PR has merged, read again: a merge the forge took can
    /// still wait in a merge queue.
    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool>;

    /// How fast the repository may be read now, as the forge said.
    fn pacing(&self, repo: &RepoRef) -> Budget;

    /// Drops what's cached for the repository's list and, given a number,
    /// for that PR, so the next read asks the forge.
    fn forget(&self, repo: &RepoRef, number: Option<u64>);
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
/// source, picked by the repository's forge.
pub struct Forges {
    github: Arc<dyn PullSource>,
}

/// The pull requests of every forge this device reads, with GitHub's read
/// through `github`.
pub fn forges(github: Arc<dyn GithubPulls>) -> Arc<dyn PullSource> {
    Arc::new(Forges {
        github: Arc::new(Github(github)),
    })
}

/// This device's pull requests on every forge, once its secrets are open.
pub fn here() -> Option<Arc<dyn PullSource>> {
    crate::secrets::github_pulls().map(forges)
}

impl Forges {
    /// The source for the forge `repo` is on.
    fn of(&self, repo: &RepoRef) -> &dyn PullSource {
        match repo.forge() {
            Forge::Github => &*self.github,
        }
    }
}

impl PullSource for Forges {
    fn open_list<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<Listed>, ForgeError>> {
        self.of(repo).open_list(repo)
    }

    fn summaries<'a>(
        &'a self,
        repo: &'a RepoRef,
    ) -> BoxFuture<'a, Result<Vec<(u64, PullSnapshot)>, ForgeError>> {
        self.of(repo).summaries(repo)
    }

    fn read<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        before: Option<&'a PullSnapshot>,
        remarks: bool,
    ) -> BoxFuture<'a, Result<ReadPull, ForgeError>> {
        self.of(repo).read(repo, number, before, remarks)
    }

    fn detail<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        seen: Option<&'a PullSnapshot>,
    ) -> BoxFuture<'a, Result<PullDetail, ForgeError>> {
        self.of(repo).detail(repo, number, seen)
    }

    fn checks<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<(ChecksState, Vec<PullCheck>), ForgeError>> {
        self.of(repo).checks(repo, number)
    }

    fn conversation<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
    ) -> BoxFuture<'a, Result<Vec<PullComment>, ForgeError>> {
        self.of(repo).conversation(repo, number)
    }

    fn files<'a>(
        &'a self,
        repo: &'a RepoRef,
        number: u64,
        page: u32,
    ) -> BoxFuture<'a, Result<(Vec<PullFile>, bool), ForgeError>> {
        self.of(repo).files(repo, number, page)
    }

    fn branches<'a>(&'a self, repo: &'a RepoRef) -> BoxFuture<'a, Result<Branches, ForgeError>> {
        self.of(repo).branches(repo)
    }

    fn merge<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        method: MergeMethod,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.of(repo).merge(user, repo, number, method, sha)
    }

    fn approve<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        number: u64,
        sha: &'a str,
    ) -> BoxFuture<'a, Result<(), ForgeError>> {
        self.of(repo).approve(user, repo, number, sha)
    }

    fn merged<'a>(&'a self, repo: &'a RepoRef, number: u64) -> BoxFuture<'a, bool> {
        self.of(repo).merged(repo, number)
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        self.of(repo).pacing(repo)
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        self.of(repo).forget(repo, number);
    }
}
