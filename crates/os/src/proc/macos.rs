// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a reader of processes asks macOS, through libproc: the list of
//! every process, and one process's arguments, working folder and open
//! files. Each answer comes from a call or two, so a poll that asks every
//! few seconds costs far less than starting `ps` and `lsof` does.

use std::ffi::{c_char, c_int, OsString};
use std::io;
use std::mem::{size_of, MaybeUninit};
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::Listed;

/// `PROC_PIDFDVNODEPATHINFO` from `sys/proc_info.h`.
const PROC_PIDFDVNODEPATHINFO: c_int = 2;

/// `struct vnode_fdinfowithpath` from `sys/proc_info.h`, which libc
/// leaves out.
#[repr(C)]
struct OpenFile {
    /// `struct proc_fileinfo`: how the descriptor was opened.
    _how: [u32; 6],
    file: libc::vnode_info_path,
}

/// The kinds of descriptor [`descriptors`] can list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    File,
    Socket,
}

pub fn list() -> io::Result<Vec<Listed>> {
    Ok(pids()?.into_iter().filter_map(listed).collect())
}

/// The ID of every process.
#[allow(unsafe_code)]
fn pids() -> io::Result<Vec<c_int>> {
    // SAFETY: a null buffer asks only for the count.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    let count = usize::try_from(count).map_err(|_| io::Error::last_os_error())?;
    // Room for the ones that start between the two calls.
    let mut pids: Vec<c_int> = vec![0; count + 64];
    let bytes = c_int::try_from(pids.len() * size_of::<c_int>()).map_err(io::Error::other)?;
    // SAFETY: `pids` has room for `bytes` bytes, and the call writes at most
    // that.
    let got = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
    pids.truncate(usize::try_from(got).map_err(|_| io::Error::last_os_error())?);
    Ok(pids)
}

/// One process of the list, or none when it ended in the meantime.
fn listed(pid: c_int) -> Option<Listed> {
    // The short form answers for other users' processes too.
    let info: libc::proc_bsdshortinfo = pid_info(pid, libc::PROC_PIDT_SHORTBSDINFO)?;
    Some(Listed {
        pid: info.pbsi_pid,
        parent: info.pbsi_ppid,
        name: text(&info.pbsi_comm),
    })
}

/// The answer of `proc_pidinfo` for one flavor, whose struct `T` has to be.
/// None when the process is gone or another user's.
#[allow(unsafe_code)]
fn pid_info<T: Plain>(pid: c_int, flavor: c_int) -> Option<T> {
    let size = c_int::try_from(size_of::<T>()).ok()?;
    let mut raw = MaybeUninit::<T>::zeroed();
    // SAFETY: the buffer is one `T`, and the call writes at most `size`
    // bytes to it.
    let got = unsafe { libc::proc_pidinfo(pid, flavor, 0, raw.as_mut_ptr().cast(), size) };
    // SAFETY: `Plain` types hold only integers and arrays of them, so any
    // bytes are a valid value.
    (got == size).then(|| unsafe { raw.assume_init() })
}

/// A struct of integers and arrays of them, which any bytes make a valid
/// value of.
///
/// # Safety
///
/// The type must hold nothing else.
#[allow(unsafe_code)]
unsafe trait Plain {}

// SAFETY: `sys/proc_info.h` gives each only integers and arrays of them.
#[allow(unsafe_code)]
unsafe impl Plain for libc::proc_bsdshortinfo {}
// SAFETY: as above.
#[allow(unsafe_code)]
unsafe impl Plain for libc::proc_vnodepathinfo {}
// SAFETY: as above.
#[allow(unsafe_code)]
unsafe impl Plain for OpenFile {}

pub fn started_at(pid: u32) -> Option<SystemTime> {
    // `started` counts microseconds since 1970 here.
    Some(UNIX_EPOCH + Duration::from_micros(super::started(pid)?))
}

pub fn cwd_of(pid: u32) -> Option<PathBuf> {
    let info: libc::proc_vnodepathinfo =
        pid_info(c_int::try_from(pid).ok()?, libc::PROC_PIDVNODEPATHINFO)?;
    path(&info.pvi_cdir)
}

pub fn open_files(pid: u32) -> io::Result<Vec<PathBuf>> {
    let pid = c_int::try_from(pid).map_err(io::Error::other)?;
    Ok(descriptors(pid, Kind::File)?
        .into_iter()
        .filter_map(|fd| path(&open_file(pid, fd)?.file))
        .collect())
}

/// The descriptors of process `pid` that are sockets.
pub fn sockets(pid: u32) -> io::Result<Vec<c_int>> {
    descriptors(
        c_int::try_from(pid).map_err(io::Error::other)?,
        Kind::Socket,
    )
}

/// The descriptors of a process that are of one kind.
#[allow(unsafe_code)]
fn descriptors(pid: c_int, kind: Kind) -> io::Result<Vec<c_int>> {
    // SAFETY: a null buffer asks only for the size.
    let needed =
        unsafe { libc::proc_pidinfo(pid, libc::PROC_PIDLISTFDS, 0, std::ptr::null_mut(), 0) };
    let needed = usize::try_from(needed).map_err(io::Error::other)?;
    if needed == 0 {
        return Err(io::Error::last_os_error());
    }
    let room = needed / size_of::<libc::proc_fdinfo>() + 16;
    let mut fds = vec![
        libc::proc_fdinfo {
            proc_fd: 0,
            proc_fdtype: 0,
        };
        room
    ];
    let bytes = c_int::try_from(room * size_of::<libc::proc_fdinfo>()).map_err(io::Error::other)?;
    // SAFETY: `fds` has room for `bytes` bytes, and the call writes at most
    // that.
    let got = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDLISTFDS,
            0,
            fds.as_mut_ptr().cast(),
            bytes,
        )
    };
    let got = usize::try_from(got).map_err(io::Error::other)?;
    fds.truncate(got / size_of::<libc::proc_fdinfo>());
    let wanted = match kind {
        Kind::File => libc::PROX_FDTYPE_VNODE,
        Kind::Socket => libc::PROX_FDTYPE_SOCKET,
    };
    Ok(fds
        .into_iter()
        .filter(|fd| c_int::try_from(fd.proc_fdtype) == Ok(wanted))
        .map(|fd| fd.proc_fd)
        .collect())
}

/// What a file descriptor of a process has open.
#[allow(unsafe_code)]
fn open_file(pid: c_int, fd: c_int) -> Option<OpenFile> {
    let size = c_int::try_from(size_of::<OpenFile>()).ok()?;
    let mut raw = MaybeUninit::<OpenFile>::zeroed();
    // SAFETY: the buffer is one `vnode_fdinfowithpath`, and the call writes
    // at most `size` bytes to it.
    let got = unsafe {
        libc::proc_pidfdinfo(
            pid,
            fd,
            PROC_PIDFDVNODEPATHINFO,
            raw.as_mut_ptr().cast(),
            size,
        )
    };
    // SAFETY: as for `pid_info`.
    (got == size).then(|| unsafe { raw.assume_init() })
}

/// The path of an open file or folder, or none when it has none, as a
/// deleted file does.
fn path(info: &libc::vnode_info_path) -> Option<PathBuf> {
    let bytes = until_nul(info.vip_path.as_flattened());
    (!bytes.is_empty()).then(|| PathBuf::from(OsString::from_vec(bytes)))
}

/// A NUL-ended name.
fn text(raw: &[c_char]) -> String {
    String::from_utf8_lossy(&until_nul(raw)).into_owned()
}

fn until_nul(raw: &[c_char]) -> Vec<u8> {
    raw.iter()
        .take_while(|byte| **byte != 0)
        .map(|byte| byte.to_ne_bytes()[0])
        .collect()
}

pub fn args_of(pid: u32) -> Option<Vec<String>> {
    parse_args(&raw_args(pid)?)
}

/// A process's `KERN_PROCARGS2`: its argument count, path, arguments and
/// environment.
#[allow(unsafe_code)]
fn raw_args(pid: u32) -> Option<Vec<u8>> {
    let mut mib = [
        libc::CTL_KERN,
        libc::KERN_PROCARGS2,
        c_int::try_from(pid).ok()?,
    ];
    let mut size: libc::size_t = 0;
    // SAFETY: `mib` names three levels, and a null buffer asks only for the
    // size.
    let code = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            std::ptr::null_mut(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if code != 0 || size == 0 {
        return None;
    }
    let mut raw = vec![0u8; size];
    // SAFETY: `raw` has room for `size` bytes, and the call writes at most
    // that and sets `size` to what it wrote.
    let code = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            raw.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if code != 0 {
        return None;
    }
    raw.truncate(size);
    Some(raw)
}

/// The arguments from a `KERN_PROCARGS2`. The environment after them is
/// left alone.
fn parse_args(raw: &[u8]) -> Option<Vec<String>> {
    let argc = usize::try_from(i32::from_ne_bytes(raw.get(..4)?.try_into().ok()?)).ok()?;
    let rest = raw.get(4..)?;
    let path_end = rest.iter().position(|byte| *byte == 0)?;
    let start = path_end + rest[path_end..].iter().position(|byte| *byte != 0)?;
    Some(
        rest[start..]
            .split(|byte| *byte == 0)
            .take(argc)
            .map(|arg| String::from_utf8_lossy(arg).into_owned())
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_parse_and_the_environment_is_left_out() {
        let mut raw = 3i32.to_ne_bytes().to_vec();
        raw.extend(b"/usr/bin/node\0\0\0node\0vite\0--port 5173\0TOKEN=secret\0");
        assert_eq!(parse_args(&raw).unwrap(), ["node", "vite", "--port 5173"]);
        assert_eq!(parse_args(b"\x01"), None);
    }

    #[test]
    fn an_open_file_is_the_size_the_kernel_writes() {
        // `sizeof(struct vnode_fdinfowithpath)` with the macOS SDK.
        assert_eq!(size_of::<OpenFile>(), 1200);
    }
}
