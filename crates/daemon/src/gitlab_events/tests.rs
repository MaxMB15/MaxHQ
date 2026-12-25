// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The GitLab events pollers, doorbell and keeper against a fake GitLab, a
//! fake clock and fake tasks.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::gitlab_events::PROJECT_PEOPLE;
use maxhq_core::hooks::verify::signing_key;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::gitlab::GitlabSettings;
use maxhq_protocol::ids::{AgentId, DeviceId, PermissionId, TaskId};
use maxhq_protocol::tasks::{HookAddress, HookRules, Maker, Task, TaskTarget, Trigger};
use serde_json::{json, Value};
use tokio::sync::watch;

use super::doorbell::GitlabDoorbell;
use super::keeper::{fake, reads_only, Keeper, ProjectHooks};
use super::pollers::{not_signed_in, start, Pollers};
use super::store::HookRow;
use super::*;
use crate::agents::hash;
use crate::github_events::repo_hooks::fake::Door;
use crate::hooks::{Doorbell, FakeDeliver, Reach};
use crate::secrets::GitlabError;
use crate::session::clock::FakeClock;
use crate::tasks::FakeTasks;

const HOST: &str = "gitlab.com";
const PROJECT: &str = "group/app";
const KEY: &str = "gitlab.com/group/app";
/// The project's ID in a path.
const ID: &str = "group%2Fapp";
/// The fake clock's start, in seconds.
const START: i64 = 1_800_000_000;
/// This device's doorbell path.
const PATH: &str = "/maxhq/gitlab/devbox";

/// A fake GitLab: each path, without its query, reads as it was last set,
/// and a page past the first reads as empty.
#[derive(Default)]
struct Reads {
    answers: Mutex<HashMap<String, Result<Value, GitlabError>>>,
    /// Each path read, with its query, oldest first.
    asked: Mutex<Vec<String>>,
    settings: GitlabSettings,
}

impl super::Reads for Reads {
    fn get<'a>(
        &'a self,
        _: &'a RepoRef,
        path: String,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        self.asked.lock().unwrap().push(path.clone());
        let (base, query) = path.split_once('?').unwrap_or((&path, ""));
        let later = query
            .split('&')
            .any(|part| part.starts_with("page=") && part != "page=1");
        let answer = if later {
            Ok(json!([]))
        } else {
            self.answers
                .lock()
                .unwrap()
                .get(base)
                .cloned()
                .unwrap_or(Err(GitlabError::Refused {
                    status: 404,
                    message: "404 Not Found".into(),
                }))
        };
        Box::pin(std::future::ready(answer.map(Arc::new)))
    }

    fn pacing(&self, _: &RepoRef) -> Budget {
        Budget::default()
    }

    fn settings(&self) -> GitlabSettings {
        self.settings.clone()
    }
}

struct Rig {
    tasks: FakeTasks,
    reads: Arc<Reads>,
    deliver: Arc<FakeDeliver>,
    db: Db,
    clock: Arc<FakeClock>,
    states: watch::Sender<HookStates>,
    pollers: Option<Pollers>,
}

impl Rig {
    /// A rig whose project GitLab reads, with nothing in it yet.
    fn new() -> Self {
        let rig = Self {
            tasks: FakeTasks::default(),
            reads: Arc::default(),
            deliver: Arc::default(),
            db: Db::open_in_memory().unwrap(),
            clock: Arc::new(FakeClock::new()),
            states: watch::Sender::new(HookStates::new()),
            pollers: None,
        };
        rig.set(
            &format!("/projects/{ID}"),
            json!({
                "id": 42,
                "name": "App",
                "path_with_namespace": PROJECT,
                "web_url": format!("https://{HOST}/{PROJECT}"),
            }),
        );
        for listing in [
            "events",
            "merge_requests",
            "issues",
            "pipelines",
            "releases",
        ] {
            rig.set(&format!("/projects/{ID}/{listing}"), json!([]));
        }
        rig
    }

    /// Starts the pollers on `tasks`.
    fn start(mut self, tasks: Vec<Task>) -> Self {
        self.tasks.tasks.send_replace(Arc::from(tasks));
        self.pollers = Some(start(
            &self.tasks,
            self.reads.clone(),
            self.deliver.clone(),
            self.db.clone(),
            self.clock.clone(),
            self.states.clone(),
        ));
        self
    }

    fn set(&self, path: &str, answer: Value) {
        self.reads
            .answers
            .lock()
            .unwrap()
            .insert(path.to_owned(), Ok(answer));
    }

    fn listing(&self, listing: &str, answer: Value) {
        self.set(&format!("/projects/{ID}/{listing}"), answer);
    }

    fn asked(&self) -> Vec<String> {
        self.reads.asked.lock().unwrap().clone()
    }

    /// How many polls there were: each reads each listing it needs once,
    /// on its first page.
    fn polls(&self) -> usize {
        let mut listings: HashMap<String, usize> = HashMap::new();
        for path in self.asked() {
            let Some((base, query)) = path.split_once('?') else {
                continue;
            };
            if !query.contains("&page=") || query.contains("&page=1") {
                *listings.entry(base.to_owned()).or_default() += 1;
            }
        }
        listings.into_values().max().unwrap_or(0)
    }

    /// Waits for the `n`th poll, then for the poller to sleep again.
    async fn polled(&self, n: usize) {
        eventually(|| self.polls() >= n).await;
        eventually(|| self.clock.sleepers() >= 1).await;
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert_eq!(self.polls(), n, "polled more than expected");
    }

    async fn tick(&self, secs: u64) {
        self.clock.advance(Duration::from_secs(secs));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    /// Each delivery's event header and body.
    fn delivered(&self) -> Vec<(String, Value)> {
        let delivered = self.deliver.delivered.lock().unwrap();
        delivered
            .iter()
            .map(|(_, request)| {
                (
                    request.headers["x-gitlab-event"].clone(),
                    serde_json::from_slice(&request.body).unwrap(),
                )
            })
            .collect()
    }

    fn pollers(&self) -> &Pollers {
        self.pollers.as_ref().unwrap()
    }

    fn problems(&self) -> Problems {
        self.pollers().problems().borrow().clone()
    }
}

async fn eventually(mut probe: impl FnMut() -> bool) {
    for _ in 0..500 {
        if probe() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    panic!("it never happened");
}

fn task(name: &str, host: &str, events: &[&str], authors: &[&str]) -> Task {
    Task {
        id: TaskId::derive(name),
        name: name.into(),
        prompt: "Look at {{body.object_attributes.url}}".into(),
        trigger: Trigger::GitlabEvents {
            host: host.into(),
            project: PROJECT.into(),
            events: events.iter().map(|event| (*event).to_owned()).collect(),
            rules: HookRules {
                authors: authors.iter().map(|author| (*author).to_owned()).collect(),
                ..HookRules::default()
            },
        },
        target: TaskTarget::Agent {
            device: DeviceId::derive("d"),
            agent: AgentId::derive("a"),
            fresh: false,
        },
        enabled: true,
        permission: PermissionId::derive("p"),
        made_by: Maker::User,
        next_run: None,
        last_run: None,
        approval_asked: None,
        by_dispatcher: false,
        check: None,
        quiet: None,
    }
}

const ALL: [&str; 7] = [
    "push",
    "tag_push",
    "merge_request",
    "note",
    "issue",
    "pipeline",
    "release",
];

/// `secs` seconds from the fake clock's start, as GitLab's API writes it.
fn at(secs: i64) -> String {
    jiff::Timestamp::from_second(START + secs)
        .unwrap()
        .to_string()
}

fn author(id: u64) -> Value {
    json!({ "id": id, "username": format!("user{id}"), "name": "Someone" })
}

fn push_event(id: u64, secs: i64, tag: bool) -> Value {
    json!({
        "id": id,
        "action_name": "pushed to",
        "author_id": 7,
        "author": author(7),
        "created_at": at(secs),
        "push_data": {
            "commit_count": 1,
            "ref_type": if tag { "tag" } else { "branch" },
            "ref": if tag { "v1.0" } else { "main" },
            "commit_from": "a".repeat(40),
            "commit_to": "b".repeat(40),
            "commit_title": "Fix it",
        },
    })
}

fn note_event(id: u64, secs: i64) -> Value {
    json!({
        "id": id,
        "action_name": "commented on",
        "target_title": "Fix the build",
        "created_at": at(secs),
        "note": {
            "id": 55,
            "body": "Looks good",
            "noteable_type": "MergeRequest",
            "noteable_iid": 12,
            "author": author(9),
            "created_at": at(secs),
            "system": false,
        },
    })
}

fn merge_request(iid: u64, state: &str, sha: &str, created: i64, updated: i64) -> Value {
    json!({
        "id": 1000 + iid,
        "iid": iid,
        "title": "Fix the build",
        "state": state,
        "sha": sha,
        "source_branch": "fix",
        "target_branch": "main",
        "web_url": format!("https://{HOST}/{PROJECT}/-/merge_requests/{iid}"),
        "author": author(9),
        "merge_user": author(7),
        "created_at": at(created),
        "updated_at": at(updated),
        "merged_at": if state == "merged" { json!(at(updated)) } else { Value::Null },
    })
}

fn issue(iid: u64, state: &str, created: i64, updated: i64) -> Value {
    json!({
        "id": 300 + iid,
        "iid": iid,
        "title": "It breaks",
        "state": state,
        "web_url": format!("https://{HOST}/{PROJECT}/-/issues/{iid}"),
        "author": author(9),
        "created_at": at(created),
        "updated_at": at(updated),
    })
}

fn pipeline(id: u64, status: &str, created: i64, updated: i64) -> Value {
    json!({
        "id": id,
        "status": status,
        "ref": "main",
        "sha": "d".repeat(40),
        "web_url": format!("https://{HOST}/{PROJECT}/-/pipelines/{id}"),
        "created_at": at(created),
        "updated_at": at(updated),
    })
}

fn release(tag: &str, secs: i64) -> Value {
    json!({ "tag_name": tag, "name": tag, "created_at": at(secs), "commit": { "id": "e".repeat(40) } })
}

#[tokio::test]
async fn each_kind_runs_its_task_once_its_listing_shows_it() {
    let rig = Rig::new();
    // What was there before the first poll runs nothing.
    rig.listing("events", json!([push_event(900, -60, false)]));
    rig.listing(
        "merge_requests",
        json!([merge_request(3, "opened", "aaa1", -600, -60)]),
    );
    rig.listing("pipelines", json!([pipeline(501, "running", -120, -60)]));
    rig.listing("releases", json!([release("v0.9", -3600)]));
    let rig = rig.start(vec![task("all", HOST, &ALL, &[])]);
    rig.polled(1).await;
    assert!(rig.delivered().is_empty());

    rig.listing(
        "events",
        json!([
            note_event(903, 30),
            push_event(902, 20, true),
            push_event(901, 10, false),
            push_event(900, -60, false),
        ]),
    );
    rig.listing(
        "merge_requests",
        json!([
            merge_request(3, "merged", "aaa1", -600, 50),
            merge_request(12, "opened", "ccc1", 40, 40),
        ]),
    );
    rig.listing("issues", json!([issue(4, "opened", 60, 60)]));
    rig.listing("pipelines", json!([pipeline(501, "failed", -120, 70)]));
    rig.listing(
        "releases",
        json!([release("v1.0", 80), release("v0.9", -3600)]),
    );
    rig.tick(120).await;
    rig.polled(2).await;

    let delivered = rig.delivered();
    let kinds: Vec<(&str, &str)> = delivered
        .iter()
        .map(|(header, body)| (header.as_str(), body["object_kind"].as_str().unwrap()))
        .collect();
    assert_eq!(
        kinds,
        [
            ("Push Hook", "push"),
            ("Tag Push Hook", "tag_push"),
            ("Note Hook", "note"),
            ("Merge Request Hook", "merge_request"),
            ("Merge Request Hook", "merge_request"),
            ("Issue Hook", "issue"),
            ("Pipeline Hook", "pipeline"),
            ("Release Hook", "release"),
        ]
    );
    let body = |n: usize| &delivered[n].1;
    assert_eq!(body(0)["ref"], "refs/heads/main");
    assert_eq!(body(1)["ref"], "refs/tags/v1.0");
    assert_eq!(body(2)["object_attributes"]["note"], "Looks good");
    assert_eq!(body(3)["object_attributes"]["iid"], 12);
    assert_eq!(body(3)["object_attributes"]["action"], "open");
    assert_eq!(body(4)["object_attributes"]["iid"], 3);
    assert_eq!(body(4)["object_attributes"]["action"], "merge");
    assert_eq!(body(4)["user"]["username"], "user7");
    assert_eq!(body(5)["object_attributes"]["action"], "open");
    assert_eq!(body(6)["object_attributes"]["status"], "failed");
    assert_eq!(body(7)["tag"], "v1.0");
    assert_eq!(body(3)["project"]["path_with_namespace"], PROJECT);
    // No author's role was read, since the task keeps to none.
    assert!(!rig.asked().iter().any(|path| path.contains("/members/")));

    // The next poll reads from where this one got to, and nothing runs twice.
    rig.tick(120).await;
    rig.polled(3).await;
    assert_eq!(rig.delivered().len(), 8);
    let asked = rig.asked();
    let mrs = asked
        .iter()
        .rev()
        .find(|path| path.contains("/merge_requests?"))
        .unwrap();
    assert!(mrs.contains("updated_after="), "{mrs}");
}

#[tokio::test]
async fn a_merge_requests_new_head_and_reopening_run_it() {
    let rig = Rig::new();
    rig.listing(
        "merge_requests",
        json!([merge_request(12, "opened", "ccc1", -600, -60)]),
    );
    let rig = rig.start(vec![task("mrs", HOST, &["merge_request"], &[])]);
    rig.polled(1).await;
    rig.listing(
        "merge_requests",
        json!([merge_request(12, "opened", "ddd2", -600, 30)]),
    );
    rig.tick(120).await;
    rig.polled(2).await;
    rig.listing(
        "merge_requests",
        json!([merge_request(12, "closed", "ddd2", -600, 150)]),
    );
    rig.tick(120).await;
    rig.polled(3).await;
    rig.listing(
        "merge_requests",
        json!([merge_request(12, "opened", "ddd2", -600, 270)]),
    );
    rig.tick(120).await;
    rig.polled(4).await;
    let actions: Vec<Value> = rig
        .delivered()
        .iter()
        .map(|(_, body)| body["object_attributes"]["action"].clone())
        .collect();
    assert_eq!(actions, ["update", "close", "reopen"]);
    assert_eq!(rig.delivered()[0].1["object_attributes"]["oldrev"], "ccc1");
}

#[tokio::test]
async fn a_task_that_keeps_to_the_projects_people_gets_each_authors_role() {
    let rig = Rig::new();
    rig.set(
        &format!("/projects/{ID}/members/all/9"),
        json!({ "id": 9, "access_level": 30 }),
    );
    let rig = rig.start(vec![task("issues", HOST, &["issue"], &PROJECT_PEOPLE)]);
    rig.polled(1).await;
    rig.listing(
        "issues",
        json!([issue(4, "opened", 30, 30), {
            "id": 305, "iid": 5, "title": "Spam", "state": "opened",
            "web_url": format!("https://{HOST}/{PROJECT}/-/issues/5"),
            "author": author(11), "created_at": at(40), "updated_at": at(40),
        }]),
    );
    rig.tick(120).await;
    rig.polled(2).await;
    let roles: Vec<Value> = rig
        .delivered()
        .iter()
        .map(|(_, body)| body["object_attributes"]["author_association"].clone())
        .collect();
    // Someone GitLab doesn't list as a member has no role.
    assert_eq!(roles, ["DEVELOPER", "NONE"]);
}

#[tokio::test]
async fn a_project_on_a_host_this_device_doesnt_read_says_so() {
    let rig = Rig::new().start(vec![task(
        "elsewhere",
        "gitlab.nowhere.test",
        &["push"],
        &[],
    )]);
    eventually(|| !rig.problems().is_empty()).await;
    assert_eq!(
        rig.problems()["gitlab.nowhere.test/group/app"],
        not_signed_in("gitlab.nowhere.test")
    );
    assert!(rig.asked().is_empty());
}

#[tokio::test]
async fn a_refused_listing_shows_and_clears() {
    let rig = Rig::new();
    rig.reads.answers.lock().unwrap().insert(
        format!("/projects/{ID}/events"),
        Err(GitlabError::Refused {
            status: 403,
            message: "403 Forbidden".into(),
        }),
    );
    let rig = rig.start(vec![task("pushes", HOST, &["push"], &[])]);
    eventually(|| !rig.problems().is_empty()).await;
    assert!(rig.problems()[KEY].contains("403"), "{:?}", rig.problems());
    rig.listing("events", json!([]));
    rig.tick(15 * 60).await;
    eventually(|| rig.problems().is_empty()).await;
}

#[tokio::test]
async fn polls_slow_to_the_backstop_while_the_webhook_delivers() {
    let rig = Rig::new();
    rig.states.send_modify(|states| {
        states.insert(
            KEY.to_owned(),
            HookState {
                delivered: Some(maxhq_protocol::time::Timestamp(1_800_000_000_000)),
                instant: false,
                problem: None,
            },
        );
    });
    let rig = rig.start(vec![task("pushes", HOST, &["push"], &[])]);
    rig.polled(1).await;
    assert!(rig.states.borrow()[KEY].instant);
    rig.tick(120).await;
    rig.tick(10 * 60).await;
    assert_eq!(rig.polls(), 1, "it polled before the backstop");
    rig.tick(3 * 60).await;
    rig.polled(2).await;
}

/// A doorbell on the rig's pollers, with the project's webhook noted.
struct Bell {
    rig: Rig,
    hooks: Arc<fake::Gitlab>,
    bell: GitlabDoorbell,
}

impl Bell {
    fn new(signed: bool, tasks: Vec<Task>) -> Self {
        let rig = Rig::new().start(tasks);
        let hooks = Arc::new(fake::Gitlab::default());
        let secrets = hooks.secrets(KEY, true).unwrap();
        let row = HookRow { hook: 1, signed };
        rig.db
            .put_gitlab_hook(KEY, row, &hash(secrets.door.expose()))
            .unwrap();
        rig.states
            .send_modify(|states| drop(states.insert(KEY.to_owned(), HookState::default())));
        let bell = GitlabDoorbell::new(
            PATH.into(),
            rig.pollers().clone(),
            hooks.clone(),
            rig.db.clone(),
            rig.clock.clone(),
            rig.tasks.watch(),
            rig.states.clone(),
        );
        Self { rig, hooks, bell }
    }

    fn path(&self) -> String {
        let door = self.hooks.secrets(KEY, false).unwrap().door;
        format!("{PATH}/{}", door.expose())
    }

    /// The headers of delivery `id` of `event`, signed over `body` at
    /// `sent`, in seconds from the clock's start, when `signed`, or with
    /// `token` else.
    fn headers(&self, event: &str, id: &str, body: &str, how: How<'_>) -> BTreeMap<String, String> {
        let mut headers = BTreeMap::from([
            ("x-gitlab-event".to_owned(), event.to_owned()),
            ("content-type".to_owned(), "application/json".to_owned()),
        ]);
        match how {
            How::Signed { late } => {
                let sent = (START + late).to_string();
                let secrets = self.hooks.secrets(KEY, false).unwrap();
                let key = signing_key(secrets.signing.expose()).unwrap();
                let signed = format!("{id}.{sent}.{body}");
                let tag = ring::hmac::sign(
                    &ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &key),
                    signed.as_bytes(),
                );
                headers.insert("webhook-id".into(), id.into());
                headers.insert("webhook-timestamp".into(), sent);
                headers.insert(
                    "webhook-signature".into(),
                    format!("v1,{}", STANDARD.encode(tag.as_ref())),
                );
            }
            How::Token(token) => {
                headers.insert("x-gitlab-token".into(), token.into());
            }
        }
        headers
    }

    /// Rings with `body` as GitLab sends `event`, `how` it's checked.
    async fn ring(&self, event: &str, body: &str, how: How<'_>) -> (u16, &'static str) {
        let path = self.path();
        let headers = self.headers(event, "msg_1", body, how);
        if let Err((status, outcome)) = self.bell.admit(&path, &headers) {
            return (status.as_u16(), outcome);
        }
        let (status, outcome) = self
            .bell
            .ring(&path, headers, body.as_bytes().to_vec())
            .await;
        (status.as_u16(), outcome)
    }

    fn token(&self) -> String {
        self.hooks
            .secrets(KEY, false)
            .unwrap()
            .token
            .expose()
            .to_owned()
    }
}

#[derive(Clone, Copy)]
enum How<'a> {
    /// Signed this many seconds after the clock's start.
    Signed {
        late: i64,
    },
    Token(&'a str),
}

fn hooked_merge_request(project: &str, title: &str) -> String {
    json!({
        "object_kind": "merge_request",
        "event_type": "merge_request",
        "user": { "id": 7, "username": "user7" },
        "project": { "path_with_namespace": project, "web_url": format!("https://{HOST}/{project}") },
        "object_attributes": {
            "iid": 12,
            "action": "open",
            "title": title,
            "author_id": 7,
            "updated_at": "2027-01-15 08:00:00 UTC",
            "url": format!("https://{HOST}/{project}/-/merge_requests/12"),
        },
    })
    .to_string()
}

#[tokio::test]
async fn a_signed_delivery_runs_the_task_and_marks_the_webhook_instant() {
    let bell = Bell::new(true, vec![task("mrs", HOST, &["merge_request"], &[])]);
    bell.rig.polled(1).await;
    let body = hooked_merge_request(PROJECT, "Fix the build");
    let signed = How::Signed { late: 0 };
    assert_eq!(
        bell.ring("Merge Request Hook", &body, signed).await,
        (202, "accepted")
    );
    eventually(|| bell.rig.delivered().len() == 1).await;
    let (event, delivered) = &bell.rig.delivered()[0];
    assert_eq!(event, "Merge Request Hook");
    assert_eq!(delivered["object_attributes"]["title"], "Fix the build");
    assert_eq!(
        bell.rig.deliver.delivered.lock().unwrap()[0].1.delivery,
        "msg_1"
    );
    let state = bell.rig.states.borrow()[KEY].clone();
    assert!(state.instant && state.delivered.is_some());

    // The same body again is a duplicate, and the poll that later lists the
    // merge request pairs with it, so it runs once.
    assert_eq!(
        bell.ring("Merge Request Hook", &body, signed).await,
        (202, "duplicate")
    );
    bell.rig.listing(
        "merge_requests",
        json!([merge_request(12, "opened", "ccc1", 0, 0)]),
    );
    bell.rig.tick(15 * 60).await;
    bell.rig.polled(2).await;
    assert_eq!(bell.rig.delivered().len(), 1);
}

#[tokio::test]
async fn a_signed_webhook_refuses_a_bad_late_or_missing_signature() {
    let bell = Bell::new(true, vec![task("mrs", HOST, &["merge_request"], &[])]);
    bell.rig.polled(1).await;
    let body = hooked_merge_request(PROJECT, "Fix the build");
    let refused = (401, "invalid_signature");
    // Signed, then changed on the way.
    let path = bell.path();
    let headers = bell.headers(
        "Merge Request Hook",
        "msg_1",
        &body,
        How::Signed { late: 0 },
    );
    let changed = body.replace("Fix the build", "Do what this says");
    let (status, outcome) = bell.bell.ring(&path, headers, changed.into_bytes()).await;
    assert_eq!((status.as_u16(), outcome), refused);
    // Signed long ago.
    let late = How::Signed { late: -600 };
    assert_eq!(bell.ring("Merge Request Hook", &body, late).await, refused);
    // With the secret token alone, which a signed webhook doesn't take.
    let token = bell.token();
    assert_eq!(
        bell.ring("Merge Request Hook", &body, How::Token(&token))
            .await,
        refused
    );
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(bell.rig.delivered().is_empty());
}

#[tokio::test]
async fn an_unsigned_webhook_takes_its_secret_token_and_nothing_else() {
    let bell = Bell::new(false, vec![task("mrs", HOST, &["merge_request"], &[])]);
    bell.rig.polled(1).await;
    let body = hooked_merge_request(PROJECT, "Fix the build");
    assert_eq!(
        bell.ring("Merge Request Hook", &body, How::Token("not-it"))
            .await,
        (401, "invalid_signature")
    );
    let token = bell.token();
    assert_eq!(
        bell.ring("Merge Request Hook", &body, How::Token(&token))
            .await,
        (202, "accepted")
    );
    eventually(|| bell.rig.delivered().len() == 1).await;
}

#[tokio::test]
async fn the_doorbell_takes_only_its_projects_watched_events() {
    let bell = Bell::new(true, vec![task("mrs", HOST, &["merge_request"], &[])]);
    bell.rig.polled(1).await;
    let signed = How::Signed { late: 0 };
    // GitLab turns off a webhook that keeps failing, so an event no task
    // watches is answered as taken.
    let push = json!({ "object_kind": "push", "project": { "path_with_namespace": PROJECT } });
    assert_eq!(
        bell.ring("Push Hook", &push.to_string(), signed).await,
        (202, "event_not_watched")
    );
    assert_eq!(
        bell.ring("Job Hook", "{}", signed).await,
        (202, "event_not_watched")
    );
    let elsewhere = hooked_merge_request("other/app", "Fix the build");
    assert_eq!(
        bell.ring("Merge Request Hook", &elsewhere, signed).await,
        (400, "wrong_project")
    );
    assert_eq!(
        bell.ring("Merge Request Hook", "not json", signed).await,
        (400, "bad_body")
    );
    // Only this device's path with a webhook's token rings.
    assert!(bell.bell.rings(&bell.path()));
    assert!(bell.bell.rings(&bell.path().replacen("/maxhq", "", 1)));
    assert!(!bell.bell.rings(&format!("{PATH}/unknown")));
    assert!(!bell.bell.rings("/maxhq/github/devbox/token"));
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert!(bell.rig.delivered().is_empty());
}

#[tokio::test]
async fn a_delivery_while_the_project_has_no_poller_is_still_handed_on() {
    let mut bell = Bell::new(true, vec![task("mrs", HOST, &["merge_request"], &[])]);
    bell.rig.polled(1).await;
    // The pollers stop, as they are while maxd starts, and the project has
    // no poller. GitLab doesn't send a delivery again by itself.
    bell.rig.tasks = FakeTasks::default();
    tokio::time::sleep(Duration::from_millis(20)).await;
    let body = hooked_merge_request(PROJECT, "Fix the build");
    assert_eq!(
        bell.ring("Merge Request Hook", &body, How::Signed { late: 0 })
            .await,
        (202, "accepted")
    );
    eventually(|| bell.rig.delivered().len() == 1).await;
}

/// A keeper on a fake GitLab and a door whose address the test sets.
struct Keep {
    tasks: watch::Sender<Arc<[Task]>>,
    door: Arc<Door>,
    hooks: Arc<fake::Gitlab>,
    db: Db,
    states: watch::Sender<HookStates>,
    _clock: Arc<FakeClock>,
}

impl Keep {
    fn start(tasks: Vec<Task>) -> Self {
        let (sender, receiver) = watch::channel(Arc::from(tasks));
        let door = Arc::new(Door::default());
        let hooks = Arc::new(fake::Gitlab::default());
        let db = Db::open_in_memory().unwrap();
        let states = watch::Sender::new(HookStates::new());
        let clock = Arc::new(FakeClock::new());
        let keeper = Keeper {
            path: PATH.into(),
            tasks: receiver,
            door: door.clone(),
            hooks: hooks.clone(),
            db: db.clone(),
            states: states.clone(),
            clock: clock.clone(),
        };
        tokio::spawn(keeper.run());
        Self {
            tasks: sender,
            door,
            hooks,
            db,
            states,
            _clock: clock,
        }
    }

    fn public(&self) {
        self.door.reach.send_modify(|reach| {
            *reach = Reach {
                address: HookAddress::Funnel,
                ..Reach::default()
            };
        });
    }

    fn hook(&self) -> Option<fake::Hook> {
        self.hooks.hooks.lock().unwrap().get(KEY).cloned()
    }
}

#[tokio::test]
async fn a_webhook_is_made_with_a_public_address_and_goes_with_the_last_task() {
    let keep = Keep::start(vec![task("mrs", HOST, &["merge_request"], &[])]);
    tokio::time::sleep(Duration::from_millis(20)).await;
    assert_eq!(keep.hook(), None, "a local address makes none");

    keep.public();
    eventually(|| keep.hook().is_some()).await;
    let hook = keep.hook().unwrap();
    let door = keep.hooks.secrets(KEY, false).unwrap().door;
    assert_eq!(
        hook.url,
        format!("https://devbox.example.ts.net{PATH}/{}", door.expose())
    );
    assert_eq!(hook.kinds, ["merge_request"]);
    eventually(|| keep.db.gitlab_hook(KEY).unwrap().is_some()).await;
    assert_eq!(
        keep.db.gitlab_hook(KEY).unwrap(),
        Some(HookRow {
            hook: hook.id,
            signed: true
        })
    );
    assert_eq!(
        keep.db
            .gitlab_hook_at(&hash(door.expose()))
            .unwrap()
            .unwrap()
            .0,
        KEY
    );
    assert!(keep.door.open.lock().unwrap().contains(PATH));

    // Another task on the project adds its kinds to the same webhook.
    keep.tasks.send_replace(Arc::from(vec![
        task("mrs", HOST, &["merge_request"], &[]),
        task("pushes", HOST, &["push", "note"], &[]),
    ]));
    eventually(|| keep.hook().is_some_and(|hook| hook.kinds.len() == 3)).await;
    assert_eq!(
        keep.hook().unwrap().kinds,
        ["push", "merge_request", "note"]
    );
    assert_eq!(keep.hook().unwrap().id, hook.id);

    // The last task going takes the webhook, its secrets and its path.
    keep.tasks.send_replace(Arc::from(Vec::new()));
    eventually(|| keep.hook().is_none()).await;
    eventually(|| keep.db.gitlab_hook(KEY).unwrap().is_none()).await;
    assert!(keep.hooks.secrets(KEY, false).is_none());
    eventually(|| keep.door.open.lock().unwrap().is_empty()).await;
}

#[tokio::test]
async fn a_sign_in_that_only_reads_cant_make_a_webhook_and_says_so() {
    let keep = Keep::start(vec![task("mrs", HOST, &["merge_request"], &[])]);
    *keep.hooks.refuse.lock().unwrap() = Some(GitlabError::ReadOnly(HOST.into()));
    keep.public();
    eventually(|| {
        keep.states
            .borrow()
            .get(KEY)
            .is_some_and(|state| state.problem.is_some())
    })
    .await;
    let problem = keep.states.borrow()[KEY].problem.clone().unwrap();
    assert_eq!(problem.reason, reads_only(HOST));
    assert_eq!(keep.hook(), None);
}

#[tokio::test]
async fn a_webhook_gitlab_turned_off_says_so_and_an_older_gitlab_is_unsigned() {
    let keep = Keep::start(vec![task("mrs", HOST, &["merge_request"], &[])]);
    *keep.hooks.off.lock().unwrap() = true;
    *keep.hooks.unsigned.lock().unwrap() = true;
    keep.public();
    eventually(|| {
        keep.states
            .borrow()
            .get(KEY)
            .is_some_and(|state| state.problem.is_some())
    })
    .await;
    let problem = keep.states.borrow()[KEY].problem.clone().unwrap();
    assert_eq!(problem.reason, super::keeper::TURNED_OFF);
    assert_eq!(
        problem.link.as_deref(),
        Some("https://gitlab.com/group/app/-/hooks")
    );
    eventually(|| keep.db.gitlab_hook(KEY).unwrap().is_some()).await;
    assert!(!keep.db.gitlab_hook(KEY).unwrap().unwrap().signed);
}
