// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use super::Pressure;

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
pub fn pressure() -> Pressure {
    let mut level: libc::c_int = 0;
    let mut size = std::mem::size_of::<libc::c_int>();
    // SAFETY: the name ends in a NUL, and `level` is `size` bytes, which
    // the call writes at most.
    let read = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut level).cast(),
            &raw mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if read == 0 {
        super::from_macos_level(level)
    } else {
        Pressure::Normal
    }
}

#[cfg(target_os = "linux")]
pub fn pressure() -> Pressure {
    // Kernels before 4.20, or built without PSI, have no such file.
    std::fs::read_to_string("/proc/pressure/memory")
        .map_or(Pressure::Normal, |text| super::from_psi(&text))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn pressure() -> Pressure {
    Pressure::Normal
}
