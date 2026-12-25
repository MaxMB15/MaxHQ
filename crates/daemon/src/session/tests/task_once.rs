// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Tasks that run once: on their time, late after a sleep or a restart, or
//! missed, and never twice.

use maxhq_protocol::tasks::{Run, RunCause, RunOutcome, Task, TaskTarget, Trigger, Zone};
use serde_json::json;

use super::tasks::{task, MINUTE};
use super::*;
use crate::session::scheduled::approval;

const HOUR: Duration = Duration::from_secs(60 * 60);

/// A task that runs once, `after` the harness's start.
fn once(h: &Harness, name: &str, after: Duration, target: TaskTarget) -> Task {
    task(name, at(h, after), target)
}

fn at(h: &Harness, after: Duration) -> Trigger {
    let after = u64::try_from(after.as_millis()).unwrap();
    Trigger::Once {
        at: Timestamp(h.epoch.0 + after),
        zone: Zone("Europe/Amsterdam".into()),
        done: false,
    }
}

/// How many times `text` starts a message the holder got.
fn sent(h: &Harness, session: SessionId, text: &str) -> usize {
    h.sent(session)
        .iter()
        .filter(|sent| sent.starts_with(text))
        .count()
}

impl Harness {
    /// Waits for a task's one run, which the agent works on, and ends it.
    async fn ran_once(&mut self, task: &Task, agent: AgentId, session: SessionId) -> Run {
        self.run_where(task.id, "the run", |run| run.outcome == RunOutcome::Running)
            .await;
        // A `maxd` that just started reads what the agent says before it's
        // back at its holder as a replay, so the prompt gets there first.
        eventually("the prompt", || sent(self, session, &task.prompt) > 0).await;
        self.moves(session, agent, Activity::Busy).await;
        self.moves(session, agent, Activity::DoneUnread).await;
        self.run_where(task.id, "the end", |run| run.outcome == RunOutcome::Done)
            .await
    }
}

#[tokio::test]
async fn it_runs_on_its_time_and_stays_in_the_list_as_done() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    assert_eq!(saved.next_run, Some(Timestamp(h.epoch.0 + 3_600_000)));

    h.clock.advance(59 * MINUTE);
    tokio::time::sleep(QUIET).await;
    assert!(h.runs(saved.id).is_empty());
    h.clock.advance(MINUTE);
    let run = h.ran_once(&saved, agent, session).await;
    assert_eq!((run.cause, run.due), (RunCause::Timer, None));
    assert_eq!(sent(&h, session, "Run Deploy"), 1);

    let done = h.published_task(saved.id).expect("it stays");
    assert!(done.trigger.is_done() && !done.enabled);
    assert_eq!(done.next_run, None);
    assert_eq!(
        done.last_run.map(|last| last.outcome),
        Some(RunOutcome::Done)
    );

    // Neither time, a restart nor a clock set back runs it again.
    h.clock.advance(24 * HOUR);
    tokio::time::sleep(QUIET).await;
    h.restart().await;
    h.clock.set_back(48 * HOUR);
    h.clock.advance(47 * HOUR);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.runs(saved.id).len(), 1);
    assert_eq!(sent(&h, session, "Run Deploy"), 1);
}

#[tokio::test]
async fn one_slept_through_runs_late_and_says_so() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    h.clock.advance(4 * HOUR);
    let run = h.ran_once(&saved, agent, session).await;
    assert_eq!(run.due, saved.next_run);
    assert_eq!(run.started, Timestamp(h.epoch.0 + 4 * 3_600_000));
    // The harness starts on Friday 2027-01-15 at 08:00 UTC.
    assert_eq!(
        sent(
            &h,
            session,
            "Run Deploy\n\n[MaxHQ] This run is late. It was due on Friday, January 15, 2027 at \
             10:00, Europe/Amsterdam."
        ),
        1
    );
    let last = h.published_task(saved.id).and_then(|task| task.last_run);
    assert_eq!(last.and_then(|last| last.due), saved.next_run);
}

#[tokio::test]
async fn one_slept_through_for_too_long_is_missed_and_takes_another_time() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    h.clock.advance(14 * HOUR);
    let missed = h
        .run_where(saved.id, "the missed run", |run| {
            run.outcome == RunOutcome::Missed
        })
        .await;
    assert_eq!(Some(missed.started), saved.next_run);
    let done = h.published_task(saved.id).expect("it stays");
    assert!(done.trigger.is_done() && !done.enabled);
    assert_eq!(sent(&h, session, "Run Deploy"), 0);

    // Another time turns it back on, whatever the client says of it.
    let again = Task {
        trigger: at(&h, 15 * HOUR),
        ..done
    };
    let again = h.save(again).await;
    assert!(again.enabled && !again.trigger.is_done());
    h.clock.advance(HOUR);
    h.ran_once(&again, agent, session).await;
    assert_eq!(h.runs(saved.id).len(), 2);
}

#[tokio::test]
async fn one_whose_time_came_while_maxd_was_down_runs_once_it_is_back() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    h.stop().await;
    h.clock.advance(2 * HOUR);
    h.boot();
    let run = h.ran_once(&saved, agent, session).await;
    assert_eq!(run.due, saved.next_run);
    h.restart().await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.runs(saved.id).len(), 1);
    assert_eq!(sent(&h, session, "Run Deploy"), 1);
}

#[tokio::test]
async fn one_that_comes_due_during_a_run_waits_for_it() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    assert_eq!(h.run_now(saved.id).await, ActionOutcome::Done);
    h.moves(session, agent, Activity::Busy).await;
    h.clock.advance(HOUR);
    eventually("it's done", || {
        h.published_task(saved.id)
            .is_some_and(|task| task.trigger.is_done())
    })
    .await;
    assert_eq!(h.runs(saved.id).len(), 1);
    h.moves(session, agent, Activity::DoneUnread).await;
    h.run_where(saved.id, "its own run", |run| run.cause == RunCause::Timer)
        .await;
    assert_eq!(h.runs(saved.id).len(), 2);
}

#[tokio::test]
async fn one_that_waited_for_a_run_as_maxd_stopped_says_it_was_missed() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let saved = h.save(once(&h, "Deploy", HOUR, target)).await;
    assert_eq!(h.run_now(saved.id).await, ActionOutcome::Done);
    h.moves(session, agent, Activity::Busy).await;
    h.clock.advance(HOUR);
    eventually("it's done", || {
        h.published_task(saved.id)
            .is_some_and(|task| task.trigger.is_done())
    })
    .await;
    let before = sent(&h, session, "Run Deploy");
    for _ in 0..2 {
        h.restart().await;
        let missed = h
            .run_where(saved.id, "the missed run", |run| {
                run.outcome == RunOutcome::Missed
            })
            .await;
        assert_eq!(Some(missed.started), saved.next_run);
        assert_eq!(
            missed.error.as_deref(),
            Some("MaxHQ restarted before the run began.")
        );
        // It's said once, and it doesn't run late after all.
        assert_eq!(h.runs(saved.id).len(), 2);
    }
    assert_eq!(sent(&h, session, "Run Deploy"), before);
}

#[tokio::test]
async fn a_time_that_passed_is_refused_and_a_done_task_only_runs_now() {
    let mut h = Harness::new();
    let (agent, session, target) = h.idle_target().await;
    let passed = once(&h, "Late", Duration::ZERO, target.clone());
    let refused = |outcome: ActionOutcome| {
        assert!(
            matches!(&outcome, ActionOutcome::Refused { reason } if reason.contains("has passed")),
            "{outcome:?}"
        );
    };
    refused(h.save_answer(passed).await);

    let saved = h.save(once(&h, "Deploy", HOUR, target.clone())).await;
    h.clock.advance(HOUR);
    h.ran_once(&saved, agent, session).await;
    let id = saved.id;
    let on = |key| ClientMessage::SetTaskEnabled {
        key,
        task: id,
        enabled: true,
        seen: None,
    };
    refused(h.act(on).await);
    // A new name leaves it done, even from a client that calls it on.
    let renamed = Task {
        name: "Deployed".into(),
        ..saved
    };
    let renamed = h.save(renamed).await;
    assert!(renamed.trigger.is_done() && !renamed.enabled);
    assert_eq!(h.run_now(id).await, ActionOutcome::Done);
    h.run_where(id, "the run", |run| run.cause == RunCause::Now)
        .await;

    // One you paused through its time doesn't come back on either.
    let paused = Task {
        enabled: false,
        ..once(&h, "Paused", 2 * HOUR, target)
    };
    let id = h.save(paused).await.id;
    h.clock.advance(2 * HOUR);
    let on = |key| ClientMessage::SetTaskEnabled {
        key,
        task: id,
        enabled: true,
        seen: None,
    };
    refused(h.act(on).await);
    assert!(h.runs(id).is_empty());
}

#[tokio::test]
async fn an_agent_makes_one_that_waits_and_an_approval_after_its_time_runs_it_late() {
    let mut h = Harness::new();
    let (lead, session) = h.start_claude(Some("Lead")).await;
    h.allow(lead, vec![Vendor::Claude]).await;
    h.moves(session, lead, Activity::Idle).await;
    let caller = (lead, session);
    // It's Friday 2027-01-15, 08:00 UTC.
    let ask = |key: &str| {
        json!({
            "request_id": key,
            "prompt": "Ship it",
            "schedule": {"type": "once", "at": "2027-01-15T18:00", "timeZone": "Europe/Amsterdam"},
        })
    };
    let (id, answer) = h.ask_task(caller, "s1", ask("s1")).await;
    let words = "Once, on Friday, January 15, 2027 at 18:00, Europe/Amsterdam";
    assert_eq!(answer["runs"], words);
    assert_eq!(answer["waits_for_approval"], true);
    let card = h.task_card().await;
    let question = h.task_question(lead).await;
    let facts = question.consent.expect("it's a consent card").facts;
    assert!(facts
        .iter()
        .any(|fact| fact.label == "Runs" && fact.value == words));

    // Its time comes and goes while it waits for you.
    h.clock.advance(10 * HOUR);
    tokio::time::sleep(QUIET).await;
    assert!(h.runs(id).is_empty());
    assert_eq!(
        h.answer_task(card.id, approval::APPROVE).await,
        AnswerOutcome::Accepted
    );
    let run = h
        .run_where(id, "the late run", |run| run.outcome == RunOutcome::Running)
        .await;
    assert!(run.due.is_some());
    h.moves(session, lead, Activity::Busy).await;
    h.moves(session, lead, Activity::Idle).await;

    // Once done, the agent can't have it run again without a new time,
    // which you approve again.
    let run = json!({"request_id": "r1", "task": id});
    assert!(h
        .call(session, lead, "r1", "run_task_now", run)
        .await
        .is_err());
    let on = json!({"request_id": "e1", "task": id, "enabled": true});
    assert!(h
        .call(session, lead, "e1", "schedule_task", on)
        .await
        .is_err());
    let later =
        json!({"request_id": "e2", "task": id, "schedule": {"type": "once", "inMinutes": 30}});
    let (_, answer) = h.ask_task(caller, "e2", later).await;
    assert_eq!(answer["waits_for_approval"], true);
}
