// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: finding the PRs
// a command output created, rewritten without regular expressions and for GitHub's and GitLab's own CLIs: a shell
// wrapper is unwrapped, heredoc bodies, quoted text and comments don't run,
// a command that lists PRs voids the output, a number the other commands
// name existed before, and more URLs than create commands take none.

//! The PRs a shell command opened, read from the command and its output,
//! so linking one costs no call to its forge. GitLab's merge requests
//! count as PRs, opened with `glab mr create`.

use maxhq_protocol::pulls::PullKey;

/// The PRs `command` opened, going by `output`: the PR URLs on lines of
/// their own, when the command runs `gh pr create` or `glab mr create`. A
/// PR the command also names, as `gh pr view 12` or `glab mr view !12`
/// do, was there before it ran.
pub fn created_by(command: &str, output: &str) -> Vec<PullKey> {
    if !command.contains("gh") && !command.contains("glab") {
        return Vec::new();
    }
    let script = unwrap_shell(command);
    let code = code_of(&script);
    let creates = creates_in(&code);
    if creates == 0 {
        return Vec::new();
    }
    let others: Vec<&str> = split_code(&code)
        .filter(|part| creates_in(part) == 0)
        .collect();
    if others.iter().any(|part| lists_pulls(part)) {
        return Vec::new();
    }
    let other_script: Vec<&str> = split_script(&script)
        .into_iter()
        .filter(|segment| creates_in(&code_of(segment)) == 0)
        .collect();
    let mut created: Vec<PullKey> = Vec::new();
    for line in output.lines() {
        let Some(key) = pull_url(line.trim_matches([' ', '\t'])) else {
            continue;
        };
        if other_script.iter().any(|text| names(text, key.number)) || created.contains(&key) {
            continue;
        }
        created.push(key);
    }
    if created.len() > creates {
        return Vec::new();
    }
    created
}

/// Whether `command` may have changed a PR on its forge: it runs `git
/// push`, `gh pr merge`, `gh pr close`, `glab mr merge` or `glab mr
/// close`, so the watcher reads its repository now rather than at its next
/// turn.
pub fn changes_pulls(command: &str) -> bool {
    if !command.contains("git") && !command.contains("gh") && !command.contains("glab") {
        return false;
    }
    commands(&code_of(&unwrap_shell(command)))
        .iter()
        .any(|words| match words.as_slice() {
            ["git", "push", ..] => true,
            ["gh", "pr", verb, ..] | ["glab", "mr", verb, ..] => {
                matches!(*verb, "merge" | "close")
            }
            _ => false,
        })
}

/// Whether a command runs `git commit` or another git command that makes
/// a commit, whether one of those only rewrites the last commit, and
/// whether it runs `git push`. Like [`created_by`] it reads the command's
/// own words, so a message or a comment that names git counts for nothing.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct GitRuns {
    /// It makes a commit.
    pub commits: bool,
    /// It rewrites the last commit.
    pub amends: bool,
    /// It pushes.
    pub pushes: bool,
}

/// What `command` does with git.
pub fn git_runs(command: &str) -> GitRuns {
    let mut runs = GitRuns::default();
    if !command.contains("git") {
        return runs;
    }
    for words in commands(&code_of(&unwrap_shell(command))) {
        let ["git", words @ ..] = words.as_slice() else {
            continue;
        };
        let mut words = words.iter();
        // Options before the verb, `-C` and `-c` with a word of their own.
        let verb = loop {
            match words.next() {
                Some(&("-C" | "-c")) => {
                    words.next();
                }
                Some(option) if option.starts_with('-') => {}
                verb => break verb.copied(),
            }
        };
        match verb {
            Some("commit") => {
                runs.commits = true;
                runs.amends |= words.any(|word| *word == "--amend");
            }
            Some("cherry-pick" | "revert" | "am") => runs.commits = true,
            Some("push") => runs.pushes |= !words.any(|word| matches!(*word, "--dry-run" | "-n")),
            _ => {}
        }
    }
    runs
}

/// The script a command runs, out of a `sh -c` wrapper such as Codex's
/// `/bin/zsh -lc '...'`, or a PowerShell or cmd one on Windows. The
/// wrapper's argument may be quoted in pieces.
fn unwrap_shell(command: &str) -> String {
    if let Some(script) = crate::shell::windows_script(command) {
        return script;
    }
    let trimmed = command.trim_start();
    let Some((shell, rest)) = trimmed.split_once(char::is_whitespace) else {
        return command.to_owned();
    };
    let shell = shell.rsplit(['/', '\\']).next().unwrap_or(shell);
    let shell = shell.strip_suffix(".exe").unwrap_or(shell);
    let rest = rest.trim_start();
    let Some((flag, wrapped)) = rest.split_once(char::is_whitespace) else {
        return command.to_owned();
    };
    let wrapped = wrapped.trim_start();
    let is_shell = matches!(shell, "sh" | "bash" | "zsh" | "dash" | "ksh");
    if !is_shell || !matches!(flag, "-c" | "-lc") || !wrapped.starts_with(['"', '\'']) {
        return command.to_owned();
    }
    let mut script = String::new();
    let mut chars = wrapped.chars();
    while let Some(c) = chars.next() {
        match c {
            '\'' => script.extend(chars.by_ref().take_while(|c| *c != '\'')),
            '"' => {
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => match chars.next() {
                            Some(next @ ('"' | '\\' | '$' | '`')) => script.push(next),
                            Some(next) => {
                                script.push('\\');
                                script.push(next);
                            }
                            None => script.push('\\'),
                        },
                        c => script.push(c),
                    }
                }
            }
            '\\' => script.extend(chars.next()),
            c if c.is_whitespace() => {}
            c => script.push(c),
        }
    }
    script
}

/// The commands a script runs, without the text it carries: heredoc
/// bodies become `<<`, quoted text `''`, and comments go.
fn code_of(script: &str) -> String {
    let script = without_heredocs(script);
    let mut code = String::with_capacity(script.len());
    let mut chars = script.chars().peekable();
    let mut word_start = true;
    while let Some(c) = chars.next() {
        match c {
            '\'' => {
                chars.by_ref().find(|c| *c == '\'');
                code.push_str("''");
            }
            '"' => {
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => {
                            chars.next();
                        }
                        _ => {}
                    }
                }
                code.push_str("''");
            }
            '#' if word_start => while chars.next_if(|c| *c != '\n').is_some() {},
            c => code.push(c),
        }
        word_start = code
            .chars()
            .next_back()
            .is_none_or(|c| c.is_whitespace() || ";&|(".contains(c));
    }
    code
}

/// A script with each heredoc's body cut down to `<<`.
fn without_heredocs(script: &str) -> String {
    let mut out = String::with_capacity(script.len());
    let mut rest = script;
    while let Some(at) = rest.find("<<") {
        out.push_str(&rest[..at]);
        let after = &rest[at + 2..];
        if let Some(string) = after.strip_prefix('<') {
            // A here-string, `<<<`, carries no body.
            out.push_str("<<<");
            rest = string;
            continue;
        }
        let spec = after.strip_prefix('-').unwrap_or(after);
        let spec = spec.trim_start_matches([' ', '\t']);
        let (quote, spec) = match spec.chars().next() {
            Some(q @ ('\'' | '"')) => (Some(q), &spec[1..]),
            _ => (None, spec),
        };
        let word_len = spec
            .find(|c: char| !(c.is_alphanumeric() || c == '_'))
            .unwrap_or(spec.len());
        let word = &spec[..word_len];
        let closes = quote.is_none_or(|q| spec[word_len..].starts_with(q));
        if word.is_empty() || !closes {
            out.push_str("<<");
            rest = after;
            continue;
        }
        out.push_str("<<");
        // The body runs from the next line to a line holding only the
        // word, or to the end.
        rest = "";
        let Some(newline) = after.find('\n') else {
            break;
        };
        let mut at = newline + 1;
        while at < after.len() {
            let end = after[at..].find('\n').map_or(after.len(), |n| at + n);
            if after[at..end].trim_matches([' ', '\t']) == word {
                rest = &after[end..];
                break;
            }
            at = end + 1;
        }
    }
    out.push_str(rest);
    out
}

/// Code split where commands end. Quoted text is already gone from code,
/// so no separator hides in it.
fn split_code(code: &str) -> impl Iterator<Item = &str> {
    code.split(['\n', ';', '&', '|'])
}

/// A script split where commands end, outside quotes.
fn split_script(script: &str) -> Vec<&str> {
    let mut segments = Vec::new();
    let mut start = 0;
    let mut quote = None;
    let mut escaped = false;
    for (at, c) in script.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match (quote, c) {
            (Some('"'), '\\') | (None, '\\') => escaped = true,
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '\'' | '"') => quote = Some(c),
            (None, ';' | '&' | '|' | '\n') => {
                segments.push(&script[start..at]);
                start = at + 1;
            }
            (None, _) => {}
        }
    }
    segments.push(&script[start..]);
    segments
}

/// The commands in one stretch of code, each as its words. A command
/// starts after a separator, an opening bracket or backtick, or `do`,
/// `then` and `else`, past `NAME=value` and wrappers like `timeout 60`.
fn commands(code: &str) -> Vec<Vec<&str>> {
    let mut commands = Vec::new();
    for part in split_code(code).flat_map(|part| part.split(['(', '{', '`'])) {
        let mut words = part.split_whitespace().peekable();
        while let Some(word) = words.peek() {
            let assignment = word.split_once('=').is_some_and(|(name, _)| {
                !name.is_empty() && name.chars().all(|c| c.is_alphanumeric() || c == '_')
            });
            match *word {
                "do" | "then" | "else" | "env" | "time" | "nohup" => {}
                "timeout" => {
                    words.next();
                }
                _ if assignment => {}
                _ => break,
            }
            words.next();
        }
        commands.push(words.collect());
    }
    commands
}

/// How many `gh pr create` and `glab mr create` commands some code runs.
/// The subcommand must end its word: `gh pr create#x` runs another one.
fn creates_in(code: &str) -> usize {
    commands(code)
        .iter()
        .filter(|words| match words.as_slice() {
            ["gh", "pr", create, ..] | ["glab", "mr", create, ..] => create
                .strip_prefix("create")
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(')')),
            _ => false,
        })
        .count()
}

/// Whether code runs a command that prints other PRs' URLs, so output
/// beside it proves nothing.
fn lists_pulls(code: &str) -> bool {
    let words: Vec<&str> = code
        .split(|c: char| c.is_whitespace() || "(){}`".contains(c))
        .filter(|word| !word.is_empty())
        .collect();
    words.windows(2).enumerate().any(|(at, pair)| match pair {
        ["gh" | "glab", "api"] => true,
        ["gh", "pr"] | ["glab", "mr"] => {
            matches!(words.get(at + 2), Some(&("list" | "status")))
        }
        ["gh", "search"] => words.get(at + 2) == Some(&"prs"),
        _ => false,
    })
}

/// The PR a line's URL names, as `https://github.com/owner/repo/pull/12`
/// or `https://gitlab.com/group/repo/-/merge_requests/12`.
fn pull_url(line: &str) -> Option<PullKey> {
    let (repo, number) = crate::forge::pull_link(line)?;
    Some(super::key_in(&repo, number))
}

/// Whether `text` names PR `number` as a word of its own, as `#12`, `!12`,
/// `/pull/12` or `view 12` do.
fn names(text: &str, number: u64) -> bool {
    let number = number.to_string();
    text.match_indices(&number).any(|(at, _)| {
        let before = text[..at].chars().next_back();
        let after = text[at + number.len()..].chars().next();
        before.is_none_or(|c| c.is_whitespace() || "#!/=(\"'".contains(c))
            && after.is_none_or(|c| c.is_whitespace() || ");&|/\"'".contains(c))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://github.com/Owner/Repo/pull/12";

    fn numbers(command: &str, output: &str) -> Vec<u64> {
        created_by(command, output)
            .into_iter()
            .map(|key| key.number)
            .collect()
    }

    #[test]
    fn a_create_command_links_the_url_it_printed() {
        let output = format!("Creating pull request\n{URL}\n");
        assert_eq!(
            created_by("gh pr create --fill", &output),
            [crate::pulls::key("owner/repo", 12)]
        );
    }

    #[test]
    fn what_counts_as_a_create() {
        let output = format!("{URL}\n");
        let cases: &[(&str, &[u64])] = &[
            ("git push -u origin HEAD && gh pr create --fill", &[12]),
            ("GH_TOKEN=x timeout 60 gh pr create -t t", &[12]),
            ("cd repo; if true; then gh pr create; fi", &[12]),
            ("url=$(gh pr create --fill)", &[12]),
            ("/bin/zsh -lc 'gh pr create --title \"Fix it\"'", &[12]),
            ("bash -c \"gh pr create\"", &[12]),
            // Text that only mentions the command doesn't run it.
            ("echo \"gh pr create\"", &[]),
            ("echo hi # gh pr create", &[]),
            ("gh pr create#x", &[]),
            ("gh pr view 12", &[]),
            // A command that lists PRs voids the output.
            ("gh pr create --fill && gh pr list", &[]),
            ("gh pr create; gh api repos/owner/repo/pulls", &[]),
            // The other commands name it, so it was there before.
            ("gh pr create || gh pr view 12", &[]),
            (
                "gh pr create; printf 'https://github.com/owner/repo/pull/12'",
                &[],
            ),
            ("gh pr create; echo 123", &[12]),
        ];
        for (command, want) in cases {
            assert_eq!(numbers(command, &output), *want, "{command}");
        }
    }

    #[test]
    fn a_heredoc_body_is_text() {
        let command = "cat <<'EOF' > notes\ngh pr create\nEOF\necho done";
        assert!(numbers(command, URL).is_empty());
        let command = "gh pr create --body-file - <<EOF\nFixes the build\nEOF";
        assert_eq!(numbers(command, URL), [12]);
    }

    #[test]
    fn only_github_pr_urls_on_lines_of_their_own_count() {
        let output = "see https://github.com/owner/repo/pull/3\n\
                      https://example.com/owner/repo/pull/4\n\
                      https://github.com/owner/repo/issues/5\n\
                      \thttps://github.com/owner/repo/pull/6/files \n\
                      https://github.com/owner/repo/pull/0\n";
        assert_eq!(numbers("gh pr create", output), [6]);
    }

    #[test]
    fn more_urls_than_creates_take_none() {
        let output = "https://github.com/owner/repo/pull/1\nhttps://github.com/owner/repo/pull/2\n";
        assert!(numbers("gh pr create", output).is_empty());
        assert_eq!(
            numbers("gh pr create -B a && gh pr create -B b", output),
            [1, 2]
        );
        let twice = "https://github.com/owner/repo/pull/1\nhttps://github.com/owner/repo/pull/1\n";
        assert_eq!(numbers("gh pr create", twice), [1]);
    }

    #[test]
    fn a_powershell_or_cmd_wrapper_is_unwrapped() {
        let output = "https://github.com/owner/repo/pull/7\n";
        for command in [
            "pwsh.exe -NoProfile -Command 'gh pr create --fill'",
            r#"C:\Windows\System32\cmd.exe /c "gh pr create --fill""#,
        ] {
            assert_eq!(numbers(command, output), [7], "{command}");
        }
        assert!(numbers("pwsh.exe -Command 'echo \"gh pr create\"'", output).is_empty());
    }

    #[test]
    fn a_push_merge_or_close_changes_prs() {
        for command in [
            "git push -u origin fix",
            "/bin/zsh -lc 'cargo test && git push'",
            "gh pr merge 12 --squash",
            "gh pr close 12",
            r"'C:\Program Files\PowerShell\7\pwsh.exe' -NoProfile -Command 'cargo test; git push'",
            r#"C:\Windows\system32\cmd.exe /d /s /c "git push origin fix""#,
            r"C:\Git\bin\bash.exe -lc 'git push'",
        ] {
            assert!(changes_pulls(command), "{command}");
        }
        for command in [
            "git status",
            "echo 'git push'",
            "gh pr view 12",
            "# git push",
            "glab mr view 12",
        ] {
            assert!(!changes_pulls(command), "{command}");
        }
        assert!(changes_pulls("glab mr merge 12 --squash"));
        assert!(changes_pulls("glab mr close !12"));
    }

    #[test]
    fn a_glab_create_links_the_merge_request_it_printed() {
        let output = "Creating merge request for fix into main in group/sub/app\n\n\
                      !12 Fix the build (fix)\n \
                      https://gitlab.com/group/sub/app/-/merge_requests/12\n";
        let created = created_by("glab mr create --fill --yes", output);
        let repo = crate::forge::RepoRef::parse("gitlab.com/group/sub/app").unwrap();
        assert_eq!(created, [crate::pulls::key_in(&repo, 12)]);
        let cases: &[(&str, &[u64])] = &[
            ("git push -u origin HEAD && glab mr create --fill", &[12]),
            ("echo \"glab mr create\"", &[]),
            ("glab mr create --fill && glab mr list", &[]),
            ("glab mr create; glab api projects/1/merge_requests", &[]),
            ("glab mr create || glab mr view !12", &[]),
        ];
        for (command, want) in cases {
            assert_eq!(numbers(command, output), *want, "{command}");
        }
        let unknown = "https://code.unknown.test/group/app/-/merge_requests/3\n";
        assert!(numbers("glab mr create", unknown).is_empty());
    }
}
