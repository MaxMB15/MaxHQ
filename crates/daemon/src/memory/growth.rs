// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Spots a process whose memory keeps growing while it has nothing to do,
//! which is how a leak looks from outside.

use std::collections::{HashMap, VecDeque};

/// How many idle measures in a row a process must keep growing over: half
/// an hour at one a minute.
pub const WINDOW: usize = 30;

/// The least growth over [`WINDOW`] worth a warning, in bytes.
pub const MIN_GROWTH: u64 = 32 << 20;

/// A process: its pid and when it started, so a reused pid starts over.
pub type Key = (u32, u64);

/// One process in one round of measures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    /// Which process.
    pub key: Key,
    /// What it holds, in bytes.
    pub bytes: u64,
    /// Whether whatever it works for had nothing to do.
    pub idle: bool,
}

/// A process that kept growing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Grew {
    /// Which process.
    pub key: Key,
    /// What it held at the start of the window, in bytes.
    pub from: u64,
    /// What it holds now, in bytes.
    pub to: u64,
}

/// Each process's recent idle measures.
#[derive(Debug, Default)]
pub struct Growth {
    idle: HashMap<Key, VecDeque<u64>>,
}

impl Growth {
    /// Takes one round of measures and gives each process that grew by at
    /// least [`MIN_GROWTH`] across the last [`WINDOW`] idle measures, rising
    /// all the way, so one spike or one step doesn't count. A busy measure
    /// starts a process over, as
    /// does a warning, so the next one needs a fresh window. Processes not
    /// in the round are forgotten.
    pub fn observe(&mut self, round: &[Reading]) -> Vec<Grew> {
        self.idle
            .retain(|key, _| round.iter().any(|reading| reading.key == *key));
        let mut grew = Vec::new();
        for reading in round {
            let window = self.idle.entry(reading.key).or_default();
            if !reading.idle {
                window.clear();
                continue;
            }
            if window.len() == WINDOW {
                window.pop_front();
            }
            window.push_back(reading.bytes);
            if let Some((from, to)) = kept_growing(window) {
                grew.push(Grew {
                    key: reading.key,
                    from,
                    to,
                });
                window.clear();
            }
        }
        grew
    }

    /// How many processes it follows.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.idle.len()
    }
}

/// How many parts a window is cut into. Each part must sit wholly above
/// the one before, so a single step up, like a cache filling once, isn't
/// taken for a leak.
const PARTS: usize = 3;

/// The first and last of a full `window` that kept growing.
fn kept_growing(window: &VecDeque<u64>) -> Option<(u64, u64)> {
    if window.len() < WINDOW {
        return None;
    }
    let (first, last) = (*window.front()?, *window.back()?);
    let part = WINDOW / PARTS;
    let rose = (1..PARTS).all(|i| {
        let before = window.iter().skip((i - 1) * part).take(part).max();
        let after = window.iter().skip(i * part).take(part).min();
        matches!((before, after), (Some(before), Some(after)) if after > before)
    });
    (rose && last.saturating_sub(first) >= MIN_GROWTH).then_some((first, last))
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1 << 20;

    fn idle(key: Key, bytes: u64) -> Reading {
        Reading {
            key,
            bytes,
            idle: true,
        }
    }

    #[test]
    fn steady_idle_growth_is_reported_once_per_window() {
        let mut growth = Growth::default();
        let key = (10, 1);
        let mut reports = Vec::new();
        for i in 0..(2 * WINDOW as u64) {
            reports.extend(growth.observe(&[idle(key, 100 * MIB + i * 2 * MIB)]));
        }
        assert_eq!(
            reports,
            vec![
                Grew {
                    key,
                    from: 100 * MIB,
                    to: 100 * MIB + (WINDOW as u64 - 1) * 2 * MIB,
                },
                Grew {
                    key,
                    from: 100 * MIB + WINDOW as u64 * 2 * MIB,
                    to: 100 * MIB + (2 * WINDOW as u64 - 1) * 2 * MIB,
                },
            ]
        );
    }

    #[test]
    fn flat_small_spiky_or_stepped_use_is_not_reported() {
        let mut growth = Growth::default();
        let (flat, small, spike, step) = ((1, 1), (2, 1), (3, 1), (4, 1));
        for i in 0..(3 * WINDOW as u64) {
            let spiked = if i % 7 == 3 { 900 * MIB } else { 0 };
            let stepped = if i % WINDOW as u64 >= 20 { 300 } else { 0 };
            let reported = growth.observe(&[
                idle(flat, 200 * MIB),
                idle(small, 200 * MIB + i * MIB / 4),
                idle(spike, 200 * MIB + spiked),
                idle(step, (200 + stepped) * MIB),
            ]);
            assert_eq!(reported, Vec::new(), "measure {i}");
        }
    }

    #[test]
    fn a_busy_measure_starts_the_window_over() {
        let mut growth = Growth::default();
        let key = (7, 1);
        for i in 0..(2 * WINDOW as u64) {
            let reading = Reading {
                key,
                bytes: 100 * MIB + i * 4 * MIB,
                idle: i % (WINDOW as u64 - 1) != 0,
            };
            assert_eq!(growth.observe(&[reading]), Vec::new(), "measure {i}");
        }
    }

    #[test]
    fn processes_that_went_are_forgotten() {
        let mut growth = Growth::default();
        for pid in 0..100 {
            growth.observe(&[idle((pid, 1), MIB), idle((1_000, 1), MIB)]);
        }
        assert_eq!(growth.len(), 2);
        growth.observe(&[]);
        assert_eq!(growth.len(), 0);
    }
}
