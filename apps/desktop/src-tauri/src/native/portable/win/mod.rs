// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Spell check, thumbnails and the spelling menu's edits on Windows: the
//! system's spell checker and the shell's thumbnails, both over COM.

mod spell;
mod thumbnail;

use tauri::menu::{IsMenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, Runtime, Webview};

use super::super::spelling::Edit;

pub use spell::{check_spelling, guesses, learn, missing_dictionaries};
pub use thumbnail::thumbnail;

/// Windows' own Cut, Copy or Paste item, which acts on the focused text
/// itself.
pub fn edit_item<R: Runtime>(
    app: &AppHandle<R>,
    _id: &str,
    text: &str,
    edit: Edit,
) -> tauri::Result<MenuItemKind<R>> {
    let item = match edit {
        Edit::Cut => PredefinedMenuItem::cut(app, Some(text))?,
        Edit::Copy => PredefinedMenuItem::copy(app, Some(text))?,
        Edit::Paste => PredefinedMenuItem::paste(app, Some(text))?,
    };
    Ok(item.kind())
}

/// Nothing to do: the system's items in [`edit_item`] never come back as
/// a pick.
pub fn edit<R: Runtime>(_webview: &Webview<R>, _edit: Edit) {}

/// The webview fills its window's client area, which is where Windows
/// places a menu from.
pub fn menu_origin<R: Runtime>(_webview: &Webview<R>) -> (f64, f64) {
    (0.0, 0.0)
}
