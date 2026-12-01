// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a reader of processes asks Windows, which has no `ps` or `lsof`:
//! the list of every process, one process's times, memory and command
//! line, and which processes hold a file open.

use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsHandle, OwnedHandle};
use std::path::Path;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use windows_sys::Wdk::Storage::FileSystem::{
    FileProcessIdsUsingFileInformation, NtQueryInformationFile,
};
use windows_sys::Wdk::System::Threading::{
    NtQueryInformationProcess, ProcessCommandLineInformation,
};
use windows_sys::Win32::Foundation::{
    FILETIME, STATUS_BUFFER_OVERFLOW, STATUS_INFO_LENGTH_MISMATCH, UNICODE_STRING,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
};
use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

use super::{check, open_process, owned, raw};

/// One process in a [`processes`] list.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub pid: u32,
    /// The process that started it. Windows gives an orphan no new parent,
    /// so this one may have ended, and its ID may name a later process.
    pub parent: u32,
    /// The program's file name, such as `node.exe`, without its folder.
    pub exe: String,
}

/// Every process that runs now, from one snapshot. Nothing is opened, so
/// other users' processes are listed too.
#[allow(unsafe_code)]
pub fn processes() -> io::Result<Vec<Entry>> {
    // SAFETY: the call takes no pointers, and its handle is owned here.
    let snapshot = unsafe { owned(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)) }?;
    // SAFETY: the struct is plain data, for which zero is valid.
    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = u32::try_from(size_of::<PROCESSENTRY32W>()).map_err(io::Error::other)?;
    let mut found = Vec::new();
    // SAFETY: `entry` is the size its `dwSize` says.
    let mut more = unsafe { Process32FirstW(raw(&snapshot), &mut entry) } != 0;
    while more {
        let name = &entry.szExeFile;
        let len = name
            .iter()
            .position(|&unit| unit == 0)
            .unwrap_or(name.len());
        found.push(Entry {
            pid: entry.th32ProcessID,
            parent: entry.th32ParentProcessID,
            exe: String::from_utf16_lossy(&name[..len]),
        });
        // SAFETY: as for `Process32FirstW`.
        more = unsafe { Process32NextW(raw(&snapshot), &mut entry) } != 0;
    }
    Ok(found)
}

/// Opens process `pid` for [`times`], [`memory`] and [`command_line`].
pub fn open(pid: u32) -> io::Result<OwnedHandle> {
    open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ)
}

/// What [`times`] says of a process.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Times {
    /// When it started, in 100 ns units since 1601, which [`time_of`]
    /// turns into a time.
    pub created: u64,
    /// The processor time its threads used, in user and kernel mode
    /// together.
    pub cpu: Duration,
}

/// When the process `process` names started, and the processor time it
/// used. The handle needs `PROCESS_QUERY_LIMITED_INFORMATION`.
#[allow(unsafe_code)]
pub fn times(process: impl AsHandle) -> io::Result<Times> {
    let zero = FILETIME {
        dwLowDateTime: 0,
        dwHighDateTime: 0,
    };
    let (mut created, mut exited, mut kernel, mut user) = (zero, zero, zero, zero);
    let process = raw(&process.as_handle());
    // SAFETY: the handle is open for the call, which writes one FILETIME
    // to each.
    check(unsafe { GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) })?;
    let busy = ticks(kernel).saturating_add(ticks(user));
    Ok(Times {
        created: ticks(created),
        cpu: Duration::from_nanos(busy.saturating_mul(100)),
    })
}

/// A FILETIME as the one number it is.
fn ticks(time: FILETIME) -> u64 {
    u64::from(time.dwHighDateTime) << 32 | u64::from(time.dwLowDateTime)
}

/// The 100 ns units between 1601, where Windows counts time from, and
/// 1970.
const FROM_1601_TO_1970: u64 = 11_644_473_600 * 10_000_000;

/// The time a count of 100 ns units since 1601 names, as [`Times::created`]
/// and [`super::started`] give it. One before 1970 comes out as 1970.
pub fn time_of(filetime: u64) -> SystemTime {
    let since_1970 = filetime.saturating_sub(FROM_1601_TO_1970);
    UNIX_EPOCH + Duration::from_nanos(since_1970.saturating_mul(100))
}

/// The memory the process `process` names holds now: its working set, in
/// bytes, as Task Manager shows it. The handle needs
/// `PROCESS_QUERY_LIMITED_INFORMATION` and `PROCESS_VM_READ`.
#[allow(unsafe_code)]
pub fn memory(process: impl AsHandle) -> io::Result<u64> {
    let size = u32::try_from(size_of::<PROCESS_MEMORY_COUNTERS>()).map_err(io::Error::other)?;
    let mut counters = PROCESS_MEMORY_COUNTERS {
        cb: size,
        ..PROCESS_MEMORY_COUNTERS::default()
    };
    // SAFETY: `counters` is the `size` bytes its `cb` says, and the handle
    // is open for the call.
    check(unsafe { K32GetProcessMemoryInfo(raw(&process.as_handle()), &mut counters, size) })?;
    u64::try_from(counters.WorkingSetSize).map_err(io::Error::other)
}

/// The command line the process `process` names started with, as its
/// parent wrote it. The handle needs `PROCESS_QUERY_LIMITED_INFORMATION`.
#[allow(unsafe_code)]
pub fn command_line(process: impl AsHandle) -> io::Result<String> {
    let process = raw(&process.as_handle());
    let mut size = 0u32;
    // SAFETY: asked with no buffer, the call only writes the size it
    // needs to `size`.
    let status = unsafe {
        NtQueryInformationProcess(
            process,
            ProcessCommandLineInformation,
            std::ptr::null_mut(),
            0,
            &mut size,
        )
    };
    if status != STATUS_INFO_LENGTH_MISMATCH || size == 0 {
        return Err(io::Error::other(format!(
            "couldn't size the command line (NTSTATUS {status:#x})"
        )));
    }
    // Aligned for the UNICODE_STRING at its start.
    let words = usize::try_from(size).map_err(io::Error::other)?.div_ceil(8);
    let mut buffer = vec![0u64; words];
    let capacity = u32::try_from(words * 8).map_err(io::Error::other)?;
    // SAFETY: the buffer is `capacity` bytes, and the call writes at most
    // that many.
    let status = unsafe {
        NtQueryInformationProcess(
            process,
            ProcessCommandLineInformation,
            buffer.as_mut_ptr().cast(),
            capacity,
            &mut size,
        )
    };
    if status < 0 {
        return Err(io::Error::other(format!(
            "couldn't read the command line (NTSTATUS {status:#x})"
        )));
    }
    // SAFETY: the call wrote a UNICODE_STRING at the start, whose buffer
    // points into ours, `Length` bytes long.
    let text = unsafe {
        let string = &*buffer.as_ptr().cast::<UNICODE_STRING>();
        if string.Buffer.is_null() {
            return Ok(String::new());
        }
        std::slice::from_raw_parts(string.Buffer, usize::from(string.Length) / 2)
    };
    Ok(String::from_utf16_lossy(text))
}

/// What `FileProcessIdsUsingFileInformation` writes: a count, then that
/// many process IDs, each as wide as a pointer.
#[repr(C)]
struct ProcessIds {
    count: u32,
    ids: [usize; 1],
}

/// How many times the list of holders is asked for as it grows.
const TRIES: usize = 4;

/// The IDs of the processes that hold the file at `path` open, which
/// Windows keeps for each file. Opened for its attributes alone, so nobody
/// else is kept from reading, writing or deleting it meanwhile.
#[allow(unsafe_code)]
pub fn holding(path: &Path) -> io::Result<Vec<u32>> {
    let file = std::fs::OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .open(path)?;
    // Enough for 63 holders first, so one call almost always does.
    let mut words = 64usize;
    for _ in 0..TRIES {
        // u64s, so the list is aligned as its struct needs.
        let mut buffer = vec![0u64; words];
        let size = u32::try_from(words * 8).map_err(io::Error::other)?;
        let mut status_block = IO_STATUS_BLOCK::default();
        // SAFETY: the buffer is `size` bytes, which the call writes at most,
        // and the file is open for it.
        let status = unsafe {
            NtQueryInformationFile(
                raw(&file),
                &mut status_block,
                buffer.as_mut_ptr().cast(),
                size,
                FileProcessIdsUsingFileInformation,
            )
        };
        if status == STATUS_INFO_LENGTH_MISMATCH || status == STATUS_BUFFER_OVERFLOW {
            words *= 4;
            continue;
        }
        if status < 0 {
            return Err(io::Error::other(format!(
                "couldn't list who holds the file (NTSTATUS {status:#x})"
            )));
        }
        let start = std::mem::offset_of!(ProcessIds, ids);
        let fits = (words * 8 - start) / size_of::<usize>();
        // SAFETY: the call wrote the struct at the start of the buffer.
        let count = unsafe { (*buffer.as_ptr().cast::<ProcessIds>()).count };
        let count = usize::try_from(count).map_err(io::Error::other)?.min(fits);
        // SAFETY: `count` IDs follow the count, all inside the buffer, and
        // the buffer's alignment suits them.
        let ids = unsafe {
            std::slice::from_raw_parts(
                buffer.as_ptr().cast::<u8>().add(start).cast::<usize>(),
                count,
            )
        };
        return Ok(ids
            .iter()
            .filter_map(|&id| u32::try_from(id).ok())
            .collect());
    }
    Err(io::Error::other(
        "the list of processes holding the file kept growing while it was read",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn this_process_is_in_the_list_with_its_parent() {
        let me = std::process::id();
        let all = processes().unwrap();
        let entry = all.iter().find(|entry| entry.pid == me).unwrap();
        assert!(
            std::path::Path::new(&entry.exe)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")),
            "{}",
            entry.exe
        );
        assert!(all.iter().any(|other| other.pid == entry.parent));
    }

    #[test]
    fn this_process_started_before_now_and_used_some_time() {
        let process = open(std::process::id()).unwrap();
        let times = times(&process).unwrap();
        let started = time_of(times.created);
        let age = SystemTime::now().duration_since(started).unwrap();
        assert!(age < Duration::from_secs(24 * 3600), "{age:?}");
        assert!(memory(&process).unwrap() > 0);
        assert!(!command_line(&process).unwrap().is_empty());
    }

    #[test]
    fn a_count_from_1601_is_a_time() {
        assert_eq!(time_of(0), UNIX_EPOCH);
        assert_eq!(time_of(FROM_1601_TO_1970), UNIX_EPOCH);
        assert_eq!(
            time_of(FROM_1601_TO_1970 + 15),
            UNIX_EPOCH + Duration::from_nanos(1500)
        );
    }

    #[test]
    fn a_file_held_open_names_the_process_holding_it() {
        let _forks = crate::forks();
        let path = std::env::temp_dir().join(format!("maxhq-holding-{}", std::process::id()));
        let file = std::fs::File::create(&path).unwrap();
        // The child holds the file as its output, and this process lets
        // its own copy go once the child started.
        let mut child = std::process::Command::new("ping")
            .args(["-n", "30", "127.0.0.1"])
            .stdout(file)
            .spawn()
            .unwrap();
        let holders = holding(&path).unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(holders.contains(&child.id()), "{holders:?}");
        assert!(!holding(&path).unwrap().contains(&child.id()));
        std::fs::remove_file(&path).unwrap();
    }
}
