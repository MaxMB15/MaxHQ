// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Has a Codex login's model write a draft you asked for, in one turn of an
//! app-server of its own. The thread is ephemeral, so Codex writes no
//! rollout, and isolated, so the model is offered no tool and reads nothing
//! but what was sent. What a diff says can't make it do anything.
//!
//! A Codex from before isolated threads doesn't know the word and starts a
//! usual one. So everything that can be turned off by name is off too: the
//! features that act, web search, the program told of each turn's end, and
//! every MCP server its config has, which Codex would start with its keys. A
//! tool such a Codex still has stops the draft when the model reaches for it.

use std::path::Path;
use std::time::Duration;

use maxhq_os::fsmode;
use maxhq_protocol::drafts::DraftAsk;
use serde_json::{json, Value};

use super::app_server::{AppServer, Error, Method};

/// The folder under `maxd`'s data folder the thread works in, which stays
/// empty.
const FOLDER: &str = "draft-run";

/// Codex's features a draft goes without: everything that can act, and what
/// would add to the prompt.
const WITHOUT: [&str; 12] = [
    "apps",
    "browser_use",
    "computer_use",
    "goals",
    "hooks",
    "image_generation",
    "multi_agent",
    "plugins",
    "shell_tool",
    "tool_suggest",
    "unified_exec",
    "view_image",
];

/// What a model does without a tool. Anything else ends the draft.
const WORDS: [&str; 4] = ["agentMessage", "plan", "reasoning", "userMessage"];

/// Writes what `ask` says with the login in `home`, within `within`.
pub async fn write(
    program: &Path,
    home: &Path,
    ask: &DraftAsk,
    within: Duration,
) -> Result<String, String> {
    let folder = maxhq_core::paths::data_dir()
        .ok_or("Couldn't find maxd's own folder.")?
        .join(FOLDER);
    write_in(&folder, program, home, ask, within).await
}

async fn write_in(
    folder: &Path,
    program: &Path,
    home: &Path,
    ask: &DraftAsk,
    within: Duration,
) -> Result<String, String> {
    fsmode::private_dir_all(folder)
        .map_err(|error| format!("Couldn't use {}: {error}", folder.display()))?;
    let failed = |error: Error| format!("Codex couldn't write it: {error}");
    let mut server = AppServer::start_experimental(program, home)
        .await
        .map_err(failed)?;
    let written = tokio::time::timeout(within, turn(&mut server, folder, ask)).await;
    server.stop().await;
    let text = written
        .map_err(|_| "Codex took too long.".to_owned())?
        .map_err(failed)?;
    if text.trim().is_empty() {
        return Err("Codex wrote nothing.".to_owned());
    }
    Ok(text.trim().to_owned())
}

/// The last thing Codex says in the one turn of a new thread.
async fn turn(server: &mut AppServer, folder: &Path, ask: &DraftAsk) -> Result<String, Error> {
    let features: serde_json::Map<String, Value> = WITHOUT
        .iter()
        .map(|name| ((*name).to_owned(), false.into()))
        .collect();
    // Codex names the servers itself, from every file it reads them in. An
    // empty list would only add nothing to them.
    let config = json!({ "cwd": folder, "includeLayers": false });
    let config = server.call(Method::ReadConfig, config).await?;
    let servers: serde_json::Map<String, Value> = config["config"]["mcp_servers"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, _)| (name.clone(), json!({ "enabled": false })))
        .collect();
    let mut thread = json!({
        "cwd": folder,
        "ephemeral": true,
        // An isolated thread has to come with both instructions and no
        // environment.
        "isolatedDynamicTools": true,
        "environments": [],
        "baseInstructions": ask.system,
        "developerInstructions": "",
        "approvalPolicy": "never",
        "sandbox": "read-only",
        "config": {
            "features": features,
            "mcp_servers": servers,
            "notify": [],
            "web_search": "disabled",
            "project_doc_max_bytes": 0,
        },
    });
    if let Some(model) = &ask.model {
        thread["model"] = model.clone().into();
    }
    let started = server.call(Method::StartThread, thread).await?;
    let id = &started["thread"]["id"];
    let turn = json!({
        "threadId": id,
        "input": [{ "type": "text", "text": ask.text, "text_elements": [] }],
        "effort": "low",
    });
    server.call(Method::StartTurn, turn).await?;
    let mut text = String::new();
    loop {
        let message = server.next_message().await?;
        let params = &message["params"];
        match message["method"].as_str() {
            Some("item/started")
                if !params["item"]["type"]
                    .as_str()
                    .is_some_and(|kind| WORDS.contains(&kind)) =>
            {
                let why = "the model reached for a tool, so the draft was stopped";
                return Err(Error::Remote(why.to_owned()));
            }
            Some("item/completed") if params["item"]["type"] == "agentMessage" => {
                params["item"]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .clone_into(&mut text);
            }
            Some("turn/completed") => {
                let turn = &params["turn"];
                if turn["status"] == "completed" {
                    return Ok(text);
                }
                let why = turn["error"]["message"].as_str();
                return Err(Error::Remote(why.unwrap_or("the turn failed").to_owned()));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::app_server::tests::FakeHome;
    use super::*;

    const WITHIN: Duration = crate::testing::PROGRAM_WITHIN;

    fn ask() -> DraftAsk {
        DraftAsk {
            system: "Write a commit message.".into(),
            text: "The change, 1 files:\nmenu.ts +2 -1".into(),
            model: Some("gpt-5.6-luna".into()),
        }
    }

    /// Has the fake say `messages` once a turn starts, one a line.
    fn says(fake: &FakeHome, messages: &[Value]) {
        let lines: String = messages.iter().map(|line| format!("{line}\n")).collect();
        std::fs::write(fake.home.join("turn.jsonl"), lines).unwrap();
    }

    async fn run(fake: &FakeHome) -> Result<String, String> {
        let folder = fake.home.join("work");
        write_in(&folder, &fake.program, &fake.home, &ask(), WITHIN).await
    }

    #[tokio::test]
    async fn a_draft_is_one_turn_that_keeps_nothing_and_can_do_nothing() {
        let fake = FakeHome::new("codex-draft");
        let server = json!({ "command": "db-mcp", "env": { "KEY": "placeholder" } });
        fake.write(
            "config.json",
            &json!({"config": {"mcp_servers": {"db": server, "with.dot": server}}}),
        );
        let item = |text: &str| {
            json!({"method": "item/completed", "params": {
                "threadId": "t-1", "turnId": "u-1",
                "item": {"type": "agentMessage", "id": "m", "text": text},
            }})
        };
        says(
            &fake,
            &[
                item("Reading the change."),
                item("fix: keep the menu open\n"),
                json!({"method": "turn/completed", "params": {
                    "threadId": "t-1", "turn": {"id": "u-1", "status": "completed"},
                }}),
            ],
        );
        assert_eq!(run(&fake).await, Ok("fix: keep the menu open".to_owned()));
        let requests = fake.requests();
        let sent = |method: &str| {
            let found = requests.iter().find(|request| request["method"] == method);
            found.unwrap_or_else(|| panic!("no {method}"))["params"].clone()
        };
        assert_eq!(sent("initialize")["capabilities"]["experimentalApi"], true);
        let thread = sent("thread/start");
        assert_eq!(thread["ephemeral"], true);
        assert_eq!(thread["isolatedDynamicTools"], true);
        assert_eq!(thread["environments"], json!([]));
        // Off by name for a Codex that doesn't know isolated threads. A name
        // may have a dot in it.
        assert_eq!(
            thread["config"]["mcp_servers"],
            json!({"db": {"enabled": false}, "with.dot": {"enabled": false}})
        );
        assert_eq!(thread["config"]["notify"], json!([]));
        assert_eq!(thread["config"]["web_search"], "disabled");
        assert_eq!(thread["approvalPolicy"], "never");
        assert_eq!(thread["sandbox"], "read-only");
        assert_eq!(thread["model"], "gpt-5.6-luna");
        assert_eq!(thread["config"]["features"]["shell_tool"], false);
        assert_eq!(thread["config"]["features"]["unified_exec"], false);
        let turn = sent("turn/start");
        assert_eq!(turn["threadId"], "t-1");
        assert_eq!(turn["input"][0]["text"], ask().text);
        assert_eq!(fake.stops(), 1);
    }

    #[tokio::test]
    async fn a_draft_whose_model_reaches_for_a_tool_is_stopped() {
        let fake = FakeHome::new("codex-draft-tool");
        let started = |kind: &str| {
            json!({"method": "item/started", "params": {
                "threadId": "t-1", "turnId": "u-1", "item": {"type": kind, "id": "i"},
            }})
        };
        let ends = json!({"method": "turn/completed", "params": {
            "threadId": "t-1", "turn": {"id": "u-1", "status": "completed"},
        }});
        for kind in ["mcpToolCall", "commandExecution", "somethingNewer"] {
            says(&fake, &[started("reasoning"), started(kind), ends.clone()]);
            let failed = run(&fake).await.unwrap_err();
            assert!(failed.contains("reached for a tool"), "{kind}: {failed}");
        }
    }

    #[tokio::test]
    async fn a_turn_that_fails_says_why() {
        let fake = FakeHome::new("codex-draft-fails");
        says(
            &fake,
            &[json!({"method": "turn/completed", "params": {
                "threadId": "t-1",
                "turn": {"id": "u-1", "status": "failed", "error": {"message": "You've hit your usage limit."}},
            }})],
        );
        let failed = run(&fake).await.unwrap_err();
        assert!(failed.ends_with("You've hit your usage limit."), "{failed}");
        assert_eq!(fake.stops(), 1);
    }
}
