// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! When an idle CLI may stop to free its memory.

use maxhq_protocol::clis::CliKeeper;
use maxhq_protocol::timeline::ItemStatus;

use super::ends::{launch, restarted, stopped};
use super::*;
use crate::observe::claude::time::parse_iso8601;

/// The recorded session after its last turn, before the CLI exits.
fn idle() -> Run {
    let mut run = Run::new();
    run.play(0..=LAST - 1);
    run
}

#[test]
fn an_idle_session_can_stop_and_resume_later() {
    let run = idle();
    assert!(run.driver.can_release(lead()));
}

#[test]
fn a_turn_or_an_open_prompt_keeps_the_cli() {
    let mut run = Run::new();
    run.play(0..=14);
    assert!(!run.driver.can_release(lead()), "a turn runs");
    run.play(15..=84);
    assert!(!run.driver.can_release(lead()), "a prompt waits on you");
}

#[test]
fn background_tasks_keep_the_cli() {
    let mut run = idle();
    let tasks = json!([{"id": "b1", "type": "local_bash", "status": "running"}]);
    run.feed(system(
        "background_tasks_changed",
        json!({ "tasks": tasks }),
    ));
    assert!(!run.driver.can_release(lead()), "a background command runs");
    run.feed(system("background_tasks_changed", json!({ "tasks": [] })));
    assert!(run.driver.can_release(lead()));
}

#[test]
fn an_ended_cli_has_nothing_to_release() {
    let mut run = idle();
    run.step(LAST);
    assert!(!run.driver.can_release(lead()));
}

#[test]
fn a_call_still_running_keeps_the_cli() {
    let mut run = idle();
    run.feed(tool_use("toolu_x", "Read", json!({"file_path": "/a"})));
    assert!(!run.driver.can_release(lead()), "a call runs");
    run.feed(tool_result("toolu_x", "a", json!({})));
    assert!(run.driver.can_release(lead()));
}

#[test]
fn a_wakeup_keeps_the_cli_until_it_is_due() {
    let mut run = idle();
    let wake = json!({"delaySeconds": 600, "prompt": "check", "reason": "wait"});
    run.feed(tool_use("toolu_w", "ScheduleWakeup", wake));
    run.feed(tool_result("toolu_w", "Scheduled", json!({})));
    assert!(
        !run.driver.can_release(lead()),
        "the wakeup is still to fire"
    );
    run.clock.fetch_add(600_000, Ordering::SeqCst);
    assert!(run.driver.can_release(lead()));
}

#[test]
fn a_wakeup_counts_after_its_call_is_forgotten() {
    let mut run = idle();
    let wake = json!({"delaySeconds": 600, "prompt": "check", "reason": "wait"});
    run.feed(tool_use("toolu_w", "ScheduleWakeup", wake));
    run.feed(tool_result("toolu_w", "Scheduled", json!({})));
    // Enough calls after it that the wakeup's item leaves memory.
    for at in 0..400 {
        let call = format!("toolu_r{at}");
        run.feed(tool_use(&call, "Read", json!({"file_path": "/a"})));
        run.feed(tool_result(&call, "a", json!({})));
    }
    assert!(
        !run.driver.can_release(lead()),
        "the wakeup is still to fire"
    );
    run.clock.fetch_add(600_000, Ordering::SeqCst);
    assert!(run.driver.can_release(lead()));
}

#[test]
fn a_cron_job_keeps_the_cli_until_it_is_deleted() {
    let mut run = idle();
    let cron = json!({"cron": "*/5 * * * *", "prompt": "check", "recurring": true});
    run.feed(tool_use("toolu_c", "CronCreate", cron));
    run.feed(tool_result("toolu_c", "Scheduled job c1", json!({})));
    assert!(
        !run.driver.can_release(lead()),
        "the job fires while the CLI runs"
    );
    run.feed(tool_use("toolu_d", "CronDelete", json!({"id": "c1"})));
    run.feed(tool_result("toolu_d", "Deleted c1", json!({})));
    assert!(run.driver.can_release(lead()));
}

#[test]
fn a_cron_job_counts_for_a_week_at_most() {
    let mut run = idle();
    let cron = json!({"cron": "0 9 * * *", "prompt": "check", "recurring": true});
    run.feed(tool_use("toolu_c", "CronCreate", cron));
    run.feed(tool_result("toolu_c", "Scheduled job c1", json!({})));
    assert!(!run.driver.can_release(lead()));
    run.clock
        .fetch_add(7 * 24 * 60 * 60 * 1000, Ordering::SeqCst);
    assert!(run.driver.can_release(lead()));
}

/// Transcript records for a dev server the agent left running, days before
/// the recorded session.
fn dev_server() -> Vec<Value> {
    let input = json!({"command": "TOKEN=hunter2 pnpm dev", "description": "Dev server", "run_in_background": true});
    vec![
        json!({"type": "assistant", "uuid": "u-dev", "timestamp": "2026-10-20T08:00:00.000Z", "sessionId": SESSION,
        "message": {"id": "msg_dev", "role": "assistant", "model": "claude-opus-5-5", "content": [
            {"type": "tool_use", "id": "toolu_dev", "name": "Bash", "input": input}
        ]}}),
        json!({"type": "user", "uuid": "r-dev", "timestamp": "2026-10-20T08:00:01.000Z", "sessionId": SESSION,
            "message": {"role": "user", "content": [
                {"type": "tool_result", "tool_use_id": "toolu_dev", "content": "Command running in background with ID: b1"}
            ]},
            "toolUseResult": {"stdout": "", "stderr": "", "interrupted": false, "backgroundTaskId": "b1"}}),
    ]
}

/// What the transcript keeps of the server's end.
fn dev_server_ended() -> Value {
    let ended = "<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_dev</tool-use-id>\n<status>completed</status>\n<summary>Dev server ended</summary>\n</task-notification>";
    json!({"type": "user", "uuid": "n-dev", "timestamp": "2026-10-20T09:00:00.000Z", "sessionId": SESSION,
        "message": {"role": "user", "content": ended}})
}

/// The recorded session after its last turn, by a driver that read `lines`
/// from its transcript, on a CLI launched at `launched`.
fn idle_after(lines: &[Value], launched: &str) -> Run {
    let mut run = restarted(lines);
    let launched = parse_iso8601(launched).expect("a time");
    run.driver.launched(launched);
    run.play(0..=LAST - 1);
    run
}

/// Before the server was started, and after.
const EARLIER: &str = "2026-10-20T07:00:00.000Z";
const LATER: &str = "2026-10-21T07:00:00.000Z";

#[test]
fn a_command_an_earlier_cli_left_running_doesnt_keep_the_one_that_resumed_it() {
    let run = idle_after(&dev_server(), LATER);
    assert_eq!(run.driver.keeper(lead()), None);
    let item = run.screen.item("claude:toolu_dev");
    assert_eq!(item.status, ItemStatus::Interrupted);
}

#[test]
fn a_command_this_cli_left_running_keeps_it_by_its_own_words() {
    let run = idle_after(&dev_server(), EARLIER);
    let keeper = run.driver.keeper(lead()).expect("the server runs");
    assert_eq!(keeper.by, CliKeeper::Command);
    assert!(keeper.what.contains("Dev server"), "{}", keeper.what);
    assert!(!keeper.what.contains("hunter2"), "the log gets no commands");
    let item = run.screen.item("claude:toolu_dev");
    assert_eq!(item.status, ItemStatus::Running);
}

#[test]
fn a_command_the_transcript_says_ended_keeps_nothing() {
    let mut lines = dev_server();
    lines.push(dev_server_ended());
    let run = idle_after(&lines, EARLIER);
    assert_eq!(run.driver.keeper(lead()), None);
    let item = run.screen.item("claude:toolu_dev");
    assert_eq!(item.status, ItemStatus::Completed);
}

#[test]
fn a_command_from_before_a_restart_of_maxd_ends_with_its_task() {
    let mut run = idle_after(&dev_server(), EARLIER);
    assert!(!run.driver.can_release(lead()));
    run.feed(system(
        "task_notification",
        json!({"task_id": "b1", "tool_use_id": "toolu_dev", "status": "failed", "summary": "Dev server"}),
    ));
    assert_eq!(run.driver.keeper(lead()), None);
    let item = run.screen.item("claude:toolu_dev");
    assert_eq!(item.status, ItemStatus::Failed);
}

/// Has the CLI answer the `initialize` a reconnect sends, saying `tasks` of
/// its background tasks run.
fn counts(run: &mut Run, tasks: u64) -> Effects {
    let fx = run.connect(false, &[]);
    let asked: Value = serde_json::from_str(&fx.writes[0].line).expect("a request");
    run.feed(json!({"type": "control_response", "response": {
        "subtype": "success",
        "request_id": asked["request_id"],
        "response": {"claude_code_version": "2.1.341", "session_state": "idle", "work_in_flight": {"background_tasks": tasks, "session_crons": 0, "busy": false}},
    }}))
}

#[test]
fn the_clis_own_count_of_its_tasks_wins_over_the_transcript() {
    // One it ended without a word, as a sub-agent's commands do.
    let mut run = idle_after(&dev_server(), EARLIER);
    let fx = counts(&mut run, 0);
    assert_eq!(fx.cli_version.as_deref(), Some("2.1.341"));
    assert_eq!(run.driver.keeper(lead()), None);

    // One the transcript doesn't have.
    let mut run = idle();
    counts(&mut run, 1);
    let keeper = run.driver.keeper(lead()).expect("a task runs");
    assert_eq!(keeper.by, CliKeeper::Command);
    run.feed(system("background_tasks_changed", json!({ "tasks": [] })));
    assert_eq!(run.driver.keeper(lead()), None);
}

#[test]
fn a_sub_agent_stopped_in_the_middle_of_a_call_leaves_nothing_running() {
    let mut run = idle();
    launch(&mut run, "toolu_desk", "a596", "Desktop screens");
    let input = json!({"command": "sleep 99"});
    run.feed(under(tool_use("toolu_in", "Bash", input), "toolu_desk"));
    let keeper = run.driver.keeper(lead()).expect("it works");
    assert_eq!(keeper.by, CliKeeper::SubAgent);
    stopped(&mut run, "toolu_desk", "a596");
    assert_eq!(run.driver.keeper(lead()), None);
}
