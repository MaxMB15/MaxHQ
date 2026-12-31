// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Stopping an agent whose container is too slow for its guest to answer:
//! what it runs is ended from outside, and it shows as stopped only then.

use maxhq_protocol::agents::{Actor, Limits};
use maxhq_protocol::model::{PauseReason, WorkspaceState};
use serde_json::json;

use super::restarts::{server, timeline_now, workspace};
use super::*;
use crate::session::outside::{OUTSIDE_AFTER, OUTSIDE_RETRY};

/// How an agent you stopped shows.
const BY_YOU: Activity = Activity::Paused {
    reason: PauseReason::ByYou,
};

/// Why a guest link drops when the container is out of memory.
const NO_PONG: &str = "the guest stopped answering pings";

impl Harness {
    /// An agent at work in the container, whose guest stopped answering.
    async fn busy_out_of_reach(&mut self) -> (AgentId, SessionId) {
        self.container(None);
        let (agent, session) = self.start_boxed_claude(Some("Run the tests")).await;
        let say = Say {
            agents: vec![self.reported(agent, Activity::Busy)],
            ..Say::default()
        };
        self.say_in(session, &say).await;
        self.fakes.places.down(workspace(), NO_PONG);
        eventually("the agent showing as down", || {
            matches!(self.agent(agent).link, AgentLink::Down { .. })
        })
        .await;
        (agent, session)
    }

    /// Stops `agent`, and checks that it doesn't pass for stopped yet.
    async fn stop_out_of_reach(&mut self, agent: AgentId) {
        let outcome = self
            .act(|key| ClientMessage::StopAgent { key, agent })
            .await;
        assert_eq!(outcome, ActionOutcome::Done);
        assert_eq!(self.activity(agent), Activity::NotAccessible);
        assert_eq!(self.agent(agent).link, AgentLink::Unknown);
    }

    /// Waits for `count` tries to end `session` from outside.
    async fn tried_outside(&self, session: SessionId, count: usize) {
        eventually("the end from outside", || {
            self.fakes.places.ended_outside() == vec![session; count]
        })
        .await;
    }
}

/// How many lines of `agent`'s timeline say `text`.
async fn told(h: &Harness, agent: AgentId, text: &str) -> usize {
    let items = timeline_now(h, agent).await;
    items.iter().filter(|item| is_notice(item, text)).count()
}

#[tokio::test]
async fn a_stop_its_guest_cant_hear_ends_the_agent_from_outside() {
    let mut h = Harness::on(server());
    let (agent, session) = h.busy_out_of_reach().await;
    h.stop_out_of_reach(agent).await;

    // The link gets a moment to come back first.
    tokio::time::sleep(QUIET).await;
    assert!(h.fakes.places.ended_outside().is_empty());

    h.clock.advance(OUTSIDE_AFTER);
    h.tried_outside(session, 1).await;
    eventually("the agent stopped", || h.activity(agent) == BY_YOU).await;
    assert_eq!(told(&h, agent, "isn't answering").await, 1);
    assert_eq!(told(&h, agent, "has ended").await, 1);

    let refused = h.send(agent, "go on").await;
    assert!(reason(&refused).contains("isn't reachable"), "{refused:?}");

    // Nothing starts it again once the container answers, and nothing
    // tries to end it twice.
    h.clock.advance(OUTSIDE_RETRY);
    h.fakes.places.up(workspace(), "box-1");
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.guest().sessions(), [session]);
    assert_eq!(h.fakes.places.ended_outside(), [session]);
    assert_eq!(h.activity(agent), BY_YOU);

    // A message still brings it back.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    eventually("a new CLI", || h.guest().sessions().len() == 2).await;
}

#[tokio::test]
async fn a_try_from_outside_that_fails_goes_again_and_says_so_once() {
    let mut h = Harness::on(server());
    let (agent, session) = h.busy_out_of_reach().await;
    h.fakes.places.fail_outside(Some("Incus didn't answer"));
    h.stop_out_of_reach(agent).await;

    h.clock.advance(OUTSIDE_AFTER);
    h.tried_outside(session, 1).await;
    for count in 2..4 {
        tokio::time::sleep(QUIET).await;
        assert_eq!(h.activity(agent), Activity::NotAccessible);
        h.clock.advance(OUTSIDE_RETRY);
        h.tried_outside(session, count).await;
    }
    tokio::time::sleep(QUIET).await;
    assert_eq!(told(&h, agent, "Incus didn't answer").await, 1);

    h.fakes.places.fail_outside(None);
    h.clock.advance(OUTSIDE_RETRY);
    eventually("the agent stopped", || h.activity(agent) == BY_YOU).await;
    assert_eq!(told(&h, agent, "has ended").await, 1);
}

#[tokio::test]
async fn a_stop_the_guest_drops_out_of_ends_the_agent_from_outside() {
    let mut h = Harness::on(server());
    h.container(None);
    let (agent, session) = h.start_boxed_claude(Some("Run the tests")).await;
    // The CLI takes its time to end, and then the link goes.
    h.guest().linger_on_stop();
    let outcome = h.act(|key| ClientMessage::StopAgent { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.fakes.places.down(workspace(), NO_PONG);
    eventually("the agent out of reach", || {
        h.activity(agent) == Activity::NotAccessible
    })
    .await;
    h.clock.advance(OUTSIDE_AFTER);
    h.tried_outside(session, 1).await;
    eventually("the agent stopped", || h.activity(agent) == BY_YOU).await;
}

#[tokio::test]
async fn a_stop_in_a_container_that_stopped_needs_nothing_from_outside() {
    let mut h = Harness::on(server());
    let (agent, _) = h.busy_out_of_reach().await;
    h.shown_as(WorkspaceState::Stopped);
    let outcome = h.act(|key| ClientMessage::StopAgent { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.activity(agent), BY_YOU, "nothing runs in there");
    h.clock.advance(OUTSIDE_AFTER);
    tokio::time::sleep(QUIET).await;
    assert!(h.fakes.places.ended_outside().is_empty());
}

#[tokio::test]
async fn an_agent_that_stops_another_hears_that_it_may_run_on() {
    let mut h = Harness::on(server());
    let (agent, session) = h.busy_out_of_reach().await;
    let (lead, theirs) = h.start_claude(Some("Wind it down")).await;
    h.grant(Actor::Agent { agent: lead }, Limits::default())
        .await;

    let stop = json!({"request_id": "s1", "agent": agent, "stop": true});
    let answer = h.call(theirs, lead, "s1", "interrupt_agent", stop).await;
    assert!(answer.unwrap().contains("may still be going"));
    let list = h.call(theirs, lead, "l1", "list_agents", json!({})).await;
    assert!(list.unwrap().contains(r#""state":"unreachable""#));

    h.clock.advance(OUTSIDE_AFTER);
    h.tried_outside(session, 1).await;
    eventually("the agent stopped", || h.activity(agent) == BY_YOU).await;
    let stop = json!({"request_id": "s2", "agent": agent, "stop": true});
    let answer = h.call(theirs, lead, "s2", "interrupt_agent", stop).await;
    assert_eq!(answer, Ok("Stopped.".to_owned()));
}
