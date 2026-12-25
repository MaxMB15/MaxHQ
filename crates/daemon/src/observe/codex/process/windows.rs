// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The rollouts Codex holds open on Windows, which can't list a process's
//! open files but says who holds one file. So this first gathers the
//! rollouts that may be open. Codex keeps a lock file named after each
//! thread it runs, and the thread's ID says which day folder in
//! `sessions/YYYY/MM/DD` its rollout began in. Releases without the locks
//! write only rollouts, and those begun since the oldest process started
//! are candidates too.
//!
//! The Mac and Linux list a process's open files directly, which also
//! gives its working folder. Neither the session files nor the locks do.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::Timestamp;

use uuid::Uuid;

#[cfg(windows)]
use super::Held;
use super::{is_rollout, Home};
use crate::observe::codex::rollout::thread_id;

/// The folder in a home where Codex locks each thread it runs, with a file
/// named `<thread ID>.lock`.
const LOCKS: &str = "thread-writer-locks";

/// How much earlier than its session's process a rollout may seem to have
/// begun, since the file system and the process table keep their own times.
const SLACK: Duration = Duration::from_secs(60);

/// What each process in `pids` holds open, for those that hold a rollout.
/// The working folder stays unknown, so the observer takes the session's
/// own from its rollout.
#[cfg(windows)]
pub fn held(pids: &[u32], homes: &[Home]) -> HashMap<u32, Held> {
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
    .into_iter()
    .map(|(pid, rollouts)| (pid, Held::by(pid, None, rollouts)))
    .collect()
}

/// The open rollouts of each session in `started`, which gives when each
/// one's process started, if the system said. `holding` lists the
/// processes that hold a file open.
fn find(
    started: &HashMap<u32, Option<SystemTime>>,
    homes: &[Home],
    now: SystemTime,
    mut holding: impl FnMut(&Path) -> io::Result<Vec<u32>>,
) -> HashMap<u32, Vec<PathBuf>> {
    let mut found: HashMap<u32, Vec<PathBuf>> = HashMap::new();
    let oldest = started.values().flatten().min();
    let since = oldest.map(|&oldest| oldest.checked_sub(SLACK).unwrap_or(oldest));
    for home in homes {
        let sessions = home.dir.join("sessions");
        let mut paths = since.map_or_else(Vec::new, |since| begun_since(&sessions, since, now));
        paths.extend(resumed(&home.dir.join(LOCKS), &sessions, &paths));
        for path in paths {
            let holders = match holding(&path) {
                Ok(holders) => holders,
                Err(error) => {
                    // It may have gone since the folder was read.
                    tracing::debug!(path = %path.display(), %error, "couldn't ask who holds a rollout");
                    continue;
                }
            };
            for pid in holders.into_iter().filter(|pid| started.contains_key(pid)) {
                let rollouts = found.entry(pid).or_default();
                if !rollouts.contains(&path) {
                    rollouts.push(path.clone());
                }
            }
        }
    }
    found
}

/// The rollouts of the threads locked in `locks` that aren't in `known`,
/// such as one begun last week that you resumed today. A lock file can
/// outlive its thread, so who holds the rollout is still asked.
fn resumed(locks: &Path, sessions: &Path, known: &[PathBuf]) -> Vec<PathBuf> {
    let known: Vec<String> = known.iter().filter_map(|path| thread_id(path)).collect();
    std::fs::read_dir(locks)
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            let name = entry.ok()?.file_name();
            let thread = name.to_str()?.strip_suffix(".lock")?.to_owned();
            (!known.contains(&thread)).then_some(thread)
        })
        .filter_map(|thread| rollout_of(sessions, &thread))
        .collect()
}

/// The rollout of `thread`, whose ID holds the time it began.
fn rollout_of(sessions: &Path, thread: &str) -> Option<PathBuf> {
    let (secs, _) = Uuid::parse_str(thread).ok()?.get_timestamp()?.to_unix();
    let began = SystemTime::UNIX_EPOCH + Duration::from_secs(secs);
    days(began, began)
        .into_iter()
        .filter_map(|day| std::fs::read_dir(day_folder(sessions, day)).ok())
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .find(|path| thread_id(path).as_deref() == Some(thread))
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
        assert_eq!(found, HashMap::from([(10, vec![new])]));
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
        assert!(found.is_empty());
    }

    #[test]
    fn with_no_start_time_nothing_is_asked_about() {
        let dir = TempDir::new();
        let (home, _, _) = home(&dir);
        let started = HashMap::from([(10, None)]);
        let found = find(&started, &[home], SystemTime::now(), |path| {
            panic!("asked about {}", path.display())
        });
        assert!(found.is_empty());
    }

    #[test]
    fn a_resumed_threads_older_rollout_is_found_through_its_lock() {
        let dir = TempDir::new();
        let (home, new, _) = home(&dir);
        // Its ID says it began on 2025-09-21.
        let thread = "01996c02-dc00-7a52-9d1e-3f4a5b6c7d8e";
        let sessions = dir.path().join("sessions");
        let resumed = sessions.join(format!(
            "2025/09/21/rollout-2025-09-21T09-00-00-{thread}.jsonl"
        ));
        fs::create_dir_all(resumed.parent().unwrap()).unwrap();
        fs::write(&resumed, "{}\n").unwrap();
        let locks = dir.path().join(LOCKS);
        fs::create_dir_all(&locks).unwrap();
        for lock in [
            ".coordination.lock".to_owned(),
            format!("{thread}.lock"),
            // A thread with no prompt yet has no rollout.
            "01996c02-dc00-7a52-9d1e-000000000000.lock".to_owned(),
        ] {
            fs::write(locks.join(lock), "").unwrap();
        }
        let now = SystemTime::now();
        // The process that runs it started long after, and one whose start
        // the system doesn't give finds it all the same.
        for (start, asked) in [
            (Some(now - HOUR), vec![new, resumed.clone()]),
            (None, vec![resumed.clone()]),
        ] {
            let mut seen = Vec::new();
            let found = find(
                &HashMap::from([(10, start)]),
                std::slice::from_ref(&home),
                now,
                |path| {
                    seen.push(path.to_path_buf());
                    Ok(if path == resumed { vec![10] } else { vec![] })
                },
            );
            assert_eq!(seen, asked);
            assert_eq!(found[&10], std::slice::from_ref(&resumed));
        }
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
        assert!(found.is_empty());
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
