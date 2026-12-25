// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What an agent's checkout holds that isn't committed, or that its branch
//! adds to the branch it started from. `maxd` reads it with git where the
//! files are, on the device or in the container's guest, and never changes
//! the checkout to do it.
//!
//! A repository's own git config can name programs git runs while it reads
//! a diff, and an agent can write that config. A folder on the device reads
//! outside the agent's sandbox, so `maxd` runs none of them until you've
//! seen what they are: the read answers [`ChangesRead::NeedsTrust`], and
//! asking again with its token reads on.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::pulls::PullFileStatus;
use crate::time::Timestamp;

/// The most files one [`Changes`] lists. [`Changes::files_total`] counts
/// them all.
pub const MAX_CHANGED_FILES: usize = 2_000;

/// The most patches one read asks for.
pub const MAX_PATCH_PATHS: usize = 50;

/// The most commits [`Changes::commits`] lists.
pub const MAX_COMMITS: usize = 100;

/// The most bytes of one file's patch. A longer one isn't sent.
pub const MAX_PATCH_LEN: usize = 512 * 1024;

/// The most bytes of patches one answer carries. The rest wait for the
/// next ask.
pub const MAX_PATCHES_LEN: usize = 2 * 1024 * 1024;

/// What to compare the checkout's files with.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChangesOf {
    /// The last commit: staged, unstaged and new files.
    Uncommitted,
    /// The commit the branch left its base at: its own commits, and what
    /// isn't committed on top.
    Branch {
        /// The base, as [`Changes::bases`] names it, or none to take the
        /// one the branch left last.
        base: Option<String>,
    },
    /// One commit, compared with the one before it: what it changed, whatever
    /// the checkout holds now. Since
    /// [`crate::message::CHANGES_LOOKS_SINCE`], and only asked of a reader
    /// that sent [`Changes::commits`].
    Commit {
        /// The commit in full, as [`ChangesCommit::id`] names it.
        id: String,
    },
}

/// A file to read the patch of, as a [`ChangedFile`] names it.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangedPath {
    /// Its path from the checkout's root, with `/` between parts.
    pub path: String,
    /// Where it was before it moved.
    pub from: Option<String>,
}

/// Which part of the changes to read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChangesPart {
    /// The branch and the changed files, without their patches.
    Files,
    /// The patches of some files.
    Patches {
        /// At most [`MAX_PATCH_PATHS`].
        paths: Vec<ChangedPath>,
    },
}

/// One read of an agent's checkout.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangesAsk {
    /// What to compare with.
    pub of: ChangesOf,
    /// Which part to read.
    pub part: ChangesPart,
    /// The token of the [`ChangesRead::NeedsTrust`] you said yes to. It
    /// stands for the exact settings you saw, so it stops working when one
    /// changes.
    pub trusted: Option<String>,
    /// Whether the patches leave out lines that differ only in whitespace.
    /// Line numbers stay the file's own. A reader from before
    /// [`crate::message::CHANGES_LOOKS_SINCE`] reads them with whitespace.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub ignore_space: bool,
}

/// What a read found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChangesRead {
    /// The agent's folder isn't in a git checkout.
    NoCheckout,
    /// The repository's config names programs or places git would use, so
    /// nothing was read. Ask again with `token` once the user agrees.
    NeedsTrust {
        /// The settings, as `name = value`, for the user to read.
        settings: Vec<String>,
        /// What [`ChangesAsk::trusted`] takes.
        token: String,
    },
    /// The branch and the changed files.
    Files {
        /// What changed.
        changes: Box<Changes>,
    },
    /// Patches, in the order asked. Ones that didn't fit in
    /// [`MAX_PATCHES_LEN`] are left out from the end, and at least one is
    /// always here, so asking again for the rest gets there.
    Patches {
        /// One for each path read.
        patches: Vec<ChangedPatch>,
    },
}

/// What changed in a checkout, and where its branch stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Changes {
    /// The checkout's top folder, as its device writes paths. Every path
    /// here starts from it, and an agent may work in a folder below it.
    pub root: String,
    /// The branch it's on, or none on a detached HEAD.
    pub branch: Option<String>,
    /// The commit it's on, in full, or none before the first commit.
    pub head: Option<String>,
    /// The branch [`ChangesOf::Branch`] compared with, such as
    /// `origin/main`. None for [`ChangesOf::Uncommitted`], and when the
    /// repository has no branch to compare with, which reads what isn't
    /// committed.
    pub base: Option<String>,
    /// The commit the files are compared with, or the empty tree before
    /// the first commit. Patches read against another one are old.
    pub against: String,
    /// The branches it can compare with, the likeliest first.
    pub bases: Vec<String>,
    /// The remote branch its branch follows, such as `origin/fix-login`.
    pub upstream: Option<String>,
    /// How many commits it has that `upstream` doesn't.
    pub ahead: u32,
    /// How many commits `upstream` has that it doesn't.
    pub behind: u32,
    /// How many of its commits no remote has, as far as this checkout
    /// knows.
    pub unpushed: u32,
    /// The changed files by path, at most [`MAX_CHANGED_FILES`].
    pub files: Vec<ChangedFile>,
    /// How many files changed.
    pub files_total: u32,
    /// Lines added in all of them.
    pub additions: u32,
    /// Lines deleted in all of them.
    pub deletions: u32,
    /// The newest commits on its branch, the last one first, at most
    /// [`MAX_COMMITS`]. None from a reader before
    /// [`crate::message::CHANGES_LOOKS_SINCE`], in host `maxd` or a guest,
    /// which can't read one commit or leave whitespace out either.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub commits: Option<Vec<ChangesCommit>>,
}

/// A commit you can look at by itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangesCommit {
    /// The commit in full.
    pub id: String,
    /// The first line of its message.
    pub title: String,
    /// When it was made.
    pub at: Timestamp,
}

/// One file that changed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangedFile {
    /// Its path from the checkout's root, with `/` between parts.
    pub path: String,
    /// Where it was before it moved.
    pub from: Option<String>,
    /// How it changed.
    pub status: PullFileStatus,
    /// Lines added.
    pub additions: u32,
    /// Lines deleted.
    pub deletions: u32,
    /// Whether git takes it for something other than text.
    pub binary: bool,
    /// Whether git doesn't track it yet.
    pub untracked: bool,
    /// Whether a merge left it in conflict.
    pub conflict: bool,
    /// Whether it looks like it holds a secret, by its name or a folder's.
    /// Nothing but its name goes to a model that writes a draft. A `maxd`
    /// from before [`crate::message::WRITE_DRAFT_SINCE`] leaves this out,
    /// so a client drafts nothing from its files.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub secret: bool,
    /// Stands for the file as it is on disk. While it and
    /// [`Changes::against`] stay the same, so does the patch. None when
    /// the file isn't there.
    pub stamp: Option<String>,
}

/// One file's patch, or why there's none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ChangedPatch {
    /// Its path, as asked.
    pub path: String,
    /// The unified diff with its file headers.
    pub patch: Option<String>,
    /// Why there's no patch.
    pub missing: Option<NoPatch>,
}

/// Why a file has no patch to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum NoPatch {
    /// It isn't text.
    Binary,
    /// Its patch is longer than [`MAX_PATCH_LEN`].
    TooLong,
    /// It no longer differs, since it changed after the list was read.
    Same,
}
