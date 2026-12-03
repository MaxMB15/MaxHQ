// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The turns this device's lead agents started, for the usage calendar at
//! the top of Settings. The session manager keeps one row each time an
//! agent goes from waiting to working, and a client counts them in its own
//! days with [`ClientMessage::UsageDays`](maxhq_protocol::ClientMessage::UsageDays).
//! A row goes once it's older than the longest calendar.

use std::collections::HashSet;
use std::time::Duration;

use maxhq_protocol::ids::{AgentId, DeviceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::usage_days::{DayUsage, USAGE_DAYS_MAX};
use rusqlite::{params, Connection};
use tracing::warn;

use crate::db::Db;

/// The refusal for another device's turns.
const OTHER_DEVICE: &str = "This device counts only its own agents' turns.";

/// The refusal for more days than a calendar shows.
const TOO_MANY: &str = "That's more days than one request may count.";

/// The refusal for days that don't follow one another.
const OUT_OF_ORDER: &str = "The days must be in order, oldest first.";

/// How long a turn stays: the most days a client asks for, and one more
/// for the time zones ahead of this device's.
const KEPT: Duration = Duration::from_secs((USAGE_DAYS_MAX as u64 + 1) * 24 * 60 * 60);

/// Keeps a turn `agent` started `at`, and drops those older than [`KEPT`].
/// The same turn twice is kept once.
pub fn record(db: &Db, agent: AgentId, at: Timestamp) -> rusqlite::Result<()> {
    let conn = db.lock();
    conn.execute(
        "INSERT OR IGNORE INTO turns (at, agent) VALUES (?1, ?2)",
        params![at.0 as i64, agent.to_string()],
    )?;
    let kept = u64::try_from(KEPT.as_millis()).unwrap_or(u64::MAX);
    conn.execute(
        "DELETE FROM turns WHERE at < ?1",
        params![at.0.saturating_sub(kept) as i64],
    )?;
    Ok(())
}

/// The turns and agents in each day between `bounds`, which a caller
/// checked are in order. A turn on a bound is the later day's.
pub(crate) fn days(conn: &Connection, bounds: &[Timestamp]) -> rusqlite::Result<Vec<DayUsage>> {
    let (Some(first), Some(end)) = (bounds.first(), bounds.last()) else {
        return Ok(Vec::new());
    };
    let count = bounds.len() - 1;
    let mut days = vec![DayUsage::default(); count];
    let mut agents = vec![HashSet::new(); count];
    let mut query = conn.prepare("SELECT at, agent FROM turns WHERE at >= ?1 AND at < ?2")?;
    let rows = query.query_map(params![first.0 as i64, end.0 as i64], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    })?;
    for row in rows {
        let (at, agent) = row?;
        let at = u64::try_from(at).unwrap_or(0);
        // The last day that starts by then. One does, and the end comes
        // after it, so it's one of the days.
        let day = bounds.partition_point(|start| start.0 <= at) - 1;
        days[day].turns += 1;
        if agents[day].insert(agent) {
            days[day].agents += 1;
        }
    }
    Ok(days)
}

/// Answers a count of `device`'s turns, which must be this one's.
pub async fn answer(
    db: Db,
    me: DeviceId,
    device: DeviceId,
    bounds: Vec<Timestamp>,
) -> ActionOutcome {
    let refused = if device != me {
        Some(OTHER_DEVICE)
    } else if bounds.len() > USAGE_DAYS_MAX + 1 {
        Some(TOO_MANY)
    } else if !bounds.is_sorted_by(|day, next| day < next) {
        Some(OUT_OF_ORDER)
    } else {
        None
    };
    if let Some(reason) = refused {
        return ActionOutcome::Refused {
            reason: reason.to_owned(),
        };
    }
    match tokio::task::spawn_blocking(move || days(&db.lock(), &bounds)).await {
        Ok(Ok(days)) => ActionOutcome::UsageDays { days },
        Ok(Err(err)) => {
            warn!(%err, "couldn't count the turns for the usage calendar");
            ActionOutcome::Refused {
                reason: format!("This device couldn't count its turns: {err}"),
            }
        }
        Err(err) => {
            warn!(%err, "counting the turns ended early");
            ActionOutcome::Refused {
                reason: "maxd couldn't finish that. Its log says why.".to_owned(),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: u64 = 60 * 60 * 1000;
    const DAY: u64 = 24 * HOUR;
    /// 2026-12-01T00:00:00Z.
    const DEC_1: u64 = 1_796_083_200_000;

    fn me() -> DeviceId {
        DeviceId::derive("devbox")
    }

    /// A database with each agent's turns at the times given.
    fn turns(agents: &[(&str, &[u64])]) -> Db {
        let db = Db::open_in_memory().unwrap();
        for (agent, times) in agents {
            for at in *times {
                record(&db, AgentId::derive(agent), Timestamp(*at)).unwrap();
            }
        }
        db
    }

    /// The midnights of `count` days from December 1st in a zone `offset`
    /// hours ahead of UTC, and the end of the last.
    fn midnights(offset: i64, count: u64) -> Vec<Timestamp> {
        (0..=count)
            .map(|day| {
                let at = DEC_1 as i64 + (day * DAY) as i64 - offset * HOUR as i64;
                Timestamp(at as u64)
            })
            .collect()
    }

    fn day(turns: u32, agents: u32) -> DayUsage {
        DayUsage { turns, agents }
    }

    async fn ask(db: &Db, bounds: Vec<Timestamp>) -> ActionOutcome {
        answer(db.clone(), me(), me(), bounds).await
    }

    #[tokio::test]
    async fn turns_fall_in_the_days_of_the_asking_zone() {
        // Dec 1 at 10:00 and 23:30 UTC, and Dec 2 at 01:00 UTC.
        let late = DEC_1 + 23 * HOUR + HOUR / 2;
        let db = turns(&[
            ("a", &[DEC_1 + 10 * HOUR, late]),
            ("b", &[late, DEC_1 + DAY + HOUR]),
        ]);

        // In UTC the late turns are Dec 1's, with both agents.
        assert_eq!(
            ask(&db, midnights(0, 3)).await,
            ActionOutcome::UsageDays {
                days: vec![day(3, 2), day(1, 1), day(0, 0)],
            }
        );
        // Two hours ahead, 23:30 UTC is 01:30 on Dec 2.
        assert_eq!(
            ask(&db, midnights(2, 3)).await,
            ActionOutcome::UsageDays {
                days: vec![day(1, 1), day(3, 2), day(0, 0)],
            }
        );
        // Five hours behind, 01:00 UTC on Dec 2 is still Dec 1, and the
        // 10:00 turn is 05:00 the same day.
        assert_eq!(
            ask(&db, midnights(-5, 3)).await,
            ActionOutcome::UsageDays {
                days: vec![day(4, 2), day(0, 0), day(0, 0)],
            }
        );
        // Five and a half ahead, 23:30 UTC is 05:00 on Dec 2.
        let india: Vec<Timestamp> = midnights(0, 2)
            .into_iter()
            .map(|at| Timestamp(at.0 - 5 * HOUR - HOUR / 2))
            .collect();
        assert_eq!(
            ask(&db, india).await,
            ActionOutcome::UsageDays {
                days: vec![day(1, 1), day(3, 2)],
            }
        );
    }

    #[tokio::test]
    async fn a_turn_on_a_midnight_is_the_new_days_and_one_past_the_end_counts_nowhere() {
        let db = turns(&[("a", &[DEC_1 + DAY, DEC_1 + 2 * DAY])]);
        assert_eq!(
            ask(&db, midnights(0, 2)).await,
            ActionOutcome::UsageDays {
                days: vec![day(0, 0), day(1, 1)],
            }
        );
        // A day that's 23 hours long, as when the clocks go forward, so
        // the next one starts an hour sooner.
        let short = vec![
            Timestamp(DEC_1),
            Timestamp(DEC_1 + DAY - HOUR),
            Timestamp(DEC_1 + 2 * DAY - HOUR),
        ];
        assert_eq!(
            ask(&db, short).await,
            ActionOutcome::UsageDays {
                days: vec![day(0, 0), day(1, 1)],
            }
        );
    }

    #[tokio::test]
    async fn the_same_turn_twice_counts_once_and_old_turns_go() {
        let old = DEC_1 - KEPT.as_millis() as u64 - 1;
        let db = turns(&[("a", &[old, DEC_1, DEC_1])]);
        let year = vec![Timestamp(0), Timestamp(DEC_1 + DAY)];
        assert_eq!(
            ask(&db, year).await,
            ActionOutcome::UsageDays {
                days: vec![day(1, 1)]
            }
        );
    }

    #[tokio::test]
    async fn asking_for_nothing_counts_nothing() {
        let db = turns(&[("a", &[DEC_1])]);
        for bounds in [Vec::new(), vec![Timestamp(DEC_1)]] {
            assert_eq!(
                ask(&db, bounds).await,
                ActionOutcome::UsageDays { days: Vec::new() }
            );
        }
    }

    #[tokio::test]
    async fn another_devices_turns_too_many_days_and_days_out_of_order_are_refused() {
        let db = turns(&[]);
        let refused = |reason: &str| ActionOutcome::Refused {
            reason: reason.to_owned(),
        };
        assert_eq!(
            answer(db.clone(), me(), DeviceId::derive("other"), midnights(0, 1)).await,
            refused(OTHER_DEVICE)
        );
        assert_eq!(
            ask(&db, midnights(0, USAGE_DAYS_MAX as u64 + 1)).await,
            refused(TOO_MANY)
        );
        assert!(matches!(
            ask(&db, midnights(0, USAGE_DAYS_MAX as u64)).await,
            ActionOutcome::UsageDays { days } if days.len() == USAGE_DAYS_MAX
        ));
        let mut backwards = midnights(0, 2);
        backwards.reverse();
        assert_eq!(ask(&db, backwards).await, refused(OUT_OF_ORDER));
        let twice = vec![Timestamp(DEC_1), Timestamp(DEC_1)];
        assert_eq!(ask(&db, twice).await, refused(OUT_OF_ORDER));
    }
}
