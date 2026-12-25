// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A group is a Job Object: [`own_group`] starts the child suspended,
//! and [`adopt`] puts it in a job of its own before it lets it run, so
//! whatever it starts lands in the job too and [`stop_group`] reaches the
//! whole tree.
//!
//! The job is named after its leader's ID and start time, so a `maxd`
//! that started after the leader can still find it while the leader
//! runs. This process keeps its handle to each job it made until the
//! [`Kept`] that `adopt` returned goes, which finds a group whose leader
//! ended too.
//!
//! Windows has no `SIGTERM`. A soft stop sends Ctrl-Break to the group's
//! console process group, which only a group [`own_group`] started on
//! this process's console gets. Anything else is stopped hard.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io;
use std::os::windows::ffi::OsStringExt;
use std::os::windows::io::OwnedHandle;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::time::SystemTime;

use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_INVALID_PARAMETER, ERROR_MORE_DATA, WAIT_TIMEOUT,
};
use windows_sys::Win32::System::Console::{GenerateConsoleCtrlEvent, CTRL_BREAK_EVENT};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, OpenJobObjectW, QueryInformationJobObject,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_BASIC_PROCESS_ID_LIST,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_BREAKAWAY_OK,
};
use windows_sys::Win32::System::SystemServices::{JOB_OBJECT_QUERY, JOB_OBJECT_TERMINATE};
use windows_sys::Win32::System::Threading::{
    OpenThread, QueryFullProcessImageNameW, ResumeThread, TerminateProcess, WaitForSingleObject,
    CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_SUSPENDED, DETACHED_PROCESS,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA, PROCESS_SYNCHRONIZE,
    PROCESS_TERMINATE, THREAD_SUSPEND_RESUME,
};

use super::{Listed, Stop};
use crate::win;

/// The exit code a process stopped hard gets, as `SIGKILL` would give.
const KILLED: u32 = 137;

/// A job this process made, by its leader's ID.
struct Group {
    job: OwnedHandle,
    started: u64,
}

static GROUPS: Mutex<BTreeMap<u32, Group>> = Mutex::new(BTreeMap::new());

fn groups() -> std::sync::MutexGuard<'static, BTreeMap<u32, Group>> {
    GROUPS.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The creation flags of a group's leader: a console process group of its
/// own, so a Ctrl-Break reaches the group alone, and suspended until
/// [`adopt`] has put it in its job.
pub const GROUP_FLAGS: u32 = CREATE_NEW_PROCESS_GROUP | CREATE_SUSPENDED;

pub fn own_group(command: &mut std::process::Command) -> &mut std::process::Command {
    command.creation_flags(GROUP_FLAGS)
}

pub fn own_group_tokio(command: &mut tokio::process::Command) -> &mut tokio::process::Command {
    command.creation_flags(GROUP_FLAGS)
}

pub fn own_session(command: &mut std::process::Command) -> &mut std::process::Command {
    own_group(command)
}

/// The name of the job the process that started at `started` leads.
fn job_name(leader: u32, started: u64) -> io::Result<Vec<u16>> {
    win::wide(format!(r"Local\maxhq-group-{leader}-{started}"))
}

/// An ID that names no process, as `ESRCH` says on Unix.
fn no_process(pid: u32) -> io::Error {
    io::Error::new(io::ErrorKind::NotFound, format!("no process {pid}"))
}

/// Opens process `pid`, saying [`no_process`] when there's none.
fn open(pid: u32, access: u32) -> io::Result<OwnedHandle> {
    win::open_process(pid, access).map_err(|err| {
        if err.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) {
            no_process(pid)
        } else {
            err
        }
    })
}

/// What this process keeps of a group it adopted: dropping it closes the
/// job's handle, unless the ID leads another group by then.
#[derive(Debug)]
pub struct Kept {
    leader: u32,
    started: u64,
}

impl Drop for Kept {
    fn drop(&mut self) {
        let mut groups = groups();
        if groups
            .get(&self.leader)
            .is_some_and(|group| group.started == self.started)
        {
            groups.remove(&self.leader);
        }
    }
}

#[allow(unsafe_code)]
pub fn adopt(leader: u32) -> io::Result<Kept> {
    let process = open(
        leader,
        PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
    )?;
    let adopted = join_job(leader, &process).and_then(|kept| {
        resume(leader)?;
        Ok(kept)
    });
    if adopted.is_err() {
        // Still suspended, so it ran nothing, and nothing it starts can be
        // outside a job.
        // SAFETY: the handle is open for the call.
        unsafe { TerminateProcess(win::raw(&process), KILLED) };
    }
    adopted
}

/// Puts the process `process` names, which leads a group, in a job of its
/// own that this process keeps until the [`Kept`] goes.
#[allow(unsafe_code)]
fn join_job(leader: u32, process: &OwnedHandle) -> io::Result<Kept> {
    let started = win::started(process)?;
    let name = job_name(leader, started)?;
    // SAFETY: `name` is NUL-terminated, and no attributes is the default
    // security, this user's.
    let job = unsafe { win::owned(CreateJobObjectW(std::ptr::null(), name.as_ptr())) }?;
    // What the group starts may leave it on purpose, as `setsid` lets a
    // process leave its group on Unix.
    // SAFETY: the struct is plain data, for which zero is valid.
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
    let size = u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>())
        .map_err(io::Error::other)?;
    // SAFETY: `limits` is `size` bytes, the struct the class names.
    win::check(unsafe {
        SetInformationJobObject(
            win::raw(&job),
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size,
        )
    })?;
    // SAFETY: both handles are open for the call.
    win::check(unsafe { AssignProcessToJobObject(win::raw(&job), win::raw(process)) })?;
    groups().insert(leader, Group { job, started });
    Ok(Kept { leader, started })
}

/// Lets every thread of the process `pid` run. One that started suspended
/// has one, and std doesn't hand its handle out yet. A thread that isn't
/// suspended goes on as it was.
#[allow(unsafe_code)]
fn resume(pid: u32) -> io::Result<()> {
    // SAFETY: the call takes no pointers, and its handle is owned here.
    let snapshot = unsafe { win::owned(CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)) }?;
    // SAFETY: the struct is plain data, for which zero is valid.
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = u32::try_from(size_of::<THREADENTRY32>()).map_err(io::Error::other)?;
    let mut resumed = 0;
    // SAFETY: `entry` is the size its `dwSize` says.
    let mut more = unsafe { Thread32First(win::raw(&snapshot), &mut entry) } != 0;
    while more {
        if entry.th32OwnerProcessID == pid {
            // SAFETY: the call takes no pointers, and its handle is owned
            // here.
            let thread =
                unsafe { win::owned(OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID)) };
            // SAFETY: the handle is open with the access the call needs.
            if thread.is_ok_and(|thread| unsafe { ResumeThread(win::raw(&thread)) } != u32::MAX) {
                resumed += 1;
            }
        }
        // SAFETY: as for `Thread32First`.
        more = unsafe { Thread32Next(win::raw(&snapshot), &mut entry) } != 0;
    }
    if resumed == 0 {
        return Err(io::Error::other(format!(
            "couldn't find process {pid}'s thread to start it"
        )));
    }
    Ok(())
}

/// Whether this process keeps a job for the group `leader` leads.
#[cfg(test)]
pub(super) fn kept(leader: u32) -> bool {
    groups().contains_key(&leader)
}

/// The job of the group `leader` leads, and whether its leader still
/// runs, or [`no_process`] when there's none to find.
fn job_of(leader: u32) -> io::Result<(OwnedHandle, bool)> {
    if let Some(group) = groups().get(&leader) {
        let job = group.job.try_clone()?;
        return Ok((job, started(leader) == Some(group.started)));
    }
    job_by_name(leader)
}

/// The job of the group `leader` leads, found by its name, which only a
/// running leader gives.
#[allow(unsafe_code)]
pub(super) fn job_by_name(leader: u32) -> io::Result<(OwnedHandle, bool)> {
    let started = started(leader).ok_or_else(|| no_process(leader))?;
    let name = job_name(leader, started)?;
    // SAFETY: `name` is NUL-terminated, and the call's handle is owned
    // here.
    let job = unsafe {
        win::owned(OpenJobObjectW(
            JOB_OBJECT_TERMINATE | JOB_OBJECT_QUERY,
            0,
            name.as_ptr(),
        ))
    };
    let job = job.map_err(|_| {
        io::Error::new(
            io::ErrorKind::NotFound,
            format!("process {leader} leads no group MaxHQ made"),
        )
    })?;
    Ok((job, true))
}

/// How many times a group's list is asked for as it grows.
const TRIES: usize = 4;

/// The IDs of the processes in the group `leader` leads: what the job
/// holds, which is everything the leader started and theirs in turn,
/// even those whose parent ended. [`no_process`] when there's no group to
/// find, as once a leader this process didn't adopt has ended.
#[allow(unsafe_code)]
pub fn group_members(leader: u32) -> io::Result<Vec<u32>> {
    let (job, _) = job_of(leader)?;
    let start = std::mem::offset_of!(JOBOBJECT_BASIC_PROCESS_ID_LIST, ProcessIdList);
    // Room for 30 or so first, so one call almost always does.
    let mut words = 32usize;
    for _ in 0..TRIES {
        // u64s, so the list is aligned as its struct needs.
        let mut buffer = vec![0u64; words];
        let size = u32::try_from(words * 8).map_err(io::Error::other)?;
        // SAFETY: the buffer is `size` bytes, which the call writes at
        // most, and the job is open for queries.
        let ok = unsafe {
            QueryInformationJobObject(
                win::raw(&job),
                JobObjectBasicProcessIdList,
                buffer.as_mut_ptr().cast(),
                size,
                std::ptr::null_mut(),
            )
        };
        // SAFETY: the call wrote the struct's counts at the start of the
        // buffer, and they are all it reads here.
        let (assigned, listed) = unsafe {
            let list = &*buffer.as_ptr().cast::<JOBOBJECT_BASIC_PROCESS_ID_LIST>();
            (
                list.NumberOfAssignedProcesses,
                list.NumberOfProcessIdsInList,
            )
        };
        if ok == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() != Some(ERROR_MORE_DATA as i32) {
                return Err(err);
            }
        }
        if ok == 0 || listed < assigned {
            // The job grew, so ask again with room for it and a few more.
            let more = usize::try_from(assigned).map_err(io::Error::other)? + 16;
            words = (start + more * size_of::<usize>())
                .div_ceil(8)
                .max(words * 2);
            continue;
        }
        let fits = (words * 8 - start) / size_of::<usize>();
        let count = usize::try_from(listed).map_err(io::Error::other)?.min(fits);
        // SAFETY: `count` IDs follow the counts, all inside the buffer,
        // whose u64s align them.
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
    Err(io::Error::other(format!(
        "process {leader}'s group kept growing while it was read"
    )))
}

#[allow(unsafe_code)]
pub fn stop_group(leader: u32, how: Stop) -> io::Result<()> {
    let (job, leader_runs) = job_of(leader)?;
    match how {
        Stop::Hard => {
            // SAFETY: the job is open for the call.
            win::check(unsafe { TerminateJobObject(win::raw(&job), KILLED) })?;
            groups().remove(&leader);
            Ok(())
        }
        // Once the leader is gone its ID may name another group, or none,
        // and a Ctrl-Break to an ID that leads no group reaches every
        // process on the console. So only a running leader is asked.
        Stop::Soft if leader_runs => {
            // SAFETY: the call takes no pointers.
            win::check(unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, leader) })
        }
        Stop::Soft => Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!("process {leader}'s group has no leader left to ask, so stop it hard"),
        )),
    }
}

#[allow(unsafe_code)]
pub fn stop(pid: u32, how: Stop) -> io::Result<()> {
    match how {
        Stop::Hard => {
            let process = open(pid, PROCESS_TERMINATE)?;
            // SAFETY: the handle is open for the call.
            win::check(unsafe { TerminateProcess(win::raw(&process), KILLED) })
        }
        Stop::Soft => Err(crate::unsupported(
            "Asking one process to end (Windows has no SIGTERM, so stop it hard)",
        )),
    }
}

pub fn spawn_detached(command: &mut std::process::Command) -> io::Result<()> {
    // No console of its own or this one's, and a group of its own, so a
    // Ctrl-C to this console doesn't reach it. Out of this process's job
    // too, if the job allows it, so ending the job doesn't end it.
    let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
    match command
        .creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB)
        .spawn()
    {
        Ok(_) => Ok(()),
        Err(err) if err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
            command.creation_flags(flags).spawn().map(drop)
        }
        Err(err) => Err(err),
    }
}

pub fn alive(pid: u32) -> bool {
    match win::open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE) {
        Ok(process) => still_running(&process),
        // A process of another user's or an elevated one is there too.
        Err(err) => err.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32),
    }
}

/// Whether the process `process` names still runs. One that ended stays
/// openable while any handle to it is open, and is signaled.
#[allow(unsafe_code)]
fn still_running(process: &OwnedHandle) -> bool {
    // SAFETY: the handle is open for the call, which only reads it.
    unsafe { WaitForSingleObject(win::raw(process), 0) == WAIT_TIMEOUT }
}

pub fn started(pid: u32) -> Option<u64> {
    let process =
        win::open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE).ok()?;
    if !still_running(&process) {
        return None;
    }
    win::started(&process).ok()
}

/// The longest path Windows gives a program, in UTF-16 units.
const PATH_MAX: usize = 32 * 1024;

#[allow(unsafe_code)]
pub fn exe_of(pid: u32) -> Option<PathBuf> {
    let process = win::open_process(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
    let mut path = vec![0u16; PATH_MAX];
    let mut len = u32::try_from(path.len()).ok()?;
    // SAFETY: the buffer holds `len` units, and the call writes at most
    // that many and sets `len` to how many it wrote.
    let ok = unsafe {
        QueryFullProcessImageNameW(
            win::raw(&process),
            PROCESS_NAME_WIN32,
            path.as_mut_ptr(),
            &mut len,
        )
    };
    if ok == 0 {
        return None;
    }
    path.truncate(usize::try_from(len).ok()?);
    Some(PathBuf::from(OsString::from_wide(&path)))
}

pub fn list() -> io::Result<Vec<Listed>> {
    win::process::processes()
}

pub fn started_at(pid: u32) -> Option<SystemTime> {
    started(pid).map(win::process::time_of)
}

pub fn args_of(pid: u32) -> Option<Vec<String>> {
    let process = open(pid, PROCESS_QUERY_LIMITED_INFORMATION).ok()?;
    let line = win::process::command_line(&process).ok()?;
    Some(super::args::split(&line))
}

pub async fn cmdline(pid: u32) -> io::Result<Option<String>> {
    let process = match open(pid, PROCESS_QUERY_LIMITED_INFORMATION) {
        Ok(process) => process,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    let line = win::process::command_line(&process)?;
    Ok(Some(super::args::split(&line).join(" ")))
}

pub fn is_root() -> bool {
    win::own_token()
        .and_then(|token| win::elevated(&token))
        .unwrap_or(false)
}

pub const GENTLEST: Stop = Stop::Hard;

pub fn own_ids() -> Option<(u32, u32)> {
    None
}

pub fn user_id() -> Option<String> {
    win::own_sid().ok().map(str::to_owned)
}

pub fn raise_open_files() -> io::Result<()> {
    Ok(())
}

pub fn stderr_file() -> io::Result<std::fs::File> {
    use std::os::windows::io::AsHandle;

    io::stderr()
        .as_handle()
        .try_clone_to_owned()
        .map(std::fs::File::from)
}

pub fn send_output_to(_file: &std::fs::File) -> io::Result<()> {
    Err(crate::unsupported(
        "pointing this process's output at a file",
    ))
}
