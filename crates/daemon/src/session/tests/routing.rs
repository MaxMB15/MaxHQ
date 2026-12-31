// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents on a priority list: when one moves, what goes along, and what
//! keeps it where it is.

use std::time::Duration;

use maxhq_protocol::model::{
    DeviceSettingChange, InboxChange, Usage, UsagePeriod, UsageSource, UsageWindow,
};
use maxhq_protocol::routing::{
    AgentRoute, RouteHold, RouteMove, RouteSource, RouteStep, RouteWhy, RoutingSettings,
};
use maxhq_protocol::switching::{SwitchAsk, SwitchChange};

use super::*;

const HOUR: u64 = 60 * 60 * 1000;

fn step(account: AccountId, model: Option<&str>) -> RouteStep {
    RouteStep {
        account,
        model: model.map(str::to_owned),
        effort: None,
        spare: false,
    }
}

/// The moves along a list a timeline shows, with when each goes back.
fn moves(items: &[TimelineItem]) -> Vec<(RouteMove, Option<Timestamp>)> {
    items
        .iter()
        .filter_map(|item| match &item.body {
            ItemBody::Routed { moved, back_at } => Some(((**moved).clone(), *back_at)),
            _ => None,
        })
        .collect()
}

impl Harness {
    /// Gives this device a list.
    async fn device_list(&mut self, steps: Vec<RouteStep>) {
        self.rules(RoutingSettings {
            on: true,
            steps,
            ..RoutingSettings::default()
        })
        .await;
    }

    async fn rules(&mut self, value: RoutingSettings) {
        let changes = vec![DeviceSettingChange::Routing { value }];
        let outcome = self
            .act(|key| ClientMessage::UpdateDeviceSettings {
                key,
                device: device().id,
                changes,
            })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
    }

    /// Claude first, then Codex.
    async fn claude_then_codex(&mut self) {
        let steps = vec![step(self.claude, None), step(self.codex, None)];
        self.device_list(steps).await;
    }

    /// Has an account's 5-hour limit read as `used` percent, back in two
    /// hours.
    fn usage_reads(&mut self, account: AccountId, used: f64) {
        self.usage_until(account, used, 2 * HOUR);
    }

    /// The same, back `ahead` from now.
    fn usage_until(&mut self, account: AccountId, used: f64, ahead: u64) {
        let now = self.clock.wall();
        let Some(Entity::Account(mut account)) = self.hub.get(&EntityKey::Account(account)) else {
            panic!("the account is gone");
        };
        account.usage = Some(Usage {
            checked_at: now,
            source: UsageSource::ClaudeProbe,
            windows: vec![UsageWindow {
                scope: None,
                name: None,
                window_minutes: 300,
                period: UsagePeriod::Rolling,
                used_percent: used,
                resets_at: Some(Timestamp(now.0 + ahead)),
                spend: None,
            }],
            reset_credits: None,
            reset_credit_expiry: None,
        });
        self.keep(Entity::Account(account));
    }

    async fn asks_switch(&mut self, agent: AgentId, ask: SwitchAsk) -> ActionOutcome {
        self.act(|key| ClientMessage::SwitchAgent { key, agent, ask })
            .await
    }

    fn route(&self, agent: AgentId) -> Option<AgentRoute> {
        match self.hub.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(agent)) => agent.route.map(|route| *route),
            _ => None,
        }
    }

    /// Waits until the agent shows on step `step` of its list.
    async fn on_step(&self, agent: AgentId, step: u8) {
        eventually("the step it's on", || {
            self.route(agent).and_then(|route| route.step) == Some(step)
        })
        .await;
    }

    /// The agent's turn runs into a limit that resets in an hour.
    async fn cut(&self, agent: AgentId, session: SessionId) {
        for activity in [
            Activity::Busy,
            Activity::WaitingForLimitReset {
                resets_at: Some(Timestamp(self.clock.wall().0 + HOUR)),
            },
        ] {
            let say = Say {
                agents: vec![self.reported(agent, activity)],
                ..Say::default()
            };
            self.say(session, &say).await;
        }
    }

    /// The messages the Codex app-server got, once there are any.
    async fn codex_got(&self, server: SessionId) -> Vec<String> {
        eventually("a message to Codex", || !self.sent(server).is_empty()).await;
        self.sent(server)
    }
}

#[tokio::test]
async fn an_agent_leaves_a_used_up_step_with_its_next_message_and_comes_back() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.on_step(agent, 0).await;
    assert_eq!(
        h.route(agent).map(|route| route.source),
        Some(RouteSource::Device)
    );

    // Its limit is used up, and nothing happens while it's idle.
    let (account, codex) = (h.claude, h.codex);
    h.usage_reads(account, 100.0);
    eventually("the move it makes next", || {
        h.route(agent)
            .and_then(|route| route.next)
            .map(|next| next.step)
            == Some(1)
    })
    .await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(account));

    // The next message goes to Codex, with the conversation.
    let from = h.vendors.log().len();
    assert_eq!(h.send(agent, "Now test it").await, ActionOutcome::Done);
    let server = h.codex_thread(agent, from, "th-1").await;
    let got = h.codex_got(server).await;
    assert!(
        got[0].contains("Built it") && got[0].ends_with("Now test it"),
        "{got:?}"
    );
    assert_eq!(h.sent(claude), ["Build it"], "Claude never got it");
    h.on_step(agent, 1).await;
    let items = h.items(agent).await;
    let shown = moves(&items);
    assert_eq!(shown.len(), 1);
    let (moved, back_at) = &shown[0];
    assert_eq!((moved.from.account, moved.to.account), (account, codex));
    assert!(matches!(&moved.reason, RouteWhy::UsedUp { limit } if limit.window_minutes == 300));
    assert_eq!(*back_at, Some(Timestamp(h.clock.wall().0 + 2 * HOUR)));

    // The limit resets. The agent stays put until you write.
    h.say(
        server,
        &Say {
            agents: vec![Agent {
                id: agent,
                ..h.codex_agent("th-1", Activity::Idle)
            }],
            timeline: vec![upsert(
                agent,
                reply(agent, "a2", "Tested", ItemStatus::Completed),
            )],
            ..Say::default()
        },
    )
    .await;
    h.clock.advance(Duration::from_millis(3 * HOUR));
    h.usage_reads(account, 0.0);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(codex));
    assert_eq!(h.send(agent, "Ship it").await, ActionOutcome::Done);
    eventually("Claude again", || h.agent(agent).account == Some(account)).await;
    let items = h.items(agent).await;
    assert_eq!(moves(&items).len(), 2);
    assert_eq!(moves(&items)[1].0.reason, RouteWhy::RoomAgain);
}

#[tokio::test]
async fn a_turn_the_limit_cuts_off_goes_on_with_the_next_step() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.on_step(agent, 0).await;
    let from = h.vendors.log().len();
    // No reading shows the limit yet.
    h.cut(agent, claude).await;
    let server = h.codex_thread(agent, from, "th-1").await;
    let got = h.codex_got(server).await;
    assert!(got[0].contains("stopped at a usage limit"), "{got:?}");
    assert_eq!(got.len(), 1);
    assert!(
        !h.stored(agent).cut_at_limit,
        "nothing is owed at the reset"
    );
}

#[tokio::test]
async fn with_every_step_used_up_an_agent_waits_for_the_first_to_reset() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let codex = h.codex;
    // Codex is back in half an hour, before Claude's hour is over.
    h.usage_until(codex, 100.0, HOUR / 2);
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.agent(agent).account, Some(h.claude));

    h.clock.advance(Duration::from_millis(HOUR / 2 + 1000));
    let server = h.codex_thread(agent, from, "th-1").await;
    assert_eq!(h.codex_got(server).await.len(), 1);
}

#[tokio::test]
async fn a_limit_that_lifts_early_takes_an_agent_back() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;
    let idle = Agent {
        id: agent,
        ..h.codex_agent("th-1", Activity::Idle)
    };
    h.say(
        server,
        &Say {
            agents: vec![idle],
            ..Say::default()
        },
    )
    .await;
    h.clock.advance(Duration::from_secs(31 * 60));
    // You used a reset, well before the hour was over.
    let account = h.claude;
    h.usage_reads(account, 0.0);
    h.sessions.reset_used(account);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    eventually("Claude again", || h.agent(agent).account == Some(account)).await;
}

#[tokio::test]
async fn what_you_pick_stays_until_you_say_otherwise() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let steps = vec![step(h.codex, None), step(h.claude, Some("sonnet"))];
    h.device_list(steps).await;
    // What it runs isn't on the list.
    eventually("the list", || h.route(agent).is_some()).await;
    assert_eq!(h.route(agent).and_then(|route| route.step), None);

    let change = SwitchChange::Model {
        model: Some("sonnet".into()),
        account: None,
    };
    let outcome = h.asks_switch(agent, SwitchAsk::Queue { change }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.on_step(agent, 1).await;
    let route = h.route(agent).expect("it has a list");
    assert!(route.stays && route.next.is_none());
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.logged("send Go on").await;
    assert_eq!(h.sent(claude), ["Build it", "Go on"]);

    // It follows again, and with `now` goes at once.
    let from = h.vendors.log().len();
    let outcome = h.asks_switch(agent, SwitchAsk::Follow { now: true }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.codex_thread(agent, from, "th-1").await;
    h.on_step(agent, 0).await;
    assert!(!h.route(agent).expect("it has a list").stays);
}

#[tokio::test]
async fn an_agents_own_list_and_an_empty_one_go_before_the_devices() {
    let mut h = Harness::new();
    let (agent, _) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.on_step(agent, 0).await;
    let own = vec![step(h.codex, None), step(h.claude, None)];
    for (steps, shown) in [
        (Some(own), Some(RouteSource::Agent)),
        (Some(Vec::new()), None),
        (None, Some(RouteSource::Device)),
    ] {
        let change = InboxChange::Routing { steps };
        let outcome = h
            .act(|key| ClientMessage::SetInbox { key, agent, change })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        eventually("whose list it is", || {
            h.route(agent).map(|route| route.source) == shown
        })
        .await;
    }
}

#[tokio::test]
async fn a_step_that_cant_run_is_skipped_and_said() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let gone = AccountId::derive("gone");
    let steps = vec![step(gone, None), step(h.claude, None)];
    h.device_list(steps).await;
    h.on_step(agent, 1).await;
    let held = h.route(agent).and_then(|route| route.held);
    assert!(
        matches!(&held, Some(held) if held.step == 0 && matches!(held.by, RouteHold::Blocked { .. })),
        "{held:?}"
    );
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.logged("send Go on").await;
    assert_eq!(h.sent(claude), ["Build it", "Go on"]);
}

#[tokio::test]
async fn a_new_agent_starts_on_the_first_step_with_room() {
    let mut h = Harness::new();
    let (claude, codex) = (h.claude, h.codex);
    let steps = vec![step(codex, None), step(claude, None)];
    h.device_list(steps).await;
    h.usage_reads(codex, 100.0);
    let spec = h.spec(Vendor::Codex, Some("Fix the build"));
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    let agent = started(outcome);
    assert_eq!(h.agent(agent).account, Some(claude));
    eventually("where it stands", || h.route(agent).is_some()).await;
    let route = h.route(agent).expect("it has a list");
    assert_eq!((route.step, route.stays), (Some(1), false));
    let items = h.items(agent).await;
    let shown = moves(&items);
    assert!(shown.len() == 1 && shown[0].0.at_start, "{shown:?}");

    // One you start further down while the first has room stays there.
    h.usage_reads(codex, 0.0);
    let spec = h.spec(Vendor::Claude, Some("Fix the docs"));
    let outcome = h.act(|key| ClientMessage::StartAgent { key, spec }).await;
    let agent = started(outcome);
    eventually("your pick", || {
        h.route(agent).is_some_and(|route| route.stays)
    })
    .await;
}

#[tokio::test]
async fn a_restart_keeps_where_an_agent_stands() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    let from = h.vendors.log().len();
    h.cut(agent, claude).await;
    let server = h.codex_thread(agent, from, "th-1").await;
    h.codex_got(server).await;
    h.restart().await;
    eventually("why it isn't on Claude", || {
        let held = h.route(agent).and_then(|route| route.held);
        held.is_some_and(|held| matches!(held.by, RouteHold::UsedUp { until: Some(_) }))
    })
    .await;
    h.on_step(agent, 1).await;
}

#[tokio::test]
async fn staying_takes_back_a_move_that_waits() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    h.claude_then_codex().await;
    h.on_step(agent, 0).await;
    let busy = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        ..Say::default()
    };
    h.say(claude, &busy).await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    // A message in the middle of a turn goes to the CLI as ever.
    assert_eq!(h.send(agent, "And then?").await, ActionOutcome::Done);
    h.logged("send And then?").await;
    // Asked for now, it waits for the turn.
    let outcome = h.asks_switch(agent, SwitchAsk::Follow { now: true }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert!(h.agent(agent).queued_switch.is_some());
    assert_eq!(
        h.asks_switch(agent, SwitchAsk::Stay).await,
        ActionOutcome::Done
    );
    assert_eq!(h.agent(agent).queued_switch, None);
    assert!(h.route(agent).is_some_and(|route| route.stays));
}

#[tokio::test]
async fn using_codex_up_first_leaves_the_conversations_that_run_elsewhere() {
    let mut h = Harness::new();
    let (claude, codex) = (h.claude, h.codex);
    // One that runs on Claude before there's a list.
    let (old, session) = h.claude_after_a_turn().await;
    h.usage_reads(codex, 10.0);
    h.device_list(vec![step(codex, None), step(claude, None)])
        .await;
    h.on_step(old, 1).await;
    let held = h.route(old).and_then(|route| route.held);
    assert!(
        matches!(&held, Some(held) if held.by == RouteHold::NewOnly),
        "{held:?}"
    );
    assert_eq!(h.send(old, "Go on").await, ActionOutcome::Done);
    h.logged("send Go on").await;
    assert_eq!(h.sent(session), ["Build it", "Go on"], "it stays on Claude");
}

#[tokio::test]
async fn lists_are_off_at_first_and_turning_them_off_leaves_every_agent_where_it_is() {
    let mut h = Harness::new();
    let (agent, claude) = h.claude_after_a_turn().await;
    let steps = vec![step(h.claude, None), step(h.codex, None)];
    let off = RoutingSettings {
        steps,
        ..RoutingSettings::default()
    };
    h.rules(off.clone()).await;
    let account = h.claude;
    h.usage_reads(account, 100.0);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.logged("send Go on").await;
    assert_eq!(h.route(agent), None);
    assert_eq!(h.sent(claude), ["Build it", "Go on"]);

    let on = RoutingSettings {
        on: true,
        ..off.clone()
    };
    h.rules(on).await;
    h.on_step(agent, 0).await;
    h.rules(off).await;
    eventually("nothing about a list", || h.route(agent).is_none()).await;
    assert_eq!(h.send(agent, "And on").await, ActionOutcome::Done);
    h.logged("send And on").await;
    assert_eq!(h.agent(agent).account, Some(account));
}
