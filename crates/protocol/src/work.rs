// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The work in an agent's folder that goes along when the agent moves to
//! another device, since [`crate::message::WORK_MOVES_SINCE`]: the commits
//! no remote has and the changes that aren't committed.
//!
//! The device the agent leaves says what there is ([`WorkLook`]), the one it
//! goes to says where that would land ([`WorkLanding`]), and the device
//! that runs the MaxHQ app makes one answer of the two ([`MoveWork`]), which
//! the card shows and the move is held to. Then the first packs the work
//! into a few files ([`WorkPack`]), which travel over the link in parts, and
//! the other unpacks them into a worktree of its own. Both say what they
//! hold as a [`WorkState`], and only when the two are the same does the new
//! agent start.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::message::ManifestEntry;

/// The most commits a [`WorkLook::history`] names.
pub const MAX_HISTORY: usize = 400;

/// The most bytes of one part of the work on its way, before base64.
pub const MAX_WORK_PART: usize = 1024 * 1024;

/// The most files of a kind named on a card.
pub const MAX_NAMES: usize = 3;

/// The most env files that go along.
pub const MAX_ENV_FILES: usize = 100;

/// What a move does with the work in the agent's folder, as its card shows
/// it. The move is held to it: one that would do something else by the time
/// the agent leaves doesn't run.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveWork {
    /// The commits that no remote has and the other device lacks.
    pub commits: u32,
    /// The files with changes that aren't committed, new ones included.
    pub files: u32,
    /// The files and folders git ignores, which stay.
    pub ignored: u32,
    /// The first few of those by name, at most [`MAX_NAMES`].
    #[serde(default)]
    pub ignored_names: Vec<String>,
    /// The ignored files that go along, as the project's setting says.
    #[serde(default)]
    pub env_files: Vec<String>,
    /// About how many bytes go.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
    /// The biggest changed file, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub biggest: Option<BigFile>,
    /// The most the device it goes to takes, in MB, once that said so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub limit_mb: Option<u32>,
    /// The first few of the project's own ignored files on that device that a
    /// new worktree there gets and this one doesn't, since they hold keys and
    /// what comes may be anyone's. Since
    /// [`crate::message::CONTAINER_WORK_SINCE`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub env_there: Vec<String>,
    /// Where it lands. None when it stays, or when there's nothing to take
    /// along.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub lands: Option<WorkPlace>,
    /// Why it stays, or none when it goes.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_default"
    )]
    #[specta(type = Option<WorkStays>, optional)]
    pub stays: Option<WorkStays>,
    /// What to know before it goes, which you may pass. One this build
    /// can't read is left out.
    #[serde(default, deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<WorkWarning>)]
    pub warnings: Vec<WorkWarning>,
    /// The programs git runs on either device to pack or unpack it, which
    /// wait for your yes. At most one for each device.
    #[serde(default)]
    pub programs: Vec<WorkPrograms>,
}

/// A file that takes much of what goes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct BigFile {
    /// Its path from the checkout's top folder.
    pub path: String,
    /// How many bytes it has.
    #[specta(type = specta_typescript::Number)]
    pub bytes: u64,
}

/// Where the work lands on the device the agent goes to: a worktree made
/// for it, so nothing in the checkout there changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkPlace {
    /// The worktree's folder.
    pub path: String,
    /// Its branch.
    pub branch: String,
    /// Why that isn't the branch the agent is on now, or none when it is.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_default"
    )]
    #[specta(type = Option<BranchRenamed>, optional)]
    pub renamed: Option<BranchRenamed>,
}

/// Why the work lands on a branch by another name.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum BranchRenamed {
    /// A checkout there is on that branch.
    CheckedOut,
    /// The branch there has commits this one doesn't.
    OwnCommits,
    /// The agent is on no branch.
    Detached,
    /// That device can't have a branch by that name beside its others, or
    /// has one that isn't to move for work that's only a device's word.
    Name,
    /// Another reason, or one this build can't read.
    #[default]
    Other,
}

/// Why the work stays where it is.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "why", rename_all = "snake_case")]
pub enum WorkStays {
    /// `maxd` on the device the agent leaves is too old.
    OlderFrom,
    /// `maxd` on the device it goes to is too old.
    OlderTo,
    /// The agent runs in a container, or goes into one, and `maxd` on that
    /// device is from before [`crate::message::CONTAINER_WORK_SINCE`].
    Container,
    /// The container doesn't answer, such as one that's stopped. Since
    /// [`crate::message::CONTAINER_WORK_SINCE`].
    Unreachable,
    /// Its folder isn't in a git repository.
    NoRepo,
    /// The repository has no commit yet, so a worktree has nothing to start
    /// from.
    NoCommits,
    /// A merge, a rebase or the like isn't finished, or files are in
    /// conflict.
    Unfinished,
    /// The folder there isn't in a git repository.
    NoCheckout,
    /// The repository there shares no commit with this one.
    NoShared,
    /// It's more than the device it goes to takes.
    TooBig {
        /// The most it takes, in MB, from
        /// [`crate::agents::MoveLimits::work_mb`].
        limit_mb: u32,
    },
    /// The disk there hasn't room for it and the checkout it lands in.
    NoRoom {
        /// How many bytes it takes.
        #[specta(type = specta_typescript::Number)]
        needs: u64,
        /// How many are free there, less what stays free.
        #[specta(type = specta_typescript::Number)]
        free: u64,
    },
    /// Two names differ only in case, which the disk there can't tell apart.
    TwinNames {
        /// One.
        first: String,
        /// The other.
        second: String,
    },
    /// The system there can't have a file by this name.
    OddName {
        /// Its path.
        path: String,
    },
    /// Git, or the device, says no.
    Failed {
        /// Why, for a person to read.
        reason: String,
    },
    /// Another reason, or one this build can't read.
    #[default]
    Other,
}

/// Something to know before the work goes. `names` has the first few of
/// what it counts, at most [`MAX_NAMES`].
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "about", rename_all = "snake_case")]
pub enum WorkWarning {
    /// Other agents work in the same folder, and nothing tells their
    /// changes from this one's, so theirs go along too.
    SharedFolder {
        /// How many.
        agents: u32,
    },
    /// Repositories inside this one, such as submodules, whose own work
    /// stays.
    InnerRepos {
        /// How many.
        count: u32,
        /// Their folders.
        #[serde(default)]
        names: Vec<String>,
    },
    /// Changed links that point outside the checkout. They go along as
    /// links, and nothing follows them.
    OutsideLinks {
        /// How many.
        count: u32,
        /// Their paths.
        #[serde(default)]
        names: Vec<String>,
    },
    /// Changed files that git was told to overlook, as with
    /// `git update-index --skip-worktree`. They stay.
    Overlooked {
        /// How many.
        count: u32,
        /// Their paths.
        #[serde(default)]
        names: Vec<String>,
    },
    /// Git was told not to look for new files in the repository, so any
    /// there are stay.
    NoNewFiles,
    /// It comes out of a container into a folder on a device, where nothing
    /// holds back what runs it. Since
    /// [`crate::message::CONTAINER_WORK_SINCE`].
    LeavesContainer,
}

/// The settings in a repository's own git config that name programs git
/// would run as it reads or writes the checkout's files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkPrograms {
    /// Whether it's the repository on the device the agent goes to.
    pub there: bool,
    /// Them as you read them.
    pub settings: Vec<String>,
    /// What stands for exactly these.
    pub token: String,
}

/// What the device an agent leaves found in its folder, without running
/// anything the repository names.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkLook {
    /// What it makes of it so far: what there is, how much goes, what to
    /// know and why it can't go. Where it lands is left for the other
    /// device.
    pub work: MoveWork,
    /// The commit the agent is on. Empty when there's none.
    #[serde(default)]
    pub head: String,
    /// The branch the agent is on, or none when it's on none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub branch: Option<String>,
    /// Commits its work builds on, for the other device to say which it
    /// has: where its own commits start, then its history from the last one
    /// back, ever further apart. At most [`MAX_HISTORY`].
    #[serde(default)]
    pub history: Vec<String>,
    /// Two names that differ only in case, when there are any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub twins: Option<(String, String)>,
    /// A name Windows can't have, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub odd_name: Option<String>,
    /// Whether the folder is in a container, as the device around it says.
    /// Since [`crate::message::CONTAINER_WORK_SINCE`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub boxed: bool,
}

/// What the device an agent goes to says about taking its work.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkLanding {
    /// Which of [`WorkLook::history`] it has, with everything they build on.
    #[serde(default)]
    pub has: Vec<String>,
    /// Where it would land, or none when it can't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub lands: Option<WorkPlace>,
    /// The most work it takes, in MB. None takes as much as a transfer
    /// holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub limit_mb: Option<u32>,
    /// The programs its git would run to write the files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub programs: Option<WorkPrograms>,
    /// Why it can't take it.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_default"
    )]
    #[specta(type = Option<WorkStays>, optional)]
    pub stays: Option<WorkStays>,
    /// Whether it lands in a container. None from a device that's too old
    /// to take work out of one. Since
    /// [`crate::message::CONTAINER_WORK_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub boxed: Option<bool>,
    /// As in [`MoveWork::env_there`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub env_there: Vec<String>,
}

/// An agent's work, packed into a few files on the device it leaves.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkPack {
    /// The files, as a transfer lists them.
    pub entries: Vec<ManifestEntry>,
    /// What the checkout held when they were made.
    pub state: WorkState,
    /// The agent's folder in the checkout, with `/` between parts, and
    /// empty for its top.
    pub inside: String,
    /// As in [`WorkLook::boxed`].
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub boxed: bool,
}

/// What a checkout holds, in the terms git compares files by. Two with the
/// same state are on the same commit, with the same changes staged and the
/// same files beside them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkState {
    /// The commit it's on.
    pub head: String,
    /// The tree of what's staged.
    pub staged: String,
    /// The tree of every file that's there and not ignored: its name, its
    /// contents, whether it can run and where a link points.
    pub files: String,
    /// The ignored files that go along.
    #[serde(default)]
    pub env_files: Vec<EnvFile>,
    /// The contents Git LFS keeps outside the repository, by their SHA-256.
    #[serde(default)]
    pub large: Vec<String>,
}

/// An ignored file that goes along.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type, JsonSchema,
)]
pub struct EnvFile {
    /// Its path from the checkout's top folder.
    pub path: String,
    /// The SHA-256 of what it holds, in hex.
    pub sha256: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn what_a_newer_maxd_says_about_the_work_still_reads() {
        let work = json!({
            "commits": 2, "files": 5, "ignored": 1, "bytes": 1200,
            "lands": {"path": "/trees/app/fix", "branch": "fix-2", "renamed": "moon"},
            "stays": {"why": "tide", "height": 3},
            "warnings": [
                {"about": "weather"},
                {"about": "inner_repos", "count": 2},
            ],
        });
        let work: MoveWork = serde_json::from_value(work).expect("it reads");
        assert_eq!(work.stays, Some(WorkStays::Other));
        let names = Vec::new();
        assert_eq!(work.warnings, [WorkWarning::InnerRepos { count: 2, names }]);
        let lands = work.lands.expect("a place");
        assert_eq!(lands.renamed, Some(BranchRenamed::Other));
        assert!(work.programs.is_empty() && work.env_files.is_empty());
    }

    #[test]
    fn what_a_checkout_holds_is_the_same_only_when_all_of_it_is() {
        let state = WorkState {
            head: "a".into(),
            staged: "b".into(),
            files: "c".into(),
            env_files: vec![EnvFile {
                path: ".env".into(),
                sha256: "d".into(),
            }],
            large: vec!["e".into()],
        };
        let json = serde_json::to_value(&state).unwrap();
        assert_eq!(serde_json::from_value::<WorkState>(json).unwrap(), state);
        assert_ne!(
            WorkState {
                files: "x".into(),
                ..state.clone()
            },
            state
        );
    }
}
