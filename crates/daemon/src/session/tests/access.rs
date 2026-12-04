// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Access an agent asks you for past its grant: a test device, starting an
//! agent or reaching one, the answers on its card, the rights you give for
//! a time and how a save of the grant keeps them, an agent another agent
//! started, and the device setting that refuses instead of asking.

use maxhq_core::agents::{asked_right_id, NOT_ALLOWED, NO_LEASES};
use maxhq_protocol::agents::{
    AccessLevel, Actor, LeaveContainer, Limits, Permission, Reach, TestDevices, Timed, TimedRight,
    DEPTH,
};
use maxhq_protocol::ids::PermissionId;
use maxhq_protocol::leases::TestKind;
use maxhq_protocol::tasks::TaskTarget;
use maxhq_protocol::timeline::{AccessAsk, AccessWant};
use serde_json::{json, Value};

use super::agents::child_of;
use super::tasks::{hourly, task};
use super::*;
use crate::session::access::{ALWAYS_ID, FOR_HOUR_ID, QUESTION};
use crate::session::reach::{ALLOW_ONCE_ID, DENY_ID};

/// What a lease reads when you say no.
const LEASE_DENIED: &str = "The user didn't let you lease that test device.";
/// What a call reads when nobody answered in time.
const UNANSWERED: &str = "The user didn't answer in time, so this call didn't go.";
/// An hour, as the notification's button gives it.
const HOUR: Duration = Duration::from_secs(60 * 60);

/// The lead's own grant.
fn held() -> PermissionId {
    PermissionId::derive("p")
}

/// A grant for `lead` here that starts Claude and Codex agents and asks
/// before each lease.
fn grant_for(lead: AgentId) -> Permission {
    Permission {
        id: held(),
        holder: Actor::Agent { agent: lead },
        home: device().id,
        devices: vec![device().id],
        vendors: vec![Vendor::Claude, Vendor::Codex],
        accounts: None,
        places: None,
        depth: DEPTH,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: LeaveContainer::Ask,
        reach: None,
        picks: Vec::new(),
        starts: true,
        tests: Some(TestDevices::Ask),
        timed: Vec::new(),
    }
}

/// A `lease_open` call for `kind`.
fn lease(kind: &str) -> Value {
    json!({"kind": kind})
}

/// A `start_agent` call for a Claude agent in the project folder.
fn start(h: &Harness, key: &str) -> Value {
    json!({
        "request_id": key,
        "task": format!("task {key}"),
        "vendor": "claude",
        "folder": h.folder.display().to_string(),
    })
}

/// A `send_agent` call to `to`.
fn message_to(key: &str, to: AgentId) -> Value {
    json!({"request_id": key, "agent": to, "text": "Ship it"})
}

/// A button or option by its id.
fn option(id: &str) -> AttentionAnswer {
    AttentionAnswer::Option { id: id.into() }
}

/// Answers a card from `inbox`.
async fn answer_with(
    inbox: &mut Inbox,
    event: AttentionId,
    answer: AttentionAnswer,
) -> AnswerOutcome {
    let key = IdempotencyKey::generate();
    inbox.send(ClientMessage::Answer {
        idempotency_key: key,
        event,
        answer,
        refs: Vec::new(),
    });
    inbox.answered(key).await
}

impl Harness {
    /// The cards about access open now.
    fn access_asks(&self) -> Vec<AttentionEvent> {
        self.hub
            .snapshot()
            .entities
            .into_iter()
            .filter_map(|entity| match entity {
                Entity::Attention(event)
                    if event.summary.contains(" wants a test device: ")
                        || event.summary.contains(" wants to start an agent: ") =>
                {
                    Some(event)
                }
                _ => None,
            })
            .collect()
    }

    /// Waits for the one access card there should be.
    async fn access_ask(&self) -> AttentionEvent {
        eventually("an access card", || !self.access_asks().is_empty()).await;
        let cards = self.access_asks();
        assert_eq!(cards.len(), 1, "{cards:#?}");
        cards.into_iter().next().expect("there's one")
    }

    /// The item of `card` in `lead`'s feed.
    async fn card_item(&mut self, lead: AgentId, card: AttentionId) -> TimelineItem {
        let mut update = self.open(lead, None, 200).await;
        let items = loop {
            match update {
                TimelineUpdate::Reset { items, .. } => break items,
                TimelineUpdate::Events { .. } => update = self.phone.timeline(lead).await,
                other => panic!("expected a reset, got {other:?}"),
            }
        };
        let found = items.iter().find(
            |item| matches!(item.body, ItemBody::Question { attention, .. } if attention == card),
        );
        found.cloned().unwrap_or_else(|| {
            let questions: Vec<_> = (items.iter())
                .filter(|item| matches!(item.body, ItemBody::Question { .. }))
                .collect();
            panic!("the feed has no card {card}: {questions:#?}")
        })
    }

    /// The facts on the open access card in `lead`'s feed.
    async fn access_facts(&mut self, lead: AgentId, card: AttentionId) -> AccessAsk {
        let item = self.card_item(lead, card).await;
        match item.body {
            ItemBody::Question {
                questions,
                answers: None,
                ..
            } => (questions.into_iter())
                .find(|question| question.id == QUESTION)
                .and_then(|question| question.consent?.access)
                .expect("the card says what it asks for"),
            other => panic!("the card isn't open: {other:?}"),
        }
    }

    /// What the access card `card` in `lead`'s feed shows you picked.
    async fn card_answer(&mut self, lead: AgentId, card: AttentionId) -> Vec<String> {
        let item = self.card_item(lead, card).await;
        match item.body {
            ItemBody::Question {
                answers: Some(answers),
                ..
            } => answers
                .into_iter()
                .flat_map(|answer| answer.values)
                .collect(),
            other => panic!("the card is still open: {other:?}"),
        }
    }
}

#[tokio::test]
async fn a_lease_without_a_grant_asks_and_allow_once_lets_one_go() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Test it")).await;
    h.call_later(session, lead, "o1", "lease_open", lease("ios_simulator"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(card.agent, lead, "it asks in the lead's feed");
    let ids: Vec<&str> = card.options.iter().map(|o| o.id.as_str()).collect();
    assert_eq!(
        ids,
        [ALLOW_ONCE_ID, FOR_HOUR_ID, DENY_ID],
        "the notification never offers Always"
    );
    let ask = h.access_facts(lead, card.id).await;
    assert_eq!(
        ask.want,
        AccessWant::Lease {
            kind: TestKind::IosSimulator
        }
    );
    assert!(!ask.granted);
    assert!(!h.replied("o1"), "the call waits");
    assert!(h.fakes.leases.calls().is_empty());

    // A second call waits for the first answer.
    let second = h
        .call(session, lead, "o2", "lease_open", lease("linux"))
        .await;
    assert!(second.is_err_and(|reason| reason.contains("Wait for that answer")));

    assert_eq!(
        answer_with(&mut h.phone, card.id, option(ALLOW_ONCE_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o1").await, Ok("leased".to_owned()));
    assert_eq!(h.fakes.leases.calls().len(), 1);
    assert!(
        h.db.permissions().unwrap().is_empty(),
        "Allow once keeps nothing"
    );
    eventually("the card closes", || h.access_asks().is_empty()).await;

    // The next lease asks again, and Deny refuses it.
    h.call_later(session, lead, "o3", "lease_open", lease("ios_simulator"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(DENY_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o3").await, Err(LEASE_DENIED.to_owned()));
    assert_eq!(h.fakes.leases.calls().len(), 1);

    // A card nobody answers refuses its call once its wait is over.
    h.call_later(session, lead, "o4", "lease_open", lease("ios_simulator"))
        .await;
    h.access_ask().await;
    h.clock
        .advance(Duration::from_secs(maxhq_core::tools::agents::WAIT + 1));
    assert_eq!(h.answer("o4").await, Err(UNANSWERED.to_owned()));
    eventually("the card closes", || h.access_asks().is_empty()).await;
}

#[tokio::test]
async fn always_gives_an_agent_without_a_grant_one_that_leases_only_that_kind() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Test it")).await;
    h.call_later(session, lead, "o1", "lease_open", lease("ios_simulator"))
        .await;
    let card = h.access_ask().await;

    // A phone whose switch is off can't keep it for good, and no app can
    // pick a time past the longest limit.
    let mut phone = Inbox::from_phone(&h.sessions, PhoneId::derive("switched off"));
    assert_eq!(
        answer_with(&mut phone, card.id, option(ALWAYS_ID)).await,
        AnswerOutcome::UnknownEvent
    );
    assert_eq!(
        answer_with(&mut h.phone, card.id, option("allow_for:43201")).await,
        AnswerOutcome::UnknownEvent
    );
    assert_eq!(h.access_asks().len(), 1, "the card stays open");

    assert_eq!(
        answer_with(&mut h.phone, card.id, option(ALWAYS_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o1").await, Ok("leased".to_owned()));
    let kept = h
        .kept_grant(asked_right_id(lead))
        .expect("it has a grant now");
    assert_eq!(kept.holder, Actor::Agent { agent: lead });
    assert_eq!(kept.tests, Some(TestDevices::Allowed));
    assert_eq!(kept.test_kinds, [TestKind::IosSimulator]);
    assert!(!kept.starts, "it starts no agents");
    assert_eq!(kept.reach, Some(Reach::Own));
    assert!(kept.picks.is_empty() && kept.timed.is_empty());

    // That kind goes from now on; another kind asks, outside the kinds.
    let again = h
        .call(session, lead, "o2", "lease_open", lease("ios_simulator"))
        .await;
    assert_eq!(again, Ok("leased".to_owned()));
    assert!(h.access_asks().is_empty());
    h.call_later(session, lead, "o3", "lease_open", lease("linux"))
        .await;
    let card = h.access_ask().await;
    let ask = h.access_facts(lead, card.id).await;
    assert!(ask.granted && ask.outside, "{ask:?}");
}

#[tokio::test]
async fn a_time_limit_lasts_through_a_restart_and_ends_on_time() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Test it")).await;
    h.give(grant_for(lead)).await;
    h.call_later(session, lead, "o1", "lease_open", lease("linux"))
        .await;
    let card = h.access_ask().await;
    let ask = h.access_facts(lead, card.id).await;
    assert!(ask.granted && !ask.outside, "it asks before each lease");

    // A phone whose switch is off may give a time limit, which ends by
    // itself.
    let mut phone = Inbox::from_phone(&h.sessions, PhoneId::derive("switched off"));
    let until = Timestamp(h.clock.wall().0 + 60 * 60 * 1000);
    assert_eq!(
        answer_with(&mut phone, card.id, option(FOR_HOUR_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o1").await, Ok("leased".to_owned()));
    let kept = h.kept_grant(held()).expect("the grant stays");
    let linux = TimedRight {
        right: Timed::Lease {
            kind: TestKind::Linux,
            device: h.host.id,
        },
        until,
    };
    assert_eq!(kept.timed, std::slice::from_ref(&linux));
    assert_eq!(
        kept.tests,
        Some(TestDevices::Ask),
        "nothing lasts past the hour"
    );
    let again = h
        .call(session, lead, "o2", "lease_open", lease("linux"))
        .await;
    assert_eq!(again, Ok("leased".to_owned()));
    assert!(h.access_asks().is_empty());

    // A restarted `maxd` keeps it, and drops it once the hour is up.
    h.restart().await;
    assert_eq!(h.kept_grant(held()).unwrap().timed, [linux]);
    h.clock.advance(HOUR);
    eventually("the right ending", || {
        h.kept_grant(held())
            .is_some_and(|kept| kept.timed.is_empty())
    })
    .await;
    let kept = h.kept_grant(held()).unwrap();
    assert_eq!(kept, grant_for(lead), "the rest of the grant stays");
}

#[tokio::test]
async fn a_start_past_the_grant_asks_and_always_widens_it_just_enough() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.give(Permission {
        starts: false,
        ..grant_for(lead)
    })
    .await;

    // With Start agents off it asks, and Allow once starts this agent only.
    h.call_later(session, lead, "s1", "start_agent", start(&h, "s1"))
        .await;
    let card = h.access_ask().await;
    let ask = h.access_facts(lead, card.id).await;
    assert!(
        matches!(
            ask.want,
            AccessWant::Start {
                vendor: Vendor::Claude,
                ..
            }
        ),
        "{ask:?}"
    );
    assert!(ask.granted && !ask.outside);
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(ALLOW_ONCE_ID)).await,
        AnswerOutcome::Accepted
    );
    let child = child_of(&h.answer("s1").await.expect("the start goes"));
    let origin = h.agent(child).origin.expect("an agent started it");
    assert_eq!(origin.permission, held());
    assert!(
        !h.kept_grant(held()).unwrap().starts,
        "Allow once keeps nothing"
    );
    assert_eq!(h.card_answer(lead, card.id).await, ["Allow once"]);

    // A start outside its start rules asks, and Always adds the vendor. The
    // grant names its reach, as an app that shows Start agents sends it.
    h.give(Permission {
        vendors: vec![Vendor::Codex],
        reach: Some(Reach::Own),
        ..grant_for(lead)
    })
    .await;
    h.call_later(session, lead, "s2", "start_agent", start(&h, "s2"))
        .await;
    let card = h.access_ask().await;
    let ask = h.access_facts(lead, card.id).await;
    assert!(ask.granted && ask.outside, "{ask:?}");
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(ALWAYS_ID)).await,
        AnswerOutcome::Accepted
    );
    let answer = h.answer("s2").await;
    assert!(answer.is_ok(), "{answer:?}");
    let kept = h.kept_grant(held()).unwrap();
    assert_eq!(kept.vendors, [Vendor::Codex, Vendor::Claude]);
    assert_eq!(kept.accounts, None, "nothing else narrows");
    let third = h
        .call(session, lead, "s3", "start_agent", start(&h, "s3"))
        .await;
    assert!(third.is_ok(), "{third:?}");
    assert!(h.access_asks().is_empty());
}

#[tokio::test]
async fn a_start_without_a_grant_asks_and_a_time_limit_lets_it_start_here_for_that_time() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.call_later(session, lead, "s1", "start_agent", start(&h, "s1"))
        .await;
    let card = h.access_ask().await;
    assert!(!h.access_facts(lead, card.id).await.granted);
    assert_eq!(
        answer_with(&mut h.phone, card.id, option("allow_for:15")).await,
        AnswerOutcome::Accepted
    );
    let answer = h.answer("s1").await;
    assert!(answer.is_ok(), "{answer:?}");
    let kept = h
        .kept_grant(asked_right_id(lead))
        .expect("it has a grant now");
    assert_eq!(kept.timed.len(), 1);
    assert_eq!(kept.timed[0].right, Timed::Start { device: h.host.id });
    assert!(!kept.starts, "nothing lasts past the time");
    let second = h
        .call(session, lead, "s2", "start_agent", start(&h, "s2"))
        .await;
    assert!(second.is_ok(), "{second:?}");
    assert!(h.access_asks().is_empty());

    // Once the time is up, the grant that held only it goes.
    h.clock.advance(Duration::from_secs(15 * 60));
    eventually("the grant going", || {
        h.kept_grant(asked_right_id(lead)).is_none()
    })
    .await;
    h.call_later(session, lead, "s3", "start_agent", start(&h, "s3"))
        .await;
    h.access_ask().await;
}

#[tokio::test]
async fn an_agent_without_a_grant_asks_to_reach_one_and_a_time_limit_gives_it_a_grant() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, theirs) = h.start_claude(Some("Build it")).await;
    h.pin_for(session, lead, other, AccessLevel::Read, "m1")
        .await;
    h.call_later(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    let card = h.reach_ask().await;
    let ids: Vec<&str> = card.options.iter().map(|o| o.id.as_str()).collect();
    assert_eq!(ids, [ALLOW_ONCE_ID, FOR_HOUR_ID, DENY_ID]);
    let question = h.reach_card_question(lead).await;
    let reach = (question.consent)
        .and_then(|consent| consent.reach)
        .expect("the card carries its facts");
    assert!(reach.timed && !reach.granted, "{reach:?}");

    let mut phone = Inbox::from_phone(&h.sessions, PhoneId::derive("switched off"));
    assert_eq!(
        answer_with(&mut phone, card.id, option(FOR_HOUR_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("s1").await, Ok("Sent.".to_owned()));
    eventually("the message", || {
        h.sent(theirs).iter().any(|text| text.contains("Ship it"))
    })
    .await;
    let kept = h
        .kept_grant(asked_right_id(lead))
        .expect("it has a grant now");
    assert_eq!(
        kept.timed.iter().map(|kept| kept.right).collect::<Vec<_>>(),
        [Timed::Agent {
            agent: other,
            device: h.host.id,
            level: AccessLevel::Control,
        }]
    );
    assert!(kept.picks.is_empty(), "nothing lasts past the hour");
    let sent = h
        .call(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()));

    h.clock.advance(HOUR);
    eventually("the grant going", || {
        h.kept_grant(asked_right_id(lead)).is_none()
    })
    .await;
    h.call_later(session, lead, "s3", "send_agent", message_to("s3", other))
        .await;
    h.reach_ask().await;
}

#[tokio::test]
async fn under_refuse_and_with_test_devices_off_nothing_asks() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Test it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    h.missing_access(MissingAccess::Refuse).await;
    let leased = h
        .call(session, lead, "o1", "lease_open", lease("linux"))
        .await;
    assert_eq!(leased, Err(NO_LEASES.to_owned()));
    let started = h
        .call(session, lead, "s1", "start_agent", start(&h, "s1"))
        .await;
    assert_eq!(started, Err(NOT_ALLOWED.to_owned()));
    let sent = h
        .call(session, lead, "m1", "send_agent", message_to("m1", other))
        .await;
    assert_eq!(sent, Err(NOT_ALLOWED.to_owned()));
    // A grant that asks before each lease is refused as before too.
    h.give(Permission {
        starts: false,
        ..grant_for(lead)
    })
    .await;
    let leased = h
        .call(session, lead, "o2", "lease_open", lease("linux"))
        .await;
    assert!(leased.is_err_and(|reason| reason.contains("allowed to lease")));
    let started = h
        .call(session, lead, "s2", "start_agent", start(&h, "s2"))
        .await;
    assert!(started.is_err_and(|reason| reason.contains("start agents")));
    assert!(h.access_asks().is_empty());

    // Back on Ask me, a grant with test devices off still refuses at once.
    h.missing_access(MissingAccess::Ask).await;
    h.give(Permission {
        tests: Some(TestDevices::Off),
        test_kinds: vec![TestKind::Linux],
        ..grant_for(lead)
    })
    .await;
    let leased = h
        .call(session, lead, "o3", "lease_open", lease("linux"))
        .await;
    assert!(leased.is_err_and(|reason| reason.contains("turned off test devices")));
    assert!(h.access_asks().is_empty());
    assert!(h.fakes.leases.calls().is_empty());
}

#[tokio::test]
async fn a_save_keeps_the_rights_a_card_gave_while_the_sheet_was_open() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Test it")).await;
    h.give(grant_for(lead)).await;
    h.call_later(session, lead, "o1", "lease_open", lease("linux"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(FOR_HOUR_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o1").await, Ok("leased".to_owned()));

    // The sheet opens on the grant with Linux for an hour.
    let loaded = h.kept_grant(held()).expect("the grant");
    let [linux] = &loaded.timed[..] else {
        panic!("not one right: {:?}", loaded.timed);
    };
    let linux = linux.clone();

    // While it's open, a card gives the iOS Simulator for 15 minutes.
    h.call_later(session, lead, "o2", "lease_open", lease("ios_simulator"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(
        answer_with(&mut h.phone, card.id, option("allow_for:15")).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o2").await, Ok("leased".to_owned()));
    let simulator = TimedRight {
        right: Timed::Lease {
            kind: TestKind::IosSimulator,
            device: h.host.id,
        },
        until: Timestamp(h.clock.wall().0 + 15 * 60 * 1000),
    };

    // A save that removes nothing keeps both, and the timed rights the
    // grant itself carries count for nothing.
    let sheet = Permission {
        starts: false,
        timed: Vec::new(),
        ..loaded.clone()
    };
    h.give(sheet.clone()).await;
    let kept = h.kept_grant(held()).unwrap();
    assert!(!kept.starts, "the rest of the save holds");
    assert_eq!(kept.timed, [linux.clone(), simulator.clone()]);

    // Removing Linux in the sheet drops it, and only it.
    let outcome = h
        .act(|key| ClientMessage::GrantPermission {
            key,
            permission: Box::new(Permission {
                timed: vec![simulator.clone()],
                ..sheet
            }),
            removed: vec![linux.clone()],
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.kept_grant(held()).unwrap().timed, [simulator]);
    let again = h
        .call(session, lead, "o3", "lease_open", lease("ios_simulator"))
        .await;
    assert_eq!(again, Ok("leased".to_owned()));
    h.call_later(session, lead, "o4", "lease_open", lease("linux"))
        .await;
    h.access_ask().await;
}

#[tokio::test]
async fn an_agent_another_started_asks_in_its_own_feed_and_answers_change_the_grant_it_runs_under()
{
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Release checklist")).await;
    h.give(Permission {
        starts: true,
        ..grant_for(lead)
    })
    .await;
    let (child, holder) = h.start_child(session, lead, "s1", json!({})).await;

    // Its lease asks in its own feed and names the agent that started it.
    h.call_later(holder, child, "o1", "lease_open", lease("linux"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(card.agent, child, "it asks in its own feed");
    let ask = h.access_facts(child, card.id).await;
    assert_eq!(ask.caller, h.agent(child).title);
    assert_eq!(ask.started_by.as_deref(), Some("Release checklist"));
    assert!(ask.granted && !ask.outside, "{ask:?}");

    // A time limit goes on the grant it was started under, so the agent
    // that started it leases Linux without asking too.
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(FOR_HOUR_ID)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("o1").await, Ok("leased".to_owned()));
    let kept = h.kept_grant(held()).unwrap();
    assert_eq!(
        kept.timed.iter().map(|kept| kept.right).collect::<Vec<_>>(),
        [Timed::Lease {
            kind: TestKind::Linux,
            device: h.host.id
        }]
    );
    let theirs = h
        .call(session, lead, "o2", "lease_open", lease("linux"))
        .await;
    assert_eq!(theirs, Ok("leased".to_owned()));
    assert!(h.access_asks().is_empty());

    // With Start agents off it asks to start one, and Always turns it on
    // in that grant.
    h.give(Permission {
        starts: false,
        ..grant_for(lead)
    })
    .await;
    h.call_later(holder, child, "s2", "start_agent", start(&h, "s2"))
        .await;
    let card = h.access_ask().await;
    assert_eq!(card.agent, child);
    let ask = h.access_facts(child, card.id).await;
    assert_eq!(ask.started_by.as_deref(), Some("Release checklist"));
    assert!(ask.granted && !ask.outside, "{ask:?}");
    assert_eq!(
        answer_with(&mut h.phone, card.id, option(ALWAYS_ID)).await,
        AnswerOutcome::Accepted
    );
    let answer = h.answer("s2").await;
    assert!(answer.is_ok(), "{answer:?}");
    assert!(h.kept_grant(held()).unwrap().starts);
    assert!(
        h.kept_grant(asked_right_id(child)).is_none(),
        "it gets no grant of its own"
    );

    // A start deeper than the grant goes is refused, since no answer
    // changes the depth.
    h.give(Permission {
        depth: 1,
        ..grant_for(lead)
    })
    .await;
    let deeper = h
        .call(holder, child, "s3", "start_agent", start(&h, "s3"))
        .await;
    assert!(deeper.is_err(), "{deeper:?}");
    assert!(h.access_asks().is_empty());
}

#[tokio::test]
async fn an_agent_a_task_started_and_the_dispatcher_never_ask() {
    let mut h = Harness::with_dispatcher().await;
    let target = TaskTarget::New {
        device: h.host.id,
        spec: Box::new(h.spec(Vendor::Claude, None)),
    };
    let saved = h.save(task("Fresh", hourly(), target)).await;
    // Its grant asks before each lease, as an agent's might.
    h.give(Permission {
        tests: Some(TestDevices::Ask),
        ..maxhq_core::agents::task_permission(&saved, h.host.id)
    })
    .await;
    assert_eq!(h.run_now(saved.id).await, ActionOutcome::Done);
    let run = h
        .run_where(saved.id, "the agent", |run| run.agent.is_some())
        .await;
    let agent = run.agent.unwrap();
    let holder = h.holders.last();
    let refused = h
        .call(holder, agent, "o1", "lease_open", lease("linux"))
        .await;
    assert!(
        refused.is_err_and(|reason| reason.contains("allowed to lease")),
        "an agent a task started is refused plainly"
    );
    assert!(h.access_asks().is_empty());

    // The dispatcher's calls never open a card either.
    let (dispatcher, theirs) = h.dispatch("Start one").await;
    let mut arguments = start(&h, "d1");
    arguments["asked"] = json!(true);
    let _ = h
        .call(theirs, dispatcher, "d1", "start_agent", arguments)
        .await;
    assert!(h.access_asks().is_empty());
    assert!(h.reach_asks().is_empty());
}
