// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to just before one of your messages.

use maxhq_protocol::processes::{AgentRunning, AgentWait};
use maxhq_protocol::rewind::{RewindPlan, RewindSession};
use maxhq_protocol::timeline::{FileEdit, FileOp, TurnId};

use super::fork::{asked, of, two_turns};
use super::*;

fn read(agent: AgentId, turn: &str) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    let turn = TurnId(turn.to_owned());
    move |key| ClientMessage::ReadRewind { key, agent, turn }
}

/// What going back would do.
fn plan(outcome: ActionOutcome) -> RewindPlan {
    match outcome {
        ActionOutcome::Rewind { plan } => *plan,
        other => panic!("expected a plan, got {other:?}"),
    }
}

/// An edit to the file at `path`.
fn edit(agent: AgentId, id: &str, path: &str) -> TimelineItem {
    let change = FileEdit {
        path: path.into(),
        old_path: None,
        op: FileOp::Modify,
        additions: 1,
        deletions: 1,
        patch: None,
    };
    let body = ItemBody::FileChange {
        changes: vec![change],
    };
    item(agent, id, ItemStatus::Completed, body)
}

#[tokio::test]
async fn a_read_says_what_goes_and_what_stays_and_changes_nothing() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let mut items = two_turns(agent);
    let inside = h.folder.join("docs").join("api.md");
    let outside = h.folder.with_file_name("elsewhere.md");
    items.extend([
        of(
            "claude:u2",
            command(agent, "c1", "git status", ItemStatus::Completed),
        ),
        of(
            "claude:u2",
            edit(agent, "e1", &inside.display().to_string()),
        ),
        of(
            "claude:u2",
            edit(agent, "e2", &outside.display().to_string()),
        ),
        asked(agent, "claude:u3", "And the tests", Vec::new()),
        of(
            "claude:u3",
            reply(agent, "r3", "Green.", ItemStatus::Completed),
        ),
    ]);
    h.lived(agent, session, items, Activity::Idle).await;
    let before = h.items(agent).await;
    let running = AgentRunning {
        count: 1,
        names: vec!["pnpm dev".into()],
        ..AgentRunning::default()
    };
    let jobs = [(session, running.clone())].into_iter().collect();
    h.fakes.ports.set_jobs(jobs);
    eventually("what runs", || h.agent(agent).running.is_some()).await;

    let plan = plan(h.act(read(agent, "claude:u2")).await);
    assert_eq!(plan.text, "Now the docs");
    assert_eq!((plan.replies, plan.messages), (2, 1));
    assert_eq!(plan.session, RewindSession::Copy);
    assert!(plan.asks_again, "its CLI runs, and a copy forgets answers");
    let stays = &plan.stays;
    assert_eq!(stays.commands.count, 1);
    assert_eq!(stays.commands.items[0].item, ItemId("c1".into()));
    let docs = Path::new("docs").join("api.md").display().to_string();
    assert_eq!(stays.files.items[0].text, docs);
    assert_eq!(stays.outside.items[0].text, outside.display().to_string());
    assert_eq!(stays.running, Some(running));
    assert!(stays.running_stops);

    assert!(h.vendors.forks().is_empty(), "it only looked");
    assert_eq!(h.items(agent).await, before);
}

#[tokio::test]
async fn a_read_of_the_first_message_starts_over_and_one_the_cli_lost_says_so() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.vendors.fail_fork("no such message");
    let first = plan(h.act(read(agent, "claude:u1")).await);
    assert_eq!(first.session, RewindSession::Fresh);
    assert!(!first.asks_again, "a new session has nothing to forget");

    let refusal = h.act(read(agent, "claude:u2")).await;
    assert_eq!(reason(&refusal), "no such message");
    let refusal = h.act(read(agent, "claude:gone")).await;
    assert!(reason(&refusal).contains("doesn't have that message"));
}

#[tokio::test]
async fn an_agent_that_works_or_waits_cant_go_back() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let waits = |on| Activity::Waiting { on };
    let cases = [
        (Activity::Busy, "is working"),
        (Activity::BusyInSubagents, "sub-agent"),
        (
            Activity::WaitingForLimitReset { resets_at: None },
            "usage limit",
        ),
        (
            waits(AgentWait::Task {
                name: "pnpm dev".into(),
            }),
            "waits on pnpm dev",
        ),
        (waits(AgentWait::Agents { count: 2 }), "agents it started"),
    ];
    for (activity, words) in cases {
        h.lived(agent, session, two_turns(agent), activity).await;
        let refusal = h.act(read(agent, "claude:u2")).await;
        assert!(reason(&refusal).contains(words), "{refusal:?}");
    }
    let items = vec![queued(agent, "q1", "And then the tests")];
    h.lived(agent, session, items, Activity::Idle).await;
    let refusal = h.act(read(agent, "claude:u2")).await;
    assert!(reason(&refusal).contains("still waits"), "{refusal:?}");
}

#[tokio::test]
async fn only_an_agent_maxhq_runs_goes_back() {
    let mut h = Harness::new();
    let outside = h.outside(&Uuid::now_v7().to_string(), Activity::Idle);
    let refusal = h.act(read(outside, "claude:u1")).await;
    assert!(reason(&refusal).contains("runs in a terminal"));

    let (lead, session) = h.start_claude(None).await;
    let sub = Agent {
        id: AgentId::derive("sub"),
        parent: Some(lead),
        ..h.agent(lead)
    };
    let say = Say {
        agents: vec![sub.clone()],
        ..Say::default()
    };
    h.say(session, &say).await;
    let refusal = h.act(read(sub.id, "claude:u1")).await;
    assert!(reason(&refusal).contains("Take back the agent that started it"));

    let nobody = h.act(read(AgentId::derive("nobody"), "t")).await;
    assert_eq!(nobody, ActionOutcome::UnknownAgent);
}
