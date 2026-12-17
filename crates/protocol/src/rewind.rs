// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to one of your messages: what that would do, for
//! the dialog that asks, and what the timeline's marker says afterward. It
//! takes back the conversation, and the files its turns changed as far as
//! MaxHQ saved them. What the agent did to commits and other services
//! stays, so the answer names it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::context::InlineRef;
use crate::ids::AgentId;
use crate::processes::AgentRunning;
use crate::timeline::{AttachmentRef, ItemId};

/// The most entries a [`RewindList`] names, and any other list here. Its
/// count has them all.
pub const MAX_LISTED: usize = 200;

/// What taking an agent back to just before one of your messages does.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindPlan {
    /// The message's text, for the composer, with U+FFFC where each placed
    /// ref sits.
    pub text: String,
    /// The refs in the text, in text order.
    pub refs: Vec<InlineRef>,
    /// The files sent with it. Each can go with the next message as it is.
    pub attachments: Vec<AttachmentRef>,
    /// How many of the agent's replies go, the one to this message
    /// included.
    pub replies: u32,
    /// How many of your messages after this one go with them.
    pub messages: u32,
    /// What the agent still has of the conversation before the message.
    pub session: RewindSession,
    /// Whether the agent asks again for what you allowed for its session,
    /// since a copy forgets those answers.
    pub asks_again: bool,
    /// What already happened and stays as it is.
    pub stays: RewindStays,
    /// What it does to the files in the agent's checkout, or none from a
    /// `maxd` that can't put them back. Since
    /// [`crate::message::REWIND_FILES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<RewindFiles>,
}

/// What an agent has of the conversation before the message it went back
/// to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RewindSession {
    /// All of it: the CLI copies its session up to there.
    Copy,
    /// Nothing, since the message was the first. A new session starts.
    Fresh,
    /// The parts that fit in front of your next message, without its
    /// thinking, what tools gave back or attached files. The CLI can't
    /// copy its session up to there, so a new one starts.
    Summary,
}

/// What an agent did after the message, which going back doesn't undo. It
/// comes from the timeline, so a commit or a push is found by the command
/// that made it, and what a command did to another service can't be known.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindStays {
    /// The commands it ran.
    pub commands: RewindList,
    /// The commits those made. The text is the short hash and the subject,
    /// or the command when git printed neither.
    pub commits: RewindList,
    /// The commands that pushed.
    pub pushes: RewindList,
    /// The pull and merge requests it opened. The text is the link.
    pub pulls: RewindList,
    /// The agents it started or wrote to. The text is what it did.
    pub messages: RewindList,
    /// Calls to tools of MCP servers other than MaxHQ's own, which may have
    /// changed something elsewhere. The text is the server and the tool.
    pub tools: RewindList,
    /// The sub-agents it ran, whose own work isn't in the other lists.
    pub subagents: RewindList,
    /// The files it edited in its folder, by path, each once. Those that
    /// [`RewindPlan::files`] puts back at first aren't among them, and
    /// neither are those that are as they were.
    pub files: RewindList,
    /// The files it edited outside its folder, by path, each once, with the
    /// same left out.
    pub outside: RewindList,
    /// What it started that still runs, or none when nothing does.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<AgentRunning>,
    /// Whether going back stops what still runs: the agent's own CLI stops
    /// and takes its background commands along. A Codex agent's go on.
    pub running_stops: bool,
}

/// One kind of thing an agent did: how many, and the first
/// [`MAX_LISTED`], oldest first. What stayed the last time you took it back
/// counts too, but isn't named, since its items went then.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindList {
    /// How many there are.
    pub count: u32,
    /// Each, with the item that shows it.
    pub items: Vec<RewindItem>,
}

/// One thing an agent did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindItem {
    /// The item that shows it.
    pub item: ItemId,
    /// One line that says what it was.
    pub text: String,
}

/// What going back does to the files in the agent's checkout. Since
/// [`crate::message::REWIND_FILES_SINCE`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RewindFiles {
    /// They all stay as they are, and why.
    Stay {
        /// Why.
        why: RewindFilesStay,
    },
    /// These aren't as they were before the message. None of the lists has
    /// any when they all are.
    Changed {
        /// Names these lists in a [`RewindPick`], for as long as `maxd`
        /// keeps them. A list it no longer has is read again.
        list: String,
        /// The ones that go back at first: only the agent's own turns
        /// changed them.
        back: RewindFileList,
        /// The ones that stay at first, since they may hold someone else's
        /// work. Each can go back when you say so.
        ask: RewindFileList,
        /// The ones that stay whatever you say, since MaxHQ never saved
        /// them, as far as a turn that goes changed them.
        unsaved: RewindUnsavedList,
    },
}

/// Why none of an agent's files can go back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RewindFilesStay {
    /// The agent works in a container, whose files aren't saved yet.
    Container,
    /// Its folder isn't in a git checkout.
    NoCheckout,
    /// Saving files is off.
    Off,
    /// The repository's git settings wait for your yes, which looking at
    /// its changes asks for.
    NeedsYes,
    /// There's no save from just before the message: it's from before MaxHQ
    /// saved files here, or the save was old or deleted.
    NoSave,
    /// The files are still being saved.
    Saving,
    /// The checkout has more files than the device saves.
    TooMany {
        /// How many, when they could be counted.
        files: Option<u32>,
    },
    /// Its files take more than the device may keep.
    NoRoom,
    /// The device's disk is almost full.
    DiskFull,
    /// The save is there, but part of it is missing or was changed.
    Damaged,
    /// Other agents work in the same checkout.
    Working {
        /// Which ones.
        agents: Vec<RewindAgentName>,
    },
    /// Git is in the middle of something there.
    UnderWay {
        /// What.
        what: RewindUnderWay,
    },
    /// The checkout is on another branch than it was. None stands for no
    /// branch.
    Branch {
        /// The branch then.
        then: Option<String>,
        /// The branch now.
        now: Option<String>,
    },
    /// The agent works in another checkout than it did then.
    Elsewhere {
        /// The checkout's folder then.
        folder: String,
    },
    /// Something went wrong.
    Failed {
        /// What.
        reason: String,
    },
}

/// What git is in the middle of in a checkout.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RewindUnderWay {
    /// A merge.
    Merge,
    /// A rebase, or patches from mail.
    Rebase,
    /// A cherry-pick.
    CherryPick,
    /// A revert.
    Revert,
    /// None of these, but files are in conflict.
    Conflict,
}

/// An agent that worked in the same checkout.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindAgentName {
    /// The agent.
    pub agent: AgentId,
    /// Its title, or none when it's gone.
    pub title: Option<String>,
}

/// Files that can go back: how many, and the first [`MAX_LISTED`] by path.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindFileList {
    /// How many there are.
    pub count: u32,
    /// Each.
    pub files: Vec<RewindFile>,
}

/// A file that isn't as it was before the message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindFile {
    /// Its number in the lists, which a [`RewindPick`] goes by. Two names
    /// that aren't Unicode can look the same.
    pub id: u32,
    /// Its path from the checkout's top folder, with `/` between the parts.
    pub path: String,
    /// What going back does to it.
    pub change: RewindChange,
    /// Who changed it since.
    pub by: RewindBy,
    /// Whether one of the agent's edits names it. A file none does was
    /// changed by a command, or by you during a turn.
    pub edited: bool,
}

/// What going back does to a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RewindChange {
    /// It gets its old contents again.
    Change,
    /// It's gone and comes back.
    Make,
    /// It's new and goes.
    Remove,
}

/// Who changed a file since a message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "who", rename_all = "snake_case")]
pub enum RewindBy {
    /// Only the agent's turns did.
    Turns,
    /// It changed between the agent's turns or after the last one too.
    Since,
    /// It changed in a turn while these agents worked there too.
    Others {
        /// The other agents.
        agents: Vec<RewindAgentName>,
    },
    /// Nobody can tell, since the files around a turn weren't saved, or not
    /// in time.
    Unknown,
}

/// Files that were never saved: how many, and the first [`MAX_LISTED`] by
/// path.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindUnsavedList {
    /// How many there are.
    pub count: u32,
    /// Each.
    pub files: Vec<RewindUnsaved>,
}

/// A file that was never saved, so it can't go back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindUnsaved {
    /// Its path from the checkout's top folder, with `/` between the parts.
    pub path: String,
    /// Why it wasn't saved.
    pub why: RewindUnsavedWhy,
}

/// Why a file isn't saved.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RewindUnsavedWhy {
    /// It looks like it holds a secret.
    Secret,
    /// It's too large.
    TooLarge,
    /// It's in a submodule or another repository.
    Repository,
    /// Git ignores it.
    Ignored,
    /// The disk wouldn't let it be read.
    Unreadable,
    /// It kept changing while it was read.
    Changing,
}

/// Which files go back with the conversation, from the lists of a
/// [`RewindFiles::Changed`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindPick {
    /// The lists' name.
    pub list: String,
    /// Whether the files in `back` go, those it has no room to name
    /// included.
    pub back: bool,
    /// The ones in `back` that stay after all.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub except: Vec<u32>,
    /// Any others that go back.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also: Vec<u32>,
}

/// How files went back with a conversation, or came back when that was
/// undone.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewoundFiles {
    /// How far they are.
    pub state: RewoundState,
    /// How many are as they should be.
    pub put: u32,
    /// How many still wait, once `maxd` stopped halfway.
    pub waiting: u32,
    /// The ones that were to go and stayed as they were.
    pub left: RewindLeftList,
}

/// How far files that go back are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RewoundState {
    /// They're being written.
    Writing,
    /// It's over.
    Done,
    /// `maxd` stopped halfway, as they went back or as you undid that.
    /// While the line offers Undo, [`crate::ClientMessage::FinishRewind`]
    /// puts the rest of them back, and [`crate::ClientMessage::UndoRewind`]
    /// takes it all back.
    CutShort,
}

/// Files that stayed as they were: how many, and the first [`MAX_LISTED`]
/// by path.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindLeftList {
    /// How many there are.
    pub count: u32,
    /// Each.
    pub files: Vec<RewindLeft>,
}

/// A file that was to go back and stayed as it was.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindLeft {
    /// Its path from the checkout's top folder, with `/` between the parts.
    pub path: String,
    /// Why it stayed.
    pub why: RewindLeftWhy,
}

/// Why a file stayed as it was.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RewindLeftWhy {
    /// It isn't what the list showed any more, or something else has its
    /// name.
    Changed,
    /// Something stands in its way: a folder at its name, or a link or a
    /// file where one of its folders was.
    Blocked,
    /// It's in another repository now, or leads to git's own files.
    Repository,
    /// It has a second name, a hard link, which would keep the other
    /// contents.
    Linked,
    /// The disk is full.
    NoRoom,
    /// The disk wouldn't let it be written, or it belongs to another user.
    Denied,
    /// What was saved of it is missing or isn't what was saved.
    Damaged,
    /// Another agent started to work in the checkout.
    Working,
    /// It was written at the last moment, twice. The first version is
    /// beside it under another name.
    Kept {
        /// That name.
        name: String,
    },
    /// Something else went wrong.
    Failed {
        /// What.
        reason: String,
    },
}

/// How many of each thing stayed when an agent went back, as
/// [`RewindStays`] lists them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RewindCounts {
    /// Commands it ran.
    pub commands: u32,
    /// Commits those made.
    pub commits: u32,
    /// Commands that pushed.
    pub pushes: u32,
    /// Pull and merge requests it opened.
    pub pulls: u32,
    /// Agents it started or wrote to.
    pub messages: u32,
    /// Calls to other MCP servers' tools.
    pub tools: u32,
    /// Sub-agents it ran.
    pub subagents: u32,
    /// Files it edited in its folder.
    pub files: u32,
    /// Files it edited outside its folder.
    pub outside: u32,
}

impl RewindStays {
    /// How many of each there are.
    #[must_use]
    pub fn counts(&self) -> RewindCounts {
        RewindCounts {
            commands: self.commands.count,
            commits: self.commits.count,
            pushes: self.pushes.count,
            pulls: self.pulls.count,
            messages: self.messages.count,
            tools: self.tools.count,
            subagents: self.subagents.count,
            files: self.files.count,
            outside: self.outside.count,
        }
    }
}

impl RewindStays {
    /// Counts what stayed an earlier time too, whose items are gone.
    pub fn recount(&mut self, before: &RewindCounts) {
        for (list, count) in [
            (&mut self.commands, before.commands),
            (&mut self.commits, before.commits),
            (&mut self.pushes, before.pushes),
            (&mut self.pulls, before.pulls),
            (&mut self.messages, before.messages),
            (&mut self.tools, before.tools),
            (&mut self.subagents, before.subagents),
            (&mut self.files, before.files),
            (&mut self.outside, before.outside),
        ] {
            list.count = list.count.saturating_add(count);
        }
    }
}

impl RewindList {
    /// Adds one thing, named while there's room.
    pub fn add(&mut self, item: &ItemId, text: String) {
        self.count = self.count.saturating_add(1);
        if self.items.len() < MAX_LISTED {
            self.items.push(RewindItem {
                item: item.clone(),
                text,
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_counts_past_what_it_names() {
        let mut list = RewindList::default();
        for n in 0..MAX_LISTED + 5 {
            list.add(&ItemId(n.to_string()), format!("command {n}"));
        }
        assert_eq!(list.items.len(), MAX_LISTED);
        assert_eq!(list.count as usize, MAX_LISTED + 5);
        let stays = RewindStays {
            commands: list,
            ..RewindStays::default()
        };
        assert_eq!(stays.counts().commands as usize, MAX_LISTED + 5);
        assert_eq!(stays.counts().commits, 0);

        let mut twice = stays.clone();
        twice.recount(&stays.counts());
        assert_eq!(twice.commands.count, 2 * stays.commands.count);
        assert_eq!(twice.commands.items, stays.commands.items);
    }
}
