// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Runs a program for what it prints, with a limit on how much it may
//! print and how long it may take. `maxd` reads repositories agents work
//! in, so a program that hangs or never stops printing has to end.

use std::fs::File;
use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::Instant;

use maxhq_os::proc::{self, Group, GroupExt, Stop};
use thiserror::Error;

/// The most bytes kept of what a program says went wrong.
const MAX_STDERR: u64 = 8 * 1024;

/// What a program that ended, or said too much, printed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ran {
    /// Whether it ended well. False when it was stopped for printing too
    /// much.
    pub ok: bool,
    /// What it printed, up to the limit.
    pub stdout: Vec<u8>,
    /// Whether it printed more than the limit and was stopped.
    pub over: bool,
    /// What it said went wrong, cut to a few KiB.
    pub stderr: String,
}

/// Why a program has nothing to show.
#[derive(Debug, Error)]
pub enum RunError {
    /// It couldn't start.
    #[error("couldn't run it: {0}")]
    Start(#[from] std::io::Error),
    /// It was still running at the deadline, and was stopped.
    #[error("it took too long")]
    TooLong,
}

/// Runs `command` until it ends, prints more than `limit` bytes or is
/// still going at `until`. `input` goes to its stdin. When it's stopped, so
/// is what it started, as the `ssh` of a `git fetch`. This blocks.
pub fn run(
    mut command: Command,
    input: Option<Vec<u8>>,
    limit: usize,
    until: Instant,
) -> Result<Ran, RunError> {
    command.stdout(Stdio::piped());
    finish(spawn(command, input)?, limit, until)
}

/// [`run`], with `from` as its stdin, for input too big to hold.
pub fn run_from(
    mut command: Command,
    from: File,
    limit: usize,
    until: Instant,
) -> Result<Ran, RunError> {
    command
        .stdin(from)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    finish(start(command)?, limit, until)
}

/// [`run`], with what it prints written to `to`, for output too big to
/// hold. `over` says it wrote more than `limit` bytes, and the file then
/// holds a little more than that.
pub fn run_into(
    mut command: Command,
    input: Vec<u8>,
    to: &File,
    limit: u64,
    until: Instant,
) -> Result<Ran, RunError> {
    command.stdout(to.try_clone()?);
    let mut running = spawn(command, Some(input))?;
    let stderr = reading(running.child.stderr.take(), MAX_STDERR);
    let mut over = false;
    let ok = loop {
        over |= to.metadata()?.len() > limit;
        if over {
            running.stop();
            break false;
        }
        match running.child.try_wait()? {
            // The last of it may have come after the look above.
            Some(status) => {
                over = to.metadata()?.len() > limit;
                break status.success() && !over;
            }
            None if Instant::now() >= until => {
                running.stop();
                return Err(RunError::TooLong);
            }
            None => thread::sleep(std::time::Duration::from_millis(5)),
        }
    };
    let stderr = stderr.recv_timeout(left(until)).unwrap_or_default();
    Ok(Ran {
        ok,
        stdout: Vec::new(),
        over,
        stderr: String::from_utf8_lossy(&stderr).trim().to_owned(),
    })
}

/// A program that runs, in a group of its own with what it starts.
struct Running {
    child: Child,
    _group: Group,
}

impl Running {
    /// Ends the whole group, then waits for the program itself.
    fn stop(&mut self) {
        let _ = proc::stop_group(self.child.id(), Stop::Hard);
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Starts `command` in a group of its own.
fn start(mut command: Command) -> std::io::Result<Running> {
    let child = command.own_group().spawn()?;
    let group = proc::adopt(child.id())?;
    Ok(Running {
        child,
        _group: group,
    })
}

/// Starts `command` with `input` going to its stdin.
fn spawn(mut command: Command, input: Option<Vec<u8>>) -> std::io::Result<Running> {
    command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped());
    let mut running = start(command)?;
    if let (Some(input), Some(mut stdin)) = (input, running.child.stdin.take()) {
        // A program that ends before it reads everything closes the pipe,
        // and its exit says what went wrong.
        thread::spawn(move || stdin.write_all(&input));
    }
    Ok(running)
}

/// Reads what a program that runs prints, up to `limit`, until it ends.
fn finish(mut running: Running, limit: usize, until: Instant) -> Result<Ran, RunError> {
    let stdout = reading(running.child.stdout.take(), limit as u64 + 1);
    let stderr = reading(running.child.stderr.take(), MAX_STDERR);
    let Ok(mut stdout) = stdout.recv_timeout(left(until)) else {
        running.stop();
        return Err(RunError::TooLong);
    };
    let over = stdout.len() > limit;
    if over {
        stdout.truncate(limit);
        running.stop();
    }
    // It closed its output, so it's ending. One that closes it and runs on
    // still has to stop at the deadline.
    let ok = loop {
        match running.child.try_wait()? {
            Some(status) => break status.success() && !over,
            None if Instant::now() >= until => {
                running.stop();
                return Err(RunError::TooLong);
            }
            None => thread::sleep(std::time::Duration::from_millis(2)),
        }
    };
    let stderr = stderr.recv_timeout(left(until)).unwrap_or_default();
    Ok(Ran {
        ok,
        stdout,
        over,
        stderr: String::from_utf8_lossy(&stderr).trim().to_owned(),
    })
}

fn left(until: Instant) -> std::time::Duration {
    until.saturating_duration_since(Instant::now())
}

/// Reads up to `limit` bytes of `from` on a thread, since a pipe can't be
/// read with a deadline.
fn reading(from: Option<impl Read + Send + 'static>, limit: u64) -> Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut out = Vec::new();
        if let Some(from) = from {
            let _ = from.take(limit).read_to_end(&mut out);
        }
        let _ = tx.send(out);
    });
    rx
}

// The tests run a shell, which only Unix always has.
#[cfg(all(test, unix))]
mod tests {
    use std::time::Duration;

    use super::*;

    fn sh(script: &str, input: Option<&str>, limit: usize, ms: u64) -> Result<Ran, RunError> {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        let input = input.map(|text| text.as_bytes().to_vec());
        run(
            command,
            input,
            limit,
            Instant::now() + Duration::from_millis(ms),
        )
    }

    #[test]
    fn it_gives_what_the_program_printed_and_how_it_ended() {
        let ran = sh("cat; echo oops >&2; exit 3", Some("hello"), 100, 10_000).unwrap();
        assert_eq!(ran.stdout, b"hello");
        assert_eq!(ran.stderr, "oops");
        assert!(!ran.ok && !ran.over);
        assert!(sh("true", None, 0, 10_000).unwrap().ok);
    }

    #[test]
    fn a_big_input_or_output_goes_through_a_file() {
        let dir = crate::test_dir::TempDir::new("bounded");
        let path = dir.0.join("out");
        let until = || Instant::now() + Duration::from_secs(10);
        let mut command = Command::new("sh");
        command.args(["-c", "cat; echo oops >&2"]);
        let to = File::create(&path).unwrap();
        let ran = run_into(command, b"hello".to_vec(), &to, 100, until()).unwrap();
        assert!(ran.ok && !ran.over);
        assert_eq!(ran.stderr, "oops");
        assert_eq!(std::fs::read(&path).unwrap(), b"hello");

        let from = File::open(&path).unwrap();
        let ran = run_from(Command::new("cat"), from, 100, until()).unwrap();
        assert_eq!(ran.stdout, b"hello");

        let mut endless = Command::new("sh");
        endless.args(["-c", "while :; do echo yes; done"]);
        let to = File::create(&path).unwrap();
        let ran = run_into(endless, Vec::new(), &to, 1000, until()).unwrap();
        assert!(ran.over && !ran.ok);
        let mut hangs = Command::new("sh");
        hangs.args(["-c", "exec sleep 30"]);
        let soon = Instant::now() + Duration::from_millis(100);
        let to = File::create(&path).unwrap();
        assert!(matches!(
            run_into(hangs, Vec::new(), &to, 1000, soon),
            Err(RunError::TooLong)
        ));
    }

    #[test]
    fn a_program_that_prints_too_much_is_stopped_with_what_fit() {
        let ran = sh("while :; do echo yes; done", None, 10, 10_000).unwrap();
        assert_eq!(ran.stdout, b"yes\nyes\nye");
        assert!(ran.over && !ran.ok);
    }

    #[test]
    fn a_program_still_running_at_the_deadline_is_stopped() {
        let started = Instant::now();
        assert!(matches!(
            sh("exec sleep 30", None, 10, 100),
            Err(RunError::TooLong)
        ));
        // One that closes its output and runs on is stopped too.
        assert!(matches!(
            sh("exec >&- 2>&-; exec sleep 30", None, 10, 100),
            Err(RunError::TooLong)
        ));
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_program_is_stopped_with_what_it_started() {
        // It names what it started, then prints until it's stopped.
        let script = "sleep 60 >/dev/null 2>&1 & echo $!; while :; do echo yes; done";
        let ran = sh(script, None, 100, 20_000).unwrap();
        assert!(ran.over);
        let said = String::from_utf8(ran.stdout).unwrap();
        let pid: u32 = said.lines().next().unwrap().parse().unwrap();
        // The system takes a moment to clear a process away.
        let until = Instant::now() + Duration::from_secs(10);
        while proc::alive(pid) {
            assert!(Instant::now() < until, "what it started still runs");
            thread::sleep(Duration::from_millis(10));
        }
    }
}
