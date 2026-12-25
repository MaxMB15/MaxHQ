// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The calls into `model.swift`, in a library opened on first use. A run's
//! answer comes back on one of Swift's threads with the run's number, which
//! finds who waits for it.

use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};

use objc2_foundation::{NSOperatingSystemVersion, NSProcessInfo};
use tokio::sync::oneshot;

use super::{ModelState, ModelTurn};

/// The library's file, in the app's `Contents/Frameworks`.
const FILE: &str = "libmaxhq_system_model.dylib";

/// The first macOS whose apps may use its model.
const FIRST_MACOS: NSOperatingSystemVersion = NSOperatingSystemVersion {
    majorVersion: 26,
    minorVersion: 0,
    patchVersion: 0,
};

type Done = extern "C" fn(usize, *const c_char);

/// What `model.swift` exports.
struct Library {
    state: extern "C" fn() -> i32,
    reply: unsafe extern "C" fn(usize, *const c_char, i32, u64, Done),
    stop: extern "C" fn(usize),
}

/// Where the library is: where a debug build made it, or in the app.
fn file() -> Option<PathBuf> {
    let file = match option_env!("MAXHQ_SYSTEM_MODEL") {
        Some(built) => PathBuf::from(built),
        None => std::env::current_exe()
            .ok()?
            .parent()?
            .parent()?
            .join("Frameworks")
            .join(FILE),
    };
    file.is_file().then_some(file)
}

pub fn supported() -> bool {
    cfg!(target_arch = "aarch64")
        && NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(FIRST_MACOS)
        && file().is_some()
}

/// The library, opened the first time it's asked for and kept open, as
/// Swift's code can't be unloaded.
fn library() -> Option<&'static Library> {
    static LIBRARY: OnceLock<Option<Library>> = OnceLock::new();
    LIBRARY
        .get_or_init(|| supported().then(open).flatten())
        .as_ref()
}

#[allow(unsafe_code)]
fn open() -> Option<Library> {
    let path = CString::new(file()?.as_os_str().as_bytes()).ok()?;
    // SAFETY: the path is a C string. It's the app's own library, which
    // macOS checks against the app's signature in a release.
    let handle = unsafe { libc::dlopen(path.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
    if handle.is_null() {
        return None;
    }
    let find = |name: &CStr| -> Option<*mut c_void> {
        // SAFETY: the handle is open and the name is a C string.
        let symbol = unsafe { libc::dlsym(handle, name.as_ptr()) };
        (!symbol.is_null()).then_some(symbol)
    };
    let state = find(c"maxhq_system_model_state")?;
    let reply = find(c"maxhq_system_model_reply")?;
    let stop = find(c"maxhq_system_model_stop")?;
    // SAFETY: these are the types `model.swift` gives the three functions.
    unsafe {
        Some(Library {
            state: std::mem::transmute::<*mut c_void, extern "C" fn() -> i32>(state),
            reply: std::mem::transmute::<
                *mut c_void,
                unsafe extern "C" fn(usize, *const c_char, i32, u64, Done),
            >(reply),
            stop: std::mem::transmute::<*mut c_void, extern "C" fn(usize)>(stop),
        })
    }
}

type Waiting = HashMap<usize, oneshot::Sender<Option<String>>>;

static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);
static NEXT: AtomicUsize = AtomicUsize::new(1);

fn waiting() -> MutexGuard<'static, Option<Waiting>> {
    WAITING.lock().unwrap_or_else(PoisonError::into_inner)
}

fn state_of(library: &Library) -> ModelState {
    match (library.state)() {
        0 => ModelState::Ready,
        2 => ModelState::Off,
        3 => ModelState::Preparing,
        _ => ModelState::None,
    }
}

pub fn state() -> ModelState {
    library().map_or(ModelState::None, state_of)
}

/// A run that stops when its caller stops waiting.
struct Run {
    number: usize,
    library: &'static Library,
}

impl Drop for Run {
    fn drop(&mut self) {
        // Once it answered there's nothing left to stop.
        let unanswered = waiting().as_mut().and_then(|all| all.remove(&self.number));
        if unanswered.is_some() {
            (self.library.stop)(self.number);
        }
    }
}

extern "C" fn done(run: usize, text: *const c_char) {
    let Some(answer) = waiting().as_mut().and_then(|all| all.remove(&run)) else {
        return;
    };
    let text = (!text.is_null()).then(|| {
        // SAFETY: Swift passes a C string that lives until this returns.
        #[allow(unsafe_code)]
        let text = unsafe { CStr::from_ptr(text) };
        text.to_string_lossy().into_owned()
    });
    let _ = answer.send(text);
}

pub async fn reply(turns: &[ModelTurn], tokens: u16, seed: u32) -> Option<String> {
    let library = library()?;
    if state_of(library) != ModelState::Ready {
        return None;
    }
    let json = CString::new(serde_json::to_vec(turns).ok()?).ok()?;
    let (send, answer) = oneshot::channel();
    let run = Run {
        number: NEXT.fetch_add(1, Ordering::Relaxed),
        library,
    };
    waiting().get_or_insert_default().insert(run.number, send);
    // SAFETY: Swift copies the string before the call returns, and calls
    // `done` once with this run's number.
    #[allow(unsafe_code)]
    unsafe {
        (library.reply)(run.number, json.as_ptr(), tokens.into(), seed.into(), done);
    }
    answer.await.ok().flatten()
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::ModelRole;

    fn turn(role: ModelRole, content: &str) -> ModelTurn {
        ModelTurn {
            role,
            content: content.to_owned(),
        }
    }

    #[test]
    fn a_debug_build_finds_its_library() {
        assert!(file().is_some_and(|file| file.ends_with(FILE)));
    }

    #[tokio::test]
    async fn it_answers_or_says_there_is_none() {
        let turns = [
            turn(ModelRole::System, "Answer with one word."),
            turn(ModelRole::User, "What color is grass?"),
            turn(ModelRole::Assistant, "green"),
            turn(ModelRole::User, "What color is snow?"),
        ];
        // The first run may wait for macOS to load the model.
        let answer = tokio::time::timeout(Duration::from_secs(120), reply(&turns, 8, 0)).await;
        match state() {
            ModelState::Ready => {
                assert!(answer.is_ok(), "it answers, with a text or with nothing");
            }
            _ => assert_eq!(answer, Ok(None)),
        }
    }

    #[tokio::test]
    async fn a_run_nobody_waits_for_is_forgotten() {
        let turns = [turn(ModelRole::User, "Count to one hundred.")];
        let _ = tokio::time::timeout(Duration::from_millis(1), reply(&turns, 200, 1)).await;
        let left = waiting().as_ref().map_or(0, HashMap::len);
        assert!(left <= 1, "only the other test's run may still wait");
    }
}
