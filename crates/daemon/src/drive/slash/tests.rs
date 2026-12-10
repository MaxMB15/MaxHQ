// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::slash::{CommandRun, CommandSource, SlashCommand};
use serde_json::{json, Value};

use super::*;

/// The lines of a fixture in this module's folder.
fn lines(name: &str) -> Vec<Value> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("src/drive")
        .join(name);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("{}: {error}", path.display()))
        .lines()
        .filter(|line| !line.trim().is_empty())
        .map(|line| serde_json::from_str(line).expect("a JSON line"))
        .collect()
}

fn named<'a>(commands: &'a [SlashCommand], name: &str) -> &'a SlashCommand {
    commands
        .iter()
        .find(|command| command.name == name)
        .unwrap_or_else(|| panic!("no /{name}"))
}

fn names(commands: &[SlashCommand]) -> Vec<&str> {
    commands
        .iter()
        .map(|command| command.name.as_str())
        .collect()
}

#[test]
fn claude_lists_what_its_initialize_reply_offers_in_order() {
    let reply = &lines("slash/fixtures/claude.jsonl")[0];
    let commands = claude(&reply["response"]["response"]["commands"]).expect("a list");
    assert_eq!(
        names(&commands),
        [
            "release-notes",
            "review-pr",
            "lint-kit:fix",
            "planner",
            "mcp__docs__search",
            "clear",
            "compact",
            "context",
            "effort",
            "model",
            "usage",
        ]
    );
}

#[test]
fn claude_leaves_out_terminal_only_internal_and_stub_commands() {
    let reply = &lines("slash/fixtures/claude.jsonl")[0];
    let commands = claude(&reply["response"]["response"]["commands"]).expect("a list");
    for gone in [
        "color",
        "focus",
        "autocompact",
        "__remote-workflow",
        "workflow-launch-exec",
        "agents",
        "extra-usage",
    ] {
        assert!(
            !names(&commands).contains(&gone),
            "/{gone} should be left out"
        );
    }
}

#[test]
fn claude_reads_where_each_command_comes_from_and_drops_the_mark() {
    let reply = &lines("slash/fixtures/claude.jsonl")[0];
    let commands = claude(&reply["response"]["response"]["commands"]).expect("a list");

    let user = named(&commands, "release-notes");
    assert_eq!(user.source, CommandSource::User);
    assert_eq!(user.description, "Write the release notes for a tag.");
    assert_eq!(user.hint, None);

    let project = named(&commands, "review-pr");
    assert_eq!(project.source, CommandSource::Project);
    assert_eq!(project.description, "Review a pull request");
    assert_eq!(project.hint.as_deref(), Some("[number]"));

    let plugin = named(&commands, "lint-kit:fix");
    assert_eq!(plugin.source, CommandSource::Plugin);
    assert_eq!(plugin.description, "Fix the lint errors in a folder");

    let skill = named(&commands, "planner");
    assert_eq!(skill.source, CommandSource::Skill);
    assert_eq!(skill.aliases, ["anthropic-skills:planner"]);

    let mcp = named(&commands, "mcp__docs__search");
    assert_eq!(mcp.source, CommandSource::Mcp);
    assert_eq!(mcp.description, "Search the docs");
    assert_eq!(mcp.hint.as_deref(), Some("query"));

    let built_in = named(&commands, "compact");
    assert_eq!(built_in.source, CommandSource::BuiltIn);
    assert_eq!(
        built_in.hint.as_deref(),
        Some("<optional custom summarization instructions>")
    );
}

#[test]
fn claude_maps_model_effort_and_clear_to_maxhq_controls() {
    let reply = &lines("slash/fixtures/claude.jsonl")[0];
    let commands = claude(&reply["response"]["response"]["commands"]).expect("a list");
    assert_eq!(named(&commands, "model").run, CommandRun::Model);
    assert_eq!(named(&commands, "effort").run, CommandRun::Effort);
    let clear = named(&commands, "clear");
    assert_eq!(clear.run, CommandRun::NewAgent);
    assert_eq!(clear.aliases, ["reset", "new"]);
    assert_eq!(named(&commands, "compact").run, CommandRun::Text);
    assert_eq!(named(&commands, "usage").aliases, ["cost", "stats"]);
}

#[test]
fn claude_cuts_a_long_description() {
    let reply = &lines("slash/fixtures/claude.jsonl")[0];
    let commands = claude(&reply["response"]["response"]["commands"]).expect("a list");
    let skill = named(&commands, "planner");
    assert_eq!(skill.description.chars().count(), DESCRIPTION_LEN + 1);
    assert!(skill.description.ends_with('…'));
}

#[test]
fn claude_reads_commands_changed_too() {
    let line = &lines("slash/fixtures/claude.jsonl")[1];
    let commands = claude(&line["commands"]).expect("a list");
    assert_eq!(names(&commands), ["compact", "deploy-notes"]);
    assert_eq!(
        named(&commands, "deploy-notes").source,
        CommandSource::Project
    );
}

#[test]
fn claude_without_a_list_offers_none() {
    assert_eq!(claude(&Value::Null), None);
    assert_eq!(claude(&json!({"name": "compact"})), None);
}

#[test]
fn a_command_with_a_plugin_like_name_but_no_plugin_prefix_reads_its_mark() {
    let commands = claude(&json!([
        {"name": "team:triage", "description": "Sort the inbox (project)", "argumentHint": ""}
    ]))
    .expect("a list");
    assert_eq!(commands[0].source, CommandSource::Project);
    assert_eq!(commands[0].description, "Sort the inbox");
}

#[test]
fn cursor_lists_its_available_commands_update() {
    let line = &lines("acp/tests/fixtures/cursor/acp-live.jsonl")[5];
    let commands = acp(&line["msg"]["params"]["update"]);
    assert_eq!(names(&commands), ["review", "simplify"]);
    assert!(
        commands
            .iter()
            .all(|command| command.source == CommandSource::BuiltIn
                && command.run == CommandRun::Text)
    );
}

#[test]
fn cursor_reads_its_marks_and_hints() {
    let line = &lines("slash/fixtures/cursor.jsonl")[0];
    let commands = acp(&line["params"]["update"]);
    assert_eq!(
        names(&commands),
        [
            "simplify",
            "probe-cmd",
            "create-rule",
            "release-notes",
            "shell",
            "planner"
        ]
    );
    let user = named(&commands, "simplify");
    assert_eq!(user.source, CommandSource::User);
    assert!(!user.description.ends_with("(global)"));
    assert_eq!(named(&commands, "probe-cmd").source, CommandSource::Project);
    assert_eq!(
        named(&commands, "create-rule").source,
        CommandSource::BuiltIn
    );
    assert_eq!(
        named(&commands, "release-notes").source,
        CommandSource::Skill
    );
    let shell = named(&commands, "shell");
    assert_eq!(shell.source, CommandSource::BuiltIn);
    assert_eq!(shell.hint.as_deref(), Some("command to run"));
    assert!(named(&commands, "planner").description.ends_with('…'));
}

#[test]
fn an_acp_update_without_commands_offers_none() {
    assert!(acp(&json!({"sessionUpdate": "available_commands_update"})).is_empty());
}

#[test]
fn codex_offers_only_what_maxd_carries_out() {
    let commands = codex();
    assert_eq!(
        names(&commands),
        ["model", "permissions", "review", "compact", "new"]
    );
    assert_eq!(named(&commands, "model").run, CommandRun::Model);
    assert_eq!(named(&commands, "permissions").run, CommandRun::Permission);
    assert_eq!(named(&commands, "review").run, CommandRun::Text);
    assert_eq!(
        named(&commands, "review").hint.as_deref(),
        Some("[instructions]")
    );
    assert_eq!(named(&commands, "compact").run, CommandRun::Text);
    assert_eq!(named(&commands, "new").run, CommandRun::NewAgent);
}

#[test]
fn codex_runs_review_and_compact_through_the_app_server() {
    assert_eq!(codex_command("/review"), Some(CodexCommand::Review(None)));
    assert_eq!(
        codex_command("  /review \n"),
        Some(CodexCommand::Review(None))
    );
    assert_eq!(
        codex_command("/review only the parser"),
        Some(CodexCommand::Review(Some("only the parser".into())))
    );
    assert_eq!(codex_command("/compact"), Some(CodexCommand::Compact));
    assert_eq!(codex_command("/compact now"), None);
    assert_eq!(codex_command("/reviewing"), None);
    assert_eq!(codex_command("please /review"), None);
    assert_eq!(codex_command("/model"), None);
}

#[test]
fn codex_commands_ask_for_the_right_request() {
    let (method, params) = CodexCommand::Review(None).request("t1");
    assert_eq!(method, "review/start");
    assert_eq!(
        params,
        json!({"threadId": "t1", "target": {"type": "uncommittedChanges"}, "delivery": "inline"})
    );
    let (method, params) = CodexCommand::Review(Some("the tests".into())).request("t1");
    assert_eq!(method, "review/start");
    assert_eq!(
        params["target"],
        json!({"type": "custom", "instructions": "the tests"})
    );
    let (method, params) = CodexCommand::Compact.request("t1");
    assert_eq!(method, "thread/compact/start");
    assert_eq!(params, json!({"threadId": "t1"}));
}
