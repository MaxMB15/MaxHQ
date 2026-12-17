// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a checkout on this device holds right now: every file git tracks and
//! every new one it doesn't ignore, as they are on disk, with which ones
//! run and where each link points. It only reads.
//!
//! Git lists the names, and `maxd` reads the files itself. So no filter,
//! line ending rule or program the repository names has a say in what comes
//! out, and the bytes are the ones on disk. Every read goes down from the
//! checkout's top folder and refuses a link on the way, so nothing outside
//! the checkout is read through one.
//!
//! Some files are left out, each with why: those that look like they hold a
//! secret, those too large, and those that can't be read. Ignored files,
//! empty folders and the insides of submodules and nested repositories
//! aren't looked at.

mod files;
mod path;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::time::Instant;

use maxhq_core::secret_names;
use maxhq_protocol::rewind::RewindUnderWay;
use maxhq_transfer::beneath::{FileType, Stamp};
use serde::{Deserialize, Serialize};

use crate::changes::{self, git::Git};

pub(crate) use files::{read_at, Contents, Files};
pub(crate) use path::{os, RelPath};

/// The most bytes of names one listing reads. At that size it's a checkout
/// of a million files or more.
const MAX_NAMES: usize = 256 * 1024 * 1024;

/// How much of a checkout [`Checkout::list`] takes in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Limits {
    /// The most files it lists.
    pub(crate) files: usize,
    /// The largest file it lists, in bytes.
    pub(crate) file_bytes: u64,
}

/// What a file in a checkout is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Kind {
    /// A plain file.
    File,
    /// A plain file that can run.
    Program,
    /// A link. Its contents are where it points.
    Link,
}

/// One file in a checkout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Entry {
    /// Where it is, from the checkout's top folder.
    pub(crate) path: RelPath,
    /// What it is.
    pub(crate) kind: Kind,
    /// What changes when it does.
    pub(crate) stamp: Stamp,
}

/// Why a file in a checkout is left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Why {
    /// It looks like it holds a secret.
    Secret,
    /// It's larger than [`Limits::file_bytes`].
    TooLarge,
    /// It's the folder of a submodule or another repository.
    Repository,
    /// Git ignores it now, or it's inside another repository now, and
    /// didn't before.
    Ignored,
    /// The disk wouldn't let it be read.
    Unreadable,
    /// It kept changing while it was read.
    Changing,
}

/// A file left out, and why.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LeftOut {
    /// Where it is, from the checkout's top folder.
    pub(crate) path: RelPath,
    /// Why it's left out.
    pub(crate) why: Why,
    /// What changes when it does, so a later look can tell that it did.
    /// None when the disk wouldn't say.
    pub(crate) stamp: Option<Stamp>,
}

/// What a checkout holds.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Listing {
    /// Its files, sorted by the bytes of their paths.
    pub(crate) files: Vec<Entry>,
    /// The ones left out, sorted the same way.
    pub(crate) left_out: Vec<LeftOut>,
}

/// Why a checkout couldn't be listed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NoListing {
    /// It has more files than [`Limits::files`]. The count is none when even
    /// their names took too much to read.
    TooMany(Option<usize>),
    /// Git or the disk said no.
    Failed(String),
}

/// Where a checkout's branch stands.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Head {
    /// The branch, or none on a detached HEAD.
    pub(crate) branch: Option<String>,
    /// The commit, or none before the first one.
    pub(crate) commit: Option<String>,
}

/// A checkout on this device.
pub(crate) struct Checkout {
    git: Git<'static>,
    root: PathBuf,
    repository: PathBuf,
}

/// What git keeps in a checkout while it's in the middle of something. A
/// rebase picks commits too, so it comes first.
const UNDER_WAY: &[(&str, RewindUnderWay)] = &[
    ("rebase-merge", RewindUnderWay::Rebase),
    ("rebase-apply", RewindUnderWay::Rebase),
    ("MERGE_HEAD", RewindUnderWay::Merge),
    ("REVERT_HEAD", RewindUnderWay::Revert),
    ("CHERRY_PICK_HEAD", RewindUnderWay::CherryPick),
    // Between two commits of a longer cherry-pick or revert.
    ("sequencer", RewindUnderWay::CherryPick),
];

/// Why there's no checkout to look at.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum NotOpen {
    /// The folder isn't in a checkout.
    NoCheckout,
    /// The repository's own config has git read somewhere else: an include,
    /// another work tree or a promisor remote. The token stands for those
    /// settings, and opening it takes the yes to exactly them.
    NeedsYes(String),
    /// Git or the disk said no.
    Failed(String),
}

impl Checkout {
    /// The checkout around the folder `cwd`, to look at until `until`.
    /// `agreed` says whether you agreed to the settings a token stands for.
    /// This and everything after it block.
    pub(crate) fn open(
        cwd: &Path,
        agreed: impl FnOnce(&str) -> bool,
        until: Instant,
    ) -> Result<Self, NotOpen> {
        if !cwd.is_absolute() || maxhq_core::git::find_checkout(cwd).is_none() {
            return Err(NotOpen::NoCheckout);
        }
        let git = Git::new(cwd, None, until);
        // The settings come first, since every later call goes by them.
        if let Some(token) = changes::waits_for_yes(&git).map_err(NotOpen::Failed)?
            && !agreed(&token)
        {
            return Err(NotOpen::NeedsYes(token));
        }
        let Some(tree) = git.tree().map_err(NotOpen::Failed)? else {
            return Err(NotOpen::NoCheckout);
        };
        Ok(Self {
            git: git.at(&tree.root),
            root: tree.root,
            repository: tree.common,
        })
    }

    /// Its top folder.
    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    /// The folder its repository keeps in common for all its worktrees.
    pub(crate) fn repository(&self) -> &Path {
        &self.repository
    }

    /// Its branch and commit.
    pub(crate) fn head(&self) -> Result<Head, String> {
        Ok(Head {
            branch: maxhq_core::git::head_branch(&self.root),
            commit: self.git.commit("HEAD")?,
        })
    }

    /// What git is in the middle of here, if anything.
    pub(crate) fn under_way(&self) -> Result<Option<RewindUnderWay>, String> {
        let names: Vec<&str> = UNDER_WAY.iter().map(|(name, _)| *name).collect();
        let found = (self.git.own_paths(&names)?.into_iter())
            .zip(UNDER_WAY)
            .find(|(path, _)| path.symlink_metadata().is_ok());
        if let Some((_, (_, what))) = found {
            return Ok(Some(*what));
        }
        let conflict = !self.git.unmerged()?.is_empty();
        Ok(conflict.then_some(RewindUnderWay::Conflict))
    }

    /// Whether the commit `commit` comes after `before`, or is the same.
    pub(crate) fn comes_after(&self, commit: &str, before: &str) -> Result<bool, String> {
        self.git.comes_after(commit, before)
    }

    /// Its files, to look at and read.
    pub(crate) fn files(&self) -> std::io::Result<Files> {
        Files::open(&self.root)
    }

    /// Every file in it, and the ones left out. A file that goes while it
    /// looks isn't there.
    pub(crate) fn list(&self, files: &mut Files, limits: &Limits) -> Result<Listing, NoListing> {
        let names = self
            .git
            .present(&self.root, MAX_NAMES)
            .map_err(NoListing::Failed)?
            .ok_or(NoListing::TooMany(None))?;
        let mut names: Vec<&[u8]> = names
            .split(|&byte| byte == 0)
            .filter(|name| !name.is_empty())
            .collect();
        names.sort_unstable();
        names.dedup();
        if names.len() > limits.files {
            return Err(NoListing::TooMany(Some(names.len())));
        }
        let mut listing = Listing::default();
        for name in names {
            // A name that ends in a slash is another repository's folder.
            let (name, nested) = match name.strip_suffix(b"/") {
                Some(name) => (name, true),
                None => (name, false),
            };
            // A name that could lead out of the checkout or into `.git` is
            // one an index was made to hold, and no file's.
            let Some(path) = RelPath::new(name) else {
                continue;
            };
            match look(files, path, nested, limits.file_bytes) {
                Look::File(entry) => listing.files.push(entry),
                Look::LeftOut(left) => listing.left_out.push(left),
                Look::Nothing => {}
            }
        }
        Ok(listing)
    }
}

/// What a name git gave turned out to be.
enum Look {
    File(Entry),
    LeftOut(LeftOut),
    Nothing,
}

fn look(files: &mut Files, path: RelPath, nested: bool, most: u64) -> Look {
    let left = |path, why, stamp| Look::LeftOut(LeftOut { path, why, stamp });
    let stat = match files.stat(&path) {
        Ok(Some(stat)) => stat,
        Ok(None) => return Look::Nothing,
        Err(_) => return left(path, Why::Unreadable, None),
    };
    let stamp = stat.stamp();
    let kind = match stat.kind() {
        // Git tracks a submodule by its folder. Any other folder where git
        // tracks a file took that file's place, and has its own names.
        FileType::Directory if nested || files.is_repository(&path) => {
            return left(path, Why::Repository, None);
        }
        FileType::Symlink => Kind::Link,
        FileType::RegularFile if stat.executable() => Kind::Program,
        FileType::RegularFile => Kind::File,
        _ => return Look::Nothing,
    };
    if secret_names::looks_secret(&path.shown()) {
        return left(path, Why::Secret, Some(stamp));
    }
    if stamp.size > most {
        return left(path, Why::TooLarge, Some(stamp));
    }
    Look::File(Entry { path, kind, stamp })
}
