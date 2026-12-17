// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Search across many conversations: which text of a message counts, how a
//! query reads, how well a message matches, and the excerpt that shows the
//! match. Only what you wrote and what the agent answered counts, as their
//! rows show it, so a tool's output and an agent's reasoning don't.
//!
//! Matching ignores case and accents, the way the app's search boxes fold
//! a text. Find in one timeline keeps accents, since it counts the matches
//! the app paints.

use std::ops::Range;

use maxhq_protocol::conversations::{ExcerptSpan, Fit, Speaker};
use maxhq_protocol::timeline::{Delivery, ItemBody, TimelineItem};
use unicode_normalization::char::is_combining_mark;
use unicode_normalization::UnicodeNormalization;

use crate::mask::mask_text;
use crate::quote_span::Shown;

/// How many characters of a message an excerpt shows.
const EXCERPT: usize = 180;

/// How many of those go before the match.
const LEAD: usize = 48;

/// The most words of a query that count. More only narrow a search that's
/// already narrow.
const MAX_TERMS: usize = 16;

/// A message a search looks through, before [`shown`] reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Said<'a> {
    /// Who wrote it.
    pub by: Speaker,
    /// Its source.
    pub text: &'a str,
}

/// What an item says that a search looks through, or none for an item that
/// isn't a message. One still being written, one that waits in the queue
/// and one a sub-agent wrote inside its lead's timeline don't count.
pub fn said(item: &TimelineItem) -> Option<Said<'_>> {
    if item.parent.is_some() {
        return None;
    }
    let (by, text) = match &item.body {
        ItemBody::UserMessage { text, delivery, .. } => match delivery {
            Delivery::Queued | Delivery::Canceled => return None,
            Delivery::Sent | Delivery::Steer => (Speaker::User, text),
        },
        ItemBody::AssistantMessage {
            text,
            streaming: false,
        }
        | ItemBody::AgentAttachments { text, .. }
        | ItemBody::Plan { markdown: text, .. } => (Speaker::Agent, text),
        _ => return None,
    };
    (!text.trim().is_empty()).then_some(Said { by, text })
}

/// The text of a message as its row shows it, each run of whitespace one
/// space, with its secrets masked. The app masks a command's output before
/// an agent gets it, and a search's excerpts leave the conversation the
/// same way.
pub fn shown(said: Said<'_>) -> String {
    let shown = match said.by {
        Speaker::User => Shown::message(said.text),
        Speaker::Agent => Shown::markdown(said.text),
    };
    mask_text(shown.text()).into_owned()
}

/// A text without case or accents, and where each of its characters comes
/// from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Folded {
    /// The folded text.
    pub text: String,
    /// For each byte of it, the byte of the source its character starts at.
    /// Empty when the two line up byte for byte.
    from: Vec<u32>,
    /// The source's length in bytes.
    len: usize,
}

impl Folded {
    /// Folds `text`.
    pub fn of(text: &str) -> Self {
        if text.is_ascii() {
            return Self {
                text: text.to_ascii_lowercase(),
                from: Vec::new(),
                len: text.len(),
            };
        }
        let mut folded = String::with_capacity(text.len());
        let mut from = Vec::with_capacity(text.len());
        for (at, c) in text.char_indices() {
            fold_into(&mut folded, c);
            from.resize(folded.len(), u32::try_from(at).unwrap_or(u32::MAX));
        }
        Self {
            text: folded,
            from,
            len: text.len(),
        }
    }

    /// The bytes of the source that the folded bytes `range` come from.
    fn source(&self, range: &Range<usize>, source: &str) -> Range<usize> {
        if self.from.is_empty() {
            return range.clone();
        }
        let start = self
            .from
            .get(range.start)
            .map_or(self.len, |at| *at as usize);
        let last = self.from[range.end - 1] as usize;
        // The last character goes whole, with the accents written after it.
        let mut end = last;
        for (n, c) in source[last..].chars().enumerate() {
            if n > 0 && !is_combining_mark(c) {
                break;
            }
            end += c.len_utf8();
        }
        start..end
    }
}

/// Adds `c` to `folded` without its case or accents, which may be no
/// character or several.
fn fold_into(folded: &mut String, c: char) {
    if c.is_ascii() {
        return folded.push(c.to_ascii_lowercase());
    }
    let plain = std::iter::once(c)
        .nfkd()
        .filter(|part| !is_combining_mark(*part))
        .flat_map(char::to_lowercase);
    for part in plain {
        // A sigma at a word's end is the same letter.
        folded.push(if part == 'ς' { 'σ' } else { part });
    }
}

/// `text` without case or accents. A search does this to every message, so
/// the runs of plain ASCII, which most text is, go in whole.
pub fn fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.bytes().position(|byte| !byte.is_ascii()) {
        let (plain, other) = rest.split_at(at);
        folded.push_str(plain);
        let mut chars = other.chars();
        if let Some(c) = chars.next() {
            fold_into(&mut folded, c);
        }
        rest = chars.as_str();
    }
    folded.push_str(rest);
    folded.make_ascii_lowercase();
    folded
}

/// What to look for, folded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Query {
    /// The words and the phrases in quotes. A message matches with all of
    /// them.
    terms: Vec<String>,
    /// All of them in a row, as typed.
    row: String,
}

impl Query {
    /// Reads a query: words in any order, and phrases in straight or curly
    /// quotes or guillemets. A quote that isn't closed runs to the end, as
    /// when you're still typing it. None when there's nothing to look for.
    pub fn read(text: &str) -> Option<Self> {
        let is_quote = |c: char| matches!(c, '"' | '“' | '”' | '„' | '‟' | '«' | '»');
        let mut terms: Vec<String> = Vec::new();
        let mut add = |term: String| {
            if !term.is_empty() && terms.len() < MAX_TERMS && !terms.contains(&term) {
                terms.push(term);
            }
        };
        // What's between two quotes is every other part.
        for (n, part) in text.split(is_quote).enumerate() {
            let folded = fold(part);
            let words = folded.split_whitespace();
            if n % 2 == 1 {
                add(words.collect::<Vec<_>>().join(" "));
            } else {
                words.for_each(|word| add(word.to_owned()));
            }
        }
        let row = fold(text).replace(is_quote, " ");
        let row = row.split_whitespace().collect::<Vec<_>>().join(" ");
        (!terms.is_empty()).then_some(Self { terms, row })
    }

    /// The words and phrases to look for, folded.
    pub fn terms(&self) -> &[String] {
        &self.terms
    }

    /// How well `folded` matches, or none when it lacks a term.
    pub fn fit(&self, folded: &str) -> Option<Fit> {
        let mut fit = Fit::Words;
        for term in &self.terms {
            match place(folded, term)? {
                (_, true) => {}
                (_, false) => fit = Fit::Inside,
            }
        }
        // One word in a row is the word itself, whole.
        let in_a_row = match self.terms.as_slice() {
            [one] => whole(folded, one),
            _ => place(folded, &self.row).is_some_and(|(_, starts)| starts),
        };
        Some(if in_a_row { Fit::Phrase } else { fit })
    }

    /// The part of `text`, a message as it shows, that shows why it
    /// matches.
    pub fn excerpt(&self, text: &str) -> Option<Excerpt> {
        let folded = Folded::of(text);
        // The words in a row say most, then the first term's best place.
        let (at, len) = match place(&folded.text, &self.row) {
            Some((at, _)) => (at, self.row.len()),
            None => self
                .terms
                .iter()
                .filter_map(|term| Some((place(&folded.text, term)?.0, term.len())))
                .min()?,
        };
        let first = folded.source(&(at..at + len), text);
        let window = window(text, &first);
        let mut hits: Vec<Range<usize>> = vec![first.clone()];
        for term in &self.terms {
            let found = folded.text.match_indices(term.as_str());
            hits.extend(
                found
                    .map(|(at, _)| folded.source(&(at..at + term.len()), text))
                    .skip_while(|hit| hit.end <= window.start)
                    .take_while(|hit| hit.start < window.end),
            );
        }
        hits.sort_by_key(|hit| hit.start);
        let mut spans: Vec<ExcerptSpan> = Vec::new();
        let mut push = |piece: &str, hit: bool| {
            if piece.is_empty() {
                return;
            }
            match spans.last_mut() {
                Some(last) if last.hit == hit => last.text.push_str(piece),
                _ => spans.push(ExcerptSpan {
                    text: piece.to_owned(),
                    hit,
                }),
            }
        };
        if window.start > 0 {
            push("… ", false);
        }
        let mut done = window.start;
        for hit in hits {
            let (start, end) = (hit.start.max(done), hit.end.min(window.end));
            if start < end {
                push(&text[done..start], false);
                push(&text[start..end], true);
                done = end;
            }
        }
        push(&text[done..window.end], false);
        if window.end < text.len() {
            push(" …", false);
        }
        Some(Excerpt {
            spans,
            position: text[..first.start].encode_utf16().count() as u32,
            text: text[first].to_owned(),
        })
    }
}

/// The piece of a message a search shows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Excerpt {
    /// The piece, in runs that match and runs that don't.
    pub spans: Vec<ExcerptSpan>,
    /// The first match, as the message shows it.
    pub text: String,
    /// Where it starts in the message, in UTF-16 units.
    pub position: u32,
}

/// Whether a word starts at byte `at` of `text`.
fn starts_word(text: &str, at: usize) -> bool {
    !text[..at]
        .chars()
        .next_back()
        .is_some_and(char::is_alphanumeric)
}

/// Where `term` shows in `text` and whether a word starts there: the first
/// place one does, or else the first place.
fn place(text: &str, term: &str) -> Option<(usize, bool)> {
    let mut first = None;
    for (at, _) in text.match_indices(term) {
        if starts_word(text, at) {
            return Some((at, true));
        }
        first.get_or_insert(at);
    }
    first.map(|at| (at, false))
}

/// Whether `text` has `word` with no letter on either side.
fn whole(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(at, _)| {
        starts_word(text, at)
            && !text[at + word.len()..]
                .chars()
                .next()
                .is_some_and(char::is_alphanumeric)
    })
}

/// The bytes of `text` an excerpt shows around `hit`: a little before it
/// and more after it, cut between words where there's a space near.
fn window(text: &str, hit: &Range<usize>) -> Range<usize> {
    let back = |at: usize, count: usize| {
        (text[..at].char_indices().rev().take(count).last()).map_or(at, |(at, _)| at)
    };
    let on = |at: usize, count: usize| {
        (text[at..].char_indices().nth(count)).map_or(text.len(), |(more, _)| at + more)
    };
    let mut start = back(hit.start, LEAD);
    if start > 0
        && let Some(space) = text[start..hit.start].find(' ')
    {
        start += space + 1;
    }
    let mut end = on(start, EXCERPT).max(hit.end.min(on(hit.start, EXCERPT)));
    // Near the end, the room left goes before the hit.
    if end == text.len() {
        start = start.min(back(end, EXCERPT));
        if start > 0
            && let Some(space) = text[start..hit.start].find(' ')
        {
            start += space + 1;
        }
    } else if let Some(space) = text[hit.end.min(end)..end].rfind(' ') {
        end = hit.end.min(end) + space;
    }
    start..end
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::ids::AgentId;
    use maxhq_protocol::timeline::{ItemId, ItemStatus};

    use super::*;

    fn query(text: &str) -> Query {
        Query::read(text).unwrap()
    }

    fn fit(text: &str, asked: &str) -> Option<Fit> {
        query(asked).fit(&fold(text))
    }

    /// An excerpt with its hits in brackets.
    fn excerpt(text: &str, asked: &str) -> String {
        let found = query(asked).excerpt(text).unwrap();
        (found.spans.iter())
            .map(|span| match span.hit {
                true => format!("[{}]", span.text),
                false => span.text.clone(),
            })
            .collect()
    }

    fn item(body: ItemBody) -> TimelineItem {
        TimelineItem {
            id: ItemId("i".into()),
            agent: AgentId::derive("a"),
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: None,
            completed_at: None,
            body,
        }
    }

    fn reply(text: &str, streaming: bool) -> ItemBody {
        ItemBody::AssistantMessage {
            text: text.into(),
            streaming,
        }
    }

    fn sent(text: &str, delivery: Delivery) -> ItemBody {
        ItemBody::UserMessage {
            text: text.into(),
            attachments: Vec::new(),
            refs: Vec::new(),
            delivery,
        }
    }

    #[test]
    fn both_folds_read_a_text_the_same() {
        for text in [
            "",
            "Plain ASCII",
            "É",
            "a É b ﬁ İ ΟΔΟΣ 登录 👍 z",
            "re\u{301}sume\u{301}",
        ] {
            assert_eq!(fold(text), Folded::of(text).text, "{text}");
        }
    }

    #[test]
    fn only_what_you_wrote_and_what_the_agent_answered_counts() {
        let by = |body: ItemBody| said(&item(body)).map(|said| said.by);
        assert_eq!(by(sent("hi", Delivery::Sent)), Some(Speaker::User));
        assert_eq!(by(sent("hi", Delivery::Steer)), Some(Speaker::User));
        assert_eq!(by(sent("hi", Delivery::Queued)), None);
        assert_eq!(by(sent("hi", Delivery::Canceled)), None);
        assert_eq!(by(reply("hi", false)), Some(Speaker::Agent));
        assert_eq!(by(reply("hi", true)), None);
        assert_eq!(by(reply(" \n", false)), None);
        let thinking = ItemBody::Reasoning {
            text: "hmm".into(),
            streaming: false,
        };
        assert_eq!(by(thinking), None);
        let command = ItemBody::Command {
            command: "cargo test".into(),
            cwd: None,
            exit_code: Some(0),
            output: "ok".into(),
            output_truncated: false,
            background: false,
        };
        assert_eq!(by(command), None);
        let mut nested = item(reply("a sub-agent's words", false));
        nested.parent = Some(ItemId("call".into()));
        assert_eq!(said(&nested), None);
    }

    #[test]
    fn a_message_shows_its_markdown_as_text_with_secrets_masked() {
        let text = |by, text| shown(Said { by, text });
        assert_eq!(
            text(Speaker::Agent, "Fixed **the login**\n\n- in `auth.rs`"),
            "Fixed the login in auth.rs"
        );
        let secret = format!("run GH_TOKEN=ghp_{} gh pr list", "a1B2".repeat(9));
        let masked = text(Speaker::User, &secret);
        assert!(!masked.contains("ghp_a1B2"), "{masked}");
        assert!(masked.contains("gh pr list"), "{masked}");
    }

    #[test]
    fn a_query_reads_words_and_phrases() {
        let terms = |text: &str| Query::read(text).map(|query| query.terms);
        assert_eq!(terms("  "), None);
        assert_eq!(terms("\"\""), None);
        assert_eq!(
            terms("Login café"),
            Some(vec!["login".into(), "cafe".into()])
        );
        assert_eq!(
            terms("the \"Fix  the\" login"),
            Some(vec!["the".into(), "fix the".into(), "login".into()])
        );
        assert_eq!(terms("“fix the”"), Some(vec!["fix the".into()]));
        // Still typing the phrase.
        assert_eq!(terms("a \"fix th"), Some(vec!["a".into(), "fix th".into()]));
        assert_eq!(terms("login LOGIN"), Some(vec!["login".into()]));
    }

    #[test]
    fn words_match_in_any_order_without_case_or_accents() {
        assert_eq!(
            fit("Fixed the Login cache", "login fixed"),
            Some(Fit::Words)
        );
        assert_eq!(fit("Fixed the Login cache", "login cookie"), None);
        assert_eq!(fit("Le RÉSUMÉ est prêt", "resume pret"), Some(Fit::Words));
        assert_eq!(fit("re\u{301}sume\u{301}", "résumé"), Some(Fit::Phrase));
        assert_eq!(fit("ΟΔΟΣ", "οδος"), Some(Fit::Phrase));
    }

    #[test]
    fn a_phrase_matches_only_in_a_row() {
        assert_eq!(fit("the fix for the login", "\"fix the\""), None);
        assert_eq!(fit("Fix the login", "\"fix the\""), Some(Fit::Phrase));
    }

    #[test]
    fn the_closer_a_match_the_better_it_fits() {
        assert_eq!(fit("the login page", "login"), Some(Fit::Phrase));
        assert_eq!(fit("the logins page", "login"), Some(Fit::Words));
        assert_eq!(fit("my_login page", "login"), Some(Fit::Phrase));
        assert_eq!(fit("the relogin page", "login"), Some(Fit::Inside));
        assert_eq!(fit("the login page", "login pa"), Some(Fit::Phrase));
        assert_eq!(fit("page for a login", "login pa"), Some(Fit::Words));
        assert!(Fit::Phrase > Fit::Words && Fit::Words > Fit::Inside);
    }

    #[test]
    fn an_excerpt_marks_what_matched() {
        assert_eq!(
            excerpt("Fixed the login cache.", "cache login"),
            "Fixed the [login] [cache]."
        );
        assert_eq!(excerpt("Le Résumé est là", "resume"), "Le [Résumé] est là");
        assert_eq!(
            excerpt("cafe\u{301} au lait", "cafe"),
            "[cafe\u{301}] au lait"
        );
        assert_eq!(excerpt("ﬁx it", "fix"), "[ﬁx] it");
    }

    #[test]
    fn an_excerpt_cuts_a_long_message_between_words_around_the_match() {
        let text = format!("{}needle {}", "before ".repeat(60), "after ".repeat(60));
        let found = excerpt(&text, "needle");
        assert!(found.starts_with("… before "), "{found}");
        assert!(found.contains(" [needle] after "), "{found}");
        assert!(found.ends_with("after …"), "{found}");
        assert!(found.chars().count() < EXCERPT + 10, "{found}");
        // Near the end, the excerpt fills up from the front.
        let found = excerpt(&format!("{}needle", "before ".repeat(60)), "needle");
        assert!(found.ends_with("before [needle]"), "{found}");
        assert!(found.chars().count() > EXCERPT / 2, "{found}");
        // One word with no space to cut at.
        let found = excerpt(&"é".repeat(900), "e");
        assert!(found.chars().count() < EXCERPT + 10, "{found}");
    }

    #[test]
    fn an_excerpt_says_where_its_first_match_is() {
        let found = query("login").excerpt("👍 the Login page").unwrap();
        assert_eq!((found.text.as_str(), found.position), ("Login", 7));
        // The words in a row win over an earlier word alone.
        let found = query("the login").excerpt("the page, the login").unwrap();
        assert_eq!((found.text.as_str(), found.position), ("the login", 10));
    }
}
