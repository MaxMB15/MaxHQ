// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What an agent shows of the MCP servers Codex starts for its thread.

use maxhq_protocol::mcp::{McpFailure, McpState};

use super::*;

/// Each server the agent shows, by name, with its state.
fn servers(run: &Run) -> Vec<(String, McpState)> {
    run.server
        .agent(THREAD)
        .expect("the agent")
        .mcp_servers()
        .iter()
        .map(|server| (server.name.clone(), server.state))
        .collect()
}

/// The states, as `servers` gives them.
fn all(states: &[(&str, McpState)]) -> Vec<(String, McpState)> {
    states
        .iter()
        .map(|(name, state)| ((*name).to_owned(), *state))
        .collect()
}

/// Codex tells how a server's start goes.
fn tells(run: &mut Run, name: &str, status: &str, error: Option<&str>) {
    let params = json!({"threadId": THREAD, "name": name, "environmentId": null, "status": status,
                        "durationMs": 40, "error": error, "failureReason": null});
    run.feed(&notification("mcpServer/startupStatus/updated", params));
}

/// The servers of the recorded thread, once they started.
const RECORDED: [(&str, McpState); 4] = [
    ("context7", McpState::NeedsSignIn),
    ("codex_apps", McpState::Connected),
    ("node_repl", McpState::Connected),
    ("cua_repl", McpState::Connected),
];

/// A thread whose first recorded turn ended.
fn one_turn() -> Run {
    let mut run = Run::started(None);
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();
    run
}

/// A turn that starts and ends.
fn turn(run: &mut Run, id: &str) {
    for (method, status) in [
        ("turn/started", "inProgress"),
        ("turn/completed", "completed"),
    ] {
        let turn = json!({ "id": id, "items": [], "status": status });
        run.feed(&notification(
            method,
            json!({ "threadId": THREAD, "turn": turn }),
        ));
    }
}

#[test]
fn the_recorded_thread_shows_each_server_as_it_starts() {
    let mut run = Run::started(None);
    run.feed_all(&fixture_lines("turn-image.jsonl", 3, 6));
    assert_eq!(
        servers(&run),
        all(&RECORDED.map(|(name, _)| (name, McpState::Starting)))
    );
    run.feed_all(&fixture("turn-image.jsonl")[6..]);
    assert_eq!(servers(&run), all(&RECORDED));
    let sent = agent_update(&run.take(), agent());
    assert!(sent.mcp_servers()[0].in_trouble());
    // Another turn says the same again.
    run.feed_all(&fixture("turn-steer.jsonl")[1..14]);
    assert_eq!(servers(&run), all(&RECORDED));
}

#[test]
fn a_server_that_fails_later_shows_why() {
    let mut run = one_turn();
    let error =
        "MCP client for `node_repl` failed to start: connection closed: initialize response";
    tells(&mut run, "node_repl", "failed", Some(error));
    let shown = agent_update(&run.take(), agent());
    let failed = &shown.mcp_servers()[2];
    assert_eq!(failed.state, McpState::Failed);
    assert_eq!(failed.why, Some(McpFailure::Said { text: error.into() }));
    tells(&mut run, "node_repl", "ready", None);
    assert_eq!(servers(&run), all(&RECORDED));
}

#[test]
fn a_server_removed_before_the_thread_loads_again_goes() {
    let mut run = one_turn();
    let unloaded = json!({ "threadId": THREAD, "status": { "type": "notLoaded" } });
    run.feed(&notification("thread/status/changed", unloaded));
    // An idle thread Codex let go still shows how its servers did.
    assert_eq!(servers(&run), all(&RECORDED));

    run.act(send(key(2), "again", SendMode::Queue));
    run.feed_all(&fixture("resume.jsonl"));
    tells(&mut run, "codex_apps", "starting", None);
    tells(&mut run, "codex_apps", "ready", None);
    turn(&mut run, "turn-again");
    assert_eq!(
        servers(&run),
        all(&[("codex_apps", McpState::Connected)]),
        "the others left the config"
    );
}

#[test]
fn a_maxd_that_restarts_keeps_what_codex_said() {
    let known = stored(&one_turn());
    let mut run = revive(met_again(&known), 1, &[]);
    run.feed_all(&fixture("turns-list.jsonl"));
    assert_eq!(servers(&run), all(&RECORDED));
    // This app-server had the thread loaded, so it names no server again.
    turn(&mut run, "turn-again");
    assert_eq!(servers(&run), all(&RECORDED));
}

#[test]
fn a_restart_you_ask_for_gives_a_server_in_trouble_another_try() {
    let mut run = one_turn();
    run.server.starts_over(agent());
    run.server.release(agent(), &mut run.fx);
    let mut waits = RECORDED;
    waits[0].1 = McpState::Starting;
    assert_eq!(servers(&run), all(&waits));
}
