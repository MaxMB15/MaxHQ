// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's runs that wait on you, against a fake GitLab on 127.0.0.1: a
//! deployment held for approval, manual jobs, approving and rejecting, the
//! refusals, and the watch over them, muted and read-only too.

use std::sync::Arc;

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_protocol::gitlab::ForgeHostSetup;
use maxhq_protocol::ids::ProjectId;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{DeviceSettings, Project};
use maxhq_protocol::run_gates::{
    GateAnswer, GateKind, GateOutcome, HeldBack, ManualJobs, RunGate, RunGateSettings,
    RunGateWatch, RunReview, RunState, WatchState,
};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use serde_json::{json, Value};

use super::super::fake::{Fake, CLIENT_ID, LOGIN};
use super::super::Glab;
use super::GitlabGates;
use crate::db::Db;
use crate::run_gates::source::{GateSource, Refusal};
use crate::run_gates::{Asker, Watcher};
use crate::secrets::chatgpt::Issuer;
use crate::secrets::github::RunError;
use crate::secrets::testing::{hub, Clock, UNUSED_ISSUER};
use crate::secrets::{github, Fetched, Secrets, DIR};
use crate::testing::TempDir;

/// When the tests run, as the store's clock says.
const NOW: &str = "2026-12-14T12:00:00Z";
/// The pipeline a deployment waits in, and the deployment and its job.
const RELEASE: u64 = 501;
const DEPLOYMENT: u64 = 9;
const DEPLOY_JOB: u64 = 77;
/// The pipeline with manual jobs, the one it waits on and an optional one.
const BUILD: u64 = 502;
const BLOCKING_JOB: u64 = 88;
const OPTIONAL_JOB: u64 = 89;

struct Rig {
    _temp: TempDir,
    fake: Fake,
    secrets: Secrets,
    gates: Arc<GitlabGates>,
}

impl Rig {
    /// Signed in to the fake as octo, with a token that may approve, and a
    /// project on it that MaxHQ knows, where you're a Developer.
    async fn new() -> Self {
        Self::signed_in(false).await
    }

    async fn signed_in(read_only: bool) -> Self {
        let fake = Fake::start().await;
        let temp = TempDir::new();
        let clock = Clock::at(NOW);
        let secrets = Secrets::open_with(
            temp.path().join(DIR),
            hub(),
            github::Api::local("http://127.0.0.1:9"),
            github::Gh::fake(|_| Err(RunError::Missing)),
            Issuer::local(UNUSED_ISSUER),
            clock.now(),
        )
        .unwrap();
        secrets
            .set_glab(Glab::fake(|_| Err(RunError::Missing)))
            .await;
        let scopes: &[&'static str] = if read_only { &["read_api"] } else { &["api"] };
        let token = fake.token(scopes);
        let signed = secrets
            .set_forge_token(
                Forge::Gitlab,
                fake.host(),
                Secret::new(token),
                ForgeHostSetup {
                    url: Some(fake.url.clone()),
                    client_id: Some(CLIENT_ID.to_owned()),
                    read_only,
                    ca_cert: None,
                },
            )
            .await;
        assert_eq!(signed, ActionOutcome::Done);
        secrets.inner.hub.apply([Change::Upsert {
            value: Entity::Project(Project {
                id: ProjectId::derive("app"),
                name: "App".into(),
                repo: Some(format!("https://{}/group/app.git", fake.host())),
                default_vendor: None,
                default_account: None,
                default_workspace: None,
                forge: Some(Forge::Gitlab),
                web_url: None,
            }),
        }]);
        fake.state().project = json!({
            "default_branch": "main",
            "squash_option": "default_off",
            "allow_pipeline_trigger_approve_deployment": false,
            "permissions": { "project_access": { "access_level": 30 }, "group_access": null },
        });
        let gates = Arc::new(GitlabGates::new(secrets.clone()));
        Self {
            _temp: temp,
            fake,
            secrets,
            gates,
        }
    }

    fn repo(&self) -> RepoRef {
        RepoRef::at(Some(&self.fake.host()), "group/app").expect("the host is known")
    }

    /// A release pipeline whose deploy to production waits for approval
    /// from a rule that names you, started by `actor`.
    fn deployment_waits(&self, actor: &str, summary: Value) {
        let mut state = self.fake.state();
        state
            .gates
            .pipelines
            .insert(RELEASE, pipeline(RELEASE, "v1.2.0", "running", actor));
        let job = job(DEPLOY_JOB, RELEASE, "v1.2.0", "deploy", false, actor);
        state.gates.jobs.push(job.clone());
        state.gates.deployments.push(json!({
            "id": DEPLOYMENT,
            "iid": 3,
            "ref": "v1.2.0",
            "sha": "4f1c2a9e0b",
            "status": "blocked",
            "created_at": "2026-12-14T11:50:00Z",
            "user": { "username": actor },
            "environment": { "id": 4, "name": "production" },
            "deployable": job,
            "approval_summary": summary,
        }));
    }

    /// A build pipeline on main that waits on its blocking manual job, with
    /// an optional one beside it.
    fn manual_jobs_wait(&self) {
        let mut state = self.fake.state();
        state
            .gates
            .pipelines
            .insert(BUILD, pipeline(BUILD, "main", "manual", "someone"));
        state.gates.jobs.push(job(
            BLOCKING_JOB,
            BUILD,
            "main",
            "deploy-staging",
            false,
            "someone",
        ));
        state.gates.jobs.push(job(
            OPTIONAL_JOB,
            BUILD,
            "main",
            "rebuild-cache",
            true,
            "someone",
        ));
    }

    fn settings(&self, change: impl FnOnce(&mut RunGateSettings)) {
        let hub = &self.secrets.inner.hub;
        let Some(Entity::DeviceSettings(mut settings)) =
            hub.get(&EntityKey::DeviceSettings(hub.device().id))
        else {
            panic!("the hub has settings");
        };
        change(&mut settings.run_gates);
        let settings: DeviceSettings = settings.clamped();
        hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
    }

    /// The one run that waits, as the source lists it.
    async fn waiting(&self) -> Vec<maxhq_protocol::run_gates::GateRun> {
        match self.gates.waiting(&self.repo(), None).await.unwrap() {
            Fetched::Fresh { value, .. } => value.into_iter().map(|waiting| waiting.run).collect(),
            Fetched::Unchanged => panic!("a first read is fresh"),
        }
    }
}

/// A pipeline as REST gives it.
fn pipeline(id: u64, reference: &str, status: &str, actor: &str) -> Value {
    json!({
        "id": id,
        "iid": id - 400,
        "ref": reference,
        "sha": "4f1c2a9e0b",
        "status": status,
        "source": "push",
        "created_at": "2026-12-14T11:45:00Z",
        "updated_at": "2026-12-14T11:55:00Z",
        "finished_at": null,
        "web_url": format!("https://gitlab.example.test/group/app/-/pipelines/{id}"),
        "user": { "username": actor },
    })
}

/// A manual job as the jobs lists give it.
fn job(id: u64, pipeline: u64, reference: &str, name: &str, optional: bool, actor: &str) -> Value {
    json!({
        "id": id,
        "name": name,
        "status": "manual",
        "stage": "deploy",
        "ref": reference,
        "allow_failure": optional,
        "created_at": "2026-12-14T11:50:00Z",
        "web_url": format!("https://gitlab.example.test/group/app/-/jobs/{id}"),
        "commit": { "id": "4f1c2a9e0b", "short_id": "4f1c2a9", "title": "Release 1.2" },
        "user": { "username": actor },
        "pipeline": {
            "id": pipeline,
            "iid": pipeline - 400,
            "ref": reference,
            "sha": "4f1c2a9e0b",
            "status": "manual",
            "created_at": "2026-12-14T11:45:00Z",
        },
    })
}

/// An approval summary with one rule naming user `user`, which needs
/// `required` approvals.
fn summary(user: u64, required: u64) -> Value {
    json!({ "rules": [{
        "user_id": user,
        "group_id": null,
        "access_level": null,
        "access_level_description": "octo",
        "required_approvals": required,
        "deployment_approvals": [],
    }] })
}

#[tokio::test]
async fn a_signed_in_host_reaches_the_projects_maxhq_knows_there() {
    let rig = Rig::new().await;
    let reach = rig.gates.reach().await;
    let [reach] = reach.as_slice() else {
        panic!("one host: {reach:?}");
    };
    assert_eq!(reach.host, rig.fake.host());
    assert_eq!(reach.login.as_deref(), Some(LOGIN));
    assert!(!reach.read_only);
    assert_eq!(reach.repos, [rig.repo()]);

    let found = rig.gates.sweep(&rig.repo(), LOGIN).await.unwrap();
    let found = found.expect("a Developer may run its jobs");
    assert!(found.manual_jobs);
    assert!(found.environments.is_empty(), "a role that can't list them");

    // Protected environments whose rules name you are listed where you may.
    rig.fake.state().gates.protected = Some(vec![
        json!({ "name": "production", "approval_rules": [{ "user_id": 7, "required_approvals": 1 }] }),
        json!({ "name": "qa", "approval_rules": [{ "user_id": 99, "required_approvals": 1 }] }),
    ]);
    rig.secrets.gitlab().cache.lock().unwrap().forget(|_| true);
    let found = rig.gates.sweep(&rig.repo(), LOGIN).await.unwrap().unwrap();
    assert_eq!(found.environments, ["production"]);

    // A Reporter can't run jobs, so the project isn't watched.
    rig.fake.state().project["permissions"]["project_access"]["access_level"] = json!(20);
    rig.secrets.gitlab().cache.lock().unwrap().forget(|_| true);
    assert_eq!(rig.gates.sweep(&rig.repo(), LOGIN).await.unwrap(), None);
}

#[tokio::test]
async fn a_blocked_deployment_waits_on_you_and_approving_runs_its_job() {
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 1));
    let runs = rig.waiting().await;
    let [run] = runs.as_slice() else {
        panic!("one run: {runs:?}");
    };
    assert_eq!(run.id, RELEASE);
    assert_eq!(run.number, RELEASE - 400);
    assert_eq!(run.ref_name.as_deref(), Some("v1.2.0"));
    assert_eq!(run.title, "Release 1.2");
    assert_eq!(run.actor.as_deref(), Some("someone"));

    // Nothing changed: the list is unchanged, though GitLab counted it.
    let Fetched::Fresh { etag, .. } = rig.gates.waiting(&rig.repo(), None).await.unwrap() else {
        panic!("fresh");
    };
    assert!(matches!(
        rig.gates
            .waiting(&rig.repo(), etag.as_deref())
            .await
            .unwrap(),
        Fetched::Unchanged
    ));

    let held = rig.gates.held(&rig.repo(), run, LOGIN).await.unwrap();
    let [held] = held.as_slice() else {
        panic!("one gate: {held:?}");
    };
    assert_eq!(held.kind, GateKind::EnvironmentReview);
    assert_eq!(held.environment, "production");
    assert_eq!(held.jobs, ["deploy"]);
    assert!(held.for_you && held.you_may_review);
    assert_eq!(held.held_back, None);
    assert_eq!(held.reviewers, ["octo"]);
    assert!(held.url.ends_with("/-/environments/4"), "{}", held.url);

    let said = rig
        .gates
        .answer(
            &rig.repo(),
            run,
            GateKind::EnvironmentReview,
            "Production",
            GateAnswer::Approve,
            "",
        )
        .await;
    assert_eq!(said, Ok(LOGIN.to_owned()));
    let state = rig.fake.state();
    assert_eq!(state.gates.approvals.len(), 1);
    assert_eq!(state.gates.approvals[0].0, DEPLOYMENT);
    assert_eq!(
        state.gates.approvals[0].1,
        json!({ "status": "approved" }),
        "no comment you didn't type"
    );
    assert_eq!(state.gates.played, [DEPLOY_JOB], "GitLab leaves it waiting");
}

#[tokio::test]
async fn an_approval_others_still_owe_leaves_the_job_and_start_approved_can_be_off() {
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 2));
    let run = rig.waiting().await.remove(0);
    rig.gates
        .answer(
            &rig.repo(),
            &run,
            GateKind::EnvironmentReview,
            "production",
            GateAnswer::Approve,
            "Looks right",
        )
        .await
        .unwrap();
    assert!(
        rig.fake.state().gates.played.is_empty(),
        "it waits on one more"
    );
    // Now yours is in, it no longer waits on you.
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    assert!(!held[0].for_you);

    let rig = Rig::new().await;
    rig.settings(|settings| settings.start_approved = false);
    rig.deployment_waits("someone", summary(7, 1));
    let run = rig.waiting().await.remove(0);
    rig.gates
        .answer(
            &rig.repo(),
            &run,
            GateKind::EnvironmentReview,
            "production",
            GateAnswer::Approve,
            "",
        )
        .await
        .unwrap();
    assert!(
        rig.fake.state().gates.played.is_empty(),
        "Settings say not to"
    );
}

#[tokio::test]
async fn a_rejection_carries_your_comment_and_runs_nothing() {
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 1));
    let run = rig.waiting().await.remove(0);
    let said = rig
        .gates
        .answer(
            &rig.repo(),
            &run,
            GateKind::EnvironmentReview,
            "production",
            GateAnswer::Reject,
            "Wrong tag",
        )
        .await;
    assert_eq!(said, Ok(LOGIN.to_owned()));
    let state = rig.fake.state();
    assert_eq!(
        state.gates.approvals[0].1,
        json!({ "status": "rejected", "comment": "Wrong tag" })
    );
    assert!(state.gates.played.is_empty());
}

#[tokio::test]
async fn refusals_say_why() {
    let answer = |rig: &Rig, run| {
        let gates = rig.gates.clone();
        let repo = rig.repo();
        async move {
            gates
                .answer(
                    &repo,
                    &run,
                    GateKind::EnvironmentReview,
                    "production",
                    GateAnswer::Approve,
                    "",
                )
                .await
        }
    };

    // GitLab won't let you.
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 1));
    let run = rig.waiting().await.remove(0);
    rig.fake.state().gates.refuse = Some((403, "403 Forbidden"));
    assert_eq!(answer(&rig, run.clone()).await, Err(Refusal::NotReviewer));
    // You answered already, on GitLab.
    rig.fake.state().gates.refuse = Some((400, "You have already approved the deployment"));
    assert_eq!(
        answer(&rig, run.clone()).await,
        Err(Refusal::AlreadyAnswered)
    );
    // Someone answered first: it's no longer held.
    rig.fake.state().gates.refuse = None;
    rig.fake.state().gates.deployments[0]["status"] = json!("created");
    assert_eq!(
        answer(&rig, run.clone()).await,
        Err(Refusal::AlreadyAnswered)
    );
    // The pipeline is gone.
    rig.fake.state().gates.pipelines.clear();
    assert_eq!(answer(&rig, run).await, Err(Refusal::Gone));

    // The plan has no deployment approvals: the card says so, and an
    // answer is refused before anything goes.
    let rig = Rig::new().await;
    rig.deployment_waits("someone", Value::Null);
    let run = rig.waiting().await.remove(0);
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    assert_eq!(held[0].held_back, Some(HeldBack::NoPlan));
    assert!(held[0].for_you && !held[0].you_may_review);
    assert_eq!(answer(&rig, run).await, Err(Refusal::NotOnPlan));
    assert!(rig.fake.state().gates.approvals.is_empty());

    // You started the pipeline, and the project doesn't let you approve it.
    let rig = Rig::new().await;
    rig.deployment_waits(LOGIN, summary(7, 1));
    let run = rig.waiting().await.remove(0);
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    assert_eq!(held[0].held_back, Some(HeldBack::OwnPipeline));
    assert!(!held[0].you_may_review);

    // A rule that names someone else doesn't wait on you.
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(99, 1));
    let run = rig.waiting().await.remove(0);
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    assert!(!held[0].for_you);

    // A token GitLab gave only the right to read can't approve.
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 1));
    let run = rig.waiting().await.remove(0);
    for scopes in rig.fake.state().tokens.values_mut() {
        *scopes = vec!["read_api"];
    }
    assert_eq!(answer(&rig, run).await, Err(Refusal::NotGranted));
}

#[tokio::test]
async fn a_blocking_manual_job_is_run_and_one_left_waits() {
    let rig = Rig::new().await;
    rig.manual_jobs_wait();
    let run = rig.waiting().await.remove(0);
    assert_eq!(run.id, BUILD);
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    let names: Vec<&str> = held.iter().map(|held| held.environment.as_str()).collect();
    assert_eq!(
        names,
        ["deploy-staging"],
        "only the one the pipeline waits on"
    );
    assert_eq!(held[0].kind, GateKind::ManualJob);
    assert!(held[0].you_may_review);
    assert!(held[0].url.ends_with(&format!("/-/jobs/{BLOCKING_JOB}")));

    // Turned down, it's left: nothing goes to GitLab.
    let answer = |answer| {
        let gates = rig.gates.clone();
        let repo = rig.repo();
        let run = run.clone();
        async move {
            gates
                .answer(
                    &repo,
                    &run,
                    GateKind::ManualJob,
                    "deploy-staging",
                    answer,
                    "",
                )
                .await
        }
    };
    assert_eq!(answer(GateAnswer::Reject).await, Ok(LOGIN.to_owned()));
    assert!(rig.fake.state().gates.played.is_empty());
    assert_eq!(answer(GateAnswer::Approve).await, Ok(LOGIN.to_owned()));
    assert_eq!(rig.fake.state().gates.played, [BLOCKING_JOB]);
    // It runs now, so it no longer waits.
    assert_eq!(
        answer(GateAnswer::Approve).await,
        Err(Refusal::AlreadyAnswered)
    );
}

#[tokio::test]
async fn settings_say_which_manual_jobs_count() {
    let rig = Rig::new().await;
    rig.manual_jobs_wait();
    let run = rig.waiting().await.remove(0);
    rig.settings(|settings| settings.manual_jobs = ManualJobs::All);
    let held = rig.gates.held(&rig.repo(), &run, LOGIN).await.unwrap();
    assert_eq!(held.len(), 2, "the optional one too");
    rig.settings(|settings| settings.manual_jobs = ManualJobs::Off);
    assert!(rig
        .gates
        .held(&rig.repo(), &run, LOGIN)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn only_the_newest_young_pipeline_of_each_ref_counts() {
    let rig = Rig::new().await;
    rig.manual_jobs_wait();
    {
        let mut state = rig.fake.state();
        // An older pipeline on main that also waits.
        state
            .gates
            .pipelines
            .insert(400, pipeline(400, "main", "manual", "someone"));
        state
            .gates
            .jobs
            .push(job(60, 400, "main", "deploy-staging", false, "someone"));
        // A pipeline on a branch from three weeks ago.
        let mut old = job(61, 401, "old-branch", "deploy-staging", false, "someone");
        old["pipeline"]["created_at"] = json!("2026-11-20T10:00:00Z");
        state.gates.jobs.push(old);
    }
    let ids: Vec<u64> = rig.waiting().await.iter().map(|run| run.id).collect();
    assert_eq!(ids, [BUILD]);

    rig.settings(|settings| settings.pipeline_days = 0);
    let ids: Vec<u64> = rig.waiting().await.iter().map(|run| run.id).collect();
    assert_eq!(ids, [401, BUILD], "with no age limit the old branch counts");
}

#[tokio::test]
async fn a_run_you_answered_is_followed_to_its_end() {
    let rig = Rig::new().await;
    rig.deployment_waits("someone", summary(7, 1));
    let run = rig.waiting().await.remove(0);
    {
        let mut state = rig.fake.state();
        state.gates.pipelines.get_mut(&RELEASE).unwrap()["status"] = json!("success");
        state.gates.pipelines.get_mut(&RELEASE).unwrap()["finished_at"] =
            json!("2026-12-14T12:10:00Z");
        state.gates.jobs[0]["status"] = json!("success");
    }
    let Fetched::Fresh { value, etag } = rig.gates.standing(&rig.repo(), &run, None).await.unwrap()
    else {
        panic!("fresh");
    };
    assert_eq!(value.state, RunState::Succeeded);
    assert!(value.ended_at.is_some());
    assert!(matches!(
        rig.gates
            .standing(&rig.repo(), &run, etag.as_deref())
            .await
            .unwrap(),
        Fetched::Unchanged
    ));
    let Fetched::Fresh { value, .. } = rig.gates.jobs(&rig.repo(), &run, None).await.unwrap()
    else {
        panic!("fresh");
    };
    assert_eq!(value.len(), 1);
    assert_eq!(value[0].name, "deploy");
    assert_eq!(value[0].state, RunState::Succeeded);
}

#[tokio::test]
async fn a_sign_in_that_only_reads_shows_its_gates_but_cant_answer() {
    let rig = Rig::signed_in(true).await;
    let reach = rig.gates.reach().await;
    assert!(reach[0].read_only);
    rig.manual_jobs_wait();
    let run = rig.waiting().await.remove(0);
    let said = rig
        .gates
        .answer(
            &rig.repo(),
            &run,
            GateKind::ManualJob,
            "deploy-staging",
            GateAnswer::Approve,
            "",
        )
        .await;
    let Err(Refusal::Failed(err)) = said else {
        panic!("a read-only sign-in can't answer: {said:?}");
    };
    assert!(err.to_string().contains("only reads"), "{err}");
    assert!(rig.fake.state().gates.played.is_empty());
}

// The watch over GitLab's gates.

struct Watch {
    rig: Rig,
    db: Db,
    watcher: Watcher,
}

impl Watch {
    async fn new(read_only: bool) -> Self {
        let rig = Rig::signed_in(read_only).await;
        let db = Db::open_in_memory().unwrap();
        let watcher = Watcher::new(rig.secrets.inner.hub.clone(), db.clone(), rig.gates.clone());
        Self { rig, db, watcher }
    }

    fn now(&self) -> Timestamp {
        crate::secrets::testing::at(NOW)
    }

    fn gates(&self) -> Vec<RunGate> {
        let mut gates = self.rig.secrets.inner.hub.pick(|entity| match entity {
            Entity::RunGate(gate) => Some(gate.clone()),
            _ => None,
        });
        gates.sort_by(|a, b| a.environment.cmp(&b.environment));
        gates
    }

    fn watch(&self) -> RunGateWatch {
        let hub = &self.rig.secrets.inner.hub;
        match hub.get(&EntityKey::RunGateWatch(hub.device().id)) {
            Some(Entity::RunGateWatch(watch)) => watch,
            other => panic!("no watch: {other:?}"),
        }
    }

    fn review(&self, gate: &RunGate) -> Option<RunReview> {
        match self
            .rig
            .secrets
            .inner
            .hub
            .get(&EntityKey::RunReview(gate.id))
        {
            Some(Entity::RunReview(review)) => Some(review),
            _ => None,
        }
    }
}

#[tokio::test]
async fn the_watch_shows_gitlab_gates_in_its_hosts_and_mutes_them() {
    let mut watch = Watch::new(false).await;
    watch.rig.deployment_waits("someone", summary(7, 1));
    watch.rig.manual_jobs_wait();
    let now = watch.now();
    watch.watcher.look(now).await;
    let gates = watch.gates();
    let kinds: Vec<(&str, GateKind)> = gates
        .iter()
        .map(|gate| (gate.environment.as_str(), gate.kind))
        .collect();
    assert_eq!(
        kinds,
        [
            ("deploy-staging", GateKind::ManualJob),
            ("production", GateKind::EnvironmentReview)
        ]
    );
    assert!(gates.iter().all(|gate| gate.forge == Forge::Gitlab));
    assert!(gates.iter().all(|gate| gate.host == watch.rig.fake.host()));
    let seen = watch.watch();
    assert_eq!(seen.state, WatchState::NoApp, "GitHub's own fields");
    let [host] = seen.hosts.as_slice() else {
        panic!("one host: {:?}", seen.hosts);
    };
    assert_eq!(host.state, WatchState::Watching);
    assert_eq!(host.login.as_deref(), Some(LOGIN));
    assert!(!host.read_only);
    assert_eq!(seen.repos.len(), 1);
    assert!(seen.repos[0].manual_jobs);

    let host_name = watch.rig.fake.host();
    watch
        .rig
        .settings(|run_gates| run_gates.muted = vec![format!("{host_name}/Group/App")]);
    watch
        .watcher
        .look(now.after(std::time::Duration::from_secs(60)))
        .await;
    assert!(watch.gates().is_empty());
    assert!(watch.watch().repos[0].muted);
}

#[tokio::test]
async fn approving_from_the_watch_follows_the_pipeline() {
    let mut watch = Watch::new(false).await;
    watch.rig.deployment_waits("someone", summary(7, 1));
    let now = watch.now();
    watch.watcher.look(now).await;
    let gate = watch.gates().remove(0);
    let said = watch
        .watcher
        .answers()
        .answer(gate.id, GateAnswer::Approve, "", Asker::App, now)
        .await;
    assert_eq!(
        said,
        ActionOutcome::RunGateAnswered {
            outcome: GateOutcome::Approved
        }
    );
    assert!(watch.gates().is_empty());
    assert_eq!(watch.rig.fake.state().gates.played, [DEPLOY_JOB]);
    watch
        .watcher
        .look(now.after(std::time::Duration::from_secs(1)))
        .await;
    assert!(watch.gates().is_empty(), "no longer held");
    let review = watch.review(&gate).expect("a review in its place");
    assert_eq!(review.by, LOGIN);
    let progress = review.progress.expect("the pipeline read");
    assert_eq!(progress.state, RunState::Running);
}

#[tokio::test]
async fn a_manual_job_you_left_stays_off_until_it_no_longer_waits() {
    let mut watch = Watch::new(false).await;
    watch.rig.manual_jobs_wait();
    let now = watch.now();
    watch.watcher.look(now).await;
    let gate = watch.gates().remove(0);
    let said = watch
        .watcher
        .answers()
        .answer(gate.id, GateAnswer::Reject, "", Asker::App, now)
        .await;
    assert_eq!(
        said,
        ActionOutcome::RunGateAnswered {
            outcome: GateOutcome::Left
        }
    );
    assert!(watch.gates().is_empty());
    assert!(watch.review(&gate).is_none(), "nothing moved, so no review");
    assert!(watch.rig.fake.state().gates.played.is_empty());

    let later = now.after(std::time::Duration::from_secs(60));
    watch.watcher.look(later).await;
    assert!(watch.gates().is_empty(), "it still waits, and stays off");

    // A restart remembers it.
    watch.watcher = Watcher::new(
        watch.rig.secrets.inner.hub.clone(),
        watch.db.clone(),
        watch.rig.gates.clone(),
    );
    watch
        .watcher
        .look(later.after(std::time::Duration::from_secs(60)))
        .await;
    assert!(watch.gates().is_empty(), "remembered across a restart");

    // Someone ran it on GitLab, and a later pipeline waits on it again.
    {
        let mut state = watch.rig.fake.state();
        state
            .gates
            .jobs
            .iter_mut()
            .for_each(|job| job["status"] = json!("success"));
    }
    watch
        .watcher
        .look(later.after(std::time::Duration::from_secs(120)))
        .await;
    let left: u32 = watch
        .db
        .lock()
        .query_row(
            "SELECT COUNT(*) FROM run_gates WHERE id LIKE 'left:%'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(left, 0, "forgotten once it no longer waits");
}

#[tokio::test]
async fn a_sign_in_that_only_reads_watches_only_once_picked() {
    let mut watch = Watch::new(true).await;
    watch.rig.manual_jobs_wait();
    let now = watch.now();
    watch.watcher.look(now).await;
    assert!(watch.gates().is_empty());
    assert_eq!(watch.watch().hosts[0].state, WatchState::Off);
    assert!(watch.watch().hosts[0].read_only);

    watch.rig.settings(|settings| settings.watch = Some(true));
    watch
        .watcher
        .look(now.after(std::time::Duration::from_secs(60)))
        .await;
    assert_eq!(watch.watch().hosts[0].state, WatchState::Watching);
    assert_eq!(watch.gates().len(), 1, "shown, to open on GitLab");
}
