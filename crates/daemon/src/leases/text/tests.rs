// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_core::leases::LogRead;
use maxhq_protocol::ids::LeaseId;

use super::*;
use crate::agent_device::logs::LogLines;

fn read(matching: Option<&str>, since_mark: Option<&str>) -> LogRead {
    LogRead {
        lines: 200,
        matching: matching.map(str::to_owned),
        since_mark: since_mark.map(str::to_owned),
    }
}

fn got(lines: &[&str], matched: usize) -> LogLines {
    LogLines {
        lines: lines.iter().map(|line| (*line).to_owned()).collect(),
        matched,
        ..LogLines::default()
    }
}

#[test]
fn a_log_read_says_how_many_lines_matched_then_shows_them() {
    let plain = read(None, None);
    assert_eq!(
        log_lines(&plain, &got(&["one", "two"], 2)),
        "The newest 2 lines of the app log, oldest first:\none\ntwo"
    );
    assert_eq!(log_lines(&plain, &got(&[], 0)), "The app log is empty.");

    let errors = read(Some("error"), None);
    assert_eq!(log_lines(&errors, &got(&[], 0)), "No line matches `error`.");
    assert_eq!(
        log_lines(&errors, &got(&["an error"], 1)),
        "1 line matches `error`.\nOldest first:\nan error"
    );
    assert_eq!(
        log_lines(&errors, &got(&["b error"], 4)),
        "4 lines match `error`.\nThe newest 1, oldest first:\nb error"
    );

    let marked = read(None, Some("tap"));
    assert_eq!(
        log_lines(&marked, &got(&[], 0)),
        "No lines since the mark \"tap\"."
    );
    assert_eq!(
        log_lines(&marked, &got(&["after"], 1)),
        "1 line since the mark \"tap\".\nOldest first:\nafter"
    );
    let both = read(Some("error"), Some("tap"));
    assert_eq!(
        log_lines(&both, &got(&[], 0)),
        "No line since the mark \"tap\" matches `error`."
    );
}

#[test]
fn a_log_read_says_what_it_left_out() {
    let all = LogLines {
        partial: true,
        full: true,
        cut: true,
        ..got(&["x"], 9)
    };
    let said = log_lines(&read(Some("x"), None), &all);
    let lines: Vec<&str> = said.lines().collect();
    assert_eq!(lines[0], "9 lines match `x`.");
    assert_eq!(lines[1], "Only the newest 16 MiB of the log were read.");
    assert!(
        lines[2].starts_with("The answer stopped at 64 KiB"),
        "{said}"
    );
    assert_eq!(lines[3], "Lines over 2 KiB are cut where …[cut] shows.");
    assert_eq!(&lines[4..], ["The newest 1, oldest first:", "x"]);
}

#[test]
fn a_log_read_shows_as_a_command_in_the_recent_list() {
    assert_eq!(logs_command(&read(None, None)), ["logs", "read", "200"]);
    assert_eq!(
        logs_command(&read(Some("a b"), Some("tap"))),
        [
            "logs",
            "read",
            "200",
            "--match",
            "a b",
            "--since-mark",
            "tap"
        ]
    );
}

#[test]
fn only_logs_path_and_logs_start_get_the_read_hint() {
    let lease = LeaseId::generate();
    let words = |words: &[&str]| {
        words
            .iter()
            .map(|word| (*word).to_owned())
            .collect::<Vec<_>>()
    };
    for given in [
        &["logs", "path"][..],
        &["logs", "start"],
        &["logs", "--json", "path"],
    ] {
        let hint = log_hint(lease, &words(given)).expect("a hint");
        assert!(hint.contains(&format!("\"lease\": \"{lease}\"")), "{hint}");
    }
    for given in [
        &["logs", "mark", "path"][..],
        &["logs", "stop"],
        &["logs"],
        &["snapshot", "path"],
        &[],
    ] {
        assert_eq!(log_hint(lease, &words(given)), None, "{given:?}");
    }
}
