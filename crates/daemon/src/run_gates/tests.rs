// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The watch against a source that answers from what a test puts in it.
//! The GitHub source itself is tested against the fake GitHub, in
//! `secrets/github/tests/gates.rs`.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};

use futures::future::BoxFuture;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::model::DeviceSettings;
use maxhq_protocol::run_gates::GateKind;

use super::source::Waiting;
use super::*;
use crate::secrets::testing::hub_for;

const LOGIN: &str = "octo";
const NOW: Timestamp = Timestamp(1_800_000_000_000);
const MINUTE: Duration = Duration::from_secs(60);

/// What the fake answers with, and what it was asked.
#[derive(Default)]
struct State {
    reach: Reach,
    /// The environments that name you, by repo key.
    environments: HashMap<String, Vec<String>>,
    /// The runs that wait, by repo key, with the list's ETag.
    waiting: HashMap<String, (String, Vec<Waiting>)>,
    /// What holds each run.
    held: HashMap<u64, Vec<Held>>,
    /// While set, reading what holds a run fails.
    held_fails: bool,
    /// Each call, such as "waiting octo/app", in order.
    calls: Vec<String>,
}

#[derive(Default)]
struct FakeGates(Mutex<State>);

impl FakeGates {
    fn state(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut self.state().calls)
    }
}

impl GateSource for FakeGates {
    fn reach(&self) -> BoxFuture<'_, Reach> {
        let reach = self.state().reach.clone();
        Box::pin(async move { reach })
    }

    fn environments<'a>(
        &'a self,
        repo: &'a RepoRef,
        _login: &'a str,
    ) -> BoxFuture<'a, Result<Vec<String>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("environments {}", repo.key()));
        let found = state
            .environments
            .get(&repo.key())
            .cloned()
            .unwrap_or_default();
        Box::pin(async move { Ok(found) })
    }

    fn waiting<'a>(
        &'a self,
        repo: &'a RepoRef,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<Waiting>>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("waiting {}", repo.key()));
        let (tag, runs) = state.waiting.get(&repo.key()).cloned().unwrap_or_default();
        let fetched = if etag == Some(tag.as_str()) {
            Fetched::Unchanged
        } else {
            Fetched::Fresh {
                value: runs,
                etag: Some(tag),
            }
        };
        Box::pin(async move { Ok(fetched) })
    }

    fn held<'a>(
        &'a self,
        _repo: &'a RepoRef,
        run: &'a GateRun,
        _login: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Held>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("held {}", run.id));
        let held = if state.held_fails {
            Err(ForgeError::Failed("GitHub couldn't be reached".into()))
        } else {
            Ok(state.held.get(&run.id).cloned().unwrap_or_default())
        };
        Box::pin(async move { held })
    }

    fn pacing(&self, _repo: &RepoRef) -> Budget {
        Budget::default()
    }
}

fn repo(path: &str) -> RepoRef {
    RepoRef::parse(path).unwrap()
}

/// A device signed in as octo whose App reads runs on `repos`.
fn signed_in(repos: &[&str]) -> Reach {
    Reach {
        reader: true,
        asks_runs: Some(true),
        login: Some(LOGIN.into()),
        repos: repos.iter().map(|path| repo(path)).collect(),
        not_granted: Vec::new(),
    }
}

fn run(id: u64, attempt: u32) -> GateRun {
    GateRun {
        id,
        attempt,
        number: id + 100,
        workflow: "Release".into(),
        path: Some(".github/workflows/release.yml".into()),
        title: "chore(release): v0.1.12".into(),
        sha: "4f1c2a9".into(),
        ref_name: Some("v0.1.12".into()),
        event: "push".into(),
        actor: Some(LOGIN.into()),
        url: format!("https://github.com/octo/app/actions/runs/{id}"),
    }
}

fn waiting(id: u64, updated: &str) -> Waiting {
    Waiting {
        run: run(id, 1),
        updated: updated.into(),
    }
}

fn held(environment: &str, for_you: bool) -> Held {
    Held {
        kind: GateKind::EnvironmentReview,
        environment: environment.into(),
        reviewers: vec![LOGIN.into()],
        for_you,
        you_may_review: for_you,
        jobs: vec!["sign-macos".into(), "sign-fleet".into()],
        job_count: 2,
        since: Some(Timestamp(NOW.0 - 60_000)),
        url: "https://github.com/octo/app/actions/runs/42".into(),
    }
}

struct Rig {
    hub: Hub,
    db: Db,
    source: Arc<FakeGates>,
    watcher: Watcher,
}

impl Rig {
    /// A watch on devbox, signed in, whose App reads octo/app, which has
    /// an environment that names you.
    fn new() -> Self {
        let hub = hub_for("devbox");
        let db = Db::open_in_memory().unwrap();
        let source = Arc::new(FakeGates::default());
        {
            let mut state = source.state();
            state.reach = signed_in(&["octo/app"]);
            state
                .environments
                .insert("octo/app".into(), vec!["macos-signing".into()]);
        }
        let watcher = Watcher::new(hub.clone(), db.clone(), source.clone());
        Self {
            hub,
            db,
            source,
            watcher,
        }
    }

    /// The watch again, as after a restart of `maxd`.
    fn restart(&mut self) {
        self.watcher = Watcher::new(self.hub.clone(), self.db.clone(), self.source.clone());
    }

    fn wait_on(&self, repo: &str, etag: &str, runs: Vec<Waiting>) {
        self.source
            .state()
            .waiting
            .insert(repo.into(), (etag.into(), runs));
    }

    fn gates(&self) -> Vec<RunGate> {
        let mut gates = self.hub.pick(|entity| match entity {
            Entity::RunGate(gate) => Some(gate.clone()),
            _ => None,
        });
        gates.sort_by(|a, b| a.environment.cmp(&b.environment));
        gates
    }

    fn watch(&self) -> RunGateWatch {
        match self.hub.get(&EntityKey::RunGateWatch(self.hub.device().id)) {
            Some(Entity::RunGateWatch(watch)) => watch,
            other => panic!("no watch: {other:?}"),
        }
    }

    fn settings(&self, change: impl FnOnce(&mut RunGateSettings)) {
        let mut settings = match self
            .hub
            .get(&EntityKey::DeviceSettings(self.hub.device().id))
        {
            Some(Entity::DeviceSettings(settings)) => settings,
            _ => panic!("the hub has settings"),
        };
        change(&mut settings.run_gates);
        let settings: DeviceSettings = settings.clamped();
        self.hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
    }

    /// How many notices about runs the log holds, and how many gates are
    /// remembered as pushed.
    fn logged(&self) -> (u32, u32) {
        let conn = self.db.lock();
        let count = |sql: &str| conn.query_row(sql, [], |row| row.get(0)).unwrap();
        (
            count("SELECT COUNT(*) FROM notices WHERE json_extract(record, '$.kind') = 'run_gate'"),
            count("SELECT COUNT(*) FROM run_gates"),
        )
    }
}

#[tokio::test]
async fn a_run_that_waits_on_you_becomes_a_gate_once() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);

    let wait = rig.watcher.look(NOW).await;
    assert_eq!(wait, MINUTE, "the default is a minute");
    let gates = rig.gates();
    let [gate] = gates.as_slice() else {
        panic!("one gate: {gates:?}");
    };
    assert_eq!(gate.repo, "octo/app");
    assert_eq!(gate.host, "github.com");
    assert_eq!(gate.environment, "macos-signing");
    assert_eq!(gate.run.id, 42);
    assert_eq!(gate.jobs, ["sign-macos", "sign-fleet"]);
    assert_eq!(gate.since, Timestamp(NOW.0 - 60_000));
    assert!(gate.you_may_review);
    assert_eq!(gate.device, rig.hub.device().id);
    assert_eq!(rig.logged(), (1, 1));
    let watch = rig.watch();
    assert_eq!(watch.state, WatchState::Watching);
    assert_eq!(watch.login.as_deref(), Some(LOGIN));
    assert_eq!(watch.repos.len(), 1);
    assert_eq!(watch.repos[0].environments, ["macos-signing"]);
    assert!(!watch.repos[0].muted);
    assert_eq!(watch.checked_at, Some(NOW));

    // An unchanged list reads nothing more, and announces nothing again.
    rig.source.calls();
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app"]);
    assert_eq!(rig.gates().len(), 1);
    assert_eq!(rig.logged(), (1, 1));

    // A list that changed but not this run doesn't read the run again.
    rig.wait_on("octo/app", "e2", vec![waiting(42, "t1")]);
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app"]);

    // Nothing is due before the minute is up.
    assert!(rig.watcher.look(NOW.after(MINUTE * 2)).await <= MINUTE);
    assert!(rig.source.calls().is_empty());
}

#[tokio::test]
async fn only_environments_that_wait_on_you_make_gates() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source.state().held.insert(
        42,
        vec![held("macos-signing", true), held("production", false)],
    );
    rig.watcher.look(NOW).await;
    let gates = rig.gates();
    assert_eq!(gates.len(), 1);
    assert_eq!(gates[0].environment, "macos-signing");
}

#[tokio::test]
async fn a_run_that_moves_on_takes_its_gate_and_asking_again_announces_again() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW).await;
    assert_eq!(rig.gates().len(), 1);

    // Reviewed on GitHub: the run no longer waits.
    rig.wait_on("octo/app", "e2", Vec::new());
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.gates().is_empty());
    assert_eq!(rig.logged(), (1, 0), "the log keeps it, the claim goes");

    // A later job asks again in the same run.
    rig.wait_on("octo/app", "e3", vec![waiting(42, "t3")]);
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert_eq!(rig.gates().len(), 1);
    assert_eq!(rig.logged(), (2, 1));
}

#[tokio::test]
async fn a_restart_doesnt_announce_a_gate_again() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW).await;
    assert_eq!(rig.logged(), (1, 1));

    rig.restart();
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert_eq!(rig.gates().len(), 1);
    assert_eq!(rig.logged(), (1, 1));
}

#[tokio::test]
async fn a_muted_repo_shows_no_gates_and_reads_afresh_once_unmuted() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW).await;
    assert_eq!(rig.gates().len(), 1);

    rig.settings(|settings| settings.muted = vec!["github.com/Octo/App".into()]);
    rig.source.calls();
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.gates().is_empty());
    assert!(rig.source.calls().is_empty(), "a muted repo isn't read");
    let watch = rig.watch();
    assert!(watch.repos[0].muted, "Settings still lists it");

    rig.settings(|settings| settings.muted.clear());
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app", "held 42"]);
    assert_eq!(rig.gates().len(), 1);
    assert_eq!(rig.logged(), (1, 1), "still the gate it pushed");
}

#[tokio::test]
async fn the_watch_moves_with_its_settings_and_the_sign_in() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW).await;
    assert_eq!(rig.gates().len(), 1);

    // Another device watches now.
    rig.settings(|settings| settings.watch = Some(false));
    assert_eq!(rig.watcher.look(NOW.after(MINUTE)).await, LOOK_AGAIN);
    assert!(rig.gates().is_empty());
    let watch = rig.watch();
    assert_eq!(watch.state, WatchState::Off);
    assert!(watch.repos.is_empty());

    // Back to the default: it watches while it holds your sign-in.
    rig.settings(|settings| settings.watch = None);
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert_eq!(rig.watch().state, WatchState::Watching);
    assert_eq!(rig.gates().len(), 1);

    // Signed out, the default stops it.
    rig.source.state().reach.login = None;
    rig.watcher.look(NOW.after(MINUTE * 3)).await;
    assert_eq!(rig.watch().state, WatchState::Off);
    assert!(rig.gates().is_empty());

    // Picked to watch, it says what it lacks.
    rig.settings(|settings| settings.watch = Some(true));
    rig.watcher.look(NOW.after(MINUTE * 4)).await;
    assert_eq!(rig.watch().state, WatchState::NoSignIn);
    rig.source.state().reach = Reach::default();
    rig.watcher.look(NOW.after(MINUTE * 5)).await;
    assert_eq!(rig.watch().state, WatchState::NoApp);
}

#[tokio::test]
async fn an_app_that_cant_read_runs_says_so() {
    let mut rig = Rig::new();
    rig.source.state().reach.asks_runs = Some(false);
    rig.watcher.look(NOW).await;
    assert_eq!(rig.watch().state, WatchState::NoActions);
    assert!(rig.source.calls().is_empty());

    // An account that hasn't accepted the grant shows, and its repos wait.
    {
        let mut state = rig.source.state();
        state.reach.asks_runs = Some(true);
        state.reach.not_granted = vec!["acme".into()];
    }
    rig.watcher.look(NOW.after(MINUTE)).await;
    let watch = rig.watch();
    assert_eq!(watch.state, WatchState::Watching);
    assert_eq!(watch.not_granted, ["acme"]);
}

#[tokio::test]
async fn only_repos_whose_environments_name_you_are_read_and_found_again_hourly() {
    let mut rig = Rig::new();
    rig.source.state().reach = signed_in(&["octo/app", "octo/site"]);
    rig.watcher.look(NOW).await;
    assert_eq!(
        rig.source.calls(),
        [
            "environments octo/app",
            "environments octo/site",
            "waiting octo/app"
        ]
    );
    assert_eq!(rig.watch().repos.len(), 1);

    // octo/site gains an environment that names you; it's found within
    // the hour.
    rig.source
        .state()
        .environments
        .insert("octo/site".into(), vec!["production".into()]);
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app"]);
    rig.watcher.look(NOW.after(ENVIRONMENTS_EVERY)).await;
    let calls = rig.source.calls();
    assert!(calls.contains(&"waiting octo/site".to_owned()), "{calls:?}");
    assert_eq!(rig.watch().repos.len(), 2);
}

#[tokio::test]
async fn a_run_that_couldnt_be_read_keeps_its_gate_and_is_read_again() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW).await;

    rig.source.state().held_fails = true;
    rig.wait_on("octo/app", "e2", vec![waiting(42, "t2")]);
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert_eq!(rig.gates().len(), 1, "kept while it can't be read");
    assert!(rig.watch().problem.is_some());

    rig.source.state().held_fails = false;
    rig.source.calls();
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app", "held 42"]);
    assert_eq!(rig.watch().problem, None);
}

#[test]
fn how_often_follows_the_settings_within_range() {
    let settings = RunGateSettings {
        every_seconds: 5,
        ..RunGateSettings::default()
    }
    .in_range();
    assert_eq!(settings.every_seconds, 15);
}
