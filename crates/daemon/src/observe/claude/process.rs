// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which session processes still run, checked the way Claude Code checks
//! them. It stores each process's start time as `LC_ALL=C TZ=UTC ps -o
//! lstart= -p <pid>` prints it, so the same `ps` call both proves the PID
//! runs and tells the session's process from a later one that reused the
//! PID. `ps` only reads the process table and never signals anything. It's
//! asked once for each process, since starting it every second costs more
//! than the rest of a pass, and the system says for almost nothing whether
//! that process is still the one with its PID ([`Lookups`]).
//!
//! Windows has no `ps` of its own, and Git's takes other options, so there
//! the system says which PIDs run and their start times go unchecked. The
//! same goes for a `ps` that hangs, which would otherwise hold up every
//! later look at the sessions.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use maxhq_core::bounded::{self, RunError};

/// Where to look for `ps` after `PATH`. NixOS has none in `/bin`.
const PS: [&str; 4] = [
    "ps",
    "/bin/ps",
    "/usr/bin/ps",
    "/run/current-system/sw/bin/ps",
];

/// How long `ps` has to answer.
const PS_WITHIN: Duration = Duration::from_secs(10);

/// The most `ps` may print, which is a short line for each process.
const PS_BYTES: usize = 1024 * 1024;

/// Whether the last `ps` failed. The observer looks every few seconds, and
/// a `ps` that keeps failing is logged once until it works again.
static FAILING: AtomicBool = AtomicBool::new(false);

/// Looks PIDs up as [`Processes::lookup`] does, and remembers what `ps`
/// said of each process for as long as it runs, so `ps` runs only when
/// there's a new one.
#[derive(Debug, Default)]
pub struct Lookups {
    /// Each process's start time as `ps` prints it, by its PID and the start
    /// time the system gives, which a later process with that PID doesn't
    /// share.
    known: HashMap<(u32, u64), String>,
}

impl Lookups {
    /// Which of `pids` run, and since when.
    pub fn look(&mut self, pids: &[u32]) -> Processes {
        self.look_with(pids, Processes::lookup)
    }

    /// [`Lookups::look`], with `lookup` for what isn't remembered.
    fn look_with(&mut self, pids: &[u32], lookup: impl FnOnce(&[u32]) -> Processes) -> Processes {
        let running = crate::observe::process::running(pids);
        self.known
            .retain(|(pid, started), _| running.get(pid) == Some(&Some(*started)));
        let new: Vec<u32> = running
            .iter()
            .filter(|(pid, started)| {
                started.is_none_or(|at| !self.known.contains_key(&(**pid, at)))
            })
            .map(|(pid, _)| *pid)
            .collect();
        let mut found = if new.is_empty() {
            Processes::default()
        } else {
            lookup(&new)
        };
        for (&(pid, _), start) in &self.known {
            found.started.insert(pid, Some(start.clone()));
        }
        for pid in new {
            // A process that ended and gave its PID away between the two
            // questions has another start time by now, so it's asked about
            // again.
            if let (Some(Some(at)), Some(Some(start))) =
                (running.get(&pid), found.started.get(&pid))
                && maxhq_os::proc::started(pid) == Some(*at)
            {
                self.known.insert((pid, *at), start.clone());
            }
        }
        found
    }
}

/// The processes that run among the PIDs asked about.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Processes {
    /// Each running PID and its start time with spaces collapsed, or none
    /// when the start time couldn't be read.
    started: HashMap<u32, Option<String>>,
}

impl Processes {
    /// Looks up `pids` with one `ps` call. A PID that `ps` rejects fails
    /// the whole call, so then each one is asked about alone. Windows skips
    /// `ps`.
    pub fn lookup(pids: &[u32]) -> Self {
        Self::lookup_with(&PS, PS_WITHIN, pids)
    }

    /// [`Self::lookup`], with where to find `ps` and how long it has.
    fn lookup_with(ps: &[&str], within: Duration, pids: &[u32]) -> Self {
        let mut pids: Vec<u32> = pids.iter().copied().filter(|&pid| pid > 1).collect();
        pids.sort_unstable();
        pids.dedup();
        if pids.is_empty() {
            return Self::default();
        }
        let run = |pids: &[u32]| run_ps(ps, within, pids);
        let listed = if cfg!(windows) { None } else { run(&pids) };
        match listed {
            Some(Ps::Listed(found)) => found,
            Some(Ps::Rejected) if pids.len() > 1 => {
                let mut found = Self::default();
                for &pid in &pids {
                    match run(&[pid]) {
                        Some(Ps::Listed(one)) => found.started.extend(one.started),
                        Some(Ps::Rejected) => {}
                        // Each of the rest would wait as long again.
                        None => return Self::without_ps(&pids),
                    }
                }
                found
            }
            Some(Ps::Rejected) => Self::default(),
            None => Self::without_ps(&pids),
        }
    }

    /// Reads `ps -o pid= -o lstart=` output.
    pub fn parse(output: &str) -> Self {
        let started = output
            .lines()
            .filter_map(|line| {
                let line = line.trim();
                let (pid, start) = line.split_once(char::is_whitespace)?;
                Some((pid.parse().ok()?, Some(collapse(start))))
            })
            .collect();
        Self { started }
    }

    /// Whether `pid` runs and is the process that wrote `proc_start`. A
    /// session file without `procStart`, or a process whose start time
    /// can't be read, needs only the PID to run.
    pub fn runs(&self, pid: u32, proc_start: Option<&str>) -> bool {
        match (self.started.get(&pid), proc_start) {
            (None, _) => false,
            (Some(Some(started)), Some(expected)) => *started == collapse(expected),
            (Some(_), _) => true,
        }
    }

    /// The fallback without `ps`: the system says which PIDs run, through
    /// the helper the Codex observer shares. Its start times aren't the
    /// ones Claude Code writes, so they go unchecked.
    fn without_ps(pids: &[u32]) -> Self {
        let started = crate::observe::process::running(pids)
            .into_keys()
            .map(|pid| (pid, None))
            .collect();
        Self { started }
    }
}

/// What one `ps` call gave.
enum Ps {
    /// The processes it found, which may be none.
    Listed(Processes),
    /// It refused the arguments, such as a PID past the system's limit.
    Rejected,
}

/// Runs `ps` for `pids`, or returns none when there's no `ps` to run or it
/// didn't answer `within` this long.
fn run_ps(programs: &[&str], within: Duration, pids: &[u32]) -> Option<Ps> {
    let list = pids
        .iter()
        .map(u32::to_string)
        .collect::<Vec<_>>()
        .join(",");
    for ps in programs {
        let mut command = Command::new(ps);
        command
            .args(["-o", "pid=", "-o", "lstart=", "-p", &list])
            .env("LC_ALL", "C")
            .env("TZ", "UTC");
        match bounded::run(command, None, PS_BYTES, Instant::now() + within) {
            Ok(ran) => {
                FAILING.store(false, Ordering::Relaxed);
                // `ps` exits 1 both when no PID runs and when it refuses
                // one. Only a refusal says why.
                let listed = Processes::parse(&String::from_utf8_lossy(&ran.stdout));
                if !ran.ok && listed.started.is_empty() && !ran.stderr.is_empty() {
                    return Some(Ps::Rejected);
                }
                return Some(Ps::Listed(listed));
            }
            Err(RunError::Start(error)) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => {
                if !FAILING.swap(true, Ordering::Relaxed) {
                    tracing::warn!(%error, "ps failed, so sessions are checked by PID alone");
                }
                return None;
            }
        }
    }
    None
}

/// Collapses runs of whitespace, since `ps` pads a one-digit day and its
/// columns.
fn collapse(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    const OUTPUT: &str = "    1 Tue Sep 29 10:37:01 2026    \n41001 Sun Oct 25 00:13:20 2026\n41002 Mon Oct  5 09:00:00 2026\n";

    #[test]
    fn a_running_pid_with_its_start_time_runs() {
        let processes = Processes::parse(OUTPUT);
        assert!(processes.runs(41001, Some("Sun Oct 25 00:13:20 2026")));
        assert!(processes.runs(41002, Some("Mon Oct  5 09:00:00 2026")));
        assert!(processes.runs(41002, Some("Mon Oct 5 09:00:00 2026 ")));
    }

    #[test]
    fn a_reused_pid_does_not_run() {
        let processes = Processes::parse(OUTPUT);
        // Same PID, but a process that started later than the session's.
        assert!(!processes.runs(41001, Some("Sat Oct 24 22:01:07 2026")));
    }

    #[test]
    fn a_missing_pid_does_not_run() {
        let processes = Processes::parse(OUTPUT);
        assert!(!processes.runs(41003, Some("Sun Oct 25 00:13:20 2026")));
        assert!(!processes.runs(41003, None));
        assert!(processes.runs(41001, None));
    }

    #[test]
    fn finds_real_processes() {
        let me = std::process::id();
        let found = Processes::lookup(&[me, 1, 0]);
        assert!(found.runs(me, None));
        assert!(!found.runs(1, None), "PID 1 is never a session");
    }

    // Unix only: there `ps` gives start times, and Windows checks the PID alone.
    #[cfg(unix)]
    #[test]
    fn ps_tells_a_reused_pid_by_its_start_time() {
        let me = std::process::id();
        let found = Processes::lookup(&[me]);
        let start = found
            .started
            .get(&me)
            .cloned()
            .flatten()
            .expect("a start time");
        assert!(found.runs(me, Some(&start)));
        assert!(!found.runs(me, Some("Thu Jan  1 00:00:00 1970")));
    }

    #[cfg(unix)]
    #[test]
    fn a_ps_that_hangs_leaves_the_pids_to_the_system() {
        let dir = crate::testing::TempDir::new();
        let hangs = crate::testing::fake_program(dir.path(), "ps", "#!/bin/sh\nexec sleep 30\n");
        let me = std::process::id();
        let within = Duration::from_millis(500);
        let asked = Instant::now();
        let pids = [me, 4_000_000_000];
        let found = Processes::lookup_with(&[hangs.to_str().unwrap()], within, &pids);
        assert!(asked.elapsed() < Duration::from_secs(20));
        assert!(found.runs(me, Some("its start time is unknown")));
        assert!(!found.runs(4_000_000_000, None));
    }

    // Unix only, as above: without `ps` there's nothing to remember.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn ps_runs_once_for_each_process() {
        let me = std::process::id();
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        let mut lookups = Lookups::default();
        let mut asked = Vec::new();
        let mut look = |pids: &[u32]| {
            lookups.look_with(pids, |new| {
                asked.push(new.to_vec());
                Processes::lookup(new)
            })
        };

        let first = look(&[me]);
        assert_eq!(look(&[me]), first, "remembered as ps gave it");
        let both = look(&[me, child.id()]);
        assert!(both.runs(me, None) && both.runs(child.id(), None));
        let start = both.started[&child.id()].clone().expect("a start time");
        assert!(look(&[me, child.id()]).runs(child.id(), Some(&start)));

        let ended = child.id();
        child.kill().unwrap();
        child.wait().unwrap();
        let after = look(&[me, ended]);
        assert!(after.runs(me, None));
        assert!(!after.runs(ended, None), "an ended process is forgotten");
        assert_eq!(asked, [vec![me], vec![ended]]);
    }

    #[test]
    fn a_pid_ps_refuses_does_not_hide_the_others() {
        let me = std::process::id();
        let found = Processes::lookup(&[me, 4_000_000_000]);
        assert!(found.runs(me, None));
        assert!(!found.runs(4_000_000_000, None));
    }
}
