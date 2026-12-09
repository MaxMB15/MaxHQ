// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The slash commands an agent's CLI offers, which the composer lists when
//! a message starts with `/`. Each CLI says what it offers in its own way,
//! and `maxd` reads that into [`AgentCommands`]: Claude Code lists them when
//! it starts and again when they change, an ACP agent such as Cursor sends
//! them as a session update, and Codex's app-server lists none, so `maxd`
//! keeps the few it can carry out. A command the CLI only runs in its own
//! terminal is left out, and one MaxHQ does itself, such as picking the
//! model, runs MaxHQ's own control.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ids::AgentId;

/// The slash commands one agent's CLI offers, in the CLI's order. Since
/// [`crate::message::SLASH_COMMANDS_SINCE`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentCommands {
    /// The agent.
    pub agent: AgentId,
    /// What it offers. One this build can't read, such as one that runs a
    /// newer kind of action, is left out.
    #[serde(deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<SlashCommand>)]
    pub commands: Vec<SlashCommand>,
}

/// One slash command.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct SlashCommand {
    /// Its name without the slash, such as `compact`.
    pub name: String,
    /// Other names the CLI takes for it, which the menu matches too.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aliases: Vec<String>,
    /// What it does, as the CLI says, cut short when the CLI says a lot.
    pub description: String,
    /// What it takes after its name, such as `[instructions]`, or none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// Where it comes from.
    pub source: CommandSource,
    /// What picking it does.
    pub run: CommandRun,
}

/// Where a slash command comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CommandSource {
    /// The CLI's own.
    BuiltIn,
    /// The project's, from a file in its folder.
    Project,
    /// Yours, from your home folder.
    User,
    /// A plugin's.
    Plugin,
    /// A skill the CLI offers as a command.
    Skill,
    /// A prompt an MCP server offers.
    Mcp,
}

/// What picking a slash command does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CommandRun {
    /// Its name goes in the box as `/name `, and it's sent as a message
    /// with whatever you type after it.
    Text,
    /// Opens the model picker, which keeps MaxHQ's choice and the CLI's in
    /// step.
    Model,
    /// Opens the effort picker.
    Effort,
    /// Opens the permission mode picker.
    Permission,
    /// Starts a new agent in the project. The CLI's own would start a
    /// session this agent doesn't follow.
    NewAgent,
}
