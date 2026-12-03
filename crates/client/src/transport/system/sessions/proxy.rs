// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A host's `ProxyCommand`, run through a shell as ssh runs it: `cmd.exe`
//! on Windows and your `$SHELL` elsewhere. Its stdin and stdout are the
//! stream the login runs over, and its stderr says why it ended.

use std::process::Command;

use crate::transport::spawned::spawn;
use crate::transport::{Conn, DialError};

/// Starts `line`, a command with its `%` tokens filled in.
pub(super) fn run(line: &str) -> Result<Conn, DialError> {
    let (shell, command) = shell(line);
    spawn(command, &shell)
        .map_err(|err| DialError::refused(format!("the ProxyCommand can't run: {}", err.reason)))
}

/// The shell ssh would run `line` in, and the command that runs it there.
#[cfg(unix)]
fn shell(line: &str) -> (String, Command) {
    let shell = std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "/bin/sh".to_owned());
    let mut command = Command::new(&shell);
    // As ssh does, so the command itself holds the pipes and ends with
    // them, not a shell waiting on it.
    command.arg("-c").arg(format!("exec {line}"));
    (shell, command)
}

/// The shell ssh would run `line` in, and the command that runs it there.
#[cfg(windows)]
fn shell(line: &str) -> (String, Command) {
    use std::os::windows::process::CommandExt;

    let shell = std::env::var("ComSpec")
        .ok()
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "cmd.exe".to_owned());
    let mut command = Command::new(&shell);
    // `/s` takes what's between the outer quotes as it stands, so the
    // command's own quotes reach it unchanged. `raw_arg` keeps Rust from
    // quoting it again, and `/d` skips any AutoRun that would print first.
    command.raw_arg(format!("/d /s /c \"{line}\""));
    (shell, command)
}
