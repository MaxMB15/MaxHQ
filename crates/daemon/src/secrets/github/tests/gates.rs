// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The watch for runs that wait on you, reading the fake GitHub.

use std::sync::Arc;

use maxhq_protocol::run_gates::{GateKind, GateRun, RunGate, WatchState};

use super::*;
use crate::db::Db;
use crate::forge::ForgeError;
use crate::run_gates::source::{GateSource, Waiting};
use crate::run_gates::Watcher;
use crate::secrets::GITHUB_USER_FILE;

const USER_TOKEN: &str = "ghu_test-not-a-real-user-token";
const YOU: &str = "you";

fn repo() -> RepoRef {
    RepoRef::parse("octo/maxhq").unwrap()
}

/// An environment with required reviewers, each `("User", login)` or
/// `("Team", name)`.
fn environment(name: &str, reviewers: &[(&str, &str)]) -> Value {
    let reviewers: Vec<Value> = reviewers
        .iter()
        .map(|(kind, who)| match *kind {
            "Team" => json!({ "type": "Team", "reviewer": { "name": who, "slug": who } }),
            _ => json!({ "type": "User", "reviewer": { "login": who } }),
        })
        .collect();
    let mut rules = vec![json!({ "type": "branch_policy" })];
    if !reviewers.is_empty() {
        rules.push(json!({
            "type": "required_reviewers",
            "prevent_self_review": false,
            "reviewers": reviewers,
        }));
    }
    json!({ "id": 1, "name": name, "protection_rules": rules })
}

fn waiting_run(id: u64, updated: &str) -> Value {
    json!({
        "id": id,
        "name": "Release",
        "display_title": "chore(release): v0.1.12",
        "head_branch": "v0.1.12",
        "head_sha": "4f1c2a9e",
        "path": ".github/workflows/release.yml",
        "run_number": 58,
        "run_attempt": 1,
        "event": "push",
        "status": "waiting",
        "actor": { "login": YOU },
        "triggering_actor": { "login": YOU },
        "html_url": format!("https://github.com/octo/maxhq/actions/runs/{id}"),
        "updated_at": updated,
    })
}

/// A rig whose App reads Actions where octo installed it, with you signed
/// in, `macos-signing` naming you on octo/maxhq, and run 42 waiting there
/// for it and for a wait timer.
async fn rig() -> Rig {
    let rig = Rig::new().await;
    {
        let mut state = rig.fake.state();
        state.app_actions = true;
        for install in &mut state.installations {
            install.reads = install.owner == "octo";
        }
        state.users.insert(USER_TOKEN.to_owned(), YOU.to_owned());
        state.environments.insert(
            "octo/maxhq".into(),
            vec![
                environment("macos-signing", &[("User", YOU)]),
                environment("preview", &[]),
                environment("production", &[("User", "someone")]),
            ],
        );
        state.environments.insert(
            "octo/comet".into(),
            vec![environment("qa", &[("Team", "release")])],
        );
        state.waiting.insert(
            "octo/maxhq".into(),
            vec![waiting_run(42, "2026-10-25T11:00:00Z")],
        );
        state.pending.insert(
            42,
            vec![
                json!({
                    "environment": { "id": 1, "name": "macos-signing" },
                    "wait_timer": 0,
                    "current_user_can_approve": true,
                    "reviewers": [{ "type": "User", "reviewer": { "login": YOU } }],
                }),
                json!({
                    "environment": { "id": 2, "name": "preview" },
                    "wait_timer": 30,
                    "current_user_can_approve": false,
                    "reviewers": [],
                }),
            ],
        );
        state.jobs.insert(
            42,
            vec![
                json!({ "name": "sign-macos", "status": "waiting", "created_at": "2026-10-25T10:50:00Z" }),
                json!({ "name": "sign-fleet", "status": "waiting", "created_at": "2026-10-25T10:45:00Z" }),
                json!({ "name": "build", "status": "completed", "created_at": "2026-10-25T10:00:00Z" }),
            ],
        );
    }
    assert_eq!(rig.set(), ActionOutcome::Done);
    rig.secrets.check_github().await;
    let session = json!({
        "access_token": USER_TOKEN,
        "login": YOU,
        "user_id": 1,
        "client_id": super::super::fake::CLIENT_ID,
        "signed_in_at": 1,
    });
    rig.secrets
        .inner
        .folder
        .write(GITHUB_USER_FILE, session.to_string().as_bytes())
        .unwrap();
    rig.secrets.load_github_user();
    rig
}

fn gates(rig: &Rig) -> GithubGates {
    GithubGates(rig.secrets.clone())
}

/// The auth each request to a path ending in `end` carried, in order.
fn auths(rig: &Rig, end: &str) -> Vec<Option<String>> {
    let state = rig.fake.state();
    state
        .requests
        .iter()
        .filter(|request| request.path.ends_with(end))
        .map(|request| request.auth.clone())
        .collect()
}

#[tokio::test]
async fn the_reach_is_the_repos_whose_installation_reads_actions() {
    let rig = rig().await;
    let reach = gates(&rig).reach().await;
    assert!(reach.reader);
    assert_eq!(reach.asks_runs, Some(true));
    assert_eq!(reach.login.as_deref(), Some(YOU));
    let repos: Vec<String> = reach.repos.iter().map(ToString::to_string).collect();
    assert_eq!(repos, ["octo/Comet", "octo/maxhq"]);
    assert_eq!(reach.not_granted, ["acme"], "acme hasn't accepted Actions");
}

#[tokio::test]
async fn an_app_that_doesnt_ask_for_actions_says_so() {
    let rig = Rig::new().await;
    rig.set();
    rig.secrets.check_github().await;
    let reach = gates(&rig).reach().await;
    assert_eq!(reach.asks_runs, Some(false));
    assert!(reach.repos.is_empty());
    assert_eq!(reach.login, None);
}

#[tokio::test]
async fn environments_that_name_you_or_a_team_are_kept() {
    let rig = rig().await;
    let source = gates(&rig);
    assert_eq!(
        source.environments(&repo(), YOU).await.unwrap(),
        ["macos-signing"]
    );
    let comet = RepoRef::parse("octo/Comet").unwrap();
    assert_eq!(source.environments(&comet, YOU).await.unwrap(), ["qa"]);
    // An installation that hasn't granted Actions can't list them.
    let tools = RepoRef::parse("acme/tools").unwrap();
    assert!(matches!(
        source.environments(&tools, YOU).await,
        Err(ForgeError::Refused { status: 403, .. })
    ));
}

#[tokio::test]
async fn the_runs_that_wait_are_asked_for_with_their_etag() {
    let rig = rig().await;
    let source = gates(&rig);
    let Fetched::Fresh { value, etag } = source.waiting(&repo(), None).await.unwrap() else {
        panic!("the first read is fresh");
    };
    let [Waiting { run, updated }] = value.as_slice() else {
        panic!("one run: {value:?}");
    };
    assert_eq!(run.id, 42);
    assert_eq!(run.number, 58);
    assert_eq!(run.workflow, "Release");
    assert_eq!(run.title, "chore(release): v0.1.12");
    assert_eq!(run.ref_name.as_deref(), Some("v0.1.12"));
    assert_eq!(run.actor.as_deref(), Some(YOU));
    assert_eq!(run.path.as_deref(), Some(".github/workflows/release.yml"));
    assert_eq!(updated, "2026-10-25T11:00:00Z");
    let etag = etag.expect("an ETag");

    // Nothing changed: GitHub answers 304, which costs nothing.
    assert!(matches!(
        source.waiting(&repo(), Some(&etag)).await.unwrap(),
        Fetched::Unchanged
    ));
    assert_eq!(rig.fake.state().unchanged, 1);

    // Once the run moves on, the list says so.
    rig.fake.state().waiting.clear();
    let Fetched::Fresh { value, .. } = source.waiting(&repo(), Some(&etag)).await.unwrap() else {
        panic!("a change reads fresh");
    };
    assert!(value.is_empty());
    let path = "/repos/octo/maxhq/actions/runs";
    let queries: Vec<String> = rig
        .fake
        .state()
        .requests
        .iter()
        .filter(|request| request.path == path)
        .map(|request| request.query.clone())
        .collect();
    assert!(queries.iter().all(|query| query.contains("status=waiting")));
}

#[tokio::test]
async fn what_holds_a_run_is_read_as_you_with_its_waiting_jobs() {
    let rig = rig().await;
    let source = gates(&rig);
    let run = GateRun {
        id: 42,
        attempt: 1,
        number: 58,
        workflow: "Release".into(),
        path: None,
        title: "chore(release): v0.1.12".into(),
        sha: "4f1c2a9e".into(),
        ref_name: Some("v0.1.12".into()),
        event: "push".into(),
        actor: Some(YOU.into()),
        url: "https://github.com/octo/maxhq/actions/runs/42".into(),
    };
    let held = source.held(&repo(), &run, YOU).await.unwrap();
    // The wait timer names no one, so only the review waits on you.
    let [gate] = held.as_slice() else {
        panic!("one gate: {held:?}");
    };
    assert_eq!(gate.kind, GateKind::EnvironmentReview);
    assert_eq!(gate.environment, "macos-signing");
    assert!(gate.for_you);
    assert!(gate.you_may_review, "read as you, GitHub says you may");
    assert_eq!(gate.reviewers, [YOU]);
    assert_eq!(gate.jobs, ["sign-macos", "sign-fleet"]);
    assert_eq!(gate.job_count, 2);
    assert_eq!(gate.since, Some(at("2026-10-25T10:45:00Z")));
    assert_eq!(gate.url, run.url);
    assert_eq!(
        auths(&rig, "/pending_deployments"),
        [Some(USER_TOKEN.to_owned())]
    );
    assert_eq!(
        rig.fake
            .state()
            .requests
            .iter()
            .filter(|request| request.path == "/repos/octo/maxhq/actions/runs/42/attempts/1/jobs")
            .count(),
        1
    );
}

#[tokio::test]
async fn the_watch_finds_the_gate_and_asks_again_with_the_etag() {
    let rig = rig().await;
    let db = Db::open_in_memory().unwrap();
    let hub = rig.secrets.inner.hub.clone();
    let mut watcher = Watcher::new(hub.clone(), db, Arc::new(gates(&rig)));
    let now = at("2026-10-25T12:00:00Z");
    watcher.look(now).await;

    let found = hub.pick(|entity| match entity {
        Entity::RunGate(gate) => Some(gate.clone()),
        _ => None,
    });
    let [gate] = found.as_slice() else {
        panic!("one gate: {found:?}");
    };
    assert_eq!(
        gate.id,
        RunGate::id_for(
            hub.device().id,
            "github.com",
            "octo/maxhq",
            42,
            1,
            "macos-signing"
        )
    );
    assert_eq!(gate.repo, "octo/maxhq");
    assert_eq!(gate.run.ref_name.as_deref(), Some("v0.1.12"));
    let Some(Entity::RunGateWatch(watch)) = hub.get(&EntityKey::RunGateWatch(hub.device().id))
    else {
        panic!("the watch shows");
    };
    assert_eq!(watch.state, WatchState::Watching);
    let watched: Vec<&str> = watch.repos.iter().map(|repo| repo.repo.as_str()).collect();
    assert_eq!(watched, ["octo/Comet", "octo/maxhq"]);
    assert_eq!(watch.not_granted, ["acme"]);

    // The next look a minute on asks with the ETag and gets 304s.
    let unchanged = rig.fake.state().unchanged;
    watcher.look(now.after(Duration::from_secs(60))).await;
    assert_eq!(rig.fake.state().unchanged, unchanged + 2, "both repos");
    assert_eq!(auths(&rig, "/pending_deployments").len(), 1, "read once");
}
