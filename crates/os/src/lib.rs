// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The operating system calls MaxHQ makes, behind one API. Each module has
//! a `unix.rs` and a `windows.rs` with the same functions, so the code that
//! calls them has no `cfg` of its own.
//!
//! Where Windows can't do something yet, the call returns an error of kind
//! [`std::io::ErrorKind::Unsupported`] that says what's missing.

pub mod backup;
pub mod boot;
pub mod computer;
pub mod disk;
pub mod fsmode;
pub mod git_bash;
pub mod home;
pub mod ipc;
pub mod launcher;
pub mod link;
pub mod lock;
pub mod memory;
pub mod net;
pub mod path;
pub mod picture;
pub mod power;
pub mod proc;
pub mod rt;
pub mod stop;
pub mod which;
#[cfg(windows)]
#[doc(hidden)]
pub mod win;

/// The error a call returns on a system that can't make it yet.
#[cfg_attr(unix, allow(dead_code))]
pub(crate) fn unsupported(what: &str) -> std::io::Error {
    std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        format!("{what} isn't available on this system yet"),
    )
}

/// The UTF-16 units in `bytes`, little-endian as Windows writes them. An odd
/// last byte is left out.
pub fn utf16_le(bytes: &[u8]) -> Vec<u16> {
    let (pairs, _) = bytes.as_chunks::<2>();
    pairs.iter().copied().map(u16::from_le_bytes).collect()
}

#[test]
fn utf16_le_reads_pairs_and_drops_an_odd_byte() {
    assert_eq!(utf16_le(&[0x41, 0, 0xAC, 0x20, 7]), [0x41, 0x20AC]);
}

/// Held by the tests that start processes or make sockets. A child holds a
/// copy of every socket until it starts its program or exits, and on macOS,
/// which marks a socket close-on-exec only after making it, for good. While
/// it does, a listener a test dropped would still answer.
#[cfg(test)]
pub(crate) fn forks() -> std::sync::MutexGuard<'static, ()> {
    static FORKS: std::sync::Mutex<()> = std::sync::Mutex::new(());
    FORKS
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Runs `test` on a runtime of its own, for a test that holds [`forks`]
/// across its awaits.
#[cfg(test)]
pub(crate) fn block_on<F: std::future::Future>(test: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(test)
}

/// Runs a test's steps, failing it when they take longer than they ever
/// should, instead of hanging the run.
#[cfg(all(test, windows))]
pub(crate) async fn within<T>(steps: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(std::time::Duration::from_secs(30), steps)
        .await
        .expect("the test's steps took over 30 seconds")
}
