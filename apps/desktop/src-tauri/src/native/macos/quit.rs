// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Holds a quit until the app says so. Quit in the menu and the Dock, a
//! logout, a restart and a shutdown all ask the application's delegate
//! first. The delegate is the window library's, which has no answer of its
//! own, so this adds one to its class. While macOS waits, the window works
//! as usual, and a logout goes on after the answer.

use std::ffi::CStr;
use std::sync::OnceLock;

use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{ffi, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};

/// Starts asking, and says whether macOS has to wait for the answer.
type Ask = Box<dyn Fn() -> bool + Send + Sync>;

static ASK: OnceLock<Ask> = OnceLock::new();

type ShouldTerminate =
    extern "C-unwind" fn(&AnyObject, Sel, &AnyObject) -> NSApplicationTerminateReply;

/// The method's types: an unsigned long back, from an object, a selector and
/// an object.
const TYPES: &CStr = c"Q@:@";

extern "C-unwind" fn should_terminate(
    _delegate: &AnyObject,
    _selector: Sel,
    _app: &AnyObject,
) -> NSApplicationTerminateReply {
    if ASK.get().is_some_and(|ask| ask()) {
        NSApplicationTerminateReply::TerminateLater
    } else {
        NSApplicationTerminateReply::TerminateNow
    }
}

/// Calls `ask` before each quit. When it returns true, macOS waits for
/// [`answer`]. Call it on the main thread, once the app has its delegate.
pub fn hold(ask: impl Fn() -> bool + Send + Sync + 'static) {
    let Some(mtm) = MainThreadMarker::new() else {
        tracing::error!("quits can only be held from the main thread");
        return;
    };
    let app = NSApplication::sharedApplication(mtm);
    let Some(delegate) = app.delegate() else {
        tracing::error!("the app has no delegate, so a quit doesn't ask about unsaved files");
        return;
    };
    if ASK.set(Box::new(ask)).is_err() {
        return;
    }
    let object: &AnyObject = (*delegate).as_ref();
    // SAFETY: the function has the signature `TYPES` gives and AppKit
    // expects of this method, and it lives as long as the app. The class is
    // the delegate's own, and it doesn't have the method yet, or nothing is
    // added.
    let added = unsafe {
        ffi::class_addMethod(
            std::ptr::from_ref(object.class()).cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<ShouldTerminate, Imp>(should_terminate),
            TYPES.as_ptr(),
        )
    };
    if !added.as_bool() {
        tracing::error!(
            "the app's delegate already answers quits, so unsaved files aren't asked about"
        );
    }
}

/// Lets the quit that waits go on, or calls it off, a logout with it.
pub fn answer(leave: bool) {
    if let Some(mtm) = MainThreadMarker::new() {
        NSApplication::sharedApplication(mtm).replyToApplicationShouldTerminate(leave);
    }
}
