// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Letting an idle thread go, and taking it up again for the next message.

use super::*;

#[test]
fn an_idle_thread_lets_go_and_the_next_message_resumes_it() {
    let mut run = Run::started(None);
    assert!(!run.server.can_release(agent()), "a turn runs");
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();
    assert!(run.server.can_release(agent()));

    run.server.release(agent(), &mut run.fx);
    let fx = run.take();
    assert_eq!(
        sent_once(&fx, "thread/unsubscribe")["params"]["threadId"],
        THREAD
    );
    assert!(fx.results.is_empty());
    run.feed(r#"{"id":"$thread/unsubscribe","result":{}}"#);
    assert!(run.take().results.is_empty());

    run.act(send(key(2), "again", SendMode::Queue));
    let fx = run.take();
    assert_eq!(
        sent_once(&fx, "thread/resume")["params"]["threadId"],
        THREAD
    );
    assert!(sent(&fx, "turn/start").is_empty());
    run.feed_all(&fixture("resume.jsonl"));
    let fx = run.take();
    assert_eq!(
        sent_once(&fx, "turn/start")["params"]["input"][0]["text"],
        "again"
    );
}

#[test]
fn a_message_on_its_way_or_a_prompt_keeps_the_thread() {
    let mut run = Run::started(None);
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();
    run.act(send(key(2), "again", SendMode::Queue));
    assert!(!run.server.can_release(agent()), "a turn starts");

    let mut run = Run::started(None);
    run.feed_all(&fixture_lines("turn-command.jsonl", 1, 13));
    run.take();
    assert!(!run.server.can_release(agent()), "an approval waits on you");
}

#[test]
fn an_unknown_agent_has_nothing_to_release() {
    let run = Run::ready();
    assert!(!run.server.can_release(agent()));
}

#[test]
fn a_fresh_session_leaves_the_old_thread_and_drops_its_late_lines() {
    let mut run = Run::started(None);
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();

    // A start for an agent that has a thread is a fresh session for it.
    let fresh = "01a17276-ffff-7bb1-8561-9ac24632a961";
    let Action::Start { place, spec, .. } = start(key(2), None) else {
        unreachable!()
    };
    run.act(Action::Start {
        key: key(2),
        place,
        spec,
        first: None,
        agent: Some(agent()),
    });
    assert_eq!(sent(&run.take(), "thread/start").len(), 1);
    let started: Vec<String> = fixture_lines("turn-image.jsonl", 1, 2)
        .iter()
        .map(|line| line.replace(THREAD, fresh))
        .collect();
    run.feed_all(&started);
    let fx = run.take();
    assert_eq!(
        fx.results,
        [(key(2), ActionOutcome::Started { agent: agent() })]
    );
    assert_eq!(
        sent_once(&fx, "thread/unsubscribe")["params"]["threadId"],
        THREAD
    );
    assert_eq!(
        agent_update(&fx, agent()).vendor_session_id.as_deref(),
        Some(fresh)
    );
    assert!(!run.server.threads.contains_key(THREAD));

    // A turn the old thread still reports reaches no one.
    run.feed(&fixture_lines("turn-image.jsonl", 10, 10)[0]);
    let fx = run.take();
    assert!(fx.agents.is_empty(), "{:?}", fx.agents);
    assert!(upserts(&fx).is_empty());
    assert!(!run.server.strays.contains_key(THREAD));
}

fn compact_at(n: u128, tokens: Option<u32>) -> Action {
    Action::SetCompactAt {
        key: key(n),
        agent: agent(),
        tokens,
    }
}

/// The compaction point the only `thread/resume` in `fx` sends.
fn resumed_at(fx: &Effects) -> Value {
    sent_once(fx, "thread/resume")["params"]["config"]["model_auto_compact_token_limit"].clone()
}

#[test]
fn a_new_compaction_point_lets_an_idle_thread_go_to_load_it() {
    let mut run = Run::started(None);
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();

    run.act(compact_at(2, Some(300_000)));
    let fx = run.take();
    assert_eq!(fx.results, [(key(2), ActionOutcome::Done)]);
    assert_eq!(
        sent_once(&fx, "thread/unsubscribe")["params"]["threadId"],
        THREAD
    );
    run.feed(r#"{"id":"$thread/unsubscribe","result":{}}"#);
    run.take();

    // The same point again has nothing to load.
    run.act(compact_at(3, Some(300_000)));
    let fx = run.take();
    assert_eq!(fx.results, [(key(3), ActionOutcome::Done)]);
    assert!(fx.writes.is_empty(), "{:?}", written(&fx));

    run.act(send(key(4), "again", SendMode::Queue));
    assert_eq!(resumed_at(&run.take()), 300_000);
}

#[test]
fn a_busy_thread_takes_a_new_compaction_point_once_its_turn_ends() {
    let mut run = Run::started(None);
    run.act(compact_at(2, Some(400_000)));
    let fx = run.take();
    assert_eq!(fx.results, [(key(2), ActionOutcome::Done)]);
    assert!(sent(&fx, "thread/unsubscribe").is_empty(), "a turn runs");

    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    let fx = run.take();
    assert_eq!(
        sent_once(&fx, "thread/unsubscribe")["params"]["threadId"],
        THREAD
    );
    assert!(!run.server.threads[THREAD].recompact);

    run.act(send(key(3), "again", SendMode::Queue));
    assert_eq!(resumed_at(&run.take()), 400_000);
}

#[test]
fn a_thread_let_go_takes_a_new_compaction_point_with_its_next_resume() {
    let mut run = Run::started(None);
    run.feed_all(&fixture("turn-image.jsonl")[2..]);
    run.take();
    run.server.release(agent(), &mut run.fx);
    run.take();

    // Back to the model's own point, which no config names.
    run.act(compact_at(2, None));
    let fx = run.take();
    assert_eq!(fx.results, [(key(2), ActionOutcome::Done)]);
    assert!(fx.writes.is_empty(), "{:?}", written(&fx));
    assert!(!run.server.threads[THREAD].recompact);

    run.act(send(key(3), "again", SendMode::Queue));
    let resume = sent_once(&run.take(), "thread/resume");
    assert!(resume["params"].get("config").is_none(), "{resume}");
}

#[test]
fn an_unknown_agent_has_no_compaction_point_to_take() {
    let mut run = Run::ready();
    run.act(compact_at(1, Some(200_000)));
    assert_eq!(run.take().results, [(key(1), ActionOutcome::UnknownAgent)]);
}
