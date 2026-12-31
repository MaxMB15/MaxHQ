// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents whose notifications go to the agent that started them, or to
//! nobody: who hears what, what each one's own agents keep of it, and that
//! you decide last. The notification log runs next to the manager, as in
//! `maxd`.

use maxhq_protocol::agents::{Actor, Limits, PeerCall, Permission, ToolCall};
use maxhq_protocol::ids::PermissionId;
use maxhq_protocol::model::{self, InboxChange};
use maxhq_protocol::notices::{NoticeCall, NoticeKind};
use maxhq_protocol::notify::{AgentNotify, NotifyAsk, NotifyBy, NotifyLevel, NotifySettings};
use maxhq_protocol::tasks::Maker;
use serde_json::{json, Value};

use super::*;

/// Longer than a wake waits for its notification.
const APART: Duration = Duration::from_secs(3);

/// The notification a message to a starter carries.
fn note(message: &str) -> Value {
    let shown = message
        .lines()
        .find(|line| line.starts_with('{'))
        .unwrap_or_else(|| panic!("no notification in {message}"));
    serde_json::from_str(shown).expect("it's JSON")
}

impl Harness {
    /// A lead that may start agents, with the notification log running.
    async fn quiet_lead(&mut self) -> (AgentId, SessionId) {
        tokio::spawn(crate::notices::watch(self.hub.clone(), self.db.clone()));
        let (lead, session) = self.start_claude(Some("Test it")).await;
        self.moves(session, lead, Activity::Idle).await;
        self.grant(Actor::Agent { agent: lead }, Limits::default())
            .await;
        (lead, session)
    }

    /// What `maxd` settled for the agent.
    fn notify(&self, agent: AgentId) -> Option<AgentNotify> {
        self.agent(agent).notify
    }

    /// Picks which of the agent's notifications reach you.
    async fn choose(&mut self, agent: AgentId, level: Option<NotifyLevel>) {
        let change = InboxChange::Notify { level };
        let outcome = self
            .act(|key| ClientMessage::SetInbox { key, agent, change })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
    }

    /// The kinds the notification log holds about the agent, newest first.
    async fn kept_notices(&self, agent: AgentId) -> Vec<NoticeKind> {
        let me = self.hub.device().id;
        let list = NoticeCall::List { limit: 50 };
        match crate::notices::answer(
            self.db.clone(),
            me,
            me,
            list,
            maxhq_protocol::PROTOCOL_VERSION,
        )
        .await
        {
            ActionOutcome::Notices { page } => (page.notices.into_iter())
                .filter(|notice| notice.agent == Some(agent))
                .map(|notice| notice.kind)
                .collect(),
            other => panic!("{other:?}"),
        }
    }

    /// The agent asks for a permission in a turn, and waits on it.
    async fn wants_leave(&self, holder: SessionId, agent: AgentId, summary: &str) {
        let prompt = self.prompt(agent, summary);
        self.moves(holder, agent, Activity::Busy).await;
        self.ask(holder, &prompt).await;
        let waits = Activity::NeedsInput {
            attention: prompt.id,
        };
        self.moves(holder, agent, waits).await;
    }

    /// Waits until you hear the agent's permission prompt, which its device
    /// settled because nobody else does.
    async fn comes_to_you(&self, agent: AgentId, what: &str) {
        let count = || {
            self.db
                .lock()
                .query_row(
                    "SELECT COUNT(*) FROM notices WHERE agent = ?1",
                    [agent.to_string()],
                    |row| row.get::<_, u32>(0),
                )
                .unwrap()
        };
        eventually(what, || count() == 1).await;
        assert_eq!(
            self.kept_notices(agent).await,
            [NoticeKind::Permission],
            "{what}"
        );
        let notify = self.notify(agent).expect("it was started as quiet");
        assert_eq!(
            (notify.level, notify.by),
            (NotifyLevel::NeedsYou, NotifyBy::Unheard),
            "{what}"
        );
    }

    /// A turn of the agent's that you haven't opened.
    async fn finishes(&self, holder: SessionId, agent: AgentId) {
        self.moves(holder, agent, Activity::Busy).await;
        self.moves(holder, agent, Activity::DoneUnread).await;
    }
}

#[tokio::test]
async fn a_starter_hears_what_you_would_have_in_one_message() {
    let mut h = Harness::new();
    let (lead, session) = h.quiet_lead().await;
    let (child, holder) = h
        .start_child(session, lead, "s1", json!({"notify": "starter"}))
        .await;
    let quiet = h.notify(child).expect("it's quiet");
    assert_eq!(
        (quiet.level, quiet.by),
        (NotifyLevel::Nothing, NotifyBy::Starter)
    );

    h.finishes(holder, child).await;
    eventually("the notification", || h.wakes(session).len() == 1).await;
    tokio::time::sleep(QUIET).await;
    let messages = h.wakes(session);
    assert_eq!(messages.len(), 1, "the wake and its notification are one");
    assert!(messages[0].contains("The user didn't get it."));
    assert!(messages[0].contains(&child.to_string()));
    let shown = note(&messages[0]);
    assert_eq!(shown["kind"], "finished");
    assert_eq!(shown["title"], h.agent(child).title);
    assert_eq!(shown["text"], "Finished.");
    assert_eq!(h.kept_notices(child).await, []);

    // The same words soon after wouldn't have alerted you again, so only
    // the wake goes, a moment later.
    h.finishes(holder, child).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.wakes(session).len(), 1);
    h.clock.advance(APART);
    eventually("the wake alone", || h.wakes(session).len() == 2).await;
    assert!(h.wakes(session)[1].contains("finished its turn"));
}

#[tokio::test]
async fn you_can_turn_a_quiet_agent_on_and_its_starter_cant_turn_it_off() {
    let mut h = Harness::new();
    let (lead, session) = h.quiet_lead().await;
    let (child, holder) = h
        .start_child(session, lead, "s1", json!({"notify": "starter"}))
        .await;
    h.choose(child, Some(NotifyLevel::Everything)).await;
    assert_eq!(h.notify(child), None);

    h.finishes(holder, child).await;
    eventually("the notification", || h.wakes(session).len() == 1).await;
    assert!(h.wakes(session)[0].contains("The user got it too."));
    eventually("the log", || {
        h.db.lock()
            .query_row("SELECT COUNT(*) FROM notices", [], |row| {
                row.get::<_, u32>(0)
            })
            .is_ok_and(|count| count == 1)
    })
    .await;
    assert_eq!(h.kept_notices(child).await, [NoticeKind::Finished]);

    // Nothing its starter does later changes your pick, and it outlives a
    // restart.
    h.start_child(session, lead, "s2", json!({"notify": "none"}))
        .await;
    assert_eq!(h.notify(child), None);
    h.restart().await;
    eventually("the child back", || {
        h.hub.get(&EntityKey::Agent(child)).is_some()
    })
    .await;
    assert_eq!(h.inbox(child).notify, Some(NotifyLevel::Everything));
    h.choose(child, None).await;
    eventually("your pick is gone", || {
        h.notify(child)
            .is_some_and(|quiet| quiet.by == NotifyBy::Starter)
    })
    .await;
}

#[tokio::test]
async fn the_starter_of_an_agent_nobody_hears_learns_that_it_waits_on_you() {
    let mut h = Harness::new();
    let (lead, session) = h.quiet_lead().await;
    let quiet = json!({"notify": "none", "wake": false});
    let (child, holder) = h.start_child(session, lead, "s1", quiet).await;
    h.finishes(holder, child).await;
    h.clock.advance(APART);
    tokio::time::sleep(QUIET).await;
    assert!(h.wakes(session).is_empty(), "it asked not to hear that");

    h.wants_leave(holder, child, "Run cargo test?").await;
    eventually("the prompt", || h.wakes(session).len() == 1).await;
    let message = &h.wakes(session)[0];
    assert!(message.contains("under Needs you"), "{message}");
    let shown = note(message);
    assert_eq!(shown["kind"], "permission");
    assert_eq!(shown["text"], "Run cargo test?");
}

#[tokio::test]
async fn what_a_quiet_agent_starts_or_schedules_is_as_quiet() {
    let mut h = Harness::new();
    let (lead, session) = h.quiet_lead().await;
    let asked = |h: &Harness, agent| h.agent(agent).origin.expect("it was started").notify;

    // You turned the lead down, so what it starts is too.
    h.choose(lead, Some(NotifyLevel::NeedsYou)).await;
    let (first, _) = h
        .start_child(session, lead, "s1", json!({"notify": "owner"}))
        .await;
    assert_eq!(asked(&h, first), NotifyAsk::NeedsOwner);
    let quiet = h.notify(first).expect("it's turned down too");
    assert_eq!(quiet.level, NotifyLevel::NeedsYou);
    h.choose(lead, None).await;

    let schedule = json!({
        "request_id": "t1",
        "prompt": "Say hello",
        "schedule": {"type": "interval", "everyMs": 3_600_000},
        "target": {"type": "new_like_current"},
        "notify": "starter",
    });
    h.call(session, lead, "t1", "schedule_task", schedule)
        .await
        .expect("the task is made");
    let (made, _) = h.db.tasks().unwrap().remove(0);
    let Maker::Tools { origin } = made.made_by else {
        panic!("{:?}", made.made_by);
    };
    assert_eq!(origin.notify, NotifyAsk::Starter);
}

#[tokio::test]
async fn a_device_can_have_you_hear_every_agent() {
    let mut h = Harness::new();
    let (lead, session) = h.quiet_lead().await;
    let (child, _) = h
        .start_child(session, lead, "s1", json!({"notify": "none"}))
        .await;
    assert!(h.notify(child).is_some());
    let settings = |quiet_agents| NotifySettings {
        quiet_agents,
        ..NotifySettings::default()
    };
    for (quiet_agents, heard) in [(false, true), (true, false)] {
        let outcome = h
            .act(|key| ClientMessage::UpdateDeviceSettings {
                key,
                device: device().id,
                changes: vec![model::DeviceSettingChange::Notify {
                    value: settings(quiet_agents),
                }],
            })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        assert_eq!(h.notify(child).is_none(), heard, "{quiet_agents}");
    }
}

#[tokio::test]
async fn a_prompt_comes_to_you_once_its_starter_cant_hear_it() {
    // It asks first, and its starter hears it. Then that one goes.
    for gone in ["deleted", "stopped", "at its limit"] {
        let mut h = Harness::new();
        let (lead, session) = h.quiet_lead().await;
        let (child, holder) = h
            .start_child(session, lead, "s1", json!({"notify": "starter"}))
            .await;
        h.wants_leave(holder, child, "Run cargo test?").await;
        eventually("the starter's note", || h.wakes(session).len() == 1).await;
        tokio::time::sleep(QUIET).await;
        assert_eq!(h.kept_notices(child).await, [], "{gone}");

        match gone {
            "deleted" => {
                let outcome = h
                    .act(|key| ClientMessage::DeleteAgent {
                        key,
                        agent: lead,
                        worktree: false,
                    })
                    .await;
                assert_eq!(outcome, ActionOutcome::Done);
            }
            "stopped" => {
                let outcome = h
                    .act(|key| ClientMessage::StopAgent { key, agent: lead })
                    .await;
                assert_eq!(outcome, ActionOutcome::Done);
            }
            _ => {
                let limit = Activity::WaitingForLimitReset { resets_at: None };
                h.moves(session, lead, limit).await;
            }
        }
        h.comes_to_you(child, gone).await;
    }
}

#[tokio::test]
async fn a_chain_of_quiet_agents_whose_start_is_gone_brings_its_prompts_to_you() {
    let mut h = Harness::new();
    let (test, session) = h.quiet_lead().await;
    let quiet = json!({"notify": "starter"});
    let (middle, held) = h.start_child(session, test, "s1", quiet.clone()).await;
    h.moves(held, middle, Activity::Idle).await;
    let (last, holder) = h.start_child(held, middle, "s2", quiet).await;
    let outcome = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent: test,
            worktree: false,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    // The one that started it is still there, but nobody hears that one.
    h.wants_leave(holder, last, "Run cargo test?").await;
    h.comes_to_you(last, "a prompt at the end of the chain")
        .await;
}

#[tokio::test]
async fn a_prompt_comes_to_you_when_its_starters_device_is_out_of_reach() {
    let mut h = Harness::new();
    h.quiet_lead().await;
    let caller = AgentId::derive("caller");
    let given = h
        .give(Permission {
            id: PermissionId::derive("from devbox"),
            home: DeviceId::derive("devbox"),
            ..super::agents::permission(Actor::Agent { agent: caller }, Limits::default())
        })
        .await;
    let start = json!({
        "request_id": "far",
        "task": "Try it",
        "vendor": "claude",
        "folder": h.folder.display().to_string(),
        "notify": "starter",
    });
    let call = PeerCall {
        by: Actor::Agent { agent: caller },
        permission: given.id,
        level: 0,
        pills: Vec::new(),
        call: ToolCall {
            tool: "start_agent".into(),
            arguments: start,
        },
    };
    let answer = h.sessions.peer_call(DeviceId::derive("devbox"), call).await;
    assert!(!answer.failed, "{}", answer.text);
    let child = super::agents::child_of(&answer.text);
    let holder = h.holders.last();
    let quiet = h.notify(child).expect("it's quiet");
    assert_eq!(
        quiet.by,
        NotifyBy::Starter,
        "until its device doesn't take one"
    );
    h.wants_leave(holder, child, "Run cargo test?").await;
    h.comes_to_you(child, "a prompt its device couldn't pass on")
        .await;
}
