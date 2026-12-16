// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Runs a program for what it prints, with a limit on how much it may
//! print and how long it may take. `maxd` reads repositories agents work
//! in, so a program that hangs or never stops printing has to end.

use std::io::{Read, Write};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::Instant;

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
/// still going at `until`. `input` goes to its stdin. This blocks.
pub fn run(
    mut command: Command,
    input: Option<Vec<u8>>,
    limit: usize,
    until: Instant,
) -> Result<Ran, RunError> {
    let mut child = command
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    if let (Some(input), Some(mut stdin)) = (input, child.stdin.take()) {
        // A program that ends before it reads everything closes the pipe,
        // and its exit says what went wrong.
        thread::spawn(move || stdin.write_all(&input));
    }
    let stdout = reading(child.stdout.take(), limit as u64 + 1);
    let stderr = reading(child.stderr.take(), MAX_STDERR);
    let Ok(mut stdout) = stdout.recv_timeout(left(until)) else {
        stop(&mut child);
        return Err(RunError::TooLong);
    };
    let over = stdout.len() > limit;
    if over {
        stdout.truncate(limit);
        stop(&mut child);
    }
    // It closed its output, so it's ending. One that closes it and runs on
    // still has to stop at the deadline.
    let ok = loop {
        match child.try_wait()? {
            Some(status) => break status.success() && !over,
            None if Instant::now() >= until => {
                stop(&mut child);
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

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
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
}
