// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A checkout at either end of a move: where it is, whether its work can go
//! along now, and what git may run in it. In a container git runs what the
//! repository there names, since the agent can run anything there already.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use maxhq_core::git::find_checkout;
use maxhq_os::path::plain;
use maxhq_protocol::work::WorkStays;

use crate::changes::git::{Git, Scratch, Tree};
use crate::changes::snapshot::{split, Name, Reader};
use crate::changes::{self, Programs};

/// What git keeps in its folder while a merge, a rebase or the like isn't
/// finished.
const UNFINISHED: &[&str] = &[
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-merge",
    "rebase-apply",
    "sequencer",
    "BISECT_LOG",
];

/// A checkout git can read.
pub(super) struct Checkout {
    /// Git at its top folder.
    pub(super) git: Git<'static>,
    pub(super) tree: Tree,
    /// The programs its own settings would have git run.
    pub(super) programs: Option<Programs>,
}

impl Checkout {
    /// The checkout around `cwd`, with git ready to run in it for up to
    /// `within`. `writes` says whether git writes its files. It runs none
    /// of the programs the repository names, and finds none to ask about
    /// `boxed` in a container.
    pub(super) fn open(
        cwd: &Path,
        writes: bool,
        within: Duration,
        boxed: bool,
    ) -> Result<Self, WorkStays> {
        let found = find_checkout(cwd).ok_or(WorkStays::NoRepo)?;
        let git = Git::new(cwd, None, Instant::now() + within).for_whole_trees();
        let programs = if boxed {
            None
        } else {
            changes::programs_of(&git, writes).map_err(failed)?
        };
        let Some(tree) = git.tree().map_err(failed)? else {
            return Err(WorkStays::NoRepo);
        };
        // A setting can have the repository's files be another folder's, and
        // those aren't the agent's work.
        if real(&found.root) != real(&tree.root) {
            return Err(failed(
                "its git settings put its files in another folder".to_owned(),
            ));
        }
        let git = git.at(&tree.root);
        Ok(Self {
            git,
            tree,
            programs,
        })
    }

    /// Whether you agreed to the programs git runs here, if it runs any.
    pub(super) fn agreed(&self, trusted: Option<&str>) -> Result<(), String> {
        match &self.programs {
            Some(programs) if trusted != Some(programs.token.as_str()) => Err(
                "git would run programs the repository's settings name, and you haven't agreed \
                 to these"
                    .to_owned(),
            ),
            _ => Ok(()),
        }
    }

    /// The commit it's on, or why there's nothing to take along: no commit
    /// yet, or a merge or the like that isn't finished.
    pub(super) fn head(&self) -> Result<String, WorkStays> {
        let head = self.git.commit("HEAD").map_err(failed)?;
        let head = head.ok_or(WorkStays::NoCommits)?;
        let mut args = vec!["rev-parse", "--path-format=absolute"];
        for name in UNFINISHED {
            args.extend(["--git-path", name]);
        }
        let paths = self.git.lines(args).map_err(failed)?;
        let unfinished = paths.iter().any(|path| Path::new(path).exists());
        if unfinished || !self.git.conflicts().map_err(failed)?.is_empty() {
            return Err(WorkStays::Unfinished);
        }
        Ok(head)
    }

    /// What reads its state.
    pub(super) fn reader(&self) -> Reader<'_> {
        Reader {
            git: &self.git,
            tree: &self.tree,
        }
    }
}

/// A file in a tree of git's.
pub(super) struct TreeFile {
    /// Its mode as git writes one, such as `100644`.
    pub(super) mode: String,
    /// The object that holds it.
    pub(super) id: String,
    /// How many bytes it has, and none for a submodule.
    pub(super) bytes: u64,
    pub(super) name: Name,
}

/// Every file in the tree `id`. `beside` holds objects the repository
/// doesn't.
pub(super) fn files_in(
    git: &Git<'_>,
    beside: Option<&Scratch>,
    id: &str,
) -> Result<Vec<TreeFile>, String> {
    let mut command = git.command(["ls-tree", "-r", "-l", "-z", "--full-tree", id]);
    if let Some(beside) = beside {
        beside.hand_to(&mut command);
    }
    let listed = git.must(command, None)?;
    // `<mode> <type> <object> <size>`, a tab and the path.
    let file = |Name(line): Name| {
        let tab = line.iter().position(|&byte| byte == b'\t')?;
        let head = String::from_utf8_lossy(&line[..tab]).into_owned();
        let mut parts = head.split_whitespace();
        let (mode, _, id) = (parts.next()?, parts.next()?, parts.next()?);
        Some(TreeFile {
            mode: mode.to_owned(),
            id: id.to_owned(),
            bytes: parts.next()?.parse().unwrap_or(0),
            name: Name(line[tab + 1..].to_vec()),
        })
    };
    Ok(split(&listed).into_iter().filter_map(file).collect())
}

/// Git's words for why the work stays.
pub(super) fn failed(reason: String) -> WorkStays {
    WorkStays::Failed { reason }
}

/// Whether `text` is an object's name in full, which another device's has
/// to be before git sees it.
pub(super) fn is_object(text: &str) -> bool {
    matches!(text.len(), 40 | 64)
        && text
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize().map_or_else(|_| path.to_owned(), plain)
}
