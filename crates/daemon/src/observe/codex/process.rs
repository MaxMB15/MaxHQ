// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Finds the Codex processes worth watching and the rollouts they hold
//! open. Only lists and reads. Nothing here signals a process.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::bounded::{Calls, Late};
use maxhq_os::proc::{self, Listed};
use maxhq_protocol::time::Timestamp;

use crate::usage::codex::Home;

// Windows can't list a process's open files, so its own module finds the
// rollouts. Its walk of the session files builds in every test run, so
// it's tested on any machine.
#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
mod windows;

/// The ChatGPT desktop app's program, which runs Codex for the chats you
/// have in the app.
const CHATGPT: &str = "chatgpt";

/// The subcommands that serve threads to other programs: the background
/// server terminals share, an editor's or a desktop app's own server, and
/// the MCP server older releases have.
const SERVERS: [&str; 2] = ["app-server", "mcp-server"];

/// A Codex process that isn't `maxd`'s own.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Codex {
    /// The process ID.
    pub pid: u32,
    /// Whether the ChatGPT desktop app runs it.
    pub in_chatgpt: bool,
}

/// What one process that runs sessions holds open, and what it is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Held {
    /// When the process started, when the system says.
    pub started: Option<Timestamp>,
    /// The working folder.
    pub cwd: Option<PathBuf>,
    /// Whether it serves threads to other programs rather than running the
    /// one session of the terminal it's in. Stopping it would end every
    /// other session in it, and a thread that closes in it closed on its
    /// own, whatever else it still runs.
    pub served: bool,
    /// Open rollout files, one per thread the process is running.
    pub rollouts: Vec<PathBuf>,
}

impl Held {
    fn by(pid: u32, cwd: Option<PathBuf>, rollouts: Vec<PathBuf>) -> Self {
        Self {
            started: proc::started_at(pid).map(Timestamp::from),
            cwd,
            served: proc::args_of(pid).is_some_and(|args| is_server(&args)),
            rollouts,
        }
    }
}

/// Every process on the device. Empty when the system doesn't say.
pub fn list() -> Vec<Listed> {
    proc::list().unwrap_or_else(|error| {
        tracing::debug!(%error, "couldn't list the processes");
        Vec::new()
    })
}

/// The Codex processes that may run sessions: all but the ones the
/// process `own` started, which is `maxd` checking its accounts.
pub fn codex(processes: &[Listed], own: u32) -> Vec<Codex> {
    // Few processes are Codex, so most polls need no more than the names.
    let mut found = processes.iter().filter(|p| is_codex(&p.name)).peekable();
    if found.peek().is_none() {
        return Vec::new();
    }
    let table: HashMap<u32, &Listed> = processes.iter().map(|p| (p.pid, p)).collect();
    found
        .filter(|p| !line_of(p.pid, &table).any(|p| p.pid == own))
        .map(|p| Codex {
            pid: p.pid,
            in_chatgpt: line_of(p.pid, &table).any(|p| is_chatgpt(&p.name)),
        })
        .collect()
}

/// Whether a program is Codex. A release downloaded or installed as it is
/// has the system in its name, as `codex-aarch64-apple-darwin` does, and a
/// program that runs Codex inside it for an editor is called
/// `codex-acp`. One that runs no session holds no rollout, so letting a
/// helper through costs nothing.
fn is_codex(name: &str) -> bool {
    let stem = stem(name);
    stem == "codex" || stem.starts_with("codex-")
}

fn is_chatgpt(name: &str) -> bool {
    stem(name) == CHATGPT
}

/// A program's name in lowercase, without Windows' extension.
fn stem(name: &str) -> String {
    let name = name.to_ascii_lowercase();
    name.strip_suffix(".exe").unwrap_or(&name).to_owned()
}

/// The process `pid`, the one that started it, and so on up.
fn line_of<'a>(
    pid: u32,
    table: &'a HashMap<u32, &'a Listed>,
) -> impl Iterator<Item = &'a Listed> + 'a {
    let parent = move |p: &&'a Listed| table.get(&p.parent).copied();
    // Windows can name a later process as the parent and so make a loop.
    std::iter::successors(table.get(&pid).copied(), parent).take(64)
}

/// Whether a process with these arguments serves threads to other
/// programs.
fn is_server(args: &[String]) -> bool {
    let program = args.first().map(Path::new).and_then(Path::file_name);
    // A program that runs Codex inside it answers to its editor.
    program.is_some_and(|name| stem(&name.to_string_lossy()) == "codex-acp")
        || args.iter().any(|arg| SERVERS.contains(&arg.as_str()))
}

/// How long a look at a process may take. It's a few calls to the system,
/// so one that takes this long hangs, as on a file on a dead network mount.
const LOOK_WITHIN: Duration = Duration::from_secs(5);

/// Looks at what processes hold open, and goes on without one whose look
/// hangs.
#[derive(Debug, Default)]
pub struct Looks {
    /// By process ID, or under 0 on Windows, where one look covers all.
    calls: Calls<u32, HashMap<u32, Held>>,
}

impl Looks {
    /// What each process in `pids` holds open, for those that hold a
    /// rollout. A process that exited in the meantime is missing. The
    /// system lists a process's files directly, so the homes aren't needed.
    #[cfg(unix)]
    pub fn look(&mut self, pids: &[u32], _homes: &[Home]) -> HashMap<u32, Held> {
        self.calls.retain(|pid| pids.contains(pid));
        let mut held = HashMap::new();
        for &pid in pids {
            held.extend(self.call(pid, move || {
                held_by(pid).map(|held| (pid, held)).into_iter().collect()
            }));
        }
        held
    }

    #[cfg(windows)]
    pub fn look(&mut self, pids: &[u32], homes: &[Home]) -> HashMap<u32, Held> {
        if pids.is_empty() {
            return HashMap::new();
        }
        let (pids, homes) = (pids.to_vec(), homes.to_vec());
        self.call(0, move || windows::held(&pids, &homes))
    }

    /// Runs one look, or gives nothing while it hangs.
    fn call(
        &mut self,
        key: u32,
        look: impl FnOnce() -> HashMap<u32, Held> + Send + 'static,
    ) -> HashMap<u32, Held> {
        self.calls
            .call(key, LOOK_WITHIN, look)
            .unwrap_or_else(|late| {
                if late == Late::Now {
                    tracing::warn!(
                        pid = key,
                        "looking at a Codex process's open files hangs, so its sessions don't show until that ends"
                    );
                }
                HashMap::new()
            })
    }
}

/// What the process `pid` holds open, unless it holds no rollout, as most
/// Codex processes don't, or it ended.
#[cfg(unix)]
fn held_by(pid: u32) -> Option<Held> {
    let mut rollouts = proc::open_files(pid).ok()?;
    rollouts.retain(|path| is_rollout(path));
    if rollouts.is_empty() {
        return None;
    }
    // One thread can hold its rollout more than once.
    rollouts.sort();
    rollouts.dedup();
    Some(Held::by(pid, proc::cwd_of(pid), rollouts))
}

/// Whether a path names a rollout that's still being written. Compressed
/// `.jsonl.zst` rollouts are finished, so they never count.
pub fn is_rollout(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("rollout-") && name.ends_with(".jsonl"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(pid: u32, parent: u32, name: &str) -> Listed {
        Listed {
            pid,
            parent,
            name: name.to_owned(),
        }
    }

    /// The Codex processes found, with whether each is the ChatGPT app's.
    fn found(processes: &[Listed], own: u32) -> Vec<(u32, bool)> {
        codex(processes, own)
            .into_iter()
            .map(|codex| (codex.pid, codex.in_chatgpt))
            .collect()
    }

    #[test]
    fn every_way_to_run_codex_counts_but_maxds_own() {
        let processes = [
            process(1, 0, "launchd"),
            // The ChatGPT app runs one itself and one through a helper.
            process(200, 1, "ChatGPT"),
            process(201, 200, "Codex (Aperitif"),
            process(202, 201, "codex"),
            process(203, 200, "codex"),
            // `maxd` checks an account with one, which starts a helper.
            process(300, 1, "maxd"),
            process(301, 300, "codex"),
            process(302, 301, "codex"),
            // A terminal's own.
            process(400, 1, "zsh"),
            process(401, 400, "codex"),
            // npm's launcher runs node, which starts the program.
            process(402, 400, "node"),
            process(403, 402, "codex"),
            // The background server terminals share.
            process(500, 1, "codex"),
            // A release under its own name, cut to what the system keeps,
            // and an editor's.
            process(600, 400, "codex-aarch64-a"),
            process(601, 1, "codex-acp"),
            process(700, 400, "codexample"),
        ];
        assert_eq!(
            found(&processes, 300),
            [
                (202, true),
                (203, true),
                (401, false),
                (403, false),
                (500, false),
                (600, false),
                (601, false)
            ]
        );
    }

    #[test]
    fn codex_on_windows_counts_by_its_program_name() {
        let processes = [
            process(300, 200, "node.exe"),
            process(301, 300, "codex.exe"),
            process(302, 200, "Codex.EXE"),
            process(303, 200, "codex-x86_64-pc-windows-msvc.exe"),
            process(304, 200, "codexample.exe"),
            process(400, 1, "maxd.exe"),
            process(401, 400, "codex.exe"),
            process(500, 1, "ChatGPT.exe"),
            process(501, 500, "codex.exe"),
            // Each names the other as its parent, since the one that
            // started 600 ended and its ID went to 601.
            process(600, 601, "codex.exe"),
            process(601, 600, "cmd.exe"),
        ];
        assert_eq!(
            found(&processes, 400),
            [
                (301, false),
                (302, false),
                (303, false),
                (501, true),
                (600, false)
            ]
        );
    }

    #[test]
    fn a_server_is_told_from_a_terminals_own_codex() {
        let args = |line: &str| -> Vec<String> { line.split(' ').map(str::to_owned).collect() };
        for line in [
            "/home/dev/.codex/packages/app-server-daemon/current/bin/codex app-server --listen unix://",
            "codex -c features.x=true app-server --analytics-default-enabled",
            r"C:\tools\codex.exe app-server",
            "codex mcp-server",
            "/opt/bin/codex-acp",
        ] {
            assert!(is_server(&args(line)), "{line}");
        }
        for line in [
            "codex",
            "codex resume --last",
            "codex exec fix the app-server",
            "/opt/bin/codex --no-daemon",
        ] {
            // The words of a prompt come as one argument.
            let mut args = args(line);
            if let Some(at) = args.iter().position(|arg| arg == "fix") {
                let prompt = args.split_off(at).join(" ");
                args.push(prompt);
            }
            assert!(!is_server(&args), "{line}");
        }
        assert!(!is_server(&[]));
    }

    #[cfg(unix)]
    #[test]
    fn a_process_that_holds_a_rollout_open_gives_it_once() {
        let dir = crate::testing::TempDir::new();
        let day = dir.path().canonicalize().unwrap();
        let rollout = day.join("rollout-2026-10-24T09-12-03-a.jsonl");
        let done = day.join("rollout-2026-10-24T09-12-03-b.jsonl.zst");
        std::fs::write(&done, "").unwrap();
        let first = std::fs::File::create(&rollout).unwrap();
        let again = std::fs::File::open(&rollout).unwrap();
        let finished = std::fs::File::open(&done).unwrap();
        let me = std::process::id();
        let found = Looks::default().look(&[me, 999_999_999], &[]);
        assert_eq!(found.len(), 1, "one of them doesn't run");
        // Other tests in this process hold rollouts of their own.
        let mut mine = found[&me].rollouts.clone();
        mine.retain(|path| path.starts_with(&day));
        assert_eq!(mine, [rollout]);
        assert_eq!(found[&me].cwd, std::env::current_dir().ok());
        assert!(found[&me].started.is_some_and(|at| at <= Timestamp::now()));
        assert!(!found[&me].served);
        drop((first, again, finished));
    }

    #[test]
    fn compressed_rollouts_are_never_read() {
        assert!(is_rollout(Path::new(
            "/x/rollout-2026-10-24T09-12-03-a.jsonl"
        )));
        assert!(!is_rollout(Path::new(
            "/x/rollout-2026-10-24T09-12-03-a.jsonl.zst"
        )));
        assert!(!is_rollout(Path::new("/x/history.jsonl")));
    }
}
