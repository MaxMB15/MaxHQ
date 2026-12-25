// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whether the program that started a terminal session asked for quiet, by
//! running the CLI with `MAXHQ_NOTIFY=none`, as a script or a test does for
//! sessions that are none of your business. The system lets a user read the
//! environment of their own processes, on macOS and Linux alike, and one it
//! keeps to itself counts as not asking. Nothing else in there is looked
//! at, and nothing of it is kept.

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// The variable, with the one value that means something.
const QUIET: &str = "MAXHQ_NOTIFY=none";

/// Whether the process `pid` runs with [`QUIET`] in its environment. It
/// takes a few system calls for that one process.
pub fn asked_for(pid: u32) -> bool {
    let pid = Pid::from_u32(pid);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        false,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always),
    );
    system
        .process(pid)
        .is_some_and(|process| process.environ().iter().any(|entry| entry == QUIET))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    /// A program of this crate's own to look at: the test binary, waiting
    /// on its input in [`waits`]. The system hides the environment of its
    /// own programs, such as `sleep`.
    fn child(value: Option<&str>) -> std::process::Child {
        let mut command = Command::new(std::env::current_exe().expect("this test's program"));
        command
            .args(["--exact", "observe::hush::tests::waits", "--ignored"])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .env_remove("MAXHQ_NOTIFY");
        if let Some(value) = value {
            command.env("MAXHQ_NOTIFY", value);
        }
        command.spawn().expect("the test's program starts")
    }

    #[test]
    #[ignore = "the program the test below looks at"]
    fn waits() {
        let _ = std::io::stdin().read_line(&mut String::new());
    }

    #[test]
    fn only_none_in_its_environment_asks_for_quiet() {
        let mut quiet = child(Some("none"));
        // Just after a spawn the program may not be in place yet.
        let asked = (0..200).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(10));
            asked_for(quiet.id())
        });
        // Those two were in place as long, so what they show counts.
        let mut others = [child(Some("all")), child(None)];
        std::thread::sleep(std::time::Duration::from_millis(200));
        let theirs = others.each_ref().map(|child| asked_for(child.id()));
        for child in others.iter_mut().chain([&mut quiet]) {
            let _ = child.kill();
            let _ = child.wait();
        }
        assert!(asked);
        assert_eq!(theirs, [false, false]);
    }

    #[test]
    fn a_process_that_ended_asks_for_nothing() {
        let mut child = child(Some("none"));
        let _ = child.kill();
        let _ = child.wait();
        assert!(!asked_for(child.id()));
    }
}
