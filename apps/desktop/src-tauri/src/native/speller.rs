// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Spell checking with one checker per language, as Linux and Windows have
//! it. Neither guesses a sentence's language the way macOS does, so every
//! language you use looks at every sentence, and a word is misspelled only
//! when each language that reads its script rejects it. A Dutch message can
//! then quote English words, and a dictionary never judges a script it
//! doesn't know.
//!
//! The words come from the app, split the same way on both systems, so code,
//! paths and names stay out of it.

use std::cmp::Reverse;
use std::collections::BTreeSet;
use std::ops::Range;
use std::sync::{Mutex, PoisonError};

use super::spelling::MAX_GUESSES;
use super::{text, Misspelling};

/// A word in a sentence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    /// Where it is in the sentence, in UTF-16 code units.
    pub range: Range<usize>,
    /// The word as written.
    pub text: String,
}

/// One language's checker.
pub trait Language {
    /// The language as a tag, such as `en-US`.
    fn tag(&self) -> &str;

    /// Which of `words`, all in `sentence`, the language doesn't know, in
    /// the same order.
    fn rejects(&self, sentence: &str, words: &[&Word]) -> Vec<bool>;

    /// Guesses for a word the language doesn't know, best first.
    fn guesses(&self, word: &str) -> Vec<String>;

    /// Adds a word to what the language knows.
    fn learn(&mut self, word: &str);

    /// The script the language is written in.
    fn script(&self) -> Script {
        language_script(self.tag())
    }
}

/// The checkers for the languages you use, best first.
pub struct Speller<L> {
    languages: Vec<L>,
}

impl<L: Language> Speller<L> {
    /// A speller with these languages, best first.
    pub fn new(languages: Vec<L>) -> Self {
        Self { languages }
    }

    /// The misspelled words in `text`, one sentence at a time. Each gets
    /// the language that knows most of its sentence, for the guesses.
    pub fn check(&self, text: &str) -> Vec<Misspelling> {
        if self.languages.is_empty() {
            return Vec::new();
        }
        let units: Vec<u16> = text.encode_utf16().collect();
        let mut found = Vec::new();
        for sentence in text::sentences(&units) {
            let Some(part) = text::slice(&units, sentence.clone()) else {
                continue;
            };
            let words: Vec<Word> = words(&part)
                .into_iter()
                .filter(|word| !is_ignored(&word.text))
                .collect();
            if words.is_empty() {
                continue;
            }
            let scripts: Vec<Script> = words.iter().map(|word| word_script(&word.text)).collect();
            // For each language and word, whether the language knows the
            // word, or none where it can't read the word's script.
            let knows: Vec<Vec<Option<bool>>> = self
                .languages
                .iter()
                .map(|language| {
                    let script = language.script();
                    let read: Vec<&Word> = words
                        .iter()
                        .zip(&scripts)
                        .filter(|(_, word)| **word == script)
                        .map(|(word, _)| word)
                        .collect();
                    let mut rejects = language.rejects(&part, &read).into_iter();
                    scripts
                        .iter()
                        .map(|word| (*word == script).then(|| !rejects.next().unwrap_or(false)))
                        .collect()
                })
                .collect();
            // The first language to know the most words wins a tie.
            let best = (0..self.languages.len())
                .min_by_key(|&language| {
                    Reverse(
                        knows[language]
                            .iter()
                            .filter(|known| **known == Some(true))
                            .count(),
                    )
                })
                .unwrap_or(0);
            for (index, word) in words.iter().enumerate() {
                let readers: Vec<usize> = (0..self.languages.len())
                    .filter(|&language| knows[language][index].is_some())
                    .collect();
                if readers.is_empty()
                    || readers
                        .iter()
                        .any(|&language| knows[language][index] == Some(true))
                {
                    continue;
                }
                let language = if readers.contains(&best) {
                    best
                } else {
                    readers[0]
                };
                found.push(Misspelling {
                    start: text::offset(sentence.start + word.range.start),
                    end: text::offset(sentence.start + word.range.end),
                    word: word.text.clone(),
                    language: Some(self.languages[language].tag().to_owned()),
                });
            }
        }
        found
    }

    /// Guesses for a misspelled word from the language its sentence was in,
    /// or from the first that reads its script.
    pub fn guesses(&self, word: &str, language: Option<&str>) -> Vec<String> {
        let script = word_script(word);
        let Some(language) = language
            .and_then(|tag| self.languages.iter().find(|language| language.tag() == tag))
            .or_else(|| {
                self.languages
                    .iter()
                    .find(|language| language.script() == script)
            })
        else {
            return Vec::new();
        };
        let mut guesses = language.guesses(word);
        guesses.truncate(MAX_GUESSES);
        guesses
    }

    /// Teaches every language a word.
    pub fn learn(&mut self, word: &str) {
        for language in &mut self.languages {
            language.learn(word);
        }
    }
}

/// The words ignored until the app quits, in every composer.
static IGNORED: Mutex<BTreeSet<String>> = Mutex::new(BTreeSet::new());

/// Ignores a word in every composer until the app quits.
pub fn ignore(word: &str) {
    IGNORED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .insert(word.to_owned());
}

/// Whether a word is ignored.
fn is_ignored(word: &str) -> bool {
    IGNORED
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .contains(word)
}

/// The words in a sentence worth checking. A run of text between spaces
/// that looks like code, a path, an address or a number is skipped whole.
/// So are single letters, words in capitals, which are mostly acronyms, and
/// words with a capital after a small letter, which are mostly names such as
/// `iPhone`. An apostrophe or hyphen between letters stays in its word, and
/// the checkers split hyphenated words themselves.
pub fn words(sentence: &str) -> Vec<Word> {
    // Each character with where it starts in UTF-16.
    let mut at = 0;
    let characters: Vec<(usize, char)> = sentence
        .chars()
        .map(|character| {
            let start = at;
            at += character.len_utf16();
            (start, character)
        })
        .collect();
    let mut found = Vec::new();
    for run in characters.split(|(_, character)| character.is_whitespace()) {
        if run.is_empty() || looks_like_code(run) {
            continue;
        }
        let mut index = 0;
        while index < run.len() {
            if !is_letter(run[index].1) {
                index += 1;
                continue;
            }
            let start = index;
            while index < run.len()
                && (is_letter(run[index].1)
                    || (is_joiner(run[index].1)
                        && run.get(index + 1).is_some_and(|next| is_letter(next.1))))
            {
                index += 1;
            }
            let letters = &run[start..index];
            let text: String = letters.iter().map(|(_, character)| character).collect();
            if worth_checking(&text) {
                let (first, last) = (letters[0], letters[letters.len() - 1]);
                found.push(Word {
                    range: first.0..last.0 + last.1.len_utf16(),
                    text,
                });
            }
        }
    }
    found
}

/// A letter, or a combining accent that belongs to one.
fn is_letter(character: char) -> bool {
    character.is_alphabetic() || matches!(character, '\u{0300}'..='\u{036F}')
}

/// An apostrophe or hyphen, which joins letters into one word.
fn is_joiner(character: char) -> bool {
    matches!(character, '\'' | '’' | '-' | '\u{2010}')
}

/// Whether a run of text between spaces looks like code, a path, an
/// address or a number: it has a digit or a symbol code uses, or a dot or
/// colon between letters, as in `main.rs` or `example.com`.
fn looks_like_code(run: &[(usize, char)]) -> bool {
    let symbol = |character: char| {
        character.is_numeric()
            || matches!(
                character,
                '_' | '/'
                    | '\\'
                    | '@'
                    | '#'
                    | '<'
                    | '>'
                    | '{'
                    | '}'
                    | '='
                    | '|'
                    | '~'
                    | '$'
                    | '%'
                    | '^'
                    | '&'
                    | '`'
            )
    };
    run.iter().any(|(_, character)| symbol(*character))
        || run.windows(3).any(|three| {
            matches!(three[1].1, '.' | ':') && is_letter(three[0].1) && is_letter(three[2].1)
        })
}

/// Whether a word is worth checking: two letters or more, not all in
/// capitals, and no capital after a small letter.
fn worth_checking(word: &str) -> bool {
    let letters: Vec<char> = word.chars().filter(|c| c.is_alphabetic()).collect();
    if letters.len() < 2 || letters.iter().all(|letter| letter.is_uppercase()) {
        return false;
    }
    !letters
        .windows(2)
        .any(|pair| pair[0].is_lowercase() && pair[1].is_uppercase())
}

/// The script a word or a language is written in, as far as telling
/// dictionaries apart needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Script {
    Latin,
    Greek,
    Cyrillic,
    /// Any other script, or a mix.
    Other,
}

/// The script of a word's letters.
fn word_script(word: &str) -> Script {
    let mut found = None;
    for letter in word.chars().filter(|c| c.is_alphabetic()) {
        let script = match u32::from(letter) {
            0..=0x024F | 0x1E00..=0x1EFF | 0x2C60..=0x2C7F | 0xA720..=0xA7FF => Script::Latin,
            0x0370..=0x03FF | 0x1F00..=0x1FFF => Script::Greek,
            0x0400..=0x052F | 0x1C80..=0x1C8F | 0x2DE0..=0x2DFF | 0xA640..=0xA69F => {
                Script::Cyrillic
            }
            _ => Script::Other,
        };
        match found {
            None => found = Some(script),
            Some(seen) if seen != script => return Script::Other,
            Some(_) => {}
        }
    }
    found.unwrap_or(Script::Other)
}

/// The script a language is written in, from its tag. A script subtag, as
/// in `sr-Latn`, wins over the language's usual one.
fn language_script(tag: &str) -> Script {
    let subtags: Vec<String> = tag.split(['-', '_']).map(str::to_ascii_lowercase).collect();
    if subtags.iter().skip(1).any(|subtag| subtag == "latn") {
        return Script::Latin;
    }
    if subtags.iter().skip(1).any(|subtag| subtag == "cyrl") {
        return Script::Cyrillic;
    }
    match subtags.first().map(String::as_str).unwrap_or_default() {
        "el" => Script::Greek,
        "be" | "bg" | "kk" | "ky" | "mk" | "mn" | "ru" | "sr" | "tg" | "tt" | "uk" => {
            Script::Cyrillic
        }
        "am" | "ar" | "bn" | "bo" | "fa" | "gu" | "he" | "hi" | "hy" | "ja" | "ka" | "km"
        | "kn" | "ko" | "lo" | "ml" | "mr" | "my" | "ne" | "pa" | "si" | "ta" | "te" | "th"
        | "ur" | "yi" | "zh" => Script::Other,
        _ => Script::Latin,
    }
}

/// A tag's language in small letters and its region in capitals, such as
/// `en` and `GB` for `en_GB` or `en-GB`. A script subtag or a variant is
/// left out.
pub fn parts(tag: &str) -> (String, Option<String>) {
    let mut subtags = tag.split(['-', '_']);
    let language = subtags.next().unwrap_or_default().to_ascii_lowercase();
    let region = subtags
        .find(|subtag| {
            (subtag.len() == 2 && subtag.chars().all(|c| c.is_ascii_alphabetic()))
                || (subtag.len() == 3 && subtag.chars().all(|c| c.is_ascii_digit()))
        })
        .map(str::to_ascii_uppercase);
    (language, region)
}

/// A language and region as a BCP 47 tag, such as `en-GB`.
pub fn tag(language: &str, region: Option<&str>) -> String {
    match region {
        Some(region) => format!("{language}-{region}"),
        None => language.to_owned(),
    }
}

/// The region a language is mostly written for, where it doesn't share
/// its code.
pub fn main_region(language: &str) -> String {
    match language {
        "en" => "US",
        "cs" => "CZ",
        "da" => "DK",
        "el" => "GR",
        "nb" | "nn" => "NO",
        "sv" => "SE",
        "uk" => "UA",
        _ => return language.to_ascii_uppercase(),
    }
    .to_owned()
}

/// Picks dictionaries for the languages you use, from `available`, by
/// their tags. For each language the best match is one for its region,
/// then one for no region, then one for its main region, then any. English
/// comes last if no language took it, since code and the agents' answers
/// are full of it. Returns the picks, best first, and the languages with no
/// dictionary, as tags. With nothing picked at all, English counts as
/// missing too.
pub fn choose(preferred: &[String], available: &[String]) -> (Vec<usize>, Vec<String>) {
    let parsed: Vec<(String, Option<String>)> = available.iter().map(|tag| parts(tag)).collect();
    let find = |language: &str, region: Option<&str>| {
        let exactly = |wanted: Option<&str>| {
            parsed
                .iter()
                .position(|(have, at)| have == language && at.as_deref() == wanted)
        };
        let main = main_region(language);
        region
            .and_then(|region| exactly(Some(region)))
            .or_else(|| exactly(None))
            .or_else(|| exactly(Some(main.as_str())))
            .or_else(|| parsed.iter().position(|(have, _)| have == language))
    };
    let mut chosen: Vec<usize> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    for wanted in preferred {
        let (language, region) = parts(wanted);
        if language.is_empty() {
            continue;
        }
        match find(&language, region.as_deref()) {
            Some(index) if !chosen.contains(&index) => chosen.push(index),
            Some(_) => {}
            None if !missing.iter().any(|tag| parts(tag).0 == language) => {
                missing.push(tag(&language, region.as_deref()));
            }
            None => {}
        }
    }
    if !chosen.iter().any(|&index| parsed[index].0 == "en") {
        match find("en", Some("US")) {
            Some(index) => chosen.push(index),
            None if chosen.is_empty() && !missing.iter().any(|tag| parts(tag).0 == "en") => {
                missing.push("en-US".to_owned());
            }
            None => {}
        }
    }
    (chosen, missing)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A language that knows a fixed list of words.
    struct Known {
        tag: &'static str,
        words: Vec<String>,
    }

    impl Known {
        fn new(tag: &'static str, words: &[&str]) -> Self {
            Self {
                tag,
                words: words.iter().map(|word| word.to_lowercase()).collect(),
            }
        }
    }

    impl Language for Known {
        fn tag(&self) -> &str {
            self.tag
        }

        fn rejects(&self, _sentence: &str, words: &[&Word]) -> Vec<bool> {
            words
                .iter()
                .map(|word| !self.words.contains(&word.text.to_lowercase()))
                .collect()
        }

        fn guesses(&self, word: &str) -> Vec<String> {
            (0..10)
                .map(|index| format!("{}:{word}{index}", self.tag))
                .collect()
        }

        fn learn(&mut self, word: &str) {
            self.words.push(word.to_lowercase());
        }
    }

    fn texts(sentence: &str) -> Vec<String> {
        words(sentence).into_iter().map(|word| word.text).collect()
    }

    #[test]
    fn words_skip_code_paths_names_and_acronyms() {
        assert_eq!(
            texts("Open main.rs in ~/src, then run `cargo` at example.com/x."),
            ["Open", "in", "then", "run", "at"]
        );
        assert_eq!(
            texts("The API on iPhone and MaxHQ uses snake_case v2 #tag @you 42"),
            ["The", "on", "and", "uses"]
        );
        assert_eq!(texts("A b I x e.g. U.S."), Vec::<String>::new());
    }

    #[test]
    fn words_keep_apostrophes_and_hyphens_inside() {
        assert_eq!(
            texts("'quoted' don’t well-known --verbose rock'n'roll -"),
            ["quoted", "don’t", "well-known", "verbose", "rock'n'roll"]
        );
        assert_eq!(
            texts("(**Bold** wrods, and [a lnik])"),
            ["Bold", "wrods", "and", "lnik"]
        );
    }

    #[test]
    fn word_ranges_count_utf16() {
        // JavaScript's "Ship 🚀 tommorow".indexOf("tommorow") is 8.
        let found = words("Ship 🚀 tommorow");
        assert_eq!(found[1].range, 8..16);
        let found = words("naïve café");
        assert_eq!(found[0].text, "naïve");
        assert_eq!(found[1].range, 6..10);
    }

    #[test]
    fn a_word_is_misspelled_only_when_every_language_rejects_it() {
        let speller = Speller::new(vec![
            Known::new("nl-NL", &["dit", "is", "een", "fout"]),
            Known::new("en-US", &["this", "is", "a", "the", "fix"]),
        ]);
        let found = speller.check("Dit is een fix. This is teh fix.");
        let words: Vec<_> = found
            .iter()
            .map(|found| (found.word.as_str(), found.language.as_deref()))
            .collect();
        assert_eq!(words, [("teh", Some("en-US"))]);
        // JavaScript's "Dit is een fix. This is teh fix.".indexOf("teh") is 24.
        assert_eq!((found[0].start, found[0].end), (24, 27));
    }

    #[test]
    fn a_dictionary_never_judges_a_script_it_cant_read() {
        let speller = Speller::new(vec![Known::new("en-US", &["hello"])]);
        assert!(speller.check("Привет мир. Γειά σου. 你好世界").is_empty());
        let speller = Speller::new(vec![
            Known::new("en-US", &["hello"]),
            Known::new("ru-RU", &["привет"]),
        ]);
        let found = speller.check("Hello привет мирр");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].word, "мирр");
        assert_eq!(found[0].language.as_deref(), Some("ru-RU"));
    }

    #[test]
    fn guesses_come_from_the_sentence_language_and_are_capped() {
        let mut speller = Speller::new(vec![
            Known::new("nl-NL", &[]),
            Known::new("en-US", &[]),
            Known::new("ru-RU", &[]),
        ]);
        let guesses = speller.guesses("teh", Some("en-US"));
        assert_eq!(guesses.len(), MAX_GUESSES);
        assert_eq!(guesses[0], "en-US:teh0");
        assert_eq!(speller.guesses("teh", None)[0], "nl-NL:teh0");
        assert_eq!(speller.guesses("мирр", Some("fr-FR"))[0], "ru-RU:мирр0");
        speller.learn("Maxhq");
        assert!(speller
            .check("Maxhq rocks")
            .iter()
            .all(|found| found.word != "Maxhq"));
    }

    #[test]
    fn ignored_words_stop_showing() {
        let speller = Speller::new(vec![Known::new("en-US", &["say", "now"])]);
        let word = "zqxwvignoredhere";
        assert_eq!(speller.check(&format!("Say {word} now."))[0].word, word);
        ignore(word);
        assert!(speller.check(&format!("Say {word} now.")).is_empty());
    }

    fn strings(tags: &[&str]) -> Vec<String> {
        tags.iter().map(|tag| (*tag).to_owned()).collect()
    }

    #[test]
    fn each_language_gets_its_closest_dictionary() {
        let available = strings(&["de_AT", "de_DE", "en_AU", "en_GB", "en_US", "nl", "pt_BR"]);
        let pick = |preferred: &[&str]| {
            let (chosen, missing) = choose(&strings(preferred), &available);
            let chosen: Vec<&str> = chosen
                .iter()
                .map(|&index| available[index].as_str())
                .collect();
            (chosen, missing)
        };
        assert_eq!(pick(&["en-GB"]), (vec!["en_GB"], vec![]));
        assert_eq!(pick(&["en"]), (vec!["en_US"], vec![]));
        assert_eq!(
            pick(&["de-CH", "nl-BE"]),
            (vec!["de_DE", "nl", "en_US"], vec![])
        );
        assert_eq!(pick(&["pt-PT"]), (vec!["pt_BR", "en_US"], vec![]));
        assert_eq!(
            pick(&["fr-FR", "fr-CA", "nl-NL", "en-AU"]),
            (vec!["nl", "en_AU"], vec!["fr-FR".to_owned()])
        );
    }

    #[test]
    fn english_is_missing_only_when_nothing_was_picked() {
        let (chosen, missing) = choose(&strings(&["nl-NL"]), &strings(&["nl"]));
        assert_eq!((chosen, missing), (vec![0], vec![]));
        let (chosen, missing) = choose(&strings(&["fr-FR"]), &strings(&[]));
        assert_eq!(chosen, Vec::<usize>::new());
        assert_eq!(missing, ["fr-FR", "en-US"]);
        let (_, missing) = choose(&strings(&[]), &strings(&[]));
        assert_eq!(missing, ["en-US"]);
    }

    #[test]
    fn tags_split_into_language_and_region() {
        assert_eq!(parts("en_US"), ("en".to_owned(), Some("US".to_owned())));
        assert_eq!(
            parts("sr-Latn-RS"),
            ("sr".to_owned(), Some("RS".to_owned()))
        );
        assert_eq!(parts("es-419"), ("es".to_owned(), Some("419".to_owned())));
        assert_eq!(
            parts("de_DE_frami"),
            ("de".to_owned(), Some("DE".to_owned()))
        );
        assert_eq!(parts("NL"), ("nl".to_owned(), None));
        assert_eq!(language_script("sr-Latn"), Script::Latin);
        assert_eq!(language_script("sr"), Script::Cyrillic);
        assert_eq!(language_script("el-GR"), Script::Greek);
        assert_eq!(language_script("nl"), Script::Latin);
    }
}
