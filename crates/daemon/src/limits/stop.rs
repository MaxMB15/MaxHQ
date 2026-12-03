// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Stopping one process an agent started, when you ask: it's asked to end,
//! and ended 5 seconds later if it's still there. The process is named by
//! its ID and start, so an ID the system gave to another process since is
//! never stopped.

use std::time::Duration;

use maxhq_os::proc::{self, Stop};

/// How long a process gets to end on its own.
pub const GRACE: Duration = Duration::from_secs(5);

/// The answer when the process is gone or another took its ID.
pub const GONE: &str = "That process already ended.";

/// Stops the process `pid` that started at `start`, after `grace` for it
/// to end on its own. Fails when it isn't that process anymore.
pub fn stop(pid: u32, start: u64, grace: Duration) -> Result<(), String> {
    if proc::started(pid) != Some(start) {
        return Err(GONE.into());
    }
    let how = Stop::GENTLEST;
    proc::stop(pid, how).map_err(|err| format!("Couldn't stop the process: {err}"))?;
    if how == Stop::Hard {
        return Ok(());
    }
    tokio::spawn(async move {
        tokio::time::sleep(grace).await;
        if proc::started(pid) == Some(start) {
            let _ = proc::stop(pid, Stop::Hard);
        }
    });
    Ok(())
}

#[cfg(all(test, unix))]
mod tests {
    use std::process::{Command, Stdio};

    use super::*;

    fn wait_gone(child: &mut std::process::Child) -> bool {
        for _ in 0..100 {
            if child.try_wait().expect("waits").is_some() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        false
    }

    #[tokio::test]
    async fn only_the_process_that_started_then_is_stopped() {
        let mut child = Command::new("sleep").arg("30").spawn().expect("sleep runs");
        let start = proc::started(child.id()).expect("a start");
        assert_eq!(stop(child.id(), start + 1, GRACE), Err(GONE.into()));
        assert!(child.try_wait().expect("waits").is_none(), "still runs");
        assert_eq!(stop(child.id(), start, GRACE), Ok(()));
        assert!(wait_gone(&mut child));
    }

    #[tokio::test]
    async fn one_that_won_t_end_is_ended_after_the_grace() {
        // The shell ignores SIGTERM and waits on its input, which never
        // comes.
        let mut child = Command::new("/bin/sh")
            .args(["-c", "trap '' TERM; read line"])
            .stdin(Stdio::piped())
            .spawn()
            .expect("sh runs");
        // Give the shell time to set its trap.
        std::thread::sleep(Duration::from_millis(200));
        let start = proc::started(child.id()).expect("a start");
        assert_eq!(stop(child.id(), start, Duration::from_millis(300)), Ok(()));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(
            child.try_wait().expect("waits").is_none(),
            "ignored SIGTERM"
        );
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(wait_gone(&mut child));
    }
}
