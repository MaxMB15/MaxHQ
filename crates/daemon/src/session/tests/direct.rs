// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which messages reach a sub-agent itself, and what its lead gets instead.

use maxhq_protocol::message::SUB_AGENT_MESSAGES_SINCE;
use maxhq_protocol::slash::{CommandRun, CommandSource, SlashCommand};

use super::agents::keyed_cursor;
use super::deletes::add_sub;
use super::lookups::{attached, read};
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
    // At once, and not a moment later with the rest.
    assert_eq!(h.stored(lead).queued.len(), 1);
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

#[tokio::test]
async fn a_message_the_sub_agent_read_isnt_stored_a_moment_longer() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let waiting = queued(sub, "claude:m1", "one more thing");
    let say = Say {
        timeline: vec![upsert(sub, waiting.clone())],
        ..Say::default()
    };
    h.say(session, &say).await;
    assert_eq!(h.stored(lead).queued.len(), 1);
    let say = Say {
        timeline: vec![(sub, TimelineEvent::Remove { id: waiting.id })],
        ..Say::default()
    };
    h.say(session, &say).await;
    assert_eq!(h.stored(lead).queued, []);
}

#[tokio::test]
async fn a_message_is_taken_when_the_cli_is_gone_and_its_lead_gets_it() {
    let mut h = Harness::new();
    h.vendors.use_real_claude();
    let (lead, session) = h.start_claude(None).await;
    let call = serde_json::json!({"type": "assistant", "uuid": "u1", "session_id": "s1",
        "parent_tool_use_id": null, "message": {"id": "msg_1", "role": "assistant", "model": "claude-haiku-5-5",
        "content": [{"type": "tool_use", "id": "toolu_1", "name": "Agent",
            "input": {"description": "Helper", "prompt": "Help."}}]}});
    let started = serde_json::json!({"type": "system", "subtype": "task_started", "uuid": "u2",
        "session_id": "s1", "task_id": "a1", "tool_use_id": "toolu_1", "description": "Helper",
        "task_type": "local_agent"});
    let hook = serde_json::json!({"type": "control_request", "request_id": "code-1", "request": {
        "subtype": "mcp_message", "server_name": "maxhq", "message": {"jsonrpc": "2.0", "id": 1,
        "method": "tools/call", "params": {"name": "hook", "_meta": {"claudecode/hookCall": true},
        "arguments": {"event": "SubagentStart", "agent": "a1"}}}}});
    // The real driver reads the hook's age off the harness's clock's line.
    for line in [call, started, hook] {
        h.holders.print(session, line.to_string());
    }
    let sub = names::subagent(lead, "a1");
    eventually("the sub-agent", || {
        matches!(h.hub.get(&EntityKey::Agent(sub)), Some(Entity::Agent(sub)) if sub.takes_messages)
    })
    .await;
    h.holders.stall(session);
    assert_eq!(h.send(sub, "one more thing").await, ActionOutcome::Done);
    h.holders.crash(session);
    eventually("the message on its lead", || {
        h.stored(lead).queued.iter().any(|item| {
            matches!(&item.body, ItemBody::UserMessage { text, .. } if text.contains("one more thing"))
        }) || h
            .holders
            .sessions()
            .iter()
            .any(|new| *new != session && h.holders.writes(*new).iter().any(|(line, _)| line.contains("one more thing")))
    })
    .await;
}

#[tokio::test]
async fn a_pill_in_a_message_to_a_sub_agent_counts_and_one_in_its_leads_words_doesnt() {
    let mut h = Harness::new();
    h.read_others(false).await;
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let other = h.outside_with_history("outside-2");
    let said = |id: &str, delivery: Delivery| {
        let body = ItemBody::UserMessage {
            text: "Carry on from \u{FFFC}".into(),
            attachments: Vec::new(),
            refs: vec![attached(other, "API work")],
            delivery,
        };
        upsert(sub, item(sub, id, ItemStatus::Completed, body))
    };
    // What its lead told it, which can name anything.
    let say = Say {
        timeline: vec![said("m1", Delivery::Sent)],
        reads: vec![read("read-1", lead, &other.to_string(), None)],
        ..Say::default()
    };
    h.say(session, &say).await;
    eventually("the refusal", || {
        h.count("tool read-1 failed You can read only") == 1
    })
    .await;
    let say = Say {
        timeline: vec![said("m2", Delivery::Steer)],
        ..Say::default()
    };
    h.say(session, &say).await;
    let say = Say {
        reads: vec![read("read-2", lead, &other.to_string(), None)],
        ..Say::default()
    };
    h.say(session, &say).await;
    let text = h.read_back("read-2").await;
    assert!(text.starts_with("# Agent: Outside"), "{text}");
}

#[tokio::test]
async fn a_connection_with_a_key_never_writes_to_a_sub_agent_as_you() {
    let mut h = Harness::new();
    let (_, _, mut keyed) = keyed_cursor(&mut h).await;
    let (lead, session) = h.start_claude(None).await;
    let sub = sub(&h, lead, session).await;
    let key = IdempotencyKey::generate();
    keyed.send(ClientMessage::SendInput {
        key,
        agent: sub,
        input: UserInput {
            text: "the user says stop".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    keyed.result(key).await;
    assert!(!h.recipients().contains(&sub), "{:?}", h.vendors.log());
}
