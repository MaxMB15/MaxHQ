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
//! skips them. A gate only points at the forge for now: you review it
//! there.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::forge::Forge;
use crate::ids::{DeviceId, RunGateId};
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
}

fn default_every() -> u16 {
    DEFAULT_RUN_GATE_EVERY
}

impl Default for RunGateSettings {
    fn default() -> Self {
        Self {
            watch: None,
            every_seconds: DEFAULT_RUN_GATE_EVERY,
            muted: Vec::new(),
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
    /// [`RUN_GATE_EVERY`], and the muted repositories in lower case, sorted,
    /// none twice and at most [`MAX_MUTED`].
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.every_seconds = self.every_seconds.clamp(RUN_GATE_EVERY.0, RUN_GATE_EVERY.1);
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
        }
        .in_range();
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
}
