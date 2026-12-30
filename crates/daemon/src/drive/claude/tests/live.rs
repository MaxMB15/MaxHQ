// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a running command printed so far, which the driver asks for while
//! someone has the command's timeline open.

use std::time::Instant;

use maxhq_protocol::timeline::ItemStatus;

use super::*;

/// The command the tests run, and its item.
const CALL: &str = "toolu_live";
const ITEM: &str = "claude:toolu_live";

/// The middle of a turn whose timeline is open, or not, with a command
/// under way that the CLI just made a task.
fn running(open: bool) -> Run {
    let mut run = Run::new();
    run.play(0..=14);
    run.driver.timeline_open(lead(), open);
    start(&mut run, CALL, "b8j5y2p7q");
    run
}

/// Starts a command that becomes the task `task`.
fn start(run: &mut Run, call: &str, task: &str) {
    run.feed(tool_use(call, "Bash", json!({"command": "make"})));
    let started = json!({"task_id": task, "tool_use_id": call, "description": "Build",
        "task_type": "local_bash", "is_backgrounded": false});
    run.feed(system("task_started", started));
}

/// The time passes, and the driver's timer fires.
fn later(run: &mut Run, ms: u64) -> Effects {
    run.clock.fetch_add(ms, Ordering::SeqCst);
    let mut fx = Effects::default();
    run.driver.tick(Instant::now(), &mut fx);
    run.screen.apply(&fx);
    fx
}

/// Checks that a minute on, the driver asks for nothing and wants no timer.
fn asks_nothing(run: &mut Run) {
    let fx = later(run, 60_000);
    assert!(fx.writes.is_empty(), "{:?}", fx.writes);
    assert_eq!(fx.wake_at, None);
}

/// The ID of the one ask for output `fx` wrote.
fn ask(fx: &Effects) -> String {
    let line = only_write(fx);
    assert_eq!(line["request"]["subtype"], "get_task_output");
    line["request_id"].as_str().expect("an ID").to_owned()
}

/// The CLI's answer to an ask: the last of what was printed, `total`
/// bytes in all.
fn printed(request: &str, output: &str, total: usize) -> Value {
    json!({"type": "control_response", "response": {
        "subtype": "success",
        "request_id": request,
        "response": {"output": output, "total_bytes": total,
            "truncated": total > output.len(), "task_id": "b8j5y2p7q"},
    }})
}

/// Asks once more, `ms` later, and answers.
fn poll(run: &mut Run, ms: u64, output: &str, total: usize) -> Effects {
    let fx = later(run, ms);
    let id = ask(&fx);
    run.feed(printed(&id, output, total))
}

/// The output on the command's item, and whether it says it's cut.
fn shown(run: &Run) -> (&str, bool) {
    match &run.screen.item(ITEM).body {
        ItemBody::Command {
            output,
            output_truncated,
            ..
        } => (output, *output_truncated),
        body => panic!("not a command: {body:?}"),
    }
}

/// The command's result.
fn done(run: &mut Run, stdout: &str) -> Effects {
    let result = json!({"stdout": stdout, "stderr": "", "interrupted": false});
    run.feed(tool_result(CALL, stdout, result))
}

/// The CLI says the task ended.
fn ended(run: &mut Run) -> Effects {
    run.feed(system(
        "task_notification",
        json!({"task_id": "b8j5y2p7q", "tool_use_id": CALL, "status": "completed"}),
    ))
}

#[test]
fn what_a_command_prints_shows_as_it_comes_and_its_result_replaces_it() {
    let mut run = running(true);
    poll(&mut run, 0, "line 1\n", 7);
    assert_eq!(shown(&run), ("line 1\n", false));

    // Only what's new goes out.
    let fx = poll(&mut run, 1_000, "line 1\nline 2\n", 14);
    assert_eq!((appends(&fx), upserts(&fx, ITEM).len()), (1, 0));
    assert_eq!(shown(&run), ("line 1\nline 2\n", false));
    assert!(fx.agents.is_empty(), "output isn't news about the agent");

    ended(&mut run);
    done(&mut run, "line 1\nline 2\nline 3");
    assert_eq!(shown(&run), ("line 1\nline 2\nline 3", false));
    assert_eq!(run.screen.item(ITEM).status, ItemStatus::Completed);
    assert!(later(&mut run, 10_000).writes.is_empty(), "it's over");
}

#[test]
fn it_waits_for_each_answer_and_asks_less_while_nothing_comes() {
    let mut run = running(true);
    let first = ask(&later(&mut run, 0));
    assert!(later(&mut run, 60_000).writes.is_empty(), "one at a time");
    run.feed(printed(&first, "a", 1));
    for wait in [1_000, 2_000, 4_000, 5_000, 5_000] {
        assert!(later(&mut run, wait - 10).writes.is_empty(), "{wait}");
        let fx = poll(&mut run, 10, "a", 1);
        assert!(fx.timeline.is_empty(), "nothing new");
    }
    poll(&mut run, 5_000, "ab", 2);
    poll(&mut run, 1_000, "abc", 3);
    assert_eq!(shown(&run), ("abc", false));
}

#[test]
fn a_long_output_goes_on_growing_until_more_came_than_an_answer_holds() {
    let mut run = running(true);
    poll(&mut run, 0, "aaaa", 4);
    // The answer holds only the end now, and still joins what's there.
    let fx = poll(&mut run, 1_000, "aabb", 6);
    assert_eq!((appends(&fx), upserts(&fx, ITEM).len()), (1, 0));
    assert_eq!(shown(&run), ("aaaabb", false));
    // Here some was never seen, so the item holds the end and says so.
    poll(&mut run, 1_000, "zzzz", 20);
    assert_eq!(shown(&run), ("zzzz", true));
    // A cut in the middle of a character joins too.
    poll(&mut run, 1_000, "\u{FFFD}zzy", 21);
    assert_eq!(shown(&run), ("zzzzy", true));
}

#[test]
fn an_item_never_holds_more_than_it_does_of_a_result() {
    use crate::drive::claude::tools::OUTPUT_CAP;
    let mut run = running(true);
    let step = 8 * 1024;
    let tail = "x".repeat(step);
    for count in 1..=12 {
        poll(&mut run, 1_000, &tail, count * step);
        assert!(shown(&run).0.len() <= OUTPUT_CAP);
    }
    assert!(shown(&run).1, "the first of it went");
}

#[test]
fn nobody_looking_costs_nothing() {
    let mut run = running(false);
    asks_nothing(&mut run);

    assert!(run.driver.timeline_open(lead(), true), "it asks at once");
    poll(&mut run, 0, "a", 1);
    run.driver.timeline_open(lead(), false);
    asks_nothing(&mut run);
    // Back again, it has caught up with the first answer.
    assert!(run.driver.timeline_open(lead(), true));
    poll(&mut run, 0, "abc", 3);
    assert_eq!(shown(&run), ("abc", false));
}

#[test]
fn an_answer_after_the_end_changes_nothing() {
    let mut run = running(true);
    poll(&mut run, 0, "a\n", 2);
    let late = ask(&later(&mut run, 1_000));
    done(&mut run, "a\nb");
    let fx = run.feed(printed(&late, "a\n", 2));
    assert!(fx.timeline.is_empty());
    assert_eq!(shown(&run), ("a\nb", false));

    // Nor does an empty one, from a command that ended a moment ago.
    let mut run = running(true);
    poll(&mut run, 0, "a\n", 2);
    let fx = poll(&mut run, 1_000, "", 0);
    assert!(fx.timeline.is_empty());
    assert_eq!(shown(&run), ("a\n", false));
}

#[test]
fn a_reconnect_drops_the_ask_it_cut_off_and_asks_again() {
    let mut run = running(true);
    let lost = ask(&later(&mut run, 0));
    let mut fx = Effects::default();
    run.driver.connected(false, &[], &mut fx);
    run.screen.apply(&fx);
    let fx = run.feed(printed(&lost, "old", 3));
    assert!(fx.timeline.is_empty(), "an answer to an ask from before");
    poll(&mut run, 0, "new", 3);
    assert_eq!(shown(&run), ("new", false));
}

#[test]
fn a_cli_too_old_to_answer_is_asked_once() {
    let mut run = running(true);
    let id = ask(&later(&mut run, 0));
    run.feed(json!({"type": "control_response", "response": {
        "subtype": "error",
        "request_id": id,
        "error": "Unsupported control request subtype: get_task_output",
        "error_code": "unsupported_request",
    }}));
    start(&mut run, "toolu_next", "b2");
    asks_nothing(&mut run);
}

#[test]
fn a_command_that_goes_to_the_background_goes_on_showing() {
    let mut run = running(true);
    poll(&mut run, 0, "ready\n", 6);
    let result = json!({"stdout": "", "stderr": "", "interrupted": false,
        "backgroundTaskId": "b8j5y2p7q"});
    run.feed(tool_result(CALL, "Command running in background", result));
    assert_eq!(shown(&run), ("ready\n", false));
    poll(&mut run, 1_000, "ready\nGET /\n", 12);
    assert_eq!(shown(&run), ("ready\nGET /\n", false));
    // No result comes for it, so what it showed stays, which may not be
    // all of it.
    ended(&mut run);
    assert_eq!(shown(&run), ("ready\nGET /\n", true));
    assert_eq!(run.screen.item(ITEM).status, ItemStatus::Completed);
}

#[test]
fn commands_that_run_at_once_share_a_wake_up() {
    let mut run = running(true);
    run.clock.fetch_add(100, Ordering::SeqCst);
    start(&mut run, "toolu_two", "b2");
    let fx = later(&mut run, 0);
    let ids: Vec<Value> = requests(&fx);
    assert_eq!(ids.len(), 2, "{ids:?}");
    for write in &fx.writes {
        let line: Value = serde_json::from_str(&write.line).expect("a JSON line");
        let id = line["request_id"].as_str().expect("an ID").to_owned();
        run.feed(printed(&id, "a", 1));
    }
    let fx = later(&mut run, 1_000);
    assert_eq!(fx.writes.len(), 2, "both at the same wake-up");
}
