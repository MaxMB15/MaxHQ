// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Prints what each vendor's agent gets of MaxHQ's tools as one JSON
//! object, with the guidance under `on` and without it under `off`: the MCP
//! handshake and tool list for Claude Code and for a Cursor agent's session
//! key, and Codex's dynamic tools. The test in `scripts/guidance` serves it
//! to the real CLIs.

use maxhq_core::tools::{codex_tools, mcp, Mcp, Tool, GUIDANCE};
use serde_json::{json, Value};

/// The result `tools` answers the MCP request `method` with.
fn answer(method: &str, tools: &[Tool], guided: bool) -> Value {
    let request = json!({ "jsonrpc": "2.0", "id": 1, "method": method });
    match mcp(&request, "test", tools, guided) {
        Mcp::Answer(answer) => answer["result"].clone(),
        Mcp::Run { .. } => Value::Null,
    }
}

/// What an MCP client with `tools` reads.
fn server(tools: &[Tool], guided: bool) -> Value {
    json!({
        "initialize": answer("initialize", tools, guided),
        "tools": answer("tools/list", tools, guided)["tools"],
    })
}

/// What each vendor gets.
fn vendors(guided: bool) -> Value {
    let session: Vec<Tool> = Tool::ALL
        .into_iter()
        .filter(|tool| tool.for_session_key())
        .collect();
    let mut codex = json!({ "dynamicTools": codex_tools(&Tool::ALL) });
    if guided {
        codex["developerInstructions"] = GUIDANCE.into();
    }
    json!({
        "claude": server(&Tool::ALL, guided),
        "cursor": server(&session, guided),
        "codex": codex,
    })
}

fn main() {
    println!(
        "{:#}",
        json!({ "off": vendors(false), "on": vendors(true) })
    );
}
