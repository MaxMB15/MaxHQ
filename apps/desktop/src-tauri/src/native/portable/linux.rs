// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Spell check, thumbnails and the spelling menu's edits on Linux.
//!
//! Spell check reads the Hunspell dictionaries the distribution installed
//! for the languages your locale names. They load the first time they're
//! needed, and again when Settings asks which are missing and the answer
//! changed, so a dictionary you install shows up without a restart. The
//! words you teach it go in a file in the app's data folder and come back
//! with the dictionaries.

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use gtk::prelude::WidgetExt;
use tauri::menu::{IsMenuItem, MenuItem, MenuItemKind};
use tauri::{AppHandle, Manager, Runtime, Webview};
use webkit2gtk::WebViewExt;

use super::super::hunspell::{self, Hunspell, Installed};
use super::super::speller::Speller;
use super::super::spelling::Edit;
use super::super::{freedesktop, MissingDictionary, Misspelling};

/// The dictionaries for the languages you use, as last loaded.
struct Loaded {
    /// The languages you used and the dictionaries installed then, to see
    /// when either changes.
    preferred: Vec<String>,
    installed: Vec<Installed>,
    speller: Speller<Hunspell>,
    /// The languages that had no dictionary, as tags.
    missing: Vec<String>,
}

static LOADED: Mutex<Option<Loaded>> = Mutex::new(None);

/// Runs `with` on the dictionaries, loading them first if they aren't, or
/// again if `rescan` and the languages or the dictionaries changed.
fn with_loaded<R: Runtime, T>(
    app: &AppHandle<R>,
    rescan: bool,
    with: impl FnOnce(&mut Loaded) -> T,
) -> T {
    let mut loaded = LOADED.lock().unwrap_or_else(PoisonError::into_inner);
    let current = match loaded.take() {
        Some(current) if !rescan => current,
        current => {
            let preferred = hunspell::preferred(|name| std::env::var(name).ok());
            let installed =
                hunspell::installed(&hunspell::folders(std::env::var_os("DICPATH").as_deref()));
            match current {
                Some(current)
                    if current.preferred == preferred && current.installed == installed =>
                {
                    current
                }
                _ => load(app, preferred, installed),
            }
        }
    };
    with(loaded.insert(current))
}

fn load<R: Runtime>(
    app: &AppHandle<R>,
    preferred: Vec<String>,
    installed: Vec<Installed>,
) -> Loaded {
    let learned = learned_file(app)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .map(|words| {
            words
                .lines()
                .map(str::trim)
                .filter(|word| !word.is_empty())
                .map(str::to_owned)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let (speller, missing) = hunspell::speller(&preferred, &installed, &learned);
    if !missing.is_empty() {
        tracing::info!(
            ?missing,
            "no Hunspell dictionary for some of your languages"
        );
    }
    Loaded {
        preferred,
        installed,
        speller,
        missing,
    }
}

/// The file the words you taught spell check go in, one to a line.
fn learned_file<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    let folder = app.path().app_local_data_dir().ok()?;
    Some(folder.join("learned-words.txt"))
}

pub fn check_spelling<R: Runtime>(app: &AppHandle<R>, text: &str) -> Vec<Misspelling> {
    with_loaded(app, false, |loaded| loaded.speller.check(text))
}

pub fn guesses<R: Runtime>(app: &AppHandle<R>, word: &str, language: Option<&str>) -> Vec<String> {
    with_loaded(app, false, |loaded| loaded.speller.guesses(word, language))
}

/// Teaches every dictionary `word` and keeps it for next time.
pub fn learn<R: Runtime>(app: &AppHandle<R>, word: &str) {
    with_loaded(app, false, |loaded| loaded.speller.learn(word));
    let Some(file) = learned_file(app) else {
        return;
    };
    let kept = file
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| {
            std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(&file)
        })
        .and_then(|mut words| writeln!(words, "{word}"));
    if let Err(error) = kept {
        tracing::warn!(%error, "couldn't keep a learned word for next time");
    }
}

pub fn missing_dictionaries<R: Runtime>(app: &AppHandle<R>) -> Vec<MissingDictionary> {
    let missing = with_loaded(app, true, |loaded| loaded.missing.clone());
    let os_release = ["/etc/os-release", "/usr/lib/os-release"]
        .into_iter()
        .find_map(|file| std::fs::read_to_string(file).ok())
        .unwrap_or_default();
    let distro = hunspell::distro(&os_release);
    missing
        .into_iter()
        .map(|language| MissingDictionary {
            package: hunspell::package(&language, distro),
            language,
        })
        .collect()
}

pub fn thumbnail(path: &Path, largest: usize) -> Option<Vec<u8>> {
    freedesktop::thumbnail(path, largest)
}

/// An item for Cut, Copy or Paste. GTK menus have none of their own, so
/// the menu hands the pick to [`edit`].
pub fn edit_item<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    text: &str,
    _edit: Edit,
) -> tauri::Result<MenuItemKind<R>> {
    Ok(MenuItem::with_id(app, id, text, true, None::<&str>)?.kind())
}

/// Cuts, copies or pastes in the webview's focused text.
pub fn edit<R: Runtime>(webview: &Webview<R>, edit: Edit) {
    let command = match edit {
        Edit::Cut => "Cut",
        Edit::Copy => "Copy",
        Edit::Paste => "Paste",
    };
    let sent = webview.with_webview(move |platform| {
        platform.inner().execute_editing_command(command);
    });
    if let Err(error) = sent {
        tracing::debug!(%error, "couldn't hand an edit to the webview");
    }
}

/// Where the webview starts in its window, in logical pixels. A menu is
/// placed from the window's corner, and a window GTK decorates itself has
/// its title bar, and room for its shadow, above and around the webview.
pub fn menu_origin<R: Runtime>(webview: &Webview<R>) -> (f64, f64) {
    let (sent, origin) = std::sync::mpsc::channel();
    let asked = webview.with_webview(move |platform| {
        let view = platform.inner();
        let origin = view
            .toplevel()
            .and_then(|window| view.translate_coordinates(&window, 0, 0));
        let _ = sent.send(origin);
    });
    asked
        .ok()
        .and_then(|()| origin.recv().ok().flatten())
        .map_or((0.0, 0.0), |(left, top)| (f64::from(left), f64::from(top)))
}
