// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent's own git worktree on your computer, since
//! [`crate::message::WORKTREES_SINCE`], so two agents in one repository
//! don't share a checkout. A container's agents have had one each all
//! along, through [`crate::message::AgentSpec::branch`].
//!
//! `git worktree add` writes a checkout's files outside the agent's
//! sandbox, and a repository's own git config can name programs git runs
//! as it writes them. An agent can write that config, so `maxd` runs none
//! of them until you've seen what they are: a start answers
//! [`crate::message::ActionOutcome::WorktreeNeedsTrust`], and asking again
//! with its token goes on.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The folder a device keeps its worktrees in, unless you pick another.
pub const DEFAULT_WORKTREES_FOLDER: &str = "~/.maxhq/worktrees";

/// The ignored files a new worktree gets, unless you pick others.
pub const DEFAULT_COPIED: [&str; 4] = [".env", ".env.*", ".envrc", ".dev.vars"];

/// The most patterns [`ProjectWorktrees::copy`] holds.
pub const MAX_COPY_PATTERNS: usize = 50;

/// The most bytes of one of its patterns.
pub const MAX_COPY_PATTERN_LEN: usize = 200;

/// The most bytes of [`ProjectWorktrees::setup`].
pub const MAX_SETUP_LEN: usize = 4_096;

/// The worktree a new agent in a folder starts in, made for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct NewWorktree {
    /// Its branch. One the repository has is checked out as it is, and any
    /// other is made. None for a name `maxd` makes.
    pub branch: Option<String>,
    /// What a branch that's made starts from: a branch, a tag or a commit.
    /// None for the branch the folder's own left last, as
    /// [`crate::changes::Changes::base`] names it. A branch the remote has
    /// too is fetched first, and starts from the newer of the two, or from
    /// the one here while it has commits the remote lacks.
    pub base: Option<String>,
    /// The token of the settings you agreed to, from
    /// [`crate::message::ActionOutcome::WorktreeNeedsTrust`].
    pub trusted: Option<String>,
}

/// The worktree `maxd` made for an agent on your computer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentWorktree {
    /// Its top folder.
    pub path: String,
    /// The checkout it was made from.
    pub repo: String,
    /// How the project's setup command stands, or none when there was none
    /// to run.
    pub setup: Option<WorktreeSetup>,
}

/// How a new worktree's setup command stands. Its output is the agent's
/// `!` run with the same command.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WorktreeSetup {
    /// It runs, and the agent's messages wait for it.
    /// [`crate::message::ClientMessage::StartNow`] lets the agent go ahead.
    Running,
    /// It ended well.
    Done,
    /// It failed or was stopped. The agent started all the same.
    Failed,
    /// You let the agent go ahead before it ended.
    Skipped,
}

/// Where a device keeps the worktrees it makes for agents, and when they
/// go.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorktreeSettings {
    /// The folder that holds them all, absolute or starting with `~`. Each
    /// is in a folder for its project, named after its branch. One made
    /// before this changes stays where it is.
    #[serde(default = "default_folder")]
    pub folder: String,
    /// Whether settling an agent removes its worktree, when nothing in it
    /// is unsaved and nothing else uses it. Its branch stays, and a message
    /// to the agent makes the worktree again. Off unless you turn it on.
    #[serde(default)]
    pub remove_settled: bool,
}

impl Default for WorktreeSettings {
    fn default() -> Self {
        Self {
            folder: default_folder(),
            remove_settled: false,
        }
    }
}

impl WorktreeSettings {
    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The same with a blank folder taken as the default.
    #[must_use]
    pub fn in_range(mut self) -> Self {
        let folder = self.folder.trim();
        self.folder = if folder.is_empty() {
            default_folder()
        } else {
            folder.to_owned()
        };
        self
    }
}

fn default_folder() -> String {
    DEFAULT_WORKTREES_FOLDER.to_owned()
}

/// What a project's new worktrees get on a device. Only
/// [`crate::message::ClientMessage::SetProjectWorktrees`] changes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ProjectWorktrees {
    /// Which of the files git ignores come along, as patterns where `*`
    /// stands for anything but a `/` and `?` for one character. One with no
    /// `/` is matched against a file's name in any folder, and any other
    /// against its path from the checkout's root. Empty copies none.
    #[serde(default = "default_copied")]
    pub copy: Vec<String>,
    /// A command that runs once in each new worktree before its agent
    /// starts, such as `pnpm install`, or none. It runs as you, outside
    /// the agent's sandbox.
    #[serde(default)]
    pub setup: Option<String>,
    /// Whether the ignored files `copy` names go along with an agent's work
    /// when it moves to another device. They often hold keys, so it's off
    /// unless you turn it on. Since [`crate::message::WORK_MOVES_SINCE`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub move_along: bool,
}

impl Default for ProjectWorktrees {
    fn default() -> Self {
        Self {
            copy: default_copied(),
            setup: None,
            move_along: false,
        }
    }
}

impl ProjectWorktrees {
    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The same with blanks left out, or why it can't be kept.
    pub fn checked(self) -> Result<Self, String> {
        let copy: Vec<String> = self
            .copy
            .iter()
            .map(|pattern| pattern.trim().to_owned())
            .filter(|pattern| !pattern.is_empty())
            .collect();
        if copy.len() > MAX_COPY_PATTERNS {
            return Err(format!("Name at most {MAX_COPY_PATTERNS} kinds of file."));
        }
        if let Some(long) = copy.iter().find(|one| one.len() > MAX_COPY_PATTERN_LEN) {
            let start: String = long.chars().take(40).collect();
            return Err(format!("{start}… is too long to be a kind of file."));
        }
        let setup = self
            .setup
            .map(|setup| setup.trim().to_owned())
            .filter(|setup| !setup.is_empty());
        if setup
            .as_ref()
            .is_some_and(|setup| setup.len() > MAX_SETUP_LEN)
        {
            return Err("That setup command is too long.".to_owned());
        }
        if setup.as_ref().is_some_and(|setup| setup.contains('\0')) {
            return Err("That setup command has a character no command can have.".to_owned());
        }
        Ok(Self {
            copy,
            setup,
            move_along: self.move_along,
        })
    }

    /// Whether the ignored file at `path`, from the checkout's root with
    /// `/` between parts, comes along.
    #[must_use]
    pub fn copies(&self, path: &str) -> bool {
        let name = path.rsplit('/').next().unwrap_or(path);
        self.copy.iter().any(|pattern| {
            if pattern.contains('/') {
                matches(pattern.trim_start_matches('/'), path)
            } else {
                matches(pattern, name)
            }
        })
    }
}

fn default_copied() -> Vec<String> {
    DEFAULT_COPIED.map(str::to_owned).to_vec()
}

/// Whether `text` is what `pattern` says. It goes back only to the last
/// `*`, so a pattern full of them still takes no longer than the two
/// lengths multiplied.
fn matches(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    let (mut at, mut read) = (0, 0);
    // Where the last `*` is, and how far into the text it has taken.
    let mut star: Option<(usize, usize)> = None;
    while read < text.len() {
        match pattern.get(at) {
            Some('*') => {
                star = Some((at, read));
                at += 1;
            }
            Some('?') if text[read] != '/' => {
                at += 1;
                read += 1;
            }
            Some(one) if *one == text[read] => {
                at += 1;
                read += 1;
            }
            _ => {
                let Some((from, taken)) = star.filter(|(_, taken)| text[*taken] != '/') else {
                    return false;
                };
                star = Some((from, taken + 1));
                at = from + 1;
                read = taken + 1;
            }
        }
    }
    pattern[at..].iter().all(|one| *one == '*')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn copying(patterns: &[&str]) -> ProjectWorktrees {
        ProjectWorktrees {
            copy: patterns.iter().copied().map(str::to_owned).collect(),
            setup: None,
            move_along: false,
        }
    }

    #[test]
    fn env_files_come_along_by_default_in_any_folder() {
        let kept = ProjectWorktrees::default();
        for path in [
            ".env",
            ".env.local",
            "apps/web/.env",
            "apps/web/.env.test.local",
            ".envrc",
            "worker/.dev.vars",
        ] {
            assert!(kept.copies(path), "{path}");
        }
        for path in ["debug.log", "environment", "x.env", ".env/secret", ".envx"] {
            assert!(!kept.copies(path), "{path}");
        }
    }

    #[test]
    fn a_pattern_matches_a_name_or_a_path() {
        let kept = copying(&["*.pem", "config/*.local.json", "/top.txt", "k?y"]);
        for path in [
            "a.pem",
            "deep/in/b.pem",
            "config/app.local.json",
            "top.txt",
            "in/key",
        ] {
            assert!(kept.copies(path), "{path}");
        }
        for path in [
            "a.pem.txt",
            "config/deep/app.local.json",
            "in/config/app.local.json",
            "in/top.txt",
            "keey",
        ] {
            assert!(!kept.copies(path), "{path}");
        }
        assert!(!copying(&[]).copies(".env"));
    }

    #[test]
    fn a_pattern_full_of_stars_still_ends() {
        let kept = copying(&[&format!("{}c", "a*".repeat(90))]);
        assert!(!kept.copies(&"a".repeat(4_000).replace("aaaa", "aaab")));
        assert!(matches("**a**", "bab"));
        assert!(!matches("*a", "ba/b"));
    }

    #[test]
    fn blanks_go_and_what_is_too_long_is_refused() {
        let kept = ProjectWorktrees {
            copy: vec![" .env ".into(), " ".into()],
            setup: Some("  pnpm install\n".into()),
            move_along: true,
        };
        let checked = kept.checked().unwrap();
        assert_eq!(checked.copy, [".env"]);
        assert_eq!(checked.setup.as_deref(), Some("pnpm install"));
        assert!(checked.move_along);
        let blank = ProjectWorktrees {
            copy: Vec::new(),
            setup: Some(" ".into()),
            move_along: false,
        };
        assert_eq!(blank.checked().unwrap().setup, None);

        assert!(copying(&["x"; MAX_COPY_PATTERNS + 1]).checked().is_err());
        assert!(copying(&[&"x".repeat(MAX_COPY_PATTERN_LEN + 1)])
            .checked()
            .is_err());
        for setup in ["x".repeat(MAX_SETUP_LEN + 1), "a\0b".into()] {
            let long = ProjectWorktrees {
                copy: Vec::new(),
                setup: Some(setup),
                move_along: false,
            };
            assert!(long.checked().is_err());
        }
    }

    #[test]
    fn a_blank_folder_is_the_default() {
        let blank = WorktreeSettings {
            folder: " ".into(),
            remove_settled: true,
        };
        assert_eq!(blank.in_range().folder, DEFAULT_WORKTREES_FOLDER);
        let left_out: WorktreeSettings = serde_json::from_str("{}").unwrap();
        assert!(left_out.is_default());
    }
}
