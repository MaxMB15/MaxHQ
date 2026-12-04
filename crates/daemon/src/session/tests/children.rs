// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A lead whose turn ended waits on the agents it started through MaxHQ
//! with wake on, until each has replied, and Stop ends that wait.

use maxhq_protocol::agents::{Actor, Limits};
use maxhq_protocol::processes::AgentWait;
use serde_json::json;

use super::*;

/// Waiting on `count` agents.
fn agents(count: u32) -> Activity {
    Activity::Waiting {
        on: AgentWait::Agents { count },
    }
}

/// Whether `activity` shows the turn as over, with nothing to wait on.
fn done(activity: &Activity) -> bool {
    matches!(
        activity,
        Activity::Idle | Activity::IdleCacheWarm { .. } | Activity::DoneUnread
    )
}

impl Harness {
    /// The lead reports `activity`, whatever it shows for it.
    async fn reports(&self, session: SessionId, agent: AgentId, activity: Activity) {
        let say = Say {
            agents: vec![self.reported(agent, activity)],
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// What the lead's CLI was sent that starts with `[MaxHQ]`.
    fn woken(&self, session: SessionId) -> usize {
        self.sent(session)
            .into_iter()
            .filter(|sent| sent.starts_with("[MaxHQ]"))
            .count()
    }
}

#[tokio::test]
async fn a_lead_waits_on_the_agents_it_started_until_each_replied() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, lead, Activity::Idle).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;
    let (one, first) = h.start_child(session, lead, "s1", json!({})).await;
    h.moves(first, one, Activity::Busy).await;
    eventually("the lead to wait", || h.activity(lead) == agents(1)).await;
    let (two, second) = h.start_child(session, lead, "s2", json!({})).await;
    h.moves(second, two, Activity::Busy).await;
    eventually("the lead to wait on both", || h.activity(lead) == agents(2)).await;

    // One replies, and the lead waits on the other.
    h.moves(second, two, Activity::Idle).await;
    eventually("the first reply", || h.woken(session) == 1).await;
    eventually("one left", || h.activity(lead) == agents(1)).await;

    // The last replies: the lead waits a moment for the turn it starts.
    h.moves(first, one, Activity::Idle).await;
    eventually("the second reply", || h.woken(session) == 2).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.activity(lead), agents(1));
    h.reports(session, lead, Activity::Busy).await;
    eventually("its turn", || h.activity(lead) == Activity::Busy).await;
    h.reports(session, lead, Activity::Idle).await;
    eventually("done", || done(&h.activity(lead))).await;
}

#[tokio::test]
async fn the_wait_for_a_replys_turn_runs_out() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, lead, Activity::Idle).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;
    let (child, holder) = h.start_child(session, lead, "s1", json!({})).await;
    h.moves(holder, child, Activity::Busy).await;
    eventually("the lead to wait", || h.activity(lead) == agents(1)).await;
    h.moves(holder, child, Activity::Idle).await;
    eventually("the reply", || h.woken(session) == 1).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.activity(lead), agents(1));
    h.clock.advance(Duration::from_secs(15));
    eventually("done", || done(&h.activity(lead))).await;
}

#[tokio::test]
async fn an_agent_started_without_wake_isnt_waited_on() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, lead, Activity::Idle).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;
    let (child, holder) = h
        .start_child(session, lead, "s1", json!({"wake": false}))
        .await;
    h.moves(holder, child, Activity::Busy).await;
    tokio::time::sleep(QUIET).await;
    assert!(done(&h.activity(lead)), "{:?}", h.activity(lead));
}

#[tokio::test]
async fn stop_ends_the_wait_until_the_leads_next_turn() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Plan it")).await;
    h.moves(session, lead, Activity::Idle).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;
    let (child, holder) = h.start_child(session, lead, "s1", json!({})).await;
    h.moves(holder, child, Activity::Busy).await;
    eventually("the lead to wait", || h.activity(lead) == agents(1)).await;

    let outcome = h
        .act(|key| ClientMessage::Interrupt { key, agent: lead })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the wait to end", || done(&h.activity(lead))).await;
    // Its child's moves and replies don't bring the wait back.
    h.moves(holder, child, Activity::Idle).await;
    h.moves(holder, child, Activity::Busy).await;
    tokio::time::sleep(QUIET).await;
    assert!(done(&h.activity(lead)), "{:?}", h.activity(lead));

    // A turn of its own does.
    h.reports(session, lead, Activity::Busy).await;
    eventually("its turn", || h.activity(lead) == Activity::Busy).await;
    h.reports(session, lead, Activity::Idle).await;
    eventually("the wait again", || h.activity(lead) == agents(1)).await;
}
