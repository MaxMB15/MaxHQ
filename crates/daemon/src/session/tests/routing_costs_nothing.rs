// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a priority list never costs an agent: a message, what it left
//! running, a plan nobody approved, or money you didn't agree to. Where a
//! move could, the agent stays, and goes on by itself all the same.

use std::time::Duration;

use maxhq_core::handoff::TOO_LITTLE;
use maxhq_protocol::agents::{Actor, AgentOrigin};
use maxhq_protocol::ids::PermissionId;
use maxhq_protocol::model::{ContextUsage, InboxChange};
use maxhq_protocol::routing::{RouteHold, RouteStep, RouteWhy, RoutingSettings};
use maxhq_protocol::switching::{SwitchAsk, SwitchChange};
use maxhq_protocol::tasks::TaskTarget;

use super::routing::{moves, notices, step, HOUR};
use super::tasks::{hourly, task};
use super::*;
use crate::session::recovery::LIMIT_MESSAGE;

impl Harness {
    /// The Codex thread `thread` that runs `agent` does `activity`, after
    /// it said `reply`.
    async fn codex_says(
        &self,
        agent: AgentId,
        server: SessionId,
        thread: &str,
        activity: Activity,
        text: &str,
    ) {
        let say = Say {
            agents: vec![Agent {
                id: agent,
                ..self.codex_agent(thread, activity)
            }],
            timeline: vec![upsert(
                agent,
                reply(
                    agent,
                    &format!("{thread}-{text}"),
                    text,
                    ItemStatus::Completed,
                ),
            )],
            ..Say::default()
        };
        self.say(server, &say).await;
    }

    /// The Claude agent goes on with Codex, since Claude is used up, and
    /// says `Tested` there. Returns the app-server's holder.
    async fn goes_on_with_codex(&mut self, agent: AgentId) -> SessionId {
        let account = self.claude;
        self.usage_reads(account, 100.0);
        self.on_step(agent, 0).await;
        let from = self.vendors.log().len();
        assert_eq!(self.send(agent, "Now test it").await, ActionOutcome::Done);
        let server = self.codex_thread(agent, from, "th-1").await;
        self.codex_got(server).await;
        self.codex_says(agent, server, "th-1", Activity::Idle, "Tested")
            .await;
        server
    }

    /// The messages a holder's CLI got, once one of them ends with `text`.
    async fn heard(&self, session: SessionId, text: &str) -> Vec<String> {
        eventually(text, || {
            self.sent(session).iter().any(|sent| sent.ends_with(text))
        })
        .await;
        self.sent(session)
    }

    /// The holder whose CLI got the message `text`, which can be a new one
    /// after a long wait, as an idle CLI is let go.
    async fn heard_by_any(&self, text: &str) -> SessionId {
        let got = |session: &SessionId| self.sent(*session).iter().any(|sent| sent == text);
        eventually(text, || self.holders.sessions().iter().any(got)).await;
        let sessions = self.holders.sessions();
        sessions.into_iter().find(got).expect("one got it")
    }

    /// The messages that wait in the agent's queue.
    async fn queued(&self, agent: AgentId) -> Vec<String> {
        let items = self.items(agent).await;
        let waits = |item: &TimelineItem| match &item.body {
            ItemBody::UserMessage {
                text,
                delivery: Delivery::Queued,
                ..
            } if item.status == ItemStatus::Pending => Some(text.clone()),
            _ => None,
        };
        items.iter().filter_map(waits).collect()
    }

    /// Changes an account as the hub has it.
    fn changes(&mut self, account: AccountId, change: impl FnOnce(&mut Account)) {
        let Some(Entity::Account(mut account)) = self.hub.get(&EntityKey::Account(account)) else {
            panic!("the account is gone");
        };
        change(&mut account);
        self.keep(Entity::Account(account));
    }

    /// What keeps the agent from the step it would rather be on.
    fn held_by(&self, agent: AgentId) -> Option<RouteHold> {
        self.route(agent)
            .and_then(|route| route.held)
            .map(|held| held.by)
    }

    /// The agent's CLI reports `activity`, and whether something it
    /// started still runs.
    async fn left_running(
        &self,
        agent: AgentId,
        session: SessionId,
        activity: Activity,
        keeps: bool,
    ) {
        let say = Say {
            agents: vec![self.reported(agent, activity)],
            keeps: Some(keeps),
            ..Say::default()
        };
        self.say(session, &say).await;
    }
}

/// An agent whose Claude session holds `used` of its 200,000 tokens.
async fn claude_holding(h: &mut Harness, used: u32) -> AgentId {
    let (agent, session) = h.claude_after_a_turn().await;
    let say = Say {
        agents: vec![Agent {
            context: Some(ContextUsage {
                used_tokens: used,
                window_tokens: 200_000,
            }),
            ..h.reported(agent, Activity::Idle)
        }],
        ..Say::default()
    };
    h.say(session, &say).await;
    agent
}

#[tokio::test]
async fn a_message_never_goes_back_to_a_session_without_room_for_it() {
    let mut h = Harness::new();
    let agent = claude_holding(&mut h, 165_000).await;
    h.claude_then_codex().await;
    h.goes_on_with_codex(agent).await;
    let (claude, codex) = (h.claude, h.codex);
    h.clock.advance(Duration::from_millis(3 * HOUR));
    h.usage_reads(claude, 0.0);

    // Claude has room again, but the session there doesn't, so it stays.
    assert_eq!(h.send(agent, "Ship it now").await, ActionOutcome::Done);
    let server = h.heard_by_any("Ship it now").await;
    assert_eq!(server, h.codex_server());
    assert_eq!(h.agent(agent).account, Some(codex));

    // Once Codex is used up it goes back anyway, to a fresh session that
    // gets the conversation.
    h.codex_says(agent, server, "th-1", Activity::Idle, "Shipped")
        .await;
    h.usage_reads(codex, 100.0);
    let holders = h.holders.sessions().len();
    assert_eq!(h.send(agent, "Write it up").await, ActionOutcome::Done);
    eventually("a new Claude CLI", || h.holders.sessions().len() > holders).await;
    let got = h.heard(h.holders.last(), "Write it up").await;
    assert!(
        got[0].contains("full_thread_summary") && got[0].contains("Shipped"),
        "{got:?}"
    );
    assert_eq!(
        h.vendors.launches().last().map(|launch| launch.1),
        Some(false)
    );
    assert_eq!(h.agent(agent).account, Some(claude));
    // The agent isn't stuck: the next ones go as they are.
    assert_eq!(h.send(agent, "Thanks").await, ActionOutcome::Done);
    h.heard(h.holders.last(), "Thanks").await;
}

#[tokio::test]
async fn a_message_nothing_has_room_for_is_back_in_the_queue() {
    let mut h = Harness::new();
    let (agent, _) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    h.on_step(agent, 0).await;
    let from = h.vendors.log().len();
    let long = "x".repeat(100_000);
    assert_eq!(h.send(agent, &long).await, ActionOutcome::Done);
    let server = h.codex_thread(agent, from, "th-1").await;
    eventually("why it didn't go", || h.stored(agent).queued.len() == 1).await;
    assert_eq!(h.queued(agent).await, std::slice::from_ref(&long));
    let said = notices(&h.items(agent).await);
    let reason = TOO_LITTLE.split('.').next().expect("it says something");
    assert!(
        said.iter()
            .any(|said| said.contains(reason) && said.contains("back in the queue")),
        "{said:?}"
    );
    // Once a shorter one went, there's room for it.
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.heard(server, &long).await;
    assert!(h.queued(agent).await.is_empty());
}

#[tokio::test]
async fn a_message_a_new_cli_refuses_goes_on_with_the_agent() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    h.on_step(agent, 0).await;
    let from = h.vendors.log().len();
    assert_eq!(h.send(agent, "Now test it").await, ActionOutcome::Done);
    eventually("the thread start", || {
        h.vendors.log()[from..]
            .iter()
            .any(|logged| logged.starts_with("start "))
    })
    .await;
    let key: IdempotencyKey = h.vendors.log()[from..]
        .iter()
        .find_map(|logged| logged.strip_prefix("start "))
        .and_then(|key| key.parse().ok())
        .expect("the start names its key");
    let say = Say {
        results: vec![(
            key,
            ActionOutcome::Refused {
                reason: "Codex needs a sign-in.".into(),
            },
        )],
        ..Say::default()
    };
    h.say(h.codex_server(), &say).await;

    // With nowhere else to go it's back on Claude, and so is the message.
    let server = h.codex_server();
    eventually("a Claude CLI", || {
        ![claude, server].contains(&h.holders.last()) && h.agent(agent).account == Some(account)
    })
    .await;
    let got = h.heard(h.holders.last(), "Now test it").await;
    assert_eq!(got.len(), 1, "{got:?}");
    assert!(h.queued(agent).await.is_empty());
}

#[tokio::test]
async fn a_message_a_cli_took_before_it_died_goes_to_the_next() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let local = h.local_account();
    h.device_list(vec![step(h.claude, None), step(local, None)])
        .await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    h.on_step(agent, 0).await;
    assert_eq!(h.send(agent, "Now test it").await, ActionOutcome::Done);
    eventually("the local CLI", || h.holders.last() != claude).await;
    let first = h.holders.last();
    h.heard(first, "Now test it").await;
    // It shows as sent, and the CLI ends before a turn.
    let mut taken = switch::said(agent, "m1", "Now test it");
    taken.status = ItemStatus::Pending;
    let say = Say {
        timeline: vec![upsert(agent, taken)],
        ..Say::default()
    };
    h.say(first, &say).await;
    let count = h.holders.sessions().len();
    let next = h.crash(first, count + 1).await;
    // The conversation goes along again too.
    let got = h.heard(next, "Now test it").await;
    assert!(got[0].contains("Built it"), "{got:?}");
    let items = h.items(agent).await;
    let shown = items.iter().filter(|item| item.id.0 == "m1").count();
    assert_eq!(shown, 0, "it doesn't show twice");
}

#[tokio::test]
async fn what_an_agent_left_running_goes_on_past_its_limit() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let account = h.claude;
    // Its dev server runs, and its limit reads as used up.
    h.left_running(agent, claude, Activity::Idle, true).await;
    h.usage_reads(account, 99.0);
    eventually("what holds it", || {
        h.held_by(agent) == Some(RouteHold::Busy)
    })
    .await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.heard(claude, "Go on").await;
    assert!(h.holders.stops(claude).is_empty());

    // The limit cuts its turn off for real. It still waits for the server.
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(claude).is_empty());
    assert_eq!(h.agent(agent).account, Some(account));
    let waits = h.activity(agent);
    h.left_running(agent, claude, waits, false).await;
    let server = h.codex_thread(agent, from, "th-1").await;
    let got = h.codex_got(server).await;
    assert!(got[0].contains("stopped at a usage limit"), "{got:?}");
}

#[tokio::test]
async fn go_now_ends_what_an_agent_left_running() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.left_running(agent, claude, Activity::Idle, true).await;
    h.cut(agent, claude).await;
    eventually("what holds it", || {
        h.held_by(agent) == Some(RouteHold::Busy)
    })
    .await;
    let from = h.vendors.log().len();
    let outcome = h.asks_switch(agent, SwitchAsk::Follow { now: true }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.codex_thread(agent, from, "th-1").await;
    assert_eq!(h.holders.stops(claude), [STOP_GRACE]);
}

#[tokio::test]
async fn no_agent_goes_where_it_costs_money_without_your_yes() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let paid = h.local_account();
    // It's a cloud service, as its account says.
    h.changes(paid, |account| account.by_use = Some(true));
    let steps = |by_use| {
        vec![
            step(AccountId::derive("claude"), None),
            RouteStep {
                by_use,
                ..step(paid, None)
            },
        ]
    };
    h.device_list(steps(false)).await;
    h.on_step(agent, 0).await;
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    let spec = h.spec(Vendor::Claude, None);
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    assert_eq!(h.agent(started(outcome)).account, Some(h.claude));

    // You added it knowing that.
    h.device_list(steps(true)).await;
    eventually("the move", || h.agent(agent).account == Some(paid)).await;
    let items = h.items(agent).await;
    let (moved, _) = moves(&items).pop().expect("it says so");
    assert!(moved.to.by_use && !moved.from.by_use, "{moved:?}");
}

#[tokio::test]
async fn a_cut_agent_moves_once_its_sub_agent_is_done() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let sub = Agent {
        id: AgentId::generate(),
        parent: Some(agent),
        title: "Helper".into(),
        ..h.reported(agent, Activity::Busy)
    };
    let say = Say {
        agents: vec![sub.clone()],
        ..Say::default()
    };
    h.say(claude, &say).await;
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    let say = Say {
        gone: vec![sub.id],
        ..Say::default()
    };
    h.say(claude, &say).await;
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;
}

#[tokio::test]
async fn a_cut_agent_moves_once_your_own_switch_is_made() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let busy = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        ..Say::default()
    };
    h.say(claude, &busy).await;
    h.vendors.leave("effort");
    let change = SwitchChange::Effort {
        effort: Some("low".into()),
    };
    let outcome = h.asks_switch(agent, SwitchAsk::Queue { change }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    eventually("the effort level", || !h.vendors.left().is_empty()).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    let results = (h.vendors.left().into_iter())
        .map(|key| (key, ActionOutcome::Done))
        .collect();
    let say = Say {
        results,
        ..Say::default()
    };
    h.say(claude, &say).await;
    h.codex_thread(agent, from, "th-1").await;
}

#[tokio::test]
async fn after_a_restart_a_cut_agent_waits_until_the_others_were_read() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let codex = h.codex;
    h.usage_until(codex, 100.0, HOUR / 2);
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    h.stop().await;
    // A maxd that just started read nobody's usage yet.
    let unread = h.kept.iter().rev().find_map(|kept| match kept {
        Entity::Account(account) if account.id == codex => Some(Account {
            usage: None,
            ..account.clone()
        }),
        _ => None,
    });
    h.kept
        .retain(|kept| !matches!(kept, Entity::Account(account) if account.id == codex));
    h.kept
        .push(Entity::Account(unread.expect("Codex's account")));
    let from = h.vendors.log().len();
    h.boot();
    eventually("the agent", || h.agents_now().contains(&agent)).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));

    // The reading says it's used up for half an hour more, so it waits
    // that long, and no longer.
    h.usage_until(codex, 100.0, HOUR / 2);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    h.clock.advance(Duration::from_millis(HOUR / 2 + 1000));
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;
}

#[tokio::test]
async fn an_agent_whose_own_account_resets_first_goes_on_there() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let codex = h.codex;
    h.usage_until(codex, 100.0, 3 * HOUR);
    h.cut(agent, claude).await;
    h.clock.advance(Duration::from_millis(HOUR + 1000));
    let idle = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(claude, &idle).await;
    h.heard_by_any(LIMIT_MESSAGE).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
}

#[tokio::test]
async fn an_agent_you_told_not_to_carry_on_waits_for_you() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let change = InboxChange::ContinueAtLimit { on: false };
    let outcome = h
        .act(|key| ClientMessage::SetInbox { key, agent, change })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    // Your next message moves it.
    let from = h.vendors.log().len();
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    let server = h.codex_thread(agent, from, "th-1").await;
    h.heard(server, "Go on").await;
}

#[tokio::test]
async fn a_new_list_takes_the_agents_that_wait_at_a_limit() {
    // The device's list, turned on.
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.cut(agent, claude).await;
    let from = h.vendors.log().len();
    h.claude_then_codex().await;
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;

    // The agent's own, while the device has none.
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.device_list(Vec::new()).await;
    h.cut(agent, claude).await;
    let from = h.vendors.log().len();
    let steps = Some(vec![step(h.claude, None), step(h.codex, None)]);
    let change = InboxChange::Routing { steps };
    let outcome = h
        .act(|key| ClientMessage::SetInbox { key, agent, change })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;
}

#[tokio::test]
async fn a_plan_stays_with_a_cli_that_has_plans() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let plan = PermissionMode::Plan;
    let outcome = h
        .act(|key| ClientMessage::SetPermission {
            key,
            agent,
            mode: plan,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));
    assert_eq!(h.stored(agent).mode, plan);

    // A new one that plans starts on Claude, used up or not.
    let account = h.claude;
    h.usage_reads(account, 100.0);
    let spec = AgentSpec {
        permission: Some(plan),
        ..h.spec(Vendor::Claude, None)
    };
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    assert_eq!(h.agent(started(outcome)).account, Some(account));
}

#[tokio::test]
async fn a_move_back_takes_only_what_the_session_missed() {
    let mut h = Harness::new();
    let (agent, _) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    // The message waited behind the move, so it was in the queue as the
    // agent left Claude.
    h.goes_on_with_codex(agent).await;
    let account = h.claude;
    h.clock.advance(Duration::from_millis(3 * HOUR));
    h.usage_reads(account, 0.0);
    let holders = h.holders.sessions().len();
    assert_eq!(h.send(agent, "Ship it").await, ActionOutcome::Done);
    eventually("Claude again", || h.holders.sessions().len() > holders).await;
    let got = h.heard(h.holders.last(), "Ship it").await;
    assert!(got[0].contains("delta_since_target_last_seen"), "{got:?}");
    assert!(
        got[0].contains("Tested") && !got[0].contains("Built it"),
        "{got:?}"
    );
}

#[tokio::test]
async fn a_task_that_starts_clean_each_run_goes_by_the_list() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.device_list(vec![step(h.codex, None), step(h.claude, None)])
        .await;
    h.on_step(agent, 1).await;
    // Its conversation stays where it is, but a fresh run has none.
    let target = TaskTarget::Agent {
        device: h.host.id,
        agent,
        fresh: true,
    };
    let saved = h.save(task("Triage", hourly(), target)).await;
    let codex = h.codex;
    h.usage_reads(codex, 0.0);
    let from = h.vendors.log().len();
    assert_eq!(h.run_now(saved.id).await, ActionOutcome::Done);
    let server = h.codex_thread(agent, from, "th-1").await;
    assert_eq!(h.codex_got(server).await, ["Run Triage"]);
    for activity in [Activity::Busy, Activity::DoneUnread] {
        h.codex_says(agent, server, "th-1", activity, "Done").await;
    }

    // Codex is used up at the next run, which starts a new Claude session
    // rather than one that was never there.
    h.usage_reads(codex, 100.0);
    assert_eq!(h.run_now(saved.id).await, ActionOutcome::Done);
    eventually("a Claude CLI", || h.holders.last() != server).await;
    let last = h.holders.last();
    assert_ne!(last, claude);
    assert_eq!(h.heard(last, "Run Triage").await, ["Run Triage"]);
    assert_eq!(
        h.vendors.launches().last().map(|launch| launch.1),
        Some(false)
    );
}

#[tokio::test]
async fn an_agent_whose_grant_is_gone_keeps_its_account() {
    let mut h = Harness::new();
    let (agent, _) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.stop().await;
    let mut held = h.stored(agent);
    held.origin = Some(AgentOrigin {
        permission: PermissionId::derive("taken back"),
        by: Actor::Agent {
            agent: AgentId::generate(),
        },
        device: h.host.id,
        level: 1,
        wake: false,
        container: None,
        notify: Default::default(),
    });
    h.db.put_held(agent, &held).expect("it's stored");
    h.boot();
    eventually("the agent", || h.agents_now().contains(&agent)).await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    h.on_step(agent, 0).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.logged("send Go on").await;
    assert_eq!(h.agent(agent).account, Some(account));
}

#[tokio::test]
async fn a_moved_agent_whose_cli_keeps_ending_goes_on_elsewhere() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let local = h.local_account();
    h.device_list(vec![step(h.claude, None), step(local, None)])
        .await;
    let account = h.claude;
    h.cut(agent, claude).await;
    eventually("the move", || h.agent(agent).account == Some(local)).await;
    eventually("its CLI", || h.holders.last() != claude).await;
    // Each turn there ends with the CLI, before it did anything.
    for _ in 0..4 {
        let session = h.holders.last();
        eventually("a message", || !h.sent(session).is_empty()).await;
        let count = h.holders.sessions().len();
        h.busy_crash(agent, session, count + 1).await;
        if h.agent(agent).account == Some(account) {
            break;
        }
    }
    assert_eq!(h.agent(agent).account, Some(account));
    assert!(!matches!(h.activity(agent), Activity::Paused { .. }));
}

#[tokio::test]
async fn staying_takes_back_the_word_about_the_move() {
    for lists_off in [false, true] {
        let mut h = Harness::new();
        let (agent, claude) = h.claude_after_a_turn().await;
        h.claude_then_codex().await;
        // A message its CLI has queued is taken back before the move, and
        // the CLI takes its time.
        h.vendors.leave("cancel");
        let mut waits = switch::said(agent, "claude:m1", "And then?");
        waits.status = ItemStatus::Pending;
        if let ItemBody::UserMessage { delivery, .. } = &mut waits.body {
            *delivery = Delivery::Queued;
        }
        let say = Say {
            timeline: vec![upsert(agent, waits)],
            ..Say::default()
        };
        h.say(claude, &say).await;
        h.cut(agent, claude).await;
        eventually("the move that waits", || {
            h.agent(agent).queued_switch.is_some()
        })
        .await;
        if lists_off {
            h.rules(RoutingSettings::default()).await;
        } else {
            let outcome = h.asks_switch(agent, SwitchAsk::Stay).await;
            assert_eq!(outcome, ActionOutcome::Done);
        }
        tokio::time::sleep(QUIET).await;
        assert_eq!(h.sent(claude), ["Build it"]);
        assert_eq!(h.stored(agent).owed, None);
        assert_eq!(h.agent(agent).account, Some(h.claude));
    }
}

#[tokio::test]
async fn a_pick_that_doesnt_go_through_keeps_nothing_where_it_is() {
    let mut h = Harness::new();
    let (agent, _) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.on_step(agent, 0).await;
    h.vendors.refuse("model", Some("That model is gone."));
    let pick = |key| ClientMessage::SetModel {
        key,
        agent,
        model: "opus".into(),
        account: None,
    };
    assert!(matches!(h.act(pick).await, ActionOutcome::Refused { .. }));
    assert!(!h.route(agent).expect("it has a list").stays);
    h.vendors.refuse("model", None);
    assert_eq!(h.act(pick).await, ActionOutcome::Done);
    eventually("your pick", || {
        h.route(agent).is_some_and(|route| route.stays)
    })
    .await;
    // What a failed move said names the reason, not a pick of yours.
    let items = h.items(agent).await;
    assert!(moves(&items)
        .iter()
        .all(|(moved, _)| moved.reason != RouteWhy::Asked));
}

#[tokio::test]
async fn a_change_on_its_way_doesnt_hide_what_an_agent_left_running() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let account = h.claude;
    h.left_running(agent, claude, Activity::Idle, true).await;
    h.usage_reads(account, 99.0);
    // The CLI hasn't confirmed the mode yet.
    h.vendors.leave("mode");
    h.phone.send(ClientMessage::SetPermission {
        key: IdempotencyKey::generate(),
        agent,
        mode: PermissionMode::AcceptEdits,
    });
    eventually("the mode", || !h.vendors.left().is_empty()).await;
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.heard(claude, "Go on").await;
    assert!(h.holders.stops(claude).is_empty());
    assert_eq!(h.agent(agent).account, Some(account));
}

#[tokio::test]
async fn an_api_key_and_a_server_that_doesnt_say_need_your_yes_too() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let (codex, local) = (h.codex, h.local_account());
    h.changes(codex, |account| account.by_use = Some(true));
    h.changes(local, |account| account.by_use = None);
    let account = h.claude;
    let steps = vec![step(account, None), step(codex, None), step(local, None)];
    h.device_list(steps.clone()).await;
    h.on_step(agent, 0).await;
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(account));

    // A key you agreed to pay for takes it.
    let from = h.vendors.log().len();
    let mut steps = steps;
    steps[1].by_use = true;
    h.device_list(steps).await;
    h.codex_thread(agent, from, "th-1").await;
}

#[tokio::test]
async fn after_a_restart_an_account_that_isnt_there_yet_counts_as_unread() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let local = h.local_account();
    let (account, codex) = (h.claude, h.codex);
    h.usage_reads(account, 100.0);
    let steps = vec![
        step(codex, None),
        step(h.claude, None),
        RouteStep {
            by_use: true,
            ..step(local, None)
        },
    ];
    // Off while its turn is cut, so nothing moves before the restart.
    let rules = RoutingSettings {
        steps,
        ..RoutingSettings::default()
    };
    h.cut(agent, claude).await;
    h.rules(rules.clone()).await;
    h.stop().await;
    let mut settings = h.settings_now();
    *settings.routing = RoutingSettings { on: true, ..rules };
    h.db.set_device_settings(&settings).expect("they're stored");
    let mut held = h.stored(agent);
    held.cut_at_limit = true;
    h.db.put_held(agent, &held).expect("it's stored");
    let from = h.vendors.log().len();
    h.boot();
    // The Codex account comes later than the local one. Nothing of the new
    // run ran yet.
    let key = EntityKey::Account(codex);
    let later = h.hub.get(&key).expect("Codex's account");
    h.hub.apply([Change::Remove { key }]);
    eventually("the agent", || h.agents_now().contains(&agent)).await;
    tokio::time::sleep(QUIET).await;
    assert_ne!(h.agent(agent).account, Some(local), "Codex may have room");

    // It's there, then it's read, and the agent goes to it.
    h.keep(later);
    tokio::time::sleep(QUIET).await;
    assert_ne!(h.agent(agent).account, Some(local), "nobody read it yet");
    h.usage_reads(codex, 0.0);
    h.codex_thread(agent, from, "th-1").await;
}

#[tokio::test]
async fn an_agent_off_its_list_carries_on_only_as_its_device_says() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    // What it runs isn't on the list, so the list leaves it alone.
    let steps = vec![step(h.codex, None), step(h.claude, Some("sonnet"))];
    h.device_list(steps).await;
    eventually("the list", || h.route(agent).is_some()).await;
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    h.clock.advance(Duration::from_millis(HOUR + 1000));
    let idle = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(claude, &idle).await;
    h.clock.advance(Duration::from_secs(120));
    tokio::time::sleep(QUIET).await;
    let sessions = h.holders.sessions();
    let told = |session: &SessionId| h.sent(*session).iter().any(|sent| sent == LIMIT_MESSAGE);
    assert!(!sessions.iter().any(told));
}

#[tokio::test]
async fn telling_an_agent_to_carry_on_again_moves_it_at_once() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    for on in [false, true] {
        let from = h.vendors.log().len();
        let change = InboxChange::ContinueAtLimit { on };
        let outcome = h
            .act(|key| ClientMessage::SetInbox { key, agent, change })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        if on {
            h.codex_thread(agent, from, "th-1").await;
        } else {
            h.cut(agent, claude).await;
            tokio::time::sleep(QUIET).await;
            assert_eq!(h.agent(agent).account, Some(h.claude));
        }
    }
}
