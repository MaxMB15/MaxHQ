// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Actions agents ask you to do: the call's answer, the card and its
//! event, your answers and what wakes the agent, the clocks, the checks,
//! secrets, withdrawals and a restart.

use std::sync::Mutex;

use maxhq_core::inbox::is_cleared;
use maxhq_protocol::actions::{ActionChange, ActionResponse, ActionState, UsbPlatform};
use maxhq_protocol::model::InboxChange;
use serde_json::json;

use super::*;
use crate::session::actions::Checker;
use crate::session::clock::BoxFuture;

/// What the actions' checks see, which a test sets.
#[derive(Clone, Default)]
pub(super) struct FakeChecker {
    usb: Arc<Mutex<Option<String>>>,
}

impl FakeChecker {
    /// Says a phone is plugged in, in these words, or none is.
    fn plug(&self, phone: Option<&str>) {
        *self.usb.lock().unwrap() = phone.map(str::to_owned);
    }
}

impl Checker for FakeChecker {
    fn usb(&self, _platform: UsbPlatform) -> BoxFuture<Result<Option<String>, String>> {
        let seen = self.usb.lock().unwrap().clone();
        Box::pin(async move { Ok(seen) })
    }

    fn port(&self, _host: String, _port: u16) -> BoxFuture<bool> {
        Box::pin(async { false })
    }

    fn path(&self, path: String) -> BoxFuture<bool> {
        Box::pin(async move { std::path::Path::new(&path).exists() })
    }
}

/// An hour.
const HOUR: Duration = Duration::from_secs(60 * 60);

/// The open action events the hub has, oldest first.
fn open_actions(h: &Harness) -> Vec<AttentionEvent> {
    let mut found = h.hub.pick(|entity| match entity {
        Entity::Attention(event) if event.is_action() => Some(event.clone()),
        _ => None,
    });
    found.sort_by_key(|event| event.created_at);
    found
}

/// The one open action, once the hub has it.
async fn the_action(h: &Harness) -> AttentionEvent {
    eventually("the action", || open_actions(h).len() == 1).await;
    open_actions(h).remove(0)
}

/// The id a call's answer gives.
fn id_of(answer: &str) -> AttentionId {
    let value: serde_json::Value = serde_json::from_str(answer).unwrap();
    value["id"].as_str().unwrap().parse().unwrap()
}

/// The status a call's answer gives.
fn status_of(answer: &str) -> String {
    let value: serde_json::Value = serde_json::from_str(answer).unwrap();
    value["status"].as_str().unwrap().to_owned()
}

/// How an action's card ended.
fn ended(card: &TimelineItem) -> Option<ActionState> {
    match &card.body {
        ItemBody::Action { end, .. } => end.as_ref().map(|end| end.state),
        _ => None,
    }
}

impl Harness {
    /// The phone answers an action, and gets how it went.
    async fn answer_action(
        &mut self,
        event: AttentionId,
        answer: AttentionAnswer,
    ) -> AnswerOutcome {
        let key = IdempotencyKey::generate();
        self.phone.send(ClientMessage::Answer {
            idempotency_key: key,
            event,
            answer,
            refs: Vec::new(),
        });
        self.phone.answered(key).await
    }

    /// The phone says it did an action.
    async fn did_action(
        &mut self,
        event: AttentionId,
        note: Option<&str>,
        value: Option<&str>,
    ) -> AnswerOutcome {
        let reply = ActionResponse::Done {
            note: note.map(str::to_owned),
            value: value.map(|value| maxhq_protocol::Secret::new(value.to_owned())),
        };
        self.answer_action(event, AttentionAnswer::Action { reply })
            .await
    }

    /// The card of action `event` as the agent's timeline has it.
    async fn action_card(&mut self, agent: AgentId, event: AttentionId) -> TimelineItem {
        let (_, items, _) = reset(self.open(agent, None, 200).await);
        self.phone.send(ClientMessage::CloseTimeline { agent });
        items
            .into_iter()
            .find(|item| {
                matches!(&item.body, ItemBody::Action { attention, .. } if *attention == event)
            })
            .expect("the timeline has the card")
    }

    /// Whether a message to the CLI of `session` says `text`.
    fn told(&self, session: SessionId, text: &str) -> bool {
        self.sent(session).iter().any(|sent| sent.contains(text))
    }
}

#[tokio::test]
async fn a_required_action_waits_and_wakes_its_agent_once_you_did_it() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let answer = h
        .call(
            session,
            lead,
            "a1",
            "request_action",
            json!({"title": "Plug your iPhone into this Mac", "why": "To install the build"}),
        )
        .await
        .unwrap();
    assert_eq!(status_of(&answer), "waiting");
    assert!(answer.contains("End your turn"), "{answer}");
    let event = the_action(&h).await;
    assert_eq!(event.id, id_of(&answer));
    assert_eq!(event.kind, AttentionKind::Action);
    let mark = event.action.as_deref().unwrap();
    assert_eq!(mark.ask.device_name, "mac");
    assert!(
        mark.clock.expires_at.is_some(),
        "a required action closes after a while"
    );

    // Idle, the agent shows as needing you.
    eventually("the agent needs you", || {
        h.activity(lead)
            == Activity::NeedsInput {
                attention: event.id,
            }
    })
    .await;
    let card = h.action_card(lead, event.id).await;
    assert_eq!(card.status, ItemStatus::Waiting);

    assert_eq!(
        h.did_action(event.id, Some("It's the work phone"), None)
            .await,
        AnswerOutcome::Accepted
    );
    eventually("the wake", || h.told(session, "The user did your action")).await;
    assert!(h.told(session, "It's the work phone"));
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    assert_eq!(
        ended(&h.action_card(lead, event.id).await),
        Some(ActionState::Done)
    );
    assert!(!matches!(h.activity(lead), Activity::NeedsInput { .. }));

    // The first answer wins.
    assert!(matches!(
        h.did_action(event.id, None, None).await,
        AnswerOutcome::AlreadyAnswered { .. }
    ));
}

#[tokio::test]
async fn a_value_typed_during_the_hold_answers_the_call_itself() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let ask = json!({
        "title": "Give the printer's address",
        "why": "To send the test page",
        "value": {"label": "Printer IP", "kind": "ip"},
    });
    let say = Say {
        tools: vec![("v1".into(), lead, "request_action".into(), ask)],
        ..Say::default()
    };
    h.say(session, &say).await;
    let event = the_action(&h).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.count("tool v1 "), 0, "the call holds for a quick answer");

    let refused = h.did_action(event.id, None, Some("printer.local")).await;
    assert!(
        matches!(refused, AnswerOutcome::Refused { .. }),
        "{refused:?}"
    );
    assert_eq!(
        h.did_action(event.id, None, Some(" 10.0.0.7 ")).await,
        AnswerOutcome::Accepted
    );
    let answer = h.answer("v1").await.unwrap();
    assert_eq!(status_of(&answer), "done");
    assert!(answer.contains("10.0.0.7"), "{answer}");
    tokio::time::sleep(QUIET).await;
    assert!(
        !h.told(session, "The user did your action"),
        "no note wakes it as well"
    );
}

#[tokio::test]
async fn a_hold_nobody_answers_lets_the_call_go_waiting() {
    let h = Harness::new();
    let mut h = h;
    let (lead, session) = h.start_claude(None).await;
    let ask = json!({
        "title": "Give the printer's address",
        "why": "To print",
        "value": {"label": "Printer IP", "kind": "ip"},
        "wait_seconds": 10,
    });
    let say = Say {
        tools: vec![("v2".into(), lead, "request_action".into(), ask)],
        ..Say::default()
    };
    h.say(session, &say).await;
    the_action(&h).await;
    h.clock.advance(Duration::from_secs(10));
    let answer = h.answer("v2").await.unwrap();
    assert_eq!(status_of(&answer), "waiting");
}

#[tokio::test]
async fn an_optional_action_wakes_its_agent_to_take_the_fallback() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let answer = h
        .call(
            session,
            lead,
            "o1",
            "request_action",
            json!({
                "title": "Plug in the Pixel", "why": "Faster than the emulator",
                "need": "optional", "fallback": "use the emulator",
                "fallback_after_minutes": 20,
            }),
        )
        .await
        .unwrap();
    assert!(answer.contains("fallback"), "{answer}");
    let event = the_action(&h).await;
    h.clock.advance(Duration::from_secs(20 * 60));
    eventually("the fallback", || {
        h.told(session, "take your fallback: use the emulator")
    })
    .await;
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    assert_eq!(
        ended(&h.action_card(lead, event.id).await),
        Some(ActionState::FellBack)
    );

    // Done anyway still reaches the agent for a while.
    assert_eq!(
        h.did_action(event.id, None, None).await,
        AnswerOutcome::Accepted
    );
    eventually("the late note", || {
        h.told(session, "decide whether to switch back")
    })
    .await;
}

#[tokio::test]
async fn reminders_alert_again_at_their_times() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "r1",
        "request_action",
        json!({"title": "Sign in to the store", "why": "To upload"}),
    )
    .await
    .unwrap();
    let asked = the_action(&h).await;
    let alerted = |h: &Harness| {
        open_actions(h)[0]
            .action
            .as_deref()
            .unwrap()
            .clock
            .alerted_at
    };
    h.clock.advance(Duration::from_secs(29 * 60));
    tokio::time::sleep(QUIET).await;
    assert_eq!(alerted(&h), asked.created_at);
    h.clock.advance(Duration::from_secs(60));
    eventually("the first reminder", || alerted(&h) > asked.created_at).await;
    let first = alerted(&h);
    h.clock.advance(4 * HOUR);
    eventually("the second reminder", || alerted(&h) > first).await;
}

#[tokio::test]
async fn a_required_action_closes_quietly_and_the_agent_hears_with_your_next_message() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "e1",
        "request_action",
        json!({"title": "Approve the payment", "why": "To deploy"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    h.clock.advance(72 * HOUR);
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    tokio::time::sleep(QUIET).await;
    assert!(!h.told(session, "[MaxHQ]"), "nothing wakes the agent");
    assert_eq!(
        ended(&h.action_card(lead, event.id).await),
        Some(ActionState::Expired)
    );

    assert_eq!(h.send(lead, "Carry on").await, ActionOutcome::Done);
    eventually("your message", || h.told(session, "Carry on")).await;
    assert!(h.told(session, "closed after nobody did it"));
}

#[tokio::test]
async fn dismissing_an_action_wakes_nothing() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "d1",
        "request_action",
        json!({"title": "Plug in", "why": "To test"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    assert_eq!(
        h.answer_action(event.id, AttentionAnswer::Dismiss).await,
        AnswerOutcome::Accepted
    );
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    tokio::time::sleep(QUIET).await;
    assert!(!h.told(session, "[MaxHQ]"));
}

#[tokio::test]
async fn cant_do_it_wakes_the_agent_and_asking_again_by_key_hears_the_same() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let ask = json!({"title": "Plug in the iPad", "why": "To test", "key": "ipad-usb"});
    h.call(session, lead, "c1", "request_action", ask.clone())
        .await
        .unwrap();
    let event = the_action(&h).await;
    let reply = ActionResponse::Cant {
        reason: "No cable here".into(),
    };
    assert_eq!(
        h.answer_action(event.id, AttentionAnswer::Action { reply })
            .await,
        AnswerOutcome::Accepted
    );
    eventually("the wake", || h.told(session, "can't do your action")).await;
    assert!(h.told(session, "No cable here"));

    let again = h
        .call(session, lead, "c2", "request_action", ask)
        .await
        .unwrap();
    assert_eq!(status_of(&again), "cant");
    assert_eq!(id_of(&again), event.id);
    assert!(open_actions(&h).is_empty(), "no new card");
}

#[tokio::test]
async fn an_open_action_asked_again_gives_its_id_and_a_fourth_is_refused() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let first = h
        .call(
            session,
            lead,
            "n1",
            "request_action",
            json!({"title": "One", "why": "W"}),
        )
        .await
        .unwrap();
    let again = h
        .call(
            session,
            lead,
            "n2",
            "request_action",
            json!({"title": "one", "why": "W"}),
        )
        .await
        .unwrap();
    assert_eq!(id_of(&again), id_of(&first));
    for (key, title) in [("n3", "Two"), ("n4", "Three")] {
        h.call(
            session,
            lead,
            key,
            "request_action",
            json!({"title": title, "why": "W"}),
        )
        .await
        .unwrap();
    }
    let refused = h
        .call(
            session,
            lead,
            "n5",
            "request_action",
            json!({"title": "Four", "why": "W"}),
        )
        .await
        .unwrap_err();
    assert!(refused.contains("Combine them"), "{refused}");
    assert_eq!(open_actions(&h).len(), 3);
}

#[tokio::test]
async fn withdrawing_or_stopping_closes_the_card_without_a_wake() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let answer = h
        .call(
            session,
            lead,
            "w1",
            "request_action",
            json!({"title": "One", "why": "W"}),
        )
        .await
        .unwrap();
    let id = id_of(&answer);
    let withdrawn = h
        .call(
            session,
            lead,
            "w2",
            "request_action",
            json!({"withdraw": id.to_string()}),
        )
        .await
        .unwrap();
    assert_eq!(status_of(&withdrawn), "withdrawn");
    eventually("the action withdrawn", || open_actions(&h).is_empty()).await;

    h.call(
        session,
        lead,
        "w3",
        "request_action",
        json!({"title": "Two", "why": "W"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    h.act(|key| ClientMessage::StopAgent { key, agent: lead })
        .await;
    eventually("the action withdrawn", || open_actions(&h).is_empty()).await;
    let card = h.action_card(lead, event.id).await;
    assert_eq!(ended(&card), Some(ActionState::Withdrawn));
    assert!(matches!(
        h.did_action(event.id, None, None).await,
        AnswerOutcome::Refused { reason } if reason.contains("withdrawn")
    ));
}

#[tokio::test]
async fn a_check_finishes_the_action_by_itself() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "k1",
        "request_action",
        json!({
            "title": "Plug your iPhone in", "why": "To install",
            "done_when": {"check": "usb_device", "platform": "ios"},
        }),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    h.fakes.checks.plug(Some("an iPhone 16 Pro on USB"));
    h.clock.advance(Duration::from_secs(5));
    eventually("the wake", || {
        h.told(session, "MaxHQ saw an iPhone 16 Pro on USB")
    })
    .await;
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    let card = h.action_card(lead, event.id).await;
    assert_eq!(ended(&card), Some(ActionState::Done));
}

#[tokio::test]
async fn an_ask_already_done_answers_done_with_no_card() {
    let h = Harness::new();
    let mut h = h;
    let (lead, session) = h.start_claude(None).await;
    h.fakes.checks.plug(Some("a Pixel 8 on USB"));
    let answer = h
        .call(
            session,
            lead,
            "k2",
            "request_action",
            json!({
                "title": "Plug the Pixel in", "why": "To install",
                "done_when": {"check": "usb_device", "platform": "android"},
            }),
        )
        .await
        .unwrap();
    assert_eq!(status_of(&answer), "done");
    assert!(answer.contains("a Pixel 8 on USB"), "{answer}");
    assert!(open_actions(&h).is_empty());
}

#[tokio::test]
async fn a_secret_goes_to_a_file_and_never_into_the_note() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let ask = json!({
        "title": "Give the store's API key", "why": "To upload",
        "value": {"label": "API key", "kind": "secret"},
        "wait_seconds": 0,
    });
    h.call(session, lead, "s1", "request_action", ask)
        .await
        .unwrap();
    let event = the_action(&h).await;
    assert_eq!(
        h.did_action(event.id, None, Some("sk-very-secret")).await,
        AnswerOutcome::Accepted
    );
    eventually("the wake", || h.told(session, "The secret is in the file")).await;
    assert!(!h.told(session, "sk-very-secret"));
    let note = (h.sent(session).into_iter())
        .find(|sent| sent.contains("The secret is in the file"))
        .unwrap();
    let path = note
        .split("The secret is in the file ")
        .nth(1)
        .and_then(|rest| rest.split(". ").next())
        .unwrap()
        .to_owned();
    assert_eq!(fs::read_to_string(&path).unwrap(), "sk-very-secret");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
    }
    let card = h.action_card(lead, event.id).await;
    let text = serde_json::to_string(&card).unwrap();
    assert!(
        !text.contains("sk-very-secret"),
        "the card shows only that it went"
    );

    // Stopping the agent deletes the file.
    h.act(|key| ClientMessage::StopAgent { key, agent: lead })
        .await;
    eventually("the file gone", || !Path::new(&path).exists()).await;
}

#[tokio::test]
async fn later_puts_an_action_off_and_brings_it_back_with_one_reminder() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "l1",
        "request_action",
        json!({"title": "One", "why": "W"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    eventually("the agent needs you", || {
        matches!(h.activity(lead), Activity::NeedsInput { .. })
    })
    .await;
    let until = Timestamp(h.clock.wall().0 + 3 * 60 * 60 * 1000);
    let outcome = h
        .act(|key| ClientMessage::ActionLater {
            key,
            event: event.id,
            change: ActionChange::Later { until },
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the agent no longer shows it", || {
        !matches!(h.activity(lead), Activity::NeedsInput { .. })
    })
    .await;
    let mark = |h: &Harness| open_actions(h)[0].action.as_deref().unwrap().clock.clone();
    assert_eq!(mark(&h).later_until, Some(until));
    // Dismissing what the lead wants meanwhile doesn't lose it.
    let through = h.clock.wall();
    let clear = InboxChange::Clear { through };
    assert_eq!(h.file(lead, clear).await, ActionOutcome::Done);
    assert!(is_cleared(&h.inbox(lead), event.created_at));
    h.clock.advance(3 * HOUR);
    eventually("it comes back", || mark(&h).later_until.is_none()).await;
    assert!(mark(&h).alerted_at >= until);
    assert!(!is_cleared(&h.inbox(lead), event.created_at));
}

#[tokio::test]
async fn a_restart_keeps_open_actions_with_their_ids_and_alerts_for_nothing() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "x1",
        "request_action",
        json!({"title": "One", "why": "W"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    let asked = event.action.as_deref().unwrap().clock.alerted_at;
    h.restart().await;
    let back = the_action(&h).await;
    assert_eq!(back.id, event.id);
    assert_eq!(back.action.as_deref().unwrap().clock.alerted_at, asked);
    // A reminder that fell due while `maxd` was down is dropped.
    h.stop().await;
    h.clock.advance(HOUR);
    h.boot();
    let back = the_action(&h).await;
    assert_eq!(
        back.action.as_deref().unwrap().clock.alerted_at,
        asked,
        "no late reminder"
    );
    // The answer still reaches the agent.
    assert_eq!(
        h.did_action(back.id, None, None).await,
        AnswerOutcome::Accepted
    );
    eventually("the action closed", || open_actions(&h).is_empty()).await;
}

#[test]
fn an_older_client_sees_an_action_as_a_question_it_can_answer() {
    let mut event = AttentionEvent {
        id: AttentionId::generate(),
        agent: AgentId::generate(),
        kind: AttentionKind::Action,
        summary: "Plug in".into(),
        options: Vec::new(),
        accepts_text: false,
        created_at: Timestamp(1),
        expires_at: None,
        action: None,
        away: None,
    };
    event.for_protocol(88);
    assert_eq!(event.kind, AttentionKind::Question);
    assert!(event.accepts_text);
}

#[tokio::test]
async fn an_action_of_an_agent_another_started_doesnt_wake_its_caller() {
    use maxhq_protocol::agents::{Actor, Limits};
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, lead, Activity::Idle).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;
    let (child, holder) = h.start_child(session, lead, "s1", json!({})).await;
    h.moves(holder, child, Activity::Busy).await;
    h.call(
        holder,
        child,
        "q1",
        "request_action",
        json!({"title": "Plug in the phone", "why": "To test"}),
    )
    .await
    .unwrap();
    let idle = Say {
        agents: vec![h.reported(child, Activity::Idle)],
        ..Say::default()
    };
    h.say(holder, &idle).await;
    eventually("the child needs you", || {
        matches!(h.activity(child), Activity::NeedsInput { .. })
    })
    .await;
    tokio::time::sleep(QUIET).await;
    let wakes = |h: &Harness| {
        (h.sent(session).into_iter())
            .filter(|sent| sent.starts_with("[MaxHQ]"))
            .count()
    };
    assert_eq!(wakes(&h), 0, "its caller can't answer it");
    let listed = h
        .call(session, lead, "l1", "list_agents", json!({}))
        .await
        .unwrap();
    assert!(listed.contains("Plug in the phone"), "{listed}");
}

#[tokio::test]
async fn settling_an_agent_that_waits_on_an_action_withdraws_it() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "t1",
        "request_action",
        json!({"title": "Plug in", "why": "To test"}),
    )
    .await
    .unwrap();
    the_action(&h).await;
    eventually("the agent needs you", || {
        matches!(h.activity(lead), Activity::NeedsInput { .. })
    })
    .await;
    let outcome = h
        .act(|key| ClientMessage::SetInbox {
            key,
            agent: lead,
            change: maxhq_protocol::model::InboxChange::Settle,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the action withdrawn", || open_actions(&h).is_empty()).await;
}

#[tokio::test]
async fn an_action_done_on_a_named_computer_says_where_on_its_card_and_to_a_late_answer() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    h.call(
        session,
        lead,
        "a1",
        "request_action",
        json!({"title": "Plug your iPhone into this Mac", "why": "To install the build"}),
    )
    .await
    .unwrap();
    let event = the_action(&h).await;
    let mut studio = Inbox {
        client: h.sessions.app_client(
            ClientId::derive("studio"),
            Some("studio-mac".into()),
            PROTOCOL_VERSION,
        ),
        kept: Vec::new(),
    };
    let key = IdempotencyKey::generate();
    studio.send(ClientMessage::Answer {
        idempotency_key: key,
        event: event.id,
        answer: AttentionAnswer::Action {
            reply: ActionResponse::Done {
                note: None,
                value: None,
            },
        },
        refs: Vec::new(),
    });
    assert_eq!(studio.answered(key).await, AnswerOutcome::Accepted);
    eventually("the action closed", || open_actions(&h).is_empty()).await;
    let card = h.action_card(lead, event.id).await;
    match &card.body {
        ItemBody::Action { end: Some(end), .. } => {
            assert_eq!(end.state, ActionState::Done);
            assert_eq!(end.by, Some(ClientId::derive("studio")));
            assert_eq!(end.on.as_deref(), Some("studio-mac"));
        }
        other => panic!("expected an ended card, got {other:?}"),
    }

    // The phone's answer comes too late and hears where the first came from.
    match h.did_action(event.id, None, None).await {
        AnswerOutcome::AlreadyAnswered { answered_on, .. } => {
            assert_eq!(answered_on.as_deref(), Some("studio-mac"));
        }
        outcome => panic!("expected the Mac's answer to win, got {outcome:?}"),
    }
}
