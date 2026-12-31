// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Runs that wait on you. A forge can hold a run until someone reviews it,
//! as GitHub does at an environment with required reviewers, such as the
//! one a release signs in. One device watches for them: the one holding
//! your sign-in on the forge, as its [`RunGateSettings`] say. It publishes
//! a [`RunGate`] for each environment a run waits on, which goes once the
//! run moves on, and a [`RunGateWatch`] saying how its watch stands. Every
//! device that can watch publishes its [`RunGateWatch`], so Settings can
//! say which one does and why the others don't.
//!
//! Both are since [`crate::message::RUN_GATES_SINCE`]; an older client
//! skips them.
//!
//! Since [`crate::message::RUN_GATE_ANSWERS_SINCE`] you can answer a gate
//! from MaxHQ with [`crate::ClientMessage::AnswerRunGate`]: the device that
//! published it approves or rejects it as you, with your own sign-in. It
//! then publishes a [`RunReview`] in the gate's place, which follows the
//! run until it ends and a while after. A client from before it skips the
//! review and never offers the buttons.
//!
//! Since [`crate::message::FORGE_GATES_SINCE`] the watch reads GitLab too:
//! a deployment held for approval at a protected environment is an
//! [`GateKind::EnvironmentReview`], and a manual job a pipeline waits on a
//! [`GateKind::ManualJob`]. A [`RunGateWatch`] then says how the device
//! watches each GitLab it's signed in to, in [`RunGateWatch::hosts`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::forge::Forge;
use crate::ids::{DeviceId, PhoneId, RunGateId};
use crate::time::Timestamp;

/// The most jobs a gate names. The rest only count, in
/// [`RunGate::job_count`].
pub const MAX_GATE_JOBS: usize = 50;

/// The default time between looks for runs that wait, in seconds.
pub const DEFAULT_RUN_GATE_EVERY: u16 = 60;

/// The shortest and longest time between looks, in seconds.
pub const RUN_GATE_EVERY: (u16, u16) = (15, 3_600);

/// The most repositories a device keeps muted.
pub const MAX_MUTED: usize = 200;

/// The most characters a review's comment takes.
pub const MAX_GATE_COMMENT: usize = 2_000;

/// The default time a run you answered stays on its card after it ends,
/// in minutes.
pub const DEFAULT_FINISHED_MINUTES: u32 = 60;

/// The longest time a run you answered stays on its card after it ends,
/// in minutes: a week. None stays shorter than the run.
pub const MAX_FINISHED_MINUTES: u32 = 7 * 24 * 60;

/// The default age past which a GitLab pipeline's gates no longer count,
/// in days: a week, past which its builds may be gone.
pub const DEFAULT_PIPELINE_DAYS: u16 = 7;

/// The longest age a GitLab pipeline's gates may count for, in days. 0
/// counts them at any age.
pub const MAX_PIPELINE_DAYS: u16 = 365;

/// What holds a run for you.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GateKind {
    /// An environment that needs a reviewer before its jobs run, such as
    /// GitHub's required reviewers.
    EnvironmentReview,
    /// A job that waits for someone to start it, such as a GitLab manual
    /// job.
    ManualJob,
    /// A kind from a newer `maxd`.
    Unknown,
}

/// One environment a run waits on for your review.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RunGate {
    /// From [`RunGate::id_for`].
    pub id: RunGateId,
    /// The device that watches, which publishes it.
    pub device: DeviceId,
    /// The forge the run is on.
    pub forge: Forge,
    /// The host the repository is at, in lower case, such as `github.com`.
    pub host: String,
    /// The repository's path on the host, as the forge spells it:
    /// `owner/name` on GitHub.
    pub repo: String,
    /// What holds the run. One from a newer `maxd` reads as unknown, so
    /// the card still shows.
    #[serde(deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = GateKind)]
    pub kind: GateKind,
    /// The environment it waits on, such as `macos-signing`, or a manual
    /// job's name.
    pub environment: String,
    /// The run.
    pub run: GateRun,
    /// The jobs that wait, by name, at most [`MAX_GATE_JOBS`]. GitHub
    /// doesn't say which environment a job waits on, so while a run waits
    /// on several, each of its gates names every job that waits.
    pub jobs: Vec<String>,
    /// How many jobs wait, which may be more than `jobs` names.
    pub job_count: u32,
    /// When it began to wait, as near as the forge says.
    pub since: Timestamp,
    /// Whether the forge says you may review it. False when, say, the
    /// environment doesn't let the person who started a run review it.
    pub you_may_review: bool,
    /// Who may review it, by login or team name.
    pub reviewers: Vec<String>,
    /// Where you review it on the forge.
    pub url: String,
    /// Why it waits on you but can't be answered from MaxHQ, as the forge
    /// says, or none. Since [`crate::message::FORGE_GATES_SINCE`]; an older
    /// `maxd` leaves it out, and one from a newer `maxd` this build can't
    /// read reads as none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_none"
    )]
    #[specta(type = Option<HeldBack>)]
    pub held_back: Option<HeldBack>,
    /// You dismissed it from the bell, the badges and the notifications,
    /// on any device, with [`crate::ClientMessage::DismissRunGate`]. It
    /// still waits. Since [`crate::message::PUT_BACK_SINCE`]; left out,
    /// false.
    #[serde(default, skip_serializing_if = "is_false")]
    pub dismissed: bool,
}

/// Why a gate that waits on you can't be answered from MaxHQ.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum HeldBack {
    /// You started the pipeline, and the project doesn't let whoever
    /// started a pipeline approve its deployments, so someone else has to.
    OwnPipeline,
    /// The project's plan has no deployment approvals, as on GitLab's Free
    /// tier, so the deployment can't be approved until it has them.
    NoPlan,
}

impl RunGate {
    /// The ID of the gate `device` watches at `environment` for attempt
    /// `attempt` of run `run` in `repo` on `host`. The repository counts
    /// whatever its case, as on GitHub.
    pub fn id_for(
        device: DeviceId,
        host: &str,
        repo: &str,
        run: u64,
        attempt: u32,
        environment: &str,
    ) -> RunGateId {
        RunGateId::derive(&format!(
            "{device}:{}/{}:{run}:{attempt}:{environment}",
            host.to_ascii_lowercase(),
            repo.to_ascii_lowercase()
        ))
    }
}

/// The run a gate holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct GateRun {
    /// The forge's ID for the run. TypeScript sees a plain `number`, which
    /// is exact up to 2^53, far past GitHub's run IDs.
    #[specta(type = specta_typescript::Number)]
    pub id: u64,
    /// Which attempt of it this is, from 1.
    pub attempt: u32,
    /// Its number among the repository's runs, as the forge shows it.
    #[specta(type = specta_typescript::Number)]
    pub number: u64,
    /// The workflow's name, such as `Release`.
    pub workflow: String,
    /// The workflow's file, such as `.github/workflows/release.yml`, when
    /// the forge says.
    pub path: Option<String>,
    /// The run's title, often its commit's first line.
    pub title: String,
    /// The commit it runs on.
    pub sha: String,
    /// The branch or tag it runs for, such as `v0.1.12`.
    pub ref_name: Option<String>,
    /// What started it, in the forge's words, such as `push`.
    pub event: String,
    /// Who started it, by login.
    pub actor: Option<String>,
    /// Its page on the forge.
    pub url: String,
}

/// How a device's watch for runs that wait stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WatchState {
    /// It watches.
    Watching,
    /// Its settings say it doesn't: another device watches, or you turned
    /// it off.
    Off,
    /// It would watch, but it holds no GitHub sign-in to tell who you are.
    NoSignIn,
    /// It holds no GitHub App to read runs with.
    NoApp,
    /// The GitHub App doesn't ask to read Actions, which listing runs
    /// needs.
    NoActions,
    /// A state from a newer `maxd`.
    Unknown,
}

/// A device's watch for runs that wait on you, which every device that can
/// watch publishes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RunGateWatch {
    /// The device.
    pub device: DeviceId,
    /// How its watch stands. One from a newer `maxd` reads as unknown.
    #[serde(deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = WatchState)]
    pub state: WatchState,
    /// Your login on GitHub, while the device holds your sign-in.
    pub login: Option<String>,
    /// The repositories with an environment that names you as a reviewer,
    /// muted ones too, sorted. Empty until its first look.
    pub repos: Vec<WatchedRepo>,
    /// The accounts whose installation of the App hasn't granted reading
    /// Actions yet, so their repositories go unwatched.
    pub not_granted: Vec<String>,
    /// When it last looked for the repositories whose environments name
    /// you, which it does every hour, none before its first look.
    pub checked_at: Option<Timestamp>,
    /// What went wrong when it last looked, in the forge's words.
    pub problem: Option<String>,
    /// How it watches each GitLab it's signed in to, by host. The fields
    /// above are GitHub's. Since [`crate::message::FORGE_GATES_SINCE`]; an
    /// older `maxd` leaves it out, which reads as none.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "crate::tolerant::list"
    )]
    #[specta(type = Vec<HostWatch>)]
    pub hosts: Vec<HostWatch>,
}

/// How a device watches one GitLab, which its sign-in there reads.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct HostWatch {
    /// The forge at the host.
    pub forge: Forge,
    /// The host, in lower case, such as `gitlab.com`.
    pub host: String,
    /// How the watch on it stands: watching, or off. One from a newer
    /// `maxd` reads as unknown.
    #[serde(deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = WatchState)]
    pub state: WatchState,
    /// Your username there.
    pub login: Option<String>,
    /// Whether the sign-in only reads, as one through `glab` does, so its
    /// gates open on the forge and can't be answered here.
    pub read_only: bool,
    /// When it last looked for the projects you may act in, none before its
    /// first look.
    pub checked_at: Option<Timestamp>,
    /// What went wrong when it last looked, in the forge's words.
    pub problem: Option<String>,
}

/// A repository a device watches for runs that wait on you.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WatchedRepo {
    /// The forge it's on.
    pub forge: Forge,
    /// The host it's at, in lower case.
    pub host: String,
    /// Its path on the host, as the forge spells it.
    pub repo: String,
    /// Its environments that name you as a reviewer, sorted.
    pub environments: Vec<String>,
    /// Whether you muted it, so no gate of it shows.
    pub muted: bool,
    /// Whether its manual jobs are watched too, as a GitLab project's are.
    /// Since [`crate::message::FORGE_GATES_SINCE`]; left out, false.
    #[serde(default, skip_serializing_if = "is_false")]
    pub manual_jobs: bool,
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_false(value: &bool) -> bool {
    !*value
}

/// How a device watches for runs that wait on you. A `maxd` from before
/// [`crate::message::RUN_GATES_SINCE`] leaves them out, which reads as the
/// defaults.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RunGateSettings {
    /// Whether this device watches. None leaves it to the default: it
    /// watches while it holds your GitHub sign-in. Picking a device in
    /// Settings turns it on there and off everywhere else.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub watch: Option<bool>,
    /// Seconds between looks for runs that wait, within
    /// [`RUN_GATE_EVERY`]. A look that finds nothing new costs nothing
    /// against the forge's rate limit.
    #[serde(default = "default_every")]
    pub every_seconds: u16,
    /// The repositories not watched, as [`muted_key`] names them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub muted: Vec<String>,
    /// Whether a phone may approve a gate here. Even then only a phone the
    /// Mac lets do everything on this device may; any paired phone may
    /// reject. Since [`crate::message::RUN_GATE_ANSWERS_SINCE`]; left out,
    /// it reads as true, the default.
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub phones_approve: bool,
    /// Minutes a run you answered stays on its card after it ends, at most
    /// [`MAX_FINISHED_MINUTES`]; 0 takes it off as it ends. Since
    /// [`crate::message::RUN_GATE_ANSWERS_SINCE`]; left out, it reads as
    /// [`DEFAULT_FINISHED_MINUTES`].
    #[serde(
        default = "default_finished",
        skip_serializing_if = "is_default_finished"
    )]
    pub finished_minutes: u32,
    /// Which of a GitLab pipeline's manual jobs wait on you. Since
    /// [`crate::message::FORGE_GATES_SINCE`]; left out, or one from a newer
    /// `maxd`, it reads as [`ManualJobs::Blocking`], the default.
    #[serde(
        default,
        skip_serializing_if = "ManualJobs::is_default",
        deserialize_with = "crate::tolerant::or_unknown"
    )]
    #[specta(type = ManualJobs)]
    pub manual_jobs: ManualJobs,
    /// Days a GitLab pipeline's gates count for, at most
    /// [`MAX_PIPELINE_DAYS`]; 0 counts them at any age. An older pipeline
    /// that still waits is left out, as one a newer commit took the place
    /// of. Since [`crate::message::FORGE_GATES_SINCE`]; left out, it reads
    /// as [`DEFAULT_PIPELINE_DAYS`].
    #[serde(
        default = "default_pipeline_days",
        skip_serializing_if = "is_default_pipeline_days"
    )]
    pub pipeline_days: u16,
    /// Whether approving a GitLab deployment starts its job too, once
    /// GitLab has every approval it needs: GitLab itself leaves an approved
    /// job waiting for someone to run it. Since
    /// [`crate::message::FORGE_GATES_SINCE`]; left out, it reads as true, the
    /// default.
    #[serde(default = "yes", skip_serializing_if = "is_yes")]
    pub start_approved: bool,
}

/// Which of a GitLab pipeline's manual jobs wait on you.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum ManualJobs {
    /// Those the pipeline waits on, which GitLab calls blocking: a manual
    /// job that may not fail. A deployment waiting for approval counts
    /// whatever this says.
    #[default]
    Blocking,
    /// Every manual job, optional ones too, such as a deploy a pipeline
    /// that passed leaves for you to start.
    All,
    /// None: only deployments waiting for approval.
    Off,
}

impl ManualJobs {
    /// Whether it's the default, which the settings leave out.
    #[allow(clippy::trivially_copy_pass_by_ref)]
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::Blocking
    }
}

fn default_pipeline_days() -> u16 {
    DEFAULT_PIPELINE_DAYS
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_default_pipeline_days(value: &u16) -> bool {
    *value == DEFAULT_PIPELINE_DAYS
}

fn default_every() -> u16 {
    DEFAULT_RUN_GATE_EVERY
}

fn yes() -> bool {
    true
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_yes(value: &bool) -> bool {
    *value
}

fn default_finished() -> u32 {
    DEFAULT_FINISHED_MINUTES
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_default_finished(value: &u32) -> bool {
    *value == DEFAULT_FINISHED_MINUTES
}

impl Default for RunGateSettings {
    fn default() -> Self {
        Self {
            watch: None,
            every_seconds: DEFAULT_RUN_GATE_EVERY,
            muted: Vec::new(),
            phones_approve: true,
            finished_minutes: DEFAULT_FINISHED_MINUTES,
            manual_jobs: ManualJobs::Blocking,
            pipeline_days: DEFAULT_PIPELINE_DAYS,
            start_approved: true,
        }
    }
}

/// How a muted repository is kept: its host and path in lower case, such
/// as `github.com/octo/app`, so a mute holds whatever the case and a
/// repository on another forge's host is told apart.
#[must_use]
pub fn muted_key(host: &str, repo: &str) -> String {
    format!("{host}/{repo}").to_ascii_lowercase()
}

impl RunGateSettings {
    /// Whether these are the defaults, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// These settings brought into range: the time between looks within
    /// [`RUN_GATE_EVERY`], the muted repositories in lower case, sorted,
    /// none twice and at most [`MAX_MUTED`], a finished run's time on its
    /// card at most [`MAX_FINISHED_MINUTES`], and a pipeline's days at most
    /// [`MAX_PIPELINE_DAYS`].
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.every_seconds = self.every_seconds.clamp(RUN_GATE_EVERY.0, RUN_GATE_EVERY.1);
        self.finished_minutes = self.finished_minutes.min(MAX_FINISHED_MINUTES);
        self.pipeline_days = self.pipeline_days.min(MAX_PIPELINE_DAYS);
        for repo in &mut self.muted {
            *repo = repo.trim().to_ascii_lowercase();
        }
        self.muted.retain(|repo| !repo.is_empty());
        self.muted.sort_unstable();
        self.muted.dedup();
        self.muted.truncate(MAX_MUTED);
        self
    }

    /// Whether the repository `repo` at `host` is muted.
    #[must_use]
    pub fn mutes(&self, host: &str, repo: &str) -> bool {
        let key = muted_key(host, repo);
        self.muted.contains(&key)
    }
}

/// How you answer a gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GateAnswer {
    /// Let the jobs that wait run.
    Approve,
    /// Fail the jobs that wait, so nothing after them runs.
    Reject,
}

/// What answering a gate came to, from
/// [`crate::message::ActionOutcome::RunGateAnswered`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum GateOutcome {
    /// The forge took your approval: the jobs that waited start.
    Approved,
    /// The forge took your rejection: the jobs that waited fail.
    Rejected,
    /// The forge won't let MaxHQ review deployments: on GitHub, the App
    /// lacks Deployments: Read and write, or the account it's installed on
    /// hasn't accepted it.
    NotGranted,
    /// The forge doesn't let you review it, such as when the environment
    /// doesn't name you, or doesn't let the person who started the run
    /// review it.
    NotReviewer,
    /// It doesn't wait anymore: someone answered it first, on the forge or
    /// from another device.
    AlreadyAnswered,
    /// The run is gone, or a newer attempt of it took its place.
    Gone,
    /// The project's plan has no deployment approvals, as on GitLab's Free
    /// tier. Since [`crate::message::FORGE_GATES_SINCE`].
    NotOnPlan,
    /// A GitLab manual job you turned down: GitLab has no way to, so it
    /// still waits there for anyone to run it, and MaxHQ no longer shows
    /// it. Since [`crate::message::FORGE_GATES_SINCE`].
    Left,
    /// An outcome from a newer `maxd`.
    Unknown,
}

/// Where a run, or one of its jobs, stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RunState {
    /// Queued, not started yet.
    Queued,
    /// Running.
    Running,
    /// Waiting for a review, or a timer.
    Waiting,
    /// Ended well.
    Succeeded,
    /// Ended in failure, such as a step that failed, a timeout, or a
    /// rejected review.
    Failed,
    /// Canceled.
    Canceled,
    /// Skipped: it didn't need to run.
    Skipped,
    /// A state from a newer `maxd`, or one the forge didn't say.
    Unknown,
}

impl RunState {
    /// Whether it ended.
    #[must_use]
    pub fn ended(self) -> bool {
        matches!(
            self,
            Self::Succeeded | Self::Failed | Self::Canceled | Self::Skipped
        )
    }
}

/// One job of a run, as it stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct JobProgress {
    /// Its name.
    pub name: String,
    /// Where it stands. One from a newer `maxd` reads as unknown.
    #[serde(deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = RunState)]
    pub state: RunState,
}

/// How a run stands, as the forge last said.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RunProgress {
    /// The run as a whole. One from a newer `maxd` reads as unknown.
    #[serde(deserialize_with = "crate::tolerant::or_unknown")]
    #[specta(type = RunState)]
    pub state: RunState,
    /// Its jobs in the attempt answered, at most [`MAX_GATE_JOBS`].
    pub jobs: Vec<JobProgress>,
    /// How many jobs the attempt has, which may be more than `jobs` names.
    pub job_count: u32,
    /// When it ended, once it did.
    pub ended_at: Option<Timestamp>,
}

/// A gate you answered from MaxHQ, and how its run goes on since. The
/// device that answered publishes it in the gate's place, follows the run
/// as often as it looks for runs that wait, and takes it off
/// [`RunGateSettings::finished_minutes`] after the run ends. It lives only
/// while that `maxd` runs. Since [`crate::message::RUN_GATE_ANSWERS_SINCE`];
/// an older client skips it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RunReview {
    /// The gate's ID.
    pub id: RunGateId,
    /// The device that answered it, which published the gate.
    pub device: DeviceId,
    /// The gate as it was when you answered it.
    pub gate: RunGate,
    /// How you answered.
    pub answer: GateAnswer,
    /// Your login on the forge, which the review went as.
    pub by: String,
    /// The phone that answered, or none for the app.
    pub phone: Option<PhoneId>,
    /// When.
    pub at: Timestamp,
    /// How the run stands since, none until it was first read.
    pub progress: Option<RunProgress>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::state::{Entity, EntityKey};

    const DEVICE: &str = "0199a7c2-0000-7000-8000-000000000007";

    fn device() -> DeviceId {
        DEVICE.parse().unwrap()
    }

    fn gate() -> RunGate {
        RunGate {
            id: RunGate::id_for(device(), "github.com", "octo/app", 42, 1, "macos-signing"),
            device: device(),
            forge: Forge::Github,
            host: "github.com".into(),
            repo: "octo/app".into(),
            kind: GateKind::EnvironmentReview,
            environment: "macos-signing".into(),
            run: GateRun {
                id: 42,
                attempt: 1,
                number: 58,
                workflow: "Release".into(),
                path: Some(".github/workflows/release.yml".into()),
                title: "chore(release): v0.1.12".into(),
                sha: "4f1c2a9e".into(),
                ref_name: Some("v0.1.12".into()),
                event: "push".into(),
                actor: Some("octo".into()),
                url: "https://github.com/octo/app/actions/runs/42".into(),
            },
            jobs: vec!["sign-macos".into(), "sign-fleet".into()],
            job_count: 2,
            since: Timestamp(1_000),
            you_may_review: true,
            reviewers: vec!["octo".into()],
            url: "https://github.com/octo/app/actions/runs/42".into(),
            held_back: None,
            dismissed: false,
        }
    }

    #[test]
    fn a_gate_reads_back_as_an_entity() {
        let entity = Entity::RunGate(gate());
        let wire = serde_json::to_value(&entity).unwrap();
        assert_eq!(wire["entity"], json!("run_gate"));
        assert_eq!(wire["kind"], json!("environment_review"));
        assert_eq!(wire["run"]["ref_name"], json!("v0.1.12"));
        assert_eq!(serde_json::from_value::<Entity>(wire).unwrap(), entity);
        assert_eq!(entity.key(), EntityKey::RunGate(gate().id));
    }

    #[test]
    fn a_kind_or_state_from_a_newer_maxd_reads_as_unknown() {
        let mut wire = serde_json::to_value(gate()).unwrap();
        wire["kind"] = json!("merge_train");
        assert_eq!(
            serde_json::from_value::<RunGate>(wire).unwrap().kind,
            GateKind::Unknown
        );

        let watch: RunGateWatch = serde_json::from_value(json!({
            "device": DEVICE,
            "state": "paused_by_the_forge",
            "login": null,
            "repos": [],
            "not_granted": [],
            "checked_at": null,
            "problem": null,
        }))
        .unwrap();
        assert_eq!(watch.state, WatchState::Unknown);
    }

    #[test]
    fn a_gate_is_one_environment_of_one_attempt_on_one_device() {
        let id = |device: &str, repo: &str, attempt: u32, environment: &str| {
            RunGate::id_for(
                DeviceId::derive(device),
                "github.com",
                repo,
                42,
                attempt,
                environment,
            )
        };
        let one = id("a", "octo/app", 1, "signing");
        assert_eq!(one, id("a", "Octo/App", 1, "signing"));
        assert_ne!(one, id("b", "octo/app", 1, "signing"));
        assert_ne!(one, id("a", "octo/app", 2, "signing"));
        assert_ne!(one, id("a", "octo/app", 1, "production"));
    }

    #[test]
    fn settings_left_out_read_as_the_defaults() {
        let settings: RunGateSettings = serde_json::from_value(json!({})).unwrap();
        assert_eq!(settings, RunGateSettings::default());
        assert!(settings.is_default());
        assert_eq!(settings.watch, None);
        assert_eq!(settings.every_seconds, 60);
        assert_eq!(
            serde_json::to_value(&settings).unwrap(),
            json!({ "every_seconds": 60 })
        );
    }

    #[test]
    fn settings_come_into_range() {
        let settings = RunGateSettings {
            watch: Some(true),
            every_seconds: 1,
            muted: vec![
                "github.com/Octo/App".into(),
                " github.com/octo/app ".into(),
                String::new(),
                "github.com/acme/tools".into(),
            ],
            phones_approve: false,
            finished_minutes: u32::MAX,
            manual_jobs: ManualJobs::All,
            pipeline_days: u16::MAX,
            start_approved: false,
        }
        .in_range();
        assert_eq!(settings.finished_minutes, MAX_FINISHED_MINUTES);
        assert_eq!(settings.pipeline_days, MAX_PIPELINE_DAYS);
        assert_eq!(settings.manual_jobs, ManualJobs::All);
        assert!(!settings.phones_approve);
        assert_eq!(settings.every_seconds, RUN_GATE_EVERY.0);
        assert_eq!(
            settings.muted,
            vec!["github.com/acme/tools", "github.com/octo/app"]
        );
        assert!(settings.mutes("github.com", "OCTO/app"));
        assert!(!settings.mutes("github.com", "octo/other"));
        let slow = RunGateSettings {
            every_seconds: u16::MAX,
            ..RunGateSettings::default()
        };
        assert_eq!(slow.in_range().every_seconds, RUN_GATE_EVERY.1);
    }

    #[test]
    fn settings_for_answers_are_left_out_at_their_defaults() {
        let settings: RunGateSettings =
            serde_json::from_value(json!({ "every_seconds": 60 })).unwrap();
        assert!(settings.phones_approve, "phones may approve by default");
        assert_eq!(settings.finished_minutes, DEFAULT_FINISHED_MINUTES);
        let changed = RunGateSettings {
            phones_approve: false,
            finished_minutes: 0,
            ..RunGateSettings::default()
        };
        assert!(!changed.is_default());
        let wire = serde_json::to_value(&changed).unwrap();
        assert_eq!(wire["phones_approve"], json!(false));
        assert_eq!(wire["finished_minutes"], json!(0));
        assert_eq!(
            serde_json::from_value::<RunGateSettings>(wire).unwrap(),
            changed
        );
    }

    #[test]
    fn a_review_reads_back_as_an_entity_and_newer_states_as_unknown() {
        let review = RunReview {
            id: gate().id,
            device: device(),
            gate: gate(),
            answer: GateAnswer::Approve,
            by: "octo".into(),
            phone: None,
            at: Timestamp(2_000),
            progress: Some(RunProgress {
                state: RunState::Running,
                jobs: vec![JobProgress {
                    name: "sign-macos".into(),
                    state: RunState::Succeeded,
                }],
                job_count: 1,
                ended_at: None,
            }),
        };
        let entity = Entity::RunReview(review.clone());
        let mut wire = serde_json::to_value(&entity).unwrap();
        assert_eq!(wire["entity"], json!("run_review"));
        assert_eq!(wire["answer"], json!("approve"));
        assert_eq!(wire["progress"]["state"], json!("running"));
        assert_eq!(
            serde_json::from_value::<Entity>(wire.clone()).unwrap(),
            entity
        );
        assert_eq!(entity.key(), EntityKey::RunReview(review.id));

        wire["progress"]["state"] = json!("paused");
        wire["progress"]["jobs"][0]["state"] = json!("stale");
        let Entity::RunReview(read) = serde_json::from_value::<Entity>(wire).unwrap() else {
            panic!("a review");
        };
        let progress = read.progress.unwrap();
        assert_eq!(progress.state, RunState::Unknown);
        assert_eq!(progress.jobs[0].state, RunState::Unknown);
    }

    #[test]
    fn gitlab_settings_are_left_out_at_their_defaults_and_read_back() {
        let settings: RunGateSettings =
            serde_json::from_value(json!({ "every_seconds": 60 })).unwrap();
        assert_eq!(settings.manual_jobs, ManualJobs::Blocking);
        assert_eq!(settings.pipeline_days, DEFAULT_PIPELINE_DAYS);
        assert!(settings.start_approved, "an approved job starts by default");
        assert_eq!(
            serde_json::to_value(RunGateSettings::default()).unwrap(),
            json!({ "every_seconds": 60 })
        );
        let changed = RunGateSettings {
            manual_jobs: ManualJobs::Off,
            pipeline_days: 0,
            start_approved: false,
            ..RunGateSettings::default()
        };
        let wire = serde_json::to_value(&changed).unwrap();
        assert_eq!(wire["manual_jobs"], json!("off"));
        assert_eq!(wire["pipeline_days"], json!(0));
        assert_eq!(wire["start_approved"], json!(false));
        assert_eq!(
            serde_json::from_value::<RunGateSettings>(wire).unwrap(),
            changed
        );
        // A choice from a newer `maxd` reads as the default.
        let newer: RunGateSettings =
            serde_json::from_value(json!({ "every_seconds": 60, "manual_jobs": "protected" }))
                .unwrap();
        assert_eq!(newer.manual_jobs, ManualJobs::Blocking);
    }

    #[test]
    fn a_gitlab_gate_and_watch_read_back_and_older_ones_read_without_them() {
        let mut held = gate();
        held.forge = Forge::Gitlab;
        held.host = "gitlab.com".into();
        held.kind = GateKind::ManualJob;
        held.held_back = Some(HeldBack::NoPlan);
        let wire = serde_json::to_value(&held).unwrap();
        assert_eq!(wire["held_back"], json!("no_plan"));
        assert_eq!(
            serde_json::from_value::<RunGate>(wire.clone()).unwrap(),
            held
        );
        let mut newer = wire;
        newer["held_back"] = json!("frozen");
        assert_eq!(
            serde_json::from_value::<RunGate>(newer).unwrap().held_back,
            None
        );
        let older = serde_json::to_value(gate()).unwrap();
        assert!(older.get("held_back").is_none());

        let watch: RunGateWatch = serde_json::from_value(json!({
            "device": DEVICE,
            "state": "no_app",
            "login": null,
            "repos": [{
                "forge": "gitlab",
                "host": "gitlab.com",
                "repo": "group/app",
                "environments": [],
                "muted": false,
                "manual_jobs": true,
            }],
            "not_granted": [],
            "checked_at": null,
            "problem": null,
            "hosts": [
                {
                    "forge": "gitlab",
                    "host": "gitlab.com",
                    "state": "watching",
                    "login": "octo",
                    "read_only": false,
                    "checked_at": 5,
                    "problem": null,
                },
                { "forge": "gitlab", "host": 7 },
            ],
        }))
        .unwrap();
        assert_eq!(watch.hosts.len(), 1, "a host it can't read is left out");
        assert_eq!(watch.hosts[0].state, WatchState::Watching);
        assert!(watch.repos[0].manual_jobs);
        let before: RunGateWatch = serde_json::from_value(json!({
            "device": DEVICE,
            "state": "watching",
            "login": "octo",
            "repos": [],
            "not_granted": [],
            "checked_at": null,
            "problem": null,
        }))
        .unwrap();
        assert!(before.hosts.is_empty());
        assert!(serde_json::to_value(&before)
            .unwrap()
            .get("hosts")
            .is_none());
    }

    #[test]
    fn only_finished_states_end_a_run() {
        for state in [
            RunState::Succeeded,
            RunState::Failed,
            RunState::Canceled,
            RunState::Skipped,
        ] {
            assert!(state.ended(), "{state:?}");
        }
        for state in [
            RunState::Queued,
            RunState::Running,
            RunState::Waiting,
            RunState::Unknown,
        ] {
            assert!(!state.ended(), "{state:?}");
        }
    }
}
