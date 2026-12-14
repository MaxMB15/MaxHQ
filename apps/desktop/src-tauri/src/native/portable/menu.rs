// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The spelling menu on Linux and Windows, drawn with Tauri's menus. Its
//! lines are the Mac's, from [`spelling::entries`]. Tauri reports a pick
//! as a menu event on the main thread, so each item's ID says which menu
//! it's on and what it stands for, and the menu waits for that event once
//! it closes.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, Once, PoisonError};

use tauri::menu::{IsMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem};
use tauri::{AppHandle, LogicalPosition, Manager, Runtime, Webview};

use super::super::spelling::{self, Edit, Entry, Picked};
use super::super::{blocking, NativeError, RawEdit, SpellingMenuLabels};
use super::os;

/// What an item stands for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Chosen {
    /// A guess, Ignore Spelling, Learn Spelling, or the line that says
    /// there are no guesses.
    Picked(Picked),
    /// Cut, Copy or Paste, where the system has no item of its own.
    Edit(Edit),
}

/// What every item ID starts with, so other menus' events pass by.
const PREFIX: &str = "maxhq-spelling";

/// The number the next menu is shown with.
static NEXT: AtomicU64 = AtomicU64::new(0);

/// What each open menu's pick was, by its number, until the menu reads it.
static PICKED: Mutex<BTreeMap<u64, Chosen>> = Mutex::new(BTreeMap::new());

/// Listens for the menus' events once, for the app's lifetime.
static LISTENING: Once = Once::new();

/// The ID of the item on menu `shown` that stands for `chosen`.
pub fn id(shown: u64, chosen: Chosen) -> String {
    let what = match chosen {
        Chosen::Picked(Picked::Nothing) => "none".to_owned(),
        Chosen::Picked(Picked::Guess(index)) => format!("guess-{index}"),
        Chosen::Picked(Picked::Ignore) => "ignore".to_owned(),
        Chosen::Picked(Picked::Learn) => "learn".to_owned(),
        Chosen::Picked(Picked::Raw(RawEdit::Copy)) => "raw-copy".to_owned(),
        Chosen::Picked(Picked::Raw(RawEdit::Cut)) => "raw-cut".to_owned(),
        Chosen::Picked(Picked::Raw(RawEdit::Paste)) => "raw-paste".to_owned(),
        Chosen::Edit(Edit::Cut) => "cut".to_owned(),
        Chosen::Edit(Edit::Copy) => "copy".to_owned(),
        Chosen::Edit(Edit::Paste) => "paste".to_owned(),
    };
    format!("{PREFIX}:{shown}:{what}")
}

/// The menu and the item an ID stands for, or none for another menu's.
fn parse(id: &str) -> Option<(u64, Chosen)> {
    let rest = id.strip_prefix(PREFIX)?.strip_prefix(':')?;
    let (shown, what) = rest.split_once(':')?;
    let chosen = match what {
        "none" => Chosen::Picked(Picked::Nothing),
        "ignore" => Chosen::Picked(Picked::Ignore),
        "learn" => Chosen::Picked(Picked::Learn),
        "raw-copy" => Chosen::Picked(Picked::Raw(RawEdit::Copy)),
        "raw-cut" => Chosen::Picked(Picked::Raw(RawEdit::Cut)),
        "raw-paste" => Chosen::Picked(Picked::Raw(RawEdit::Paste)),
        "cut" => Chosen::Edit(Edit::Cut),
        "copy" => Chosen::Edit(Edit::Copy),
        "paste" => Chosen::Edit(Edit::Paste),
        guess => Chosen::Picked(Picked::Guess(guess.strip_prefix("guess-")?.parse().ok()?)),
    };
    Some((shown.parse().ok()?, chosen))
}

/// Shows the menu at `x`, `y` in the webview and answers with what you
/// picked once it closes. `guesses` is set when it's for a misspelled
/// word.
pub async fn show<R: Runtime>(
    webview: Webview<R>,
    guesses: Option<Vec<String>>,
    x: f64,
    y: f64,
    labels: SpellingMenuLabels,
) -> Result<Picked, NativeError> {
    // Showing the menu waits on the main thread until it closes, so it
    // waits on the blocking pool.
    blocking(move || pop_up(&webview, guesses.as_deref(), x, y, &labels)).await?
}

fn pop_up<R: Runtime>(
    webview: &Webview<R>,
    guesses: Option<&[String]>,
    x: f64,
    y: f64,
    labels: &SpellingMenuLabels,
) -> Result<Picked, NativeError> {
    let app = webview.app_handle();
    listen(app);
    let shown = NEXT.fetch_add(1, Ordering::Relaxed);
    let items = spelling::entries(guesses, labels)
        .into_iter()
        .map(|entry| item(app, shown, entry))
        .collect::<tauri::Result<Vec<_>>>()
        .map_err(NativeError::failed)?;
    let items: Vec<&dyn IsMenuItem<R>> = items.iter().map(|item| item as _).collect();
    let menu = Menu::with_items(app, &items).map_err(NativeError::failed)?;

    let (left, top) = os::menu_origin(webview);
    webview
        .window()
        .popup_menu_at(&menu, LogicalPosition::new(x + left, y + top))
        .map_err(NativeError::failed)?;
    // The pick's event was queued for the main thread before the menu
    // closed, so it has been handled once the main thread gets to this.
    let (sent, handled) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = sent.send(());
    })
    .map_err(NativeError::failed)?;
    let _ = handled.recv();

    let chosen = PICKED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .remove(&shown);
    Ok(match chosen {
        Some(Chosen::Picked(picked)) => picked,
        Some(Chosen::Edit(edit)) => {
            os::edit(webview, edit);
            Picked::Nothing
        }
        None => Picked::Nothing,
    })
}

/// The menu item for a line on menu `shown`.
fn item<R: Runtime>(
    app: &AppHandle<R>,
    shown: u64,
    entry: Entry<'_>,
) -> tauri::Result<MenuItemKind<R>> {
    Ok(match entry {
        Entry::Choice(text, picked) => MenuItem::with_id(
            app,
            id(shown, Chosen::Picked(picked)),
            text,
            true,
            None::<&str>,
        )?
        .kind(),
        Entry::Disabled(text) => MenuItem::with_id(
            app,
            id(shown, Chosen::Picked(Picked::Nothing)),
            text,
            false,
            None::<&str>,
        )?
        .kind(),
        Entry::Separator => PredefinedMenuItem::separator(app)?.kind(),
        Entry::Edit(text, edit) => os::edit_item(app, &id(shown, Chosen::Edit(edit)), text, edit)?,
        // The keys only show: the page listens for them itself. Keys the
        // Mac's menu couldn't show are left off here too, so a menu never
        // fails over an accelerator Tauri can't read.
        Entry::Raw(raw, edit) => MenuItem::with_id(
            app,
            id(shown, Chosen::Picked(Picked::Raw(edit))),
            &raw.text,
            raw.enabled,
            raw.keys
                .as_deref()
                .filter(|keys| spelling::key_equivalent(keys).is_some()),
        )?
        .kind(),
    })
}

/// Records the spelling menus' picks as Tauri reports them.
fn listen<R: Runtime>(app: &AppHandle<R>) {
    LISTENING.call_once(|| {
        app.on_menu_event(|_, event| {
            if let Some((shown, chosen)) = parse(event.id().as_ref()) {
                PICKED
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .insert(shown, chosen);
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_item_id_says_which_menu_and_what_it_stands_for() {
        let all = [
            Chosen::Picked(Picked::Nothing),
            Chosen::Picked(Picked::Guess(0)),
            Chosen::Picked(Picked::Guess(5)),
            Chosen::Picked(Picked::Ignore),
            Chosen::Picked(Picked::Learn),
            Chosen::Picked(Picked::Raw(RawEdit::Copy)),
            Chosen::Picked(Picked::Raw(RawEdit::Cut)),
            Chosen::Picked(Picked::Raw(RawEdit::Paste)),
            Chosen::Edit(Edit::Cut),
            Chosen::Edit(Edit::Copy),
            Chosen::Edit(Edit::Paste),
        ];
        for chosen in all {
            assert_eq!(parse(&id(42, chosen)), Some((42, chosen)));
        }
        assert_eq!(
            id(7, Chosen::Picked(Picked::Guess(2))),
            "maxhq-spelling:7:guess-2"
        );
    }

    #[test]
    fn other_menus_items_pass_by() {
        assert_eq!(parse("quit"), None);
        assert_eq!(parse("maxhq-spelling:x:ignore"), None);
        assert_eq!(parse("maxhq-spelling:1:guess-x"), None);
        assert_eq!(parse("maxhq-spelling:1:other"), None);
        assert_eq!(parse("maxhq-spellingx:1:ignore"), None);
    }
}
