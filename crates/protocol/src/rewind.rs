// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to one of your messages: what that would do, for
//! the dialog that asks, and what the timeline's marker says afterward. It
//! takes back the conversation only. What the agent did to files, commits
//! and other services stays, so the answer names it.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::context::InlineRef;
use crate::processes::AgentRunning;
use crate::timeline::{AttachmentRef, ItemId};

/// The most entries a [`RewindList`] names. Its count has them all.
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
    /// The files it edited in its folder, by path, each once.
    pub files: RewindList,
    /// The files it edited outside its folder, by path, each once.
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
