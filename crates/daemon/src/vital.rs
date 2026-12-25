// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Tasks `maxd` can't serve without. When one panics, `maxd` stops, since
//! launchd, systemd and the Windows launcher start it again only once it
//! has exited. The agents live in their holders, which stay up as they do
//! in any restart, and the next `maxd` takes them up from there.
//!
//! What panicked may panic again as soon as the next `maxd` reads the same
//! data, and launchd would start that one every 10 seconds and systemd
//! every 2. So a `maxd` that crashed waits before it exits, and longer
//! each time. It waits at its end rather than its start, so a restart you
//! ask for still comes at once.

use std::fs;
use std::future::{self, Future};
use std::path::Path;
use std::sync::LazyLock;
use std::time::Duration;

use maxhq_core::fs::{write_atomic, Atomic};
use maxhq_core::paths;
use maxhq_os::launcher::Backoff;
use maxhq_os::stop::Stops;
use tokio::sync::watch;
use tracing::{info, warn};

/// The file in the data folder with how long the last `maxd` to crash
/// waited, in seconds.
const PAUSE_FILE: &str = "crash-pause";

/// The vital task that panicked, once one has.
static CRASHED: LazyLock<watch::Sender<Option<&'static str>>> =
    LazyLock::new(|| watch::Sender::new(None));

/// Runs `task` as [`crate::spawn_task`] does, and has `maxd` stop if it
/// panics. A task that ends on its own stops nothing.
pub fn spawn(name: &'static str, task: impl Future<Output = ()> + Send + 'static) {
    let task = tokio::spawn(task);
    tokio::spawn(async move {
        if crate::panicked(name, task).await {
            CRASHED.send_replace(Some(name));
        }
    });
}

/// Names a vital task once it has panicked.
pub async fn crashed() -> &'static str {
    let mut crashed = CRASHED.subscribe();
    let name = match crashed.wait_for(Option::is_some).await {
        Ok(name) => *name,
        Err(_) => None,
    };
    match name {
        Some(name) => name,
        None => future::pending().await,
    }
}

/// Holds up the exit of a `maxd` that crashed after it ran for `ran`, until
/// the pause is over or something asks it to stop. On Windows the launcher
/// makes the same pause itself.
pub fn stay_down(ran: Duration) {
    if cfg!(windows) {
        return;
    }
    let (Some(data), Some(socket)) = (paths::data_dir(), paths::socket()) else {
        return;
    };
    let pause = pause(&data, ran);
    info!("maxd exits in {} s, to be started again", pause.as_secs());
    let waited = maxhq_os::rt::block_on(async move {
        let asked = async {
            match Stops::listen(&socket) {
                Ok(mut stops) => {
                    stops.next().await;
                }
                Err(_) => future::pending().await,
            }
        };
        let _ = tokio::time::timeout(pause, asked).await;
    });
    if let Err(err) = waited {
        warn!(%err, "couldn't wait");
    }
}

/// How long to wait now, which `data` remembers for the next crash.
fn pause(data: &Path, ran: Duration) -> Duration {
    let file = data.join(PAUSE_FILE);
    let last = fs::read_to_string(&file)
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .map(Duration::from_secs);
    // A clock set back in between says nothing about when that was.
    let ago = fs::metadata(&file)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|then| then.elapsed().ok());
    let pause = next(last.zip(ago), ran);
    if let Err(err) = write_atomic(&file, pause.as_secs().to_string().as_bytes(), Atomic::PLAIN) {
        warn!(%err, "couldn't note the crash");
    }
    pause
}

/// The pause after a run of `ran`, where `last` is the pause after the
/// crash before it and how long ago that began. It grows as the Windows
/// launcher's does, while one crash follows another.
fn next(last: Option<(Duration, Duration)>, ran: Duration) -> Duration {
    let backoff = Backoff::SERVICE;
    match last {
        // Since then came that pause, the service manager's own and this
        // run. Any longer, and a good run came in between.
        Some((pause, ago))
            if ran < backoff.reset_after && ago < pause + 2 * backoff.reset_after =>
        {
            backoff.after(pause)
        }
        _ => backoff.first,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;

    const SECOND: Duration = Duration::from_secs(1);

    #[test]
    fn crashes_in_a_row_wait_longer_each_time() {
        let dir = TempDir::new();
        let waits: Vec<u64> = (0..7)
            .map(|_| pause(dir.path(), SECOND).as_secs())
            .collect();
        assert_eq!(waits, [2, 4, 8, 16, 32, 60, 60]);
        assert_eq!(
            pause(dir.path(), 60 * SECOND).as_secs(),
            2,
            "it ran well for a while first"
        );
    }

    #[test]
    fn an_old_crash_doesnt_count() {
        assert_eq!(next(None, SECOND), 2 * SECOND);
        // The pause of 8 s, launchd's 10 s and a run of 40 s.
        let soon = Some((8 * SECOND, 58 * SECOND));
        assert_eq!(next(soon, 40 * SECOND), 16 * SECOND);
        let days_ago = Some((60 * SECOND, 200_000 * SECOND));
        assert_eq!(next(days_ago, SECOND), 2 * SECOND);
    }
}
