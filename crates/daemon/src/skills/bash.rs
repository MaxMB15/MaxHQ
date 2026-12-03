// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The bash a pack's installer runs in, and the user it runs as. Unix has
//! bash on `PATH`. Windows has it only with Git for Windows, as Git Bash.

use std::io;
use std::path::PathBuf;
use std::process::Command;

/// Why a pack's installer can't run on Windows without Git Bash, and
/// where to get it.
const NO_GIT_BASH: &str = "the pack's installer needs Git Bash, which isn't on this device. \
                           Install Git Bash from the device's Tools in MaxHQ, or Git for \
                           Windows from git-scm.com, then try again.";

/// What to start to run a bash script: `bash`, found on `PATH` as it
/// starts, on Unix. On Windows it's Git Bash, as [`maxhq_os::git_bash`]
/// finds it, and an error that says the installer needs it when there's
/// none.
pub fn git_bash() -> io::Result<PathBuf> {
    pick(cfg!(windows), maxhq_os::git_bash::find)
}

/// [`git_bash`] on Windows when `windows`, with `find` looking for Git
/// Bash.
fn pick(windows: bool, find: impl FnOnce() -> Option<PathBuf>) -> io::Result<PathBuf> {
    if !windows {
        return Ok(PathBuf::from("bash"));
    }
    find().ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, NO_GIT_BASH))
}

/// Makes `command` run as the user `uid` in the group `gid`. Only Unix
/// runs `maxd` as root for another user; Windows says it can't.
pub fn as_user(command: &mut Command, uid: u32, gid: u32) -> io::Result<&mut Command> {
    imp::as_user(command, uid, gid)
}

#[cfg(unix)]
mod imp {
    use std::io;
    use std::os::unix::process::CommandExt;
    use std::process::Command;

    pub fn as_user(command: &mut Command, uid: u32, gid: u32) -> io::Result<&mut Command> {
        Ok(command.uid(uid).gid(gid))
    }
}

#[cfg(windows)]
mod imp {
    use std::io;
    use std::process::Command;

    pub fn as_user(_command: &mut Command, _uid: u32, _gid: u32) -> io::Result<&mut Command> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "Windows can't start the installer as another user",
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_runs_git_bash_and_says_where_to_get_it() {
        let found = PathBuf::from(r"C:\Program Files\Git\bin\bash.exe");
        assert_eq!(pick(true, || Some(found.clone())).unwrap(), found);
        let missing = pick(true, || None).unwrap_err();
        assert_eq!(missing.kind(), io::ErrorKind::NotFound);
        assert!(missing
            .to_string()
            .contains("Install Git Bash from the device's Tools"));
        assert_eq!(
            pick(false, || panic!("Unix never looks")).unwrap(),
            PathBuf::from("bash")
        );
    }

    #[cfg(unix)]
    #[test]
    fn unix_runs_the_bash_on_path() {
        assert_eq!(git_bash().unwrap(), PathBuf::from("bash"));
    }

    #[cfg(unix)]
    #[test]
    fn unix_starts_it_as_another_user() {
        let mut command = Command::new("true");
        let mine = (
            rustix::process::getuid().as_raw(),
            rustix::process::getgid().as_raw(),
        );
        assert!(as_user(&mut command, mine.0, mine.1).is_ok());
    }
}
