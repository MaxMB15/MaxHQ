// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::hash::{DefaultHasher, Hash, Hasher};
use std::io;
use std::path::{Path, PathBuf};

use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

use super::Room;

#[allow(unsafe_code)]
pub fn room(dir: &Path) -> io::Result<Room> {
    let path = crate::win::wide(dir)?;
    let (mut free, mut total) = (0u64, 0u64);
    // SAFETY: `path` is NUL-terminated and lives for the call, which only
    // writes `free` and `total`; the third number it may fill is left out.
    crate::win::check(unsafe {
        GetDiskFreeSpaceExW(path.as_ptr(), &mut free, &mut total, std::ptr::null_mut())
    })?;
    Ok(Room { free, total })
}

/// The drive or share that `dir` starts with.
pub fn top(dir: &Path) -> io::Result<PathBuf> {
    dir.metadata()?;
    let top = dir.ancestors().last().unwrap_or(dir);
    Ok(top.to_owned())
}

/// Told by [`top`], since a folder says nothing else of its drive.
pub fn id(dir: &Path) -> io::Result<u64> {
    let mut hasher = DefaultHasher::new();
    top(dir)?.to_string_lossy().to_lowercase().hash(&mut hasher);
    Ok(hasher.finish())
}
