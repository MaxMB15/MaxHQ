// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Search across the conversations of every agent on a device: what you
//! wrote and what the agents answered.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ids::AgentId;
use crate::time::Timestamp;
use crate::timeline::ItemId;

/// The most messages one search gives.
pub const MAX_HITS: usize = 30;

/// The most messages of one agent among them, so a long conversation
/// doesn't crowd out the others.
pub const MAX_HITS_PER_AGENT: usize = 3;

/// The longest query, in UTF-16 units once trimmed.
pub const MAX_QUERY: usize = 200;

/// What a search across a device's conversations found.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ConversationSearch {
    /// The messages that match, best first, and the newest first among
    /// equals. At most [`MAX_HITS`], and [`MAX_HITS_PER_AGENT`] of one
    /// agent.
    pub hits: Vec<ConversationHit>,
    /// Whether more messages match than `hits` holds.
    pub more: bool,
    /// How many conversations the device still has to read before it can
    /// search them. Asking again a little later finds what's in them.
    pub unread: u32,
    /// How many conversations can't be searched, such as one a container
    /// keeps that MaxHQ didn't start.
    pub left_out: u32,
    /// Whether the oldest messages were left out, since the index reached
    /// its size limit.
    pub older_left_out: bool,
    /// Whether a newer search from the same connection stopped this one,
    /// so it found nothing.
    pub replaced: bool,
}

/// A message that matches.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ConversationHit {
    /// The agent whose conversation it's in.
    pub agent: AgentId,
    /// The message.
    pub item: ItemId,
    /// When it was written, if the CLI said.
    pub at: Option<Timestamp>,
    /// Who wrote it.
    pub by: Speaker,
    /// How well it matches.
    pub fit: Fit,
    /// A short piece of the message around the match, in order, with
    /// secrets masked.
    pub excerpt: Vec<ExcerptSpan>,
    /// The first match as the message shows it, for going to it.
    pub text: String,
    /// Where `text` starts in the message as the app shows it, in UTF-16
    /// units with each run of whitespace as one.
    pub position: u32,
}

/// Who wrote a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Speaker {
    /// You, or an agent or a task that wrote in your place.
    User,
    /// The agent.
    Agent,
}

/// How well a message matches, worst first.
#[derive(
    Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Fit {
    /// It has every word, one of them only inside another word.
    Inside,
    /// It has every word, each at the start of a word.
    Words,
    /// It has the words in a row, as you typed them.
    Phrase,
}

/// A run of an excerpt's text.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ExcerptSpan {
    /// The text.
    pub text: String,
    /// Whether it's part of a match.
    pub hit: bool,
}
