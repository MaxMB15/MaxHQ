// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Copying a thread up to one of its turns. The replies are cut down from
//! what `codex app-server` 0.177.4 answered.

use super::*;
use crate::drive::{Forked, FORK_RUNNING};

const COPY: &str = "01a28047-9291-7ef1-84a4-a7c3ffc515be";

fn fork() -> Action {
    Action::Fork {
        key: key(9),
        place: Place {
            compact_at: Some(200_000),
            ..place()
        },
        fork: Box::new(Forked {
            thread: THREAD.into(),
            turn: TURN_IMAGE.into(),
            mode: PermissionMode::Ask,
            model: Some("gpt-5.6-luna".into()),
            effort: Some("high".into()),
            title: "Fork of Ship it".into(),
            agent: None,
        }),
    }
}

fn copied() -> String {
    json!({
        "id": "$thread/fork",
        "result": {
            "thread": {"id": COPY, "forkedFromId": THREAD, "status": {"type": "idle"}, "turns": []},
            "model": "gpt-5.6-luna",
        },
    })
    .to_string()
}

fn last_turn(turn: &str) -> String {
    let data = json!([{"id": turn, "items": [], "status": "completed"}]);
    json!({ "id": "$thread/turns/list", "result": {"data": data, "nextCursor": null} }).to_string()
}

/// The refusal the fork ended in.
fn refusal(fx: &Effects) -> &str {
    let [(_, ActionOutcome::Refused { reason })] = &fx.results[..] else {
        panic!("expected a refusal: {:?}", fx.results);
    };
    reason
}

#[test]
fn a_fork_is_a_new_agent_once_its_last_turn_is_the_one_asked_for() {
    let mut run = Run::started(None);
    run.act(fork());
    let asked = sent(&run.take(), "thread/fork").remove(0);
    let params = &asked["params"];
    assert_eq!(params["threadId"], THREAD);
    assert_eq!(params["lastTurnId"], TURN_IMAGE);
    assert_eq!(params["cwd"], "/work/ws");
    assert_eq!(params["model"], "gpt-5.6-luna");
    assert_eq!(params["config"]["model_auto_compact_token_limit"], 200_000);
    assert!(params["approvalPolicy"].is_string(), "{params}");

    run.feed(&copied());
    let fx = run.take();
    assert!(fx.results.is_empty(), "nothing has the copy yet");
    let list = sent(&fx, "thread/turns/list").remove(0);
    assert_eq!(list["params"]["threadId"], COPY);
    assert_eq!(list["params"]["sortDirection"], "desc");

    run.feed(&last_turn(TURN_IMAGE));
    let fx = run.take();
    let new = names::agent(Vendor::Codex, COPY);
    assert_eq!(
        fx.results,
        [(key(9), ActionOutcome::Started { agent: new })]
    );
    let name = sent(&fx, "thread/name/set").remove(0);
    assert_eq!(name["params"]["name"], "Fork of Ship it");
    assert!(sent(&fx, "turn/start").is_empty(), "nothing runs yet");

    // Its first turn runs at the effort the original had.
    run.act(Action::Send {
        key: key(10),
        agent: new,
        text: "Another way".into(),
        refs: Vec::new(),
        attachments: Vec::new(),
        mode: SendMode::Queue,
        named: false,
    });
    let turn = sent(&run.take(), "turn/start").remove(0);
    assert_eq!(turn["params"]["threadId"], COPY);
    assert_eq!(turn["params"]["effort"], "high");
}

#[test]
fn a_copy_that_ends_at_another_turn_is_deleted() {
    let mut run = Run::started(None);
    run.act(fork());
    run.feed(&copied());
    run.take();
    run.feed(&last_turn(TURN_COMMAND));
    let fx = run.take();
    assert!(refusal(&fx).contains("didn't end at that turn"));
    let deleted = sent(&fx, "thread/delete").remove(0);
    assert_eq!(deleted["params"]["threadId"], COPY);
}

#[test]
fn what_codex_refuses_is_said_in_words() {
    let running = format!("lastTurnId '{TURN_IMAGE}' identifies an in-progress turn");
    let cases = [
        (running.as_str(), FORK_RUNNING),
        ("turn not found: x", "doesn't have that turn"),
        ("no rollout found for thread id x", "no rollout found"),
        ("unknown method thread/fork", "unknown method"),
    ];
    for (said, words) in cases {
        let mut run = Run::started(None);
        run.act(fork());
        run.take();
        let error = json!({ "code": -32600, "message": said });
        run.feed(&json!({ "id": "$thread/fork", "error": error }).to_string());
        let fx = run.take();
        assert!(refusal(&fx).contains(words), "{}", refusal(&fx));
        assert!(fx.writes.is_empty());
    }
}

#[test]
fn an_agent_that_goes_back_is_on_the_copy_and_the_old_thread_is_let_go() {
    let mut run = Run::started(None);
    let agent = names::agent(Vendor::Codex, THREAD);
    let Action::Fork { key, place, fork } = fork() else {
        unreachable!()
    };
    let fork = Box::new(Forked {
        agent: Some(agent),
        ..*fork
    });
    run.act(Action::Fork { key, place, fork });
    run.feed(&copied());
    run.take();
    run.feed(&last_turn(TURN_IMAGE));
    let fx = run.take();
    assert_eq!(fx.results, [(key, ActionOutcome::Started { agent })]);
    let left = sent(&fx, "thread/unsubscribe").remove(0);
    assert_eq!(left["params"]["threadId"], THREAD);
    let shown = fx.agents.iter().find(|shown| shown.id == agent).unwrap();
    assert_eq!(shown.vendor_session_id.as_deref(), Some(COPY));

    // It goes on in the copy.
    run.act(Action::Send {
        key: super::key(10),
        agent,
        text: "Another way".into(),
        refs: Vec::new(),
        attachments: Vec::new(),
        mode: SendMode::Queue,
        named: false,
    });
    let turn = sent(&run.take(), "turn/start").remove(0);
    assert_eq!(turn["params"]["threadId"], COPY);

    // An undo gives it the old thread back, whose lines count again.
    run.act(Action::Adopt {
        key: super::key(11),
        place: super::place(),
        agent,
        thread: THREAD.into(),
    });
    let fx = run.take();
    let left = sent(&fx, "thread/unsubscribe").remove(0);
    assert_eq!(left["params"]["threadId"], COPY);
    assert_eq!(run.server.agents[&agent], THREAD);
    assert!(!run.server.retired.contains(THREAD));
    assert!(run.server.retired.contains(COPY));
}
