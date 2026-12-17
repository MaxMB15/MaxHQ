// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What an agent whose turn ended waits on: its sub-agents, the
//! background commands it marked with `wait_on` or, as the device's
//! setting says, any one, and its wakeups. A post_update call's card.

use std::time::Instant;

use maxhq_core::tools::{self, status};
use maxhq_protocol::model::Activity;
use maxhq_protocol::processes::{AgentRunning, AgentWait};

use super::*;

/// How long a wait shows after it ends.
const LINGER_MS: u64 = 15_000;

/// The recorded session after its last turn, before the CLI exits.
fn idle() -> Run {
    let mut run = Run::new();
    run.play(0..=LAST - 1);
    run
}

/// A background command the CLI started for the call `call`.
fn command(run: &mut Run, task: &str, call: &str, name: &str) {
    let started = json!({"task_id": task, "tool_use_id": call, "description": name,
        "task_type": "local_bash"});
    run.feed(system("task_started", started));
}

/// The background task `task` ended.
fn ended(run: &mut Run, task: &str) {
    let done = json!({"task_id": task, "status": "completed", "summary": "Done"});
    run.feed(system("task_notification", done));
}

/// The time passes, and the driver's timer fires.
fn later(run: &mut Run, ms: u64) -> Effects {
    run.clock.fetch_add(ms, Ordering::SeqCst);
    let mut fx = Effects::default();
    run.driver.tick(Instant::now(), &mut fx);
    run.screen.apply(&fx);
    fx
}

/// Waiting on the command `name`.
fn on_task(name: &str) -> Activity {
    Activity::Waiting {
        on: AgentWait::Task { name: name.into() },
    }
}

/// Whether the lead shows its turn as over, with nothing to wait on.
fn done(run: &Run) -> bool {
    matches!(
        run.lead().activity,
        Activity::Idle | Activity::IdleCacheWarm { .. }
    )
}

/// The model calls `wait_on` with `arguments`, and the answer's text and
/// whether it failed.
fn wait_on(run: &mut Run, request: &str, arguments: Value) -> (String, bool) {
    let call = json!({
        "jsonrpc": "2.0",
        "id": 9,
        "method": "tools/call",
        "params": {
            "name": tools::Tool::WaitOn.name(),
            "arguments": arguments,
            "_meta": {"claudecode/toolUseId": "toolu_wait", "progressToken": 9},
        },
    });
    let message = json!({
        "type": "control_request",
        "request_id": request,
        "request": {"subtype": "mcp_message", "server_name": "maxhq", "message": call},
    });
    let fx = run.feed(message);
    assert!(fx.calls.is_empty(), "the driver answers it itself");
    let answer = answer_body(&fx)["mcp_response"].clone();
    assert_eq!(answer["id"], 9);
    let said = answer["result"]["content"][0]["text"]
        .as_str()
        .expect("text")
        .to_owned();
    (said, answer["result"]["isError"] == json!(true))
}

#[test]
fn a_command_it_didnt_mark_is_left_running_by_default() {
    let mut run = idle();
    command(&mut run, "b1", "toolu_bg", "Dev server");
    assert!(done(&run), "{:?}", run.lead().activity);
    // The port poll says what runs and where it listens, and the driver
    // adds the CLI's own words for it, which its Finished alert shows.
    assert_eq!(
        run.lead().running,
        Some(AgentRunning {
            tasks: vec!["Dev server".into()],
            ..AgentRunning::default()
        })
    );
    ended(&mut run, "b1");
    assert_eq!(run.lead().running, None);
}

#[test]
fn with_the_setting_on_waiting_any_command_keeps_it_waiting() {
    let mut run = idle();
    command(&mut run, "b1", "toolu_bg", "pnpm test");
    assert!(done(&run));
    // The setting changes while the command runs, and shows at once.
    run.driver.unmarked_waits(true);
    later(&mut run, 1);
    assert_eq!(run.lead().activity, on_task("pnpm test"));

    // The wait shows a moment past its end, for the turn that follows.
    ended(&mut run, "b1");
    assert_eq!(run.lead().activity, on_task("pnpm test"));
    later(&mut run, LINGER_MS);
    assert!(done(&run), "{:?}", run.lead().activity);
}

#[test]
fn a_marked_command_keeps_it_waiting_until_it_ends() {
    let mut run = idle();
    command(&mut run, "b1", "toolu_bg", "pnpm test");
    let (said, failed) = wait_on(&mut run, "req-wait", json!({"id": "b1"}));
    assert!(!failed);
    assert!(said.starts_with("You wait on b1 until it ends."), "{said}");
    assert_eq!(run.lead().activity, on_task("pnpm test"));

    // Hours later it still waits: a marked wait has no timeout.
    later(&mut run, 6 * 60 * 60 * 1000);
    assert_eq!(run.lead().activity, on_task("pnpm test"));

    ended(&mut run, "b1");
    assert_eq!(run.lead().activity, on_task("pnpm test"));
    // A turn of its own ends the moment early.
    let fx = later(&mut run, LINGER_MS - 1);
    assert!(fx.agents.is_empty() || !done(&run));
    later(&mut run, 1);
    assert!(done(&run), "{:?}", run.lead().activity);
}

#[test]
fn wait_on_takes_the_calls_id_and_can_clear_a_mark() {
    let mut run = idle();
    command(&mut run, "b1", "toolu_one", "pnpm test");
    command(&mut run, "b2", "toolu_two", "cargo test");
    let (said, failed) = wait_on(&mut run, "req-one", json!({"id": "toolu_one"}));
    assert!(!failed && said.starts_with("You wait on b1"), "{said}");
    wait_on(&mut run, "req-two", json!({"id": "b2"}));
    // The first by name shows.
    assert_eq!(run.lead().activity, on_task("cargo test"));

    let (said, failed) = wait_on(&mut run, "req-clear", json!({"id": "b2", "clear": true}));
    assert!(!failed);
    assert_eq!(said, "You no longer wait on b2.");
    assert_eq!(run.lead().activity, on_task("pnpm test"));

    // Clearing what doesn't run is no failure.
    let (said, failed) = wait_on(&mut run, "req-gone", json!({"id": "b9", "clear": true}));
    assert!(!failed);
    assert_eq!(said, "b9 isn't running, so you don't wait on it.");
}

#[test]
fn wait_on_an_unknown_id_fails_and_names_what_runs() {
    let mut run = idle();
    let (said, failed) = wait_on(&mut run, "req-none", json!({"id": "b1"}));
    assert!(failed);
    assert_eq!(
        said,
        "No background command or monitor with id b1 runs, and none runs now."
    );

    command(&mut run, "b1", "toolu_one", "pnpm test");
    command(&mut run, "b2", "toolu_two", "");
    let (said, failed) = wait_on(&mut run, "req-typo", json!({"id": "b7"}));
    assert!(failed);
    assert_eq!(
        said,
        "No background command or monitor with id b7 runs. These run: b1 (pnpm test), b2."
    );
    assert!(done(&run));

    // A sub-agent isn't a command to mark.
    let sub = json!({"task_id": "a1", "tool_use_id": "toolu_agent", "description": "check",
        "task_type": "local_agent"});
    run.feed(system("task_started", sub));
    let (_, failed) = wait_on(&mut run, "req-sub", json!({"id": "a1"}));
    assert!(failed);
}

#[test]
fn a_wait_on_a_command_you_ran_goes_on_to_the_manager() {
    let mut run = idle();
    let wait = |id: &str| {
        json!({
            "type": "control_request",
            "request_id": id,
            "request": {"subtype": "mcp_message", "server_name": "maxhq", "message": {
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {"name": "wait_on", "arguments": {"id": "cmd-3f9a1c2b"}},
            }},
        })
    };
    let fx = run.feed(wait("req-cmd"));
    assert!(fx.writes.is_empty(), "the manager answers it");
    assert!(
        matches!(&fx.calls[..], [call] if matches!(&call.call, tools::Call::WaitOn(wait) if wait.id == "cmd-3f9a1c2b")),
        "{:?}",
        fx.calls
    );
    assert!(done(&run), "the manager shows the wait too");
}

#[test]
fn a_sub_agent_past_the_turn_keeps_it_waiting() {
    let mut run = idle();
    let sub = json!({"task_id": "a1", "tool_use_id": "toolu_agent", "description": "check the tests",
        "task_type": "local_agent"});
    run.feed(system("task_started", sub));
    assert_eq!(
        run.lead().activity,
        Activity::Waiting {
            on: AgentWait::Agents { count: 1 }
        }
    );
    ended(&mut run, "a1");
    assert_eq!(
        run.lead().activity,
        Activity::Waiting {
            on: AgentWait::Agents { count: 1 }
        }
    );
    later(&mut run, LINGER_MS);
    assert!(done(&run), "{:?}", run.lead().activity);
}

#[test]
fn a_wakeup_keeps_it_waiting_until_it_is_due() {
    let mut run = idle();
    let now = run.clock.load(Ordering::SeqCst);
    let wake = json!({"delaySeconds": 600, "prompt": "check", "reason": "wait"});
    run.feed(tool_use("toolu_w", "ScheduleWakeup", wake));
    run.feed(tool_result("toolu_w", "Scheduled", json!({})));
    // The clock moves a little with each line fed.
    let Activity::Waiting {
        on: AgentWait::Wakeup { at },
    } = run.lead().activity
    else {
        panic!("no wakeup: {:?}", run.lead().activity);
    };
    assert!((now + 600_000..now + 601_000).contains(&at.0), "{at:?}");

    // It shows past the time, for the turn the wakeup starts.
    later(&mut run, 601_000);
    assert!(matches!(
        run.lead().activity,
        Activity::Waiting {
            on: AgentWait::Wakeup { .. }
        }
    ));
    later(&mut run, LINGER_MS);
    assert!(done(&run), "{:?}", run.lead().activity);
}

#[test]
fn stop_ends_the_waits_and_what_was_waited_on() {
    let mut run = idle();
    let sub = json!({"task_id": "a1", "tool_use_id": "toolu_agent", "description": "check",
        "task_type": "local_agent"});
    run.feed(system("task_started", sub));
    command(&mut run, "b1", "toolu_one", "pnpm test");
    command(&mut run, "b2", "toolu_two", "pnpm dev");
    wait_on(&mut run, "req-wait", json!({"id": "b1"}));
    let wake = json!({"delaySeconds": 600, "prompt": "check", "reason": "wait"});
    run.feed(tool_use("toolu_w", "ScheduleWakeup", wake));
    run.feed(tool_result("toolu_w", "Scheduled", json!({})));
    assert!(matches!(run.lead().activity, Activity::Waiting { .. }));

    let fx = run.act(Action::Interrupt {
        key: key("stop"),
        agent: lead(),
    });
    // The sub-agent and the marked command stop; the dev server it left
    // running for you runs on.
    assert_eq!(
        requests(&fx),
        [
            json!({"subtype": "stop_task", "task_id": "a1"}),
            json!({"subtype": "stop_task", "task_id": "b1"}),
            json!({"subtype": "interrupt"}),
        ]
    );
    assert!(done(&run), "{:?}", run.lead().activity);
    // The wakeup no longer counts either, until its next turn.
    later(&mut run, 1);
    assert!(done(&run), "{:?}", run.lead().activity);
}

#[test]
fn a_posted_update_shows_its_card_once() {
    let mut run = Run::new();
    run.play(0..=14);
    let input = json!({"message": "iOS passes"});
    run.feed(tool_use(
        "toolu_upd",
        "mcp__maxhq__post_update",
        input.clone(),
    ));
    let call = json!({
        "type": "control_request",
        "request_id": "req-upd",
        "request": {"subtype": "mcp_message", "server_name": "maxhq", "message": {
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "post_update",
                "arguments": input.clone(),
                "_meta": {"claudecode/toolUseId": "toolu_upd", "progressToken": 5},
            },
        }},
    });
    let fx = run.feed(call);
    assert!(fx.writes.is_empty(), "a call is answered when it ends");
    assert_eq!(fx.calls.len(), 1);
    assert_eq!(
        fx.calls[0].call,
        tools::Call::PostUpdate(status::Update {
            message: "iOS passes".to_owned(),
            paths: Vec::new(),
        })
    );

    let posted = status::Posted {
        message: "iOS passes".to_owned(),
        attachments: Vec::new(),
    };
    let fx = run.tool_done("req-upd", Ok(ToolResult::Posted(posted)));
    let answer = answer_body(&fx)["mcp_response"].clone();
    assert!(answer["result"].get("isError").is_none());
    let said = answer["result"]["content"][0]["text"]
        .as_str()
        .expect("text")
        .to_owned();
    assert_eq!(said, status::posted_text(&[]));
    let body = ItemBody::AgentUpdate {
        message: "iOS passes".to_owned(),
        attachments: Vec::new(),
    };
    let card = run.screen.item("claude:toolu_upd:update");
    assert_eq!(card.agent, lead());
    assert_eq!(card.body, body);

    // The call's result follows, and shows the card once.
    let fx = run.feed(tool_result("toolu_upd", &said, Value::Null));
    assert!(upserts(&fx, "claude:toolu_upd:update").is_empty());

    // A run read back from history shows it from the result alone.
    let mut again = Run::new();
    again.play(0..=14);
    again.feed(tool_use("toolu_upd", "mcp__maxhq__post_update", input));
    again.feed(tool_result("toolu_upd", &said, Value::Null));
    assert_eq!(again.screen.item("claude:toolu_upd:update").body, body);
}
