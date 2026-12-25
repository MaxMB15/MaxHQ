// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Text in one short line, such as an agent's title.

/// The first line of `text` with something on it, cut to `max` characters,
/// or none when it's blank. An agent's title is its first message's.
pub fn first(text: &str, max: usize) -> Option<String> {
    let mut lines = text.lines().map(str::trim);
    lines
        .find(|line| !line.is_empty())
        .map(|line| cut(line, max))
}

/// `text` cut to `max` characters at a word's end, with an ellipsis when
/// it's cut.
pub fn cut(text: &str, max: usize) -> String {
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

    #[test]
    fn a_title_is_the_first_line_with_something_on_it() {
        let title = |text| first(text, 60);
        assert_eq!(
            title("\n  Fix the build  \nthen test").as_deref(),
            Some("Fix the build")
        );
        assert_eq!(title(" \n "), None);
    }

    #[test]
    fn a_long_line_ends_after_a_word_with_an_ellipsis() {
        let line = "Fix the build, then test";
        assert_eq!(cut(line, 24), line);
        assert_eq!(cut(line, 23), "Fix the build, then…");
        assert_eq!(cut(line, 15), "Fix the build…");
        // One long word has no better place.
        assert_eq!(cut(&"x".repeat(80), 60), format!("{}…", "x".repeat(59)));
    }
}
