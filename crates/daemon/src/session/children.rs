// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent whose turn ended waits on the agents it started through
//! MaxHQ with wake on, until each has replied: while one works, asks or
//! starts, and a moment after its reply goes, for the turn the reply
//! starts. It waits on a command you ran the same way, when it said so (see
//! [`super::commands`]). Stopping the agent ends the wait until its next
//! turn.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use maxhq_core::agents::{self as rules, Turn};
use maxhq_protocol::agents::Actor;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::model::{Activity, Agent};
use maxhq_protocol::processes::AgentWait;

use super::Manager;

/// How long a lead waits after a reply went to it, for the turn the reply
/// starts.
const LINGER: Duration = Duration::from_secs(15);

/// The leads waiting on a reply's turn, and the leads you stopped.
#[derive(Debug, Default)]
pub(super) struct Children {
    /// The leads a reply went to, until when they wait for the turn it
    /// starts, and what they show they wait on.
    replied: HashMap<AgentId, (Instant, AgentWait)>,
    /// The leads you stopped, which wait on none of their agents until
    /// their next turn.
    stopped: HashSet<AgentId>,
}

impl Children {
    /// When a lead's wait for a reply's turn ends.
    pub(super) fn deadline(&self) -> Option<Instant> {
        self.replied.values().map(|(until, _)| *until).min()
    }
}

/// Whether a turn of the agent's own runs.
fn runs(activity: &Activity) -> bool {
    matches!(
        activity,
        Activity::Busy | Activity::BusyInSubagents | Activity::NeedsInput { .. }
    )
}

impl Manager {
    /// How many agents `lead` started with wake on still work, ask or
    /// start.
    fn children_at_work(&self, lead: AgentId) -> u32 {
        let by = Actor::Agent { agent: lead };
        let count = self
            .held
            .values()
            .filter(|held| {
                held.origin
                    .is_some_and(|origin| origin.wake && origin.by == by)
            })
            .filter(|held| {
                matches!(
                    self.turn_of(held.agent.id),
                    Turn::Working | Turn::NeedsInput
                )
            })
            .count();
        u32::try_from(count).unwrap_or(u32::MAX)
    }

    /// Shows the lead Waiting on the agents it started, or a command of
    /// yours, while its own turn is over and they haven't all replied.
    pub(super) fn wait_on_children(&self, lead: AgentId, agent: &mut Agent) {
        if self.children.stopped.contains(&lead) {
            return;
        }
        let working = self.children_at_work(lead);
        let idle = matches!(
            agent.activity,
            Activity::Idle | Activity::IdleCacheWarm { .. }
        );
        if working == 0 {
            let replied = (self.children.replied.get(&lead))
                .filter(|(until, _)| *until > self.clock.now())
                .map(|(_, on)| on.clone());
            let on = self.awaited_command(lead).or(replied);
            if let Some(on) = on.filter(|_| idle) {
                agent.activity = Activity::Waiting { on };
            }
            return;
        }
        let count = match &agent.activity {
            _ if idle => working,
            // Its own sub-agents count with them.
            Activity::Waiting {
                on: AgentWait::Agents { count },
            } => count.saturating_add(working),
            Activity::Waiting { .. } => working,
            _ => return,
        };
        agent.activity = Activity::Waiting {
            on: AgentWait::Agents { count },
        };
    }

    /// Hears that an agent moved: the lead that started it waits on it
    /// while it works, and the lead you stopped waits again once a turn
    /// of its own runs.
    pub(super) fn child_moved(&mut self, agent: AgentId, from: Option<&Activity>, to: &Activity) {
        let parent = self
            .held
            .get(&agent)
            .and_then(|held| held.origin)
            .filter(|origin| origin.wake)
            .and_then(|origin| match origin.by {
                Actor::Agent { agent } => Some(agent),
                Actor::Key { .. } | Actor::Task { .. } => None,
            });
        let Some(parent) = parent.filter(|parent| self.held.contains_key(parent)) else {
            return;
        };
        if from.map(rules::turn) != Some(rules::turn(to)) {
            self.publish(parent);
        }
    }

    /// Notes that a reply went to `lead`, which waits for the turn it
    /// starts, and shows until then that it waits on `on`.
    pub(super) fn reply_sent(&mut self, lead: AgentId, on: AgentWait) {
        let until = self.clock.now() + LINGER;
        self.children.replied.insert(lead, (until, on));
    }

    /// Notes that you stopped `lead`, which ends what it waits on.
    pub(super) fn children_stopped(&mut self, lead: AgentId) {
        self.children.replied.remove(&lead);
        if self.children.stopped.insert(lead) {
            self.publish(lead);
        }
    }

    /// Hears what a lead's driver reports: a turn of its own that starts
    /// ends the wait for a reply's turn, and a stop.
    pub(super) fn lead_reported(&mut self, lead: AgentId, was: &Activity, now: &Activity) {
        if runs(now) && !runs(was) {
            self.children.replied.remove(&lead);
            self.children.stopped.remove(&lead);
        }
    }

    /// Shows the leads whose wait for a reply's turn ran out.
    pub(super) fn replies_due(&mut self) {
        let now = self.clock.now();
        let due: Vec<AgentId> = self
            .children
            .replied
            .iter()
            .filter(|(_, (until, _))| *until <= now)
            .map(|(lead, _)| *lead)
            .collect();
        for lead in due {
            self.children.replied.remove(&lead);
            self.publish(lead);
        }
    }
}
