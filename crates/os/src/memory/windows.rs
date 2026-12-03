// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::sync::OnceLock;

use windows_sys::Win32::Foundation::HANDLE;
use windows_sys::Win32::System::Memory::{
    CreateMemoryResourceNotification, LowMemoryResourceNotification,
    QueryMemoryResourceNotification,
};
use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

use super::Pressure;

/// The low-memory notification, made once and kept for the life of the
/// process, as Windows means it to be. Stored as an address so it can be
/// shared between threads.
fn low_memory() -> Option<HANDLE> {
    static HANDLE: OnceLock<usize> = OnceLock::new();
    #[allow(unsafe_code)]
    // SAFETY: the call takes a plain enum value and returns a handle or
    // null.
    let handle = *HANDLE.get_or_init(|| unsafe {
        CreateMemoryResourceNotification(LowMemoryResourceNotification) as usize
    });
    (handle != 0).then_some(handle as HANDLE)
}

#[allow(unsafe_code)]
pub fn pressure() -> Pressure {
    let low = low_memory().is_some_and(|handle| {
        let mut state = 0;
        // SAFETY: the handle lives as long as the process, and `state` is
        // the BOOL the call writes.
        let read = unsafe { QueryMemoryResourceNotification(handle, &raw mut state) };
        read != 0 && state != 0
    });
    // SAFETY: the struct is plain data, for which zero is valid, and its
    // length is set before the call as it requires.
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = u32::try_from(std::mem::size_of::<MEMORYSTATUSEX>()).unwrap_or(0);
    // SAFETY: `status` is a MEMORYSTATUSEX with its length set.
    let read = unsafe { GlobalMemoryStatusEx(&raw mut status) };
    let (free, total) = if read != 0 {
        (status.ullAvailPhys, status.ullTotalPhys)
    } else {
        (0, 0)
    };
    super::from_windows(low, free, total)
}
