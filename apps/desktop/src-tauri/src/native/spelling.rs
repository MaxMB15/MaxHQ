// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The spelling menu every platform shows: what's on it, in which order,
//! and what happens once you pick. Each platform only draws the menu and
//! talks to its own spell checker.

use std::future::Future;

use super::{blocking, NativeError, SpellingChoice, SpellingMenuLabels};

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
}

/// An edit command for the focused text.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edit {
    Cut,
    Copy,
    Paste,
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
    Edit(&'a str, Edit),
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
        Entry::Edit(&labels.cut, Edit::Cut),
        Entry::Edit(&labels.copy, Edit::Copy),
        Entry::Edit(&labels.paste, Edit::Paste),
    ]);
    entries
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
                Entry::Edit("Cut", Edit::Cut),
                Entry::Edit("Copy", Edit::Copy),
                Entry::Edit("Paste", Edit::Paste),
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
                Entry::Edit("Cut", Edit::Cut),
                Entry::Edit("Copy", Edit::Copy),
                Entry::Edit("Paste", Edit::Paste),
            ]
        );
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
    }
}
