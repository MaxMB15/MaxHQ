// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Codex sessions on Windows, which has neither `ps` nor `lsof`. A snapshot
//! of the process table lists the processes. The rollouts each one holds
//! open come from the session files: Codex begins each thread's rollout in
//! `sessions/YYYY/MM/DD` in its home, in the folder for the day it began,
//! and keeps it open while the thread runs. So the rollouts begun since the
//! oldest session started are the candidates, and the system says which
//! processes hold each one.
//!
//! The Mac keeps `lsof` and Linux `/proc`. They list a process's open
//! files directly, so they also find a resumed thread's older rollout and
//! the process's working folder, which the session files can't give.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::Timestamp;

use super::{is_rollout, Home, OpenFiles};

/// How much earlier than its session's process a rollout may seem to have
/// begun, since the file system and the process table keep their own times.
const SLACK: Duration = Duration::from_secs(60);

/// Every process on the device, each named by its program's file name.
/// Empty when the snapshot fails.
#[cfg(windows)]
pub fn list() -> Vec<super::Process> {
    match maxhq_os::win::process::processes() {
        Ok(entries) => entries
            .into_iter()
            .map(|entry| super::Process {
                pid: entry.pid,
                ppid: entry.parent,
                command: entry.exe,
            })
            .collect(),
        Err(error) => {
            tracing::debug!(%error, "couldn't list the processes");
            Vec::new()
        }
    }
}

/// The open rollouts of each process in `pids` that still runs. The
/// working folder stays unknown, so the observer takes the session's own
/// from its rollout.
#[cfg(windows)]
pub fn open_files(pids: &[u32], homes: &[Home]) -> HashMap<u32, OpenFiles> {
    let started = crate::observe::process::running(pids)
        .into_iter()
        .map(|(pid, started)| (pid, started.map(maxhq_os::win::process::time_of)))
        .collect();
    find(
        &started,
        homes,
        SystemTime::now(),
        maxhq_os::win::process::holding,
    )
}

/// The open rollouts of each session in `started`, which gives when each
/// one's process started, if the system said. `holding` lists the
/// processes that hold a file open.
fn find(
    started: &HashMap<u32, Option<SystemTime>>,
    homes: &[Home],
    now: SystemTime,
    mut holding: impl FnMut(&Path) -> io::Result<Vec<u32>>,
) -> HashMap<u32, OpenFiles> {
    let mut found: HashMap<u32, OpenFiles> = started
        .keys()
        .map(|&pid| (pid, OpenFiles::default()))
        .collect();
    // Every rollout a session holds began after its process started, so
    // the oldest start bounds them all.
    let Some(&oldest) = started.values().flatten().min() else {
        return found;
    };
    let since = oldest.checked_sub(SLACK).unwrap_or(oldest);
    for home in homes {
        for path in begun_since(&home.dir.join("sessions"), since, now) {
            let holders = match holding(&path) {
                Ok(holders) => holders,
                Err(error) => {
                    // It may have gone since the folder was read.
                    tracing::debug!(path = %path.display(), %error, "couldn't ask who holds a rollout");
                    continue;
                }
            };
            for pid in holders {
                if let Some(files) = found.get_mut(&pid)
                    && !files.rollouts.contains(&path)
                {
                    files.rollouts.push(path.clone());
                }
            }
        }
    }
    found
}

/// The rollouts in `sessions` begun at or after `since`, from the day
/// folders between `since` and `now`. A file whose creation time can't be
/// read is kept, so it's asked about rather than missed.
fn begun_since(sessions: &Path, since: SystemTime, now: SystemTime) -> Vec<PathBuf> {
    days(since, now)
        .into_iter()
        .filter_map(|day| std::fs::read_dir(day_folder(sessions, day)).ok())
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| is_rollout(&entry.path()))
        .filter(|entry| {
            entry
                .metadata()
                .and_then(|metadata| metadata.created())
                .map_or(true, |created| created >= since)
        })
        .map(|entry| entry.path())
        .collect()
}

/// The folder Codex keeps the rollouts begun on `day` in.
fn day_folder(sessions: &Path, day: Date) -> PathBuf {
    sessions
        .join(format!("{:04}", day.year()))
        .join(format!("{:02}", day.month()))
        .join(format!("{:02}", day.day()))
}

/// Each UTC day from the one before `from` to the one after `to`. Codex
/// names its folders by the local date, which is never more than a day
/// from the UTC one, so this covers every time zone.
fn days(from: SystemTime, to: SystemTime) -> Vec<Date> {
    let date = |time: SystemTime| {
        Timestamp::try_from(time)
            .ok()
            .map(|time| time.to_zoned(TimeZone::UTC).date())
    };
    let first = date(from).and_then(|day| day.yesterday().ok());
    let last = date(to).and_then(|day| day.tomorrow().ok());
    let (Some(mut day), Some(last)) = (first, last) else {
        return Vec::new();
    };
    let mut days = Vec::new();
    while day <= last {
        days.push(day);
        match day.tomorrow() {
            Ok(next) => day = next,
            Err(_) => break,
        }
    }
    days
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::testing::TempDir;

    const HOUR: Duration = Duration::from_secs(3600);

    /// A home with a rollout begun now in today's folder, and an old one
    /// in a folder years back.
    fn home(dir: &TempDir) -> (Home, PathBuf, PathBuf) {
        let home = Home {
            dir: dir.path().to_path_buf(),
            real: dir.path().to_path_buf(),
        };
        let today = Timestamp::now().to_zoned(TimeZone::UTC).date();
        let sessions = dir.path().join("sessions");
        let new = day_folder(&sessions, today).join("rollout-2026-12-01T09-00-00-new.jsonl");
        let old = sessions.join("2020/01/01/rollout-2020-01-01T09-00-00-old.jsonl");
        for path in [&new, &old] {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "{}\n").unwrap();
        }
        fs::write(new.with_file_name("history.jsonl"), "").unwrap();
        (home, new, old)
    }

    #[test]
    fn a_rollout_a_session_holds_is_found_and_old_folders_are_skipped() {
        let dir = TempDir::new();
        let (home, new, _) = home(&dir);
        let now = SystemTime::now();
        let started = HashMap::from([(10, Some(now - HOUR)), (11, Some(now - 2 * HOUR))]);
        let mut asked = Vec::new();
        let found = find(&started, &[home], now, |path| {
            asked.push(path.to_path_buf());
            // 99 isn't a session, so it's left out.
            Ok(vec![10, 99])
        });
        assert_eq!(asked, vec![new.clone()]);
        assert_eq!(found[&10].rollouts, vec![new]);
        assert!(found[&11].rollouts.is_empty());
        assert!(found[&10].cwd.is_none());
        assert!(!found.contains_key(&99));
    }

    #[test]
    fn a_rollout_begun_before_every_session_is_not_asked_about() {
        let dir = TempDir::new();
        let (home, _, _) = home(&dir);
        let now = SystemTime::now();
        let started = HashMap::from([(10, Some(now + HOUR))]);
        let found = find(&started, &[home], now, |path| {
            panic!("asked about {}", path.display())
        });
        assert!(found[&10].rollouts.is_empty());
    }

    #[test]
    fn with_no_start_time_nothing_is_asked_about() {
        let dir = TempDir::new();
        let (home, _, _) = home(&dir);
        let started = HashMap::from([(10, None)]);
        let found = find(&started, &[home], SystemTime::now(), |path| {
            panic!("asked about {}", path.display())
        });
        assert_eq!(found.keys().collect::<Vec<_>>(), vec![&10]);
    }

    #[test]
    fn a_file_that_went_is_skipped() {
        let dir = TempDir::new();
        let (home, _, _) = home(&dir);
        let now = SystemTime::now();
        let started = HashMap::from([(10, Some(now - HOUR))]);
        let found = find(&started, &[home], now, |_| {
            Err(io::Error::from(io::ErrorKind::NotFound))
        });
        assert!(found[&10].rollouts.is_empty());
    }

    #[test]
    fn days_cover_a_day_each_side_for_time_zones() {
        let at = |text: &str| SystemTime::from(text.parse::<Timestamp>().unwrap());
        let days = days(at("2026-11-30T23:00:00Z"), at("2026-12-01T01:00:00Z"));
        let days: Vec<String> = days.into_iter().map(|day| day.to_string()).collect();
        assert_eq!(
            days,
            ["2026-11-29", "2026-11-30", "2026-12-01", "2026-12-02"]
        );
        assert_eq!(
            day_folder(Path::new("s"), "2026-03-07".parse().unwrap()),
            Path::new("s").join("2026").join("03").join("07")
        );
    }
}
