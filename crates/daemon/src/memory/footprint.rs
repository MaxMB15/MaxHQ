// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! One process's memory, read the cheapest way each system has.

/// What a process holds in memory, in bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Footprint {
    /// What it holds now: on macOS the physical footprint Activity
    /// Monitor shows, compressed memory included; on Linux its resident
    /// memory plus what went to swap.
    pub now: u64,
    /// The most it has held since it started: the lifetime peak footprint
    /// on macOS, the resident high-water mark on Linux.
    pub peak: u64,
}

/// `pid`'s footprint, or `None` when it has gone, belongs to another user,
/// or this system has no cheap measure.
#[cfg(target_os = "macos")]
pub fn of(pid: u32) -> Option<Footprint> {
    let pid = libc::c_int::try_from(pid).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::rusage_info_v4>::zeroed();
    #[allow(unsafe_code)]
    // SAFETY: the buffer is a zeroed `rusage_info_v4`, the size the flavor
    // asks for, and it outlives the call.
    let code =
        unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V4, info.as_mut_ptr().cast()) };
    if code != 0 {
        return None;
    }
    #[allow(unsafe_code)]
    // SAFETY: the call succeeded, so it filled the buffer in, and every
    // field is a plain number anyway.
    let info = unsafe { info.assume_init() };
    Some(Footprint {
        now: info.ri_phys_footprint,
        peak: info.ri_lifetime_max_phys_footprint,
    })
}

/// `pid`'s footprint, or `None` when it has gone or can't be read.
#[cfg(target_os = "linux")]
pub fn of(pid: u32) -> Option<Footprint> {
    let status = std::fs::read_to_string(format!("/proc/{pid}/status")).ok()?;
    from_status(&status)
}

/// No cheap measure here yet, so callers fall back to sysinfo's numbers.
#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn of(_pid: u32) -> Option<Footprint> {
    None
}

/// This process's footprint.
#[cfg(test)]
pub fn own() -> Option<Footprint> {
    of(std::process::id())
}

/// The footprint in a Linux `/proc/<pid>/status`. A kernel thread has no
/// memory fields, and comes back as `None`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn from_status(status: &str) -> Option<Footprint> {
    let field = |name: &str| {
        status.lines().find_map(|line| {
            let kib = line.strip_prefix(name)?.trim().strip_suffix("kB")?;
            kib.trim().parse::<u64>().ok().map(|kib| kib * 1024)
        })
    };
    let resident = field("VmRSS:")?;
    Some(Footprint {
        now: resident + field("VmSwap:").unwrap_or(0),
        peak: field("VmHWM:").unwrap_or(resident),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_linux_status_gives_resident_and_swapped_memory() {
        let status = "Name:\tclaude\nVmHWM:\t  4096 kB\nVmRSS:\t  2048 kB\nVmSwap:\t  1024 kB\n";
        assert_eq!(
            from_status(status),
            Some(Footprint {
                now: 3 * 1024 * 1024,
                peak: 4 * 1024 * 1024,
            })
        );
        assert_eq!(from_status("Name:\tkthreadd\n"), None);
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn this_process_and_a_child_can_be_measured() {
        let own = own().expect("this process can be measured");
        assert!(own.now > 0 && own.peak > 0);

        let mut child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("sleep starts");
        let measured = of(child.id());
        let _ = child.kill();
        let _ = child.wait();
        assert!(measured.is_some_and(|child| child.now > 0));
    }

    #[test]
    fn a_process_that_is_not_there_has_no_footprint() {
        assert_eq!(of(u32::MAX), None);
    }
}
