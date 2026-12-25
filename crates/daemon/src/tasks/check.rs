// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Running the command a task checks with before a run.
//!
//! It runs as a `!` command of yours would: your shell with its startup
//! files, in the folder the task's agent works in. It never shares a shell
//! with anything else, so no `cd` or `export` from another project reaches
//! it. Nobody watches it, so it has no terminal: it reads nothing, and a
//! program that wants a password fails instead of waiting. It leads a
//! session of its own, and everything it started stops with it: when it
//! ends, when it takes too long, when the task is paused, changed or
//! deleted, and when `maxd` stops. What it prints is read as a terminal
//! would show it, and only the last of it is kept.

use std::io::{self, PipeReader, Read};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::task_check::{last_line, End};
use maxhq_core::tools::commands::Printed;
use maxhq_hold::Cutoff;
use maxhq_os::proc::{self, Group, GroupExt, Stop};
use maxhq_protocol::model::WindowsShell;
use maxhq_protocol::tasks::TaskCheck;
use tokio::process::{Child, Command};
use tokio::sync::oneshot;

/// How long a command that's stopped has to end by itself, so a `git fetch`
/// takes its lock files along.
const GRACE: Duration = Duration::from_secs(2);

/// How long the last of the output may take once the command ended. Only
/// what left the command's session can still hold the pipe by then.
const DRAIN: Duration = Duration::from_secs(1);

/// Why a shell that ended without a word never ran the command.
const NEVER_BEGAN: &str = "the shell ended before the command, which a startup file may do";

/// The size of the terminal the output is read as. Longer lines stay whole.
const COLS: u16 = 200;
const ROWS: u16 = 50;

/// A check to run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ask {
    /// The command, and how long it may take.
    pub check: TaskCheck,
    /// The folder it runs in.
    pub cwd: PathBuf,
    /// The shell the device's setting picks, on Windows.
    pub shell: WindowsShell,
}

/// What runs the tasks' checks. The manager's tests give their own.
pub trait Checks: Send + Sync + 'static {
    /// Runs a check to its end, and gives how it ended and what it printed.
    /// It's stopped, with everything it started, once `stop` hears from its
    /// other end or loses it.
    fn run(&self, ask: Ask, stop: oneshot::Receiver<()>) -> BoxFuture<'static, (End, Printed)>;
}

/// The checks of this device.
pub struct SystemChecks;

impl Checks for SystemChecks {
    fn run(&self, ask: Ask, stop: oneshot::Receiver<()>) -> BoxFuture<'static, (End, Printed)> {
        Box::pin(async move {
            let (program, args) = maxhq_hold::command_args(ask.shell, &ask.check.command);
            let mut command = Command::new(program);
            command.args(args);
            let limit = Duration::from_secs(u64::from(ask.check.minutes) * 60);
            run(command, &ask.cwd, limit, stop).await
        })
    }
}

/// Runs `command` in `cwd` until it ends, takes longer than `limit` or is
/// stopped.
async fn run(
    command: Command,
    cwd: &Path,
    limit: Duration,
    mut stop: oneshot::Receiver<()>,
) -> (End, Printed) {
    if !tokio::fs::metadata(cwd).await.is_ok_and(|at| at.is_dir()) {
        let gone = format!("there's no folder {}", cwd.display());
        return (End::NotStarted(gone), Printed::default());
    }
    let (mut running, output) = match start(command, cwd) {
        Ok(started) => started,
        Err(err) => return (End::NotStarted(err.to_string()), Printed::default()),
    };
    let seen = Arc::new(Mutex::new(Seen::new()));
    let read = follow(output, seen.clone());
    let end = tokio::select! {
        ended = running.child.wait() => match ended {
            Ok(status) => end_of(status),
            Err(err) => End::NotStarted(err.to_string()),
        },
        () = tokio::time::sleep(limit) => End::TooLong,
        // The task no longer wants it, so nobody reads how it ended.
        _ = &mut stop => End::TooLong,
    };
    if end == End::TooLong {
        running.ask_to_end().await;
    }
    // Whatever it left running goes too, which closes the pipe.
    drop(running);
    let _ = tokio::time::timeout(DRAIN, read).await;
    let mut seen = lock(&seen);
    let began = seen.cutoff.is_none();
    let printed = seen.printed();
    // zsh ends with 1 for a command it can't read, and a startup file may
    // end the shell with any code, so that exit says nothing about work.
    let end = match end {
        End::Exited(_) | End::Signal(_) if !began => {
            End::NotStarted(last_line(&printed).unwrap_or_else(|| NEVER_BEGAN.to_owned()))
        }
        end => end,
    };
    (end, printed)
}

fn end_of(status: ExitStatus) -> End {
    #[cfg(unix)]
    if let Some(signal) = std::os::unix::process::ExitStatusExt::signal(&status) {
        return End::Signal(signal);
    }
    match status.code() {
        Some(code) => End::Exited(code),
        None => End::NotStarted("it ended without saying how".to_owned()),
    }
}

/// A command that runs, with everything it starts. Dropping it stops them.
struct Running {
    child: Child,
    leader: u32,
    _group: Group,
}

impl Running {
    /// Asks it to end, and waits a moment for that.
    async fn ask_to_end(&mut self) {
        if proc::stop_group(self.leader, Stop::Soft).is_ok() {
            let _ = tokio::time::timeout(GRACE, self.child.wait()).await;
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = proc::stop_group(self.leader, Stop::Hard);
    }
}

/// Starts `command` in `cwd`, with what it prints and what it says went
/// wrong in one pipe, in the order a terminal would show them.
fn start(mut command: Command, cwd: &Path) -> io::Result<(Running, PipeReader)> {
    let (output, writer) = io::pipe()?;
    command
        .current_dir(cwd)
        .env("TERM", "dumb")
        .stdin(Stdio::null())
        .stdout(writer.try_clone()?)
        .stderr(writer)
        .kill_on_drop(true)
        .own_session();
    let child = command.spawn()?;
    let leader = child
        .id()
        .ok_or_else(|| io::Error::other("the shell has no process ID"))?;
    let group = proc::adopt(leader)?;
    // The command holds the pipe's other end here too, and goes with this.
    drop(command);
    Ok((
        Running {
            child,
            leader,
            _group: group,
        },
        output,
    ))
}

/// Reads `output` into `seen` until everything that writes to it ended,
/// which the answer says. A pipe can't be read with a deadline, so a thread
/// of its own reads it, and a command that floods it keeps nothing else up.
fn follow(mut output: PipeReader, seen: Arc<Mutex<Seen>>) -> oneshot::Receiver<()> {
    let (done, read) = oneshot::channel();
    std::thread::spawn(move || {
        let mut chunk = [0u8; 16 * 1024];
        loop {
            match output.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => lock(&seen).feed(&chunk[..count]),
                Err(err) if err.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => break,
            }
        }
        let _ = done.send(());
    });
    read
}

fn lock(seen: &Mutex<Seen>) -> MutexGuard<'_, Seen> {
    seen.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What a command printed, as a terminal shows it, less what its shell's
/// startup files printed first.
struct Seen {
    /// The wait for the command to begin, until it does.
    cutoff: Option<Cutoff>,
    screen: Box<dyn maxhq_term::Emulator>,
}

impl Seen {
    fn new() -> Self {
        Self {
            cutoff: Some(Cutoff::new()),
            screen: maxhq_term::emulator(COLS, ROWS),
        }
    }

    fn feed(&mut self, bytes: &[u8]) {
        match &mut self.cutoff {
            Some(cutoff) => {
                if let Some(own) = cutoff.feed(bytes) {
                    if cutoff.found() {
                        self.cutoff = None;
                        self.show(&own);
                    } else {
                        // Startup files that print a lot are still that.
                        self.cutoff = Some(Cutoff::after(&own));
                    }
                }
            }
            None => self.show(bytes),
        }
    }

    /// Shows `bytes`. A line in a pipe ends with a newline alone, where a
    /// terminal also goes back to the line's start.
    fn show(&mut self, bytes: &[u8]) {
        for line in bytes.split_inclusive(|byte| *byte == b'\n') {
            match line.strip_suffix(b"\n") {
                Some(line) => {
                    self.screen.feed(line);
                    self.screen.feed(b"\r\n");
                }
                None => self.screen.feed(line),
            }
        }
    }

    /// The last of what it printed, or of what the shell said when the
    /// command never ran.
    fn printed(&mut self) -> Printed {
        if let Some(cutoff) = self.cutoff.take() {
            let held = cutoff.release();
            self.show(&held);
        }
        let shown = self.screen.so_far();
        Printed {
            text: shown.text,
            lines: shown.lines,
            screen: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_shows_what_a_terminal_would_and_not_what_the_startup_files_printed() {
        let mut seen = Seen::new();
        seen.feed(b"Welcome!\nbash: no job control in this shell\n\x1b]7346;maxhq-");
        seen.feed(b"run\x07  5%\r 50%\r100%\n\x1b[31mred\x1b[0m\nlast");
        assert_eq!(
            seen.printed(),
            Printed {
                text: "100%\nred\nlast".into(),
                lines: 3,
                screen: false
            }
        );
        // A shell that never got to the command says why.
        let mut broken = Seen::new();
        broken.feed(b"zsh: parse error\n");
        assert_eq!(broken.printed().text, "zsh: parse error");
        assert_eq!(Seen::new().printed(), Printed::default());
    }
}

// These run a shell, which only Unix always has.
#[cfg(all(test, unix))]
mod shell_tests {
    use std::time::Instant;

    use super::*;
    use crate::testing::TempDir;

    /// How long a check that should end may take.
    const LONG: Duration = Duration::from_secs(60);

    /// Runs `script` as a check whose shell printed the marker, with the
    /// end that stops it.
    fn sh(script: &str, dir: &TempDir, limit: Duration) -> (Checked, oneshot::Sender<()>) {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            &format!(r"printf '\033]7346;maxhq-run\007'; {script}"),
        ]);
        let (stop, stopped) = oneshot::channel();
        let cwd = dir.path().to_owned();
        let checked = tokio::spawn(async move { run(command, &cwd, limit, stopped).await });
        (checked, stop)
    }

    type Checked = tokio::task::JoinHandle<(End, Printed)>;

    /// The process ID the script wrote to `file`.
    async fn pid_in(dir: &TempDir, file: &str) -> u32 {
        let path = dir.path().join(file);
        let until = Instant::now() + LONG;
        loop {
            let read = std::fs::read_to_string(&path).unwrap_or_default();
            if let Some(pid) = read.strip_suffix('\n').and_then(|pid| pid.parse().ok()) {
                return pid;
            }
            assert!(Instant::now() < until, "the script never said its ID");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    async fn gone(pid: u32) {
        let until = Instant::now() + LONG;
        while proc::alive(pid) {
            assert!(Instant::now() < until, "what it started still runs");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[tokio::test]
    async fn it_says_how_it_ended_and_what_it_printed_in_order() {
        let dir = TempDir::new();
        let script = "echo one; echo two >&2; pwd -P; exit 3";
        let (checked, _stop) = sh(script, &dir, LONG);
        let (end, printed) = checked.await.unwrap();
        assert_eq!(end, End::Exited(3));
        let here = dir.path().canonicalize().unwrap();
        assert_eq!(printed.text, format!("one\ntwo\n{}", here.display()));

        let (checked, _stop) = sh("kill -9 $$", &dir, LONG);
        assert_eq!(checked.await.unwrap().0, End::Signal(9));
    }

    #[tokio::test]
    async fn it_has_nothing_to_read_and_no_terminal_to_ask_at() {
        let dir = TempDir::new();
        let script = "read line; echo \"read $?\"; ( : < /dev/tty ) 2>/dev/null || echo no tty";
        let (checked, _stop) = sh(script, &dir, LONG);
        let (end, printed) = checked.await.unwrap();
        assert_eq!(end, End::Exited(0));
        assert_eq!(printed.text, "read 1\nno tty");
    }

    #[tokio::test]
    async fn one_that_takes_too_long_is_stopped_with_what_it_started() {
        let dir = TempDir::new();
        let script = "echo looking; sleep 600 & echo $! > child; wait";
        let (checked, _stop) = sh(script, &dir, Duration::from_secs(1));
        let (end, printed) = checked.await.unwrap();
        assert_eq!((end, printed.text.as_str()), (End::TooLong, "looking"));
        gone(pid_in(&dir, "child").await).await;
    }

    #[tokio::test]
    async fn letting_go_of_it_stops_it_with_what_it_started() {
        let dir = TempDir::new();
        let started = Instant::now();
        let script = "trap 'echo cleaned > trap; exit' TERM; sleep 600 & echo $! > child; wait";
        let (checked, stop) = sh(script, &dir, LONG * 10);
        let child = pid_in(&dir, "child").await;
        drop(stop);
        checked.await.unwrap();
        gone(child).await;
        // It got to clean up after itself.
        assert_eq!(
            std::fs::read_to_string(dir.path().join("trap")).unwrap(),
            "cleaned\n"
        );
        assert!(started.elapsed() < LONG);

        // So does losing the whole thing, as when `maxd` stops.
        let (checked, _stop) = sh("echo $$ > lost; exec sleep 600", &dir, LONG * 10);
        let lost = pid_in(&dir, "lost").await;
        checked.abort();
        gone(lost).await;
    }

    #[tokio::test]
    async fn what_it_leaves_running_goes_once_it_ended() {
        let dir = TempDir::new();
        let script = "sleep 600 & echo $! > child; echo done";
        let (checked, _stop) = sh(script, &dir, LONG);
        let (end, printed) = checked.await.unwrap();
        assert_eq!((end, printed.text.as_str()), (End::Exited(0), "done"));
        gone(pid_in(&dir, "child").await).await;
    }

    #[tokio::test]
    async fn a_command_the_shell_never_got_to_didnt_start_whatever_the_exit() {
        let dir = TempDir::new();
        let run_as = |script: &str| {
            let mut command = Command::new("sh");
            command.args(["-c", script]);
            let (stop, stopped) = oneshot::channel();
            let cwd = dir.path().to_owned();
            async move {
                let _stop = stop;
                run(command, &cwd, LONG, stopped).await.0
            }
        };
        // As zsh ends for a quote that isn't closed, and as a startup file
        // may end the shell.
        let typo = "echo 'zsh:1: unmatched \"'; exit 1";
        assert_eq!(
            run_as(typo).await,
            End::NotStarted("zsh:1: unmatched \"".into())
        );
        let quiet = End::NotStarted(NEVER_BEGAN.into());
        assert_eq!(run_as("exit 0").await, quiet);
        // One whose startup files print more than the wait holds still runs.
        let long = "i=0; while [ $i -lt 3000 ]; do echo a line of thirty-two characters; \
                    i=$((i+1)); done; printf '\\033]7346;maxhq-run\\007'; exit 1";
        assert_eq!(run_as(long).await, End::Exited(1));
    }

    #[tokio::test]
    async fn a_flood_keeps_its_last_lines() {
        let dir = TempDir::new();
        let script = "i=0; while [ $i -lt 20000 ]; do echo line $i; i=$((i+1)); done; exit 1";
        let (checked, _stop) = sh(script, &dir, LONG);
        let (end, printed) = checked.await.unwrap();
        assert_eq!((end, printed.lines), (End::Exited(1), 20000));
        assert!(printed.text.ends_with("line 19999"));
        assert!(printed.text.len() <= maxhq_term::MAX_SO_FAR);
    }

    #[tokio::test]
    async fn a_folder_or_shell_that_isnt_there_says_so() {
        let dir = TempDir::new();
        let missing = dir.path().join("gone");
        let (_stop, stopped) = oneshot::channel();
        let (end, _) = run(Command::new("sh"), &missing, LONG, stopped).await;
        assert_eq!(
            end,
            End::NotStarted(format!("there's no folder {}", missing.display()))
        );
        let (_stop, stopped) = oneshot::channel();
        let program = dir.path().join("no-shell");
        let (end, _) = run(Command::new(program), dir.path(), LONG, stopped).await;
        assert!(matches!(end, End::NotStarted(_)), "{end:?}");
    }

    #[tokio::test]
    async fn the_command_has_the_last_word_in_a_shell_that_says_goodbye() {
        let home = TempDir::new();
        for file in [".bash_logout", ".zlogout"] {
            std::fs::write(home.path().join(file), "echo from $0\n").unwrap();
        }
        // The last line and the exit, as each shell alone gives them.
        let cases = [
            ("echo hi; exit 3", 3, "hi"),
            ("echo hi; false; exit", 1, "hi"),
            ("echo hi", 0, "hi"),
            ("echo logout; exit 1", 1, "logout"),
            ("echo logout >&2", 0, "logout"),
            ("(echo sub; exit 4)", 4, "sub"),
            ("trap 'echo mine' EXIT; echo hi; exit 5", 5, "mine"),
            ("sh -c 'exit 6'; echo $?; exit 7", 7, "6"),
        ];
        // A Linux may have no zsh.
        let shells = ["/bin/bash", "/bin/zsh"].map(Path::new);
        for shell in shells.into_iter().filter(|shell| shell.exists()) {
            for (script, code, last) in cases {
                let id = maxhq_protocol::ids::TerminalId::generate();
                let cwd = home.path().to_owned();
                let launch =
                    maxhq_hold::TermLaunch::run_in(id, shell.into(), cwd, script, COLS, ROWS);
                let mut command = Command::new(&launch.program);
                command
                    .args(&launch.args)
                    .env("HOME", home.path())
                    .env("ZDOTDIR", home.path());
                let (_stop, stopped) = oneshot::channel();
                let (end, printed) = run(command, home.path(), LONG, stopped).await;
                let said = printed.text.lines().last().unwrap_or_default();
                assert_eq!(
                    (end, said),
                    (End::Exited(code), last),
                    "{script:?} in {}: {printed:?}",
                    shell.display()
                );
            }
        }
    }

    #[tokio::test]
    async fn your_own_shell_runs_it_with_its_startup_files() {
        let dir = TempDir::new();
        let (_stop, stopped) = oneshot::channel();
        let ask = Ask {
            check: TaskCheck {
                command: "echo \"$PAGER\"; exit 1".into(),
                minutes: 1,
                folder: None,
            },
            cwd: dir.path().to_owned(),
            shell: WindowsShell::Auto,
        };
        let (end, printed) = SystemChecks.run(ask, stopped).await;
        assert_eq!((end, printed.text.as_str()), (End::Exited(1), "cat"));
    }
}
