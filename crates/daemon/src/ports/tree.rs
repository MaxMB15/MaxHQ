// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The tree walk macOS and Windows share. It looks only in the trees of
//! the holders MaxHQ started: each holder's children, theirs, and so on.
//! It never lists every process.
//!
//! Neither system has a subreaper, so a server whose parent exits leaves
//! the tree. Each process found is remembered with its start time and
//! counts while it runs. A process that left its parent also counts while
//! it stays in a group a tree process made: a process group on macOS, a
//! job on Windows. One that leaves before any poll sees it, in a group of
//! its own, is missed.
//!
//! The Running list walks the same trees, with the same memory, so a
//! server that left its parent still shows under its agent. The system's
//! answers come through [`Procs`], which each platform's reader
//! implements.

use std::collections::{HashMap, HashSet, VecDeque};
use std::net::IpAddr;
use std::time::{Duration, SystemTime};

use maxhq_protocol::guest::WatchedHolder;
use maxhq_protocol::ids::SessionId;
use maxhq_protocol::processes::AgentProcess;

use super::processes::{oldest_first, Seen};
use super::{merge, port_numbers, process, Found, Polled};

/// The most processes one poll looks at, over every tree.
pub(super) const MAX_TREE: usize = 4096;

/// When a process started, which tells it from a later one with its pid:
/// seconds and microseconds since 1970.
pub(super) type Start = (u64, u64);

/// The time now, since 1970.
#[cfg_attr(not(any(target_os = "macos", windows)), allow(dead_code))]
pub(super) fn since_1970() -> Duration {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
}

/// A start time as one number, in microseconds since 1970.
fn micros(start: Start) -> u64 {
    start.0.saturating_mul(1_000_000).saturating_add(start.1)
}

/// The processes found, with their holders' sessions.
type Tree = HashMap<u32, (SessionId, Info)>;

/// What a scan needs to know about a process.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Info {
    pub(super) ppid: u32,
    pub(super) pgid: u32,
    pub(super) start: Start,
    pub(super) name: String,
}

/// What a scan asks the system. libproc answers on macOS, a process
/// snapshot and the IP Helper API on Windows, and tests answer from a
/// table.
pub(super) trait Procs {
    fn info(&self, pid: u32) -> Option<Info>;
    fn children(&self, pid: u32) -> Vec<u32>;
    fn group(&self, pgid: u32) -> Vec<u32>;
    fn listeners(&self, pid: u32) -> Vec<(IpAddr, u16)>;
    fn command(&self, pid: u32) -> Option<String>;
    /// The CPU time it has used in milliseconds, and its resident bytes.
    fn usage(&self, pid: u32) -> Option<(u64, u64)>;
    /// Whether a member of group `pgid` the walk hasn't reached left a
    /// tree process, rather than joining the group some other way.
    fn left(&self, info: &Info, pgid: u32) -> bool;
}

/// A process found in a tree on an earlier poll.
struct Known {
    start: Start,
    session: SessionId,
}

/// What one poll leaves for the next.
pub(super) struct Memory {
    own: u32,
    /// The holders the last poll watched.
    holders: Vec<WatchedHolder>,
    known: HashMap<u32, Known>,
    /// Process groups a tree process made, with its holder's session and
    /// when the leader started.
    groups: HashMap<u32, (SessionId, Start)>,
    /// Each process's command line, with the start and name it was read
    /// at. An exec keeps the pid and start but changes the name, so a new
    /// name reads it again.
    commands: HashMap<u32, (Start, String, String)>,
}

impl Memory {
    pub(super) fn new(own: u32) -> Self {
        Self {
            own,
            holders: Vec::new(),
            known: HashMap::new(),
            groups: HashMap::new(),
            commands: HashMap::new(),
        }
    }

    /// The ports and the processes in the trees of `holders` as of `now`,
    /// since 1970, from one walk. The holders themselves, their CLIs' own
    /// ports and this process never show.
    pub(super) fn poll(
        &mut self,
        procs: &impl Procs,
        holders: &[WatchedHolder],
        now: Duration,
    ) -> Polled {
        self.holders = holders.to_vec();
        let tree = self.tree(procs, holders);
        let polled = self.look(procs, &tree, holders, now);
        self.remember(tree);
        polled
    }

    /// The processes in `holder`'s tree as of `now`, since 1970. The
    /// trees of the holders the last poll watched are walked too, so what
    /// they found stays remembered.
    pub(super) fn processes(
        &mut self,
        procs: &impl Procs,
        holder: &WatchedHolder,
        now: Duration,
    ) -> Vec<AgentProcess> {
        let mut holders: Vec<WatchedHolder> = self
            .holders
            .iter()
            .filter(|watched| watched.session != holder.session)
            .cloned()
            .collect();
        holders.push(holder.clone());
        let tree = self.tree(procs, &holders);
        let mut polled = self.look(procs, &tree, std::slice::from_ref(holder), now);
        self.remember(tree);
        polled.processes.remove(&holder.session).unwrap_or_default()
    }

    /// What the processes in `tree` that `holders` run are, and what they
    /// listen on.
    fn look(
        &mut self,
        procs: &impl Procs,
        tree: &Tree,
        holders: &[WatchedHolder],
        now: Duration,
    ) -> Polled {
        let now = u64::try_from(now.as_micros()).unwrap_or(u64::MAX);
        let clis: HashMap<SessionId, (u32, Option<u32>)> = holders
            .iter()
            .map(|holder| (holder.session, (holder.pid, cli_of(tree, holder.pid))))
            .collect();
        let mut pids: Vec<u32> = tree.keys().copied().collect();
        pids.sort_unstable();
        let mut found = Vec::new();
        let mut processes: HashMap<SessionId, Vec<AgentProcess>> = HashMap::new();
        for pid in pids {
            let (session, info) = &tree[&pid];
            let Some(&(holder, cli)) = clis.get(session) else {
                continue;
            };
            if pid == holder || pid == self.own {
                continue;
            }
            let cli = cli == Some(pid);
            let sockets = procs.listeners(pid);
            let command = self.command(procs, pid, info);
            if !cli {
                found.extend(sockets.iter().map(|&(ip, port)| Found {
                    ip,
                    port,
                    session: Some(*session),
                    process: Some(process(pid, &info.name, &command)),
                }));
            }
            let (cpu_ms, memory) = procs.usage(pid).unwrap_or_default();
            let start = micros(info.start);
            processes.entry(*session).or_default().push(
                Seen {
                    pid,
                    parent: info.ppid,
                    start,
                    run_ms: now.saturating_sub(start) / 1000,
                    cpu_ms,
                    memory,
                    name: &info.name,
                    command: &command,
                    cli,
                    ports: port_numbers(sockets),
                }
                .shown(),
            );
        }
        Polled {
            ports: merge(found),
            processes: processes
                .into_iter()
                .map(|(session, processes)| (session, oldest_first(processes)))
                .collect(),
        }
    }

    /// Walks the trees of `holders`, with what earlier polls found.
    fn tree(&mut self, procs: &impl Procs, holders: &[WatchedHolder]) -> Tree {
        let watched: HashSet<SessionId> = holders.iter().map(|holder| holder.session).collect();
        let mut tree: Tree = HashMap::new();
        let mut queue = VecDeque::new();
        for holder in holders {
            if let Some(info) = procs.info(holder.pid) {
                tree.insert(holder.pid, (holder.session, info));
                queue.push_back(holder.pid);
            }
        }
        for (pid, known) in &self.known {
            if tree.contains_key(pid) || !watched.contains(&known.session) {
                continue;
            }
            if let Some(info) = procs.info(*pid).filter(|info| info.start == known.start) {
                tree.insert(*pid, (known.session, info));
                queue.push_back(*pid);
            }
        }
        walk(procs, &mut tree, &mut queue);

        for (pid, (session, info)) in &tree {
            if info.pgid == *pid {
                self.groups.insert(*pid, (*session, info.start));
            }
        }
        self.groups
            .retain(|_, (session, _)| watched.contains(session));
        let mut stale = Vec::new();
        for (&pgid, &(session, start)) in &self.groups {
            // A leader that started at another time is a new process with
            // the old pid, in a group of its own.
            let leader = match tree.get(&pgid) {
                Some((_, info)) => Some(info.start),
                None => procs.info(pgid).map(|info| info.start),
            };
            if leader.is_some_and(|at| at != start) {
                stale.push(pgid);
                continue;
            }
            let members = procs.group(pgid);
            if members.is_empty() {
                stale.push(pgid);
            }
            for member in members {
                if tree.len() >= MAX_TREE || tree.contains_key(&member) {
                    continue;
                }
                let orphan = procs.info(member).filter(|info| procs.left(info, pgid));
                if let Some(info) = orphan {
                    tree.insert(member, (session, info));
                    queue.push_back(member);
                }
            }
        }
        for pgid in stale {
            self.groups.remove(&pgid);
        }
        walk(procs, &mut tree, &mut queue);
        tree
    }

    /// Keeps what `tree` found for the next walk.
    fn remember(&mut self, tree: Tree) {
        self.known = tree
            .into_iter()
            .map(|(pid, (session, info))| {
                let known = Known {
                    start: info.start,
                    session,
                };
                (pid, known)
            })
            .collect();
        let known = &self.known;
        self.commands
            .retain(|pid, (start, _, _)| known.get(pid).is_some_and(|known| known.start == *start));
    }

    fn command(&mut self, procs: &impl Procs, pid: u32, info: &Info) -> String {
        if let Some((start, name, command)) = self.commands.get(&pid)
            && *start == info.start
            && *name == info.name
        {
            return command.clone();
        }
        let command = procs.command(pid).unwrap_or_default();
        self.commands
            .insert(pid, (info.start, info.name.clone(), command.clone()));
        command
    }
}

/// The CLI of the holder at `holder`: the child it started first.
fn cli_of(tree: &Tree, holder: u32) -> Option<u32> {
    tree.iter()
        .filter(|(_, (_, info))| info.ppid == holder)
        .min_by_key(|(pid, (_, info))| (info.start, **pid))
        .map(|(pid, _)| *pid)
}

/// Adds the descendants of every process in `queue` to `tree`.
fn walk(procs: &impl Procs, tree: &mut Tree, queue: &mut VecDeque<u32>) {
    while let Some(pid) = queue.pop_front() {
        let session = tree[&pid].0;
        for child in procs.children(pid) {
            if tree.len() >= MAX_TREE {
                queue.clear();
                return;
            }
            if tree.contains_key(&child) {
                continue;
            }
            if let Some(info) = procs.info(child).filter(|info| info.ppid == pid) {
                tree.insert(child, (session, info));
                queue.push_back(child);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::net::Ipv4Addr;

    use maxhq_protocol::guest::GuestPort;
    use maxhq_protocol::ids::AgentId;

    use super::*;

    const NOW: Duration = Duration::from_secs(1000);

    impl Memory {
        /// The ports of one poll.
        pub(crate) fn scan(
            &mut self,
            procs: &impl Procs,
            holders: &[WatchedHolder],
        ) -> Vec<GuestPort> {
            self.poll(procs, holders, NOW).ports
        }
    }

    /// A process table, which notes each pid it's asked about.
    #[derive(Default)]
    struct Table {
        procs: HashMap<u32, (Info, Vec<(IpAddr, u16)>)>,
        /// Command lines that differ from `run <pid>`.
        commands: HashMap<u32, String>,
        asked: RefCell<HashSet<u32>>,
        /// Whose children it was asked for, each time.
        walked: RefCell<Vec<u32>>,
    }

    impl Table {
        fn add(&mut self, pid: u32, ppid: u32, pgid: u32, start: u64, ports: &[u16]) {
            let info = Info {
                ppid,
                pgid,
                start: (start, 0),
                name: format!("p{pid}"),
            };
            let ports = ports
                .iter()
                .map(|port| (IpAddr::V4(Ipv4Addr::LOCALHOST), *port))
                .collect();
            self.procs.insert(pid, (info, ports));
        }
    }

    impl Procs for Table {
        fn info(&self, pid: u32) -> Option<Info> {
            self.asked.borrow_mut().insert(pid);
            self.procs.get(&pid).map(|(info, _)| info.clone())
        }
        fn children(&self, pid: u32) -> Vec<u32> {
            self.walked.borrow_mut().push(pid);
            let mut pids: Vec<u32> = self
                .procs
                .iter()
                .filter(|(_, (info, _))| info.ppid == pid)
                .map(|(pid, _)| *pid)
                .collect();
            pids.sort_unstable();
            pids
        }
        fn group(&self, pgid: u32) -> Vec<u32> {
            self.procs
                .iter()
                .filter(|(_, (info, _))| info.pgid == pgid)
                .map(|(pid, _)| *pid)
                .collect()
        }
        fn listeners(&self, pid: u32) -> Vec<(IpAddr, u16)> {
            self.asked.borrow_mut().insert(pid);
            self.procs
                .get(&pid)
                .map(|(_, ports)| ports.clone())
                .unwrap_or_default()
        }
        fn command(&self, pid: u32) -> Option<String> {
            Some(
                self.commands
                    .get(&pid)
                    .cloned()
                    .unwrap_or_else(|| format!("run {pid}")),
            )
        }
        fn usage(&self, pid: u32) -> Option<(u64, u64)> {
            Some((u64::from(pid) * 10, u64::from(pid) * 1024))
        }
        /// As on macOS: launchd took it, and it kept the group.
        fn left(&self, info: &Info, pgid: u32) -> bool {
            info.ppid == 1 && info.pgid == pgid
        }
    }

    fn holder() -> WatchedHolder {
        WatchedHolder {
            session: SessionId::derive("s"),
            agent: Some(AgentId::derive("a")),
            pid: 50,
        }
    }

    /// A holder, its CLI with a listener of its own, a dev server under
    /// the CLI's shell, and a stranger.
    fn table() -> Table {
        let mut t = Table::default();
        t.add(50, 1, 50, 90, &[]);
        t.add(51, 50, 51, 100, &[41_000]);
        t.add(60, 51, 60, 200, &[]);
        t.add(61, 60, 60, 210, &[5173]);
        t.add(80, 1, 80, 10, &[5432]);
        t
    }

    /// [`table`] with a second holder, whose shell runs a server too.
    fn two_trees() -> (Table, [WatchedHolder; 2]) {
        let mut t = table();
        t.add(90, 1, 90, 95, &[]);
        t.add(91, 90, 91, 400, &[]);
        t.add(92, 91, 91, 410, &[8080]);
        let other = WatchedHolder {
            session: SessionId::derive("o"),
            agent: Some(AgentId::derive("b")),
            pid: 90,
        };
        (t, [holder(), other])
    }

    fn numbers(ports: &[GuestPort]) -> Vec<u16> {
        ports.iter().map(|port| port.port).collect()
    }

    #[test]
    fn the_holders_tree_shows_but_not_its_cli_or_strangers() {
        let t = table();
        let mut memory = Memory::new(99);
        let ports = memory.scan(&t, &[holder()]);
        assert_eq!(numbers(&ports), [5173]);
        let found = ports[0].process.as_ref().unwrap();
        assert_eq!(
            (found.pid, found.name.as_str(), found.command.as_str()),
            (61, "p61", "run 61")
        );
        assert_eq!(ports[0].session, Some(SessionId::derive("s")));
        assert!(
            !t.asked.borrow().contains(&80),
            "a process outside the tree was asked about"
        );
    }

    #[test]
    fn a_server_whose_parent_exits_stays_while_it_runs() {
        let mut t = table();
        let mut memory = Memory::new(99);
        memory.scan(&t, &[holder()]);
        // The shell exits, and the server moves to launchd in a group of
        // its own.
        t.procs.remove(&60);
        t.add(61, 1, 61, 210, &[5173]);
        assert_eq!(numbers(&memory.scan(&t, &[holder()])), [5173]);
        // A new process with the same pid isn't the server.
        t.add(61, 1, 61, 999, &[5173]);
        assert!(memory.scan(&t, &[holder()]).is_empty());
        assert!(memory.scan(&table(), &[]).is_empty());
        assert!(memory.known.is_empty());
    }

    #[test]
    fn a_server_left_in_a_trees_group_is_found_unseen() {
        let mut t = table();
        // The shell's group outlives it, with a server launchd took.
        t.add(70, 1, 60, 300, &[3000]);
        // A stranger in a group the tree never made.
        t.add(81, 1, 80, 20, &[8080]);
        let mut memory = Memory::new(99);
        assert_eq!(numbers(&memory.scan(&t, &[holder()])), [3000, 5173]);
        assert!(!t.asked.borrow().contains(&81));
    }

    #[test]
    fn the_running_list_has_the_tree_and_its_group_but_not_the_holder() {
        let mut t = table();
        t.add(70, 1, 60, 300, &[3000]);
        let mut memory = Memory::new(99);
        let listed = memory.processes(&t, &holder(), NOW);
        let rows: Vec<(u32, bool, Vec<u16>)> = listed
            .iter()
            .map(|process| (process.pid, process.cli, process.ports.clone()))
            .collect();
        assert_eq!(
            rows,
            [
                (51, true, vec![41_000]),
                (60, false, vec![]),
                (61, false, vec![5173]),
                (70, false, vec![3000]),
            ]
        );
        let server = &listed[2];
        assert_eq!(
            (server.parent, server.name.as_str(), server.command.as_str()),
            (60, "p61", "run 61")
        );
        assert_eq!(
            (server.start, server.run_ms, server.cpu_ms, server.memory),
            (210_000_000, 790_000, 610, 61 * 1024)
        );
        assert!(
            !t.asked.borrow().contains(&80),
            "a process outside the tree was asked about"
        );
    }

    #[test]
    fn a_process_that_execs_shows_its_new_command() {
        let mut t = table();
        t.commands.insert(61, "sh -c serve".into());
        let mut memory = Memory::new(99);
        let command = |memory: &mut Memory, t: &Table| {
            let listed = memory.processes(t, &holder(), NOW);
            listed[2].command.clone()
        };
        assert_eq!(command(&mut memory, &t), "sh -c serve");
        // Read once while the process runs as it was.
        t.commands.insert(61, "changed".into());
        assert_eq!(command(&mut memory, &t), "sh -c serve");
        // The shell execs the server: same pid and start, a new name.
        t.procs.get_mut(&61).unwrap().0.name = "serve".into();
        t.commands.insert(61, "serve --port 5173".into());
        assert_eq!(command(&mut memory, &t), "serve --port 5173");
    }

    #[test]
    fn one_poll_walks_each_tree_once_for_every_holder() {
        let (t, holders) = two_trees();
        let mut memory = Memory::new(99);
        let polled = memory.poll(&t, &holders, NOW);
        let mut walked = t.walked.take();
        walked.sort_unstable();
        assert_eq!(walked, [50, 51, 60, 61, 90, 91, 92]);

        assert_eq!(numbers(&polled.ports), [5173, 8080]);
        for holder in &holders {
            assert_eq!(
                polled.processes[&holder.session],
                memory.processes(&t, holder, NOW),
                "as the Running list gives them"
            );
        }
    }

    #[test]
    fn listing_one_holder_keeps_what_the_poll_remembers_of_the_others() {
        let (mut t, [_, other]) = two_trees();
        let mut memory = Memory::new(99);
        memory.scan(&t, &[holder(), other.clone()]);
        // The shell exits between polls, and launchd takes the server.
        t.procs.remove(&60);
        t.add(61, 1, 61, 210, &[5173]);
        let listed = memory.processes(&t, &other, NOW);
        let pids: Vec<u32> = listed.iter().map(|process| process.pid).collect();
        assert_eq!(pids, [91, 92]);
        assert_eq!(numbers(&memory.scan(&t, &[holder(), other])), [5173, 8080]);
    }
}
