// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where runs that wait on you are read from, and answered. A forge's
//! [`GateSource`] reads its API and answers in MaxHQ's terms, so the
//! watcher never names a forge. GitHub's is
//! [`crate::secrets::GithubGates`]; GitLab's, with its deployments held for
//! approval and its manual jobs, is [`crate::secrets::GitlabGates`].

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::run_gates::{GateAnswer, GateKind, GateRun, HeldBack, JobProgress, RunState};
use maxhq_protocol::time::Timestamp;

use crate::forge::ForgeError;
use crate::secrets::Fetched;

/// Why the forge didn't take an answer.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The forge won't let MaxHQ review deployments, such as a GitHub App
    /// without Deployments: Read and write.
    NotGranted,
    /// The forge doesn't let you review it.
    NotReviewer,
    /// It doesn't wait anymore: someone answered it first.
    AlreadyAnswered,
    /// The run is gone.
    Gone,
    /// The project's plan has no deployment approvals, as on GitLab's Free
    /// tier.
    NotOnPlan,
    /// Anything else, in the forge's words.
    Failed(ForgeError),
}

impl From<ForgeError> for Refusal {
    fn from(err: ForgeError) -> Self {
        Self::Failed(err)
    }
}

/// How a run stands as a whole, as the forge last said.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunStanding {
    /// Where it stands.
    pub state: RunState,
    /// When it ended, once it did.
    pub ended_at: Option<Timestamp>,
}

/// What a device can watch with now on one host of a forge.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Reach {
    /// The host, in lower case, such as `github.com`.
    pub host: String,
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
    /// Whether what reads here only reads, so the device watches only once
    /// you pick it, and its gates are answered on the forge.
    pub read_only: bool,
}

/// What a repository holds for the watch, once a look found it may.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Found {
    /// Its environments that name you as a reviewer, or a team, which may
    /// hold them, sorted. A GitLab project you can't read them in has
    /// none here, though its deployments may still wait on you.
    pub environments: Vec<String>,
    /// Whether its manual jobs are watched too.
    pub manual_jobs: bool,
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
    /// Why it waits on you but can't be answered here, if something holds
    /// you back.
    pub held_back: Option<HeldBack>,
}

/// One forge's runs that wait on review.
pub trait GateSource: Send + Sync {
    /// The forge it reads.
    fn forge(&self) -> Forge;

    /// What this device can watch with now: one for each host of the
    /// forge it reads. GitHub's is always there, to say what it lacks; a
    /// GitLab is there while the device is signed in to it.
    fn reach(&self) -> BoxFuture<'_, Vec<Reach>>;

    /// What of `repo` waits on `login`, as the hourly look finds it, or
    /// none to leave it unwatched: on GitHub, a repository with no
    /// environment that names you; on GitLab, a project you can't run jobs
    /// in.
    fn sweep<'a>(
        &'a self,
        repo: &'a RepoRef,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Option<Found>, ForgeError>>;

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

    /// Answers `run`'s wait at `environment`, which `kind` holds, as you,
    /// with `comment`, which may be empty. It asks the forge first whether
    /// it still waits and whether you may answer it, so a refusal says why.
    /// Returns your login, which the answer went as. A manual job turned
    /// down goes nowhere, since GitLab can't turn one down; it's only
    /// checked to still wait.
    fn answer<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        kind: GateKind,
        environment: &'a str,
        answer: GateAnswer,
        comment: &'a str,
    ) -> BoxFuture<'a, Result<String, Refusal>>;

    /// How `run` stands as a whole, asked for only if it changed since
    /// `etag`.
    fn standing<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<RunStanding>, ForgeError>>;

    /// `run`'s jobs in its attempt, all of them, asked for only if they
    /// changed since `etag`.
    fn jobs<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<JobProgress>>, ForgeError>>;
}
