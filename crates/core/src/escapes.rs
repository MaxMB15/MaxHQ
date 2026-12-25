// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

//! Taking terminal escape codes, such as colors, out of text, ported from
//! MIT-licensed code, see THIRD_PARTY_NOTICES.

/// Removes terminal escape codes, such as colors, from text.
/// It follows the pattern Node's `util.stripVTControlCharacters` uses.
pub fn strip_vt(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut stripped = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        if matches!(chars[i], '\u{1b}' | '\u{9b}')
            && let Some(end) = escape_end(&chars, i + 1)
        {
            i = end;
            continue;
        }
        stripped.push(chars[i]);
        i += 1;
    }
    stripped
}

/// Where the escape code whose body starts at `start` ends, if it is one.
fn escape_end(chars: &[char], start: usize) -> Option<usize> {
    let prefix = chars[start..]
        .iter()
        .take_while(|c| matches!(c, '[' | ']' | '(' | ')' | '#' | ';' | '?'))
        .count();
    (0..=prefix)
        .rev()
        .find_map(|len| string_end(chars, start + len).or_else(|| control_end(chars, start + len)))
}

/// Where an escape string, such as a window title, that starts at `at`
/// ends with its terminator.
fn string_end(chars: &[char], at: usize) -> Option<usize> {
    let param = |c: &char| {
        c.is_ascii_alphanumeric()
            || matches!(
                c,
                '-' | '/' | '#' | '&' | '.' | ':' | '=' | '?' | '%' | '@' | '~' | '_'
            )
    };
    let terminator = |at: usize| match chars.get(at) {
        Some('\u{7}' | '\u{9c}') => Some(at + 1),
        Some('\u{1b}') if chars.get(at + 1) == Some(&'\\') => Some(at + 2),
        _ => None,
    };
    let mut end = at;
    while chars.get(end) == Some(&';') && chars.get(end + 1).is_some_and(param) {
        end += 1;
        end += chars[end..].iter().take_while(|c| param(c)).count();
    }
    if let Some(end) = terminator(end) {
        return Some(end);
    }
    let word = chars[at.min(chars.len())..]
        .iter()
        .take_while(|c| c.is_ascii_alphanumeric())
        .count();
    if word == 0 {
        return None;
    }
    let mut end = at + word;
    while chars.get(end) == Some(&';') {
        end += 1;
        end += chars[end..].iter().take_while(|c| param(c)).count();
    }
    terminator(end)
}

/// Where a control sequence, such as a color, that starts at `at` ends:
/// up to four digit groups split by semicolons, then a final character.
fn control_end(chars: &[char], at: usize) -> Option<usize> {
    let last = |at: usize| {
        chars.get(at).is_some_and(|c| {
            c.is_ascii_digit()
                || matches!(c, 'A'..='P' | 'R'..='T' | 'Z' | 'c' | 'f'..='n' | 'q'..='u' | 'y')
                || matches!(c, '=' | '>' | '<' | '~')
        })
    };
    let digits = |from: usize| {
        chars[from.min(chars.len())..]
            .iter()
            .take(4)
            .take_while(|c| c.is_ascii_digit())
            .count()
    };
    let first = digits(at);
    if first == 0 {
        return last(at).then_some(at + 1);
    }
    let mut groups = vec![(at, first)];
    let mut end = at + first;
    while chars.get(end) == Some(&';') {
        let count = digits(end + 1);
        groups.push((end + 1, count));
        end += 1 + count;
    }
    if last(end) {
        return Some(end + 1);
    }
    // Backtracking gives the last digit of the deepest group that can spare
    // one to the final character.
    for (index, (start, count)) in groups.into_iter().enumerate().rev() {
        if count > usize::from(index == 0) {
            return Some(start + count);
        }
    }
    Some(at + 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_terminal_codes() {
        let cases = [
            ("\u{1b}[32mgreen\u{1b}[0m", "green"),
            ("\u{1b}[1;31mbold\u{1b}[m", "bold"),
            ("\u{1b}]0;title\u{7}after", "after"),
            (
                "\u{1b}]8;;https://example.com\u{1b}\\link\u{1b}]8;;\u{1b}\\",
                "link",
            ),
            ("\u{9b}2Jclear", "clear"),
            ("\u{1b}[12345rest", "rest"),
            ("\u{1b}[1;2;x", ";x"),
            ("keep \u{1b} alone", "keep \u{1b} alone"),
        ];
        for (line, stripped) in cases {
            assert_eq!(strip_vt(line), stripped, "{line:?}");
        }
    }
}
