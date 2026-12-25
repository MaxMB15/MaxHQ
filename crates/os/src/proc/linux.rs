// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a reader of processes asks Linux, through `/proc`: the list of
//! every process, and one process's arguments, working folder and open
//! files. It only reads files, so its tests run on any Unix, against a
//! folder laid out as `/proc` is.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::Listed;

const PROC: &str = "/proc";

pub fn list() -> io::Result<Vec<Listed>> {
    list_in(Path::new(PROC))
}

pub fn cwd_of(pid: u32) -> Option<PathBuf> {
    fs::read_link(folder(Path::new(PROC), pid).join("cwd")).ok()
}

pub fn open_files(pid: u32) -> io::Result<Vec<PathBuf>> {
    open_files_in(Path::new(PROC), pid)
}

pub fn args_of(pid: u32) -> Option<Vec<String>> {
    args_in(Path::new(PROC), pid)
}

pub fn started_at(pid: u32) -> Option<SystemTime> {
    let hz = rustix::param::clock_ticks_per_second();
    started_in(Path::new(PROC), pid, hz)
}

/// The boot time, plus the clock ticks after it that `stat` gives a start
/// in, `hz` of them a second.
fn started_in(root: &Path, pid: u32, hz: u64) -> Option<SystemTime> {
    let stat = stat(root, pid)?;
    let (_, fields) = stat.rsplit_once(')')?;
    let ticks: u64 = fields.split_whitespace().nth(19)?.parse().ok()?;
    let system = fs::read_to_string(root.join("stat")).ok()?;
    let booted = system
        .lines()
        .find_map(|line| line.strip_prefix("btime "))?;
    let since_boot = Duration::from_millis(ticks.checked_mul(1000)?.checked_div(hz)?);
    Some(UNIX_EPOCH + Duration::from_secs(booted.trim().parse().ok()?) + since_boot)
}

fn folder(root: &Path, pid: u32) -> PathBuf {
    root.join(pid.to_string())
}

fn list_in(root: &Path) -> io::Result<Vec<Listed>> {
    Ok(fs::read_dir(root)?
        .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
        // One that ended in the meantime has no `stat`.
        .filter_map(|pid| listed(pid, &stat(root, pid)?))
        .collect())
}

/// A process's `stat`, which others may read whoever runs it. The name in
/// it can be any bytes.
fn stat(root: &Path, pid: u32) -> Option<String> {
    let bytes = fs::read(folder(root, pid).join("stat")).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Reads `<pid> (<name>) <state> <parent> …`. The name can hold spaces and
/// brackets, so it ends at the last one.
fn listed(pid: u32, stat: &str) -> Option<Listed> {
    let (head, fields) = stat.rsplit_once(')')?;
    let (_, name) = head.split_once('(')?;
    Some(Listed {
        pid,
        parent: fields.split_whitespace().nth(1)?.parse().ok()?,
        name: name.to_owned(),
    })
}

fn open_files_in(root: &Path, pid: u32) -> io::Result<Vec<PathBuf>> {
    Ok(fs::read_dir(folder(root, pid).join("fd"))?
        .filter_map(|entry| fs::read_link(entry.ok()?.path()).ok())
        // A socket or a pipe reads as `socket:[123]`.
        .filter(|path| path.is_absolute())
        .collect())
}

fn args_in(root: &Path, pid: u32) -> Option<Vec<String>> {
    let bytes = fs::read(folder(root, pid).join("cmdline")).ok()?;
    let bytes = bytes.strip_suffix(&[0]).unwrap_or(&bytes);
    // A kernel thread and a process that ended have none.
    (!bytes.is_empty()).then(|| {
        bytes
            .split(|byte| *byte == 0)
            .map(|arg| String::from_utf8_lossy(arg).into_owned())
            .collect()
    })
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::symlink;

    use super::*;

    /// A folder laid out as `/proc` is, removed when the test ends.
    struct Fake(PathBuf);

    impl Fake {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("maxhq-os-proc-{}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            let codex = root.join("4100");
            fs::create_dir_all(codex.join("fd")).unwrap();
            fs::write(
                codex.join("stat"),
                "4100 (codex) S 4000 4100 4100 0 -1 0 0 0 0 0 7 5 0 0 20 0 9 0 250 0",
            )
            .unwrap();
            fs::write(
                root.join("stat"),
                "cpu 1 2 3\nbtime 1798145911\nprocesses 9\n",
            )
            .unwrap();
            fs::write(codex.join("cmdline"), b"codex\0resume\0--last\0").unwrap();
            symlink("/work/shop", codex.join("cwd")).unwrap();
            symlink("/home/dev/.codex/a.jsonl", codex.join("fd/9")).unwrap();
            symlink("socket:[912]", codex.join("fd/10")).unwrap();
            let odd = root.join("4000");
            fs::create_dir_all(&odd).unwrap();
            fs::write(odd.join("stat"), "4000 (a (b) c) S 1 4000 4000 0 -1").unwrap();
            fs::write(odd.join("cmdline"), "").unwrap();
            fs::create_dir_all(root.join("sys")).unwrap();
            Self(root)
        }
    }

    impl Drop for Fake {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn processes_and_their_files_come_from_proc() {
        let fake = Fake::new();
        let mut found = list_in(&fake.0).unwrap();
        found.sort_by_key(|process| process.pid);
        let of = |pid, parent, name: &str| Listed {
            pid,
            parent,
            name: name.into(),
        };
        assert_eq!(found, [of(4000, 1, "a (b) c"), of(4100, 4000, "codex")]);
        assert_eq!(
            open_files_in(&fake.0, 4100).unwrap(),
            [Path::new("/home/dev/.codex/a.jsonl")]
        );
        assert!(open_files_in(&fake.0, 5000).is_err());
        assert_eq!(
            args_in(&fake.0, 4100).unwrap(),
            ["codex", "resume", "--last"]
        );
        assert_eq!(args_in(&fake.0, 4000), None);
        assert_eq!(
            started_in(&fake.0, 4100, 100),
            Some(UNIX_EPOCH + Duration::from_millis(1_798_145_913_500))
        );
        assert_eq!(started_in(&fake.0, 5000, 100), None);
    }
}
