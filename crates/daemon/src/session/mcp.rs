// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The cards about MCP servers you dismissed. A server in trouble shows a
//! card in its agent's conversation, and most servers are set up for a
//! whole login rather than for one agent. So a dismissed card stays away
//! for every agent on that login, new ones too, until the server connects
//! for one of them. After that it's news again.
//!
//! MaxHQ's own server is set up for each agent anew, and an agent without
//! it can't start or message others, so its card goes for that agent alone.

use std::collections::HashSet;

use maxhq_protocol::ids::{AccountId, AgentId};
use maxhq_protocol::mcp::{McpOwner, McpServer, McpState};
use maxhq_protocol::message::ActionOutcome;
use tracing::warn;
use uuid::Uuid;

use super::Manager;
use crate::db::Db;

/// The cards you dismissed: whose server, its name, and the state it was
/// in. The first is an account, or an agent for MaxHQ's own server.
pub(super) struct Dismissed(HashSet<(Uuid, String, McpState)>);

impl Dismissed {
    /// The cards dismissed before this run.
    pub(super) fn load(db: &Db) -> Self {
        Self(db.dismissed_mcp().unwrap_or_else(|err| {
            warn!(%err, "couldn't read the dismissed MCP cards");
            HashSet::new()
        }))
    }
}

/// Whose server it is, for the agent `lead` on `account`.
fn whose(lead: AgentId, account: AccountId, server: &McpServer) -> Uuid {
    match server.own {
        Some(McpOwner::Maxhq) => lead.0,
        _ => account.0,
    }
}

impl Manager {
    /// Marks the servers of the agent `lead` whose card you dismissed.
    pub(super) fn show_mcp(&self, lead: AgentId, account: AccountId, servers: &mut [McpServer]) {
        if self.dismissed_mcp.0.is_empty() {
            return;
        }
        for server in servers.iter_mut().filter(|server| server.in_trouble()) {
            let card = (
                whose(lead, account, server),
                server.name.clone(),
                server.state,
            );
            server.dismissed = self.dismissed_mcp.0.contains(&card);
        }
    }

    /// Forgets the dismissed cards of each server that connected since the
    /// agent `lead` last told of its servers, as `was`.
    pub(super) fn mcp_reported(&mut self, lead: AgentId, was: &[McpServer]) {
        if self.dismissed_mcp.0.is_empty() {
            return;
        }
        let Some(held) = self.held.get(&lead) else {
            return;
        };
        let account = held.account;
        let connected = |server: &&McpServer| server.state == McpState::Connected;
        let works: Vec<(Uuid, String)> = held
            .agent
            .mcp_servers()
            .iter()
            .filter(connected)
            .filter(|server| {
                !was.iter()
                    .filter(connected)
                    .any(|then| then.name == server.name)
            })
            .map(|server| (whose(lead, account, server), server.name.clone()))
            .collect();
        let mut forgot = false;
        for (whose, name) in works {
            let kept = self.dismissed_mcp.0.len();
            self.dismissed_mcp
                .0
                .retain(|(by, server, _)| (*by, server) != (whose, &name));
            if self.dismissed_mcp.0.len() == kept {
                continue;
            }
            forgot = true;
            if let Err(err) = self.db.forget_dismissed_mcp(whose, Some(&name)) {
                warn!(%err, "couldn't forget a dismissed MCP card");
            }
        }
        if forgot {
            self.publish_mcp(account);
        }
    }

    /// Dismisses the card about the servers in trouble of the agent
    /// `agent`, for every agent it counts for.
    pub(super) fn dismiss_mcp(&mut self, agent: AgentId) -> ActionOutcome {
        let lead = self.lead_of(agent);
        let Some(held) = self.held.get(&lead) else {
            return ActionOutcome::UnknownAgent;
        };
        let account = held.account;
        let cards: Vec<(Uuid, String, McpState)> = held
            .agent
            .mcp_servers()
            .iter()
            .filter(|server| server.in_trouble())
            .map(|server| {
                (
                    whose(lead, account, server),
                    server.name.clone(),
                    server.state,
                )
            })
            .collect();
        for card in cards {
            if let Err(err) = self.db.put_dismissed_mcp(card.0, &card.1, card.2) {
                warn!(%err, "couldn't store a dismissed MCP card");
            }
            self.dismissed_mcp.0.insert(card);
        }
        self.publish_mcp(account);
        ActionOutcome::Done
    }

    /// Forgets the cards you dismissed for the agent `lead` alone, once
    /// it's gone.
    pub(super) fn forget_mcp(&mut self, lead: AgentId) {
        let kept = self.dismissed_mcp.0.len();
        self.dismissed_mcp.0.retain(|(by, ..)| *by != lead.0);
        if self.dismissed_mcp.0.len() != kept
            && let Err(err) = self.db.forget_dismissed_mcp(lead.0, None)
        {
            warn!(%err, "couldn't forget an agent's dismissed MCP cards");
        }
    }

    /// Publishes the agents on `account` with a server in trouble.
    fn publish_mcp(&self, account: AccountId) {
        for (lead, held) in &self.held {
            if held.account == account && held.agent.mcp_servers().iter().any(McpServer::in_trouble)
            {
                self.publish(*lead);
            }
        }
    }
}
