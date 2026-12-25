// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Sub-agents that end without their call's result: stopped with TaskStop,
//! cut off with their lead's CLI, or ended before a restart, when only the
//! transcript tells.

use maxhq_core::names;
use maxhq_protocol::model::Activity;
use maxhq_protocol::timeline::ItemStatus;
use serde_json::{json, Value};

use super::*;
use crate::observe::claude::time::parse_iso8601;

/// A run in the middle of its first turn, before any tool call.
fn mid_turn() -> Run {
    let mut run = Run::new();
    run.play(0..=14);
    run
}

/// Starts a sub-agent in the background, as the Agent call `call` that
/// the CLI calls task `task`.
pub(super) fn launch(run: &mut Run, call: &str, task: &str, title: &str) -> AgentId {
    let input = json!({"description": title, "prompt": "Build it.", "run_in_background": true});
    run.feed(tool_use(call, "Agent", input));
    let started = json!({"task_id": task, "tool_use_id": call, "description": title,
        "task_type": "local_agent", "is_backgrounded": true});
    run.feed(system("task_started", started));
    run.feed(tool_result(
        call,
        "Async agent launched successfully.",
        json!({"status": "async_launched", "agentId": task}),
    ));
    names::subagent(lead(), task)
}

/// How the CLI tells a task was stopped with TaskStop: the task's status
/// patched to killed, then its notification.
pub(super) fn stopped(run: &mut Run, call: &str, task: &str) -> Effects {
    let mut fx = run.feed(system(
        "task_updated",
        json!({"task_id": task, "patch": {"status": "killed", "end_time": 1}}),
    ));
    let notified = run.feed(system(
        "task_notification",
        json!({"task_id": task, "tool_use_id": call, "status": "stopped", "summary": "Build it"}),
    ));
    merge(&mut fx, notified);
    fx
}

#[test]
fn a_sub_agent_stopped_with_task_stop_ends_and_leaves_the_count() {
    let mut run = mid_turn();
    let desktop = launch(&mut run, "toolu_desk", "a596", "Desktop screens");
    let phone = launch(&mut run, "toolu_phone", "ac12", "Phone screens");
    assert_eq!(run.lead().activity, Activity::BusyInSubagents);
    assert!(run.screen.agents.contains_key(&desktop));

    let fx = stopped(&mut run, "toolu_phone", "ac12");
    assert_eq!(fx.gone, [phone]);
    let fx = stopped(&mut run, "toolu_desk", "a596");
    assert_eq!(fx.gone, [desktop]);
    let left: Vec<AgentId> = run
        .screen
        .agents
        .keys()
        .copied()
        .filter(|agent| *agent != lead())
        .collect();
    assert!(left.is_empty(), "{left:?}");
    assert_eq!(run.lead().activity, Activity::Busy);
    assert_eq!(
        run.screen.item("claude:toolu_desk").status,
        ItemStatus::Canceled
    );
}

#[test]
fn a_lead_that_stops_while_sub_agents_run_ends_them() {
    let mut run = mid_turn();
    let one = launch(&mut run, "toolu_one", "a111", "First");
    let two = launch(&mut run, "toolu_two", "a222", "Second");
    let fx = run.exit(Some(143), None, "");
    let mut gone = fx.gone.clone();
    gone.sort();
    let mut both = vec![one, two];
    both.sort();
    assert_eq!(gone, both);
    assert!(!run.screen.agents.contains_key(&one));
    assert!(!run.screen.agents.contains_key(&two));
}

/// Transcript records for a lead that started sub-agent `a596` and then
/// stopped it, and started `ac12`, which still ran when `maxd` stopped.
fn transcript_lines() -> Vec<Value> {
    let launch = |call: &str, at: &str| {
        json!({"type": "assistant", "uuid": format!("u-{call}"), "timestamp": at, "sessionId": SESSION,
        "message": {"id": format!("msg_{call}"), "role": "assistant", "model": "claude-opus-5-5", "content": [
            {"type": "tool_use", "id": call, "name": "Agent",
                "input": {"description": "Build", "prompt": "Build it.", "run_in_background": true}}
        ]}})
    };
    let launched = |call: &str, agent: &str, at: &str| {
        json!({"type": "user", "uuid": format!("r-{call}"), "timestamp": at, "sessionId": SESSION,
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": call, "content": "Async agent launched successfully."}
            ]},
            "toolUseResult": {"isAsync": true, "status": "async_launched", "agentId": agent}})
    };
    let killed = "<task-notification>\n<task-id>a596</task-id>\n<tool-use-id>toolu_desk</tool-use-id>\n<status>killed</status>\n<summary>Agent \"Build\" was stopped</summary>\n</task-notification>";
    vec![
        launch("toolu_desk", "2026-12-14T22:47:15.000Z"),
        launched("toolu_desk", "a596", "2026-12-14T22:47:15.300Z"),
        launch("toolu_phone", "2026-12-14T22:47:16.000Z"),
        launched("toolu_phone", "ac12", "2026-12-14T22:47:16.300Z"),
        json!({"type": "attachment", "uuid": "n-1", "timestamp": "2026-12-14T22:56:17.508Z", "sessionId": SESSION,
            "attachment": {"type": "queued_command", "prompt": killed, "commandMode": "task-notification"}}),
    ]
}

/// A driver after a restart, over a config folder whose transcript has
/// `lines`.
pub(super) fn restarted(lines: &[Value]) -> Run {
    let config = TempDir::new();
    let folder = config.path().join("projects").join(PROJECT);
    fs::create_dir_all(&folder).expect("a projects folder");
    let text: Vec<String> = lines.iter().map(Value::to_string).collect();
    fs::write(
        folder.join(format!("{SESSION}.jsonl")),
        text.join("\n") + "\n",
    )
    .expect("a transcript");
    let records = records();
    let now = stamp(&records[0]);
    Run::with(config, Vec::new(), now, records)
}

#[test]
fn a_restart_tells_the_sub_agents_the_transcript_says_ended() {
    let mut run = restarted(&transcript_lines());
    // The first line that names the session reads the transcript.
    let fx = run.play(0..=14);
    let stopped_at = parse_iso8601("2026-12-14T22:56:17.508Z").expect("a time");
    assert_eq!(fx.ended, [(names::subagent(lead(), "a596"), stopped_at)]);
    assert!(fx.gone.is_empty());
}

#[test]
fn a_sub_agent_from_before_a_restart_is_told_ended_when_its_task_ends() {
    let mut run = restarted(&transcript_lines());
    run.play(0..=14);
    // `ac12` ran on unseen, since no line started it in this driver.
    let fx = run.feed(system(
        "task_updated",
        json!({"task_id": "ac12", "patch": {"status": "killed"}}),
    ));
    assert_eq!(fx.ended.len(), 1);
    assert_eq!(fx.ended[0].0, names::subagent(lead(), "ac12"));
    // A background command's end is no sub-agent's.
    let fx = run.feed(system(
        "task_notification",
        json!({"task_id": "b77", "status": "completed", "summary": "Done"}),
    ));
    assert!(fx.ended.is_empty());
}
