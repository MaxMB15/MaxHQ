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

const PHONE: &str = "0199a7c2-0000-7000-8000-0000000000f1";

const LOGIN: &str = "octo";
const NOW: Timestamp = Timestamp(1_800_000_000_000);
const MINUTE: Duration = Duration::from_secs(60);

/// What the fake answers with, and what it was asked.
#[derive(Default)]
struct State {
    /// The forge it stands for, GitHub unless a test says otherwise.
    gitlab: bool,
    reach: Reach,
    /// The environments that name you, by repo key.
    environments: HashMap<String, Vec<String>>,
    /// The runs that wait, by repo key, with the list's ETag.
    waiting: HashMap<String, (String, Vec<Waiting>)>,
    /// What holds each run.
    held: HashMap<u64, Vec<Held>>,
    /// While set, reading what holds a run fails.
    held_fails: bool,
    /// What an answer comes to, your login unless a test says otherwise.
    refusal: Option<Refusal>,
    /// How each run stands, by ID, with an ETag; one not here is gone.
    standing: HashMap<u64, (String, RunStanding)>,
    /// Each run's jobs, by ID, with an ETag.
    run_jobs: HashMap<u64, (String, Vec<JobProgress>)>,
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
    fn forge(&self) -> Forge {
        if self.state().gitlab {
            Forge::Gitlab
        } else {
            Forge::Github
        }
    }

    fn reach(&self) -> BoxFuture<'_, Vec<Reach>> {
        let reach = Reach {
            host: self.forge().host().into(),
            ..self.state().reach.clone()
        };
        Box::pin(async move { vec![reach] })
    }

    fn sweep<'a>(
        &'a self,
        repo: &'a RepoRef,
        _login: &'a str,
    ) -> BoxFuture<'a, Result<Option<Found>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("environments {}", repo.key()));
        let found = state
            .environments
            .get(&repo.key())
            .cloned()
            .filter(|environments| !environments.is_empty())
            .map(|environments| Found {
                environments,
                manual_jobs: false,
            });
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

    fn answer<'a>(
        &'a self,
        _repo: &'a RepoRef,
        run: &'a GateRun,
        _kind: GateKind,
        environment: &'a str,
        answer: GateAnswer,
        comment: &'a str,
    ) -> BoxFuture<'a, Result<String, Refusal>> {
        let mut state = self.state();
        state.calls.push(format!(
            "answer {} {environment} {answer:?} {comment:?}",
            run.id
        ));
        let said = match state.refusal.clone() {
            Some(refusal) => Err(refusal),
            None => Ok(LOGIN.to_owned()),
        };
        Box::pin(async move { said })
    }

    fn standing<'a>(
        &'a self,
        _repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<RunStanding>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("standing {}", run.id));
        let read = match state.standing.get(&run.id) {
            None => Err(ForgeError::Refused {
                status: 404,
                message: "Not Found".into(),
            }),
            Some((tag, _)) if etag == Some(tag.as_str()) => Ok(Fetched::Unchanged),
            Some((tag, standing)) => Ok(Fetched::Fresh {
                value: *standing,
                etag: Some(tag.clone()),
            }),
        };
        Box::pin(async move { read })
    }

    fn jobs<'a>(
        &'a self,
        _repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<JobProgress>>, ForgeError>> {
        let mut state = self.state();
        state.calls.push(format!("jobs {}", run.id));
        let (tag, jobs) = state.run_jobs.get(&run.id).cloned().unwrap_or_default();
        let read = if etag == Some(tag.as_str()) {
            Fetched::Unchanged
        } else {
            Fetched::Fresh {
                value: jobs,
                etag: Some(tag),
            }
        };
        Box::pin(async move { Ok(read) })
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
        ..Reach::default()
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
        held_back: None,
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

impl Rig {
    /// A rig whose run 42 waits on you at macos-signing, looked at once.
    async fn waiting() -> (Self, RunGateId) {
        let mut rig = Self::new();
        rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
        rig.source
            .state()
            .held
            .insert(42, vec![held("macos-signing", true)]);
        rig.watcher.look(NOW).await;
        let gates = rig.gates();
        assert_eq!(gates.len(), 1);
        let id = gates[0].id;
        rig.source.calls();
        (rig, id)
    }

    async fn answer(
        &self,
        id: RunGateId,
        answer: GateAnswer,
        comment: &str,
        asker: Asker,
    ) -> ActionOutcome {
        self.watcher
            .answers()
            .answer(id, answer, comment, asker, NOW)
            .await
    }

    fn review(&self, id: RunGateId) -> Option<RunReview> {
        match self.hub.get(&EntityKey::RunReview(id)) {
            Some(Entity::RunReview(review)) => Some(review),
            _ => None,
        }
    }

    /// GitHub took the answer: nothing holds run 42 anymore.
    fn reviewed_on_github(&self) {
        let mut state = self.source.state();
        state.held.insert(42, Vec::new());
        state
            .waiting
            .insert("octo/app".into(), ("e2".into(), Vec::new()));
    }
}

#[tokio::test]
async fn a_gate_you_dismiss_waits_quietly_until_its_run_moves_on() {
    let (mut rig, id) = Rig::waiting().await;
    let dismiss = |rig: &Rig, on| {
        let said = rig.watcher.answers().dismiss(id, on, NOW);
        assert_eq!(said, ActionOutcome::Done);
        rig.gates()[0].dismissed
    };
    assert!(dismiss(&rig, true), "it still waits, dismissed");
    assert!(!dismiss(&rig, false), "put back");
    assert!(dismiss(&rig, true));

    // Another look and a restart keep it so.
    rig.wait_on("octo/app", "e2", vec![waiting(42, "t2")]);
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.gates()[0].dismissed);
    rig.restart();
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    assert!(rig.gates()[0].dismissed);
    assert_eq!(rig.logged(), (1, 2), "its push and that you dismissed it");

    // Asking again at a later job is news.
    rig.wait_on("octo/app", "e3", Vec::new());
    rig.watcher.look(NOW.after(MINUTE * 3)).await;
    assert_eq!(rig.logged(), (1, 0), "nothing of it is remembered");
    rig.wait_on("octo/app", "e4", vec![waiting(42, "t4")]);
    rig.watcher.look(NOW.after(MINUTE * 4)).await;
    assert!(!rig.gates()[0].dismissed);

    // So is a job that asks again before the read after your answer.
    assert!(dismiss(&rig, true));
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.wait_on("octo/app", "e5", vec![waiting(42, "t5")]);
    rig.watcher.look(NOW.after(MINUTE * 5)).await;
    assert!(!rig.gates()[0].dismissed);

    // One that has gone needs nothing.
    let gone = RunGateId::derive("gone");
    let said = rig.watcher.answers().dismiss(gone, true, NOW);
    assert_eq!(said, ActionOutcome::Done);
}

fn phone(everything: bool) -> Asker {
    Asker::Phone {
        phone: PHONE.parse().unwrap(),
        everything,
    }
}

fn outcome(outcome: GateOutcome) -> ActionOutcome {
    ActionOutcome::RunGateAnswered { outcome }
}

fn standing(state: RunState, ended_at: Option<Timestamp>) -> RunStanding {
    RunStanding { state, ended_at }
}

#[tokio::test]
async fn an_approval_takes_the_gate_off_and_follows_its_run() {
    let (mut rig, id) = Rig::waiting().await;
    let said = rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    assert_eq!(said, outcome(GateOutcome::Approved));
    assert_eq!(
        rig.source.calls(),
        [r#"answer 42 macos-signing Approve """#]
    );
    assert!(rig.gates().is_empty(), "the gate goes at once");
    let review = rig.review(id).expect("a review in its place");
    assert_eq!(review.answer, GateAnswer::Approve);
    assert_eq!(review.by, LOGIN);
    assert_eq!(review.phone, None);
    assert_eq!(review.at, NOW);
    assert_eq!(review.gate.environment, "macos-signing");
    assert_eq!(review.progress, None, "not read yet");

    // GitHub's list hasn't caught up: the run still waits there, same as
    // before. The gate stays off, and the repo is read afresh at once.
    {
        let mut state = rig.source.state();
        state.held.insert(42, Vec::new());
        state
            .standing
            .insert(42, ("s1".into(), standing(RunState::Running, None)));
        state.run_jobs.insert(
            42,
            (
                "j1".into(),
                vec![
                    JobProgress {
                        name: "sign-macos".into(),
                        state: RunState::Running,
                    },
                    JobProgress {
                        name: "sign-fleet".into(),
                        state: RunState::Queued,
                    },
                ],
            ),
        );
    }
    rig.watcher.look(NOW.after(Duration::from_secs(1))).await;
    assert_eq!(
        rig.source.calls(),
        ["waiting octo/app", "held 42", "standing 42", "jobs 42"],
        "the list read afresh, what holds the run read again, and the run followed"
    );
    assert!(rig.gates().is_empty());
    let progress = rig.review(id).unwrap().progress.expect("read");
    assert_eq!(progress.state, RunState::Running);
    assert_eq!(progress.job_count, 2);
    assert_eq!(progress.jobs[0].name, "sign-macos");
    assert_eq!(progress.ended_at, None);
}

#[tokio::test]
async fn a_later_job_that_asks_again_is_a_new_gate() {
    let (mut rig, id) = Rig::waiting().await;
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.reviewed_on_github();
    rig.source
        .state()
        .standing
        .insert(42, ("s1".into(), standing(RunState::Running, None)));
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.gates().is_empty());
    assert_eq!(rig.logged(), (1, 0), "the claim went with the gate");

    // Two more jobs reach the same environment in the same attempt.
    rig.wait_on("octo/app", "e3", vec![waiting(42, "t3")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    rig.watcher.look(NOW.after(MINUTE * 2)).await;
    let gates = rig.gates();
    assert_eq!(gates.len(), 1, "asked again");
    assert_eq!(gates[0].id, id, "the same environment of the same attempt");
    assert_eq!(rig.logged(), (2, 1), "and pushed again");
    assert!(
        rig.review(id).is_some(),
        "the first review still follows its run"
    );
}

#[tokio::test]
async fn a_job_that_asks_again_before_the_next_read_still_pushes() {
    let (mut rig, id) = Rig::waiting().await;
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.source
        .state()
        .standing
        .insert(42, ("s1".into(), standing(RunState::Waiting, None)));
    // GitHub took the approval, and two more jobs reached the environment
    // at once, so the run still waits on it.
    rig.wait_on("octo/app", "e2", vec![waiting(42, "t2")]);
    rig.watcher.look(NOW.after(Duration::from_secs(1))).await;
    assert_eq!(rig.gates().len(), 1, "asked again");
    assert_eq!(rig.logged(), (2, 1), "and pushed again");
}

#[tokio::test]
async fn a_phone_may_reject_but_approves_only_with_its_switch_and_the_setting() {
    let (rig, id) = Rig::waiting().await;
    let said = rig.answer(id, GateAnswer::Approve, "", phone(false)).await;
    assert_eq!(said, refused(PHONE_NEEDS_SWITCH));
    rig.settings(|settings| settings.phones_approve = false);
    let said = rig.answer(id, GateAnswer::Approve, "", phone(true)).await;
    assert_eq!(said, refused(PHONES_DONT_APPROVE));
    assert!(rig.source.calls().is_empty(), "nothing went to GitHub");
    assert_eq!(rig.gates().len(), 1);

    // Any paired phone may reject, whatever the settings say.
    let said = rig.answer(id, GateAnswer::Reject, "", phone(false)).await;
    assert_eq!(said, outcome(GateOutcome::Rejected));
    let review = rig.review(id).unwrap();
    assert_eq!(review.answer, GateAnswer::Reject);
    assert_eq!(review.phone, Some(PHONE.parse().unwrap()));
}

#[tokio::test]
async fn a_phone_with_its_switch_approves_by_default() {
    let (rig, id) = Rig::waiting().await;
    let said = rig.answer(id, GateAnswer::Approve, "", phone(true)).await;
    assert_eq!(said, outcome(GateOutcome::Approved));
}

#[tokio::test]
async fn a_comment_goes_trimmed_and_one_too_long_goes_nowhere() {
    let (rig, id) = Rig::waiting().await;
    let long = "a".repeat(MAX_GATE_COMMENT + 1);
    let said = rig.answer(id, GateAnswer::Reject, &long, Asker::App).await;
    assert!(matches!(said, ActionOutcome::Refused { .. }), "{said:?}");
    assert!(rig.source.calls().is_empty());

    let said = rig
        .answer(id, GateAnswer::Reject, "  Wrong tag \n", Asker::App)
        .await;
    assert_eq!(said, outcome(GateOutcome::Rejected));
    assert_eq!(
        rig.source.calls(),
        [r#"answer 42 macos-signing Reject "Wrong tag""#]
    );
}

#[tokio::test]
async fn a_refusal_says_why_and_keeps_the_gate() {
    let (mut rig, id) = Rig::waiting().await;
    for (refusal, said) in [
        (Refusal::NotGranted, GateOutcome::NotGranted),
        (Refusal::NotReviewer, GateOutcome::NotReviewer),
    ] {
        rig.source.state().refusal = Some(refusal);
        assert_eq!(
            rig.answer(id, GateAnswer::Approve, "", Asker::App).await,
            outcome(said)
        );
        assert_eq!(rig.gates().len(), 1);
        assert!(rig.review(id).is_none());
    }
    rig.source.state().refusal = Some(Refusal::Failed(ForgeError::Failed(
        "This device couldn't reach GitHub".into(),
    )));
    assert_eq!(
        rig.answer(id, GateAnswer::Approve, "", Asker::App).await,
        refused("This device couldn't reach GitHub")
    );

    // Someone answered first: the repo is read again at once, ETag or not.
    rig.source.state().refusal = Some(Refusal::AlreadyAnswered);
    assert_eq!(
        rig.answer(id, GateAnswer::Approve, "", Asker::App).await,
        outcome(GateOutcome::AlreadyAnswered)
    );
    rig.reviewed_on_github();
    rig.source.calls();
    rig.watcher.look(NOW.after(Duration::from_secs(1))).await;
    assert_eq!(rig.source.calls(), ["waiting octo/app"]);
    assert!(rig.gates().is_empty());
}

#[tokio::test]
async fn a_gate_gone_or_answered_already_says_so() {
    let (rig, id) = Rig::waiting().await;
    let other = RunGate::id_for(rig.hub.device().id, "github.com", "octo/app", 7, 1, "qa");
    assert_eq!(
        rig.answer(other, GateAnswer::Approve, "", Asker::App).await,
        outcome(GateOutcome::Gone)
    );
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.source.calls();
    assert_eq!(
        rig.answer(id, GateAnswer::Reject, "", phone(false)).await,
        outcome(GateOutcome::AlreadyAnswered)
    );
    assert!(rig.source.calls().is_empty(), "nothing went to GitHub");
}

#[tokio::test]
async fn a_finished_run_stays_on_its_card_as_long_as_the_setting_says() {
    let (mut rig, id) = Rig::waiting().await;
    rig.answer(id, GateAnswer::Reject, "", Asker::App).await;
    rig.reviewed_on_github();
    let ended = NOW.after(MINUTE);
    rig.source
        .state()
        .standing
        .insert(42, ("s1".into(), standing(RunState::Failed, Some(ended))));
    let wait = rig.watcher.look(ended).await;
    let progress = rig.review(id).unwrap().progress.unwrap();
    assert_eq!(progress.state, RunState::Failed);
    assert_eq!(progress.ended_at, Some(ended));
    assert!(wait <= MINUTE);

    // Not read again once it ended; it goes an hour after, the default.
    rig.source.calls();
    rig.watcher.look(ended.after(MINUTE * 30)).await;
    assert!(!rig
        .source
        .calls()
        .iter()
        .any(|call| call.starts_with("standing")));
    assert!(rig.review(id).is_some());
    rig.watcher.look(ended.after(MINUTE * 60)).await;
    assert!(rig.review(id).is_none());
}

#[tokio::test]
async fn with_no_time_set_a_finished_run_goes_as_it_ends() {
    let (mut rig, id) = Rig::waiting().await;
    rig.settings(|settings| settings.finished_minutes = 0);
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.reviewed_on_github();
    rig.source
        .state()
        .standing
        .insert(42, ("s1".into(), standing(RunState::Succeeded, None)));
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.review(id).is_none());
}

#[tokio::test]
async fn a_run_that_went_away_takes_its_review() {
    let (mut rig, id) = Rig::waiting().await;
    rig.answer(id, GateAnswer::Approve, "", Asker::App).await;
    rig.reviewed_on_github();
    // The fake has no standing for run 42: GitHub answers 404.
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.review(id).is_none());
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

/// A GitLab beside GitHub: gitlab.com, where you're signed in as octo and
/// group/app's deploy waits on you.
fn gitlab_source() -> Arc<FakeGates> {
    let source = Arc::new(FakeGates::default());
    {
        let mut state = source.state();
        state.gitlab = true;
        state.reach = Reach {
            reader: true,
            asks_runs: Some(true),
            login: Some(LOGIN.into()),
            repos: vec![repo("https://gitlab.com/group/app.git")],
            ..Reach::default()
        };
        state
            .environments
            .insert("group/app".into(), vec!["production".into()]);
        state
            .waiting
            .insert("group/app".into(), ("g1".into(), vec![waiting(77, "t1")]));
        state.held.insert(
            77,
            vec![Held {
                kind: GateKind::ManualJob,
                environment: "deploy".into(),
                ..held("production", true)
            }],
        );
    }
    source
}

#[tokio::test]
async fn each_forge_is_watched_on_its_own_and_answered_by_its_own_source() {
    let mut rig = Rig::new();
    rig.wait_on("octo/app", "e1", vec![waiting(42, "t1")]);
    rig.source
        .state()
        .held
        .insert(42, vec![held("macos-signing", true)]);
    let gitlab = gitlab_source();
    rig.watcher = Watcher::with_sources(
        rig.hub.clone(),
        rig.db.clone(),
        vec![rig.source.clone(), gitlab.clone()],
    );
    rig.watcher.look(NOW).await;
    let gates = rig.gates();
    let forges: Vec<(Forge, &str)> = gates
        .iter()
        .map(|gate| (gate.forge, gate.environment.as_str()))
        .collect();
    assert_eq!(
        forges,
        [(Forge::Gitlab, "deploy"), (Forge::Github, "macos-signing")]
    );
    let watch = rig.watch();
    assert_eq!(watch.state, WatchState::Watching);
    assert_eq!(watch.hosts.len(), 1);
    assert_eq!(watch.hosts[0].host, "gitlab.com");
    assert_eq!(watch.hosts[0].state, WatchState::Watching);
    assert_eq!(watch.repos.len(), 2);

    // An answer goes to the gate's own forge.
    let manual = gates[0].id;
    rig.source.calls();
    gitlab.calls();
    let said = rig
        .answer(manual, GateAnswer::Approve, "", Asker::App)
        .await;
    assert_eq!(said, outcome(GateOutcome::Approved));
    assert!(rig.source.calls().is_empty());
    assert_eq!(gitlab.calls(), [r#"answer 77 deploy Approve """#]);

    // Signed out of GitHub, GitLab's watch goes on.
    rig.source.state().reach.login = None;
    gitlab
        .state()
        .held
        .insert(77, vec![held("production", true)]);
    gitlab
        .state()
        .waiting
        .insert("group/app".into(), ("g2".into(), vec![waiting(77, "t2")]));
    rig.watcher.look(NOW.after(MINUTE)).await;
    let gates = rig.gates();
    assert_eq!(gates.len(), 1);
    assert_eq!(gates[0].forge, Forge::Gitlab);
    let watch = rig.watch();
    assert_eq!(watch.state, WatchState::Off);
    assert_eq!(watch.hosts[0].state, WatchState::Watching);
}

#[tokio::test]
async fn a_manual_job_turned_down_is_left_with_no_review() {
    let mut rig = Rig::new();
    let gitlab = gitlab_source();
    rig.watcher = Watcher::with_sources(
        rig.hub.clone(),
        rig.db.clone(),
        vec![rig.source.clone(), gitlab.clone()],
    );
    rig.watcher.look(NOW).await;
    let gate = rig.gates().remove(0);
    let said = rig
        .answer(gate.id, GateAnswer::Reject, "", Asker::App)
        .await;
    assert_eq!(said, outcome(GateOutcome::Left));
    assert!(rig.gates().is_empty());
    assert!(rig.review(gate.id).is_none());
    // The list still has it; it stays off, and isn't pushed again.
    rig.watcher.look(NOW.after(MINUTE)).await;
    assert!(rig.gates().is_empty());
    assert_eq!(
        rig.logged(),
        (1, 2),
        "its push and the note that you left it"
    );
}
