// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The spelling menu every platform shows: what's on it, in which order,
//! and what happens once you pick. Each platform only draws the menu and
//! talks to its own spell checker. The menu doubles as the edit menu of
//! the app's text fields, so it can end with items of the page's own, such
//! as Paste as raw text, which the page carries out itself.

use std::future::Future;

use super::{blocking, ClipboardEdit, NativeError, PageItem, SpellingChoice, SpellingMenuLabels};

/// How many guesses the menu offers at most.
pub const MAX_GUESSES: usize = 6;

/// What you picked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Picked {
    /// Nothing, or an edit command, which goes straight to the focused
    /// text.
    Nothing,
    /// The guess at this index.
    Guess(usize),
    /// Ignore Spelling.
    Ignore,
    /// Learn Spelling.
    Learn,
    /// The page's own item at this index.
    Page(u32),
}

/// A line on the menu.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Entry<'a> {
    /// An item that answers with what it stands for.
    Choice(&'a str, Picked),
    /// An item you can't pick, which says there are no guesses.
    Disabled(&'a str),
    /// A line between groups.
    Separator,
    /// Cut, Copy or Paste.
    Edit(&'a str, ClipboardEdit),
    /// The page's own item at this index, with the keys it shows.
    Page(&'a PageItem, u32),
}

/// The menu's lines, the way any Mac text field lays them out. `guesses`
/// is set when the menu is for a misspelled word, and then the guesses,
/// Ignore Spelling and Learn Spelling come before the edit commands.
pub fn entries<'a>(
    guesses: Option<&'a [String]>,
    labels: &'a SpellingMenuLabels,
) -> Vec<Entry<'a>> {
    let mut entries = Vec::new();
    if let Some(guesses) = guesses {
        if guesses.is_empty() {
            entries.push(Entry::Disabled(&labels.no_guesses));
        }
        entries.extend(
            guesses
                .iter()
                .enumerate()
                .map(|(index, guess)| Entry::Choice(guess, Picked::Guess(index))),
        );
        entries.extend([
            Entry::Separator,
            Entry::Choice(&labels.ignore, Picked::Ignore),
            Entry::Choice(&labels.learn, Picked::Learn),
            Entry::Separator,
        ]);
    }
    entries.extend([
        Entry::Edit(&labels.cut, ClipboardEdit::Cut),
        Entry::Edit(&labels.copy, ClipboardEdit::Copy),
        Entry::Edit(&labels.paste, ClipboardEdit::Paste),
    ]);
    if let Some(page) = &labels.page {
        entries.push(Entry::Separator);
        entries.extend(
            page.iter()
                .zip(0..)
                .map(|(item, index)| Entry::Page(item, index)),
        );
    }
    entries
}

/// A menu item's keys the way a Mac menu takes them: the character and
/// the modifiers held with it. Tauri's menus elsewhere take the
/// accelerator as it's written, once it reads here.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(
    not(target_os = "macos"),
    allow(dead_code, reason = "only the Mac's menu reads the parts")
)]
pub struct KeyEquivalent {
    /// The key's character, lowercase for a letter.
    pub key: String,
    pub control: bool,
    pub option: bool,
    pub shift: bool,
    pub command: bool,
}

/// The character a punctuation key's `KeyboardEvent.code` stands for.
fn punctuation(code: &str) -> Option<&'static str> {
    Some(match code {
        "Backquote" => "`",
        "Backslash" => "\\",
        "BracketLeft" => "[",
        "BracketRight" => "]",
        "Comma" => ",",
        "Equal" => "=",
        "Minus" => "-",
        "Period" => ".",
        "Quote" => "'",
        "Semicolon" => ";",
        "Slash" => "/",
        _ => return None,
    })
}

/// Reads an accelerator such as `Control+Shift+KeyC`, with the key as its
/// `KeyboardEvent.code`, which the page writes for its own items.
/// Only letters, digits and the punctuation keys a shortcut may use read,
/// and anything else shows no keys.
pub fn key_equivalent(keys: &str) -> Option<KeyEquivalent> {
    let mut parts: Vec<&str> = keys.split('+').collect();
    let code = parts.pop()?;
    let single = |rest: &str, valid: fn(&char) -> bool| {
        let mut chars = rest.chars();
        match (chars.next(), chars.next()) {
            (Some(c), None) if valid(&c) => Some(c.to_ascii_lowercase().to_string()),
            _ => None,
        }
    };
    let key = if let Some(letter) = code.strip_prefix("Key") {
        single(letter, char::is_ascii_alphabetic)?
    } else if let Some(digit) = code.strip_prefix("Digit") {
        single(digit, char::is_ascii_digit)?
    } else {
        punctuation(code)?.to_owned()
    };
    let mut found = KeyEquivalent {
        key,
        control: false,
        option: false,
        shift: false,
        command: false,
    };
    for part in parts {
        match part {
            "Control" => found.control = true,
            "Alt" => found.option = true,
            "Shift" => found.shift = true,
            "Super" => found.command = true,
            _ => return None,
        }
    }
    Some(found)
}

/// Shows the spelling menu for `word`, or for no word, and carries out
/// Ignore or Learn. `guesses`, `ignore` and `learn` talk to the platform's
/// checker and run on the blocking pool. `show` draws the menu with the
/// guesses and answers once it closes.
pub async fn run<Shown>(
    word: Option<String>,
    guesses: impl FnOnce(&str) -> Vec<String> + Send + 'static,
    show: impl FnOnce(Option<Vec<String>>) -> Shown,
    ignore: impl FnOnce(&str) + Send + 'static,
    learn: impl FnOnce(&str) + Send + 'static,
) -> Result<SpellingChoice, NativeError>
where
    Shown: Future<Output = Result<Picked, NativeError>>,
{
    let guesses = match word.clone() {
        Some(word) => Some(blocking(move || guesses(&word)).await?),
        None => None,
    };
    let picked = show(guesses.clone()).await?;
    let choice = match (picked, word) {
        (Picked::Guess(index), _) => guesses
            .and_then(|guesses| guesses.into_iter().nth(index))
            .map_or(SpellingChoice::None, |word| SpellingChoice::Replace {
                word,
            }),
        (Picked::Ignore, Some(word)) => {
            blocking(move || ignore(&word)).await?;
            SpellingChoice::Ignored
        }
        (Picked::Learn, Some(word)) => {
            blocking(move || learn(&word)).await?;
            SpellingChoice::Learned
        }
        (Picked::Page(index), _) => SpellingChoice::Page { index },
        _ => SpellingChoice::None,
    };
    Ok(choice)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;

    fn labels() -> SpellingMenuLabels {
        SpellingMenuLabels {
            no_guesses: "No Guesses Found".to_owned(),
            ignore: "Ignore Spelling".to_owned(),
            learn: "Learn Spelling".to_owned(),
            cut: "Cut".to_owned(),
            copy: "Copy".to_owned(),
            paste: "Paste".to_owned(),
            page: None,
        }
    }

    fn page_item(text: &str, keys: &str, enabled: bool) -> PageItem {
        PageItem {
            text: text.to_owned(),
            keys: Some(keys.to_owned()),
            enabled,
        }
    }

    #[test]
    fn a_misspelled_word_gets_its_guesses_then_ignore_and_learn() {
        let labels = labels();
        let guesses = ["spelling".to_owned(), "spieling".to_owned()];
        assert_eq!(
            entries(Some(&guesses), &labels),
            [
                Entry::Choice("spelling", Picked::Guess(0)),
                Entry::Choice("spieling", Picked::Guess(1)),
                Entry::Separator,
                Entry::Choice("Ignore Spelling", Picked::Ignore),
                Entry::Choice("Learn Spelling", Picked::Learn),
                Entry::Separator,
                Entry::Edit("Cut", ClipboardEdit::Cut),
                Entry::Edit("Copy", ClipboardEdit::Copy),
                Entry::Edit("Paste", ClipboardEdit::Paste),
            ]
        );
    }

    #[test]
    fn a_word_without_guesses_says_so() {
        let labels = labels();
        let entries = entries(Some(&[]), &labels);
        assert_eq!(entries[0], Entry::Disabled("No Guesses Found"));
        assert_eq!(entries[1], Entry::Separator);
    }

    #[test]
    fn without_a_word_only_the_edit_commands_show() {
        let labels = labels();
        assert_eq!(
            entries(None, &labels),
            [
                Entry::Edit("Cut", ClipboardEdit::Cut),
                Entry::Edit("Copy", ClipboardEdit::Copy),
                Entry::Edit("Paste", ClipboardEdit::Paste),
            ]
        );
    }

    #[test]
    fn the_pages_items_follow_the_edit_commands() {
        let mut labels = labels();
        let page = vec![
            page_item("Copy as raw text", "Control+Shift+KeyC", true),
            page_item("Cut as raw text", "Control+Shift+KeyX", false),
            page_item("Paste with formatting", "Control+Shift+KeyV", true),
        ];
        labels.page = Some(page.clone());
        assert_eq!(
            entries(None, &labels),
            [
                Entry::Edit("Cut", ClipboardEdit::Cut),
                Entry::Edit("Copy", ClipboardEdit::Copy),
                Entry::Edit("Paste", ClipboardEdit::Paste),
                Entry::Separator,
                Entry::Page(&page[0], 0),
                Entry::Page(&page[1], 1),
                Entry::Page(&page[2], 2),
            ]
        );
    }

    #[test]
    fn keys_read_as_a_mac_menu_takes_them() {
        assert_eq!(
            key_equivalent("Control+Shift+KeyC"),
            Some(KeyEquivalent {
                key: "c".to_owned(),
                control: true,
                option: false,
                shift: true,
                command: false,
            })
        );
        assert_eq!(
            key_equivalent("Super+Alt+Digit4").map(|k| (k.key, k.command, k.option)),
            Some(("4".to_owned(), true, true))
        );
        assert_eq!(
            key_equivalent("Control+Slash").map(|k| k.key),
            Some("/".to_owned())
        );
        assert_eq!(key_equivalent("Control+F5"), None);
        assert_eq!(key_equivalent("Hyper+KeyC"), None);
        assert_eq!(key_equivalent("Control+KeyCC"), None);
        assert_eq!(key_equivalent(""), None);
    }

    /// Runs the menu for `word`, picking `picked`, and returns the choice
    /// and what the checker was told.
    fn pick(word: Option<&str>, picked: Picked) -> (SpellingChoice, Vec<String>) {
        let told = Arc::new(Mutex::new(Vec::new()));
        let (ignored, learned) = (told.clone(), told.clone());
        let choice = tauri::async_runtime::block_on(run(
            word.map(str::to_owned),
            |word| vec![format!("{word}1"), format!("{word}2")],
            |_guesses| async move { Ok(picked) },
            move |word| ignored.lock().unwrap().push(format!("ignore {word}")),
            move |word| learned.lock().unwrap().push(format!("learn {word}")),
        ))
        .unwrap();
        let told = told.lock().unwrap().clone();
        (choice, told)
    }

    #[test]
    fn a_pick_becomes_a_choice() {
        assert_eq!(
            pick(Some("teh"), Picked::Guess(1)),
            (
                SpellingChoice::Replace {
                    word: "teh2".to_owned()
                },
                vec![]
            )
        );
        assert_eq!(
            pick(Some("teh"), Picked::Ignore),
            (SpellingChoice::Ignored, vec!["ignore teh".to_owned()])
        );
        assert_eq!(
            pick(Some("teh"), Picked::Learn),
            (SpellingChoice::Learned, vec!["learn teh".to_owned()])
        );
        assert_eq!(
            pick(Some("teh"), Picked::Nothing),
            (SpellingChoice::None, vec![])
        );
        // A guess past the end, or Learn without a word, does nothing.
        assert_eq!(
            pick(Some("teh"), Picked::Guess(5)),
            (SpellingChoice::None, vec![])
        );
        assert_eq!(pick(None, Picked::Learn), (SpellingChoice::None, vec![]));
        // One of the page's items comes back for it, with or without a word.
        assert_eq!(
            pick(None, Picked::Page(2)),
            (SpellingChoice::Page { index: 2 }, vec![])
        );
    }
}
