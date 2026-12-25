// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The cards about MCP servers in trouble, dismissed for a whole login and
//! back once a server worked in between.

use maxhq_protocol::mcp::{AgentMcp, McpOwner, McpServer, McpState};

use super::*;

/// The agent's CLI says its servers are `servers`.
async fn tells(h: &Harness, agent: AgentId, session: SessionId, servers: &[McpServer]) {
    let mut reported = h.reported(agent, Activity::Idle);
    reported.mcp = Some(Box::new(AgentMcp {
        servers: servers.to_vec(),
    }));
    let say = Say {
        agents: vec![reported],
        ..Say::default()
    };
    h.say(session, &say).await;
}

/// Each server clients see the agent with, once it's back after a restart:
/// its name, its state and whether its card is dismissed.
fn shown(h: &Harness, agent: AgentId) -> Vec<(String, McpState, bool)> {
    let Some(Entity::Agent(agent)) = h.hub.get(&EntityKey::Agent(agent)) else {
        return Vec::new();
    };
    agent
        .mcp_servers()
        .iter()
        .map(|server| (server.name.clone(), server.state, server.dismissed))
        .collect()
}

/// Waits until clients see the agent with this one server.
async fn sees(h: &Harness, agent: AgentId, name: &str, state: McpState, dismissed: bool) {
    let want = [(name.to_owned(), state, dismissed)];
    eventually("the server", || shown(h, agent) == want).await;
}

async fn dismiss(h: &mut Harness, agent: AgentId) -> ActionOutcome {
    h.act(|key| ClientMessage::DismissMcp { key, agent }).await
}

#[tokio::test]
async fn a_dismissed_card_stays_away_for_the_whole_login_until_the_server_works() {
    let mut h = Harness::new();
    let docs = |state| [McpServer::new("docs", state)];
    let (first, one) = h.start_claude(Some("hi")).await;
    tells(&h, first, one, &docs(McpState::NeedsSignIn)).await;
    sees(&h, first, "docs", McpState::NeedsSignIn, false).await;

    assert_eq!(dismiss(&mut h, first).await, ActionOutcome::Done);
    sees(&h, first, "docs", McpState::NeedsSignIn, true).await;
    // Another agent on the login has the same server, so it's no news.
    let (second, two) = h.start_claude(Some("hi")).await;
    tells(&h, second, two, &docs(McpState::NeedsSignIn)).await;
    sees(&h, second, "docs", McpState::NeedsSignIn, true).await;
    // Another state is.
    tells(&h, second, two, &docs(McpState::Failed)).await;
    sees(&h, second, "docs", McpState::Failed, false).await;

    // Once it works for one of them, both cards are news again.
    tells(&h, second, two, &docs(McpState::Connected)).await;
    sees(&h, second, "docs", McpState::Connected, false).await;
    sees(&h, first, "docs", McpState::NeedsSignIn, false).await;
    tells(&h, second, two, &docs(McpState::NeedsSignIn)).await;
    sees(&h, second, "docs", McpState::NeedsSignIn, false).await;
}

#[tokio::test]
async fn a_dismissed_card_survives_a_restart() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("hi")).await;
    tells(
        &h,
        agent,
        session,
        &[McpServer::new("db", McpState::Failed)],
    )
    .await;
    sees(&h, agent, "db", McpState::Failed, false).await;
    assert_eq!(dismiss(&mut h, agent).await, ActionOutcome::Done);
    sees(&h, agent, "db", McpState::Failed, true).await;

    h.restart().await;
    sees(&h, agent, "db", McpState::Failed, true).await;
}

#[tokio::test]
async fn maxhqs_own_server_is_dismissed_for_one_agent_alone() {
    let mut h = Harness::new();
    let own = McpServer {
        own: Some(McpOwner::Maxhq),
        ..McpServer::new("maxhq", McpState::Failed)
    };
    let (first, one) = h.start_claude(Some("hi")).await;
    tells(&h, first, one, std::slice::from_ref(&own)).await;
    sees(&h, first, "maxhq", McpState::Failed, false).await;
    assert_eq!(dismiss(&mut h, first).await, ActionOutcome::Done);
    sees(&h, first, "maxhq", McpState::Failed, true).await;

    let (second, two) = h.start_claude(Some("hi")).await;
    tells(&h, second, two, std::slice::from_ref(&own)).await;
    sees(&h, second, "maxhq", McpState::Failed, false).await;

    let gone = AgentId::derive("gone");
    assert_eq!(dismiss(&mut h, gone).await, ActionOutcome::UnknownAgent);
}
