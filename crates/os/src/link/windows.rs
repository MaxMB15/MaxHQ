// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Directory junctions, which any user can make where a symlink needs
//! admin rights or Developer Mode. A junction points at a folder, never
//! at a file, so the Windows update layout links a version's folder.
//!
//! An existing junction is re-pointed in place: one
//! `FSCTL_SET_REPARSE_POINT` replaces what it points at, so a reader
//! finds the old folder or the new one. Should the system refuse that,
//! the new junction is made beside it and renamed into place, which
//! leaves the name missing for a moment.
//!
//! A junction made by [`junction`] in place of a symlink keeps the target
//! as its caller wrote it in the name a listing prints, since the path the
//! system follows has to be absolute.

use std::ffi::OsString;
use std::fs;
use std::io;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

use windows_sys::Win32::Storage::FileSystem::{
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
};
use windows_sys::Win32::System::Ioctl::{FSCTL_GET_REPARSE_POINT, FSCTL_SET_REPARSE_POINT};
use windows_sys::Win32::System::SystemServices::IO_REPARSE_TAG_MOUNT_POINT;
use windows_sys::Win32::System::IO::DeviceIoControl;

use crate::win;

/// `target` as an absolute path, when it's a folder a junction can point
/// at.
fn folder(target: &Path) -> io::Result<PathBuf> {
    let target = std::path::absolute(target)?;
    if !target.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!(
                "a junction points at a folder, and {} isn't one",
                target.display()
            ),
        ));
    }
    Ok(target)
}

pub fn point(link: &Path, target: &Path) -> io::Result<()> {
    let data = mount_point(&folder(target)?, None)?;
    let temp = super::temp_for(link);
    // What a crash left behind: a junction or an empty folder.
    match fs::remove_dir(&temp) {
        Err(err) if err.kind() != io::ErrorKind::NotFound => return Err(err),
        _ => {}
    }
    match fs::symlink_metadata(link) {
        Ok(meta) if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 => {
            if set(link, &data).is_ok() {
                return Ok(());
            }
            make(&temp, &data)?;
            swap(link, &temp)
        }
        Ok(_) => Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            format!("{} is there and isn't a junction", link.display()),
        )),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            make(&temp, &data)?;
            fs::rename(&temp, link).inspect_err(|_| {
                let _ = fs::remove_dir(&temp);
            })
        }
        Err(err) => Err(err),
    }
}

pub fn junction(link: &Path, target: &Path, shown: &Path) -> io::Result<()> {
    make(link, &mount_point(&folder(target)?, Some(shown))?)
}

/// ERROR_NOT_A_REPARSE_POINT, what reading the reparse point of a plain
/// file or folder gives.
const NOT_A_REPARSE_POINT: i32 = 4390;

/// The most a reparse point holds, MAXIMUM_REPARSE_DATA_BUFFER_SIZE.
const MAX_REPARSE_DATA: u32 = 16 * 1024;

#[allow(unsafe_code)]
pub fn junction_names(link: &Path) -> io::Result<Option<(PathBuf, PathBuf)>> {
    let file = fs::OpenOptions::new()
        .access_mode(0)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(link)?;
    let mut data = vec![0u8; MAX_REPARSE_DATA as usize];
    let mut returned = 0u32;
    // SAFETY: the file is open for the call, and the call writes at most
    // `data.len()` bytes into `data` and their count into `returned`.
    let read = win::check(unsafe {
        DeviceIoControl(
            win::raw(&file),
            FSCTL_GET_REPARSE_POINT,
            std::ptr::null(),
            0,
            data.as_mut_ptr().cast(),
            MAX_REPARSE_DATA,
            &mut returned,
            std::ptr::null_mut(),
        )
    });
    match read {
        Err(err) if err.raw_os_error() == Some(NOT_A_REPARSE_POINT) => return Ok(None),
        Err(err) => return Err(err),
        Ok(()) => {}
    }
    data.truncate(returned as usize);
    Ok(names(&data))
}

/// A mount point's substitute name, without `\??\`, and its print name,
/// from its `REPARSE_DATA_BUFFER`; none for another kind of reparse point
/// or one that doesn't read.
fn names(data: &[u8]) -> Option<(PathBuf, PathBuf)> {
    let number = |at: usize| {
        Some(usize::from(u16::from_le_bytes([
            *data.get(at)?,
            *data.get(at + 1)?,
        ])))
    };
    let tag = u32::from_le_bytes(data.get(..4)?.try_into().ok()?);
    if tag != IO_REPARSE_TAG_MOUNT_POINT {
        return None;
    }
    let names = data.get(16..)?;
    let name = |offset: usize, len: usize| {
        let bytes = names.get(offset..offset.checked_add(len)?)?;
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        Some(OsString::from_wide(&units))
    };
    let substitute = name(number(8)?, number(10)?)?;
    let print = name(number(12)?, number(14)?)?;
    // The system's `\??\` is Win32's `\\?\`, which comes off where the
    // path means the same without it.
    let substitute = substitute.to_string_lossy();
    let target = match substitute.strip_prefix(r"\??\") {
        Some(rest) => crate::path::plain(PathBuf::from(format!(r"\\?\{rest}"))),
        None => PathBuf::from(substitute.as_ref()),
    };
    Some((target, PathBuf::from(print)))
}

pub fn resolve(link: &Path) -> io::Result<PathBuf> {
    // A junction names its target as `\??\C:\…`, which comes back as
    // `\\?\C:\…`. Without the prefix it's the folder [`point`] was given.
    fs::read_link(link).map(crate::path::plain)
}

/// Makes a junction at `path`, a name nothing has, with `data`.
fn make(path: &Path, data: &[u8]) -> io::Result<()> {
    fs::create_dir(path)?;
    set(path, data).inspect_err(|_| {
        let _ = fs::remove_dir(path);
    })
}

/// Moves the junction at `link` aside, `temp` into its place, and drops
/// the old one, which leaves the folder it pointed at alone.
fn swap(link: &Path, temp: &Path) -> io::Result<()> {
    let mut old = link.as_os_str().to_owned();
    old.push(".maxhq-old");
    let old = PathBuf::from(old);
    let _ = fs::remove_dir(&old);
    fs::rename(link, &old)?;
    if let Err(err) = fs::rename(temp, link) {
        let _ = fs::rename(&old, link);
        let _ = fs::remove_dir(temp);
        return Err(err);
    }
    fs::remove_dir(&old)
}

/// Writes `data` as the reparse point of the folder at `path`.
#[allow(unsafe_code)]
fn set(path: &Path, data: &[u8]) -> io::Result<()> {
    let folder = fs::OpenOptions::new()
        .write(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let len = u32::try_from(data.len()).map_err(io::Error::other)?;
    let mut returned = 0u32;
    // SAFETY: the folder is open for the call, `data` is `len` bytes,
    // and the call writes nothing back but `returned`.
    win::check(unsafe {
        DeviceIoControl(
            win::raw(&folder),
            FSCTL_SET_REPARSE_POINT,
            data.as_ptr().cast(),
            len,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
        )
    })
}

/// A mount point's `REPARSE_DATA_BUFFER` for `target`, an absolute
/// folder: the tag, the data's length, then the substitute name the
/// system follows (`\??\` and the path) and the name a listing prints,
/// `shown` or else the path, each ending in a NUL.
fn mount_point(target: &Path, shown: Option<&Path>) -> io::Result<Vec<u8>> {
    let text = target.to_string_lossy();
    let plain = text.strip_prefix(r"\\?\").unwrap_or(&text);
    let substitute: Vec<u16> = format!(r"\??\{plain}").encode_utf16().collect();
    let print: Vec<u16> = match shown {
        Some(shown) => shown.as_os_str().encode_wide().collect(),
        None => plain.encode_utf16().collect(),
    };
    let too_long = || io::Error::new(io::ErrorKind::InvalidInput, "the path is too long");
    let u16_of = |n: usize| u16::try_from(n).map_err(|_| too_long());
    let substitute_len = u16_of(substitute.len() * 2)?;
    let print_offset = u16_of((substitute.len() + 1) * 2)?;
    let print_len = u16_of(print.len() * 2)?;
    let names = (substitute.len() + print.len() + 2) * 2;
    let data_len = u16_of(8 + names)?;

    let mut buffer = Vec::with_capacity(8 + usize::from(data_len));
    buffer.extend_from_slice(&IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    buffer.extend_from_slice(&data_len.to_le_bytes());
    buffer.extend_from_slice(&0u16.to_le_bytes());
    buffer.extend_from_slice(&0u16.to_le_bytes());
    buffer.extend_from_slice(&substitute_len.to_le_bytes());
    buffer.extend_from_slice(&print_offset.to_le_bytes());
    buffer.extend_from_slice(&print_len.to_le_bytes());
    for unit in substitute.iter().chain(&[0]).chain(&print).chain(&[0]) {
        buffer.extend_from_slice(&unit.to_le_bytes());
    }
    Ok(buffer)
}
