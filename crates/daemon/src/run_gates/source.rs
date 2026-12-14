// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where runs that wait on you are read from. A forge's [`GateSource`]
//! reads its API and answers in MaxHQ's terms, so the watcher never names
//! a forge. GitHub's is [`crate::secrets::GithubGates`]; GitLab's manual
//! jobs and protected environments can come as another.

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::run_gates::{GateKind, GateRun};
use maxhq_protocol::time::Timestamp;

use crate::forge::ForgeError;
use crate::secrets::Fetched;

/// What a device can watch with now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reach {
    /// Whether anything here reads the forge's runs, such as a GitHub App.
    pub reader: bool,
    /// Whether the reader asks to read runs at all, none before it was
    /// first checked.
    pub asks_runs: Option<bool>,
    /// Your login, while the device holds your sign-in.
    pub login: Option<String>,
    /// The repositories whose runs it may read.
    pub repos: Vec<RepoRef>,
    /// The accounts whose grant to read runs hasn't been accepted yet, so
    /// their repositories can't be read.
    pub not_granted: Vec<String>,
}

/// A run that waits, as a forge's list of them gives it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    /// The run.
    pub run: GateRun,
    /// When the run last changed, in the forge's words, which tells
    /// whether what holds it may have changed.
    pub updated: String,
}

/// One environment a run waits on, as the forge says it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Held {
    /// What holds the run.
    pub kind: GateKind,
    /// The environment, or a manual job's name.
    pub environment: String,
    /// Who may review it, by login or team name.
    pub reviewers: Vec<String>,
    /// Whether it waits on you: you may review it, or it names you or a
    /// team you may be in. A gate only a timer holds names no one.
    pub for_you: bool,
    /// Whether the forge says you may review it.
    pub you_may_review: bool,
    /// The jobs that wait, by name, at most
    /// [`maxhq_protocol::run_gates::MAX_GATE_JOBS`].
    pub jobs: Vec<String>,
    /// How many jobs wait in all.
    pub job_count: u32,
    /// When it began to wait, if the forge says.
    pub since: Option<Timestamp>,
    /// Where you review it.
    pub url: String,
}

/// One forge's runs that wait on review.
pub trait GateSource: Send + Sync {
    /// What this device can watch with now.
    fn reach(&self) -> BoxFuture<'_, Reach>;

    /// The environments of `repo` that name `login` as a reviewer, or a
    /// team, which may hold them, sorted.
    fn environments<'a>(
        &'a self,
        repo: &'a RepoRef,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Vec<String>, ForgeError>>;

    /// The runs of `repo` that wait, asked for only if they changed since
    /// `etag`.
    fn waiting<'a>(
        &'a self,
        repo: &'a RepoRef,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<Waiting>>, ForgeError>>;

    /// What `run` waits on, read as `login`, so the forge says whether
    /// you may review each.
    fn held<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Held>, ForgeError>>;

    /// How fast `repo` may be read now, as the forge said.
    fn pacing(&self, repo: &RepoRef) -> Budget;
}
