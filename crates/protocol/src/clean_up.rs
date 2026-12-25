// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Cleaning up after finished work, since
//! [`crate::message::CLEAN_UP_SINCE`]. A device looks at the git worktrees
//! of the repositories you use in MaxHQ, whoever made them, and says which
//! ones are finished, which want a look first and which are in use. The
//! ones it's certain of go by themselves once you confirmed its first list.
//! The others go when you say so. A client asks with
//! [`crate::ClientMessage::CleanUp`]. Only you can: an agent's tools may say
//! that a worktree is done with, which the list shows and nothing more.
//!
//! A removal deletes nothing at first. The worktree's whole folder is held in
//! MaxHQ's own for some days, and [`CleanUpCall::BringBack`] puts it back.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::time::Timestamp;

/// The fewest and most days [`CleanUpSettings`] takes for either wait.
pub const CLEAN_UP_DAYS: (u16, u16) = (1, 365);

/// The least and most gigabytes [`CleanUpSettings::notice_gb`] takes.
pub const CLEAN_UP_NOTICE_GB: (u16, u16) = (1, 1_000);

/// The most names a reason carries. It counts the rest.
pub const MAX_CLEAN_UP_NAMES: usize = 8;

/// The most worktrees or branches one request names.
pub const MAX_CLEAN_UP_PICKS: usize = 1_000;

/// How much a device cleans up by itself.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CleanUpMode {
    /// What it's certain of goes by itself, once you confirmed the first
    /// list. The rest is suggested.
    #[default]
    Automatic,
    /// Everything is suggested, and nothing goes unless you say so.
    Suggest,
    /// It doesn't look.
    Off,
}

/// Whether anything may go by itself. While this is off, a device only
/// suggests, whatever its settings say, and no client offers the rest. Run
/// `pnpm bindings` after a change.
pub const CLEAN_UP_BY_ITSELF: bool = false;

/// The most worktrees that go by themselves in a day, so there's time to
/// notice when it takes one you'd have kept.
pub const CLEAN_UP_A_DAY: usize = 5;

/// When a device cleans up after finished work.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpSettings {
    /// How much goes by itself.
    #[serde(default)]
    pub mode: CleanUpMode,
    /// How many days nothing may have changed or used a worktree before it
    /// counts as finished, within [`CLEAN_UP_DAYS`].
    #[serde(default = "after_days")]
    pub after_days: u16,
    /// How many days nothing in a worktree that isn't finished may have
    /// changed before clearing its build folders is suggested, within
    /// [`CLEAN_UP_DAYS`].
    #[serde(default = "build_days")]
    pub build_days: u16,
    /// How many days a worktree that went is held before it's deleted for
    /// good, within [`CLEAN_UP_DAYS`]. For one that went by itself they start
    /// once a notice named it. Off deletes none.
    #[serde(default = "hold_days")]
    pub hold_days: u16,
    /// How many gigabytes there have to be to clean up before a notice says
    /// so, within [`CLEAN_UP_NOTICE_GB`].
    #[serde(default = "notice_gb")]
    pub notice_gb: u16,
}

impl Default for CleanUpSettings {
    fn default() -> Self {
        Self {
            mode: CleanUpMode::default(),
            after_days: after_days(),
            build_days: build_days(),
            hold_days: hold_days(),
            notice_gb: notice_gb(),
        }
    }
}

impl CleanUpSettings {
    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The same with each number brought into its range.
    #[must_use]
    pub fn in_range(self) -> Self {
        let days = |days: u16| days.clamp(CLEAN_UP_DAYS.0, CLEAN_UP_DAYS.1);
        Self {
            mode: self.mode,
            after_days: days(self.after_days),
            build_days: days(self.build_days),
            hold_days: days(self.hold_days),
            notice_gb: (self.notice_gb).clamp(CLEAN_UP_NOTICE_GB.0, CLEAN_UP_NOTICE_GB.1),
        }
    }
}

const fn after_days() -> u16 {
    3
}

const fn build_days() -> u16 {
    14
}

const fn hold_days() -> u16 {
    14
}

const fn notice_gb() -> u16 {
    10
}

/// What [`crate::ClientMessage::CleanUp`] asks of a device. Each answers
/// with the list as it stands then. Work goes on after the answer, and
/// [`CleanUpList::working`] says how far it is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CleanUpCall {
    /// What the last look found. The first one starts a look.
    List,
    /// Looks at everything again.
    LookAgain,
    /// You saw the list and it's right, so what the device is certain of
    /// goes by itself from now on, starting with what that list has.
    Confirm {
        /// The list you saw, by its [`CleanUpList::looked_at`]. One that
        /// was made since hasn't been seen, so it's refused.
        looked_at: Timestamp,
    },
    /// Removes these worktrees. Each is looked at again first, and stays
    /// when anything about it changed.
    Remove {
        /// The worktrees, as the list gave them.
        worktrees: Vec<CleanUpPick>,
    },
    /// Deletes the build folders of these worktrees for good, only the parts
    /// a build or an install made. Nothing does this by itself.
    ClearBuilds {
        /// The worktrees' folders.
        paths: Vec<String>,
    },
    /// Deletes merged branches that no worktree has checked out.
    DeleteBranches {
        /// The repository, as the list gave it.
        repo: String,
        /// The branches, by name and the commit the list gave.
        branches: Vec<MergedBranch>,
    },
    /// Leaves a worktree, or every one of a repository, alone from now on,
    /// or stops doing so.
    Keep {
        /// The worktree's folder or the repository's.
        path: String,
        /// Whether to leave it alone.
        keep: bool,
    },
    /// Puts a held worktree back with everything in it, or makes a deleted
    /// branch again.
    BringBack {
        /// The removal, by [`CleanedUp::id`].
        id: String,
        /// Puts it beside its old place, under another name, since something
        /// else is there now.
        #[serde(default)]
        beside: bool,
    },
    /// Deletes held worktrees for good, now.
    DeleteNow {
        /// The removals, by [`CleanedUp::id`].
        ids: Vec<String>,
    },
}

impl CleanUpCall {
    /// Whether it changes something, which only the app and a phone that
    /// may do everything can ask for.
    #[must_use]
    pub fn changes(&self) -> bool {
        !matches!(self, Self::List | Self::LookAgain)
    }
}

/// A worktree to remove, as you saw it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpPick {
    /// Its folder.
    pub path: String,
    /// The commit it was on, so one that moved on since stays.
    pub commit: String,
    /// The reasons the list gave, which name the files that go for good. One
    /// with a reason since that isn't among them stays, as you didn't hear
    /// it.
    pub reasons: Vec<CleanUpReason>,
}

/// What a device found to clean up.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpList {
    /// When it last looked at everything, or none before the first time.
    pub looked_at: Option<Timestamp>,
    /// What it's doing now, if anything.
    pub working: Option<CleanUpWork>,
    /// Whether you confirmed a list, so what's certain goes by itself.
    pub confirmed: bool,
    /// Bytes free on the disk that holds MaxHQ's own folder.
    #[specta(type = Option<specta_typescript::Number>)]
    pub free: Option<u64>,
    /// The worktrees, without the ones whose folder is gone.
    pub worktrees: Vec<CleanUpWorktree>,
    /// The repositories whose worktrees it couldn't list, each with why, or
    /// `git` itself when that's too old.
    #[serde(default)]
    pub unread: Vec<CleanUpStayed>,
    /// The merged branches no worktree has checked out, by repository.
    pub branches: Vec<MergedBranches>,
    /// What was removed lately, newest first.
    pub removed: Vec<CleanedUp>,
    /// What you asked to remove last that stayed, each with why.
    pub stayed: Vec<CleanUpStayed>,
}

/// Work that goes on after an answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpWork {
    /// What it's doing.
    pub what: CleanUpDoing,
    /// How many worktrees or branches are done.
    pub done: u32,
    /// How many there are, or 0 while that isn't known.
    pub total: u32,
}

/// What a device's clean-up is doing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CleanUpDoing {
    /// Looking at the worktrees.
    Looking,
    /// Measuring what they take.
    Measuring,
    /// Removing worktrees, build folders or branches.
    Removing,
}

/// One worktree and where it stands.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpWorktree {
    /// Its folder.
    pub path: String,
    /// The repository's main folder.
    pub repo: String,
    /// The branch it has checked out, or none.
    pub branch: Option<String>,
    /// The commit it's on.
    pub commit: String,
    /// Where it stands.
    pub standing: CleanUpStanding,
    /// Where its commits are safe, if they are.
    pub landed: Option<CleanUpLanded>,
    /// What else there is to know about it, what matters most first.
    pub reasons: Vec<CleanUpReason>,
    /// When something in it last changed or used it, as far as MaxHQ can
    /// tell.
    pub changed_at: Timestamp,
    /// Bytes in it, once measured.
    #[specta(type = Option<specta_typescript::Number>)]
    pub bytes: Option<u64>,
    /// Bytes of those that a build made, once measured.
    #[specta(type = Option<specta_typescript::Number>)]
    pub build_bytes: Option<u64>,
    /// What the sub-agent it was made for was to do, in a few words.
    #[serde(default)]
    pub title: Option<String>,
    /// Whether clearing its build folders is worth suggesting.
    pub clear_builds: bool,
    /// Those folders, from its top, when it is.
    #[serde(default)]
    pub builds: Vec<String>,
    /// Whether an agent said it's done with it.
    pub said_done: bool,
    /// Whether you said to leave it alone.
    pub kept: bool,
}

/// Where a worktree stands, from the freest to go to the one that's held
/// back the most.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
    Type,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum CleanUpStanding {
    /// Finished beyond doubt, and made by MaxHQ or by Claude Code for a
    /// sub-agent that's done, so it may go by itself.
    Certain,
    /// Finished, and yours to say.
    Suggested,
    /// Not finished as far as MaxHQ can tell. It never removes one.
    LookFirst,
    /// Something uses it, or did lately.
    InUse,
}

/// Where a worktree's commits are safe: in the main branch, or in one that
/// carries them on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CleanUpLanded {
    /// The branch `into` has them.
    Merged {
        /// The branch, such as `origin/main`.
        into: String,
    },
    /// Nothing was ever committed in it.
    Nothing {
        /// The branch that has the commit it's on.
        into: String,
    },
    /// Merging it into `into` would change nothing there, as after a squash.
    Same {
        /// The branch.
        into: String,
    },
    /// The main branch doesn't have them, and another branch on the remote
    /// does, where the work went on. They're safe, and not finished.
    Carried {
        /// That branch, such as `origin/next-step`.
        by: String,
    },
    /// Its pull request merged with exactly these commits.
    Pull {
        /// Its number.
        #[specta(type = specta_typescript::Number)]
        number: u64,
    },
}

/// Something to know about a worktree.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CleanUpReason {
    /// A process runs in it, or from it.
    Process {
        /// Its name.
        name: String,
        /// Its process ID.
        pid: u32,
        /// When it started.
        since: Timestamp,
    },
    /// An agent works in it.
    Agent {
        /// The agent's title.
        title: String,
    },
    /// MaxHQ couldn't check whether anything uses it, so it counts as used.
    Unchecked {
        /// What it couldn't check.
        what: CleanUpCheck,
        /// Why, as part of a sentence.
        reason: String,
    },
    /// Git has it locked, by something that still runs or a person.
    Locked {
        /// The reason the lock gives, which may be empty.
        reason: String,
    },
    /// It changed or was used within the days the settings say.
    Recent,
    /// It has changes that aren't committed.
    Changed {
        /// How many files, new ones included.
        files: u32,
    },
    /// Git was told not to look at files in it, so changes to them don't
    /// show.
    Hidden {
        /// How many.
        files: u32,
    },
    /// A merge, a rebase or the like isn't finished.
    UnderWay,
    /// The main branch doesn't have its commits.
    NotMerged {
        /// How many of them.
        commits: u32,
    },
    /// Its commits are on no branch here, so they'd be lost.
    NoBranch {
        /// How many of them.
        commits: u32,
    },
    /// It holds another worktree or repository.
    Holds {
        /// The folders in it, at most [`MAX_CLEAN_UP_NAMES`].
        names: Vec<String>,
    },
    /// MaxHQ couldn't tell.
    Unknown {
        /// Why, as a sentence.
        reason: String,
    },
    /// It holds files git doesn't have that nothing makes again and the main
    /// checkout doesn't have as well. They go with it.
    IgnoredFiles {
        /// Their names, at most [`MAX_CLEAN_UP_NAMES`].
        names: Vec<String>,
        /// How many more there are.
        more: u32,
    },
    /// Its branch has an open pull request.
    PullOpen {
        /// The pull request's number.
        #[specta(type = specta_typescript::Number)]
        number: u64,
    },
    /// Its pull request was closed without merging.
    PullClosed {
        /// The pull request's number.
        #[specta(type = specta_typescript::Number)]
        number: u64,
    },
    /// Changes were stashed on its branch. They stay in the repository.
    Stashed,
    /// The lock on it is from a process that's gone.
    LockLeft {
        /// The reason the lock gives.
        reason: String,
    },
    /// The repository has no remote, so its commits are only here.
    NoRemote,
    /// Neither MaxHQ made it, nor Claude Code for a sub-agent by its own
    /// record, so it may be there on purpose.
    NotOurs,
    /// Its agent was deleted without it, and you were told that it stays.
    AgentDeleted,
    /// The Claude session whose sub-agent it was made for did something
    /// within the days of [`CleanUpSettings::after_days`], or still works.
    SessionLately,
    /// An agent of MaxHQ's that you settled worked in it. It gets it back
    /// for as long as it's held, and can't go on after that.
    Settled {
        /// The agent's title.
        title: String,
    },
}

/// A check of what uses a worktree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CleanUpCheck {
    /// Which processes run in it.
    Processes,
    /// Which agents work in it, and which of them hold a test machine.
    Agents,
}

/// The merged branches of a repository that no worktree has checked out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MergedBranches {
    /// The repository's main folder.
    pub repo: String,
    /// The branches, at most [`MAX_CLEAN_UP_PICKS`].
    pub branches: Vec<MergedBranch>,
}

/// A branch whose every commit is in the remote's main branch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MergedBranch {
    /// Its name.
    pub name: String,
    /// The commit it's at.
    pub commit: String,
}

/// What a device removed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanedUp {
    /// Names it for [`CleanUpCall::BringBack`].
    pub id: String,
    /// When it went.
    pub at: Timestamp,
    /// Since when the days of [`CleanUpSettings::hold_days`] count: when you
    /// removed it, or when a notice named one that went by itself. None until
    /// then, and for a deleted branch.
    #[serde(default)]
    pub counts_from: Option<Timestamp>,
    /// Why it's still held though its days are over, as a sentence.
    #[serde(default)]
    pub waits: Option<String>,
    /// The repository's main folder.
    pub repo: String,
    /// The worktree's folder, or none for a deleted branch.
    pub path: Option<String>,
    /// Its branch, or none when it had none.
    pub branch: Option<String>,
    /// The commit it was on.
    pub commit: String,
    /// Bytes it took, when they were measured.
    #[specta(type = Option<specta_typescript::Number>)]
    pub bytes: Option<u64>,
    /// Whether it went by itself.
    pub by_itself: bool,
    /// What the sub-agent it was made for was to do, in a few words.
    #[serde(default)]
    pub title: Option<String>,
    /// Whether its folder is held, whole, for
    /// [`CleanUpSettings::hold_days`]. A deleted branch has none.
    #[serde(default)]
    pub held: bool,
    /// Whether something else is where it was, so it can only go beside it.
    #[serde(default)]
    pub taken: bool,
    /// Why it couldn't be deleted for good, as a sentence. Part of it may be
    /// gone, so it can't come back, and the rest still takes disk.
    #[serde(default)]
    pub stuck: Option<String>,
    /// Files that turned up or changed in it after MaxHQ last looked and
    /// before it moved, at most [`MAX_CLEAN_UP_NAMES`].
    #[serde(default)]
    pub turned_up: Vec<String>,
}

/// A worktree or branch that stayed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CleanUpStayed {
    /// The worktree's folder or the branch's name.
    pub name: String,
    /// Why, as a sentence.
    pub reason: String,
}

/// A device's clean-up list, or why the app has none.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CleanUpAnswer {
    /// What the device found.
    Listed {
        /// The list.
        list: Box<CleanUpList>,
    },
    /// The device's `maxd` is too old to clean up.
    TooOld,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::ids::{DeviceId, IdempotencyKey};
    use crate::message::{ActionOutcome, CLEAN_UP_SINCE};
    use crate::model::DeviceSettingChange;
    use crate::ClientMessage;

    #[test]
    fn what_is_left_out_reads_as_the_defaults() {
        let left_out: CleanUpSettings = serde_json::from_str("{}").unwrap();
        assert!(left_out.is_default());
        assert_eq!(left_out.in_range(), left_out);
        assert_eq!(left_out.mode, CleanUpMode::Automatic);
        // An older device can't be told of it.
        let change = DeviceSettingChange::CleanUp { value: left_out };
        assert_eq!(change.since(), CLEAN_UP_SINCE);
    }

    #[test]
    fn a_number_out_of_range_is_taken_as_the_nearest_in_range() {
        let low = CleanUpSettings {
            after_days: 0,
            build_days: 9_999,
            notice_gb: 0,
            ..CleanUpSettings::default()
        }
        .in_range();
        assert_eq!(
            (low.after_days, low.build_days, low.notice_gb),
            (CLEAN_UP_DAYS.0, CLEAN_UP_DAYS.1, CLEAN_UP_NOTICE_GB.0)
        );
    }

    #[test]
    fn a_request_reads_back_and_waits_for_its_version() {
        let ask = |call| ClientMessage::CleanUp {
            key: IdempotencyKey::derive("clean-up"),
            device: DeviceId::derive("mac"),
            call,
        };
        let remove = ask(CleanUpCall::Remove {
            worktrees: vec![CleanUpPick {
                path: "/code/app-wt/fix".into(),
                commit: "c0ffee".into(),
                reasons: vec![CleanUpReason::NotOurs],
            }],
        });
        for message in [ask(CleanUpCall::List), remove] {
            assert_eq!(message.since(), CLEAN_UP_SINCE);
            let sent = serde_json::to_value(&message).unwrap();
            assert_eq!(sent["type"], "clean_up");
            let back: ClientMessage = serde_json::from_value(sent).unwrap();
            assert_eq!(back, message);
        }
        const { assert!(CLEAN_UP_SINCE <= crate::PROTOCOL_VERSION) };
    }

    #[test]
    fn only_reading_the_list_changes_nothing() {
        assert!(!CleanUpCall::List.changes() && !CleanUpCall::LookAgain.changes());
        let confirm = CleanUpCall::Confirm {
            looked_at: Timestamp(1),
        };
        assert!(confirm.changes());
        assert!(CleanUpCall::BringBack {
            id: "a".into(),
            beside: false
        }
        .changes());
    }

    #[test]
    fn a_list_goes_out_with_its_reasons_by_kind() {
        let list = CleanUpList {
            worktrees: vec![CleanUpWorktree {
                path: "/code/app-wt/fix".into(),
                repo: "/code/app".into(),
                branch: Some("fix".into()),
                commit: "c0ffee".into(),
                standing: CleanUpStanding::Suggested,
                landed: Some(CleanUpLanded::Same {
                    into: "origin/main".into(),
                }),
                reasons: vec![CleanUpReason::NotOurs],
                changed_at: Timestamp(1),
                bytes: Some(5),
                build_bytes: None,
                title: None,
                clear_builds: false,
                builds: Vec::new(),
                said_done: false,
                kept: false,
            }],
            ..CleanUpList::default()
        };
        let sent = serde_json::to_value(ActionOutcome::CleanUp {
            list: Box::new(list.clone()),
        })
        .unwrap();
        assert_eq!(sent["status"], "clean_up");
        let row = &sent["list"]["worktrees"][0];
        assert_eq!(row["standing"], "suggested");
        assert_eq!(row["reasons"], json!([{"kind": "not_ours"}]));
        assert_eq!(
            row["landed"],
            json!({"kind": "same", "into": "origin/main"})
        );
        let back: CleanUpList = serde_json::from_value(sent["list"].clone()).unwrap();
        assert_eq!(back, list);
    }
}
