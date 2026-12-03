// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How short of memory this computer is, as the system itself says.
//!
//! macOS gives its memory pressure level, the one Activity Monitor shows.
//! Linux gives pressure stall information: the share of the last ten
//! seconds in which tasks waited on memory. Windows says when memory is
//! low, and how much of it is free.

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as imp;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

/// How short of memory the computer is.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub enum Pressure {
    /// Enough is free.
    #[default]
    Normal,
    /// The system has started to compress, swap or reclaim to keep up.
    Warning,
    /// The system is about to stop or kill programs to free memory.
    Critical,
}

/// The pressure now, or [`Pressure::Normal`] where the system doesn't say.
pub fn pressure() -> Pressure {
    imp::pressure()
}

/// The share of the last ten seconds in which some task waited on memory
/// that makes a warning, in percent. Android's memory killer starts to act
/// near here, and a computer at this level still feels quick.
const SOME_WARNING: f32 = 10.0;

/// The share in which every task waited on memory at once that makes it
/// critical, in percent. systemd-oomd kills at 60 by default, so this is
/// well ahead of that and leaves time to free memory gently.
const FULL_CRITICAL: f32 = 10.0;

/// The pressure in Linux's `/proc/pressure/memory`, which has a `some` and
/// a `full` line, each with `avg10=` the share of the last ten seconds.
/// Anything it can't read is normal.
pub fn from_psi(text: &str) -> Pressure {
    let avg10 = |kind: &str| -> Option<f32> {
        let line = text.lines().find(|line| line.starts_with(kind))?;
        let field = line
            .split_whitespace()
            .find_map(|f| f.strip_prefix("avg10="))?;
        field.parse().ok()
    };
    if avg10("full ").is_some_and(|share| share >= FULL_CRITICAL) {
        Pressure::Critical
    } else if avg10("some ").is_some_and(|share| share >= SOME_WARNING) {
        Pressure::Warning
    } else {
        Pressure::Normal
    }
}

/// The pressure in macOS's `kern.memorystatus_vm_pressure_level`: 1 is
/// normal, 2 a warning and 4 critical.
pub fn from_macos_level(level: i32) -> Pressure {
    match level {
        2 => Pressure::Warning,
        4 => Pressure::Critical,
        _ => Pressure::Normal,
    }
}

/// The share of memory free below which Windows is short of it, in
/// percent. Windows itself only says memory is low near the very end, so
/// the warning comes from what's free.
const FREE_WARNING: u64 = 10;

/// The pressure on Windows from whether it says memory is low and how much
/// of it is free.
pub fn from_windows(low: bool, free: u64, total: u64) -> Pressure {
    if low {
        Pressure::Critical
    } else if total > 0 && free.saturating_mul(100) < total.saturating_mul(FREE_WARNING) {
        Pressure::Warning
    } else {
        Pressure::Normal
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const QUIET: &str = "some avg10=0.00 avg60=0.00 avg300=0.00 total=0\n\
                         full avg10=0.00 avg60=0.00 avg300=0.00 total=0\n";

    #[test]
    fn linux_pressure_reads_the_ten_second_averages() {
        assert_eq!(from_psi(QUIET), Pressure::Normal);
        let some = "some avg10=12.50 avg60=3.00 avg300=1.00 total=99\n\
                    full avg10=2.00 avg60=0.50 avg300=0.10 total=9\n";
        assert_eq!(from_psi(some), Pressure::Warning);
        let full = "some avg10=40.00 avg60=20.00 avg300=5.00 total=99\n\
                    full avg10=15.00 avg60=8.00 avg300=1.00 total=9\n";
        assert_eq!(from_psi(full), Pressure::Critical);
        let just_under = "some avg10=9.99 avg60=0 avg300=0 total=0\n";
        assert_eq!(from_psi(just_under), Pressure::Normal);
    }

    #[test]
    fn linux_pressure_it_cant_read_is_normal() {
        assert_eq!(from_psi(""), Pressure::Normal);
        assert_eq!(from_psi("some avg10=lots\n"), Pressure::Normal);
        // Kernels before 5.2 have no `full` line for memory.
        assert_eq!(
            from_psi("some avg10=50.00 avg60=0 avg300=0 total=0\n"),
            Pressure::Warning
        );
    }

    #[test]
    fn macos_levels() {
        assert_eq!(from_macos_level(1), Pressure::Normal);
        assert_eq!(from_macos_level(2), Pressure::Warning);
        assert_eq!(from_macos_level(4), Pressure::Critical);
        assert_eq!(from_macos_level(0), Pressure::Normal);
    }

    #[test]
    fn windows_low_memory_is_critical_and_little_free_a_warning() {
        let gib = 1 << 30;
        assert_eq!(from_windows(true, 8 * gib, 16 * gib), Pressure::Critical);
        assert_eq!(from_windows(false, gib, 16 * gib), Pressure::Warning);
        assert_eq!(from_windows(false, 4 * gib, 16 * gib), Pressure::Normal);
        assert_eq!(from_windows(false, 0, 0), Pressure::Normal);
    }

    #[test]
    fn this_computer_says_something() {
        // Whatever it is, reading it doesn't fail or hang.
        let _ = pressure();
    }

    #[test]
    fn pressure_orders_by_how_short_memory_is() {
        assert!(Pressure::Normal < Pressure::Warning);
        assert!(Pressure::Warning < Pressure::Critical);
    }
}
