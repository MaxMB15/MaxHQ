// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How often the watcher reads a repository's PRs: on GitHub a
//! PR whose agent worked in the last half hour every 2 minutes, a quiet
//! one every 5, the open list every 2. GitHub's `X-Poll-Interval` raises
//! the floor, a low rate limit doubles every wait, and the last 500
//! requests are never spent. Another forge's source names its own cadence
//! and reserve in its [`Budget`].

use std::time::Duration;

use maxhq_protocol::model::Agent;
use maxhq_protocol::time::Timestamp;

/// How often a repository's open list is read.
pub const LIST_EVERY: Duration = Duration::from_secs(2 * 60);
/// How often an open PR whose agent is active is read.
pub const ACTIVE_EVERY: Duration = Duration::from_secs(2 * 60);
/// How often a quiet open PR is read.
pub const QUIET_EVERY: Duration = Duration::from_secs(5 * 60);
/// How long after its agent's last activity a PR turns quiet.
pub const QUIET_AFTER: Duration = Duration::from_secs(30 * 60);
/// The soonest a due mark runs a repository again after its last read.
pub const DUE_FLOOR: Duration = Duration::from_secs(15);
/// How long a settled agent's PRs are still watched.
pub const SETTLED_FOR: Duration = Duration::from_secs(24 * 60 * 60);
/// The requests never spent, so the rest of the device keeps some.
pub const RESERVE: u32 = 500;
/// The wait while only the reserve is left and GitHub didn't say when it
/// resets.
const RESERVE_WAIT: Duration = Duration::from_secs(15 * 60);

/// What a forge said about the rate limit and polling on its last reply,
/// and how often it's read.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Budget {
    /// `X-Poll-Interval`, or how long a forge asked to wait.
    pub poll_after: Option<Duration>,
    /// Requests left in this window.
    pub remaining: Option<u32>,
    /// Requests in a whole window.
    pub limit: Option<u32>,
    /// How long until the window resets.
    pub resets_in: Option<Duration>,
    /// The requests never spent, or [`RESERVE`].
    pub reserve: Option<u32>,
    /// How often this forge is read, or GitHub's cadence.
    pub cadence: Option<Cadence>,
}

/// How often a forge's open lists and PRs are read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cadence {
    /// A repository's open list.
    pub list: Duration,
    /// A PR whose agent worked in the last half hour.
    pub active: Duration,
    /// A quiet PR.
    pub quiet: Duration,
}

impl Default for Cadence {
    /// GitHub's.
    fn default() -> Self {
        Self {
            list: LIST_EVERY,
            active: ACTIVE_EVERY,
            quiet: QUIET_EVERY,
        }
    }
}

/// How often a repository's open list is read, by its forge's cadence.
pub fn list_every(budget: Budget) -> Duration {
    budget.cadence.unwrap_or_default().list
}

/// Whether a lead agent's PRs are watched: it isn't settled, or settled
/// less than [`SETTLED_FOR`] ago.
pub fn watched(agent: &Agent, now: Timestamp) -> bool {
    agent.parent.is_none()
        && agent
            .inbox
            .settled
            .as_ref()
            .is_none_or(|settled| now.0.saturating_sub(settled.at.0) < millis(SETTLED_FOR))
}

/// How often an open PR is read, by when its agent was last active.
pub fn pull_every(last_activity: Timestamp, now: Timestamp) -> Duration {
    pull_every_in(last_activity, now, Budget::default())
}

/// How often an open PR is read, by when its agent was last active and its
/// forge's cadence.
pub fn pull_every_in(last_activity: Timestamp, now: Timestamp, budget: Budget) -> Duration {
    let cadence = budget.cadence.unwrap_or_default();
    if now.0.saturating_sub(last_activity.0) < millis(QUIET_AFTER) {
        cadence.active
    } else {
        cadence.quiet
    }
}

/// `every`, stretched by what GitHub said.
pub fn stretch(every: Duration, budget: Budget) -> Duration {
    let every = every.max(budget.poll_after.unwrap_or_default());
    let reserve = budget.reserve.unwrap_or(RESERVE);
    match (budget.remaining, budget.limit) {
        (Some(remaining), _) if remaining <= reserve => {
            every.max(budget.resets_in.unwrap_or(RESERVE_WAIT))
        }
        (Some(remaining), Some(limit)) if u64::from(remaining) * 10 < u64::from(limit) => every * 2,
        _ => every,
    }
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: u64 = 60_000;

    #[test]
    fn a_pr_turns_quiet_half_an_hour_after_its_agent() {
        let now = Timestamp(100 * MIN);
        assert_eq!(pull_every(Timestamp(80 * MIN), now), ACTIVE_EVERY);
        assert_eq!(pull_every(Timestamp(70 * MIN), now), QUIET_EVERY);
    }

    #[test]
    fn github_stretches_the_wait() {
        let every = Duration::from_secs(120);
        let budget = |remaining, poll_after| Budget {
            poll_after,
            remaining,
            limit: Some(10_000),
            resets_in: Some(Duration::from_secs(1800)),
            ..Budget::default()
        };
        assert_eq!(stretch(every, Budget::default()), every);
        assert_eq!(
            stretch(every, budget(Some(4000), Some(Duration::from_secs(300)))),
            Duration::from_secs(300)
        );
        assert_eq!(stretch(every, budget(Some(900), None)), every * 2);
        assert_eq!(
            stretch(every, budget(Some(500), None)),
            Duration::from_secs(1800)
        );
    }

    #[test]
    fn a_forge_reads_at_its_own_cadence_and_keeps_its_own_reserve() {
        let now = Timestamp(100 * MIN);
        let budget = Budget {
            remaining: Some(900),
            limit: Some(5_000),
            resets_in: Some(Duration::from_secs(600)),
            reserve: Some(1_000),
            cadence: Some(Cadence {
                list: Duration::from_secs(180),
                active: Duration::from_secs(120),
                quiet: Duration::from_secs(600),
            }),
            ..Budget::default()
        };
        assert_eq!(list_every(budget), Duration::from_secs(180));
        assert_eq!(list_every(Budget::default()), LIST_EVERY);
        assert_eq!(
            pull_every_in(Timestamp(70 * MIN), now, budget),
            Duration::from_secs(600)
        );
        assert_eq!(
            stretch(Duration::from_secs(120), budget),
            Duration::from_secs(600)
        );
    }
}
