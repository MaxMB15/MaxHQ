// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The MCP servers an agent's CLI is set up with, and whether each one's
//! tools reach the agent. Claude Code says so as each turn starts, and
//! Codex as each server starts. `maxd` keeps what they say on
//! [`crate::model::Agent::mcp`], and the app speaks up only about a server
//! that failed or needs a sign-in. Since
//! [`crate::message::MCP_STATUS_SINCE`].
//!
//! Nothing here holds a secret: a server is its name and its state, never
//! its command, address or variables, and what a CLI said about a failure
//! comes cut short with its addresses and tokens taken out.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

/// The MCP servers of an agent's CLI. In a box of its own on
/// [`crate::model::Agent`], which is copied for every line a CLI prints.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentMcp {
    /// The servers, in the CLI's order. One this build can't read is left
    /// out.
    #[serde(default, deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<McpServer>)]
    pub servers: Vec<McpServer>,
}

/// One MCP server of an agent's CLI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct McpServer {
    /// Its name, as the CLI's own commands take it. The text comes from a
    /// config file or a plugin, so quote it in a command.
    pub name: String,
    /// Whether its tools reach the agent.
    pub state: McpState,
    /// What the CLI said about a failure. Unset when it gave no reason, as
    /// Claude Code doesn't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub why: Option<McpFailure>,
    /// Whose it is, when you didn't set it up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own: Option<McpOwner>,
    /// Whether you dismissed the card about it, on any device. It comes
    /// back once the server's state changes.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub dismissed: bool,
}

impl McpServer {
    /// A server that is `state`, with nothing else known about it.
    #[must_use]
    pub fn new(name: impl Into<String>, state: McpState) -> Self {
        Self {
            name: name.into(),
            state,
            why: None,
            own: None,
            dismissed: false,
        }
    }

    /// Whether the agent goes without its tools and you can do something
    /// about it. The CLI's own servers come and go without you.
    #[must_use]
    pub fn in_trouble(&self) -> bool {
        matches!(self.state, McpState::NeedsSignIn | McpState::Failed)
            && self.own != Some(McpOwner::Cli)
    }
}

/// Whether an MCP server's tools reach the agent. A state this build
/// doesn't know leaves its server out of the list.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum McpState {
    /// They do.
    Connected,
    /// Not yet: it's still starting, or starts with the next message.
    Starting,
    /// Not until you sign in to it.
    NeedsSignIn,
    /// It didn't start, or stopped answering.
    Failed,
    /// It's turned off, or its start was called off.
    Off,
}

/// Why a server failed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum McpFailure {
    /// It didn't answer in time.
    TimedOut {
        /// How long the CLI waited.
        seconds: u32,
    },
    /// What the CLI said, in its own English words.
    Said {
        /// At most a line, without addresses' paths and anything that
        /// looks like a token.
        text: String,
    },
}

/// Whose a server is, when you didn't set it up.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum McpOwner {
    /// The CLI's own, such as the one Codex reaches ChatGPT's apps through.
    Cli,
    /// MaxHQ's, whose tools start and message other agents.
    Maxhq,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_server_that_works_is_its_name_and_state() {
        let server = McpServer::new("docs", McpState::Connected);
        let wire = serde_json::to_value(&server).unwrap();
        assert_eq!(wire, json!({"name": "docs", "state": "connected"}));
        assert_eq!(serde_json::from_value::<McpServer>(wire).unwrap(), server);
        assert!(!server.in_trouble());
    }

    #[test]
    fn a_server_says_why_it_failed_and_whose_it_is() {
        let server = McpServer {
            why: Some(McpFailure::TimedOut { seconds: 30 }),
            own: Some(McpOwner::Maxhq),
            dismissed: true,
            ..McpServer::new("maxhq", McpState::Failed)
        };
        let wire = serde_json::to_value(&server).unwrap();
        assert_eq!(
            wire,
            json!({
                "name": "maxhq", "state": "failed", "why": {"kind": "timed_out", "seconds": 30},
                "own": "maxhq", "dismissed": true,
            })
        );
        assert_eq!(serde_json::from_value::<McpServer>(wire).unwrap(), server);
        assert!(server.in_trouble());
    }

    #[test]
    fn only_a_failure_or_a_sign_in_you_can_help_is_trouble() {
        for (state, trouble) in [
            (McpState::Connected, false),
            (McpState::Starting, false),
            (McpState::NeedsSignIn, true),
            (McpState::Failed, true),
            (McpState::Off, false),
        ] {
            let mut server = McpServer::new("docs", state);
            assert_eq!(server.in_trouble(), trouble, "{state:?}");
            server.own = Some(McpOwner::Cli);
            assert!(!server.in_trouble(), "{state:?}");
        }
    }
}
