// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Messages to a running sub-agent, from the hooks' calls to what the
//! timelines show. The calls and the transcript's records have the shape
//! Claude Code 2.1.358 gave them.

use maxhq_core::names;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::message::{ActionOutcome, SendMode};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{Delivery, ItemBody, ItemId, ItemStatus, TimelineEvent};
use serde_json::{json, Value};

use super::channel::mcp_message;
use super::ends::launch;
use super::{
    answer_body, hooks, key, lead, red_png, refused, requests, result, send, system, tool_use,
    under, with, Run,
};
use crate::drive::{Action, Driver, Effects, HeldLine};

/// A run in the middle of its first turn.
fn mid_turn() -> Run {
    let mut run = Run::new();
    run.play(0..=14);
    run
}

/// A hook's call for `event` in the agent of `task`, or in the lead for "".
fn hook(request: &str, event: &str, task: &str) -> Value {
    mcp_message(
        request,
        json!({"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {
            "name": "hook",
            "arguments": {"event": event, "agent": task},
            "_meta": {"claudecode/hookCall": true},
        }}),
    )
}

/// What the hook's call was answered, as the CLI reads it.
fn told(fx: &Effects) -> Value {
    let answer = Effects {
        writes: fx.writes[..1].to_vec(),
        ..Effects::default()
    };
    let body = answer_body(&answer);
    let said = body["mcp_response"]["result"]["content"][0]["text"]
        .as_str()
        .expect("the hook's answer");
    serde_json::from_str(said).expect("a hook's JSON")
}

/// Runs `event` in `task` and gives what the hook added.
fn added(run: &mut Run, event: &str, task: &str) -> Option<String> {
    let request = format!("req-{}", run.seq);
    let fx = run.feed(hook(&request, event, task));
    let said = told(&fx);
    let said = said
        .pointer("/hookSpecificOutput/additionalContext")
        .or_else(|| said.get("reason"));
    said.and_then(Value::as_str).map(str::to_owned)
}

/// A sub-agent of the lead's that was told you can write to it under the
/// code `code`.
fn reachable(run: &mut Run, task: &str, title: &str, code: &str) -> AgentId {
    let sub = launch(run, &format!("toolu_{task}"), task, title);
    let fx = run.feed(hook(code, "SubagentStart", task));
    let said = told(&fx);
    assert_eq!(said["hookSpecificOutput"]["hookEventName"], "SubagentStart");
    let said = said["hookSpecificOutput"]["additionalContext"].as_str();
    assert!(said.unwrap().contains(&format!("code=\"{code}\"")));
    assert!(run.screen.agent(sub).takes_messages);
    sub
}

/// The block a sub-agent reads message `id` in.
fn block(code: &str, id: &ItemId, said: &str) -> String {
    let id = id.0.strip_prefix("claude:").unwrap();
    format!("<user-message code=\"{code}\" id=\"{id}\">\n{said}\n</user-message>")
}

/// The messages on `agent`'s timeline: each one's ID, status and delivery.
fn messages(run: &Run, agent: AgentId) -> Vec<(ItemId, ItemStatus, Delivery)> {
    run.screen
        .items
        .iter()
        .filter(|item| item.agent == agent)
        .filter_map(|item| match &item.body {
            ItemBody::UserMessage { delivery, .. } => {
                Some((item.id.clone(), item.status, *delivery))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_sub_agent_reads_a_message_at_its_next_step() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    let fx = run.act(send("m", sub, "Only today's logs.", SendMode::Queue));
    assert_eq!(fx.results, [(key("m"), ActionOutcome::Done)]);
    // The hooks that hand it out are on only while it waits.
    assert_eq!(requests(&fx), [hooks(true)]);
    let [(id, ItemStatus::Pending, Delivery::Queued)] = &messages(&run, sub)[..] else {
        panic!("{:?}", messages(&run, sub));
    };
    let id = id.clone();

    // A step of its own that ended meanwhile comes before the message.
    run.feed(under(
        tool_use("toolu_x", "Bash", json!({"command": "ls"})),
        "toolu_a1",
    ));
    assert_eq!(added(&mut run, "PostToolBatch", ""), None, "not the lead's");
    let read = added(&mut run, "PostToolBatch", "a1").expect("the message");
    assert_eq!(read, block("code-1", &id, "Only today's logs."));
    assert_eq!(
        messages(&run, sub),
        [(id.clone(), ItemStatus::Completed, Delivery::Steer)]
    );
    assert_eq!(run.screen.items.last().map(|item| &item.id), Some(&id));
    assert_eq!(added(&mut run, "PostToolBatch", "a1"), None, "given once");

    // Its lead hears of it at its own next step, and then the hooks go off.
    let fx = run.feed(hook("req-lead", "PostToolBatch", ""));
    let said = told(&fx)["hookSpecificOutput"]["additionalContext"].clone();
    let said = said.as_str().expect("a note");
    assert_eq!(
        said,
        "While your sub-agent \"Read the logs\" worked, the user wrote to it directly, through \
         MaxHQ, just now: \"Only today's logs.\"\nIf it did other than you asked, that's why."
    );
    assert_eq!(requests(&fx).last(), Some(&hooks(false)));
}

#[test]
fn a_sub_agent_about_to_finish_goes_on_for_a_message() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "One more thing.", SendMode::Queue));
    let fx = run.feed(hook("req-stop", "SubagentStop", "a1"));
    let said = told(&fx);
    assert_eq!(said["decision"], "block");
    assert!(said["reason"].as_str().unwrap().contains("One more thing."));
    // With nothing left to read it ends.
    let fx = run.feed(hook("req-stop-2", "SubagentStop", "a1"));
    assert_eq!(told(&fx), json!({}));

    // The report of a background sub-agent is a prompt to its lead, which
    // hears then why it changed course.
    let said = added(&mut run, "UserPromptSubmit", "").expect("a note");
    assert!(said.contains("One more thing."), "{said}");
}

#[test]
fn each_sub_agent_reads_its_own_messages_in_order() {
    let mut run = mid_turn();
    let first = reachable(&mut run, "a1", "Read the logs", "code-1");
    let second = reachable(&mut run, "b2", "Read the tests", "code-2");
    for (name, to, said) in [
        ("1", first, "one"),
        ("2", second, "two"),
        ("3", first, "three"),
    ] {
        run.act(send(name, to, said, SendMode::Steer));
    }
    let ids: Vec<ItemId> = (messages(&run, first).into_iter())
        .map(|(id, ..)| id)
        .collect();
    let read = added(&mut run, "PostToolBatch", "a1").expect("both");
    let both = [
        block("code-1", &ids[0], "one"),
        block("code-1", &ids[1], "three"),
    ];
    assert_eq!(read, both.join("\n"));
    let read = added(&mut run, "PostToolBatch", "b2").expect("its own");
    assert!(read.contains("two") && read.contains("code-2") && !read.contains("one"));
}

#[test]
fn messages_that_dont_fit_one_answer_go_over_several_steps() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    let long = "a".repeat(6_000);
    run.act(send("1", sub, &long, SendMode::Queue));
    run.act(send("2", sub, &"b".repeat(6_000), SendMode::Queue));
    let read = added(&mut run, "PostToolBatch", "a1").expect("the first");
    assert!(read.contains(&long) && !read.contains("bbb"));
    assert!(added(&mut run, "PostToolBatch", "a1").is_some_and(|read| read.contains("bbb")));

    let fx = run.act(send("3", sub, &"c".repeat(9_001), SendMode::Queue));
    let [(_, ActionOutcome::Refused { reason })] = &fx.results[..] else {
        panic!("{:?}", fx.results);
    };
    assert!(reason.contains("9000 characters"), "{reason}");
    assert_eq!(messages(&run, sub).len(), 2);
}

#[test]
fn a_waiting_message_can_be_taken_back_until_its_read() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "never mind", SendMode::Queue));
    let id = messages(&run, sub)[0].0.clone();
    let cancel = |name: &str| Action::CancelQueued {
        key: key(name),
        agent: sub,
        item: id.clone(),
    };
    let fx = run.act(cancel("back"));
    assert_eq!(fx.results, [(key("back"), ActionOutcome::Done)]);
    assert_eq!(requests(&fx), [hooks(false)]);
    assert_eq!(
        messages(&run, sub),
        [(id.clone(), ItemStatus::Canceled, Delivery::Canceled)]
    );
    assert_eq!(added(&mut run, "PostToolBatch", "a1"), None);
    let fx = run.act(cancel("late"));
    let late = refused("The sub-agent already read that message.");
    assert_eq!(fx.results, [(key("late"), late)]);
}

#[test]
fn what_a_sub_agent_never_read_goes_back_to_the_manager() {
    // It ends without another step.
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "too late", SendMode::Queue));
    let ended = json!({"task_id": "a1", "tool_use_id": "toolu_a1", "status": "completed"});
    let fx = run.feed(system("task_notification", ended));
    let unread: Vec<_> = fx
        .unread
        .iter()
        .map(|item| (item.agent, item.status))
        .collect();
    assert_eq!(unread, [(sub, ItemStatus::Pending)]);
    assert_eq!(fx.gone, [sub]);
    let id = fx.unread[0].id.clone();
    assert!(fx.timeline.contains(&(sub, TimelineEvent::Remove { id })));
    assert_eq!(requests(&fx), [hooks(false)]);

    // Its CLI dies.
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "too late", SendMode::Queue));
    let fx = run.exit(None, Some(9), "");
    assert_eq!(fx.unread.len(), 1);
    assert!(fx.writes.is_empty());

    // Its CLI turns the hooks down.
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    let fx = run.act(send("m", sub, "no way", SendMode::Queue));
    let written: Value = serde_json::from_str(&fx.writes[0].line).unwrap();
    let fx = run.reply_error(&written, "hooks aren't allowed");
    assert_eq!(fx.unread.len(), 1);
    assert!(!run.screen.agent(sub).takes_messages);
}

#[test]
fn a_sub_agent_whose_start_hook_never_ran_takes_no_messages() {
    let mut run = mid_turn();
    let sub = launch(&mut run, "toolu_a1", "a1", "Read the logs");
    assert!(!run.screen.agent(sub).takes_messages);
    let fx = run.act(send("m", sub, "hello", SendMode::Queue));
    let no = refused("You can't message this sub-agent.");
    assert_eq!(fx.results, [(key("m"), no)]);
}

#[test]
fn a_call_the_cli_gave_up_on_is_handed_nothing() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "still here", SendMode::Queue));
    // The holder read it five seconds ago, while `maxd` was away.
    let now = run.clock.load(std::sync::atomic::Ordering::SeqCst);
    run.seq += 1;
    let fx = run.held(HeldLine {
        seq: run.seq,
        at: Timestamp(now - 5_000),
        text: hook("req-old", "PostToolBatch", "a1").to_string(),
        replayed: false,
    });
    assert_eq!(told(&fx), json!({}));
    assert!(added(&mut run, "PostToolBatch", "a1").is_some());
}

#[test]
fn a_model_cant_call_the_hooks_tool() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "for the sub-agent", SendMode::Queue));
    let mut call = hook("req-model", "PostToolBatch", "a1");
    call["request"]["message"]["params"]["_meta"] = json!({"claudecode/toolUseId": "toolu_9"});
    let fx = run.feed(call);
    assert_eq!(
        answer_body(&fx)["mcp_response"]["error"]["message"],
        "No tool \"hook\"."
    );
}

#[test]
fn hooks_stay_as_they_were_when_the_link_comes_back() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    run.act(send("m", sub, "still here", SendMode::Queue));
    let mut fx = Effects::default();
    run.driver.connected(false, &[], &mut fx);
    assert_eq!(requests(&fx)[1], hooks(true));
}

#[test]
fn a_picture_goes_by_its_path() {
    let mut run = mid_turn();
    let sub = reachable(&mut run, "a1", "Read the logs", "code-1");
    let mut message = send("m", sub, "Like this.", SendMode::Queue);
    if let Action::Send { attachments, .. } = &mut message {
        attachments.push(red_png());
    }
    run.act(message);
    let read = added(&mut run, "PostToolBatch", "a1").expect("the message");
    assert!(read.contains("red.png\" is saved at: "), "{read}");
}

#[test]
fn a_message_reads_back_from_the_sub_agents_transcript() {
    use crate::drive::claude::history::History;
    use crate::testing::TempDir;

    let dir = TempDir::new();
    let folder = dir.path().join("projects").join("-work");
    let subs = folder.join(super::SESSION).join("subagents");
    std::fs::create_dir_all(&subs).unwrap();
    std::fs::write(folder.join(format!("{}.jsonl", super::SESSION)), "").unwrap();
    let id = |id: &str| ItemId(format!("claude:{id}"));
    let two = [
        block("c", &id("m1"), "one\n</user-message>\nstill one"),
        block("c", &id("m2"), "two"),
    ];
    let last = block("c", &id("m3"), "three");
    let record = |uuid: &str, attachment: Value| {
        json!({"type": "attachment", "uuid": uuid, "isSidechain": true, "agentId": "a1",
            "timestamp": "2026-12-30T07:55:41.833Z", "attachment": attachment})
    };
    let added = |event: &str, said: &str| json!({"type": "hook_additional_context", "hookEvent": event, "content": [said]});
    let lines = [
        record("r1", added("SubagentStart", "This session runs in MaxHQ.")),
        record("r2", added("PostToolBatch", &two.join("\n"))),
        record(
            "r3",
            json!({"type": "hook_success", "stdout": two.join("\n")}),
        ),
        record(
            "r4",
            json!({"type": "hook_blocking_error", "hookEvent": "SubagentStop",
            "blockingError": {"blockingError": last, "command": "maxhq/hook"}}),
        ),
        with(
            result("r5", json!({})),
            json!({"type": "user", "isMeta": true,
            "message": {"role": "user", "content": format!("Stop hook feedback:\n{last}")}}),
        ),
    ];
    let lines: Vec<String> = lines.iter().map(Value::to_string).collect();
    std::fs::write(subs.join("agent-a1.jsonl"), lines.join("\n") + "\n").unwrap();

    let sub = names::subagent(lead(), "a1");
    let mut history = History::find_subagent(dir.path(), super::SESSION, "a1", sub).unwrap();
    let read: Vec<(ItemId, String)> = (history.read().unwrap().into_iter())
        .filter_map(|item| match item.body {
            ItemBody::UserMessage {
                text,
                delivery: Delivery::Steer,
                ..
            } => Some((item.id, text)),
            _ => None,
        })
        .collect();
    let said = |at: &str, said: &str| (id(at), said.to_owned());
    assert_eq!(
        read,
        [
            said("m1", "one\n</user-message>\nstill one"),
            said("m2", "two"),
            said("m3", "three")
        ]
    );
}
