// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Processes: a group of their own that one call stops, a program that
//! outlives `maxd`, and what a process ID runs.
//!
//! A group is a process group on Unix. On Windows it's a Job Object that
//! [`adopt`] puts the child in before it runs, since Windows has no
//! process groups that a signal reaches.

use std::future::Future;
use std::io;
use std::path::PathBuf;
use std::time::{Duration, SystemTime};

pub mod args;
#[cfg(all(unix, any(target_os = "linux", test)))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as imp;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

/// How to stop a process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    /// Asks it to end, as `SIGTERM` does, so it can clean up.
    Soft,
    /// Ends it at once, as `SIGKILL` does.
    Hard,
}

impl Stop {
    /// The gentlest stop this OS sends one process: [`Stop::Soft`] on
    /// Unix, and [`Stop::Hard`] on Windows, which can't ask one process
    /// to end.
    pub const GENTLEST: Self = imp::GENTLEST;
}

/// Starts a command's child in a group of its own, so [`stop_group`]
/// reaches whatever it starts and a signal to this process's group
/// doesn't reach it. Hand the child to [`adopt`] once it started: on
/// Windows it starts suspended, and runs only once it's in its job. This
/// sets the command's creation flags there, so a caller with flags of its
/// own passes [`GROUP_FLAGS`] with them instead.
pub trait GroupExt {
    /// Makes the child the leader of a new group.
    fn own_group(&mut self) -> &mut Self;

    /// Makes the child the leader of a new session, which is a group of its
    /// own too, with no terminal. What asks for a password at one, as
    /// `sudo` and `ssh` do, then fails at once, where in a group alone it
    /// would wait for an answer at the terminal this process runs in, if it
    /// has one. Windows has no sessions, so there it's
    /// [`GroupExt::own_group`].
    fn own_session(&mut self) -> &mut Self;
}

impl GroupExt for std::process::Command {
    fn own_group(&mut self) -> &mut Self {
        imp::own_group(self)
    }

    fn own_session(&mut self) -> &mut Self {
        imp::own_session(self)
    }
}

impl GroupExt for tokio::process::Command {
    fn own_group(&mut self) -> &mut Self {
        imp::own_group_tokio(self)
    }

    fn own_session(&mut self) -> &mut Self {
        imp::own_session(self.as_std_mut());
        self
    }
}

/// The creation flags [`GroupExt::own_group`] sets, for a command that
/// sets flags of its own too.
#[cfg(windows)]
pub use windows::GROUP_FLAGS;

/// The processes in a group [`adopt`] made on Windows, which a reader of
/// a process tree asks for since an orphan there keeps its dead parent's
/// ID. Unix finds a group by its ID instead.
#[cfg(windows)]
pub use windows::group_members;

/// A group [`adopt`] took charge of. [`stop_group`] reaches the group
/// while this is held. Dropping it leaves the group running and frees
/// what this process kept to find it: a Job Object's handle on Windows,
/// nothing on Unix.
#[must_use = "the group can't be stopped once this is dropped"]
#[derive(Debug)]
pub struct Group {
    _kept: imp::Kept,
}

/// Takes charge of the group `leader` leads, a child just started through
/// [`GroupExt::own_group`], so [`stop_group`] can stop it while the
/// [`Group`] is held. On Windows this puts the child in a job of its own
/// and then lets it run, so nothing it starts is outside the job. Unix
/// made the group as the child started, so this does nothing there.
///
/// On an error the child was stopped before it ran anything.
pub fn adopt(leader: u32) -> io::Result<Group> {
    imp::adopt(leader).map(|kept| Group { _kept: kept })
}

/// Stops every process in the group `leader` leads.
///
/// On Windows a soft stop is a Ctrl-Break to the group, which only a
/// group started through [`GroupExt::own_group`] on this process's
/// console gets, and only while its leader runs. Otherwise the call
/// fails, so the caller can stop the group hard.
pub fn stop_group(leader: u32, how: Stop) -> io::Result<()> {
    imp::stop_group(leader, how)
}

/// Stops the process `pid` alone. Windows can't ask one process to end,
/// so a soft stop fails there with [`io::ErrorKind::Unsupported`].
pub fn stop(pid: u32, how: Stop) -> io::Result<()> {
    imp::stop(pid, how)
}

/// Starts `command` in a group of its own and lets it run on after this
/// process exits. It's never waited for. The caller picks its stdio.
pub fn spawn_detached(command: &mut std::process::Command) -> io::Result<()> {
    imp::spawn_detached(command)
}

/// Whether a process `pid` is there, including one of another user's.
pub fn alive(pid: u32) -> bool {
    imp::alive(pid)
}

/// When the process `pid` started, as a number that only compares: a
/// process that later gets the same ID has another. `None` when there's
/// no such process, or the system doesn't say. On Windows it's the
/// process's creation time in 100 ns units since 1601, which
/// `win::process::time_of` turns into a time.
pub fn started(pid: u32) -> Option<u64> {
    imp::started(pid)
}

/// The time the process `pid` started, to within a second, as the clock
/// stands now. `None` when there's no such process, or the system doesn't
/// say.
pub fn started_at(pid: u32) -> Option<SystemTime> {
    imp::started_at(pid)
}

/// The program the process `pid` runs, as the system names it. Links
/// aren't resolved, and on Linux a program replaced while it runs ends
/// in ` (deleted)`.
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    imp::exe_of(pid)
}

/// One process in a [`list`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listed {
    pub pid: u32,
    /// The process that started it, or the one that took it in once that
    /// one ended. Windows gives an orphan no new parent, so there this one
    /// may have ended, and its ID may name a later process.
    pub parent: u32,
    /// The program's file name, such as `codex`, or `codex.exe` on
    /// Windows. Unix keeps its first 15 characters, and names the file a
    /// link leads to rather than the link.
    pub name: String,
}

/// Every process that runs now, other users' included. It asks the system
/// itself and starts nothing, so a poll can afford it.
pub fn list() -> io::Result<Vec<Listed>> {
    imp::list()
}

/// Process `pid`'s arguments, the program first. `None` when there's no
/// such process, or it's one this user may not ask about.
pub fn args_of(pid: u32) -> Option<Vec<String>> {
    imp::args_of(pid)
}

/// The working folder of process `pid`, when it's this user's.
#[cfg(unix)]
pub fn cwd_of(pid: u32) -> Option<PathBuf> {
    imp::cwd_of(pid)
}

/// The files and folders process `pid` holds open, one entry for each
/// descriptor. It fails when the process ended or is another user's.
/// Windows can't list them, and says who holds one file instead, through
/// `win::process::holding`.
#[cfg(unix)]
pub fn open_files(pid: u32) -> io::Result<Vec<PathBuf>> {
    imp::open_files(pid)
}

/// The descriptors of process `pid` that are sockets.
#[cfg(target_os = "macos")]
pub use macos::sockets;

/// Process `pid`'s arguments joined by spaces, or `None` when there's no
/// such process.
pub async fn cmdline(pid: u32) -> io::Result<Option<String>> {
    imp::cmdline(pid).await
}

/// Whether this process runs as root, or elevated on Windows: what a
/// file it makes may be out of the user's reach.
pub fn is_root() -> bool {
    imp::is_root()
}

/// This process's real user and group IDs. Windows has none, so it's
/// `None` there.
pub fn own_ids() -> Option<(u32, u32)> {
    imp::own_ids()
}

/// The user this process runs as, named the way a process list names a
/// process's user: the real uid on Unix and the SID on Windows.
pub fn user_id() -> Option<String> {
    imp::user_id()
}

/// Raises this process's soft limit on open files as far as the system
/// lets it. launchd and systemd start `maxd` low, and every agent, link and
/// client counts against it. Windows has no such limit on handles.
pub fn raise_open_files() -> io::Result<()> {
    imp::raise_open_files()
}

/// What this process's stderr writes to, as a file of its own, such as the
/// log a service manager opened for it.
pub fn stderr_file() -> io::Result<std::fs::File> {
    imp::stderr_file()
}

/// Points this process's stdout and stderr at `file`, so what it writes
/// from now on goes there. On Windows, whose launcher hands `maxd` its log,
/// it's unsupported.
pub fn send_output_to(file: &std::fs::File) -> io::Result<()> {
    imp::send_output_to(file)
}

/// How often a start is tried again while its program is busy, and how
/// long apart.
const BUSY_TRIES: u32 = 10;
const BUSY_WAIT: Duration = Duration::from_millis(20);

/// Starts a process with `start`, trying again for a moment while Linux
/// says its program is busy. A child that another thread forks while the
/// program file is still open for writing holds it open until that child
/// execs, and Linux won't run the file until then.
pub async fn retry_busy<T, Fut>(mut start: impl FnMut() -> Fut) -> io::Result<T>
where
    Fut: Future<Output = io::Result<T>>,
{
    let mut tries = 0;
    loop {
        match start().await {
            Err(err) if busy(&err, &mut tries) => tokio::time::sleep(BUSY_WAIT).await,
            started => return started,
        }
    }
}

/// [`retry_busy`] for a start that blocks the thread.
pub fn retry_busy_blocking<T>(mut start: impl FnMut() -> io::Result<T>) -> io::Result<T> {
    let mut tries = 0;
    loop {
        match start() {
            Err(err) if busy(&err, &mut tries) => std::thread::sleep(BUSY_WAIT),
            started => return started,
        }
    }
}

/// Whether a start that failed with `err` goes again, counting it in
/// `tries`.
fn busy(err: &io::Error, tries: &mut u32) -> bool {
    let again = err.kind() == io::ErrorKind::ExecutableFileBusy && *tries < BUSY_TRIES;
    *tries += u32::from(again);
    again
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_busy_program_is_tried_again_for_a_while() {
        let busy = || io::Error::from(io::ErrorKind::ExecutableFileBusy);
        let mut calls = 0;
        let started = retry_busy_blocking(|| {
            calls += 1;
            if calls < 3 {
                Err(busy())
            } else {
                Ok(calls)
            }
        });
        assert_eq!(started.unwrap(), 3);

        calls = 0;
        let started: io::Result<()> = retry_busy_blocking(|| {
            calls += 1;
            Err(busy())
        });
        assert_eq!(
            started.unwrap_err().kind(),
            io::ErrorKind::ExecutableFileBusy
        );
        assert_eq!(calls, BUSY_TRIES + 1);

        calls = 0;
        let started: io::Result<()> = retry_busy_blocking(|| {
            calls += 1;
            Err(io::ErrorKind::NotFound.into())
        });
        assert_eq!(started.unwrap_err().kind(), io::ErrorKind::NotFound);
        assert_eq!(calls, 1, "only a busy program goes again");
    }

    #[test]
    fn this_process_is_alive_and_runs_its_program() {
        let me = std::process::id();
        assert!(alive(me));
        let exe = exe_of(me).expect("this process's program");
        let expected = std::env::current_exe().unwrap();
        assert_eq!(
            exe.canonicalize().unwrap(),
            expected.canonicalize().unwrap()
        );
    }

    #[test]
    fn this_process_is_listed_with_its_arguments() {
        let me = std::process::id();
        let found = list().unwrap();
        let mine = found.iter().find(|process| process.pid == me);
        let mine = mine.expect("this process is in the list");
        assert!(
            found.iter().any(|process| process.pid == mine.parent) || cfg!(windows),
            "its parent runs too"
        );
        let exe = std::env::current_exe().unwrap();
        let name = exe.file_name().unwrap().to_str().unwrap();
        assert!(
            !mine.name.is_empty() && name.starts_with(&mine.name),
            "{mine:?}"
        );
        assert_eq!(args_of(me).unwrap(), std::env::args().collect::<Vec<_>>());
    }

    #[cfg(unix)]
    #[test]
    fn a_files_holder_lists_it_until_it_closes() {
        let me = std::process::id();
        let path = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("maxhq-os-open-{me}"));
        let file = std::fs::File::create(&path).unwrap();
        assert!(open_files(me).unwrap().contains(&path));
        drop(file);
        assert!(!open_files(me).unwrap().contains(&path));
        std::fs::remove_file(&path).unwrap();
        assert_eq!(cwd_of(me), Some(std::env::current_dir().unwrap()));
        // No process has an ID this high.
        assert!(open_files(999_999_999).is_err());
    }

    #[test]
    fn a_process_that_ended_isnt_alive() {
        let _forks = crate::forks();
        let mut child = if cfg!(windows) {
            let mut command = std::process::Command::new("cmd");
            command.args(["/c", "exit"]);
            command
        } else {
            std::process::Command::new("true")
        }
        .spawn()
        .unwrap();
        let pid = child.id();
        child.wait().unwrap();
        // Reaped, so the ID is free. Another process could take it in
        // the meantime, but not usually this soon.
        assert!(!alive(pid));
    }

    #[test]
    fn root_is_known() {
        // Whatever the answer, asking doesn't fail.
        let _ = is_root();
    }

    #[test]
    fn this_user_is_known() {
        assert_eq!(own_ids().is_some(), cfg!(unix));
        let user = user_id().expect("this user");
        if let Some((uid, _)) = own_ids() {
            assert_eq!(user, uid.to_string());
        } else {
            assert!(user.starts_with("S-1-"), "{user}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_group_stops_together() {
        let _forks = crate::forks();
        crate::block_on(async {
            let mut child = tokio::process::Command::new("sleep")
                .arg("30")
                .own_group()
                .spawn()
                .unwrap();
            let pid = child.id().unwrap();
            let _group = adopt(pid).unwrap();
            assert_eq!(cmdline(pid).await.unwrap().as_deref(), Some("sleep 30"));
            stop_group(pid, Stop::Hard).unwrap();
            assert!(!child.wait().await.unwrap().success());
        });
    }

    #[cfg(unix)]
    #[test]
    fn a_session_of_its_own_has_no_terminal_and_stops_together() {
        let _forks = crate::forks();
        crate::block_on(async {
            let mut child = tokio::process::Command::new("sleep")
                .arg("30")
                .own_session()
                .spawn()
                .unwrap();
            let pid = child.id().unwrap();
            let _group = adopt(pid).unwrap();
            let leader = rustix::process::Pid::from_raw(i32::try_from(pid).unwrap());
            assert_eq!(rustix::process::getsid(leader).ok(), leader);
            stop_group(pid, Stop::Hard).unwrap();
            assert!(!child.wait().await.unwrap().success());
        });
    }

    #[test]
    fn a_process_starts_when_its_spawned() {
        let _forks = crate::forks();
        let before = SystemTime::now();
        let mut command = if cfg!(windows) {
            let mut command = std::process::Command::new("ping");
            command.args(["-n", "30", "127.0.0.1"]);
            command
        } else {
            let mut command = std::process::Command::new("sleep");
            command.arg("30");
            command
        };
        let mut child = command.stdout(std::process::Stdio::null()).spawn().unwrap();
        let at = started_at(child.id());
        let after = SystemTime::now();
        child.kill().unwrap();
        child.wait().unwrap();
        let at = at.expect("the system says");
        let slack = Duration::from_secs(1);
        assert!(at + slack >= before && at <= after + slack, "{at:?}");
        assert_eq!(started_at(child.id()), None);
    }

    #[test]
    fn a_start_time_tells_processes_apart() {
        let _forks = crate::forks();
        let me = started(std::process::id());
        if cfg!(any(windows, target_os = "linux", target_os = "macos")) {
            assert!(me.is_some());
        }
        assert_eq!(started(std::process::id()), me);
        let mut child = if cfg!(windows) {
            let mut command = std::process::Command::new("ping");
            command.args(["-n", "30", "127.0.0.1"]);
            command
        } else {
            let mut command = std::process::Command::new("sleep");
            command.arg("30");
            command
        }
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
        let theirs = started(child.id());
        assert_eq!(theirs.is_some(), me.is_some());
        if me.is_some() {
            assert!(theirs >= me);
        }
        let pid = child.id();
        child.kill().unwrap();
        child.wait().unwrap();
        // Windows keeps an ended process while a handle to it is open.
        drop(child);
        assert_eq!(started(pid), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_job_stops_the_whole_tree() {
        let _forks = crate::forks();
        crate::block_on(async {
            // cmd starts a ping of its own, which lands in the job too.
            let mut child = tokio::process::Command::new("cmd")
                .args([
                    "/c",
                    "ping -n 30 127.0.0.1 > nul & ping -n 30 127.0.0.1 > nul",
                ])
                .own_group()
                .spawn()
                .unwrap();
            let pid = child.id().unwrap();
            let _group = adopt(pid).unwrap();
            let line = cmdline(pid).await.unwrap().unwrap();
            assert!(
                line.ends_with("ping -n 30 127.0.0.1 > nul & ping -n 30 127.0.0.1 > nul"),
                "{line}"
            );
            stop_group(pid, Stop::Hard).unwrap();
            let status = child.wait().await.unwrap();
            assert_eq!(status.code(), Some(137));
            assert!(stop_group(pid, Stop::Hard).is_err());
        });
    }

    #[cfg(windows)]
    #[test]
    fn a_group_found_by_name_stops_too() {
        let _forks = crate::forks();
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .own_group()
            .spawn()
            .unwrap();
        let pid = child.id();
        let _group = adopt(pid).unwrap();
        // As a maxd that started later finds it: by its name, not the
        // handle this process kept. This one still holds its own.
        let (job, runs) = super::imp::job_by_name(pid).unwrap();
        assert!(runs);
        drop(job);
        stop_group(pid, Stop::Hard).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(137));
    }

    #[cfg(windows)]
    #[test]
    fn a_groups_members_are_listed() {
        let _forks = crate::forks();
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .own_group()
            .spawn()
            .unwrap();
        let pid = child.id();
        let _group = adopt(pid).unwrap();
        assert_eq!(group_members(pid).unwrap(), vec![pid]);
        stop_group(pid, Stop::Hard).unwrap();
        child.wait().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_child_runs_once_its_adopted() {
        let _forks = crate::forks();
        let mut child = std::process::Command::new("cmd")
            .args(["/c", "exit 3"])
            .own_group()
            .spawn()
            .unwrap();
        // Suspended until it's in its job, so it hasn't ended yet however
        // long this waits.
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(child.try_wait().unwrap().is_none());
        let group = adopt(child.id()).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(3));
        drop(group);
    }

    #[cfg(windows)]
    #[test]
    fn dropping_a_group_frees_its_job() {
        let _forks = crate::forks();
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .own_group()
            .spawn()
            .unwrap();
        let pid = child.id();
        let group = adopt(pid).unwrap();
        assert!(super::imp::kept(pid));
        drop(group);
        assert!(!super::imp::kept(pid));
        // The group runs on without it.
        assert!(alive(pid));
        stop(pid, Stop::Hard).unwrap();
        child.wait().unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn one_process_stops_hard_but_not_soft() {
        let _forks = crate::forks();
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let pid = child.id();
        assert_eq!(
            stop(pid, Stop::Soft).unwrap_err().kind(),
            io::ErrorKind::Unsupported
        );
        assert!(alive(pid));
        assert_eq!(Stop::GENTLEST, Stop::Hard, "the stop it can send");
        stop(pid, Stop::Hard).unwrap();
        assert_eq!(child.wait().unwrap().code(), Some(137));
        assert_eq!(
            stop(u32::MAX - 3, Stop::Hard).unwrap_err().kind(),
            io::ErrorKind::NotFound
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_command_line_comes_back_as_its_arguments() {
        let _forks = crate::forks();
        let dir = std::env::temp_dir().join("maxhq os args");
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30"])
            .arg(&dir)
            .arg("127.0.0.1")
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let line = crate::block_on(cmdline(child.id())).unwrap().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        assert!(
            line.ends_with(&format!("-n 30 {} 127.0.0.1", dir.display())),
            "{line}"
        );
        assert_eq!(crate::block_on(cmdline(u32::MAX - 3)).unwrap(), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_detached_program_starts() {
        let _forks = crate::forks();
        let mut command = std::process::Command::new("cmd");
        command
            .args(["/c", "exit"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        spawn_detached(&mut command).unwrap();
    }
}
