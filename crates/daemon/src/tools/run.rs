// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: the 5 minute
// timeout, the 10,000 byte output cap, progress lines, one update per lock,
// the failure messages and the version check after an update.

//! Running an agent CLI's update command.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use maxhq_core::cli_versions;
use maxhq_os::proc::{self, GroupExt, Stop};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Child;

use super::defs::{self, Def};
use super::resolve::Command;

/// How long an update may run before it's asked to end.
pub const UPDATE_TIMEOUT: Duration = Duration::from_secs(5 * 60);
/// How long one that was asked to end gets to put back what it moved. npm
/// does that once the step it's in is over.
const PUT_BACK_WAIT: Duration = Duration::from_secs(2 * 60);
/// How long a download on its own may run. It leaves the installed CLI
/// alone, so only a stuck one has to end.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(60 * 60);
/// How much of each stream an update keeps.
pub const OUTPUT_MAX_BYTES: usize = 10_000;
/// The longest progress line.
const PROGRESS_MAX_CHARS: usize = 200;
/// How often progress is passed on.
const PROGRESS_EVERY: Duration = Duration::from_secs(1);
/// How long `--version` may take.
const VERSION_WAIT: Duration = Duration::from_secs(10);
/// How long it may take the first time a version runs, when macOS checks
/// the whole program first.
const FIRST_RUN_WAIT: Duration = Duration::from_secs(60);

/// Why a CLI didn't end up on the version it should.
#[derive(Clone, Debug, PartialEq, Eq, thiserror::Error)]
pub enum UpdateError {
    /// Another update holds its lock.
    #[error("An update is already running.")]
    Busy,
    /// The update went through and left it on another version. The CLI's own
    /// updater can follow a slower channel than the registry's newest, and
    /// Homebrew can take a day to have a release.
    #[error("The update finished, but {binary} is still at version {version}.")]
    Still {
        /// The CLI's command.
        binary: &'static str,
        /// The version it's on.
        version: String,
    },
    /// Agents on the CLI were in the middle of a turn all along.
    #[error("Agents on {0} are still working, so it wasn't updated. Try again once they're done.")]
    InUse(&'static str),
    /// Anything else, in words.
    #[error("{0}")]
    Failed(String),
}

/// The version an update should leave a CLI on.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Goal {
    /// This version or a newer one, or whichever is newest when none is
    /// known.
    Newest(Option<String>),
    /// This version and no other.
    Exactly(String),
}

impl Goal {
    /// Checks that `def` is on a `version` this goal takes.
    pub fn check(&self, def: &Def, version: &str) -> Result<(), UpdateError> {
        let met = match self {
            Goal::Newest(latest) => {
                let older = |latest| cli_versions::compare(version, latest) == Some(Ordering::Less);
                !latest.as_deref().is_some_and(older)
            }
            Goal::Exactly(wanted) => version == wanted,
        };
        match met {
            true => Ok(()),
            false => Err(UpdateError::Still {
                binary: def.binary,
                version: version.to_owned(),
            }),
        }
    }
}

/// How an update command ended.
#[derive(Debug, Default)]
pub struct Ran {
    /// What it printed to stdout, up to the cap.
    pub stdout: String,
    /// What it printed to stderr, up to the cap.
    pub stderr: String,
    /// Its exit code, or none if a signal ended it or it timed out.
    pub code: Option<i32>,
    /// Whether it ran past the timeout and was ended.
    pub timed_out: bool,
}

impl Ran {
    fn success(&self) -> bool {
        self.code == Some(0)
    }
}

/// The locks updates hold, by lock key.
#[derive(Clone, Default)]
pub struct Locks(Arc<Mutex<HashSet<String>>>);

/// Holds one lock until dropped.
pub struct Held {
    locks: Locks,
    key: String,
}

impl Drop for Held {
    fn drop(&mut self) {
        lock(&self.locks.0).remove(&self.key);
    }
}

impl Locks {
    /// Takes `key`, or none when another update holds it.
    pub fn take(&self, key: &str) -> Option<Held> {
        lock(&self.0).insert(key.to_owned()).then(|| Held {
            locks: self.clone(),
            key: key.to_owned(),
        })
    }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The processes an update started. Dropped while they run, as when `maxd`
/// stops, they're asked to end, so nothing is left half in place.
struct Started {
    leader: Option<u32>,
    _group: Option<proc::Group>,
}

impl Started {
    fn new(child: &Child) -> std::io::Result<Self> {
        let leader = child.id();
        Ok(Self {
            leader,
            _group: leader.map(proc::adopt).transpose()?,
        })
    }

    fn stop(&self, how: Stop) {
        if let Some(leader) = self.leader {
            let _ = proc::stop_group(leader, how);
        }
    }
}

impl Drop for Started {
    fn drop(&mut self) {
        self.stop(Stop::Soft);
    }
}

/// Runs `command`, passing on its latest output line about once a second.
/// Past `timeout` it's asked to end, and killed only when it doesn't.
pub async fn run(
    command: &Command,
    timeout: Duration,
    progress: &(dyn Fn(String) + Send + Sync),
) -> std::io::Result<Ran> {
    // Through HostExec, which won't run anything that switches user.
    let mut child = super::retry_busy(|| async {
        super::HostExec
            .command(&command.program)
            .map_err(std::io::Error::other)?
            .args(&command.args)
            .envs(command.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .own_group()
            .spawn()
    })
    .await?;
    let mut started = Started::new(&child)?;
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let latest = Mutex::new((None::<String>, Instant::now() - PROGRESS_EVERY));
    let collect = async {
        let (stdout, stderr, status) = tokio::join!(
            collect_stream(stdout, &latest, progress),
            collect_stream(stderr, &latest, progress),
            child.wait(),
        );
        (stdout, stderr, status)
    };
    tokio::pin!(collect);
    let mut ended = tokio::time::timeout(timeout, &mut collect).await.ok();
    let timed_out = ended.is_none();
    if timed_out {
        started.stop(Stop::Soft);
        ended = (tokio::time::timeout(PUT_BACK_WAIT, &mut collect).await).ok();
    }
    if ended.is_none() {
        started.stop(Stop::Hard);
        ended = (tokio::time::timeout(VERSION_WAIT, &mut collect).await).ok();
    }
    let ran = match ended {
        Some((stdout, stderr, status)) => {
            // Its ID can be another process's now.
            started.leader = None;
            Ran {
                stdout,
                stderr,
                code: status?.code(),
                timed_out,
            }
        }
        None => Ran {
            timed_out,
            ..Ran::default()
        },
    };
    // A line held back by the once a second limit still counts.
    if let Some(line) = lock(&latest).0.take() {
        progress(line);
    }
    Ok(ran)
}

/// Reads a stream to its end, keeping its first [`OUTPUT_MAX_BYTES`].
async fn collect_stream(
    stream: Option<impl AsyncRead + Unpin>,
    latest: &Mutex<(Option<String>, Instant)>,
    progress: &(dyn Fn(String) + Send + Sync),
) -> String {
    let Some(mut stream) = stream else {
        return String::new();
    };
    let mut kept = Vec::new();
    let mut partial = String::new();
    let mut buffer = [0u8; 4096];
    loop {
        let read = match stream.read(&mut buffer).await {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        let chunk = &buffer[..read];
        let room = OUTPUT_MAX_BYTES.saturating_sub(kept.len());
        kept.extend_from_slice(&chunk[..chunk.len().min(room)]);
        partial.push_str(&String::from_utf8_lossy(chunk));
        let mut lines: Vec<&str> = partial.split(['\n', '\r']).collect();
        let tail = lines.pop().unwrap_or_default().to_owned();
        let line =
            progress_line(&tail).or_else(|| lines.iter().rev().find_map(|l| progress_line(l)));
        // An installer can write for minutes without a line ending, and
        // only its tail matters.
        partial = tail
            .chars()
            .rev()
            .take(4_096)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect();
        if let Some(line) = line {
            let mut latest = lock(latest);
            if latest.1.elapsed() >= PROGRESS_EVERY {
                latest.1 = Instant::now();
                latest.0 = None;
                drop(latest);
                progress(line);
            } else {
                latest.0 = Some(line);
            }
        }
    }
    String::from_utf8_lossy(&kept).into_owned()
}

/// A line cleaned for showing: no escape codes, single spaces, at most
/// [`PROGRESS_MAX_CHARS`].
pub fn progress_line(line: &str) -> Option<String> {
    let text = plain_text(line)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        return None;
    }
    if text.chars().count() <= PROGRESS_MAX_CHARS {
        return Some(text);
    }
    let mut cut: String = text.chars().take(PROGRESS_MAX_CHARS - 1).collect();
    cut.push('…');
    Some(cut)
}

/// `line` without its escape codes or control characters, tabs aside.
pub fn plain_text(line: &str) -> String {
    let mut plain = String::with_capacity(line.len());
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            // CSI sequences end at a letter. Others are one more character.
            if chars.peek() == Some(&'[') {
                chars.next();
                for c in chars.by_ref() {
                    if c.is_ascii_alphabetic() || c == '~' {
                        break;
                    }
                }
            } else {
                chars.next();
            }
        } else if !c.is_control() || c == '\t' {
            plain.push(c);
        }
    }
    plain
}

/// The last line an updater printed, from stderr first.
fn last_output_line(ran: &Ran) -> Option<String> {
    [&ran.stderr, &ran.stdout]
        .into_iter()
        .find_map(|output| output.lines().rev().find_map(progress_line))
}

/// Why an update failed, for a person to read.
pub fn failure_message(ran: &Ran) -> String {
    if ran.timed_out {
        return "Update timed out.".to_owned();
    }
    let summary = match ran.code {
        Some(code) if code != 0 => format!("Update command exited with code {code}"),
        _ => "Update command failed".to_owned(),
    };
    match last_output_line(ran) {
        Some(reason) => format!("{summary}: {reason}"),
        None => format!("{summary}."),
    }
}

/// Runs `binary --version` and reads it.
pub async fn read_version(def: &Def, binary: &Path) -> Option<String> {
    version_within(def, binary, VERSION_WAIT).await
}

/// [`read_version`] for a version that may never have run here.
pub async fn first_version(def: &Def, binary: &Path) -> Option<String> {
    version_within(def, binary, FIRST_RUN_WAIT).await
}

async fn version_within(def: &Def, binary: &Path, wait: Duration) -> Option<String> {
    let output = crate::drive::programs::command(binary)
        .args(def.version_args)
        .stdin(Stdio::null())
        .kill_on_drop(true)
        .output();
    let output = tokio::time::timeout(wait, output).await.ok()?.ok()?;
    if !output.status.success() {
        return None;
    }
    defs::version_text(&String::from_utf8_lossy(&output.stdout))
}

/// Runs `command`, and says why when it didn't end well.
async fn run_well(
    command: &Command,
    timeout: Duration,
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<(), UpdateError> {
    let ran = run(command, timeout, progress).await.map_err(|err| {
        UpdateError::Failed(format!(
            "Couldn't run the update command {}: {err}",
            command.display()
        ))
    })?;
    match ran.success() {
        true => Ok(()),
        false => Err(UpdateError::Failed(failure_message(&ran))),
    }
}

/// Downloads what `command` installs into `folder`, when that can go first,
/// and checks that it starts. The installed CLI stays as it is, whatever
/// goes wrong. Gives the command that puts the new one in place.
pub async fn download(
    def: &Def,
    command: Command,
    goal: &Goal,
    folder: &Path,
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<Command, UpdateError> {
    let Some((download, swap)) = command.download_first(&folder.to_string_lossy()) else {
        return Ok(command);
    };
    // One that was cut short can have left some.
    let _ = tokio::fs::remove_dir_all(folder).await;
    let checked = async {
        run_well(&download, DOWNLOAD_TIMEOUT, progress).await?;
        let binary = match cfg!(windows) {
            true => folder.join(format!("{}.cmd", def.binary)),
            false => folder.join("bin").join(def.binary),
        };
        match first_version(def, &binary).await {
            Some(version) => goal.check(def, &version),
            None => Err(UpdateError::Failed(
                "The new version doesn't start here, so it wasn't installed.".to_owned(),
            )),
        }
    }
    .await;
    let _ = tokio::fs::remove_dir_all(folder).await;
    checked.map(|()| swap)
}

/// Updates one CLI: runs `command`, then checks the version `binary`
/// reports against `goal`. Gives the new version, or why it failed.
pub async fn update(
    def: &Def,
    command: &Command,
    binary: &Path,
    goal: &Goal,
    timeout: Duration,
    progress: &(dyn Fn(String) + Send + Sync),
) -> Result<String, UpdateError> {
    run_well(command, timeout, progress).await?;
    progress("Checking the installed version".to_owned());
    let Some(version) = first_version(def, binary).await else {
        let reason = "The update finished, but MaxHQ couldn't read the new version.";
        return Err(UpdateError::Failed(reason.to_owned()));
    };
    goal.check(def, &version)?;
    Ok(version)
}

// The fake CLIs are sh scripts.
#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use super::super::defs::CLAUDE;
    use super::*;
    use crate::testing::TempDir;

    /// A fake CLI: `--version` prints the version in `version`, and
    /// `update` runs `update_body`.
    fn fake_cli(dir: &TempDir, update_body: &str) -> PathBuf {
        let version = dir.path().join("version");
        fs::write(&version, "2.1.0\n").unwrap();
        let path = dir.path().join("bin/claude");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let script = format!(
            "#!/bin/sh\nif [ \"$1\" = --version ]; then printf '%s (Claude Code)\\n' \"$(cat {version})\"; exit 0; fi\n{update_body}\n",
            version = version.display()
        );
        fs::write(&path, script).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    fn update_command(binary: &Path) -> Command {
        Command {
            program: binary.display().to_string(),
            args: vec!["update".to_owned()],
            env: Vec::new(),
            lock: "claude-native".to_owned(),
            own: true,
        }
    }

    fn quiet(_: String) {}

    #[tokio::test]
    async fn an_update_that_runs_too_long_times_out() {
        let dir = TempDir::new();
        let binary = fake_cli(&dir, "sleep 5");
        let result = update(
            &CLAUDE,
            &update_command(&binary),
            &binary,
            &Goal::Newest(None),
            Duration::from_millis(200),
            &quiet,
        )
        .await;
        assert_eq!(result, Err(UpdateError::Failed("Update timed out.".into())));
    }

    #[tokio::test]
    async fn an_update_that_runs_too_long_gets_to_put_things_back() {
        let dir = TempDir::new();
        let version = dir.path().join("version");
        let body = format!(
            "trap 'echo 2.1.0 > {v}; exit 1' TERM; echo half > {v}; sleep 30 & wait",
            v = version.display()
        );
        let binary = fake_cli(&dir, &body);
        let command = update_command(&binary);
        // Long enough for it to have started on a busy machine.
        let ran = run(&command, Duration::from_secs(5), &quiet).await.unwrap();
        assert!(ran.timed_out);
        assert_eq!(fs::read_to_string(&version).unwrap(), "2.1.0\n");
    }

    #[tokio::test]
    async fn output_is_capped() {
        let dir = TempDir::new();
        let binary = fake_cli(
            &dir,
            "head -c 50000 /dev/zero | tr '\\0' x; echo; echo done >&2",
        );
        let ran = run(&update_command(&binary), UPDATE_TIMEOUT, &quiet)
            .await
            .unwrap();
        assert_eq!(ran.stdout.len(), OUTPUT_MAX_BYTES);
        assert_eq!(ran.stderr, "done\n");
        assert_eq!(ran.code, Some(0));
    }

    #[tokio::test]
    async fn a_failed_update_says_why() {
        let dir = TempDir::new();
        let binary = fake_cli(&dir, "echo working; echo 'no space left' >&2; exit 3");
        let result = update(
            &CLAUDE,
            &update_command(&binary),
            &binary,
            &Goal::Newest(None),
            UPDATE_TIMEOUT,
            &quiet,
        )
        .await;
        assert_eq!(
            result,
            Err(UpdateError::Failed(
                "Update command exited with code 3: no space left".into()
            ))
        );
    }

    #[tokio::test]
    async fn an_update_that_leaves_the_old_version_fails_its_check() {
        let dir = TempDir::new();
        let binary = fake_cli(&dir, "echo updated");
        let result = update(
            &CLAUDE,
            &update_command(&binary),
            &binary,
            &Goal::Newest(Some("2.2.0".into())),
            UPDATE_TIMEOUT,
            &quiet,
        )
        .await;
        assert_eq!(
            result.unwrap_err().to_string(),
            "The update finished, but claude is still at version 2.1.0."
        );
    }

    #[test]
    fn a_goal_takes_a_newer_version_only_when_it_asks_for_the_newest() {
        let newest = Goal::Newest(Some("2.2.0".into()));
        assert_eq!(newest.check(&CLAUDE, "2.2.0"), Ok(()));
        assert_eq!(newest.check(&CLAUDE, "2.10.0"), Ok(()));
        assert!(newest.check(&CLAUDE, "2.1.99").is_err());
        assert_eq!(Goal::Newest(None).check(&CLAUDE, "2.1.0"), Ok(()));
        let back = Goal::Exactly("2.1.0".into());
        assert_eq!(back.check(&CLAUDE, "2.1.0"), Ok(()));
        assert!(back.check(&CLAUDE, "2.2.0").is_err());
    }

    #[tokio::test]
    async fn an_update_that_moves_the_version_passes() {
        let dir = TempDir::new();
        let version = dir.path().join("version");
        let binary = fake_cli(
            &dir,
            &format!(
                "echo 'Installing 2.2.0'; echo 2.2.0 > {}",
                version.display()
            ),
        );
        let lines = Mutex::new(Vec::new());
        let progress = |line: String| lock(&lines).push(line);
        let result = update(
            &CLAUDE,
            &update_command(&binary),
            &binary,
            &Goal::Newest(Some("2.2.0".into())),
            UPDATE_TIMEOUT,
            &progress,
        )
        .await;
        assert_eq!(result, Ok("2.2.0".to_owned()));
        let lines = lock(&lines);
        assert!(lines.contains(&"Installing 2.2.0".to_owned()), "{lines:?}");
    }

    #[test]
    fn one_update_runs_per_lock() {
        let locks = Locks::default();
        let held = locks.take("npm-global:/usr/local").unwrap();
        assert!(locks.take("npm-global:/usr/local").is_none());
        assert!(locks.take("claude-native").is_some());
        drop(held);
        assert!(locks.take("npm-global:/usr/local").is_some());
    }

    #[test]
    fn progress_lines_are_cleaned_and_cut() {
        assert_eq!(
            progress_line("\u{1b}[32m  Downloading\t 50%  \u{1b}[0m").as_deref(),
            Some("Downloading 50%")
        );
        assert_eq!(progress_line("   "), None);
        let long = progress_line(&"x".repeat(300)).unwrap();
        assert_eq!(long.chars().count(), PROGRESS_MAX_CHARS);
        assert!(long.ends_with('…'));
    }
}
