// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which messages reach a sub-agent itself, and what its lead gets instead.

use maxhq_protocol::message::SUB_AGENT_MESSAGES_SINCE;
use maxhq_protocol::slash::{CommandRun, CommandSource, SlashCommand};

use super::deletes::add_sub;
use super::*;

/// What a message to [`sub`] reads when its lead gets it.
const TO_LEAD: &str = "For your sub-agent \"Helper\": ";

/// Gives a lead a sub-agent that takes messages itself.
async fn sub(h: &Harness, lead: AgentId, session: SessionId) -> AgentId {
    let sub = Agent {
        takes_messages: true,
        ..add_sub(h, lead, session).await
    };
    let id = sub.id;
    h.say(
        session,
        &Say {
            agents: vec![sub],
            ..Say::default()
        },
    )
    .await;
    id
}

impl Harness {
    /// Who the driver was handed each message for.
    fn recipients(&self) -> Vec<AgentId> {
        (self.vendors.sent_refs().into_iter())
            .map(|(agent, _)| agent)
            .collect()
    }
}

#[tokio::test]
async fn your_message_reaches_a_sub_agent_that_takes_it() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    assert!(h.agent(sub).takes_messages);
    assert_eq!(h.send(sub, "only today").await, ActionOutcome::Done);
    h.logged("send only today").await;
    assert_eq!(h.recipients(), [sub]);

    // A slash command acts on the session, so its lead gets it as it is.
    let compact = SlashCommand {
        name: "compact".into(),
        aliases: Vec::new(),
        description: String::new(),
        hint: None,
        source: CommandSource::BuiltIn,
        run: CommandRun::Text,
    };
    h.hub.set_commands(lead, vec![compact]);
    assert_eq!(h.send(sub, "/compact now").await, ActionOutcome::Done);
    h.logged("send /compact now").await;
    assert_eq!(
        h.send(sub, "/etc/hosts is wrong").await,
        ActionOutcome::Done
    );
    h.logged("send /etc/hosts is wrong").await;
    assert_eq!(h.recipients(), [sub, lead, sub]);
}

#[tokio::test]
async fn a_message_the_sub_agent_cant_take_goes_to_its_lead_by_name() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let deaf = add_sub(&h, lead, session).await.id;
    assert_eq!(h.send(deaf, "only today").await, ActionOutcome::Done);
    h.logged(&format!("send {TO_LEAD}only today")).await;

    // An older app says the lead gets it, so the lead does.
    let hears = sub(&h, lead, session).await;
    let by = ClientId::derive("old app");
    let client = (h.sessions).app_client(by, None, SUB_AGENT_MESSAGES_SINCE - 1);
    let mut old = Inbox {
        client,
        kept: Vec::new(),
    };
    let key = IdempotencyKey::generate();
    old.send(ClientMessage::SendInput {
        key,
        agent: hears,
        input: UserInput {
            text: "from before".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    assert_eq!(old.result(key).await, ActionOutcome::Done);
    h.logged(&format!("send {TO_LEAD}from before")).await;
    assert_eq!(h.recipients(), [lead, lead]);
}

#[tokio::test]
async fn an_agents_tool_never_writes_to_a_sub_agent_as_you() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let say = Say {
        tools: vec![(
            "req-1".into(),
            lead,
            "send_agent".into(),
            serde_json::json!({"agent": sub, "text": "the user says stop", "request_id": "m1"}),
        )],
        ..Say::default()
    };
    h.say(session, &say).await;
    eventually("the tool's answer", || h.count("tool req-1") == 1).await;
    tokio::time::sleep(QUIET).await;
    assert!(!h.recipients().contains(&sub), "{:?}", h.vendors.log());
}

#[tokio::test]
async fn a_message_a_sub_agent_never_read_goes_to_its_lead() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let say = Say {
        unread: vec![queued(sub, "claude:m1", "one more thing")],
        gone: vec![sub],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.logged(&format!("send {TO_LEAD}one more thing")).await;
    assert_eq!(h.recipients(), [lead]);
    let (_, items, _) = reset(h.open(lead, None, 50).await);
    assert_eq!(ids(&items), ["r1"], "it's queued nowhere any more");
}

#[tokio::test]
async fn a_message_that_waits_for_a_sub_agent_outlives_a_restart_of_maxd() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let say = Say {
        timeline: vec![upsert(sub, queued(sub, "claude:m1", "one more thing"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.clock.advance(Duration::from_secs(1));
    eventually("the stored message", || h.stored(lead).queued.len() == 1).await;
    h.restart().await;
    h.logged(&format!("send {TO_LEAD}one more thing")).await;
    assert_eq!(h.holders.last(), session, "its CLI ran on");
    assert_eq!(h.recipients(), [lead]);
    h.clock.advance(Duration::from_secs(1));
    eventually("nothing stored", || h.stored(lead).queued.is_empty()).await;
}

#[tokio::test]
async fn stop_and_remove_in_a_sub_agents_pane_act_on_it_alone() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let item = ItemId("claude:m1".into());
    let outcome = h
        .act(|key| ClientMessage::CancelQueued {
            key,
            agent: sub,
            item,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.logged("cancel claude:m1").await;
    for stop in [true, false] {
        let outcome = h
            .act(|key| match stop {
                true => ClientMessage::StopAgent { key, agent: sub },
                false => ClientMessage::Interrupt { key, agent: sub },
            })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
    }
    assert_eq!(h.count("interrupt"), 2);
    assert_eq!(h.count("stop"), 0);
    assert!(h.holders.stops(session).is_empty());
}
