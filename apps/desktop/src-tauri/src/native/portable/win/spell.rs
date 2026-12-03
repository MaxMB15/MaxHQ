// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The Windows spell checker, for the languages in Settings, Time &
//! language. It's the one Edge and Office use, and a word you teach it
//! goes in your own dictionary, which they share.
//!
//! Its COM objects stay on one thread of their own, which takes each job in
//! turn. The checkers load on the first job, and again when Settings asks
//! about missing dictionaries after your languages changed.

#![allow(unsafe_code, reason = "the spell checker is a COM interface")]

use std::ops::Range;
use std::sync::mpsc::{self, Sender};
use std::sync::OnceLock;

use tauri::{AppHandle, Runtime};
use windows::core::{HSTRING, PWSTR};
use windows::System::UserProfile::GlobalizationPreferences;
use windows::Win32::Foundation::S_OK;
use windows::Win32::Globalization::{
    ISpellChecker, ISpellCheckerFactory, SpellCheckerFactory, CORRECTIVE_ACTION_DELETE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IEnumString,
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};

use crate::native::speller::{self, Language, Speller, Word};
use crate::native::{MissingDictionary, Misspelling};

/// A job for the spell checker's thread.
type Job = Box<dyn FnOnce(&mut Checkers) + Send>;

/// The checkers for the languages you use.
struct Checkers {
    /// Your languages when they loaded, to see when they change.
    preferred: Vec<String>,
    speller: Speller<Checker>,
}

/// The queue of the spell checker's thread, which starts on the first job.
static JOBS: OnceLock<Sender<Job>> = OnceLock::new();

/// Runs `job` on the spell checker's thread and waits for its answer, or
/// none when the thread isn't there.
fn run<T: Send + 'static>(job: impl FnOnce(&mut Checkers) -> T + Send + 'static) -> Option<T> {
    let (answer, answered) = mpsc::channel();
    JOBS.get_or_init(start)
        .send(Box::new(move |checkers| {
            let _ = answer.send(job(checkers));
        }))
        .ok()?;
    answered.recv().ok()
}

/// Starts the spell checker's thread and returns its queue.
fn start() -> Sender<Job> {
    let (jobs, queue) = mpsc::channel::<Job>();
    let started = std::thread::Builder::new()
        .name("spell-check".to_owned())
        .spawn(move || {
            // SAFETY: the thread joins the multithreaded apartment once and
            // leaves it below, after its last COM object is gone.
            let joined = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
            let mut checkers = load();
            for job in queue {
                job(&mut checkers);
            }
            drop(checkers);
            if joined {
                // SAFETY: balances the CoInitializeEx above.
                unsafe { CoUninitialize() };
            }
        });
    if let Err(error) = started {
        tracing::warn!(%error, "couldn't start spell check");
    }
    jobs
}

/// Loads a checker for each of your languages Windows can check, with
/// English as well when it can.
fn load() -> Checkers {
    let preferred = preferred();
    // SAFETY: a plain COM call on a thread in the multithreaded apartment.
    let factory: windows::core::Result<ISpellCheckerFactory> =
        unsafe { CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER) };
    let languages = match factory {
        Ok(factory) => {
            // SAFETY: as above.
            let available = unsafe { factory.SupportedLanguages() }
                .map(|list| strings(&list))
                .unwrap_or_default();
            let (chosen, missing) = speller::choose(&preferred, &available);
            if !missing.is_empty() {
                tracing::info!(
                    ?missing,
                    "Windows has no spell checker for some of your languages"
                );
            }
            chosen
                .into_iter()
                .filter_map(|index| Checker::new(&factory, &available[index]))
                .collect()
        }
        Err(error) => {
            tracing::warn!(%error, "couldn't reach the Windows spell checker");
            Vec::new()
        }
    };
    Checkers {
        preferred,
        speller: Speller::new(languages),
    }
}

/// Your languages, best first, from Settings.
fn preferred() -> Vec<String> {
    match GlobalizationPreferences::Languages() {
        Ok(languages) => languages
            .into_iter()
            .map(|language| language.to_string_lossy())
            .collect(),
        Err(error) => {
            tracing::debug!(%error, "couldn't read your languages");
            Vec::new()
        }
    }
}

/// The strings in a COM string list, which the list's caller frees.
fn strings(list: &IEnumString) -> Vec<String> {
    let mut found = Vec::new();
    loop {
        let mut next = [PWSTR::null()];
        let mut fetched = 0;
        // SAFETY: `next` has room for the one string asked for, and
        // `fetched` says whether it came.
        let result = unsafe { list.Next(&mut next, Some(&mut fetched)) };
        if result.is_err() || fetched == 0 || next[0].is_null() {
            break;
        }
        // SAFETY: the list gave a NUL-ended string, ours to free once read.
        let text = unsafe { next[0].to_string() };
        unsafe { CoTaskMemFree(Some(next[0].as_ptr().cast_const().cast())) };
        if let Ok(text) = text {
            found.push(text);
        }
    }
    found
}

/// The system's checker for one language.
struct Checker {
    tag: String,
    checker: ISpellChecker,
}

impl Checker {
    fn new(factory: &ISpellCheckerFactory, tag: &str) -> Option<Self> {
        // SAFETY: a plain COM call with a string that outlives it.
        match unsafe { factory.CreateSpellChecker(&HSTRING::from(tag)) } {
            Ok(checker) => Some(Self {
                tag: tag.to_owned(),
                checker,
            }),
            Err(error) => {
                tracing::info!(%error, tag, "couldn't load a Windows spell checker");
                None
            }
        }
    }

    /// The parts of `text` the checker flags, in UTF-16 code units. A word
    /// repeated by mistake isn't misspelled, so that's left out.
    fn flagged(&self, text: &str) -> windows::core::Result<Vec<Range<usize>>> {
        // SAFETY: plain COM calls with a string that outlives them.
        let errors = unsafe { self.checker.Check(&HSTRING::from(text)) }?;
        let mut flagged = Vec::new();
        loop {
            let mut error = None;
            // SAFETY: `error` takes the next error, if there is one.
            let result = unsafe { errors.Next(&mut error) };
            let Some(error) = error.filter(|_| result == S_OK) else {
                break;
            };
            // SAFETY: plain COM calls.
            let (start, length, action) = unsafe {
                (
                    error.StartIndex()?,
                    error.Length()?,
                    error.CorrectiveAction()?,
                )
            };
            if action != CORRECTIVE_ACTION_DELETE {
                let start = start as usize;
                flagged.push(start..start + length as usize);
            }
        }
        Ok(flagged)
    }
}

impl Language for Checker {
    fn tag(&self) -> &str {
        &self.tag
    }

    fn rejects(&self, sentence: &str, words: &[&Word]) -> Vec<bool> {
        let flagged = self.flagged(sentence).unwrap_or_else(|error| {
            tracing::debug!(%error, "the Windows spell checker couldn't check a sentence");
            Vec::new()
        });
        words
            .iter()
            .map(|word| {
                flagged
                    .iter()
                    .any(|part| part.start < word.range.end && word.range.start < part.end)
            })
            .collect()
    }

    fn guesses(&self, word: &str) -> Vec<String> {
        // SAFETY: a plain COM call with a string that outlives it.
        match unsafe { self.checker.Suggest(&HSTRING::from(word)) } {
            Ok(list) => strings(&list),
            Err(error) => {
                tracing::debug!(%error, "the Windows spell checker had no guesses");
                Vec::new()
            }
        }
    }

    fn learn(&mut self, word: &str) {
        // SAFETY: a plain COM call with a string that outlives it.
        if let Err(error) = unsafe { self.checker.Add(&HSTRING::from(word)) } {
            tracing::warn!(%error, "the Windows spell checker didn't take a word");
        }
    }
}

pub fn check_spelling<R: Runtime>(_app: &AppHandle<R>, text: &str) -> Vec<Misspelling> {
    let text = text.to_owned();
    run(move |checkers| checkers.speller.check(&text)).unwrap_or_default()
}

pub fn guesses<R: Runtime>(_app: &AppHandle<R>, word: &str, language: Option<&str>) -> Vec<String> {
    let word = word.to_owned();
    let language = language.map(str::to_owned);
    run(move |checkers| checkers.speller.guesses(&word, language.as_deref())).unwrap_or_default()
}

/// Adds `word` to your dictionary, which every checker reads.
pub fn learn<R: Runtime>(_app: &AppHandle<R>, word: &str) {
    let word = word.to_owned();
    run(move |checkers| checkers.speller.learn(&word));
}

/// None: Windows installs a language's spell checker with the language.
/// The checkers load again if your languages changed, so a language added
/// in Settings is checked from here on.
pub fn missing_dictionaries<R: Runtime>(_app: &AppHandle<R>) -> Vec<MissingDictionary> {
    run(|checkers| {
        if checkers.preferred != preferred() {
            *checkers = load();
        }
    });
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_misspelled_english_word_gets_a_suggestion() {
        let (spelling, flagged) = run(|_| {
            // SAFETY: as in `load`, on the spell checker's thread.
            let factory: ISpellCheckerFactory =
                unsafe { CoCreateInstance(&SpellCheckerFactory, None, CLSCTX_INPROC_SERVER) }
                    .expect("Windows has a spell checker");
            let checker = Checker::new(&factory, "en-US").expect("Windows checks English");
            let words = speller::words("This is teh speling test.");
            let words: Vec<&Word> = words.iter().collect();
            (
                checker.guesses("speling"),
                checker.rejects("This is teh speling test.", &words),
            )
        })
        .expect("the spell checker's thread runs");
        assert!(
            spelling.iter().any(|guess| guess == "spelling"),
            "{spelling:?}"
        );
        assert_eq!(flagged, [false, false, true, true, false]);
    }
}
