// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The lease tools' calls once checked, and the limits on them. The tools
//! read the arguments into a [`LeaseCall`], and `maxd`'s leases run it for
//! a caller on the device that hosts the kind.

use std::path::PathBuf;

use maxhq_protocol::ids::LeaseId;
use maxhq_protocol::leases::{KeyPress, Orientation, TestKind};

/// How long `lease_open` waits for a busy host when the agent doesn't say,
/// in seconds.
pub const DEFAULT_WAIT_SECONDS: u16 = 120;

/// The longest `lease_open` may wait for a busy host, in seconds.
pub const MAX_WAIT_SECONDS: u16 = 600;

/// How long one `lease_run` command may run when the agent doesn't say, in
/// seconds.
pub const DEFAULT_RUN_SECONDS: u32 = 120;

/// The longest one `lease_run` command may run, in seconds.
pub const MAX_RUN_SECONDS: u32 = 600;

/// The most of stdout and of stderr one command answers with, in bytes.
pub const MAX_OUTPUT_BYTES: usize = 64 * 1024;

/// The largest app `lease_install` takes, in bytes.
pub const MAX_INSTALL_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// The most keys one `lease_run` takes in its list.
pub const MAX_KEYS: usize = 64;

/// The most times over one `lease_run` presses its keys.
pub const MAX_KEY_REPEAT: u16 = 500;

/// The most presses one `lease_run` makes, its keys times its repeat.
pub const MAX_KEY_PRESSES: usize = 500;

/// The longest edge of a screenshot an agent gets, in pixels. Larger ones
/// are scaled down.
pub const MAX_SCREEN_EDGE: u32 = 1280;

/// How many lines a `logs` read answers when the agent doesn't say.
pub const DEFAULT_LOG_LINES: u16 = 200;

/// The most lines one `logs` read answers.
pub const MAX_LOG_LINES: u16 = 2000;

/// The longest `match` or `since_mark` a `logs` read takes, in characters.
pub const MAX_LOG_TEXT: usize = 200;

/// The most memory a `match` compiles to, in bytes.
const MAX_PATTERN_BYTES: usize = 4 * 1024 * 1024;

/// What a `logs` read asks of a lease's app log.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogRead {
    /// How many of the newest lines that match to answer, at most
    /// [`MAX_LOG_LINES`].
    pub lines: u16,
    /// The regular expression a line must match, if any, as
    /// [`log_pattern`] reads it.
    pub matching: Option<String>,
    /// The text of the mark to read after, if any: only the lines after
    /// the newest mark with it count.
    pub since_mark: Option<String>,
}

/// The regular expression a `logs` read's `match` gives, or why it can't
/// be one: longer than [`MAX_LOG_TEXT`], too large once compiled, or not
/// a pattern at all.
pub fn log_pattern(pattern: &str) -> Result<regex::Regex, String> {
    if pattern.chars().count() > MAX_LOG_TEXT {
        return Err(format!("`match` is longer than {MAX_LOG_TEXT} characters."));
    }
    regex::RegexBuilder::new(pattern)
        .size_limit(MAX_PATTERN_BYTES)
        .build()
        .map_err(|err| match err {
            regex::Error::CompiledTooBig(_) => {
                "`match` is too complex; make it simpler.".to_owned()
            }
            regex::Error::Syntax(why) => {
                // The last line says what's wrong; the ones before draw it.
                let why = why
                    .lines()
                    .rev()
                    .find_map(|line| line.strip_prefix("error: "))
                    .unwrap_or(why.trim());
                format!("`match` isn't a regular expression MaxHQ reads: {why}.")
            }
            _ => "`match` isn't a regular expression MaxHQ reads.".to_owned(),
        })
}

/// One checked call to a lease tool.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LeaseCall {
    /// `list_test_hosts`: this device's hosts, the caller's leases, and
    /// which linked devices host the kinds this one doesn't.
    ListTestHosts,
    /// `lease_open`: asks for a host of one kind.
    Open {
        /// The kind.
        kind: TestKind,
        /// How long the lease lasts, or the device's default.
        minutes: Option<u16>,
        /// How long to wait in the queue before giving up, at most
        /// [`MAX_WAIT_SECONDS`].
        wait_seconds: u16,
    },
    /// `lease_run`: runs one allowed agent-device command.
    Run {
        /// The lease.
        lease: LeaseId,
        /// The subcommand and its arguments, without the flags `maxd`
        /// adds.
        command: Vec<String>,
        /// How long it may run, at most [`MAX_RUN_SECONDS`].
        timeout_seconds: u32,
    },
    /// `lease_run` with `keys`: presses keys on a Simulator or emulator,
    /// as a hardware keyboard does.
    Keys {
        /// The lease.
        lease: LeaseId,
        /// The presses, in order, at most [`MAX_KEYS`].
        keys: Vec<KeyPress>,
        /// How many times over to press them all, at least 1, and at most
        /// [`MAX_KEY_PRESSES`] presses in all.
        repeat: u16,
        /// How long the presses may take, at most [`MAX_RUN_SECONDS`].
        timeout_seconds: u32,
    },
    /// `lease_run` with `orientation`: turns a Simulator's or emulator's
    /// screen, or says which way it is.
    Rotate {
        /// The lease.
        lease: LeaseId,
        /// Which way to turn it, none to say which way it is.
        to: Option<Orientation>,
        /// How long the turn may take, at most [`MAX_RUN_SECONDS`].
        timeout_seconds: u32,
    },
    /// `lease_run` with `logs`: reads the app log `logs start` keeps on a
    /// Simulator or emulator.
    Logs {
        /// The lease.
        lease: LeaseId,
        /// Which lines.
        read: LogRead,
    },
    /// `lease_screenshot`: a PNG of the machine's screen.
    Screenshot {
        /// The lease.
        lease: LeaseId,
    },
    /// `lease_install`: installs an app from the caller's place.
    Install {
        /// The lease.
        lease: LeaseId,
        /// The `.app`, `.ipa` or `.apk`, resolved inside the caller's
        /// workspace or folder.
        source: PathBuf,
    },
    /// `lease_pair`: starts a throwaway test `maxd` beside the lease's
    /// Simulator for the app there to pair with, and answers its code.
    Pair {
        /// The lease.
        lease: LeaseId,
        /// A `maxd` build to run, resolved inside the caller's workspace or
        /// folder, or none for the test host's own.
        maxd: Option<PathBuf>,
    },
    /// `lease_close`: ends the lease.
    Close {
        /// The lease.
        lease: LeaseId,
    },
}

impl LeaseCall {
    /// The lease the call acts on, if it names one.
    pub fn lease(&self) -> Option<LeaseId> {
        match self {
            LeaseCall::ListTestHosts | LeaseCall::Open { .. } => None,
            LeaseCall::Run { lease, .. }
            | LeaseCall::Keys { lease, .. }
            | LeaseCall::Rotate { lease, .. }
            | LeaseCall::Logs { lease, .. }
            | LeaseCall::Screenshot { lease }
            | LeaseCall::Install { lease, .. }
            | LeaseCall::Pair { lease, .. }
            | LeaseCall::Close { lease } => Some(*lease),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_calls_on_a_lease_name_one() {
        let lease = LeaseId::derive("lease");
        assert_eq!(LeaseCall::ListTestHosts.lease(), None);
        assert_eq!(
            LeaseCall::Open {
                kind: TestKind::IosSimulator,
                minutes: None,
                wait_seconds: DEFAULT_WAIT_SECONDS,
            }
            .lease(),
            None
        );
        assert_eq!(LeaseCall::Screenshot { lease }.lease(), Some(lease));
        assert_eq!(LeaseCall::Pair { lease, maxd: None }.lease(), Some(lease));
        assert_eq!(
            LeaseCall::Run {
                lease,
                command: vec!["snapshot".into()],
                timeout_seconds: DEFAULT_RUN_SECONDS,
            }
            .lease(),
            Some(lease)
        );
        assert_eq!(
            LeaseCall::Keys {
                lease,
                keys: vec![KeyPress::parse("Backspace").unwrap()],
                repeat: 1,
                timeout_seconds: DEFAULT_RUN_SECONDS,
            }
            .lease(),
            Some(lease)
        );
        assert_eq!(
            LeaseCall::Rotate {
                lease,
                to: None,
                timeout_seconds: DEFAULT_RUN_SECONDS,
            }
            .lease(),
            Some(lease)
        );
        let read = LogRead {
            lines: DEFAULT_LOG_LINES,
            matching: None,
            since_mark: None,
        };
        assert_eq!(LeaseCall::Logs { lease, read }.lease(), Some(lease));
    }

    #[test]
    fn a_log_pattern_is_checked_and_kept_small() {
        let pattern = log_pattern("(?i)error|fatal").expect("a pattern");
        assert!(pattern.is_match("FATAL: out of memory"));
        let why = log_pattern("(").expect_err("unclosed");
        assert_eq!(
            why,
            "`match` isn't a regular expression MaxHQ reads: unclosed group."
        );
        assert_eq!(
            log_pattern(&"a".repeat(MAX_LOG_TEXT + 1)).expect_err("long"),
            "`match` is longer than 200 characters."
        );
        // The cap counts characters, not bytes.
        assert!(log_pattern(&"é".repeat(MAX_LOG_TEXT)).is_ok());
        // The size cap leaves the patterns people write alone.
        for usual in [
            r"(?i)\b(error|fatal|exception|crash)\b",
            r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*\[(ERROR|WARN)\]",
            r"\w+Exception: .{0,200}",
            r"(?i)[\p{L}\d_]{1,40} failed",
            r"\w{30}",
        ] {
            assert!(log_pattern(usual).is_ok(), "{usual}");
        }
        assert_eq!(
            log_pattern(r"\w{1000}").expect_err("too big"),
            "`match` is too complex; make it simpler."
        );
    }
}
