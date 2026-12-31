// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The macOS side, through AppKit and Quick Look.
//!
//! The spell checker, the pasteboard and Quick Look all work from any
//! thread, so their calls run on Tauri's blocking pool and never hold up
//! the window. The menu and the picker are windows, which AppKit keeps on
//! the main thread, so they run there through the webview and send their
//! answer back.

// Tauri hands over its webview and window as raw pointers.
#![allow(unsafe_code)]

mod menu;
mod panel;
mod pasteboard;
pub mod quit;
mod spell;
mod thumbnail;

use std::path::{Path, PathBuf};

use objc2_app_kit::{NSView, NSWindow, NSWorkspace};
use objc2_foundation::{NSArray, NSFileManager, NSURL};
use tauri::{AppHandle, Runtime, Webview};
use tokio::sync::oneshot;

use super::{
    spelling, AttachmentPickerLabels, ClipboardEdit, MissingDictionary, Misspelling, NativeError,
    SpellingChoice, SpellingMenuLabels,
};

pub use pasteboard::{clipboard_files, clipboard_image, clipboard_text, set_clipboard_text};

/// Checks spelling with the languages and learned words in System
/// Settings.
pub fn check_spelling<R: Runtime>(_app: &AppHandle<R>, text: &str) -> Vec<Misspelling> {
    spell::check(text)
}

/// The Mac comes with its dictionaries, so none is ever missing.
pub fn missing_dictionaries<R: Runtime>(_app: &AppHandle<R>) -> Vec<MissingDictionary> {
    Vec::new()
}

/// Runs `work` on the main thread with the webview's view and window, and
/// waits for its answer.
async fn on_main_thread<R: Runtime, T: Send + 'static>(
    webview: &Webview<R>,
    work: impl FnOnce(&NSView, Option<&NSWindow>) -> T + Send + 'static,
) -> Result<T, NativeError> {
    let (send, answer) = oneshot::channel();
    webview
        .with_webview(move |platform| {
            // SAFETY: Tauri passes its live WKWebView, which is an NSView,
            // and the window holding it. This closure runs on the main
            // thread while both are alive, and nothing keeps the
            // references past it.
            let view = unsafe { platform.inner().cast::<NSView>().as_ref() };
            let window = unsafe { platform.ns_window().cast::<NSWindow>().as_ref() };
            if let Some(view) = view {
                let _ = send.send(work(view, window));
            }
        })
        .map_err(NativeError::failed)?;
    answer
        .await
        .map_err(|_| NativeError::failed("the webview closed"))
}

/// Shows the spelling menu and carries out Ignore or Learn.
pub async fn spelling_menu<R: Runtime>(
    webview: &Webview<R>,
    word: Option<String>,
    language: Option<String>,
    x: f64,
    y: f64,
    labels: SpellingMenuLabels,
) -> Result<SpellingChoice, NativeError> {
    spelling::run(
        word,
        move |word| spell::guesses(word, language.as_deref()),
        |guesses| {
            on_main_thread(webview, move |view, _window| {
                menu::pop_up(view, guesses.as_deref(), x, y, &labels)
            })
        },
        spell::ignore,
        spell::learn,
    )
    .await
}

/// Copies, cuts or pastes in the page's focused text, with the action the
/// app's Edit menu sends.
pub async fn edit<R: Runtime>(
    webview: &Webview<R>,
    edit: ClipboardEdit,
) -> Result<(), NativeError> {
    let done = on_main_thread(webview, move |view, _window| {
        // SAFETY: These are the standard edit actions, whose one argument
        // is the sender, which may be nil.
        unsafe { view.tryToPerform_with(menu::action(edit), None) }
    })
    .await?;
    if done {
        Ok(())
    } else {
        Err(NativeError::failed("the webview has no such edit"))
    }
}

/// Opens the picker as a sheet on the webview's window.
pub async fn pick_attachments<R: Runtime>(
    webview: &Webview<R>,
    labels: AttachmentPickerLabels,
) -> Result<Vec<PathBuf>, NativeError> {
    let chosen = on_main_thread(webview, move |view, window| {
        panel::begin(view, window, &labels)
    })
    .await?;
    chosen
        .await
        .map_err(|_| NativeError::failed("the picker closed without an answer"))
}

/// Asks Quick Look for a thumbnail.
pub async fn thumbnail(path: &Path, size: f64, scale: f64) -> Result<Option<Vec<u8>>, NativeError> {
    let Some(made) = thumbnail::request(path, size, scale) else {
        return Ok(None);
    };
    made.await
        .map_err(|_| NativeError::failed("Quick Look didn't answer"))
}

/// Moves a file to the Trash, where Finder can put it back.
pub fn trash(path: &Path) -> Result<(), NativeError> {
    let url = NSURL::from_file_path(path)
        .ok_or_else(|| NativeError::failed(format!("{} isn't a file path", path.display())))?;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| NativeError::failed(error.localizedDescription()))
}

/// Opens a Finder window with `path` selected.
pub fn reveal(path: &Path) -> Result<(), NativeError> {
    let url = NSURL::from_file_path(path)
        .ok_or_else(|| NativeError::failed(format!("{} isn't a file path", path.display())))?;
    NSWorkspace::sharedWorkspace()
        .activateFileViewerSelectingURLs(&NSArray::from_retained_slice(&[url]));
    Ok(())
}
