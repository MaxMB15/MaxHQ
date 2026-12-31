// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pushes against a local HTTP/2 fake of APNs, on a fake clock.

use std::collections::HashMap;
use std::convert::Infallible;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::server::conn::http2;
use hyper::service::service_fn;
use hyper::{Response, StatusCode};
use hyper_util::rt::{TokioExecutor, TokioIo};
use maxhq_pq::seal::PUSH_INFO;
use maxhq_protocol::actions::{ActionAsk, ActionClock, ActionMark};
use maxhq_protocol::attention::{AttentionEvent, AttentionKind, AttentionOption};
use maxhq_protocol::ids::{AgentId, AttentionId, DeviceId, PhoneId, WorkspaceId};
use maxhq_protocol::limits::{AgentUsage, UsageProcess};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{
    Activity, Agent, AgentLink, Control, Vendor, Workspace, WorkspaceLocation,
};
use maxhq_protocol::phones::{Phone, PushEnvironment, PushKind, PushService, PushToken};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use serde_json::Value;
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use super::seal::{open, public, HYBRID};
use super::*;
use crate::secrets::apns::test_p8;
use crate::secrets::fcm::test_pem;
use crate::secrets::testing::hub_for;
use crate::session::clock::FakeClock;
use crate::testing::TempDir;

mod fcm;

/// What the fake got.
#[derive(Debug)]
struct Got {
    path: String,
    headers: HashMap<String, String>,
    body: Value,
}

/// A local APNs. Each token answers 200 unless told otherwise.
struct Fake {
    url: String,
    got: mpsc::UnboundedReceiver<Got>,
    answers: Arc<Mutex<HashMap<String, (u16, &'static str)>>>,
}

impl Fake {
    async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let (sent, got) = mpsc::unbounded_channel();
        let answers: Arc<Mutex<HashMap<String, (u16, &'static str)>>> = Arc::default();
        let held = answers.clone();
        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let sent = sent.clone();
                let answers = held.clone();
                let service = service_fn(move |request: hyper::Request<Incoming>| {
                    let sent = sent.clone();
                    let answers = answers.clone();
                    async move {
                        let path = request.uri().path().to_owned();
                        let headers = request
                            .headers()
                            .iter()
                            .map(|(k, v)| (k.to_string(), v.to_str().unwrap().to_owned()))
                            .collect();
                        let bytes = request.into_body().collect().await.unwrap().to_bytes();
                        let token = path.rsplit('/').next().unwrap_or_default().to_owned();
                        let (status, reason) = answers
                            .lock()
                            .unwrap()
                            .get(&token)
                            .copied()
                            .unwrap_or((200, ""));
                        let _ = sent.send(Got {
                            path,
                            headers,
                            body: serde_json::from_slice(&bytes).unwrap(),
                        });
                        let body = if reason.is_empty() {
                            String::new()
                        } else {
                            format!(r#"{{"reason":"{reason}"}}"#)
                        };
                        let mut response = Response::new(Full::new(Bytes::from(body)));
                        *response.status_mut() = StatusCode::from_u16(status).unwrap();
                        Ok::<_, Infallible>(response)
                    }
                });
                tokio::spawn(
                    http2::Builder::new(TokioExecutor::new())
                        .serve_connection(TokioIo::new(stream), service),
                );
            }
        });
        Self { url, got, answers }
    }

    fn answer(&self, token: &str, status: u16, reason: &'static str) {
        self.answers
            .lock()
            .unwrap()
            .insert(token.to_owned(), (status, reason));
    }

    fn take(&mut self) -> Vec<Got> {
        let mut got = Vec::new();
        while let Ok(one) = self.got.try_recv() {
            got.push(one);
        }
        got
    }
}

const TOKEN_A: &str = "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1";
const TOKEN_B: &str = "b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2";
const TITLE_TEXT: &str = "Fix the merge";
const SUMMARY: &str = "Run cargo test --workspace?";

struct Harness {
    _temp: TempDir,
    clock: Arc<FakeClock>,
    hub: Hub,
    push: Push,
    fake: Fake,
    key: Arc<ApnsKey>,
    /// The local FCM and Google token endpoint.
    fcm: fcm::FcmFake,
    fcm_key: Arc<FcmKey>,
}

fn phone_private(phone: PhoneId) -> [u8; 32] {
    let name = phone.to_string();
    let mut key = [0; 32];
    for (at, byte) in name.bytes().enumerate() {
        key[at % 32] ^= byte;
    }
    key
}

fn phone(name: &str) -> PhoneId {
    PhoneId::derive(name)
}

pub(crate) fn agent_id() -> AgentId {
    AgentId::derive("a")
}

pub(crate) fn attention_id() -> AttentionId {
    AttentionId::derive("prompt")
}

fn token(hex: &str, kinds: &[PushKind]) -> PushToken {
    PushToken {
        token: Secret::new(hex.into()),
        topic: "com.example.maxhq".into(),
        environment: PushEnvironment::Sandbox,
        kinds: kinds.to_vec(),
        service: PushService::Apns,
        hybrid_public: None,
    }
}

const ALL: &[PushKind] = &[
    PushKind::NeedsInput,
    PushKind::Error,
    PushKind::Finished,
    PushKind::Limit,
];

impl Harness {
    async fn new() -> Self {
        let temp = TempDir::new();
        let hub = hub_for("devbox");
        let clock = Arc::new(FakeClock::new());
        let fake = Fake::start().await;
        let fcm = fcm::FcmFake::start().await;
        let key = Arc::new(ApnsKey::parse("ABC123DEFG", "TEAM123456", &test_p8()).unwrap());
        let fcm_key = Arc::new(FcmKey::parse(fcm::PROJECT, fcm::EMAIL, &test_pem()).unwrap());
        let (held, firebase) = (key.clone(), fcm_key.clone());
        let push = Push::open(
            hub.clone(),
            Folder::open(temp.path().join(DIR)).unwrap(),
            clock.clone(),
            Services {
                apns: Apns::at(fake.url.clone()),
                apns_key: Arc::new(move || Some(held.clone())),
                fcm: Fcm::at(&fcm.url),
                fcm_key: Arc::new(move || Some(firebase.clone())),
            },
        );
        let device = hub.device().id;
        let mut entities = vec![Entity::Workspace(Workspace {
            id: WorkspaceId::derive("w"),
            project: None,
            device,
            location: WorkspaceLocation::Folder {
                path: "/src/maxhq".into(),
            },
            managed: None,
            clone: None,
            main: None,
        })];
        for name in ["phone-a", "phone-b"] {
            let id = phone(name);
            entities.push(Entity::Phone(Phone {
                id,
                device,
                name: name.into(),
                ssh_public: "ssh-ed25519 AAAA".into(),
                push_public: STANDARD.encode(public(&phone_private(id))),
                paired_at: Timestamp(1),
                push: Vec::new(),
                service: None,
                everything: false,
            }));
        }
        hub.apply(entities.into_iter().map(|value| Change::Upsert { value }));
        Self {
            _temp: temp,
            clock,
            hub,
            push,
            fake,
            key,
            fcm,
            fcm_key,
        }
    }

    fn watch(&self) -> Watch {
        let mut watch = Watch::new(self.push.clone());
        watch.reset(self.hub.snapshot().entities, true);
        watch
    }

    fn tokens(&self, kinds: &[PushKind]) {
        for (name, hex) in [("phone-a", TOKEN_A), ("phone-b", TOKEN_B)] {
            assert_eq!(
                self.push.set_token(phone(name), token(hex, kinds)),
                ActionOutcome::Done
            );
        }
    }

    /// Sends the phone's token again with its X-Wing key, as an updated
    /// phone does.
    fn hybrid(&self, name: &str, hex: &str) {
        let phone = phone(name);
        let public = maxhq_pq::seal::public(&phone_private(phone));
        let push = PushToken {
            hybrid_public: Some(STANDARD.encode(public)),
            ..token(hex, ALL)
        };
        assert_eq!(self.push.set_token(phone, push), ActionOutcome::Done);
    }

    async fn send_all(&self, watch: &mut Watch) -> Vec<Sent> {
        let mut sent = Vec::new();
        for out in watch.due() {
            sent.push(self.push.send(out).await);
        }
        sent
    }
}

fn agent(activity: Activity) -> Change {
    agent_titled(activity, TITLE_TEXT)
}

/// The agent done with a turn that said `line`, so its Finished differs
/// from the last one's and isn't a repeat.
fn done_saying(line: &str) -> Change {
    let Change::Upsert {
        value: Entity::Agent(agent),
    } = agent(Activity::DoneUnread)
    else {
        unreachable!("an agent");
    };
    Change::Upsert {
        value: Entity::Agent(Agent {
            ended_with: Some(line.into()),
            ..agent
        }),
    }
}

pub(crate) fn agent_titled(activity: Activity, title: &str) -> Change {
    Change::Upsert {
        value: Entity::Agent(Agent {
            id: agent_id(),
            workspace: WorkspaceId::derive("w"),
            parent: None,
            vendor: Vendor::Claude,
            account: None,
            model: None,
            permission: None,
            session: None,
            vendor_session_id: None,
            // One MaxHQ runs, as a session outside your projects pushes less.
            control: Control::Held,
            pid: None,
            link: AgentLink::Live,
            title: title.into(),
            activity,
            context: None,
            started_at: Timestamp(1),
            last_activity_at: Timestamp(2),
            branch: None,
            inbox: Default::default(),
            origin: None,
            pulls: Vec::new(),
            taking_over: false,
            asleep: false,
            effort: None,
            running: None,
            moved: None,
            local: None,
            usage: None,
            update: None,
            worktree: None,
            ended_with: None,
            cli: None,
            queued_switch: None,
            mcp: None,
            notify: None,
            takes_messages: false,
            route: None,
        }),
    }
}

pub(crate) fn prompt(
    kind: AttentionKind,
    summary: &str,
    options: Vec<AttentionOption>,
) -> Vec<Change> {
    vec![
        Change::Upsert {
            value: Entity::Attention(AttentionEvent {
                id: attention_id(),
                agent: agent_id(),
                kind,
                summary: summary.into(),
                options,
                accepts_text: false,
                created_at: Timestamp(3),
                expires_at: None,
                action: None,
                away: None,
            }),
        },
        agent(Activity::NeedsInput {
            attention: attention_id(),
        }),
    ]
}

fn allow_deny() -> Vec<AttentionOption> {
    ["Allow", "Deny"]
        .into_iter()
        .map(|label| AttentionOption {
            id: label.to_lowercase(),
            label: label.into(),
            kind: None,
        })
        .collect()
}

/// Opens a push's sealed part with `phone`'s key.
fn opened(got: &Got, phone: PhoneId) -> Value {
    opened_text(got.body["c"].as_str().unwrap(), phone)
}

/// [`opened`] by the phone whose token the push went to.
fn opened_by_its_phone(got: &Got) -> Value {
    let name = if got.path.ends_with(TOKEN_B) {
        "phone-b"
    } else {
        "phone-a"
    };
    opened(got, phone(name))
}

/// Opens a push's sealed text as a phone does, whichever seal it has.
fn opened_text(text: &str, phone: PhoneId) -> Value {
    let private = phone_private(phone);
    let plain = match text.strip_prefix(HYBRID) {
        Some(text) => {
            maxhq_pq::seal::open(&private, PUSH_INFO, &STANDARD.decode(text).unwrap()).unwrap()
        }
        None => open(&private, &STANDARD.decode(text).unwrap()).unwrap(),
    };
    serde_json::from_slice(&plain).unwrap()
}

#[tokio::test]
async fn push_waits_its_hold_then_goes_sealed_with_only_the_placeholder_in_the_clear() {
    let mut h = Harness::new().await;
    h.tokens(&[PushKind::NeedsInput]);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Permission, SUMMARY, allow_deny()));

    h.clock.advance(HOLD - Duration::from_millis(1));
    assert!(watch.due().is_empty(), "still held");
    h.clock.advance(Duration::from_millis(1));
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
    assert!(watch.due().is_empty(), "sent once");

    let mut got = h.fake.take();
    got.sort_by(|a, b| a.path.cmp(&b.path));
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(got[1].path, format!("/3/device/{TOKEN_B}"));
    let one = &got[0];
    assert_eq!(one.headers["apns-topic"], "com.example.maxhq");
    assert_eq!(one.headers["apns-push-type"], "alert");
    assert_eq!(
        one.headers["apns-collapse-id"],
        format!("needs-input:{}", attention_id())
    );
    assert!(one.headers["authorization"].starts_with("bearer "));
    assert_eq!(
        got[0].headers["authorization"], got[1].headers["authorization"],
        "one provider token for both"
    );

    // Only the placeholder in the clear.
    let mut clear = one.body.clone();
    let sealed = clear.as_object_mut().unwrap().remove("c").unwrap();
    assert_eq!(
        clear,
        serde_json::json!({
            "aps": {
                "alert": { "title": "MaxHQ", "body": "An agent needs you" },
                "mutable-content": 1,
                "thread-id": agent_id().to_string(),
                "category": "permission",
                "sound": "default",
                "interruption-level": "time-sensitive",
                "relevance-score": 1,
            },
            "e": attention_id().to_string(),
        })
    );
    // The headers too; the sealed part is random bytes.
    let text = format!("{clear} {:?}", one.headers);
    for private in [TITLE_TEXT, SUMMARY, "maxhq on devbox", "Allow"] {
        assert!(!text.contains(private), "{private} in the clear");
    }
    assert!(sealed.is_string());

    // Each phone opens its own, and not the other's.
    assert_eq!(
        opened(one, phone("phone-a")),
        serde_json::json!({
            "title": TITLE_TEXT,
            "subtitle": "devbox",
            "body": SUMMARY,
            "agent": agent_id(),
            "device": h.hub.device().id,
            "attention": attention_id(),
            "options": [
                { "id": "allow", "label": "Allow" },
                { "id": "deny", "label": "Deny" },
            ],
        })
    );
    let sealed = STANDARD.decode(one.body["c"].as_str().unwrap()).unwrap();
    assert!(open(&phone_private(phone("phone-b")), &sealed).is_err());
    opened(&got[1], phone("phone-b"));
}

/// An action the agent asked, alerting at `alerted`, with what the
/// phone's buttons need.
fn action(alerted: Timestamp, need: ActionNeed, value: Option<ValueAsk>) -> Change {
    Change::Upsert {
        value: Entity::Attention(AttentionEvent {
            id: attention_id(),
            agent: agent_id(),
            kind: AttentionKind::Action,
            summary: "Give the printer's address".into(),
            options: Vec::new(),
            accepts_text: value.is_some(),
            created_at: alerted,
            expires_at: None,
            action: Some(Box::new(ActionMark {
                ask: ActionAsk {
                    title: "Give the printer's address".into(),
                    why: "To print".into(),
                    steps: String::new(),
                    need,
                    fallback: (need == ActionNeed::Optional).then(|| "print to PDF".into()),
                    device: DeviceId::derive("nl"),
                    device_name: "devbox".into(),
                    value,
                    check: None,
                    asked_by: None,
                    key: None,
                },
                clock: ActionClock {
                    fallback_at: None,
                    expires_at: None,
                    later_until: None,
                    alerted_at: alerted,
                    reminded_at: None,
                },
                item: maxhq_protocol::timeline::ItemId("maxhq-action-1".into()),
                checking: None,
            })),
            away: None,
        }),
    }
}

#[tokio::test]
async fn an_action_pushes_with_the_buttons_it_needs_and_no_three_minute_reminder() {
    let mut h = Harness::new().await;
    h.tokens(&[PushKind::NeedsInput]);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    let value = ValueAsk {
        label: "Printer IP".into(),
        kind: ValueKind::Ip,
        placeholder: Some("192.168.1.20".into()),
    };
    watch.observe(vec![action(
        Timestamp::now(),
        ActionNeed::Optional,
        Some(value),
    )]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
    let got = h.fake.take();
    let aps = &got[0].body["aps"];
    assert_eq!(aps["category"], "action-value");
    assert_eq!(
        aps["interruption-level"], "active",
        "an optional one isn't urgent"
    );
    assert_eq!(aps["sound"], "default");
    assert_eq!(got[0].body["e"], attention_id().to_string());
    let sealed = opened(&got[0], phone("phone-a"));
    assert_eq!(sealed["title"], "Give the printer's address");
    assert_eq!(sealed["action"]["need"], "optional");
    assert_eq!(sealed["action"]["fallback"], "print to PDF");
    assert_eq!(sealed["action"]["value"]["kind"], "ip");
    h.clock.advance(REMIND);
    assert!(watch.due().is_empty(), "no 3-minute reminder");
}

#[tokio::test]
async fn an_old_action_pushes_nothing_when_the_watch_starts() {
    let h = Harness::new().await;
    h.tokens(&[PushKind::NeedsInput]);
    let mut watch = h.watch();
    let long_ago = Timestamp(Timestamp::now().0 - 60 * 60 * 1000);
    watch.observe(vec![
        action(long_ago, ActionNeed::Required, None),
        agent(Activity::NeedsInput {
            attention: attention_id(),
        }),
    ]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty());
}

#[tokio::test]
async fn a_prompt_only_its_card_may_answer_pushes_without_the_deny_button() {
    let mut h = Harness::new().await;
    h.tokens(&[PushKind::NeedsInput]);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Permission, SUMMARY, Vec::new()));
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
    let got = h.fake.take();
    let aps = &got[0].body["aps"];
    assert!(aps.get("category").is_none(), "{aps}");
    assert_eq!(aps["interruption-level"], "time-sensitive");
    assert_eq!(got[0].body["e"], attention_id().to_string());
}

#[tokio::test]
async fn push_is_dropped_when_the_prompt_clears_inside_the_hold() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Permission, SUMMARY, allow_deny()));
    h.clock.advance(Duration::from_secs(3));
    // Answered on the Mac.
    watch.observe(vec![
        Change::Remove {
            key: EntityKey::Attention(attention_id()),
        },
        agent(Activity::Busy),
    ]);
    h.clock.advance(Duration::from_secs(10));
    assert!(watch.due().is_empty());
    assert!(watch.next().is_none());
    assert!(h.fake.take().is_empty());
}

#[tokio::test]
async fn push_skips_the_agent_a_phone_shows_until_presence_runs_out() {
    let mut h = Harness::new().await;
    h.tokens(&[PushKind::Finished]);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    h.push.presence(phone("phone-a"), Some(agent_id()));
    h.push
        .presence(phone("phone-b"), Some(AgentId::derive("another")));
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done]);
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_B}"));
    assert_eq!(
        got[0].headers["apns-collapse-id"],
        format!("done:{}", agent_id())
    );
    assert!(got[0].body.get("e").is_none());
    let aps = &got[0].body["aps"];
    for field in ["category", "sound", "interruption-level", "relevance-score"] {
        assert!(aps.get(field).is_none(), "{field} on a finished turn");
    }

    // Presence counts for 45 seconds.
    h.clock.advance(PRESENCE - HOLD);
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![done_saying("The next turn is done.")]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
    assert_eq!(h.fake.take().len(), 2);
}

#[tokio::test]
async fn a_notice_about_no_agent_goes_at_once_by_the_limit_switch() {
    let mut h = Harness::new().await;
    h.push
        .set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::Limit]));
    h.push
        .set_token(phone("phone-b"), token(TOKEN_B, &[PushKind::NeedsInput]));
    // A phone that shows an agent still gets a notice about none.
    h.push.presence(phone("phone-a"), Some(agent_id()));
    let notification = Notification {
        id: "reset:account:5:24".into(),
        agent: AgentId::derive("reset:account:5:24"),
        title: "Work".into(),
        subtitle: Some("devbox".into()),
        body: "A banked Codex reset expires in 1 day".into(),
        sound: false,
    };
    let about = "0199a7c2-0000-7000-8000-000000000005".to_owned();
    let out = h
        .push
        .announced(&notification, about.clone(), PushKind::Limit);
    assert_eq!(out.len(), 1, "only the phone that takes limits");
    for out in out {
        assert_eq!(h.push.send(out).await, Sent::Done);
    }
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(got[0].headers["apns-collapse-id"], "reset:account:5:24");
    assert_eq!(got[0].body["aps"]["thread-id"], about);
    assert!(got[0].body["aps"].get("sound").is_none());
    assert_eq!(
        opened(&got[0], phone("phone-a")),
        serde_json::json!({
            "title": "Work",
            "subtitle": "devbox",
            "body": "A banked Codex reset expires in 1 day",
            "agent": about,
            "device": h.hub.device().id,
        })
    );
}

#[tokio::test]
async fn a_run_that_waits_on_you_goes_time_sensitive_by_its_own_switch() {
    let mut h = Harness::new().await;
    h.push
        .set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::RunGate]));
    h.push
        .set_token(phone("phone-b"), token(TOKEN_B, &[PushKind::NeedsInput]));
    let notification = Notification {
        id: "run-gate:gate".into(),
        agent: AgentId::derive("run-gate:gate"),
        title: "app v0.1.12 waits for macos-signing".into(),
        subtitle: Some("devbox".into()),
        body: "6 jobs · Release #58 · started by octo".into(),
        sound: true,
    };
    let about = "run-gate:0199a7c2-0000-7000-8000-000000000009".to_owned();
    let out = h.push.announced_as(
        &notification,
        about.clone(),
        PushKind::RunGate,
        Some("run-gate"),
    );
    assert_eq!(out.len(), 1, "only the phone that takes approvals");
    for out in out {
        assert_eq!(h.push.send(out).await, Sent::Done);
    }
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(got[0].headers["apns-collapse-id"], "run-gate:gate");
    let aps = &got[0].body["aps"];
    assert_eq!(aps["thread-id"], about);
    assert_eq!(aps["category"], "run-gate");
    assert_eq!(aps["sound"], "default");
    assert_eq!(aps["interruption-level"], "time-sensitive");
    assert!(got[0].body.get("e").is_none(), "no prompt to answer");
}

#[tokio::test]
async fn push_follows_each_phones_switches() {
    let mut h = Harness::new().await;
    h.push
        .set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::Limit]));
    h.push.set_token(phone("phone-b"), token(TOKEN_B, &[]));
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Question, SUMMARY, Vec::new()));
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "neither wants prompts or turns");

    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![agent(Activity::WaitingForLimitReset {
        resets_at: None,
    })]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done]);
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_A}"));
    assert!(got[0].body["aps"].get("interruption-level").is_none());

    // An error prompt goes by the error switch.
    h.push
        .set_token(phone("phone-b"), token(TOKEN_B, &[PushKind::Error]));
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Error, "It stopped", Vec::new()));
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done]);
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_B}"));
    assert!(got[0].body["aps"].get("category").is_none());
    assert_eq!(got[0].body["aps"]["interruption-level"], "time-sensitive");
}

#[tokio::test]
async fn push_reminds_once_of_a_prompt_still_open() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Permission, SUMMARY, allow_deny()));
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
    let first = h.fake.take();

    h.clock.advance(REMIND - Duration::from_millis(1));
    assert!(watch.due().is_empty(), "not yet");
    // Phone B opened the agent since.
    h.push.presence(phone("phone-b"), Some(agent_id()));
    h.clock.advance(Duration::from_millis(1));
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done]);
    let again = h.fake.take();
    assert_eq!(again[0].path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(
        again[0].headers["apns-collapse-id"], first[0].headers["apns-collapse-id"],
        "in place of the first"
    );
    assert_eq!(again[0].body["aps"], first[0].body["aps"]);

    // Only the one.
    assert!(watch.next().is_none());
    h.clock.advance(REMIND * 4);
    assert!(watch.due().is_empty());
}

#[tokio::test]
async fn push_reminds_of_nothing_answered_or_unpushed() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Question, SUMMARY, Vec::new()));
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await.len(), 2);
    h.fake.take();
    // Answered before the reminder.
    h.clock.advance(Duration::from_secs(60));
    watch.observe(vec![
        Change::Remove {
            key: EntityKey::Attention(attention_id()),
        },
        agent(Activity::Busy),
    ]);
    assert!(watch.next().is_none());
    h.clock.advance(REMIND);
    assert!(watch.due().is_empty());

    // A turn's end gets none.
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await.len(), 2);
    assert!(watch.next().is_none());

    // Nor a prompt that went to no phone, as one each phone shows.
    h.push.presence(phone("phone-a"), Some(agent_id()));
    h.push.presence(phone("phone-b"), Some(agent_id()));
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(prompt(AttentionKind::Permission, SUMMARY, allow_deny()));
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty());
    assert!(watch.next().is_none());
}

#[tokio::test]
async fn push_drops_a_token_apns_calls_gone() {
    let h = Harness::new().await;
    h.tokens(&[PushKind::Finished]);
    h.fake.answer(TOKEN_A, 410, "Unregistered");
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    let mut sent = h.send_all(&mut watch).await;
    sent.sort_by_key(|sent| *sent != Sent::Gone);
    assert_eq!(sent, [Sent::Gone, Sent::Done]);
    let state = h.push.lock();
    assert!(state.tokens.get(phone("phone-a")).is_none());
    assert!(state.tokens.get(phone("phone-b")).is_some());
    drop(state);

    // The file has only the one left.
    let again = Push::open(
        h.hub.clone(),
        Folder::open(h._temp.path().join(DIR)).unwrap(),
        h.clock.clone(),
        Services {
            apns: Apns::at(h.fake.url.clone()),
            apns_key: Arc::new(|| None),
            fcm: Fcm::at(&h.fcm.url),
            fcm_key: Arc::new(|| None),
        },
    );
    let state = again.lock();
    assert!(state.tokens.get(phone("phone-a")).is_none());
    assert!(state.tokens.get(phone("phone-b")).is_some());
}

#[tokio::test]
async fn push_makes_a_new_provider_token_once_apns_says_it_expired() {
    let mut h = Harness::new().await;
    h.push
        .set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::Finished]));
    let first = h.key.token(h.clock.wall()).unwrap();
    h.fake.answer(TOKEN_A, 403, "ExpiredProviderToken");
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    h.send_all(&mut watch).await;
    let got = h.fake.take();
    assert_eq!(got.len(), 2, "tried again once");
    assert_eq!(
        got[0].headers["authorization"],
        format!("bearer {}", first.expose())
    );
    assert_ne!(
        got[1].headers["authorization"],
        got[0].headers["authorization"]
    );
}

#[tokio::test]
async fn push_stays_under_four_kilobytes() {
    let mut h = Harness::new().await;
    h.tokens(&[PushKind::NeedsInput]);
    h.hybrid("phone-b", TOKEN_B);
    let mut watch = h.watch();
    let long = "\"quoted\" é ".repeat(2_000);
    watch.observe(vec![agent_titled(Activity::Busy, &long)]);
    let options = (0..8)
        .map(|n| AttentionOption {
            id: format!("option-{n}"),
            label: "\u{1}".repeat(60),
            kind: None,
        })
        .collect();
    let mut changes = prompt(AttentionKind::Question, &long, options);
    changes[1] = agent_titled(
        Activity::NeedsInput {
            attention: attention_id(),
        },
        &long,
    );
    watch.observe(changes);
    h.clock.advance(HOLD);
    let outgoing = watch.due();
    assert_eq!(outgoing.len(), 2);
    for out in &outgoing {
        let body = out.body();
        assert!(body.len() < 4_096, "{} bytes", body.len());
    }
    for out in outgoing {
        h.push.send(out).await;
    }
    for got in h.fake.take() {
        let sealed = opened_by_its_phone(&got);
        assert!(sealed["title"].as_str().unwrap().starts_with("\"quoted\""));
        assert_eq!(sealed["attention"], serde_json::json!(attention_id()));
    }
}

/// The end goes by what it takes in the JSON, so it neither runs over nor
/// takes more than it has to.
#[test]
fn a_message_loses_exactly_what_its_json_is_over_by() {
    let text = "a\"\\\n\r\t\u{8}\u{c}\u{1}\u{7f}é🦀z".repeat(3);
    let json = |text: &str| serde_json::to_string(text).unwrap().len();
    for over in 1..json(&text) - 2 {
        let cut = shorten(&text, over);
        let gone = json(&text) - json(&cut);
        assert!((over..over + 6).contains(&gone), "{over}: {gone}");
    }
    assert_eq!(shorten(&text, 10_000), "");
}

/// A long message is cut to what's left beside the seal, which is less with
/// a post-quantum one, and keeps its options.
#[tokio::test]
async fn a_long_message_fills_the_room_its_seal_leaves() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    h.hybrid("phone-b", TOKEN_B);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    let long = "Run é \"it\"? ".repeat(1_000);
    watch.observe(prompt(AttentionKind::Permission, &long, allow_deny()));
    h.clock.advance(HOLD);
    for out in watch.due() {
        let size = out.body().len();
        assert!((3_500..4_096).contains(&size), "{size} bytes");
        h.push.send(out).await;
    }
    let got = h.fake.take();
    assert_eq!(got.len(), 2);
    for got in got {
        let sealed = opened_by_its_phone(&got);
        assert!(long.starts_with(sealed["body"].as_str().unwrap()));
        assert_eq!(sealed["options"].as_array().unwrap().len(), 2);
    }
}

/// A phone that sent its X-Wing key gets the post-quantum seal, and one
/// that didn't still gets the one it opens.
#[tokio::test]
async fn each_phone_gets_the_strongest_seal_it_opens() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    h.hybrid("phone-b", TOKEN_B);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    h.send_all(&mut watch).await;
    let got = h.fake.take();
    assert_eq!(got.len(), 2);
    for got in &got {
        let carried = got.body["c"].as_str().unwrap();
        assert_eq!(carried.starts_with(HYBRID), got.path.ends_with(TOKEN_B));
        assert_eq!(opened_by_its_phone(got)["title"], TITLE_TEXT);
    }
}

#[tokio::test]
async fn a_key_that_isnt_one_is_refused_and_the_token_before_stays() {
    let h = Harness::new().await;
    h.hybrid("phone-a", TOKEN_A);
    for bad in ["", "not base64", &STANDARD.encode([7; 32])] {
        let push = PushToken {
            hybrid_public: Some(bad.to_owned()),
            ..token(TOKEN_B, ALL)
        };
        assert_eq!(
            h.push.set_token(phone("phone-a"), push),
            refused("The phone's push key isn't an X-Wing key.")
        );
    }
    let state = h.push.lock();
    let kept = state.tokens.get(phone("phone-a")).unwrap();
    assert_eq!(kept.token.expose(), TOKEN_A);
    assert!(kept.hybrid_public.is_some());
}

#[tokio::test]
async fn agents_back_from_a_restart_push_nothing_until_they_do_something() {
    let h = Harness::new().await;
    h.tokens(ALL);
    // `maxd` starts with an agent whose turn ended unread long ago. Its
    // CLI comes back: it shows as starting, then as it was.
    h.hub.apply([agent(Activity::DoneUnread)]);
    let mut watch = h.watch();
    watch.observe(vec![agent(Activity::Starting)]);
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "nothing new happened");

    // A turn it runs after that pushes as ever.
    let at = |activity, ms| {
        let Change::Upsert {
            value: Entity::Agent(mut agent),
        } = agent(activity)
        else {
            unreachable!("an agent is an upsert");
        };
        agent.last_activity_at = Timestamp(ms);
        Change::Upsert {
            value: Entity::Agent(agent),
        }
    };
    watch.observe(vec![at(Activity::Busy, 5)]);
    watch.observe(vec![at(Activity::DoneUnread, 6)]);
    h.clock.advance(HOLD);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done, Sent::Done]);
}

#[tokio::test]
async fn push_skips_what_was_waiting_at_start_and_agents_on_other_devices() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    h.hub
        .apply(prompt(AttentionKind::Permission, SUMMARY, allow_deny()));
    let mut watch = h.watch();
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "already waiting at start");

    // A peer's agent is the peer's to push.
    watch.observe(vec![Change::Upsert {
        value: Entity::Workspace(Workspace {
            id: WorkspaceId::derive("w"),
            project: None,
            device: maxhq_protocol::ids::DeviceId::derive("elsewhere"),
            location: WorkspaceLocation::Folder {
                path: "/src/maxhq".into(),
            },
            managed: None,
            clone: None,
            main: None,
        }),
    }]);
    watch.observe(vec![agent(Activity::Busy)]);
    watch.observe(vec![agent(Activity::DoneUnread)]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty());
    assert!(h.fake.take().is_empty());
}

#[tokio::test]
async fn push_refuses_tokens_that_arent_and_forgets_a_phone() {
    let h = Harness::new().await;
    let set = |hex: &str, topic: &str| {
        let mut push = token(hex, ALL);
        push.topic = topic.into();
        h.push.set_token(phone("phone-a"), push)
    };
    for outcome in [
        set("not hex at all, not hex at all", "com.example.maxhq"),
        set("abc", "com.example.maxhq"),
        set(&format!("{TOKEN_A}/../x"), "com.example.maxhq"),
        set(TOKEN_A, ""),
        set(TOKEN_A, "com.example.maxhq\nx"),
    ] {
        let ActionOutcome::Refused { reason } = outcome else {
            panic!("refused");
        };
        assert!(!reason.contains(TOKEN_A), "{reason}");
    }
    assert!(h.push.lock().tokens.get(phone("phone-a")).is_none());
    h.tokens(ALL);
    h.push.forget(phone("phone-a"));
    assert!(h.push.lock().tokens.get(phone("phone-a")).is_none());
    assert!(h.push.lock().tokens.get(phone("phone-b")).is_some());
}

#[tokio::test]
async fn push_runs_from_the_hub_on_the_watch_loop() {
    let mut h = Harness::new().await;
    install(h.push.clone());
    assert_eq!(
        set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::Finished])),
        ActionOutcome::Done
    );
    presence(phone("phone-a"), None);
    h.hub.apply([agent(Activity::Busy)]);
    tokio::spawn(h.push.clone().watch());
    // Let the loop take the first state before the turn ends.
    tokio::time::sleep(Duration::from_millis(50)).await;
    h.hub.apply([agent(Activity::DoneUnread)]);
    while h.clock.sleepers() == 0 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    h.clock.advance(HOLD);
    let got = tokio::time::timeout(Duration::from_secs(10), h.fake.got.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(got.path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(opened(&got, phone("phone-a"))["title"], TITLE_TEXT);
    forget(phone("phone-a"));
}

/// The agent, idle, with these runaways.
fn running_away(runaways: Vec<Runaway>) -> Change {
    let Change::Upsert {
        value: Entity::Agent(mut agent),
    } = agent(Activity::Idle)
    else {
        unreachable!()
    };
    agent.usage = Some(Box::new(AgentUsage {
        runaways,
        ..AgentUsage::default()
    }));
    Change::Upsert {
        value: Entity::Agent(agent),
    }
}

/// A leftover `vitest` with this process ID.
fn leftover(pid: u32, cpu: f32, cleared: bool) -> Runaway {
    Runaway {
        kind: RunawayKind::Leftover,
        process: UsageProcess {
            name: "vitest".into(),
            pid,
            start: 7,
            cpu,
            memory: 1 << 30,
            after_turn: true,
            cli: false,
        },
        since: Timestamp(5),
        cpu,
        cleared,
    }
}

#[tokio::test]
async fn a_runaway_pushes_once_under_the_limit_switch_and_not_time_sensitive() {
    let mut h = Harness::new().await;
    h.push
        .set_token(phone("phone-a"), token(TOKEN_A, &[PushKind::Limit]));
    h.push
        .set_token(phone("phone-b"), token(TOKEN_B, &[PushKind::NeedsInput]));
    let mut watch = h.watch();
    watch.observe(vec![running_away(vec![leftover(41, 80.0, false)])]);
    h.clock.advance(HOLD);
    assert_eq!(
        h.send_all(&mut watch).await,
        [Sent::Done],
        "phone-b wants prompts only"
    );
    let got = h.fake.take();
    assert_eq!(got[0].path, format!("/3/device/{TOKEN_A}"));
    assert_eq!(
        got[0].headers["apns-collapse-id"],
        format!("runaway:{}", agent_id())
    );
    let aps = &got[0].body["aps"];
    for field in ["category", "sound", "interruption-level", "relevance-score"] {
        assert!(aps.get(field).is_none(), "{field} on a runaway");
    }
    let sealed = opened(&got[0], phone("phone-a"));
    assert_eq!(sealed["title"], TITLE_TEXT);
    assert_eq!(sealed["body"], "Left vitest running after its turn");

    // The same runaway moving on pushes nothing more.
    watch.observe(vec![running_away(vec![leftover(41, 95.0, false)])]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "once per runaway");

    // One cleared inside its hold goes nowhere.
    let both = vec![leftover(41, 95.0, false), leftover(42, 60.0, false)];
    watch.observe(vec![running_away(both)]);
    let cleared = vec![leftover(41, 95.0, false), leftover(42, 60.0, true)];
    watch.observe(vec![running_away(cleared)]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "cleared before its push");

    // One that ends and comes back is a new runaway, and so is another,
    // but an agent's next push waits an hour.
    watch.observe(vec![running_away(Vec::new())]);
    let next = vec![leftover(41, 70.0, false), leftover(43, 60.0, false)];
    watch.observe(vec![running_away(next)]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty(), "too soon after the last");
    h.clock.advance(RUNAWAY_EVERY);
    assert_eq!(h.send_all(&mut watch).await, [Sent::Done], "one for both");
    assert_eq!(h.fake.take().len(), 1);

    // One that ended by then was never worth a push.
    watch.observe(vec![running_away(Vec::new())]);
    h.clock.advance(RUNAWAY_EVERY);
    assert!(watch.due().is_empty());
}

#[tokio::test]
async fn a_runaway_open_at_start_pushes_nothing() {
    let mut h = Harness::new().await;
    h.tokens(ALL);
    h.hub.apply([running_away(vec![leftover(41, 80.0, false)])]);
    let mut watch = h.watch();
    watch.observe(vec![running_away(vec![leftover(41, 90.0, false)])]);
    h.clock.advance(HOLD);
    assert!(watch.due().is_empty());
    assert!(h.fake.take().is_empty());
}
