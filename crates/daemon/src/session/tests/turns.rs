// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The turns the usage calendar counts: one each time a lead agent goes
//! from waiting to working, and none for the first report of a run.

use maxhq_protocol::usage_days::DayUsage;

use super::*;

impl Harness {
    /// Waits until the manager answered a client: it hears agents move
    /// only once it runs.
    async fn listening(&mut self) {
        let nobody = AgentId::generate();
        let outcome = self
            .act(|key| ClientMessage::Interrupt { key, agent: nobody })
            .await;
        assert_eq!(outcome, ActionOutcome::UnknownAgent);
    }

    /// The outside agent reports doing `activity`.
    fn doing(&self, agent: AgentId, activity: Activity) {
        self.hub.apply([Change::Upsert {
            value: Entity::Agent(self.reported(agent, activity)),
        }]);
    }

    /// The turns counted so far, and by how many agents.
    fn turns(&self) -> DayUsage {
        let all = [Timestamp(0), Timestamp(i64::MAX as u64)];
        let days = crate::turns::days(&self.db.lock(), &all).expect("the turns can be read");
        days[0]
    }
}

fn counted(turns: u32, agents: u32) -> DayUsage {
    DayUsage { turns, agents }
}

#[tokio::test]
async fn a_turn_counts_when_an_agent_goes_from_waiting_to_working() {
    let mut h = Harness::new();
    h.listening().await;
    let agent = h.outside("s1", Activity::Idle);
    h.doing(agent, Activity::Busy);
    eventually("the turn counted", || h.turns() == counted(1, 1)).await;

    // Asking you and going on is the same turn, and so is a sub-agent's.
    let asks = Activity::NeedsInput {
        attention: AttentionId::generate(),
    };
    for activity in [asks, Activity::Busy, Activity::BusyInSubagents] {
        h.doing(agent, activity);
    }
    h.doing(agent, Activity::Idle);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.turns(), counted(1, 1));

    // The next message is a new turn, as is one from another agent. A
    // turn is kept by when it started, so the clock moves on first.
    h.clock.advance(Duration::from_secs(60));
    h.doing(agent, Activity::Busy);
    let other = h.outside("s2", Activity::Starting);
    h.doing(other, Activity::Busy);
    eventually("both turns counted", || h.turns() == counted(3, 2)).await;

    // An agent seen busy for the first time after a restart may be in the
    // turn the run before counted.
    h.restart().await;
    h.listening().await;
    h.outside("s1", Activity::Busy);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.turns(), counted(3, 2));
}
