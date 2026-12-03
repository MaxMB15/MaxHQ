// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What each agent uses, from each diagnostics sample: its whole tree's
//! memory and CPU, the processes that use the most, whether its memory
//! keeps growing, and the processes that run away. A process that left the
//! tree still counts for its agent, as [`crate::diagnostics::collect`]
//! follows it.

use std::collections::{HashMap, HashSet, VecDeque};

use maxhq_protocol::ids::{AgentId, SessionId};
use maxhq_protocol::limits::{
    AgentUsage, DeviceLimits, Pressure, Runaway, RunawayKind, UsageProcess,
};
use maxhq_protocol::time::Timestamp;

use crate::diagnostics::collect::{ProcessSample, Sample};

/// How long the CPU windows reach back.
const KEEP_MS: u64 = 5 * 60 * 1000;
/// How long a CPU chip waits, and the share of a core it waits past.
const BUSY_MS: u64 = 60 * 1000;
const BUSY_CPU: f32 = 100.0;
/// How long a CPU runaway runs, and past how much of a core.
const RUNAWAY_MS: u64 = KEEP_MS;
const RUNAWAY_CPU: f32 = 400.0;
/// How much of a core a process that runs after its turn uses before it's
/// a runaway, over [`RUNAWAY_MS`].
const LEFTOVER_CPU: f32 = 50.0;
/// The slack a window gets for a sample that came a little late.
const SLACK_MS: u64 = 6_000;
/// How often memory is marked to tell growth, how many marks tell it, and
/// how much the memory has to grow over them.
const MARK_EVERY_MS: u64 = 60 * 1000;
const MARKS: usize = 5;
const GROWTH: u64 = 64 << 20;
/// How many processes the usage names: the biggest, and the busiest.
const TOP_MEMORY: usize = 4;
const TOP_CPU: usize = 2;
/// How far memory and CPU move before the usage is sent again.
const STEP_BYTES: u64 = 64 << 20;
const STEP_CPU: f32 = 10.0;

/// An agent with a session, as the hub has it.
#[derive(Clone, Debug)]
pub struct Run {
    /// The lead agent.
    pub agent: AgentId,
    /// Its session.
    pub session: SessionId,
    /// Whether a turn runs.
    pub busy: bool,
}

/// What one sample saw, beside the sample itself.
pub struct Seen<'a> {
    /// `maxd`'s own process ID, the root of its helpers.
    pub maxd: u32,
    /// Each live holder's session, by its process ID.
    pub holders: &'a HashMap<u32, SessionId>,
    /// Every lead agent with a session.
    pub runs: &'a [Run],
    /// How short of memory the device is.
    pub pressure: Pressure,
    /// The device's memory, in bytes.
    pub total: u64,
}

/// One process `maxd` puts down to an agent, which a stop may name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Owned {
    /// Its process ID.
    pub pid: u32,
    /// When it started, in the device's own units.
    pub start: u64,
    /// Whether it's the agent's CLI.
    pub cli: bool,
}

/// What every agent used at one sample.
#[derive(Clone, Debug, Default)]
pub struct Reading {
    /// When, in milliseconds since 1970.
    pub at_ms: u64,
    /// The device's memory. The manager fills in the line and the caps.
    pub device: DeviceLimits,
    /// Each lead agent's usage. The manager fills in its place in line.
    pub agents: HashMap<AgentId, AgentUsage>,
    /// Every process each agent has.
    pub owned: HashMap<AgentId, Vec<Owned>>,
}

impl Reading {
    /// The process `pid` that started at `start`, if it's one of
    /// `agent`'s.
    pub fn owned(&self, agent: AgentId, pid: u32, start: u64) -> Option<Owned> {
        self.owned
            .get(&agent)?
            .iter()
            .find(|owned| owned.pid == pid && owned.start == start)
            .copied()
    }
}

/// CPU readings over time.
#[derive(Debug, Default)]
struct Window(VecDeque<(u64, f32)>);

impl Window {
    fn push(&mut self, at: u64, cpu: f32) {
        self.0.push_back((at, cpu));
        while self
            .0
            .front()
            .is_some_and(|(then, _)| then.saturating_add(KEEP_MS + SLACK_MS) < at)
        {
            self.0.pop_front();
        }
    }

    /// The average over the last `span`, once the window covers it.
    fn average(&self, span: u64, now: u64) -> Option<f32> {
        let (first, _) = self.0.front()?;
        if first.saturating_add(span) > now.saturating_add(SLACK_MS) {
            return None;
        }
        let from = now.saturating_sub(span);
        let (sum, count) = self
            .0
            .iter()
            .filter(|(at, _)| *at >= from)
            .fold((0.0, 0u16), |(sum, count), (_, cpu)| (sum + cpu, count + 1));
        (count > 0).then(|| sum / f32::from(count))
    }
}

/// What the tracker keeps of each agent between samples.
#[derive(Debug, Default)]
struct Track {
    cpu: Window,
    marks: VecDeque<(u64, u64)>,
    /// When its last turn ended, or when it was first seen idle.
    ended: Option<u64>,
    /// Since when its tree has been past a quarter of memory under
    /// pressure, and past [`RUNAWAY_CPU`].
    big_since: Option<u64>,
    busy_since: Option<u64>,
}

/// Turns samples into readings, keeping what tells growth and runaways.
#[derive(Debug, Default)]
pub struct Tracker {
    /// Each root's agents, and when the root was last a live holder. A
    /// root's processes stay its agents' after the holder ends.
    roots: HashMap<u32, (Vec<AgentId>, u64)>,
    tracks: HashMap<AgentId, Track>,
    /// The CPU of each process that runs after its turn.
    left: HashMap<(u32, u64), Window>,
    /// Each process's start in the device's own units.
    starts: HashMap<(u32, u64), u64>,
}

impl Tracker {
    /// Reads `sample`. `size` gives a process's memory, and `started` its
    /// start in the device's units, which name it to a stop.
    pub fn read(
        &mut self,
        sample: &Sample,
        seen: &Seen<'_>,
        size: impl Fn(&ProcessSample) -> u64,
        started: impl Fn(u32) -> Option<u64>,
    ) -> Reading {
        let now = sample.sampled_at_ms;
        self.learn_roots(sample, seen);
        let busy: HashMap<AgentId, bool> =
            seen.runs.iter().map(|run| (run.agent, run.busy)).collect();
        let mut device = DeviceLimits {
            pressure: seen.pressure,
            total: seen.total,
            ..DeviceLimits::default()
        };
        let mut trees: HashMap<u32, Vec<&ProcessSample>> = HashMap::new();
        for process in &sample.processes {
            trees.entry(process.root).or_default().push(process);
        }
        let live: HashSet<(u32, u64)> = sample
            .processes
            .iter()
            .map(|p| (p.pid, p.start_time_ms))
            .collect();
        self.starts.retain(|key, _| live.contains(key));
        self.left.retain(|key, _| live.contains(key));
        let mut reading = Reading {
            at_ms: now,
            ..Reading::default()
        };
        let mut lefts = HashSet::new();
        for (root, processes) in trees {
            let agents = self.roots.get(&root).map(|(agents, _)| agents.clone());
            let Some(agents) = agents.filter(|_| root != seen.maxd) else {
                device.maxd += processes.iter().map(|p| size(p)).sum::<u64>();
                continue;
            };
            let mut tree = Vec::new();
            for process in processes {
                let bytes = size(process);
                if process.pid == root {
                    device.maxd += bytes;
                    continue;
                }
                let key = (process.pid, process.start_time_ms);
                let start = match self.starts.get(&key) {
                    Some(start) => *start,
                    None => match started(process.pid) {
                        Some(start) => *self.starts.entry(key).or_insert(start),
                        None => continue,
                    },
                };
                tree.push(Proc {
                    sample: process,
                    bytes,
                    start,
                    cli: process.ppid == root && !process.detached,
                });
            }
            device.agents += tree.iter().map(|p| p.bytes).sum::<u64>();
            for agent in agents {
                let idle = !busy.get(&agent).copied().unwrap_or(false);
                let usage = self.agent(agent, &tree, idle, seen, now, &mut lefts);
                reading.agents.insert(agent, usage);
                let owned = tree
                    .iter()
                    .map(|p| Owned {
                        pid: p.sample.pid,
                        start: p.start,
                        cli: p.cli,
                    })
                    .collect();
                reading.owned.insert(agent, owned);
            }
        }
        self.left.retain(|key, _| lefts.contains(key));
        self.tracks
            .retain(|agent, _| reading.agents.contains_key(agent));
        reading.device = device;
        reading
    }

    /// Learns whose each live holder is, and forgets a root none of whose
    /// processes is left.
    fn learn_roots(&mut self, sample: &Sample, seen: &Seen<'_>) {
        let now = sample.sampled_at_ms;
        for (pid, session) in seen.holders {
            let agents: Vec<AgentId> = seen
                .runs
                .iter()
                .filter(|run| run.session == *session)
                .map(|run| run.agent)
                .collect();
            if !agents.is_empty() {
                self.roots.insert(*pid, (agents, now));
            }
        }
        let roots: HashSet<u32> = sample.processes.iter().map(|p| p.root).collect();
        self.roots
            .retain(|root, (_, seen_at)| *seen_at == now || roots.contains(root));
    }

    /// One agent's usage from its tree.
    fn agent(
        &mut self,
        agent: AgentId,
        tree: &[Proc<'_>],
        idle: bool,
        seen: &Seen<'_>,
        now: u64,
        lefts: &mut HashSet<(u32, u64)>,
    ) -> AgentUsage {
        let memory: u64 = tree.iter().map(|p| p.bytes).sum();
        let cpu: f32 = tree.iter().map(|p| finite(p.sample.cpu_percent)).sum();
        let track = self.tracks.entry(agent).or_default();
        track.cpu.push(now, cpu);
        if !idle {
            track.ended = None;
        } else if track.ended.is_none() {
            track.ended = Some(now);
        }
        if track
            .marks
            .back()
            .is_none_or(|(at, _)| at.saturating_add(MARK_EVERY_MS) <= now)
        {
            track.marks.push_back((now, memory));
            if track.marks.len() > MARKS {
                track.marks.pop_front();
            }
        }
        let growing = track.marks.len() == MARKS
            && track
                .marks
                .iter()
                .zip(track.marks.iter().skip(1))
                .all(|(a, b)| b.1 > a.1)
            && track.marks.back().map_or(0, |m| m.1)
                >= track.marks.front().map_or(0, |m| m.1) + GROWTH;
        let cpu_busy = track
            .cpu
            .average(BUSY_MS, now)
            .is_some_and(|average| average > BUSY_CPU);
        let ended = track.ended;
        let after = after_turn(tree, idle);
        let mut runaways = Vec::new();
        let biggest = tree.iter().max_by_key(|p| p.bytes);
        let big = seen.pressure >= Pressure::Warning && memory > seen.total / 4;
        track.big_since = big.then(|| track.big_since.unwrap_or(now));
        if let (Some(since), Some(biggest)) = (track.big_since, biggest) {
            runaways.push(Runaway {
                kind: RunawayKind::Memory,
                process: usage_process(biggest, after.contains(&biggest.sample.pid)),
                since: Timestamp(since),
                cpu,
                cleared: false,
            });
        }
        let average = track.cpu.average(RUNAWAY_MS, now);
        let hot = average.is_some_and(|average| average > RUNAWAY_CPU);
        track.busy_since = hot.then(|| track.busy_since.unwrap_or(now.saturating_sub(RUNAWAY_MS)));
        let busiest = tree
            .iter()
            .max_by(|a, b| a.sample.cpu_percent.total_cmp(&b.sample.cpu_percent));
        if let (Some(since), Some(busiest)) = (track.busy_since, busiest) {
            runaways.push(Runaway {
                kind: RunawayKind::Cpu,
                process: usage_process(busiest, after.contains(&busiest.sample.pid)),
                since: Timestamp(since),
                cpu: average.unwrap_or(cpu),
                cleared: false,
            });
        }
        for p in tree.iter().filter(|p| after.contains(&p.sample.pid)) {
            let key = (p.sample.pid, p.sample.start_time_ms);
            lefts.insert(key);
            let window = self.left.entry(key).or_default();
            window.push(now, finite(p.sample.cpu_percent));
            let Some(average) = window.average(RUNAWAY_MS, now) else {
                continue;
            };
            if average > LEFTOVER_CPU {
                runaways.push(Runaway {
                    kind: RunawayKind::Leftover,
                    process: usage_process(p, true),
                    since: Timestamp(ended.unwrap_or(now)),
                    cpu: average,
                    cleared: false,
                });
            }
        }
        AgentUsage {
            memory,
            cli: tree.iter().filter(|p| p.cli).map(|p| p.bytes).sum(),
            cpu,
            growing,
            cpu_busy,
            top: top(tree, &after),
            waiting: None,
            runaways,
        }
    }
}

/// A process of an agent's tree, with what the tracker added to it.
struct Proc<'a> {
    sample: &'a ProcessSample,
    bytes: u64,
    start: u64,
    cli: bool,
}

/// The processes of an idle agent's tree that a turn left running: one
/// that left the tree, and one a shell its CLI started runs. A CLI's own
/// servers, which it starts itself, aren't.
fn after_turn(tree: &[Proc<'_>], idle: bool) -> HashSet<u32> {
    if !idle {
        return HashSet::new();
    }
    let by_pid: HashMap<u32, &Proc<'_>> = tree.iter().map(|p| (p.sample.pid, p)).collect();
    let cli: HashSet<u32> = tree
        .iter()
        .filter(|p| p.cli)
        .map(|p| p.sample.pid)
        .collect();
    let mut after = HashSet::new();
    for p in tree.iter().filter(|p| !p.cli) {
        if p.sample.detached {
            after.insert(p.sample.pid);
            continue;
        }
        // Up to the process the CLI started, a few levels at most.
        let mut at: &Proc<'_> = p;
        for _ in 0..64 {
            if cli.contains(&at.sample.ppid) {
                if crate::ports::processes::is_shell(&program(&at.sample.command)) {
                    after.insert(p.sample.pid);
                }
                break;
            }
            match by_pid.get(&at.sample.ppid) {
                Some(parent) if !parent.sample.detached => at = *parent,
                Some(_) => {
                    after.insert(p.sample.pid);
                    break;
                }
                None => break,
            }
        }
    }
    after
}

/// The biggest processes, and the busiest, biggest first.
fn top(tree: &[Proc<'_>], after: &HashSet<u32>) -> Vec<UsageProcess> {
    let mut by_memory: Vec<&Proc<'_>> = tree.iter().collect();
    by_memory.sort_by_key(|p| std::cmp::Reverse(p.bytes));
    let mut picked: Vec<&Proc<'_>> = by_memory.iter().take(TOP_MEMORY).copied().collect();
    let mut by_cpu: Vec<&Proc<'_>> = tree.iter().filter(|p| p.sample.cpu_percent > 0.0).collect();
    by_cpu.sort_by(|a, b| b.sample.cpu_percent.total_cmp(&a.sample.cpu_percent));
    for p in by_cpu.into_iter().take(TOP_CPU) {
        if !picked.iter().any(|q| q.sample.pid == p.sample.pid) {
            picked.push(p);
        }
    }
    picked.sort_by_key(|p| std::cmp::Reverse(p.bytes));
    picked
        .into_iter()
        .map(|p| usage_process(p, after.contains(&p.sample.pid)))
        .collect()
}

fn usage_process(p: &Proc<'_>, after_turn: bool) -> UsageProcess {
    UsageProcess {
        name: name_of(&p.sample.command),
        pid: p.sample.pid,
        start: p.start,
        cpu: finite(p.sample.cpu_percent),
        memory: p.bytes,
        after_turn,
        cli: p.cli,
    }
}

/// The programs that run a script, whose name says less than the script's.
const RUNNERS: [&str; 7] = ["node", "bun", "deno", "python", "python3", "ruby", "npx"];

/// A short name for a process: its program, or the script a runner such as
/// `node` runs, as `vitest` for `node …/vitest.mjs run`.
pub fn name_of(command: &str) -> String {
    let name = program(command);
    if !RUNNERS.contains(&name.as_str()) {
        return name;
    }
    let script = command
        .split_whitespace()
        .skip(1)
        .find(|arg| !arg.starts_with('-'));
    let Some(script) = script else {
        return name;
    };
    let file = script.rsplit('/').next().unwrap_or(script);
    let stem = file.split('.').next().unwrap_or(file);
    // `node …/vitest/vitest.mjs`, and `node …/.bin/vite`.
    if stem.is_empty() || matches!(stem, "index" | "cli" | "main") {
        return name;
    }
    stem.to_owned()
}

/// A command line's program name, without its folder.
fn program(command: &str) -> String {
    crate::memory::program(command)
}

/// `value`, or 0 when it isn't a number.
fn finite(value: f32) -> f32 {
    if value.is_finite() {
        value
    } else {
        0.0
    }
}

/// Whether `new` moved far enough from `old` to send again.
pub fn moved(old: Option<&AgentUsage>, new: Option<&AgentUsage>) -> bool {
    let (Some(old), Some(new)) = (old, new) else {
        return old.is_some() != new.is_some();
    };
    let pids = |usage: &AgentUsage| -> Vec<(u32, bool)> {
        usage.top.iter().map(|p| (p.pid, p.after_turn)).collect()
    };
    let runaways = |usage: &AgentUsage| -> Vec<(RunawayKind, u32, u64, bool)> {
        usage
            .runaways
            .iter()
            .map(|r| (r.kind, r.process.pid, r.process.start, r.cleared))
            .collect()
    };
    old.memory.abs_diff(new.memory) >= STEP_BYTES
        || old.cli.abs_diff(new.cli) >= STEP_BYTES
        || (old.cpu - new.cpu).abs() >= STEP_CPU
        || old.growing != new.growing
        || old.cpu_busy != new.cpu_busy
        || old.waiting != new.waiting
        || pids(old) != pids(new)
        || runaways(old) != runaways(new)
}

/// Whether the device's memory moved far enough to send again.
pub fn device_moved(old: Option<&DeviceLimits>, new: &DeviceLimits) -> bool {
    let Some(old) = old else {
        return true;
    };
    old.pressure != new.pressure
        || old.total != new.total
        || old.waiting != new.waiting
        || old.caps_unavailable != new.caps_unavailable
        || old.cores != new.cores
        || old.maxd.abs_diff(new.maxd) >= STEP_BYTES
        || old.agents.abs_diff(new.agents) >= STEP_BYTES
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1 << 20;
    const GIB: u64 = 1 << 30;
    const HOLDER: u32 = 100;
    const MAXD: u32 = 1;

    fn session() -> SessionId {
        SessionId::derive("s")
    }

    fn agent() -> AgentId {
        AgentId::derive("a")
    }

    /// A process under the holder, using `mib` MiB and `cpu` percent.
    fn process(pid: u32, ppid: u32, command: &str, mib: u64, cpu: f32) -> ProcessSample {
        ProcessSample {
            pid,
            ppid,
            root: HOLDER,
            start_time_ms: u64::from(pid) * 1000,
            command: command.into(),
            cpu_percent: cpu,
            resident_bytes: mib * MIB,
            detached: false,
        }
    }

    fn sample(at: u64, processes: Vec<ProcessSample>) -> Sample {
        Sample {
            sampled_at_ms: at,
            roots: Vec::new(),
            processes,
            inaccessible: 0,
        }
    }

    /// The holder, its Claude CLI, an MCP server it started, and a shell
    /// running a dev server.
    fn tree(dev_cpu: f32) -> Vec<ProcessSample> {
        vec![
            process(HOLDER, 50, "maxhq-hold", 10, 0.0),
            process(200, HOLDER, "/usr/local/bin/claude --resume", 500, 5.0),
            process(300, 200, "node /x/mcp/server.js", 100, 0.0),
            process(400, 200, "/bin/zsh -c npm run dev", 2, 0.0),
            process(500, 400, "node /x/node_modules/.bin/vite", 900, dev_cpu),
        ]
    }

    fn read(tracker: &mut Tracker, at: u64, busy: bool, processes: Vec<ProcessSample>) -> Reading {
        let holders = HashMap::from([(HOLDER, session())]);
        let runs = [Run {
            agent: agent(),
            session: session(),
            busy,
        }];
        let seen = Seen {
            maxd: MAXD,
            holders: &holders,
            runs: &runs,
            pressure: Pressure::Normal,
            total: 16 * GIB,
        };
        tracker.read(
            &sample(at, processes),
            &seen,
            |p| p.resident_bytes,
            |pid| Some(u64::from(pid) + 7),
        )
    }

    #[test]
    fn an_agent_s_tree_counts_without_its_holder() {
        let mut tracker = Tracker::default();
        let mut processes = tree(0.0);
        processes.push(ProcessSample {
            root: MAXD,
            ..process(2, MAXD, "maxd", 40, 1.0)
        });
        let reading = read(&mut tracker, 0, true, processes);
        let usage = &reading.agents[&agent()];
        assert_eq!(usage.memory, 1502 * MIB);
        assert_eq!(usage.cli, 500 * MIB);
        assert_eq!(reading.device.maxd, 50 * MIB, "maxd and the holder");
        assert_eq!(reading.device.agents, 1502 * MIB);
        assert_eq!(usage.top[0].name, "vite");
        assert!(usage.top.iter().any(|p| p.cli && p.pid == 200));
        assert!(usage.top.iter().all(|p| !p.after_turn), "the turn runs");
        assert_eq!(
            reading.owned(agent(), 500, 507).map(|owned| owned.cli),
            Some(false)
        );
        assert_eq!(reading.owned(agent(), 500, 1), None, "another start");
    }

    #[test]
    fn what_a_shell_left_runs_after_the_turn_but_the_cli_s_servers_dont() {
        let mut tracker = Tracker::default();
        let reading = read(&mut tracker, 0, false, tree(0.0));
        let after: Vec<u32> = reading.agents[&agent()]
            .top
            .iter()
            .filter(|p| p.after_turn)
            .map(|p| p.pid)
            .collect();
        // The dev server, and the shell that still waits on it.
        assert_eq!(after, [500, 400]);
    }

    #[test]
    fn a_leftover_runs_away_after_five_minutes_past_half_a_core() {
        let mut tracker = Tracker::default();
        read(&mut tracker, 0, true, tree(80.0));
        let mut at = 5_000;
        while at < RUNAWAY_MS {
            let reading = read(&mut tracker, at, false, tree(80.0));
            assert!(reading.agents[&agent()].runaways.is_empty(), "at {at}");
            at += 5_000;
        }
        let reading = read(&mut tracker, at + 5_000, false, tree(80.0));
        let runaways = &reading.agents[&agent()].runaways;
        assert_eq!(runaways.len(), 1);
        assert_eq!(runaways[0].kind, RunawayKind::Leftover);
        assert_eq!(runaways[0].process.pid, 500);
        assert_eq!(runaways[0].since, Timestamp(5_000), "since the turn ended");
    }

    #[test]
    fn a_tree_past_four_cores_for_five_minutes_runs_away() {
        let mut tracker = Tracker::default();
        let mut at = 0;
        let mut last = Reading::default();
        while at <= RUNAWAY_MS + 5_000 {
            last = read(&mut tracker, at, true, tree(450.0));
            at += 5_000;
        }
        let usage = &last.agents[&agent()];
        assert!(usage.cpu_busy);
        assert_eq!(usage.runaways[0].kind, RunawayKind::Cpu);
        assert_eq!(usage.runaways[0].process.pid, 500);
    }

    #[test]
    fn memory_that_rises_every_minute_is_growing() {
        let mut tracker = Tracker::default();
        let mut usage = AgentUsage::default();
        for minute in 0..MARKS as u64 {
            let mut processes = tree(0.0);
            processes[2].resident_bytes = (100 + minute * 20) * MIB;
            usage = read(&mut tracker, minute * MARK_EVERY_MS, true, processes).agents[&agent()]
                .clone();
        }
        assert!(usage.growing);
    }

    #[test]
    fn a_detached_process_stays_its_agent_s_once_the_holder_ends() {
        let mut tracker = Tracker::default();
        read(&mut tracker, 0, true, tree(0.0));
        let left = ProcessSample {
            detached: true,
            ppid: 1,
            ..process(500, 400, "node /x/node_modules/.bin/vite", 900, 3.0)
        };
        let holders = HashMap::new();
        let seen = Seen {
            maxd: MAXD,
            holders: &holders,
            runs: &[],
            pressure: Pressure::Normal,
            total: 16 * GIB,
        };
        let reading = tracker.read(
            &sample(5_000, vec![left]),
            &seen,
            |p| p.resident_bytes,
            |pid| Some(u64::from(pid) + 7),
        );
        let usage = &reading.agents[&agent()];
        assert_eq!(usage.memory, 900 * MIB);
        assert!(usage.top[0].after_turn, "its agent has no turn running");
    }

    #[test]
    fn small_moves_are_not_sent() {
        let usage = AgentUsage {
            memory: GIB,
            cpu: 50.0,
            ..AgentUsage::default()
        };
        let nudged = AgentUsage {
            memory: GIB + MIB,
            cpu: 55.0,
            ..usage.clone()
        };
        assert!(!moved(Some(&usage), Some(&nudged)));
        let grown = AgentUsage {
            memory: GIB + STEP_BYTES,
            ..usage.clone()
        };
        assert!(moved(Some(&usage), Some(&grown)));
        assert!(moved(None, Some(&usage)));
        assert!(!moved(None, None));
    }

    #[test]
    fn a_script_names_its_runner() {
        assert_eq!(
            name_of("node /a/node_modules/vitest/vitest.mjs run"),
            "vitest"
        );
        assert_eq!(name_of("/usr/bin/python3 -u manage.py runserver"), "manage");
        assert_eq!(name_of("node --inspect /a/index.js"), "node");
        assert_eq!(name_of("/bin/zsh -c ls"), "zsh");
    }
}
