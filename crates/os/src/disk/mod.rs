// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How much room a disk has left.

use std::io;
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix as imp;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as imp;

/// What a disk holds, in bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Room {
    /// Free for this user.
    pub free: u64,
    /// The whole disk.
    pub total: u64,
}

/// Bytes free for this user on the disk that holds the folder `dir`,
/// which has to exist.
pub fn free_space(dir: &Path) -> io::Result<u64> {
    room(dir).map(|room| room.free)
}

/// The same, with how large the disk is.
pub fn room(dir: &Path) -> io::Result<Room> {
    imp::room(dir)
}

/// Bytes free on the disk that holds `dir` once the system drops what it
/// only keeps while there's room, such as a Mac's local snapshots. The Finder
/// shows this number. A Mac takes a while to work it out, so ask it when
/// [`room`] has little to say. Elsewhere it's what `room` gives.
pub fn free_once_purged(dir: &Path) -> io::Result<u64> {
    let free = free_space(dir)?;
    #[cfg(target_os = "macos")]
    let free = free.max(macos::for_important_use(dir).unwrap_or(0));
    Ok(free)
}

/// The top folder of the disk that holds `dir`, such as `/Volumes/Work` or
/// `D:\`, as far as the folders above it show.
pub fn top(dir: &Path) -> io::Result<PathBuf> {
    imp::top(dir)
}

/// A number that every folder on the disk that holds `dir` has, and none on
/// another disk that's there. Folders of one disk can have another [`top`],
/// since a Mac puts parts of its data volume all over the system's.
pub fn id(dir: &Path) -> io::Result<u64> {
    imp::id(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_exists_has_room_and_one_that_doesnt_fails() {
        let temp = std::env::temp_dir();
        let here = room(&temp).unwrap();
        assert!(here.free > 0 && here.free <= here.total);
        assert!(free_once_purged(&temp).unwrap() > 0);
        let nowhere = temp.join("maxhq-no-such-folder/a");
        assert!(free_space(&nowhere).is_err());
        assert!(free_once_purged(&nowhere).is_err());
        assert!(top(&nowhere).is_err());
        assert!(id(&nowhere).is_err());
    }

    #[test]
    fn a_disks_top_holds_the_folder_and_is_its_own_top() {
        let temp = std::env::temp_dir().canonicalize().unwrap();
        let above = top(&temp).unwrap();
        assert!(temp.starts_with(&above), "{above:?}");
        assert_eq!(top(&above).unwrap(), above);
        assert_eq!(id(&above).unwrap(), id(&temp).unwrap());
        assert_eq!(room(&above).unwrap().total, room(&temp).unwrap().total);
    }
}
