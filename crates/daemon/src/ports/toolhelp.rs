// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Windows port detection for host folder agents. One process snapshot
//! per poll gives every process's parent and program, and the IP Helper
//! API's table of listening TCP sockets gives each socket's process. The
//! walk of the holders' trees and what it remembers live in
//! [`super::tree`], as on macOS; this answers its questions.
//!
//! Windows gives an orphan no new parent: a process keeps the ID of the
//! one that started it, which may have exited and whose ID may since name
//! a later process. So a parent counts only while it runs and if it
//! started no later than its child. A process that left its parent still
//! counts while it stays in the job a holder put its CLI in, as a process
//! group does on macOS. A job is found by its leader's ID and start time,
//! so once the CLI exits, the job's other members count only if an
//! earlier poll saw them.

use std::cell::{OnceCell, RefCell};
use std::collections::HashMap;
use std::net::IpAddr;

use super::processes::without_exe;
use super::tree::{Info, Procs, Start};

#[cfg(windows)]
pub use self::system::Toolhelp;

/// The console host Windows starts beside a console program that runs
/// without a window, as holders and CLIs do. It's the first child a
/// holder has, so it would pass for the CLI, and it does no work of its
/// own, so it's left out of every tree.
const CONSOLE_HOST: &str = "conhost.exe";

/// One process in a snapshot.
struct Entry {
    pid: u32,
    /// The process that started it, which may have exited since.
    parent: u32,
    /// Its program's file name, such as `node.exe`.
    exe: String,
}

/// What the Windows reader asks the system. The system answers on
/// Windows, and tests answer from a table.
trait Os {
    /// Every process that runs now.
    fn processes(&self) -> Vec<Entry>;
    /// When `pid` started, while it runs.
    fn started(&self, pid: u32) -> Option<Start>;
    /// The processes in the job `leader` leads, when it leads one MaxHQ
    /// made.
    fn job(&self, leader: u32) -> Option<Vec<u32>>;
    /// Every listening TCP socket, with the process it belongs to.
    fn listeners(&self) -> Vec<(IpAddr, u16, u32)>;
    fn command(&self, pid: u32) -> Option<String>;
    /// The CPU time it has used in milliseconds, and its memory in bytes.
    fn usage(&self, pid: u32) -> Option<(u64, u64)>;
}

/// Each process's parent and name, and each one's children, from one
/// snapshot.
#[derive(Default)]
struct Snapshot {
    processes: HashMap<u32, (u32, String)>,
    children: HashMap<u32, Vec<u32>>,
}

/// What one poll asks the system, each thing at most once: the walk asks
/// about a process several times, and a snapshot or a socket table covers
/// every process at once.
struct Poll<'a, O> {
    os: &'a O,
    snapshot: OnceCell<Snapshot>,
    starts: RefCell<HashMap<u32, Option<Start>>>,
    jobs: RefCell<HashMap<u32, Option<Vec<u32>>>>,
    listeners: OnceCell<HashMap<u32, Vec<(IpAddr, u16)>>>,
}

impl<'a, O: Os> Poll<'a, O> {
    fn new(os: &'a O) -> Self {
        Self {
            os,
            snapshot: OnceCell::new(),
            starts: RefCell::new(HashMap::new()),
            jobs: RefCell::new(HashMap::new()),
            listeners: OnceCell::new(),
        }
    }

    fn snapshot(&self) -> &Snapshot {
        self.snapshot.get_or_init(|| {
            let mut snapshot = Snapshot::default();
            for entry in self.os.processes() {
                if entry.exe.eq_ignore_ascii_case(CONSOLE_HOST) {
                    continue;
                }
                let name = without_exe(&entry.exe).to_owned();
                snapshot.processes.insert(entry.pid, (entry.parent, name));
                snapshot
                    .children
                    .entry(entry.parent)
                    .or_default()
                    .push(entry.pid);
            }
            snapshot
        })
    }

    fn started(&self, pid: u32) -> Option<Start> {
        *self
            .starts
            .borrow_mut()
            .entry(pid)
            .or_insert_with(|| self.os.started(pid))
    }

    fn job(&self, leader: u32) -> Option<Vec<u32>> {
        self.jobs
            .borrow_mut()
            .entry(leader)
            .or_insert_with(|| self.os.job(leader))
            .clone()
    }
}

impl<O: Os> Procs for Poll<'_, O> {
    fn info(&self, pid: u32) -> Option<Info> {
        let (parent, name) = self.snapshot().processes.get(&pid)?;
        let start = self.started(pid)?;
        // A later process with the parent's ID isn't the parent.
        let ppid = if self.snapshot().processes.contains_key(parent)
            && self.started(*parent).is_some_and(|at| at <= start)
        {
            *parent
        } else {
            0
        };
        // A process leads a group when it leads a job, so the walk
        // remembers the job as it does a process group on macOS.
        let pgid = if self.job(pid).is_some() { pid } else { 0 };
        Some(Info {
            ppid,
            pgid,
            start,
            name: name.clone(),
        })
    }

    fn children(&self, pid: u32) -> Vec<u32> {
        self.snapshot()
            .children
            .get(&pid)
            .cloned()
            .unwrap_or_default()
    }

    fn group(&self, pgid: u32) -> Vec<u32> {
        self.job(pgid).unwrap_or_default()
    }

    fn listeners(&self, pid: u32) -> Vec<(IpAddr, u16)> {
        self.listeners
            .get_or_init(|| {
                let mut by_pid: HashMap<u32, Vec<(IpAddr, u16)>> = HashMap::new();
                for (ip, port, pid) in self.os.listeners() {
                    by_pid.entry(pid).or_default().push((ip, port));
                }
                by_pid
            })
            .get(&pid)
            .cloned()
            .unwrap_or_default()
    }

    fn command(&self, pid: u32) -> Option<String> {
        self.os.command(pid)
    }

    fn usage(&self, pid: u32) -> Option<(u64, u64)> {
        self.os.usage(pid)
    }

    /// Only a tree process or its descendants join a job, so every member
    /// left a tree process.
    fn left(&self, _info: &Info, _pgid: u32) -> bool {
        true
    }
}

/// The scanner itself, which asks Windows.
#[cfg(windows)]
mod system {
    use std::net::IpAddr;
    use std::time::UNIX_EPOCH;

    use maxhq_os::win::{ip, process};
    use maxhq_protocol::guest::{GuestPort, WatchedHolder};
    use maxhq_protocol::processes::AgentProcess;
    use tracing::debug;

    use super::super::tree::{since_1970, Memory, Start};
    use super::super::{Polled, Scanner};
    use super::{Entry, Os, Poll};
    use crate::diagnostics::mask::masked_args;

    /// Finds listening ports in the trees of the holders it's given.
    pub struct Toolhelp {
        memory: Memory,
    }

    impl Toolhelp {
        /// Remembers nothing yet. The sockets of this process never show.
        pub fn new() -> Self {
            Self {
                memory: Memory::new(std::process::id()),
            }
        }
    }

    impl Default for Toolhelp {
        fn default() -> Self {
            Self::new()
        }
    }

    impl Scanner for Toolhelp {
        fn scan(&mut self, holders: &[WatchedHolder]) -> Vec<GuestPort> {
            self.poll(holders).ports
        }

        fn processes(&mut self, holder: &WatchedHolder) -> Vec<AgentProcess> {
            self.memory
                .processes(&Poll::new(&System), holder, since_1970())
        }

        fn poll(&mut self, holders: &[WatchedHolder]) -> Polled {
            self.memory.poll(&Poll::new(&System), holders, since_1970())
        }
    }

    /// The system's answers.
    struct System;

    impl Os for System {
        fn processes(&self) -> Vec<Entry> {
            match process::processes() {
                Ok(list) => list
                    .into_iter()
                    .map(|entry| Entry {
                        pid: entry.pid,
                        parent: entry.parent,
                        exe: entry.exe,
                    })
                    .collect(),
                Err(error) => {
                    debug!(%error, "couldn't list the processes for the port poll");
                    Vec::new()
                }
            }
        }

        fn started(&self, pid: u32) -> Option<Start> {
            let since = process::time_of(maxhq_os::proc::started(pid)?)
                .duration_since(UNIX_EPOCH)
                .ok()?;
            Some((since.as_secs(), u64::from(since.subsec_micros())))
        }

        fn job(&self, leader: u32) -> Option<Vec<u32>> {
            maxhq_os::proc::group_members(leader).ok()
        }

        fn listeners(&self) -> Vec<(IpAddr, u16, u32)> {
            match ip::listeners() {
                Ok(found) => found
                    .into_iter()
                    .map(|socket| (socket.address, socket.port, socket.pid))
                    .collect(),
                Err(error) => {
                    debug!(%error, "couldn't read the listening sockets");
                    Vec::new()
                }
            }
        }

        fn command(&self, pid: u32) -> Option<String> {
            let line = process::command_line(process::open(pid).ok()?).ok()?;
            Some(masked_args(maxhq_os::proc::args::split(&line).iter()))
        }

        fn usage(&self, pid: u32) -> Option<(u64, u64)> {
            let handle = process::open(pid).ok()?;
            let cpu = process::times(&handle).ok()?.cpu.as_millis();
            let memory = process::memory(&handle).ok()?;
            Some((u64::try_from(cpu).unwrap_or(u64::MAX), memory))
        }
    }
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;
    use std::time::Duration;

    use maxhq_protocol::guest::{GuestPort, WatchedHolder};
    use maxhq_protocol::ids::{AgentId, SessionId};

    use super::super::tree::Memory;
    use super::*;

    /// A process table: each process's parent, program, start, job and
    /// ports.
    #[derive(Default)]
    struct Table {
        procs: HashMap<u32, (u32, String, u64, Vec<u16>)>,
        jobs: HashMap<u32, Vec<u32>>,
        snapshots: RefCell<u32>,
    }

    impl Table {
        fn add(&mut self, pid: u32, parent: u32, exe: &str, start: u64, ports: &[u16]) {
            self.procs
                .insert(pid, (parent, exe.to_owned(), start, ports.to_vec()));
        }
    }

    impl Os for Table {
        fn processes(&self) -> Vec<Entry> {
            *self.snapshots.borrow_mut() += 1;
            let mut list: Vec<Entry> = self
                .procs
                .iter()
                .map(|(pid, (parent, exe, _, _))| Entry {
                    pid: *pid,
                    parent: *parent,
                    exe: exe.clone(),
                })
                .collect();
            list.sort_by_key(|entry| entry.pid);
            list
        }
        fn started(&self, pid: u32) -> Option<Start> {
            self.procs.get(&pid).map(|(_, _, start, _)| (*start, 0))
        }
        fn job(&self, leader: u32) -> Option<Vec<u32>> {
            self.jobs.get(&leader).cloned()
        }
        fn listeners(&self) -> Vec<(IpAddr, u16, u32)> {
            self.procs
                .iter()
                .flat_map(|(pid, (_, _, _, ports))| {
                    ports
                        .iter()
                        .map(|port| (IpAddr::V4(Ipv4Addr::LOCALHOST), *port, *pid))
                })
                .collect()
        }
        fn command(&self, pid: u32) -> Option<String> {
            Some(format!("run {pid}"))
        }
        fn usage(&self, pid: u32) -> Option<(u64, u64)> {
            Some((u64::from(pid), 1024))
        }
    }

    fn holder() -> WatchedHolder {
        WatchedHolder {
            session: SessionId::derive("s"),
            agent: Some(AgentId::derive("a")),
            pid: 50,
        }
    }

    /// A holder and its console host, its CLI in a job with a listener of
    /// its own, a dev server under the CLI's shell, and a stranger.
    fn table() -> Table {
        let mut t = Table::default();
        t.add(4, 0, "System", 1, &[445]);
        t.add(50, 4, "maxhq-hold.exe", 90, &[]);
        t.add(52, 50, "conhost.exe", 95, &[]);
        t.add(51, 50, "node.exe", 100, &[41_000]);
        t.add(60, 51, "bash.exe", 200, &[]);
        t.add(61, 60, "Node.EXE", 210, &[5173]);
        t.add(80, 4, "postgres.exe", 10, &[5432]);
        t.jobs.insert(51, vec![51, 60, 61]);
        t
    }

    fn numbers(ports: &[GuestPort]) -> Vec<u16> {
        ports.iter().map(|port| port.port).collect()
    }

    #[test]
    fn the_holders_tree_shows_but_not_its_cli_its_console_or_strangers() {
        let t = table();
        let mut memory = Memory::new(99);
        let ports = memory.scan(&Poll::new(&t), &[holder()]);
        assert_eq!(numbers(&ports), [5173]);
        let found = ports[0].process.as_ref().unwrap();
        assert_eq!((found.pid, found.name.as_str()), (61, "Node"));

        let listed = memory.processes(&Poll::new(&t), &holder(), Duration::from_secs(1000));
        let rows: Vec<(u32, u32, &str, bool)> = listed
            .iter()
            .map(|process| {
                (
                    process.pid,
                    process.parent,
                    process.name.as_str(),
                    process.cli,
                )
            })
            .collect();
        assert_eq!(
            rows,
            [
                (51, 50, "node", true),
                (60, 51, "bash", false),
                (61, 60, "Node", false),
            ]
        );
    }

    #[test]
    fn a_poll_takes_one_snapshot() {
        let t = table();
        Memory::new(99).scan(&Poll::new(&t), &[holder()]);
        assert_eq!(*t.snapshots.borrow(), 1);
    }

    #[test]
    fn a_server_whose_parent_exits_is_found_through_the_job() {
        let mut t = table();
        // The shell exits, and a later process takes its ID. The server
        // keeps the old parent ID, as Windows leaves it.
        t.procs.remove(&60);
        t.add(60, 4, "svchost.exe", 500, &[]);
        t.jobs.insert(51, vec![51, 61]);
        // A scanner that never saw the server finds it in the CLI's job.
        let mut memory = Memory::new(99);
        assert_eq!(numbers(&memory.scan(&Poll::new(&t), &[holder()])), [5173]);
        let listed = memory.processes(&Poll::new(&t), &holder(), Duration::from_secs(1000));
        let server = listed.iter().find(|process| process.pid == 61).unwrap();
        assert_eq!(server.parent, 0);
        assert!(listed.iter().all(|process| process.pid != 60));
    }

    #[test]
    fn a_process_older_than_its_parents_id_is_not_its_child() {
        let mut t = table();
        // Started before the CLI, by an earlier process that had its ID.
        t.add(70, 51, "stale.exe", 20, &[8080]);
        let mut memory = Memory::new(99);
        assert_eq!(numbers(&memory.scan(&Poll::new(&t), &[holder()])), [5173]);
    }

    #[test]
    fn a_server_seen_once_stays_after_the_cli_and_its_job_go() {
        let mut t = table();
        let mut memory = Memory::new(99);
        memory.scan(&Poll::new(&t), &[holder()]);
        // The CLI and its shell exit, so the job has no leader to find it
        // by, but the server runs on.
        t.procs.remove(&51);
        t.procs.remove(&60);
        t.jobs.clear();
        assert_eq!(numbers(&memory.scan(&Poll::new(&t), &[holder()])), [5173]);
        // A later process with the server's ID isn't the server.
        t.add(61, 4, "node.exe", 999, &[5173]);
        assert!(memory.scan(&Poll::new(&t), &[holder()]).is_empty());
    }

    /// A real listener under this process, the holder here, is found with
    /// its process.
    #[cfg(windows)]
    #[test]
    fn a_listener_in_a_real_tree_is_found_with_its_process() {
        use std::io::{BufRead, BufReader};
        use std::process::{Child, Command, Stdio};

        use super::super::Scanner;

        /// Ends the processes the test started, however it ends.
        struct Kill(Vec<Child>);
        impl Drop for Kill {
            fn drop(&mut self) {
                for child in &mut self.0 {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }

        // The holder's first child counts as its CLI, so one comes first.
        let cli = Command::new("ping")
            .args(["-n", "60", "127.0.0.1"])
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        let mut children = Kill(vec![cli]);
        std::thread::sleep(Duration::from_millis(100));
        let script = "$l = [System.Net.Sockets.TcpListener]::new(\
                      [System.Net.IPAddress]::Loopback, 0); $l.Start(); \
                      [Console]::Out.WriteLine($l.LocalEndpoint.Port); \
                      [Console]::Out.Flush(); Start-Sleep -Seconds 60";
        let mut server = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", script])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = server.stdout.take().unwrap();
        let server_pid = server.id();
        children.0.push(server);
        let mut line = String::new();
        BufReader::new(stdout).read_line(&mut line).unwrap();
        let port: u16 = line.trim().parse().unwrap();

        let watched = WatchedHolder {
            session: SessionId::derive("live"),
            agent: Some(AgentId::derive("live")),
            pid: std::process::id(),
        };
        let mut scanner = Toolhelp::new();
        let ports = scanner.scan(std::slice::from_ref(&watched));
        let ours: Vec<&GuestPort> = ports.iter().filter(|found| found.port == port).collect();
        assert_eq!(ours.len(), 1, "{ports:?}");
        assert_eq!(ours[0].bind, maxhq_protocol::model::BindAddress::Loopback);
        let found = ours[0].process.as_ref().unwrap();
        assert_eq!((found.pid, found.name.as_str()), (server_pid, "powershell"));
        assert!(found.command.contains("TcpListener"), "{}", found.command);

        let listed = scanner.processes(&watched);
        let row = listed
            .iter()
            .find(|process| process.pid == server_pid)
            .unwrap();
        assert_eq!(row.ports, [port]);
        assert!(row.memory > 0);
        let age = Duration::from_millis(row.run_ms);
        assert!(age < Duration::from_secs(600), "{age:?}");
        drop(children);
    }
}
