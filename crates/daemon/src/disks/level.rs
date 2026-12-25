// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How short of room a disk is, and when to say so again.

use maxhq_os::disk::Room;
use maxhq_protocol::disks::DiskLevel;
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};

const GB: u64 = 1_000_000_000;

/// The least room before a level begins: `bytes`, or `percent` of a disk so
/// small that it never had that much to spare. A percentage alone would
/// call a large disk with a hundred gigabytes left short.
#[derive(Clone, Copy)]
struct Limit {
    bytes: u64,
    percent: u64,
}

/// One clean build of a large project writes 10 to 15 GB, and an update of
/// macOS or Xcode unpacks about as much. With less than this the next one
/// may not fit.
const LOW: Limit = Limit {
    bytes: 20 * GB,
    percent: 10,
};

/// A build that runs, a container's image or an install of packages takes a
/// few gigabytes in minutes. With less than this they fail while you read
/// the notice, and then so do an agent's own writes and `maxd`'s database.
const FULL: Limit = Limit {
    bytes: 5 * GB,
    percent: 3,
};

impl Limit {
    fn of(self, total: u64) -> u64 {
        self.bytes.min(total / 100 * self.percent)
    }

    /// Whether a disk is under it. One that `was` stays so until it has a
    /// quarter more than the limit, so a build that writes and clears a few
    /// gigabytes around it doesn't go back and forth.
    fn holds(self, room: Room, was: bool) -> bool {
        let limit = self.of(room.total);
        room.free < if was { limit + limit / 4 } else { limit }
    }
}

/// How short a disk with `room` is, that was at `was` before.
pub(super) fn level(room: Room, was: Option<DiskLevel>) -> Option<DiskLevel> {
    if FULL.holds(room, was == Some(DiskLevel::Full)) {
        Some(DiskLevel::Full)
    } else if LOW.holds(room, was.is_some()) {
        Some(DiskLevel::Low)
    } else {
        None
    }
}

/// How long an alert counts, in milliseconds. A disk that has room again
/// and runs short of it within this shows so without another alert, as
/// when a build fills it every few hours.
pub(super) const QUIET: u64 = 24 * 60 * 60 * 1000;

/// What's kept of a disk that runs short, or did lately.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct State {
    /// How short it is now.
    pub(super) level: Option<DiskLevel>,
    /// When its last alert for each level was.
    pub(super) low_at: Option<Timestamp>,
    pub(super) full_at: Option<Timestamp>,
}

/// What a look at a disk changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Moved {
    /// Nothing.
    Not,
    /// Its level is another one, and you hear of it.
    Alerts,
    /// Its level is another one, and only what's shown changes.
    Quietly,
}

impl State {
    /// Takes in the disk's `room` at `now`.
    pub(super) fn take(&mut self, room: Room, now: Timestamp) -> Moved {
        self.settle(level(room, self.level), now)
    }

    /// Takes in how short the disk is now, or that it isn't.
    pub(super) fn settle(&mut self, next: Option<DiskLevel>, now: Timestamp) -> Moved {
        let was = std::mem::replace(&mut self.level, next);
        if was == next {
            return Moved::Not;
        }
        let lately =
            |at: Option<Timestamp>| at.is_some_and(|at| now.0.saturating_sub(at.0) < QUIET);
        // One that got better is no news, and neither is what you heard
        // today. Hearing it's nearly full says that it's low too.
        let heard = match next {
            None => true,
            Some(DiskLevel::Low) => was.is_some() || lately(self.low_at) || lately(self.full_at),
            Some(DiskLevel::Full) => lately(self.full_at),
        };
        if heard {
            return Moved::Quietly;
        }
        match next {
            Some(DiskLevel::Full) => self.full_at = Some(now),
            _ => self.low_at = Some(now),
        }
        Moved::Alerts
    }

    /// When the alert for its level now was, or the one for a worse level
    /// that stood for it.
    pub(super) fn alerted_at(&self) -> Timestamp {
        let at = match self.level {
            Some(DiskLevel::Full) => self.full_at,
            _ => self.low_at.max(self.full_at),
        };
        at.unwrap_or(Timestamp(0))
    }

    /// Whether there's nothing left worth keeping at `now`.
    pub(super) fn over(&self, now: Timestamp) -> bool {
        let old = |at: Option<Timestamp>| at.is_none_or(|at| now.0.saturating_sub(at.0) >= QUIET);
        self.level.is_none() && old(self.low_at) && old(self.full_at)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: u64 = 60 * 60 * 1000;

    /// A disk of 500 GB with this many gigabytes free.
    fn free(gb: u64) -> Room {
        Room {
            free: gb * GB,
            total: 500 * GB,
        }
    }

    #[test]
    fn the_absolute_limit_counts_on_a_large_disk_and_the_share_on_a_small_one() {
        use DiskLevel::{Full, Low};
        let at = |free_mb: u64, total_gb: u64| {
            let room = Room {
                free: free_mb * 1_000_000,
                total: total_gb * GB,
            };
            level(room, None)
        };
        // 20 GB and 5 GB, not 10 and 3 percent, which would be 200 and 60.
        assert_eq!(at(150_000, 2_000), None);
        assert_eq!(at(20_000, 2_000), None);
        assert_eq!(at(19_999, 2_000), Some(Low));
        assert_eq!(at(5_000, 2_000), Some(Low));
        assert_eq!(at(4_999, 2_000), Some(Full));
        // A server of 40 GB never had 20 to spare.
        assert_eq!(at(12_000, 40), None);
        assert_eq!(at(3_999, 40), Some(Low));
        assert_eq!(at(1_199, 40), Some(Full));
        // One that doesn't say how large it is has no share to be under.
        assert_eq!(at(0, 0), None);
    }

    #[test]
    fn a_level_ends_only_once_a_quarter_more_is_free() {
        use DiskLevel::{Full, Low};
        let mut was = None;
        for (gb, now) in [
            (21, None),
            (19, Some(Low)),
            (21, Some(Low)),
            (24, Some(Low)),
            (25, None),
            (21, None),
            (4, Some(Full)),
            (6, Some(Full)),
            (7, Some(Low)),
            (5, Some(Low)),
            (4, Some(Full)),
            (30, None),
        ] {
            was = level(free(gb), was);
            assert_eq!(was, now, "{gb} GB");
        }
    }

    #[test]
    fn each_level_alerts_once_and_a_disk_that_goes_up_and_down_stays_quiet() {
        let mut state = State::default();
        let mut look = |gb, hours| state.take(free(gb), Timestamp(hours * HOUR));
        assert_eq!(look(100, 1), Moved::Not);
        assert_eq!(look(19, 2), Moved::Alerts);
        assert_eq!(look(18, 3), Moved::Not);
        assert_eq!(look(4, 4), Moved::Alerts);
        assert_eq!(look(3, 5), Moved::Not);
        // Better, and then each level again within the day.
        assert_eq!(look(10, 6), Moved::Quietly);
        assert_eq!(look(100, 7), Moved::Quietly);
        assert_eq!(look(15, 8), Moved::Quietly);
        assert_eq!(look(4, 9), Moved::Quietly);
        assert_eq!(look(100, 10), Moved::Quietly);
        // A day on, it's news again.
        assert_eq!(look(15, 29), Moved::Alerts);
        assert_eq!(state.alerted_at(), Timestamp(29 * HOUR));
        assert!(!state.over(Timestamp(60 * HOUR)), "it's low");
        assert_eq!(state.take(free(100), Timestamp(30 * HOUR)), Moved::Quietly);
        assert!(!state.over(Timestamp(31 * HOUR)), "it alerted today");
        assert!(state.over(Timestamp(60 * HOUR)));
    }

    #[test]
    fn one_that_starts_nearly_full_says_only_that() {
        let mut state = State::default();
        assert_eq!(state.take(free(2), Timestamp(HOUR)), Moved::Alerts);
        assert_eq!(state.take(free(15), Timestamp(2 * HOUR)), Moved::Quietly);
        // The alert it had stands for the lower level too, so a client
        // doesn't take it for a new one.
        assert_eq!(state.alerted_at(), Timestamp(HOUR));
    }
}
