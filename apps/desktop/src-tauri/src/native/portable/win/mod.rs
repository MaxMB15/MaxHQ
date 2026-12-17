// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Spell check, thumbnails and the spelling menu's edits on Windows: the
//! system's spell checker and the shell's thumbnails, both over COM, and
//! WebView2's own copy, cut and paste.

// WebView2 hands over its controller as a COM object.
#![allow(unsafe_code)]

mod spell;
mod thumbnail;

use tauri::menu::{IsMenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Runtime, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CallDevToolsProtocolMethodCompletedHandler;
use windows::core::{w, HSTRING};

use super::super::ClipboardEdit;

pub use spell::{check_spelling, guesses, learn, missing_dictionaries};
pub use thumbnail::thumbnail;

/// Windows' own Cut, Copy or Paste item, which acts on the focused text
/// itself.
pub fn edit_item<R: Runtime>(
    app: &AppHandle<R>,
    _id: &str,
    text: &str,
    edit: ClipboardEdit,
) -> tauri::Result<MenuItemKind<R>> {
    let item = match edit {
        ClipboardEdit::Cut => PredefinedMenuItem::cut(app, Some(text))?,
        ClipboardEdit::Copy => PredefinedMenuItem::copy(app, Some(text))?,
        ClipboardEdit::Paste => PredefinedMenuItem::paste(app, Some(text))?,
    };
    Ok(item.kind())
}

/// Cuts, copies or pastes in the webview's focused text. WebView2 has no
/// call for that, and a Ctrl+V sent to the window would mix with the keys
/// you still hold. So a key press with no key goes in through the DevTools
/// protocol, carrying the command the webview's own key binding runs.
pub fn edit<R: Runtime>(webview: &Webview<R>, edit: ClipboardEdit) -> tauri::Result<()> {
    let press = match edit {
        ClipboardEdit::Cut => r#"{"type":"rawKeyDown","commands":["Cut"]}"#,
        ClipboardEdit::Copy => r#"{"type":"rawKeyDown","commands":["Copy"]}"#,
        ClipboardEdit::Paste => r#"{"type":"rawKeyDown","commands":["Paste"]}"#,
    };
    webview.with_webview(move |platform| {
        // SAFETY: Tauri passes its live controller on the main thread, the
        // strings outlive the call, and the handler may be null.
        let sent = unsafe {
            platform.controller().CoreWebView2().and_then(|core| {
                core.CallDevToolsProtocolMethod(
                    w!("Input.dispatchKeyEvent"),
                    &HSTRING::from(press),
                    None::<&ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>,
                )
            })
        };
        if let Err(error) = sent {
            tracing::debug!(%error, "couldn't hand an edit to the webview");
        }
    })
}

/// The webview fills its window's client area, which is where Windows
/// places a menu from.
pub fn menu_origin<R: Runtime>(_webview: &Webview<R>) -> (f64, f64) {
    (0.0, 0.0)
}
