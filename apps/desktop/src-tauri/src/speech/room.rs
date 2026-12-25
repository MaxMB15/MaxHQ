// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! This computer as the recorder's room: its microphone, the question
//! macOS asks for it, and whether you can see the window a recording is
//! in. Only a Mac with Apple silicon records, so elsewhere the app links no
//! audio library.

use std::future::Future;
use std::pin::Pin;

use maxhq_speech::recorder::{Hear, Room};
use tauri::AppHandle;

use super::access;

/// This computer. Where nothing records, nothing asks its windows either.
pub struct Computer(#[cfg_attr(not(target_os = "macos"), allow(dead_code))] pub AppHandle);

impl Room for Computer {
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    type Mic = maxhq_speech::mic::Mic;
    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    type Mic = std::convert::Infallible;

    fn ask(&self) -> Pin<Box<dyn Future<Output = bool> + Send + '_>> {
        Box::pin(access::ask())
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    fn open(&self, name: Option<String>, hear: Hear) -> Result<Self::Mic, String> {
        maxhq_speech::mic::Mic::open(name, hear).map_err(|err| err.to_string())
    }

    #[cfg(not(all(target_os = "macos", target_arch = "aarch64")))]
    fn open(&self, _: Option<String>, _: Hear) -> Result<Self::Mic, String> {
        Err("MaxHQ doesn't record on this computer yet.".to_owned())
    }

    #[cfg(target_os = "macos")]
    fn in_sight(&self, window: &str) -> bool {
        use maxhq_app::hang_watch::HangWatch;
        use tauri::Manager;

        // The screen first: it needs neither the page nor the main thread,
        // either of which may be stuck.
        macos::screen_shows()
            && self
                .0
                .try_state::<HangWatch>()
                .is_none_or(|watch| watch.answers())
            && macos::window_shows(&self.0, window)
    }

    #[cfg(not(target_os = "macos"))]
    fn in_sight(&self, _: &str) -> bool {
        false
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod macos {
    use std::sync::mpsc;
    use std::time::Duration;

    use objc2::rc::Retained;
    use objc2_app_kit::{NSWindow, NSWindowOcclusionState};
    use objc2_core_foundation::{CFBoolean, CFDictionary, CFString, CFType};
    use objc2_core_graphics::{CGDisplayIsAsleep, CGMainDisplayID, CGSessionCopyCurrentDictionary};
    use tauri::{AppHandle, Manager};

    /// How long the main thread may take to say whether the window shows.
    const ANSWER: Duration = Duration::from_secs(2);

    /// Whether the screen is on, unlocked and yours.
    pub fn screen_shows() -> bool {
        if CGDisplayIsAsleep(CGMainDisplayID()) {
            return false;
        }
        // None when nobody is logged in at the screen.
        let Some(session) = CGSessionCopyCurrentDictionary() else {
            return false;
        };
        // SAFETY: the session's keys are strings, as its header says, and
        // each value is checked for its type before it's read.
        let session: &CFDictionary<CFString, CFType> = unsafe { session.cast_unchecked() };
        let flag = |name: &'static str| {
            session
                .get(&CFString::from_static_str(name))
                .and_then(|value| value.downcast::<CFBoolean>().ok())
                .map(|value| value.as_bool())
        };
        // The first is there only while the screen is locked. The second
        // turns false when somebody else's account has the screen.
        flag("CGSSessionScreenIsLocked") != Some(true)
            && flag("kCGSSessionOnConsoleKey") != Some(false)
    }

    /// Whether any of the window called `label` shows: it isn't closed,
    /// minimized, hidden, on another space or wholly covered.
    pub fn window_shows(app: &AppHandle, label: &str) -> bool {
        let Some(window) = app.get_webview_window(label) else {
            return false;
        };
        let (send, answer) = mpsc::channel();
        let asked = app.run_on_main_thread(move || {
            let shows = window.ns_window().is_ok_and(|pointer| {
                // SAFETY: Tauri gives its live NSWindow, and AppKit is only
                // asked here, on the main thread.
                unsafe { Retained::retain(pointer.cast::<NSWindow>()) }.is_some_and(|window| {
                    window
                        .occlusionState()
                        .contains(NSWindowOcclusionState::Visible)
                })
            });
            let _ = send.send(shows);
        });
        asked.is_ok() && answer.recv_timeout(ANSWER).unwrap_or(false)
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_screen_can_be_asked_from_any_thread() {
            // It's locked or it isn't, so only that it answers is certain.
            std::thread::spawn(super::screen_shows).join().unwrap();
        }
    }
}
