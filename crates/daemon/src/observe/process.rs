// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whether processes run and when each started, asked of the system
//! itself rather than of `ps`. The Claude observer uses it to tell whether
//! a process is still the one `ps` told it about, and falls back to it when
//! there's no `ps`. The Codex observer uses it on Windows, where the start
//! times bound which session files it looks at.

use std::collections::HashMap;

/// The PIDs among `pids` that run, each with its start time as
/// [`maxhq_os::proc::started`] gives it: a number that only compares, or
/// none when the system doesn't say. Another user's process runs too.
pub fn running(pids: &[u32]) -> HashMap<u32, Option<u64>> {
    pids.iter()
        .filter(|&&pid| maxhq_os::proc::alive(pid))
        .map(|&pid| (pid, maxhq_os::proc::started(pid)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_runs_and_an_ended_one_does_not() {
        let me = std::process::id();
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "true" })
            .args(if cfg!(windows) {
                &["/c", "exit"][..]
            } else {
                &[][..]
            })
            .spawn()
            .unwrap();
        let ended = child.id();
        child.wait().unwrap();
        let found = running(&[me, ended]);
        assert!(found.contains_key(&me), "{found:?}");
        assert!(!found.contains_key(&ended), "{found:?}");
        if cfg!(any(windows, target_os = "linux", target_os = "macos")) {
            assert!(found[&me].is_some(), "this system gives start times");
        }
    }
}
