// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the lead shows of the MCP servers its CLI lists.

use maxhq_protocol::mcp::{McpOwner, McpState};

use super::*;

/// Each server the lead shows, by name, with its state.
fn servers(run: &Run) -> Vec<(&str, McpState)> {
    run.lead()
        .mcp_servers()
        .iter()
        .map(|server| (server.name.as_str(), server.state))
        .collect()
}

/// The line a turn starts with, listing `servers` by name and status.
fn init(servers: &[(&str, &str)]) -> Value {
    let list: Vec<Value> = servers
        .iter()
        .map(|(name, status)| json!({"name": name, "status": status, "source": "user"}))
        .collect();
    system("init", json!({"mcp_servers": list}))
}

#[test]
fn the_recorded_session_shows_its_servers_as_each_turn_lists_them() {
    let mut run = Run::new();
    let first = run
        .records
        .iter()
        .position(|record| record["msg"]["subtype"] == "init")
        .expect("a turn starts");
    run.play(0..=first);
    let sign_in = ("plugin:context7:context7", McpState::NeedsSignIn);
    assert_eq!(servers(&run), [sign_in]);
    // The account's own connectors are up by the next turn.
    run.play(first + 1..=LAST);
    assert_eq!(
        servers(&run),
        [
            sign_in,
            ("claude.ai Claude Docs", McpState::Connected),
            ("claude.ai Google Drive", McpState::Connected),
        ]
    );
}

#[test]
fn a_server_that_changes_between_turns_changes_with_the_next_one() {
    let mut run = Run::full();
    run.feed(init(&[
        ("docs", "connected"),
        ("db", "failed"),
        ("mail", "pending"),
    ]));
    assert_eq!(
        servers(&run),
        [
            ("docs", McpState::Connected),
            ("db", McpState::Failed),
            ("mail", McpState::Starting),
        ]
    );
    run.feed(init(&[
        ("docs", "needs-auth"),
        ("db", "connected"),
        ("mail", "connected"),
    ]));
    assert_eq!(
        servers(&run),
        [
            ("docs", McpState::NeedsSignIn),
            ("db", McpState::Connected),
            ("mail", McpState::Connected),
        ]
    );
}

#[test]
fn maxhqs_own_server_shows_as_maxhqs() {
    let mut run = Run::full();
    run.feed(system(
        "init",
        json!({"mcp_servers": [{"name": "maxhq", "status": "failed", "source": "sdk"}]}),
    ));
    let server = &run.lead().mcp_servers()[0];
    assert_eq!(server.own, Some(McpOwner::Maxhq));
    assert!(server.in_trouble());
}

/// The agent as `maxd` stored it with a server that failed.
fn stored() -> Agent {
    let mut run = Run::full();
    run.feed(init(&[("docs", "connected"), ("db", "failed")]));
    run.lead().clone()
}

#[test]
fn a_maxd_that_restarts_keeps_what_the_cli_said() {
    let mut run = Run::new();
    run.driver.met_again(&stored());
    run.connect(false, &[]);
    assert_eq!(
        servers(&run),
        [("docs", McpState::Connected), ("db", McpState::Failed)]
    );
}

#[test]
fn a_cli_that_starts_again_tries_a_failed_server_again() {
    let mut run = Run::new();
    run.driver.met_again(&stored());
    run.connect(true, &[]);
    assert_eq!(
        servers(&run),
        [("docs", McpState::Connected), ("db", McpState::Starting)]
    );
    // It comes back without the server you removed meanwhile.
    run.feed(init(&[("docs", "connected")]));
    assert_eq!(servers(&run), [("docs", McpState::Connected)]);
}
