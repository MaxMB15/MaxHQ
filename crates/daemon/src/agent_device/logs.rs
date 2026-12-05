// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A lease's app log, read for `lease_run`'s `logs` form. agent-device's
//! `logs start` streams the app's output to `app.log` in the lease's
//! session folder, and moves it to `app.log.1` once it's 5 MiB. `maxd`
//! reads the two itself, backwards from the newest line, so an agent gets
//! the lines it wants without a shell on the test host.
//!
//! The session folder is the one `maxd` runs the lease's commands in,
//! under its own state folder. It must resolve to itself there, and a link
//! in place of a log file is refused, so neither the app nor agent-device
//! can point a read at another file.

#[cfg(test)]
mod tests;

use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::ops::ControlFlow;
use std::path::Path;

use maxhq_core::fs_ext::open_regular;
use maxhq_core::leases::{log_pattern, LogRead, MAX_OUTPUT_BYTES};
use maxhq_os::fsmode::file_id;

use super::SESSIONS_DIR;

/// The log `logs start` writes, then the one rotation keeps.
const LOGS: [&str; 2] = ["app.log", "app.log.1"];

/// The longest line an answer shows, in bytes. A longer one is cut.
pub const MAX_LINE_BYTES: usize = 2 * 1024;

/// What a cut line ends with.
pub const CUT: &str = "…[cut]";

/// The most of the logs one read goes through, from the newest line, in
/// bytes.
pub const MAX_SCAN_BYTES: u64 = 16 * 1024 * 1024;

/// How much of a line's front a read keeps to match and show.
const LINE_KEEP: usize = 16 * 1024;

/// How much a read takes from a file at once.
const BLOCK: u64 = 64 * 1024;

/// How agent-device starts a mark's line:
/// `[agent-device][mark][<time>] <text>`.
const MARK: &str = "[agent-device][mark][";

/// What a read answers before `logs start` ran.
pub const NO_LOG: &str = "There's no app log for this lease yet. Start one with lease_run \
                          [\"logs\", \"start\"], use the app, then read it.";

/// What a read answers when the session folder isn't where `maxd` made it.
const MOVED: &str = "The lease's log folder isn't a plain folder where MaxHQ keeps it, so \
                     MaxHQ won't read it.";

/// What a read answers when a log is a link or not a file.
const NOT_PLAIN: &str = "The lease's app log isn't a plain file, so MaxHQ won't read it.";

/// The lines one read answers.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LogLines {
    /// The newest lines that matched, oldest first, each at most
    /// [`MAX_LINE_BYTES`] and [`CUT`].
    pub lines: Vec<String>,
    /// How many lines matched in the part read, kept or not.
    pub matched: usize,
    /// Whether it kept fewer lines than asked because the answer reached
    /// [`MAX_OUTPUT_BYTES`].
    pub full: bool,
    /// Whether it stopped at [`MAX_SCAN_BYTES`] before the log's start.
    pub partial: bool,
    /// Whether a line it kept was cut.
    pub cut: bool,
}

/// Reads the app log of `session` under the state folder `state`: the
/// newest `read.lines` lines that match, after the newest mark it names.
pub fn read(state: &Path, session: &str, read: &LogRead) -> Result<LogLines, String> {
    read_within(state, session, read, MAX_SCAN_BYTES)
}

/// [`read`], going through at most `budget` bytes.
fn read_within(
    state: &Path,
    session: &str,
    read: &LogRead,
    budget: u64,
) -> Result<LogLines, String> {
    let pattern = read.matching.as_deref().map(log_pattern).transpose()?;
    let mark = read.since_mark.as_deref();
    let files = open(state, session)?;
    let keep = usize::from(read.lines);
    let mut got = LogLines::default();
    let mut bytes = 0;
    let mut found = false;
    got.partial = backwards(files, budget, |line| {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let text = String::from_utf8_lossy(line);
        if mark.is_some_and(|mark| is_mark(&text, mark)) {
            found = true;
            return ControlFlow::Break(());
        }
        if pattern
            .as_ref()
            .is_some_and(|pattern| !pattern.is_match(&text))
        {
            return ControlFlow::Continue(());
        }
        got.matched += 1;
        if got.lines.len() < keep && !got.full {
            let (shown, cut) = shown(&text);
            if bytes + shown.len() + 1 > MAX_OUTPUT_BYTES {
                got.full = true;
            } else {
                bytes += shown.len() + 1;
                got.cut |= cut;
                got.lines.push(shown);
            }
        }
        // With nothing to count, the newest lines are all it needs.
        let kept = got.lines.len() == keep || got.full;
        if pattern.is_none() && mark.is_none() && kept {
            return ControlFlow::Break(());
        }
        ControlFlow::Continue(())
    })
    .map_err(|err| format!("MaxHQ couldn't read the app log: {err}"))?;
    if let Some(mark) = mark
        && !found
    {
        return Err(no_mark(mark, got.partial));
    }
    got.lines.reverse();
    Ok(got)
}

/// The log files of `session`, newest first, each with its length.
fn open(state: &Path, session: &str) -> Result<Vec<(File, u64)>, String> {
    let named = !session.is_empty()
        && !matches!(session, "." | "..")
        && !session.contains(['/', '\\', '\0']);
    if !named {
        return Err(MOVED.to_owned());
    }
    let root = state.join(SESSIONS_DIR);
    let (root, dir) = match (
        std::fs::canonicalize(&root),
        std::fs::canonicalize(root.join(session)),
    ) {
        (Ok(root), Ok(dir)) => (root, dir),
        (Err(err), _) | (_, Err(err)) if err.kind() == io::ErrorKind::NotFound => {
            return Err(NO_LOG.to_owned());
        }
        _ => return Err(MOVED.to_owned()),
    };
    if dir.parent() != Some(root.as_path()) || dir.file_name() != Some(OsStr::new(session)) {
        return Err(MOVED.to_owned());
    }
    let mut files = Vec::new();
    let mut first = None;
    for name in LOGS {
        let file = match open_regular(&dir.join(name), false) {
            Ok(file) => file,
            Err(err) if err.kind() == io::ErrorKind::NotFound => continue,
            Err(_) => return Err(NOT_PLAIN.to_owned()),
        };
        let unread = |err: io::Error| format!("MaxHQ couldn't read the app log: {err}");
        // A rotation between the two opens leaves one file under both names.
        let id = file_id(&file).map_err(unread)?;
        if first.replace(id) == Some(id) {
            continue;
        }
        let length = file.metadata().map_err(unread)?.len();
        files.push((file, length));
    }
    if files.is_empty() {
        return Err(NO_LOG.to_owned());
    }
    Ok(files)
}

/// Hands each line of `files`, newest first, to `each` until it breaks,
/// reading the files as one log from the end of the first, the newest.
/// A line keeps only its first [`LINE_KEEP`] bytes. The answer is whether
/// it stopped at `budget` before the log's start; the line it was in then
/// isn't handed on, since its start wasn't read.
fn backwards(
    files: Vec<(File, u64)>,
    mut budget: u64,
    mut each: impl FnMut(&[u8]) -> ControlFlow<()>,
) -> io::Result<bool> {
    // The front of the line read so far, whose start comes before.
    let mut line: Vec<u8> = Vec::new();
    // Whether no line was handed on yet, so a newline at the very end
    // ends the last line rather than starting an empty one.
    let mut last = true;
    let mut block = vec![0; BLOCK as usize];
    for (mut file, mut left) in files {
        while left > 0 {
            if budget == 0 {
                return Ok(true);
            }
            let take = left.min(BLOCK).min(budget);
            left -= take;
            budget -= take;
            let block = &mut block[..take as usize];
            file.seek(SeekFrom::Start(left))?;
            file.read_exact(block)?;
            let mut end = block.len();
            while let Some(newline) = block[..end].iter().rposition(|&byte| byte == b'\n') {
                put_front(&mut line, &block[newline + 1..end]);
                end = newline;
                let skip = last && line.is_empty();
                last = false;
                if !skip && each(&line).is_break() {
                    return Ok(false);
                }
                line.clear();
            }
            put_front(&mut line, &block[..end]);
        }
    }
    if !(last && line.is_empty()) {
        let _ = each(&line);
    }
    Ok(false)
}

/// Puts `front` before `line`, keeping only the first [`LINE_KEEP`] bytes.
fn put_front(line: &mut Vec<u8>, front: &[u8]) {
    if front.is_empty() {
        return;
    }
    let front = &front[..front.len().min(LINE_KEEP)];
    let back = line.len().min(LINE_KEEP - front.len());
    line.truncate(back);
    line.splice(0..0, front.iter().copied());
}

/// Whether `line` is the mark agent-device writes for `text`.
fn is_mark(line: &str, text: &str) -> bool {
    line.strip_prefix(MARK)
        .and_then(|rest| rest.split_once("] "))
        .is_some_and(|(_, marked)| marked == text)
}

/// `text` as an answer shows it, cut at [`MAX_LINE_BYTES`], and whether
/// it was cut.
fn shown(text: &str) -> (String, bool) {
    if text.len() <= MAX_LINE_BYTES {
        return (text.to_owned(), false);
    }
    let mut end = MAX_LINE_BYTES;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    (format!("{}{CUT}", &text[..end]), true)
}

/// Why a read after `mark` found no such mark.
fn no_mark(mark: &str, partial: bool) -> String {
    let within = if partial {
        format!(" in its newest {} MiB", MAX_SCAN_BYTES / 1024 / 1024)
    } else {
        String::new()
    };
    format!(
        "The app log has no mark \"{mark}\"{within}. Set one with lease_run [\"logs\", \"mark\", \
         \"{mark}\"] before the steps you want to read, then read with it."
    )
}
