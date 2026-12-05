// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::fs;
use std::path::PathBuf;

use maxhq_core::leases::{LogRead, DEFAULT_LOG_LINES, MAX_OUTPUT_BYTES};

use super::*;
use crate::testing::TempDir;

const SESSION: &str = "mhq-0123456789abcdef0123456789abcdef";

/// A state folder in a fresh temporary folder.
struct State {
    _dir: TempDir,
    state: PathBuf,
}

impl State {
    fn new() -> Self {
        let dir = TempDir::new();
        let state = dir.path().join("state");
        fs::create_dir(&state).unwrap();
        Self { _dir: dir, state }
    }

    /// The lease's session folder, made.
    fn session(&self) -> PathBuf {
        let dir = self.state.join(SESSIONS_DIR).join(SESSION);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Writes `text` to the session's `name`.
    fn write(&self, name: &str, text: &[u8]) {
        fs::write(self.session().join(name), text).unwrap();
    }

    fn read(&self, read: &LogRead) -> Result<LogLines, String> {
        super::read(&self.state, SESSION, read)
    }

    fn lines(&self, read: &LogRead) -> Vec<String> {
        self.read(read).unwrap().lines
    }
}

fn last(lines: u16) -> LogRead {
    LogRead {
        lines,
        matching: None,
        since_mark: None,
    }
}

fn matching(pattern: &str) -> LogRead {
    LogRead {
        lines: DEFAULT_LOG_LINES,
        matching: Some(pattern.to_owned()),
        since_mark: None,
    }
}

fn since(mark: &str, pattern: Option<&str>) -> LogRead {
    LogRead {
        lines: DEFAULT_LOG_LINES,
        matching: pattern.map(str::to_owned),
        since_mark: Some(mark.to_owned()),
    }
}

fn mark(text: &str) -> String {
    format!("[agent-device][mark][2026-12-05T10:00:00.000Z] {text}\n")
}

#[test]
fn it_answers_the_newest_lines_oldest_first() {
    let state = State::new();
    state.write("app.log", b"one\ntwo\nthree\n");
    let got = state.read(&last(2)).unwrap();
    assert_eq!(got.lines, ["two", "three"]);
    assert!(!got.full && !got.partial && !got.cut);
    assert_eq!(state.lines(&last(10)), ["one", "two", "three"]);
}

#[test]
fn a_line_still_being_written_counts_and_blank_lines_stay() {
    let state = State::new();
    state.write("app.log", b"one\r\n\r\ntwo\n\nhalf");
    assert_eq!(state.lines(&last(10)), ["one", "", "two", "", "half"]);
    state.write("app.log", b"");
    let got = state.read(&last(10)).unwrap();
    assert_eq!((got.lines.len(), got.matched), (0, 0));
}

#[test]
fn it_reads_on_into_the_rotated_log_as_one() {
    let state = State::new();
    // Rotation can fall inside a line.
    state.write("app.log.1", b"one\ntwo\nthr");
    state.write("app.log", b"ee\nfour\n");
    assert_eq!(state.lines(&last(10)), ["one", "two", "three", "four"]);
    // Only the rotated one, just after a rotation.
    fs::remove_file(state.session().join("app.log")).unwrap();
    assert_eq!(state.lines(&last(10)), ["one", "two", "thr"]);
}

#[test]
fn many_blocks_read_back_in_order_and_every_match_counts() {
    let state = State::new();
    let mut old = String::new();
    for n in 0..6000 {
        old.push_str(&format!("line {n}\n"));
    }
    let mut new = String::new();
    for n in 6000..12000 {
        new.push_str(&format!("line {n}\n"));
    }
    state.write("app.log.1", old.as_bytes());
    state.write("app.log", new.as_bytes());
    let got = state.read(&last(2000)).unwrap();
    assert_eq!(got.lines.len(), 2000);
    assert_eq!(got.lines[0], "line 10000");
    assert_eq!(got.lines[1999], "line 11999");

    let got = state
        .read(&LogRead {
            lines: 3,
            ..matching(r"^line 5\d{3}$")
        })
        .unwrap();
    assert_eq!(got.matched, 1000);
    assert_eq!(got.lines, ["line 5997", "line 5998", "line 5999"]);
}

#[test]
fn a_pattern_picks_lines_and_counts_them_all() {
    let state = State::new();
    state.write(
        "app.log",
        b"ok\nERROR one\nok\nerror two\nfine\nError three\n",
    );
    let got = state
        .read(&LogRead {
            lines: 2,
            ..matching("(?i)error")
        })
        .unwrap();
    assert_eq!(got.matched, 3);
    assert_eq!(got.lines, ["error two", "Error three"]);
    let none = state.read(&matching("panic")).unwrap();
    assert_eq!((none.matched, none.lines.len()), (0, 0));
    // A pattern the tool would refuse never reads.
    assert!(state.read(&matching("(")).unwrap_err().contains("`match`"));
}

#[test]
fn a_mark_starts_the_read_at_its_newest_line() {
    let state = State::new();
    let log = format!(
        "before\n{}between\n{}error after\nafter\n{}",
        mark("tap"),
        mark("tap"),
        mark("other")
    );
    state.write("app.log", log.as_bytes());
    let got = state.read(&since("tap", None)).unwrap();
    assert_eq!(
        got.lines,
        ["error after", "after", mark("other").trim_end()]
    );
    assert_eq!(got.matched, 3);
    let got = state.read(&since("tap", Some("error"))).unwrap();
    assert_eq!(
        (got.matched, got.lines),
        (1, vec!["error after".to_owned()])
    );
    // Nothing after the newest mark yet.
    state.write("app.log", format!("one\n{}", mark("tap")).as_bytes());
    let got = state.read(&since("tap", None)).unwrap();
    assert_eq!((got.matched, got.lines.len()), (0, 0));

    let missing = state.read(&since("nope", None)).unwrap_err();
    assert!(missing.contains("no mark \"nope\""), "{missing}");
    assert!(missing.contains(r#"["logs", "mark", "nope"]"#), "{missing}");
}

#[test]
fn long_lines_are_cut_on_a_character() {
    let state = State::new();
    let wide = "é".repeat(MAX_LINE_BYTES);
    let huge = format!("START{}", "x".repeat(200 * 1024));
    state.write("app.log", format!("{wide}\n{huge}\nshort\n").as_bytes());
    let got = state.read(&last(10)).unwrap();
    assert!(got.cut);
    assert_eq!(got.lines.len(), 3);
    assert!(got.lines[0].ends_with(CUT) && got.lines[0].starts_with('é'));
    assert!(got.lines[0].len() <= MAX_LINE_BYTES + CUT.len());
    assert!(got.lines[1].starts_with("STARTxxx") && got.lines[1].ends_with(CUT));
    assert_eq!(got.lines[2], "short");
}

#[test]
fn the_answer_stops_at_its_size_limit() {
    let state = State::new();
    let line = "y".repeat(99);
    let log = format!("{line}\n").repeat(2000);
    state.write("app.log", log.as_bytes());
    let got = state.read(&last(2000)).unwrap();
    assert!(got.full);
    let bytes: usize = got.lines.iter().map(|line| line.len() + 1).sum();
    assert!(bytes <= MAX_OUTPUT_BYTES);
    assert_eq!(got.lines.len(), MAX_OUTPUT_BYTES / 100);
}

#[test]
fn a_read_goes_through_only_so_much_of_the_log() {
    let state = State::new();
    let log = format!("{}\n", "z".repeat(1023)).repeat(64);
    state.write("app.log", format!("first error\n{log}").as_bytes());
    let pattern = matching("error");
    let got = read_within(&state.state, SESSION, &pattern, 16 * 1024).unwrap();
    assert!(got.partial);
    assert_eq!(got.matched, 0);
    // The line it stopped inside isn't answered as if it were whole.
    let got = read_within(&state.state, SESSION, &last(100), 16 * 1024 + 10).unwrap();
    assert!(got.partial);
    assert_eq!(got.lines.len(), 16);
    let missing = read_within(&state.state, SESSION, &since("tap", None), 4096).unwrap_err();
    assert!(missing.contains("in its newest 16 MiB"), "{missing}");
}

#[test]
fn no_log_yet_says_how_to_start_one() {
    let state = State::new();
    assert_eq!(state.read(&last(10)).unwrap_err(), NO_LOG);
    state.session();
    assert_eq!(state.read(&last(10)).unwrap_err(), NO_LOG);
    assert!(NO_LOG.contains(r#"["logs", "start"]"#));
}

#[test]
fn only_a_session_folders_own_name_reads() {
    let state = State::new();
    state.write("app.log", b"one\n");
    for name in ["", ".", "..", "a/b", "..\\x", "mhq\0"] {
        assert_eq!(
            read(&state.state, name, &last(1)).unwrap_err(),
            MOVED,
            "{name:?}"
        );
    }
}

#[test]
fn a_folder_in_place_of_the_log_is_refused() {
    let state = State::new();
    fs::create_dir_all(state.session().join("app.log")).unwrap();
    assert_eq!(state.read(&last(1)).unwrap_err(), NOT_PLAIN);
}

#[test]
fn one_file_under_both_names_reads_once() {
    let state = State::new();
    state.write("app.log", b"one\ntwo\n");
    let dir = state.session();
    fs::hard_link(dir.join("app.log"), dir.join("app.log.1")).unwrap();
    assert_eq!(state.lines(&last(10)), ["one", "two"]);
}

#[cfg(unix)]
#[test]
fn a_link_in_place_of_the_log_is_refused() {
    let state = State::new();
    let secret = state.state.join("secret");
    fs::write(&secret, "secret\n").unwrap();
    std::os::unix::fs::symlink(&secret, state.session().join("app.log")).unwrap();
    assert_eq!(state.read(&last(1)).unwrap_err(), NOT_PLAIN);
    fs::remove_file(state.session().join("app.log")).unwrap();
    std::os::unix::fs::symlink(&secret, state.session().join("app.log.1")).unwrap();
    assert_eq!(state.read(&last(1)).unwrap_err(), NOT_PLAIN);
}

#[cfg(unix)]
#[test]
fn a_session_folder_that_links_elsewhere_is_refused() {
    let state = State::new();
    let elsewhere = state.state.join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    fs::write(elsewhere.join("app.log"), "secret\n").unwrap();
    let sessions = state.state.join(SESSIONS_DIR);
    fs::create_dir_all(&sessions).unwrap();
    std::os::unix::fs::symlink(&elsewhere, sessions.join(SESSION)).unwrap();
    assert_eq!(state.read(&last(1)).unwrap_err(), MOVED);
    // A link to another session's folder is refused as well.
    fs::remove_file(sessions.join(SESSION)).unwrap();
    let other = sessions.join("mhq-other");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("app.log"), "theirs\n").unwrap();
    std::os::unix::fs::symlink(&other, sessions.join(SESSION)).unwrap();
    assert_eq!(state.read(&last(1)).unwrap_err(), MOVED);
}

#[cfg(unix)]
#[test]
fn a_sessions_folder_that_is_a_link_still_reads() {
    // The state folder itself may sit behind a link, such as /var on macOS.
    let state = State::new();
    state.write("app.log", b"one\n");
    let through = state.state.parent().unwrap().join("through");
    std::os::unix::fs::symlink(&state.state, &through).unwrap();
    assert_eq!(read(&through, SESSION, &last(1)).unwrap().lines, ["one"]);
}
