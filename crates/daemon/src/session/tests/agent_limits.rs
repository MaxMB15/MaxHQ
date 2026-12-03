// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! New turns that wait in line while memory is short, and the processes
//! you may stop.

use std::collections::HashMap;

use maxhq_protocol::limits::{
    AgentLimits, AgentUsage, DeviceLimits, MemoryMode, Pressure, Runaway, RunawayKind, UsageProcess,
};
use maxhq_protocol::model::DeviceSettingChange;

use super::*;
use crate::limits::measure::{Owned, Reading};

const GIB: u64 = 1 << 30;

/// Sets this device's memory mode.
async fn mode(h: &mut Harness, memory_mode: MemoryMode) {
    let value = AgentLimits {
        memory_mode,
        ..AgentLimits::default()
    };
    let outcome = h
        .act(|key| ClientMessage::UpdateDeviceSettings {
            key,
            device: device().id,
            changes: vec![DeviceSettingChange::AgentLimits { value }],
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
}

/// Hands the manager a reading at `pressure`, with `owned` as the agent's
/// processes, and waits until the device shows it.
async fn reading(h: &Harness, pressure: Pressure, owned: HashMap<AgentId, Vec<Owned>>) {
    h.sessions.usage(Reading {
        at_ms: 1,
        device: DeviceLimits {
            pressure,
            total: 16 * GIB,
            ..DeviceLimits::default()
        },
        agents: HashMap::new(),
        owned,
    });
    eventually("the device's memory", || {
        shown(h).is_some_and(|limits| limits.pressure == pressure)
    })
    .await;
}

/// Hands the manager a reading in which `agent` has `runaways`.
fn running_away(h: &Harness, at_ms: u64, agent: AgentId, runaways: Vec<Runaway>) {
    let usage = AgentUsage {
        memory: GIB,
        runaways,
        ..AgentUsage::default()
    };
    h.sessions.usage(Reading {
        at_ms,
        device: DeviceLimits {
            total: 16 * GIB,
            ..DeviceLimits::default()
        },
        agents: HashMap::from([(agent, usage)]),
        owned: HashMap::new(),
    });
}

/// A process left running after the turn.
fn leftover(pid: u32) -> Runaway {
    Runaway {
        kind: RunawayKind::Leftover,
        process: UsageProcess {
            name: "vitest".into(),
            pid,
            start: 7,
            cpu: 150.0,
            memory: GIB,
            after_turn: true,
            cli: false,
        },
        since: Timestamp(5),
        cpu: 150.0,
        cleared: false,
    }
}

/// `agent`'s runaways as clients see them: each one's pid, and whether
/// it's cleared.
fn runaways(h: &Harness, agent: AgentId) -> Vec<(u32, bool)> {
    h.agent(agent)
        .usage
        .map(|usage| {
            usage
                .runaways
                .iter()
                .map(|runaway| (runaway.process.pid, runaway.cleared))
                .collect()
        })
        .unwrap_or_default()
}

/// The device's memory as its record shows it.
fn shown(h: &Harness) -> Option<DeviceLimits> {
    match h.hub.get(&EntityKey::Device(device().id)) {
        Some(Entity::Device(device)) => device.limits,
        _ => None,
    }
}

/// An idle Claude agent.
async fn idle_claude(h: &mut Harness) -> (AgentId, SessionId) {
    let (agent, session) = h.start_claude(Some("hi")).await;
    let said = item(
        agent,
        "u1",
        ItemStatus::Completed,
        ItemBody::UserMessage {
            text: "hi".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
            delivery: Delivery::Sent,
        },
    );
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        timeline: vec![upsert(agent, said)],
        ..Say::default()
    };
    h.say(session, &say).await;
    (agent, session)
}

/// Where `agent` waits in line, as clients see it.
fn place(h: &Harness, agent: AgentId) -> Option<u32> {
    h.agent(agent).usage?.waiting.map(|waiting| waiting.place)
}

#[tokio::test]
async fn in_firm_mode_a_new_turn_waits_while_memory_is_short_then_goes() {
    let mut h = Harness::new();
    mode(&mut h, MemoryMode::Firm).await;
    let (agent, session) = idle_claude(&mut h).await;
    reading(&h, Pressure::Warning, HashMap::new()).await;

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    eventually("its place in line", || place(&h, agent) == Some(1)).await;
    assert_eq!(shown(&h).map(|limits| limits.waiting), Some(1));
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(session), ["hi"], "it waits");

    // Shown as a queued message in the meantime.
    let (_, items, _) = reset(h.open(agent, None, 50).await);
    let waiting: Vec<&TimelineItem> = items
        .iter()
        .filter(|item| item.id.0.starts_with("maxhq-memory-"))
        .collect();
    assert_eq!(waiting.len(), 1, "{items:?}");
    assert!(matches!(
        &waiting[0].body,
        ItemBody::UserMessage { text, delivery: Delivery::Queued, .. } if text == "go on"
    ));

    reading(&h, Pressure::Normal, HashMap::new()).await;
    eventually("the message", || h.sent(session) == ["hi", "go on"]).await;
    eventually("the line emptying", || place(&h, agent).is_none()).await;
    assert_eq!(shown(&h).map(|limits| limits.waiting), Some(0));
}

#[tokio::test]
async fn the_device_says_how_many_cores_it_has() {
    let h = Harness::new();
    reading(&h, Pressure::Normal, HashMap::new()).await;
    let cores = shown(&h).map_or(0, |limits| limits.cores);
    assert!(cores > 0, "{cores}");
}

#[tokio::test]
async fn a_cleared_runaway_stays_cleared_for_every_device_until_a_new_one_comes() {
    let mut h = Harness::new();
    let (agent, _session) = idle_claude(&mut h).await;
    let first = leftover(4_000_000);
    running_away(&h, 1, agent, vec![first.clone()]);
    eventually("the runaway", || {
        runaways(&h, agent) == [(first.process.pid, false)]
    })
    .await;

    let (pid, start) = (first.process.pid, first.process.start);
    let outcome = h
        .act(|key| ClientMessage::ClearRunaway {
            key,
            agent,
            kind: RunawayKind::Leftover,
            pid,
            start,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the clear", || runaways(&h, agent) == [(pid, true)]).await;

    // The next reading keeps it cleared.
    running_away(&h, 2, agent, vec![first.clone()]);
    tokio::time::sleep(QUIET).await;
    assert_eq!(runaways(&h, agent), [(pid, true)]);

    // Once it ends, another shows again, even the same process.
    running_away(&h, 3, agent, Vec::new());
    eventually("the end", || runaways(&h, agent).is_empty()).await;
    let second = leftover(4_000_001);
    running_away(&h, 4, agent, vec![first, second]);
    eventually("the new runaways", || {
        runaways(&h, agent) == [(pid, false), (4_000_001, false)]
    })
    .await;

    let gone = AgentId::derive("gone");
    let outcome = h
        .act(|key| ClientMessage::ClearRunaway {
            key,
            agent: gone,
            kind: RunawayKind::Leftover,
            pid,
            start,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::UnknownAgent);
}

#[tokio::test]
async fn in_gentle_mode_a_warning_doesnt_hold_turns() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    reading(&h, Pressure::Warning, HashMap::new()).await;

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    eventually("the message", || h.sent(session) == ["hi", "go on"]).await;
    assert_eq!(place(&h, agent), None);
}

#[tokio::test]
async fn start_now_sends_a_waiting_turn_ahead_of_the_line() {
    let mut h = Harness::new();
    mode(&mut h, MemoryMode::Firm).await;
    let (agent, session) = idle_claude(&mut h).await;
    reading(&h, Pressure::Critical, HashMap::new()).await;
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    eventually("its place in line", || place(&h, agent) == Some(1)).await;

    let outcome = h.act(|key| ClientMessage::StartNow { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the message", || h.sent(session) == ["hi", "go on"]).await;

    let again = h.act(|key| ClientMessage::StartNow { key, agent }).await;
    assert_eq!(reason(&again), "That agent isn't waiting for memory.");
}

#[tokio::test]
async fn only_a_process_put_down_to_the_agent_and_not_its_cli_may_be_stopped() {
    let mut h = Harness::new();
    let (agent, _session) = idle_claude(&mut h).await;
    let cli = Owned {
        pid: 4_000_000,
        start: 7,
        cli: true,
    };
    reading(&h, Pressure::Normal, HashMap::from([(agent, vec![cli])])).await;

    let stop = |pid, start| {
        move |key| ClientMessage::StopProcess {
            key,
            agent,
            pid,
            start,
        }
    };
    let unknown = h.act(stop(4_000_001, 7)).await;
    assert_eq!(reason(&unknown), "That process isn't one of this agent's.");
    let restarted = h.act(stop(cli.pid, 8)).await;
    assert_eq!(
        reason(&restarted),
        "That process isn't one of this agent's."
    );
    let its_cli = h.act(stop(cli.pid, cli.start)).await;
    assert_eq!(
        reason(&its_cli),
        "That's the agent's CLI. Stop the agent instead."
    );
}
