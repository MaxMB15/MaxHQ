// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How far an agent reaches other agents: the reach on its grant, the card
//! that asks you when a call misses, the control you give it with a pill,
//! and how that control ends.

use maxhq_core::agents::{pill_right_id, NOT_ALLOWED};
use maxhq_protocol::agents::{
    AccessLevel, Actor, ControlGrant, ControlUntil, LeaveContainer, Limits, Permission, Pick,
    PickTarget, Reach, DEPTH,
};
use maxhq_protocol::ids::PermissionId;
use maxhq_protocol::timeline::{Question, QuestionAnswer};
use maxhq_protocol::Secret;
use serde_json::{json, Value};

use super::*;
use crate::session::access::FOR_HOUR_ID;
use crate::session::reach::{ALLOW_ONCE, ALLOW_ONCE_ID, DENY, DENY_ID, QUESTION};

/// What a grant of control reads from anything but your own app.
const ONLY_YOU: &str = "Only you can let one agent control another, from MaxHQ itself.";
/// What a call reads when you say no on its card.
const DENIED: &str = "The user didn't let you reach that agent.";

/// The grant the lead holds.
fn held() -> PermissionId {
    PermissionId::derive("p")
}

/// A grant for `holder` on this device that reaches as `reach` says.
fn reaching(holder: AgentId, reach: Option<Reach>, picks: Vec<Pick>) -> Permission {
    Permission {
        id: held(),
        holder: Actor::Agent { agent: holder },
        home: device().id,
        devices: vec![device().id],
        vendors: vec![Vendor::Claude, Vendor::Codex],
        accounts: None,
        places: None,
        depth: DEPTH,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: LeaveContainer::Ask,
        reach,
        picks,
        starts: true,
        tests: None,
        timed: Vec::new(),
    }
}

/// A pill for an agent on this device, at `level`.
fn pill(agent: AgentId, level: AccessLevel) -> InlineRef {
    InlineRef::Agent {
        agent,
        title: "Build it".into(),
        vendor: Vendor::Claude,
        device: device().id,
        excerpt: None,
        level,
    }
}

/// Gives `holder` control of `target`, both on this device.
fn control(
    key: IdempotencyKey,
    holder: AgentId,
    target: AgentId,
    until: ControlUntil,
    message: Option<IdempotencyKey>,
) -> ClientMessage {
    ClientMessage::GrantControl {
        key,
        holder,
        holder_device: device().id,
        target,
        target_device: device().id,
        until,
        message,
        permission: None,
    }
}

/// A `send_agent` call to `to`.
fn message_to(key: &str, to: AgentId) -> Value {
    json!({"request_id": key, "agent": to, "text": "Ship it"})
}

/// Answers a card on `inbox` with `answer`.
async fn answer_on(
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

/// Picks one of the card's options by its label.
fn picking(label: &str) -> AttentionAnswer {
    AttentionAnswer::Questions {
        answers: vec![QuestionAnswer {
            id: QUESTION.into(),
            values: vec![label.into()],
        }],
    }
}

impl Harness {
    /// `agent` calls `tool` with `arguments` and doesn't wait for its
    /// answer.
    pub(super) async fn call_later(
        &self,
        session: SessionId,
        agent: AgentId,
        key: &str,
        tool: &str,
        arguments: Value,
    ) {
        let say = Say {
            tools: vec![(key.into(), agent, tool.into(), arguments)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// You sent `lead` a message that pins `target` at `level`, as its
    /// driver reports it.
    pub(super) async fn pin_for(
        &self,
        session: SessionId,
        lead: AgentId,
        target: AgentId,
        level: AccessLevel,
        id: &str,
    ) {
        let body = ItemBody::UserMessage {
            text: "Look at \u{FFFC}".into(),
            attachments: Vec::new(),
            refs: vec![pill(target, level)],
            delivery: Delivery::Sent,
        };
        let mut sent = item(lead, id, ItemStatus::Completed, body);
        sent.started_at = Some(self.clock.wall());
        let say = Say {
            timeline: vec![upsert(lead, sent)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// The cards about an agent's reach open now.
    pub(super) fn reach_asks(&self) -> Vec<AttentionEvent> {
        self.hub
            .snapshot()
            .entities
            .into_iter()
            .filter_map(|entity| match entity {
                Entity::Attention(event)
                    if event
                        .options
                        .iter()
                        .any(|option| option.id == ALLOW_ONCE_ID) =>
                {
                    Some(event)
                }
                _ => None,
            })
            .collect()
    }

    /// Waits for the one reach card there should be.
    pub(super) async fn reach_ask(&self) -> AttentionEvent {
        eventually("a reach card", || !self.reach_asks().is_empty()).await;
        let cards = self.reach_asks();
        assert_eq!(cards.len(), 1, "{cards:#?}");
        cards.into_iter().next().expect("there's one")
    }

    /// The question on the open reach card in `lead`'s feed.
    pub(super) async fn reach_card_question(&mut self, lead: AgentId) -> Question {
        let mut update = self.open(lead, None, 200).await;
        let items = loop {
            match update {
                TimelineUpdate::Reset { items, .. } => break items,
                TimelineUpdate::Events { .. } => update = self.phone.timeline(lead).await,
                other => panic!("expected a reset, got {other:?}"),
            }
        };
        items
            .into_iter()
            .rev()
            .find_map(|item| match item.body {
                ItemBody::Question {
                    questions,
                    answers: None,
                    ..
                } => questions
                    .into_iter()
                    .find(|question| question.id == QUESTION),
                _ => None,
            })
            .expect("the feed has the open card")
    }

    /// A grant as this device keeps it.
    pub(super) fn kept_grant(&self, id: PermissionId) -> Option<Permission> {
        (self.db.permissions().unwrap().into_iter())
            .find(|(permission, _)| permission.id == id)
            .map(|(permission, _)| permission)
    }

    /// The control given with pills here, as clients see it.
    fn controls(&self) -> Vec<ControlGrant> {
        match self.hub.get(&EntityKey::AgentControls(self.host.id)) {
            Some(Entity::AgentControls(controls)) => controls.grants,
            _ => Vec::new(),
        }
    }

    /// How far `lead`'s list says it reaches each agent, by id.
    async fn listed_reach(
        &self,
        session: SessionId,
        lead: AgentId,
        key: &str,
    ) -> Vec<(String, String)> {
        let arguments = json!({"request_id": key});
        self.call_later(session, lead, key, "list_agents", arguments)
            .await;
        let listed: Value = serde_json::from_str(&self.answer(key).await.expect("it lists"))
            .expect("the list is JSON");
        listed["agents"]
            .as_array()
            .expect("a list")
            .iter()
            .map(|card| {
                (
                    card["agent"].as_str().unwrap().to_owned(),
                    card["reach"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    }
}

/// What a listing says of `agent`.
fn reach_of(listed: &[(String, String)], agent: AgentId) -> &str {
    let id = agent.to_string();
    listed
        .iter()
        .find(|(listed, _)| *listed == id)
        .map_or("missing", |(_, reach)| reach.as_str())
}

#[tokio::test]
async fn only_your_own_app_gives_control_and_taking_it_back_ends_it() {
    let mut h = Harness::new();
    // While the device refuses what an agent lacks, rather than asking.
    h.missing_access(MissingAccess::Refuse).await;
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, theirs) = h.start_claude(Some("Build it")).await;

    // Not from an agent's tools.
    let mut tools = Inbox {
        client: h.sessions.tool_client(ClientId::derive("agent-tools")),
        kept: Vec::new(),
    };
    let key = IdempotencyKey::generate();
    tools.send(control(key, lead, other, ControlUntil::Revoked, None));
    assert_eq!(reason(&tools.result(key).await), ONLY_YOU);

    // Nor from a connection signed in with a key, as a task, a webhook or
    // a script would be.
    let minted = h
        .act(|key| ClientMessage::MintKey {
            key,
            name: "ci bot".into(),
            permission: Box::new(reaching(AgentId::derive("anyone"), None, Vec::new())),
        })
        .await;
    assert!(
        matches!(minted, ActionOutcome::KeyMinted { .. }),
        "{minted:?}"
    );
    let file = h.dir.path().join("keys").join("ci-bot.key");
    let secret: Secret = crate::agents::read_key(&file).expect("the key file is private");
    let mut keyed = Inbox::new(&h.sessions, ClientId::derive("ci"));
    let key = IdempotencyKey::generate();
    keyed.send(ClientMessage::AuthKey { key, secret });
    assert_eq!(keyed.result(key).await, ActionOutcome::Done);
    let key = IdempotencyKey::generate();
    keyed.send(control(key, lead, other, ControlUntil::Revoked, None));
    assert_eq!(reason(&keyed.result(key).await), ONLY_YOU);
    assert!(h.kept_grant(pill_right_id(lead)).is_none());

    // Without a grant the lead can't message the other agent.
    let refused = h
        .call(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    assert_eq!(refused, Err(NOT_ALLOWED.to_owned()));

    // From your app it holds control on a grant of its own.
    let given = h
        .act(|key| control(key, lead, other, ControlUntil::Revoked, None))
        .await;
    let ActionOutcome::Permissions { permissions } = given else {
        panic!("not given: {given:?}");
    };
    assert_eq!(permissions.len(), 1);
    assert_eq!(permissions[0].id, pill_right_id(lead));
    let picks = &permissions[0].picks;
    assert_eq!(picks.len(), 1, "{picks:?}");
    assert_eq!(
        picks[0].target,
        PickTarget::Agent {
            agent: other,
            device: h.host.id
        }
    );
    assert_eq!(picks[0].level, AccessLevel::Control);
    assert!(picks[0].pill.is_some());
    eventually("the control showing", || h.controls().len() == 1).await;
    assert_eq!(h.controls()[0].holder, lead);
    assert_eq!(h.controls()[0].target, other);

    // An agent can't hold control of itself.
    let itself = h
        .act(|key| control(key, other, other, ControlUntil::Revoked, None))
        .await;
    assert_eq!(reason(&itself), "An agent already controls itself.");

    let sent = h
        .call(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()));
    eventually("the message", || {
        h.sent(theirs).iter().any(|text| text.contains("Ship it"))
    })
    .await;

    // Taking it back ends it, and the grant that held only it goes.
    let back = h
        .act(|key| ClientMessage::TakeBackControl {
            key,
            holder: lead,
            target: other,
        })
        .await;
    assert_eq!(back, ActionOutcome::Done);
    assert!(h.kept_grant(pill_right_id(lead)).is_none());
    eventually("the control going", || h.controls().is_empty()).await;
    let refused = h
        .call(session, lead, "s3", "send_agent", message_to("s3", other))
        .await;
    assert_eq!(refused, Err(NOT_ALLOWED.to_owned()));
    assert!(h.reach_asks().is_empty(), "a plain refusal asks nobody");
}

#[tokio::test]
async fn control_until_the_reply_ends_goes_once_a_turn_after_its_message_ends() {
    let mut h = Harness::new();
    // While the device refuses what an agent lacks, rather than asking.
    h.missing_access(MissingAccess::Refuse).await;
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    let message = IdempotencyKey::generate();
    let given = h
        .act(|key| control(key, lead, other, ControlUntil::ReplyEnds, Some(message)))
        .await;
    assert!(
        matches!(given, ActionOutcome::Permissions { .. }),
        "{given:?}"
    );

    // A turn that ends before the message goes keeps it.
    h.moves(session, lead, Activity::Busy).await;
    h.moves(session, lead, Activity::Idle).await;
    assert!(h.kept_grant(pill_right_id(lead)).is_some());
    let sent = h
        .call(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()));

    // The turn that answers the message ends it.
    h.pin_for(session, lead, other, AccessLevel::Control, "m1")
        .await;
    h.moves(session, lead, Activity::Busy).await;
    assert!(
        h.kept_grant(pill_right_id(lead)).is_some(),
        "it lasts the turn"
    );
    h.moves(session, lead, Activity::Idle).await;
    eventually("the control ending", || {
        h.kept_grant(pill_right_id(lead)).is_none()
    })
    .await;
    eventually("the control going", || h.controls().is_empty()).await;
    let refused = h
        .call(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    assert_eq!(refused, Err(NOT_ALLOWED.to_owned()));
}

#[tokio::test]
async fn an_agent_you_never_named_asks_with_deny_first_and_nothing_lasting() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, theirs) = h.start_claude(Some("Build it")).await;
    h.give(reaching(lead, Some(Reach::Own), Vec::new())).await;

    h.call_later(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    let card = h.reach_ask().await;
    assert_eq!(card.agent, lead, "it asks in the lead's feed");
    let ids: Vec<&str> = card.options.iter().map(|o| o.id.as_str()).collect();
    assert_eq!(ids, [DENY_ID, ALLOW_ONCE_ID]);
    assert!(
        card.summary.ends_with("Hold to answer."),
        "{}",
        card.summary
    );
    let question = h.reach_card_question(lead).await;
    let labels: Vec<&str> = question.options.iter().map(|o| o.label.as_str()).collect();
    assert_eq!(labels, [DENY, ALLOW_ONCE]);
    let reach = (question.consent.as_ref())
        .and_then(|consent| consent.reach.clone())
        .expect("the card carries its facts");
    assert_eq!(reach.agent, other);
    assert_eq!(reach.level, AccessLevel::Control);
    assert!(reach.named.is_none());
    assert!(question.text.contains("Ship it"), "it quotes the message");
    assert!(!h.replied("s1"), "the call waits");

    // A second call waits for the first answer.
    let second = h
        .call(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    assert!(second.is_err_and(|reason| reason.contains("Wait for that answer")));

    // Always isn't on offer.
    let always = picking("Always let it control it");
    assert_eq!(
        answer_on(&mut h.phone, card.id, always).await,
        AnswerOutcome::UnknownEvent
    );
    assert_eq!(
        answer_on(&mut h.phone, card.id, picking(DENY)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("s1").await, Err(DENIED.to_owned()));
    assert!(h.reach_asks().is_empty());
    assert!(!h.sent(theirs).iter().any(|text| text.contains("Ship it")));

    // The notification's Allow once lets one call go, and keeps nothing.
    h.call_later(session, lead, "s3", "send_agent", message_to("s3", other))
        .await;
    let card = h.reach_ask().await;
    let once = AttentionAnswer::Option {
        id: ALLOW_ONCE_ID.into(),
    };
    assert_eq!(
        answer_on(&mut h.phone, card.id, once).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("s3").await, Ok("Sent.".to_owned()));
    let kept = h.kept_grant(held()).unwrap();
    assert_eq!(kept.reach, Some(Reach::Own));
    assert!(kept.picks.is_empty());
    h.call_later(session, lead, "s4", "send_agent", message_to("s4", other))
        .await;
    h.reach_ask().await;
    assert!(!h.replied("s4"), "the next call asks again");
}

#[tokio::test]
async fn an_agent_you_named_offers_always_which_adds_it_to_the_picks() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    h.give(reaching(lead, Some(Reach::Own), Vec::new())).await;
    h.pin_for(session, lead, other, AccessLevel::Read, "m1")
        .await;

    h.call_later(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    let card = h.reach_ask().await;
    let ids: Vec<&str> = card.options.iter().map(|o| o.id.as_str()).collect();
    assert_eq!(
        ids,
        [ALLOW_ONCE_ID, FOR_HOUR_ID, DENY_ID],
        "the notification never offers Always"
    );
    let question = h.reach_card_question(lead).await;
    let reach = (question.consent.as_ref())
        .and_then(|consent| consent.reach.clone())
        .expect("the card carries its facts");
    assert_eq!(
        reach.named.map(|named| named.level),
        Some(AccessLevel::Read)
    );
    let labels: Vec<String> = question.options.iter().map(|o| o.label.clone()).collect();
    let always = format!("Always let {} control it", reach.caller);
    assert_eq!(
        labels,
        [ALLOW_ONCE.to_owned(), always.clone(), DENY.to_owned()]
    );

    // A phone whose switch is off can't widen the grant for good.
    let mut phone = Inbox::from_phone(&h.sessions, PhoneId::derive("switched off"));
    assert_eq!(
        answer_on(&mut phone, card.id, picking(&always)).await,
        AnswerOutcome::UnknownEvent
    );
    assert_eq!(h.reach_asks().len(), 1, "the card stays open");

    assert_eq!(
        answer_on(&mut h.phone, card.id, picking(&always)).await,
        AnswerOutcome::Accepted
    );
    assert_eq!(h.answer("s1").await, Ok("Sent.".to_owned()));
    let kept = h.kept_grant(held()).unwrap();
    assert_eq!(kept.reach, Some(Reach::Picked));
    assert_eq!(
        kept.picks,
        [Pick {
            target: PickTarget::Agent {
                agent: other,
                device: h.host.id,
            },
            level: AccessLevel::Control,
            pill: None,
        }]
    );

    // From now on it goes without a card.
    let sent = h
        .call(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()));
    assert!(h.reach_asks().is_empty());
}

#[tokio::test]
async fn an_agent_a_holder_started_reaches_only_its_own_tree() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    let picked = Pick {
        target: PickTarget::Agent {
            agent: other,
            device: h.host.id,
        },
        level: AccessLevel::Control,
        pill: None,
    };
    h.give(reaching(lead, Some(Reach::Picked), vec![picked]))
        .await;
    let sent = h
        .call(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()), "the holder reaches its pick");

    let (child, child_session) = h.start_child(session, lead, "c1", json!({})).await;
    let refused = h
        .call(
            child_session,
            child,
            "s2",
            "send_agent",
            message_to("s2", other),
        )
        .await;
    assert!(
        refused
            .as_ref()
            .is_err_and(|reason| reason.contains("only the agents you start")),
        "{refused:?}"
    );
    assert!(h.reach_asks().is_empty(), "nobody is asked");
    let sent = h
        .call(session, lead, "s3", "send_agent", message_to("s3", child))
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()));

    // A grant that reaches every agent keeps today's rule, for its
    // sub-agents too. (A grant sent without a reach keeps the one it had.)
    h.give(reaching(lead, Some(Reach::All), Vec::new())).await;
    let sent = h
        .call(
            child_session,
            child,
            "s4",
            "send_agent",
            message_to("s4", other),
        )
        .await;
    assert_eq!(sent, Ok("Sent.".to_owned()), "all reaches every agent");
}

#[tokio::test]
async fn a_list_says_how_far_its_caller_reaches_each_agent() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    let (third, _) = h.start_claude(Some("Test it")).await;
    h.give(reaching(lead, Some(Reach::Own), Vec::new())).await;
    let (child, _) = h.start_child(session, lead, "c1", json!({})).await;

    let listed = h.listed_reach(session, lead, "l1").await;
    assert_eq!(reach_of(&listed, lead), "control");
    assert_eq!(reach_of(&listed, child), "control");
    assert_eq!(
        reach_of(&listed, other),
        "read",
        "agents may read others here"
    );

    h.read_others(false).await;
    let listed = h.listed_reach(session, lead, "l2").await;
    assert_eq!(reach_of(&listed, child), "control");
    assert_eq!(reach_of(&listed, other), "none");
    assert_eq!(reach_of(&listed, third), "none");

    // An agent you pinned it reads, and one you gave it control of it
    // controls.
    h.pin_for(session, lead, other, AccessLevel::Read, "m1")
        .await;
    let given = h
        .act(|key| control(key, lead, third, ControlUntil::Revoked, None))
        .await;
    assert!(
        matches!(given, ActionOutcome::Permissions { .. }),
        "{given:?}"
    );
    let listed = h.listed_reach(session, lead, "l3").await;
    assert_eq!(reach_of(&listed, other), "read");
    assert_eq!(reach_of(&listed, third), "control");
}

#[tokio::test]
async fn a_deleted_agent_leaves_every_pick_and_the_control_it_held() {
    let mut h = Harness::new();
    let (lead, _) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    let (helper, _) = h.start_claude(Some("Help")).await;
    let pick = Pick {
        target: PickTarget::Agent {
            agent: other,
            device: h.host.id,
        },
        level: AccessLevel::Control,
        pill: None,
    };
    h.give(reaching(lead, Some(Reach::Picked), vec![pick]))
        .await;
    let given = h
        .act(|key| control(key, helper, lead, ControlUntil::Revoked, None))
        .await;
    assert!(
        matches!(given, ActionOutcome::Permissions { .. }),
        "{given:?}"
    );

    let deleted = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent: other,
            worktree: false,
        })
        .await;
    assert_eq!(deleted, ActionOutcome::Done);
    eventually("the pick going", || {
        h.kept_grant(held())
            .is_some_and(|kept| kept.picks.is_empty())
    })
    .await;
    assert_eq!(h.kept_grant(held()).unwrap().reach, Some(Reach::Picked));

    // Control over a deleted agent ends with it.
    let deleted = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent: lead,
            worktree: false,
        })
        .await;
    assert_eq!(deleted, ActionOutcome::Done);
    eventually("the control going", || {
        h.kept_grant(pill_right_id(helper)).is_none()
    })
    .await;
    eventually("the control showing as gone", || h.controls().is_empty()).await;
}

#[tokio::test]
async fn pills_from_a_phone_whose_switch_is_off_read_at_read() {
    let mut h = Harness::new();
    let (lead, _) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    let input = || UserInput {
        text: "Look at \u{FFFC}".into(),
        attachments: Vec::new(),
        refs: vec![pill(other, AccessLevel::Control)],
    };
    let levels = |h: &Harness| -> Vec<AccessLevel> {
        (h.vendors.sent_refs().into_iter())
            .filter(|(to, _)| *to == lead)
            .flat_map(|(_, refs)| refs)
            .filter_map(|inline| match inline {
                InlineRef::Agent { level, .. } => Some(level),
                _ => None,
            })
            .collect()
    };

    let mut phone = Inbox::from_phone(&h.sessions, PhoneId::derive("switched off"));
    let key = IdempotencyKey::generate();
    phone.send(ClientMessage::SendInput {
        key,
        agent: lead,
        input: input(),
        mode: SendMode::Queue,
    });
    assert_eq!(phone.result(key).await, ActionOutcome::Done);
    eventually("the message", || !levels(&h).is_empty()).await;
    assert_eq!(levels(&h), [AccessLevel::Read]);

    let sent = h
        .act(|key| ClientMessage::SendInput {
            key,
            agent: lead,
            input: input(),
            mode: SendMode::Queue,
        })
        .await;
    assert_eq!(sent, ActionOutcome::Done);
    eventually("your message", || levels(&h).len() == 2).await;
    assert_eq!(levels(&h), [AccessLevel::Read, AccessLevel::Control]);
}

#[tokio::test]
async fn a_card_that_holds_a_call_makes_its_agent_need_you_until_it_closes() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    let (other, _) = h.start_claude(Some("Build it")).await;
    h.give(reaching(lead, Some(Reach::Own), Vec::new())).await;
    h.moves(session, lead, Activity::Busy).await;

    // The call waits on you, so the agent needs you as for its CLI's own
    // prompt, and the card says what it asks.
    h.call_later(session, lead, "s1", "send_agent", message_to("s1", other))
        .await;
    let card = h.reach_ask().await;
    let asks = format!(
        "{} wants to message {}",
        h.agent(lead).title,
        h.agent(other).title
    );
    assert!(card.summary.starts_with(&asks), "{}", card.summary);
    let needs = Activity::NeedsInput { attention: card.id };
    eventually("the agent to need you", || h.activity(lead) == needs).await;

    // Answering clears it.
    assert_eq!(
        answer_on(&mut h.phone, card.id, picking(DENY)).await,
        AnswerOutcome::Accepted
    );
    eventually("the agent to work again", || {
        h.activity(lead) == Activity::Busy
    })
    .await;

    // So does stopping the turn, which takes the card back.
    h.call_later(session, lead, "s2", "send_agent", message_to("s2", other))
        .await;
    let card = h.reach_ask().await;
    let needs = Activity::NeedsInput { attention: card.id };
    eventually("the agent to need you", || h.activity(lead) == needs).await;
    let stopped = h
        .act(|key| ClientMessage::Interrupt { key, agent: lead })
        .await;
    assert_eq!(stopped, ActionOutcome::Done);
    assert!(
        h.answer("s2")
            .await
            .is_err_and(|reason| reason.contains("stopped the turn")),
        "the call reads why it didn't go"
    );
    assert!(h.reach_asks().is_empty());
    eventually("the card to go", || h.activity(lead) == Activity::Busy).await;
}
