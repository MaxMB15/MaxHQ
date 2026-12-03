// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What `maxd`, its holders and the agent CLIs under them hold in memory.
//!
//! The diagnostics task measures once a minute with [`Usage::measure`] and
//! hands each measure to a [`Watch`], which keeps the newest and logs a
//! warning about any process that keeps growing while it has nothing to
//! do. Whatever acts on memory, such as limits, reads the newest measure
//! from [`crate::diagnostics::Monitor::memory`], or reads one process with
//! [`footprint::of`].

pub mod footprint;
pub mod growth;

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use maxhq_protocol::ids::{AgentId, SessionId};
use tracing::{info, warn};

use crate::diagnostics::collect::Sample;
use growth::{Grew, Growth, Reading};

/// How often memory is measured.
pub const MEASURE_EVERY: Duration = Duration::from_secs(60);

/// How often a summary goes in the log, in milliseconds.
const SUMMARY_EVERY_MS: u64 = 60 * 60_000;

const MIB: u64 = 1 << 20;

/// What one process holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProcessMemory {
    /// Its process ID.
    pub pid: u32,
    /// When it started, in milliseconds since 1970.
    pub start_time_ms: u64,
    /// `maxd` or the holder it descends from.
    pub root: u32,
    /// Its program's name.
    pub program: String,
    /// What it holds, in bytes: its [`footprint::of`], or its resident
    /// memory where that can't be read.
    pub bytes: u64,
}

/// What one holder and the agent CLI under it hold.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HolderMemory {
    /// The holder's process ID.
    pub pid: u32,
    /// Its session.
    pub session: SessionId,
    /// The agents it runs: one, or each thread on a Codex app-server.
    pub agents: Vec<AgentId>,
    /// The holder alone, in bytes.
    pub holder: u64,
    /// The agent CLI and everything it started, in bytes.
    pub cli: u64,
}

/// One measure of `maxd` and every holder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Usage {
    /// When it was taken, in milliseconds since 1970.
    pub at_ms: u64,
    /// `maxd` alone, in bytes.
    pub maxd: u64,
    /// What `maxd` started that isn't a holder, such as git or ssh, in
    /// bytes.
    pub helpers: u64,
    /// Each holder still running, by process ID.
    pub holders: Vec<HolderMemory>,
    /// Every process measured.
    pub processes: Vec<ProcessMemory>,
}

impl Usage {
    /// Measures each process in `sample`. `holders` gives each holder's
    /// session by its process ID, and `agents` each agent's session. It
    /// reads every process's footprint, so it belongs off the async
    /// threads.
    pub fn measure(
        sample: &Sample,
        holders: &HashMap<u32, SessionId>,
        agents: &[(AgentId, SessionId)],
    ) -> Self {
        let maxd = std::process::id();
        let processes: Vec<ProcessMemory> = sample
            .processes
            .iter()
            .map(|process| ProcessMemory {
                pid: process.pid,
                start_time_ms: process.start_time_ms,
                root: process.root,
                program: program(&process.command),
                bytes: footprint::of(process.pid).map_or(process.resident_bytes, |f| f.now),
            })
            .collect();
        let sum = |keep: &dyn Fn(&ProcessMemory) -> bool| -> u64 {
            processes.iter().filter(|p| keep(p)).map(|p| p.bytes).sum()
        };
        let mut running: Vec<HolderMemory> = holders
            .iter()
            .filter(|(pid, _)| processes.iter().any(|p| p.pid == **pid))
            .map(|(&pid, &session)| HolderMemory {
                pid,
                session,
                agents: agents
                    .iter()
                    .filter(|(_, of)| *of == session)
                    .map(|(agent, _)| *agent)
                    .collect(),
                holder: sum(&|p| p.pid == pid),
                cli: sum(&|p| p.root == pid && p.pid != pid),
            })
            .collect();
        running.sort_by_key(|holder| holder.pid);
        Self {
            at_ms: sample.sampled_at_ms,
            maxd: sum(&|p| p.pid == maxd),
            helpers: sum(&|p| p.root == maxd && p.pid != maxd),
            holders: running,
            processes,
        }
    }

    /// Everything measured, in bytes.
    pub fn total(&self) -> u64 {
        self.processes.iter().map(|p| p.bytes).sum()
    }

    /// What the holder that runs `agent` holds.
    #[allow(dead_code)]
    pub fn of_agent(&self, agent: AgentId) -> Option<&HolderMemory> {
        self.holders
            .iter()
            .find(|holder| holder.agents.contains(&agent))
    }
}

/// A command line's program name, without its folder.
pub(crate) fn program(command: &str) -> String {
    let first = command.split_whitespace().next().unwrap_or_default();
    first.rsplit('/').next().unwrap_or(first).to_owned()
}

/// Keeps the newest measure, and warns about each process that keeps
/// growing while whatever it works for has nothing to do.
#[derive(Debug, Default)]
pub struct Watch {
    growth: Growth,
    latest: Option<Arc<Usage>>,
    summarized_at_ms: Option<u64>,
}

impl Watch {
    /// Takes a measure. `busy` holds the session of each agent at work. A
    /// holder's processes are idle while its session isn't busy, and
    /// `maxd`'s while no agent is. Gives what kept growing.
    pub fn record(&mut self, usage: Usage, busy: &HashSet<SessionId>) -> Vec<Grew> {
        let maxd = std::process::id();
        let sessions: HashMap<u32, SessionId> = usage
            .holders
            .iter()
            .map(|holder| (holder.pid, holder.session))
            .collect();
        let round: Vec<Reading> = usage
            .processes
            .iter()
            .map(|process| Reading {
                key: (process.pid, process.start_time_ms),
                bytes: process.bytes,
                idle: if process.root == maxd {
                    busy.is_empty()
                } else {
                    sessions
                        .get(&process.root)
                        .is_none_or(|session| !busy.contains(session))
                },
            })
            .collect();
        let grew = self.growth.observe(&round);
        for one in &grew {
            warn_grew(&usage, one);
        }
        if self
            .summarized_at_ms
            .is_none_or(|at| usage.at_ms.saturating_sub(at) >= SUMMARY_EVERY_MS)
        {
            summarize(&usage);
            self.summarized_at_ms = Some(usage.at_ms);
        }
        self.latest = Some(Arc::new(usage));
        grew
    }

    /// The newest measure.
    pub fn latest(&self) -> Option<Arc<Usage>> {
        self.latest.clone()
    }
}

fn mib(bytes: u64) -> u64 {
    bytes / MIB
}

fn warn_grew(usage: &Usage, grew: &Grew) {
    let (pid, _) = grew.key;
    let Some(process) = usage.processes.iter().find(|p| p.pid == pid) else {
        return;
    };
    let holder = usage.holders.iter().find(|h| h.pid == process.root);
    let role = match holder {
        _ if pid == std::process::id() => "maxd",
        None => "a process maxd started",
        Some(holder) if holder.pid == pid => "an agent's holder",
        Some(_) => "an agent's CLI",
    };
    let agents = holder
        .map(|holder| holder.agents.as_slice())
        .unwrap_or_default();
    warn!(
        pid,
        program = %process.program,
        role,
        ?agents,
        from_mib = mib(grew.from),
        to_mib = mib(grew.to),
        idle_measures = growth::WINDOW,
        "a process kept growing in memory while it had nothing to do"
    );
}

fn summarize(usage: &Usage) {
    let clis: u64 = usage.holders.iter().map(|holder| holder.cli).sum();
    let holders: u64 = usage.holders.iter().map(|holder| holder.holder).sum();
    let largest = usage
        .holders
        .iter()
        .max_by_key(|holder| holder.cli)
        .map_or(0, |holder| holder.cli);
    info!(
        maxd_mib = mib(usage.maxd),
        helpers_mib = mib(usage.helpers),
        holders = usage.holders.len(),
        holders_mib = mib(holders),
        clis_mib = mib(clis),
        largest_cli_mib = mib(largest),
        total_mib = mib(usage.total()),
        "memory in use"
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::collect::ProcessSample;

    /// Process IDs no process has, so each falls back to the sample's
    /// resident memory.
    const HOLDER: u32 = u32::MAX - 1;
    const CLI: u32 = u32::MAX - 2;
    const TOOL: u32 = u32::MAX - 3;
    const HELPER: u32 = u32::MAX - 4;

    fn process(pid: u32, root: u32, command: &str, mib: u64) -> ProcessSample {
        ProcessSample {
            pid,
            ppid: root,
            root,
            start_time_ms: 1_000,
            command: command.to_owned(),
            cpu_percent: 0.0,
            resident_bytes: mib * MIB,
            detached: false,
        }
    }

    fn sample(at: u64) -> Sample {
        let maxd = std::process::id();
        Sample {
            sampled_at_ms: at,
            roots: Vec::new(),
            processes: vec![
                process(maxd, maxd, "/opt/maxhq/maxd run", 1),
                process(HELPER, maxd, "/usr/bin/git status", 5),
                process(HOLDER, HOLDER, "/opt/maxhq/maxd hold /x", 10),
                process(CLI, HOLDER, "/home/me/.local/bin/claude --print", 300),
                process(TOOL, HOLDER, "node server.js", 40),
            ],
            inaccessible: 0,
        }
    }

    #[test]
    fn a_measure_puts_each_process_down_to_maxd_or_its_agent() {
        let session = SessionId::generate();
        let (agent, other) = (AgentId::generate(), AgentId::generate());
        let holders = HashMap::from([(HOLDER, session), (u32::MAX - 9, SessionId::generate())]);
        let usage = Usage::measure(
            &sample(5_000),
            &holders,
            &[(agent, session), (other, SessionId::generate())],
        );

        assert_eq!(usage.at_ms, 5_000);
        assert!(usage.maxd > 0, "maxd's own footprint is read");
        assert_eq!(usage.helpers, 5 * MIB);
        assert_eq!(
            usage.holders,
            vec![HolderMemory {
                pid: HOLDER,
                session,
                agents: vec![agent],
                holder: 10 * MIB,
                cli: 340 * MIB,
            }]
        );
        assert_eq!(usage.of_agent(agent).map(|h| h.cli), Some(340 * MIB));
        assert_eq!(usage.of_agent(other), None);
        assert_eq!(usage.total(), usage.maxd + 355 * MIB);
        let programs: Vec<&str> = usage.processes.iter().map(|p| p.program.as_str()).collect();
        assert_eq!(programs, ["maxd", "git", "maxd", "claude", "node"]);
    }

    #[test]
    fn an_idle_agents_cli_that_keeps_growing_is_reported_and_a_busy_one_is_not() {
        let session = SessionId::generate();
        let holders = HashMap::from([(HOLDER, session)]);
        let mut watch = Watch::default();
        let measure = |i: u64| {
            let mut usage = Usage::measure(&sample(i * 60_000), &holders, &[]);
            for process in &mut usage.processes {
                if process.pid == CLI {
                    process.bytes += i * 4 * MIB;
                }
            }
            usage
        };

        let busy = HashSet::from([session]);
        for i in 0..(2 * growth::WINDOW as u64) {
            assert_eq!(watch.record(measure(i), &busy), Vec::new());
        }
        let mut grew = Vec::new();
        for i in 0..(growth::WINDOW as u64) {
            grew.extend(watch.record(measure(i), &HashSet::new()));
        }
        let pids: Vec<u32> = grew.iter().map(|grew| grew.key.0).collect();
        assert_eq!(pids, [CLI]);
        assert_eq!(
            watch.latest().map(|usage| usage.at_ms),
            Some((growth::WINDOW as u64 - 1) * 60_000)
        );
    }
}
