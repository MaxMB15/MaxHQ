// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A reply in a line, for a notification: its first heading, or the first
//! sentence of its first paragraph, as plain text. A notification shows a
//! few dozen words at most, and Markdown's marks would show as they are,
//! so links keep their text, code keeps what's inside its backticks, and
//! emphasis loses its stars. Code blocks, tables and rules say nothing in
//! a line, so they're passed over.
//!
//! A heading of a single word, such as "Summary", says less than the
//! sentence under it, so that sentence wins when there is one.

/// The most characters a reply's line has, which fits a notification's
/// body on a Mac and on a phone's lock screen.
pub const LINE_CHARS: usize = 140;

/// What `reply` says in a line, at most `max` characters, or none when it
/// has no text to show.
pub fn reply_line(reply: &str, max: usize) -> Option<String> {
    let mut heading: Option<String> = None;
    for block in blocks(reply) {
        match block {
            Block::Heading(text) => {
                let text = plain(&text);
                if text.split_whitespace().nth(1).is_some() {
                    return Some(cut(&text, max));
                }
                if heading.is_none() && !text.is_empty() {
                    heading = Some(text);
                }
            }
            Block::Paragraph(text) => {
                let text = plain(&text);
                if !text.is_empty() {
                    return Some(cut(first_sentence(&text), max));
                }
            }
        }
    }
    heading.map(|text| cut(&text, max))
}

/// `text` as plain words on one line, at most `max` characters, for a
/// line an agent wrote itself, such as an update.
pub fn plain_line(text: &str, max: usize) -> String {
    cut(&plain(text), max)
}

/// A block of a reply that can say something in a line.
enum Block {
    Heading(String),
    Paragraph(String),
}

/// The headings and paragraphs of `text`, in order. A list item, a quote
/// and a paragraph count alike, their marks left off; a code block, a
/// table and a rule are passed over.
fn blocks(text: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut paragraph: Vec<&str> = Vec::new();
    let mut fence: Option<&str> = None;
    let flush = |paragraph: &mut Vec<&str>, blocks: &mut Vec<Block>| {
        if !paragraph.is_empty() {
            blocks.push(Block::Paragraph(paragraph.join(" ")));
            paragraph.clear();
        }
    };
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(open) = fence {
            if trimmed.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if let Some(mark) = ["```", "~~~"]
            .into_iter()
            .find(|mark| trimmed.starts_with(mark))
        {
            flush(&mut paragraph, &mut blocks);
            fence = Some(mark);
            continue;
        }
        if trimmed.is_empty() || is_rule(trimmed) || trimmed.starts_with('|') {
            flush(&mut paragraph, &mut blocks);
            continue;
        }
        if let Some(text) = heading_text(trimmed) {
            flush(&mut paragraph, &mut blocks);
            blocks.push(Block::Heading(text.to_owned()));
            continue;
        }
        let (text, starts) = unmarked(trimmed);
        // A list item or a quote starts a block of its own, as each item
        // says its own thing.
        if starts {
            flush(&mut paragraph, &mut blocks);
        }
        paragraph.push(text);
    }
    flush(&mut paragraph, &mut blocks);
    blocks
}

/// A heading's text, without its marks, for a line that's one.
fn heading_text(line: &str) -> Option<&str> {
    let hashes = line.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &line[hashes..];
    if !rest.is_empty() && !rest.starts_with(' ') {
        return None;
    }
    Some(rest.trim().trim_end_matches('#').trim())
}

/// Whether a line is a rule: three or more of one of `-`, `*` and `_`,
/// with spaces between at most.
fn is_rule(line: &str) -> bool {
    let marks: Vec<char> = line.chars().filter(|c| !c.is_whitespace()).collect();
    marks.len() >= 3
        && ['-', '*', '_']
            .into_iter()
            .any(|mark| marks.iter().all(|c| *c == mark))
}

/// A line without a list item's or a quote's marks, and whether it had
/// any.
fn unmarked(line: &str) -> (&str, bool) {
    let mut rest = line;
    let mut marked = false;
    while let Some(after) = rest.strip_prefix('>') {
        rest = after.trim_start();
        marked = true;
    }
    for bullet in ["- ", "* ", "+ "] {
        if let Some(after) = rest.strip_prefix(bullet) {
            rest = after.trim_start();
            marked = true;
            break;
        }
    }
    let digits = rest.chars().take_while(char::is_ascii_digit).count();
    if digits > 0
        && let Some(after) = rest[digits..]
            .strip_prefix(". ")
            .or_else(|| rest[digits..].strip_prefix(") "))
    {
        rest = after.trim_start();
        marked = true;
    }
    if let Some(after) = ["[ ] ", "[x] ", "[X] "]
        .into_iter()
        .find_map(|box_| rest.strip_prefix(box_))
    {
        rest = after.trim_start();
    }
    (rest, marked)
}

/// `text` without its inline Markdown, on one line: a link or a picture
/// as its text, code without its backticks, and no emphasis marks. An
/// underscore stays, since names such as `snake_case` hold them.
fn plain(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        let c = chars[at];
        // Code shows as it is, marks and all.
        if c == '`' {
            let ticks = chars[at..].iter().take_while(|c| **c == '`').count();
            let fence: String = "`".repeat(ticks);
            let rest: String = chars[at + ticks..].iter().collect();
            if let Some(end) = rest.find(&fence) {
                out.push_str(rest[..end].trim());
                at += ticks + rest[..end].chars().count() + ticks;
                continue;
            }
            at += ticks;
            continue;
        }
        if c == '!' && chars.get(at + 1) == Some(&'[') {
            at += 1;
            continue;
        }
        if c == '['
            && let Some((label, used)) = link(&chars[at..])
        {
            out.push_str(&label);
            at += used;
            continue;
        }
        if c == '*' {
            at += 1;
            continue;
        }
        if c == '~' && chars.get(at + 1) == Some(&'~') {
            at += 2;
            continue;
        }
        if c == '_' && chars.get(at + 1) == Some(&'_') {
            at += 2;
            continue;
        }
        out.push(if c.is_control() { ' ' } else { c });
        at += 1;
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// A link at the start of `chars`, `[label](target)` or `[label][ref]`:
/// its label and how many characters it took.
fn link(chars: &[char]) -> Option<(String, usize)> {
    let close = chars.iter().position(|c| *c == ']')?;
    let label: String = chars[1..close].iter().collect();
    let end = match chars.get(close + 1) {
        Some('(') => ')',
        Some('[') => ']',
        _ => return None,
    };
    let tail = chars[close + 2..].iter().position(|c| *c == end)?;
    Some((label, close + 2 + tail + 1))
}

/// The first sentence of `text`: up to the first `.`, `!` or `?` that a
/// space or the end follows. A full stop after a lone capital or a short
/// abbreviation, as in "e.g.", doesn't end one.
fn first_sentence(text: &str) -> &str {
    let chars: Vec<(usize, char)> = text.char_indices().collect();
    for (index, (at, c)) in chars.iter().enumerate() {
        if !matches!(c, '.' | '!' | '?') {
            continue;
        }
        let next = chars.get(index + 1).map(|(_, next)| *next);
        if next.is_some_and(|next| !next.is_whitespace()) {
            continue;
        }
        if *c == '.' && abbreviation(&text[..*at]) {
            continue;
        }
        return &text[..at + c.len_utf8()];
    }
    text
}

/// Whether the word before a full stop is one that doesn't end a
/// sentence, such as "e.g" or "vs".
fn abbreviation(before: &str) -> bool {
    let word = before
        .rsplit(char::is_whitespace)
        .next()
        .unwrap_or_default()
        .trim_start_matches(['(', '"', '\'']);
    let lower = word.to_lowercase();
    matches!(
        lower.as_str(),
        "e.g" | "i.e" | "vs" | "etc" | "cf" | "approx"
    ) || (word.chars().count() == 1 && word.chars().all(char::is_uppercase))
}

/// `text` cut to `max` characters at a word's end, with an ellipsis when
/// it's cut.
fn cut(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let kept: String = text.chars().take(max.saturating_sub(1)).collect();
    let at_word_end = text
        .chars()
        .nth(max.saturating_sub(1))
        .is_some_and(char::is_whitespace);
    let kept = match kept.rfind(char::is_whitespace) {
        Some(space) if !at_word_end && space > kept.len() / 2 => &kept[..space],
        _ => kept.as_str(),
    };
    format!("{}…", kept.trim_end_matches([' ', ',', ';', ':']))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(reply: &str) -> Option<String> {
        reply_line(reply, LINE_CHARS)
    }

    #[test]
    fn a_reply_reads_as_its_first_sentence() {
        assert_eq!(
            line("Fixed the login bug. The test passes now, and I pushed it.").as_deref(),
            Some("Fixed the login bug.")
        );
        assert_eq!(line("Done!  Next up").as_deref(), Some("Done!"));
        assert_eq!(
            line("Merged it into dev\nas 1a2b3c.").as_deref(),
            Some("Merged it into dev as 1a2b3c.")
        );
    }

    #[test]
    fn a_heading_reads_as_itself_unless_its_one_word() {
        assert_eq!(
            line("## Release v0.1.12 is out\n\nAll checks passed.").as_deref(),
            Some("Release v0.1.12 is out")
        );
        assert_eq!(
            line("# Summary\n\nThe CI run is green. Details below.").as_deref(),
            Some("The CI run is green.")
        );
        assert_eq!(
            line("## Summary\n\n```\nlog\n```").as_deref(),
            Some("Summary")
        );
    }

    #[test]
    fn markdown_marks_leave_their_words() {
        assert_eq!(
            line("**Pushed** the fix to [dev](https://example.com/x) in `crates/core/src/notify.rs`. More.")
                .as_deref(),
            Some("Pushed the fix to dev in crates/core/src/notify.rs.")
        );
        assert_eq!(
            line("- Renamed `snake_case_name`, e.g. the one in lib.rs, and moved on. Then x.")
                .as_deref(),
            Some("Renamed snake_case_name, e.g. the one in lib.rs, and moved on.")
        );
        assert_eq!(
            line("> Quoted ~~old~~ text").as_deref(),
            Some("Quoted old text")
        );
    }

    #[test]
    fn code_tables_and_rules_say_nothing() {
        assert_eq!(
            line("```sh\ngit -c protocol.ext.allow=never fetch\n```\n---\n| a | b |\n\nAll green.")
                .as_deref(),
            Some("All green.")
        );
        assert_eq!(line("```\nonly code\n```"), None);
        assert_eq!(line("   \n\n"), None);
    }

    #[test]
    fn a_long_line_is_cut_at_a_word() {
        let long = "word ".repeat(60);
        let cut = reply_line(&long, 20).unwrap();
        assert_eq!(cut, "word word word word…");
        assert!(cut.chars().count() <= 20);
    }

    #[test]
    fn an_agents_own_line_keeps_every_sentence() {
        assert_eq!(
            plain_line("iOS **passes**.\nAndroid next.", 140),
            "iOS passes. Android next."
        );
    }
}
