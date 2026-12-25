// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::ffi::CString;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use super::Room;

#[allow(unsafe_code)]
pub fn room(dir: &Path) -> io::Result<Room> {
    let path = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "the path holds a NUL"))?;
    let mut stat = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: `path` is a NUL-terminated string and `stat` is a buffer of
    // the right type, which `statvfs` fills when it returns 0.
    let stat = unsafe {
        if libc::statvfs(path.as_ptr(), stat.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        stat.assume_init()
    };
    #[allow(
        clippy::useless_conversion,
        reason = "the field types differ by platform"
    )]
    let (avail, blocks, block) = (
        u64::from(stat.f_bavail),
        u64::from(stat.f_blocks),
        u64::from(stat.f_frsize).max(1),
    );
    Ok(Room {
        free: avail.saturating_mul(block),
        total: blocks.saturating_mul(block),
    })
}

/// The last folder above `dir` on the same file system.
pub fn top(dir: &Path) -> io::Result<PathBuf> {
    let dir = dir.canonicalize()?;
    let on = dir.metadata()?.dev();
    let top = dir
        .ancestors()
        .take_while(|above| above.metadata().is_ok_and(|meta| meta.dev() == on))
        .last();
    Ok(top.unwrap_or(&dir).to_owned())
}

pub fn id(dir: &Path) -> io::Result<u64> {
    dir.metadata().map(|meta| meta.dev())
}
