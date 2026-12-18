// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to just before one of your messages.

use maxhq_protocol::processes::{AgentRunning, AgentWait};
use maxhq_protocol::rewind::{RewindPlan, RewindSession};
use maxhq_protocol::timeline::{FileEdit, FileOp, TurnId};

use super::fork::{asked, of, two_turns};
use super::*;

pub(super) fn read(agent: AgentId, turn: &str) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    let turn = TurnId(turn.to_owned());
    move |key| ClientMessage::ReadRewind { key, agent, turn }
}

/// What going back would do.
pub(super) fn plan(outcome: ActionOutcome) -> RewindPlan {
    match outcome {
        ActionOutcome::Rewind { plan } => *plan,
        other => panic!("expected a plan, got {other:?}"),
    }
}

/// An edit to the file at `path`.
pub(super) fn edit(agent: AgentId, id: &str, path: &str) -> TimelineItem {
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

pub(super) fn rewind(agent: AgentId, turn: &str) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    let turn = TurnId(turn.to_owned());
    move |key| ClientMessage::RewindAgent {
        key,
        agent,
        turn,
        files: None,
    }
}

/// The name a rewind's line goes by in [`Harness::reads`].
const BACK: &str = "back";

/// A turn of yours and the reply to it.
fn turn(agent: AgentId, id: &str, text: &str, said: &str) -> Vec<TimelineItem> {
    let item = format!("r-{id}");
    vec![
        asked(agent, id, text, Vec::new()),
        of(id, reply(agent, &item, said, ItemStatus::Completed)),
    ]
}

/// What a message said after the line about going back.
fn after_note(sent: &str) -> &str {
    assert!(
        sent.contains("took this conversation back"),
        "no note in {sent}"
    );
    assert!(sent.contains("files weren't put back"), "{sent}");
    maxhq_core::handoff::strip(sent)
}

impl Harness {
    /// The agent's timeline: each item's ID, with a rewind's line as
    /// [`BACK`].
    async fn reads(&self, agent: AgentId) -> Vec<String> {
        let items = self.items(agent).await;
        assert!(items.iter().all(|item| item.agent == agent), "{items:?}");
        items
            .into_iter()
            .map(|item| match item.body {
                ItemBody::Rewind { .. } => BACK.to_owned(),
                _ => item.id.0,
            })
            .collect()
    }

    /// Takes a Codex agent on `thread-1` back to `turn`, with its thread
    /// copied up to `last` as `thread-2`.
    async fn codex_goes_back(&mut self, agent: AgentId, server: SessionId, turn: &str, last: &str) {
        let key = IdempotencyKey::generate();
        self.phone.send(rewind(agent, turn)(key));
        self.logged(&format!("fork thread-1 after {last} {key}"))
            .await;
        let copy = Agent {
            vendor_session_id: Some("thread-2".into()),
            ..self.reported(agent, Activity::Idle)
        };
        let say = Say {
            agents: vec![copy],
            results: vec![(key, ActionOutcome::Started { agent })],
            ..Say::default()
        };
        self.say(server, &say).await;
        assert_eq!(self.phone.result(key).await, ActionOutcome::Done);
    }

    /// The items a search for `words` finds.
    async fn searches(&mut self, words: &str) -> Vec<String> {
        let found = self.search(words).await;
        found.hits.into_iter().map(|hit| hit.item.0).collect()
    }
}

#[tokio::test]
async fn a_claude_agent_goes_on_from_before_the_message() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let mut items = two_turns(agent);
    let mut commit = command(
        agent,
        "c1",
        "git commit -m 'Write the docs'",
        ItemStatus::Completed,
    );
    if let ItemBody::Command { output, .. } = &mut commit.body {
        *output = "[main 1a2b3c4] Write the docs".into();
    }
    items.push(of("claude:u2", commit));
    h.lived(agent, session, items, Activity::Idle).await;
    let before = h.agent(agent);
    let old = h.stored(agent).vendor_session;

    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let asked = h.vendors.forks();
    assert_eq!(asked.len(), 1);
    assert_eq!(
        (asked[0].session.as_str(), asked[0].turn.as_str()),
        (old.as_str(), "u2")
    );

    // It's the same agent, asleep on the copy, and the timeline ends where
    // the message was.
    let shown = h.agent(agent);
    assert_eq!(shown.title, before.title);
    assert_eq!(shown.activity, Activity::Idle);
    assert!(shown.asleep);
    assert_eq!(shown.vendor_session_id, Some(asked[0].copy.clone()));
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    let items = h.items(agent).await;
    let ItemBody::Rewind {
        replies,
        messages,
        session: kept,
        stays,
        ..
    } = &items[2].body
    else {
        panic!("{items:?}");
    };
    assert_eq!((*replies, *messages, *kept), (1, 1, RewindSession::Copy));
    assert_eq!((stays.commits, stays.commands), (1, 1));

    // The old CLI stops, and what it still says reaches nobody.
    eventually("the old CLI stopping", || {
        h.holders.stops(session) == [STOP_GRACE]
    })
    .await;
    let stored = h.stored(agent);
    assert_eq!(stored.rewinds.left.len(), 1);
    assert_eq!(stored.rewinds.left[0].vendor_session, old);

    // Your next message starts the CLI on the copy, with one line about it.
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let holder = h.holders.last();
    assert_ne!(holder, session);
    let copy: Uuid = asked[0].copy.parse().unwrap();
    assert_eq!(h.vendors.launches().last(), Some(&(copy, true)));
    eventually("the message", || !h.sent(holder).is_empty()).await;
    let sent = h.sent(holder);
    assert_eq!(after_note(&sent[0]), "Another way");
    assert!(sent[0].contains("the commit you made"), "{}", sent[0]);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(holder)[1], "Go on", "only the first message has it");
}

#[tokio::test]
async fn late_news_of_the_old_session_doesnt_reach_the_agent() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.holders.linger_on_stop();
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let late = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        timeline: vec![upsert(
            agent,
            of(
                "claude:u2",
                reply(agent, "r2", "Late.", ItemStatus::Completed),
            ),
        )],
        ..Say::default()
    };
    h.say(session, &late).await;
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    assert_eq!(h.activity(agent), Activity::Idle);
}

#[tokio::test]
async fn a_rewound_agent_reads_the_same_after_a_restart() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let old = h.stored(agent).vendor_session;
    h.vendors.set_history(&old, two_turns(agent));
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.restart().await;
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    assert!(h.agent(agent).asleep, "a restart starts no CLI for it");

    // What it says from here on comes after the line.
    let copy = h.stored(agent).vendor_session;
    let mut history = two_turns(agent);
    history.truncate(2);
    history.extend(turn(agent, "claude:u3", "Another way", "Sure."));
    h.vendors.set_history(&copy, history);
    h.restart().await;
    assert_eq!(
        h.reads(agent).await,
        ["claude:u1", "r1", BACK, "claude:u3", "r-claude:u3"]
    );
}

#[tokio::test]
async fn a_resend_goes_back_once_even_after_a_restart() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let key = IdempotencyKey::generate();
    h.phone.send(rewind(agent, "claude:u2")(key));
    h.phone.send(rewind(agent, "claude:u2")(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    h.restart().await;
    h.phone.send(rewind(agent, "claude:u2")(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.vendors.forks().len(), 1);
    assert_eq!(h.stored(agent).rewinds.left.len(), 1);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
}

#[tokio::test]
async fn a_copy_that_fails_changes_nothing() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let before = (h.agent(agent), h.items(agent).await);
    let stored = serde_json::to_value(h.stored(agent)).unwrap();
    h.vendors.fail_fork("the copy didn't end at that turn");
    let refusal = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(reason(&refusal), "the copy didn't end at that turn");
    assert_eq!((h.agent(agent), h.items(agent).await), before);
    assert_eq!(serde_json::to_value(h.stored(agent)).unwrap(), stored);
    assert!(h.holders.stops(session).is_empty());

    // It goes on as it was.
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(session), ["Go on"]);
}

#[tokio::test]
async fn a_stop_while_the_copy_is_made_leaves_the_old_conversation() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let old = h.stored(agent).vendor_session;
    h.vendors.set_history(&old, two_turns(agent));
    h.vendors.hold_reads("copies");
    let key = IdempotencyKey::generate();
    h.phone.send(rewind(agent, "claude:u2")(key));
    eventually("the copy", || h.vendors.waiting_reads() == 1).await;
    h.restart().await;
    h.vendors.release_reads("copies");
    let all = ["claude:u1", "r1", "claude:u2", "r2"];
    assert_eq!(h.reads(agent).await, all);
    let stored = h.stored(agent);
    assert_eq!(stored.vendor_session, old);
    assert!(stored.rewinds.is_empty());

    // The same request does it now.
    h.phone.send(rewind(agent, "claude:u2")(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
}

#[tokio::test]
async fn what_comes_while_it_goes_back_waits_for_it() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.vendors.hold_reads("copies");
    let key = IdempotencyKey::generate();
    h.phone.send(rewind(agent, "claude:u2")(key));
    eventually("the copy", || h.vendors.waiting_reads() == 1).await;
    let message = IdempotencyKey::generate();
    h.phone.send(ClientMessage::SendInput {
        key: message,
        agent,
        input: UserInput {
            text: "Another way".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(session).is_empty(), "the old session got it");
    assert_eq!(h.reads(agent).await.len(), 4, "its timeline still opens");
    h.vendors.release_reads("copies");
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.phone.result(message).await, ActionOutcome::Done);
    assert!(h.sent(session).is_empty());
    let holder = h.holders.last();
    assert_eq!(after_note(&h.sent(holder)[0]), "Another way");
}

#[tokio::test]
async fn going_back_twice_goes_back_from_where_it_was() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let mut items = two_turns(agent);
    items.extend(turn(agent, "claude:u3", "And the tests", "Green."));
    h.lived(agent, session, items, Activity::Idle).await;
    let outcome = h.act(rewind(agent, "claude:u3")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let first = h.stored(agent).vendor_session;
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.vendors.forks()[1].session, first);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    assert_eq!(h.stored(agent).rewinds.left.len(), 2);

    // A message that went is gone.
    let refusal = h.act(rewind(agent, "claude:u3")).await;
    assert!(reason(&refusal).contains("doesn't have that message"));
}

#[tokio::test]
async fn the_first_message_starts_a_new_session() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let old = h.stored(agent).vendor_session;
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert!(h.vendors.forks().is_empty(), "there's nothing to copy");
    assert_eq!(h.reads(agent).await, [BACK]);
    h.restart().await;
    assert_eq!(h.reads(agent).await, [BACK]);

    assert_eq!(h.send(agent, "From scratch").await, ActionOutcome::Done);
    let (uuid, resume) = *h.vendors.launches().last().unwrap();
    assert!(!resume, "a new session has nothing to resume");
    assert_ne!(uuid.to_string(), old);
    let sent = h.sent(h.holders.last());
    assert_eq!(after_note(&sent[0]), "From scratch");
}

#[tokio::test]
async fn the_first_message_after_a_move_takes_the_conversation_along_again() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    h.lived(
        agent,
        server,
        turn(agent, "t1", "Ship it", "Shipped."),
        Activity::Idle,
    )
    .await;
    let claude = h.claude;
    let moved = h.act(|key| ClientMessage::SetModel {
        key,
        agent,
        model: String::new(),
        account: Some(claude),
    });
    assert_eq!(moved.await, ActionOutcome::Done);
    eventually("a Claude CLI", || h.vendors.launches().len() == 1).await;
    assert_eq!(h.send(agent, "Test it").await, ActionOutcome::Done);
    let session = h.holders.last();
    h.lived(
        agent,
        session,
        turn(agent, "claude:u1", "Test it", "Green."),
        Activity::Idle,
    )
    .await;

    let refusal = h.act(rewind(agent, "t1")).await;
    assert!(reason(&refusal).contains("moved to another vendor"));
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let items = h.items(agent).await;
    assert_eq!(items.last().unwrap().status, ItemStatus::Pending);
    assert_eq!(h.send(agent, "Lint it").await, ActionOutcome::Done);
    eventually("a new CLI", || h.vendors.launches().len() == 2).await;
    assert!(!h.vendors.launches()[1].1);
    let sent = h.sent(h.holders.last());
    assert!(sent[0].contains("Shipped."), "{}", sent[0]);
    assert!(!sent[0].contains("Green."), "{}", sent[0]);
    assert_eq!(after_note(&sent[0]), "Lint it");
    let items = h.items(agent).await;
    let marker = items
        .iter()
        .find(|item| matches!(item.body, ItemBody::Rewind { .. }));
    assert_eq!(marker.unwrap().status, ItemStatus::Completed);
}

#[tokio::test]
async fn a_codex_agent_goes_on_in_the_copy_of_its_thread() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    let mut items = turn(agent, "t1", "Ship it", "Shipped.");
    items.extend(turn(agent, "t2", "And the docs", "Written."));
    h.lived(agent, server, items, Activity::Idle).await;

    h.codex_goes_back(agent, server, "t2", "t1").await;
    assert_eq!(h.reads(agent).await, ["t1", "r-t1", BACK]);
    let stored = h.stored(agent);
    assert_eq!(stored.vendor_session, "thread-2");
    assert_eq!(stored.rewinds.left[0].vendor_session, "thread-1");
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let sent = h.sent(server);
    assert_eq!(after_note(sent.last().unwrap()), "Another way");

    // The old thread's news no longer counts.
    let late = Say {
        agents: vec![Agent {
            vendor_session_id: Some("thread-1".into()),
            ..h.reported(agent, Activity::Busy)
        }],
        ..Say::default()
    };
    h.say(server, &late).await;
    assert_eq!(h.activity(agent), Activity::Idle);
}

#[tokio::test]
async fn a_codex_thread_that_cant_be_copied_stays_the_agents() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    let mut items = turn(agent, "t1", "Ship it", "Shipped.");
    items.extend(turn(agent, "t2", "And the docs", "Written."));
    h.lived(agent, server, items, Activity::Idle).await;
    let key = IdempotencyKey::generate();
    h.phone.send(rewind(agent, "t2")(key));
    h.logged(&format!("fork thread-1 after t1 {key}")).await;
    let refusal = ActionOutcome::Refused {
        reason: "no such turn".into(),
    };
    let say = Say {
        results: vec![(key, refusal.clone())],
        ..Say::default()
    };
    h.say(server, &say).await;
    assert_eq!(h.phone.result(key).await, refusal);
    assert_eq!(h.reads(agent).await, ["t1", "r-t1", "t2", "r-t2"]);
    let stored = h.stored(agent);
    assert_eq!(stored.vendor_session, "thread-1");
    assert!(stored.rewinds.is_empty());
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(server).last().unwrap(), "Go on");
}

#[tokio::test]
async fn an_agent_in_a_container_goes_back_there() {
    let mut h = Harness::on(restarts::server());
    let workspace = h.container(None);
    let (agent, session) = h.start_boxed_claude(None).await;
    h.lived_in_guest(agent, session).await;
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let cwd = h.stored(agent).cwd.to_string_lossy().into_owned();
    assert_eq!(h.vendors.forks()[0].cwd, cwd);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);

    h.fakes.places.down(workspace, "the container stopped");
    eventually("the link going down", || {
        matches!(h.agent(agent).link, AgentLink::Down { .. })
            || h.activity(agent) == Activity::NotAccessible
    })
    .await;
    // Nothing has to be copied to start over.
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
}

#[tokio::test]
async fn a_search_no_longer_finds_what_went() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    assert_eq!(h.searches("docs").await, ["claude:u2"]);
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert!(h.searches("docs").await.is_empty());
    assert_eq!(h.searches("rework").await, ["claude:u1"]);
    h.restart().await;
    assert_eq!(h.reads(agent).await.len(), 3);
    assert!(h.searches("docs").await.is_empty());
}

#[tokio::test]
async fn commands_you_ran_go_with_it_unless_they_still_run() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let terminal = maxhq_protocol::ids::TerminalId::generate();
    let ended = h.wrote(agent, terminal, 1, "make test", false).await;
    h.block_ended(agent, terminal, 1, Timestamp::now(), "ok");
    eventually("the command ending", || {
        h.session_card(agent, &ended).status == ItemStatus::Completed
    })
    .await;
    h.clock.advance(Duration::from_secs(1));
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);

    // The next one starts a card of its own, and one that runs stays.
    h.clock.advance(Duration::from_secs(1));
    let runs = h.wrote(agent, terminal, 2, "npm run dev", false).await;
    assert_ne!(runs, ended);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK, &runs.0]);
    h.clock.advance(Duration::from_secs(1));
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, [&runs.0, BACK]);
    h.restart().await;
    assert_eq!(h.reads(agent).await, [&runs.0, BACK]);
}

#[tokio::test]
async fn a_quote_of_what_went_says_the_agent_went_back() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let (reader, other) = h.start_claude(None).await;
    let quote = InlineRef::Quote {
        agent,
        agent_title: "docs".into(),
        item: ItemId("r2".into()),
        text: "Done too.".into(),
        position: 0,
        source: QuoteSource::Reply,
        from: None,
    };
    let text = format!("See {}", maxhq_protocol::context::REF_MARK);
    let items = vec![asked(reader, "claude:q1", &text, vec![quote])];
    h.lived(reader, other, items, Activity::Idle).await;
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let item = Some("r2".to_owned());
    let say = Say {
        reads: vec![(
            "quoted".into(),
            reader,
            agent.to_string(),
            None,
            item,
            None,
            None,
        )],
        ..Say::default()
    };
    h.say(other, &say).await;
    let answered =
        |h: &Harness| (h.vendors.log().into_iter()).find(|entry| entry.starts_with("tool quoted"));
    eventually("the read", || answered(&h).is_some()).await;
    let answer = answered(&h).unwrap();
    assert!(answer.contains("took the agent back"), "{answer}");
}

#[tokio::test]
async fn an_old_cli_that_outlived_maxd_ends_at_the_next_start() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.holders.linger_on_stop();
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert!(!h.holders.exited(session));
    h.restart().await;
    eventually("the old CLI ending", || !h.holders.ends(session).is_empty()).await;
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    assert!(h.agent(agent).asleep);
}

pub(super) fn undo(agent: AgentId) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    move |key| ClientMessage::UndoRewind {
        key,
        agent,
        files: true,
    }
}

pub(super) fn open(
    agent: AgentId,
    marker: &ItemId,
) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    let marker = marker.clone();
    move |key| ClientMessage::OpenRewound { key, agent, marker }
}

/// The line where the agent went back last, and whether it offers Undo and
/// to open what was there.
fn line(items: &[TimelineItem]) -> (ItemId, bool, bool) {
    items
        .iter()
        .rev()
        .find_map(|item| match item.body {
            ItemBody::Rewind { undo, open, .. } => Some((item.id.clone(), undo, open)),
            _ => None,
        })
        .unwrap_or_else(|| panic!("no line in {items:?}"))
}

impl Harness {
    /// A Claude agent taken back to its second message, with the holder it
    /// left and what it was.
    async fn taken_back(&mut self) -> (AgentId, SessionId, Vec<TimelineItem>) {
        let (agent, session) = self.start_claude(None).await;
        self.lived(agent, session, two_turns(agent), Activity::Idle)
            .await;
        let before = self.items(agent).await;
        let outcome = self.act(rewind(agent, "claude:u2")).await;
        assert_eq!(outcome, ActionOutcome::Done);
        (agent, session, before)
    }
}

/// Items without their ordinals, which a new timeline gives anew.
fn unplaced(items: &[TimelineItem]) -> Vec<TimelineItem> {
    let mut items = items.to_vec();
    items.iter_mut().for_each(|item| item.ordinal = 0);
    items
}

#[tokio::test]
async fn an_undo_brings_the_old_session_and_timeline_back() {
    let mut h = Harness::new();
    let (agent, session, before) = h.taken_back().await;
    let old = h.stored(agent).rewinds.left[0].vendor_session.clone();
    assert!(line(&h.items(agent).await).1, "it offers Undo");
    eventually("the old CLI ending", || h.holders.exited(session)).await;

    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
    let after = h.items(agent).await;
    assert_eq!(unplaced(&after), unplaced(&before));
    assert_eq!(h.searches("docs").await, ["claude:u2"]);
    let stored = h.stored(agent);
    assert_eq!(stored.vendor_session, old);
    assert!(stored.rewinds.left.is_empty());

    // The old session goes on as if nothing had happened.
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    let uuid: Uuid = old.parse().unwrap();
    assert_eq!(h.vendors.launches().last(), Some(&(uuid, true)));
    assert_eq!(h.sent(h.holders.last()), ["Go on"]);

    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("nothing to undo"));
}

#[tokio::test]
async fn an_undo_works_after_a_restart_and_a_resend_undoes_once() {
    let mut h = Harness::new();
    let (agent, _, before) = h.taken_back().await;
    let old = h.stored(agent).rewinds.left[0].vendor_session.clone();
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    h.restart().await;
    assert_eq!(h.reads(agent).await, [BACK]);

    let key = IdempotencyKey::generate();
    h.phone.send(undo(agent)(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);
    h.restart().await;
    h.phone.send(undo(agent)(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["claude:u1", "r1", BACK]);

    // Each undo takes one step.
    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
    assert_eq!(unplaced(&h.items(agent).await), unplaced(&before));
    assert_eq!(h.stored(agent).vendor_session, old);
    h.vendors.set_history(&old, two_turns(agent));
    h.restart().await;
    let all = ["claude:u1", "r1", "claude:u2", "r2"];
    assert_eq!(h.reads(agent).await, all);
}

#[tokio::test]
async fn an_undo_while_the_old_cli_stops_takes_it_up_again() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.holders.linger_on_stop();
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
    let key = IdempotencyKey::generate();
    h.phone.send(ClientMessage::SendInput {
        key,
        agent,
        input: UserInput {
            text: "Go on".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions().len(), 1, "two CLIs on one session");
    h.holders.exit(session, Some(0), None);
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.holders.sessions().len(), 2);
    assert_eq!(h.sent(h.holders.last()), ["Go on"]);
}

#[tokio::test]
async fn after_a_message_what_was_left_opens_as_a_new_agent() {
    let mut h = Harness::new();
    let (agent, _, before) = h.taken_back().await;
    let old = h.stored(agent).rewinds.left[0].vendor_session.clone();
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let holder = h.holders.last();
    let items = turn(agent, "claude:u3", "Another way", "Sure.");
    h.lived(agent, holder, items, Activity::Idle).await;
    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("Open what was here before"));
    let (marker, undoes, opens) = line(&h.items(agent).await);
    assert_eq!((undoes, opens), (false, true));
    h.restart().await;
    assert_eq!(line(&h.items(agent).await), (marker.clone(), false, true));

    let shown = h.reads(agent).await;
    let key = IdempotencyKey::generate();
    h.phone.send(open(agent, &marker)(key));
    let new = started(h.phone.result(key).await);
    assert_ne!(new, agent);
    let asked = h.vendors.forks().pop().unwrap();
    assert_eq!(asked.session, old);
    assert_eq!(asked.end, maxhq_protocol::guest::ForkEnd::Whole);
    let copied = h.items(new).await;
    let want: Vec<&str> = ids(&before);
    assert_eq!(ids(&copied)[..want.len()], want);
    assert!(matches!(copied.last().unwrap().body, ItemBody::Fork { from, .. } if from == agent));

    // The agent stays as it is, and a resend opens no second one.
    assert_eq!(h.reads(agent).await, shown);
    h.restart().await;
    h.phone.send(open(agent, &marker)(key));
    assert_eq!(started(h.phone.result(key).await), new);

    // Going back further leaves a chain, which still opens whole.
    let outcome = h.act(rewind(agent, "claude:u1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let again = started(h.act(open(agent, &marker)).await);
    assert_eq!(ids(&h.items(again).await)[..want.len()], want);
    let refusal = h.act(open(agent, &ItemId("elsewhere".into()))).await;
    assert!(reason(&refusal).contains("left no conversation there"));
}

#[tokio::test]
async fn a_fork_of_an_agent_that_went_back_offers_neither() {
    let mut h = Harness::new();
    let (agent, ..) = h.taken_back().await;
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let holder = h.holders.last();
    let items = turn(agent, "claude:u3", "Another way", "Sure.");
    h.lived(agent, holder, items, Activity::Idle).await;
    let new = started(h.act(super::fork::fork(agent, "claude:u3")).await);
    let (_, undoes, opens) = line(&h.items(new).await);
    assert!(!undoes && !opens);
    let refusal = h.act(undo(new)).await;
    assert!(reason(&refusal).contains("nothing to undo"));
}

#[tokio::test]
async fn a_move_to_another_vendor_ends_the_undo_but_not_the_opening() {
    let mut h = Harness::new();
    let (agent, _, before) = h.taken_back().await;
    let codex = h.codex;
    let moved = h.act(|key| ClientMessage::SetModel {
        key,
        agent,
        model: "gpt-5.6".into(),
        account: Some(codex),
    });
    assert_eq!(moved.await, ActionOutcome::Done);
    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("can't be undone"), "{refusal:?}");
    let (marker, undoes, opens) = line(&h.items(agent).await);
    assert_eq!((undoes, opens), (false, true));
    let new = started(h.act(open(agent, &marker)).await);
    let shown = h.agent(new);
    assert_eq!(
        (shown.vendor, shown.account),
        (Vendor::Claude, Some(h.claude))
    );
    assert_eq!(shown.model, None);
    assert_eq!(h.items(new).await.len(), before.len() + 1);
}

#[tokio::test]
async fn a_codex_agent_takes_its_old_thread_up_again() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    let mut items = turn(agent, "t1", "Ship it", "Shipped.");
    items.extend(turn(agent, "t2", "And the docs", "Written."));
    h.lived(agent, server, items, Activity::Idle).await;
    h.codex_goes_back(agent, server, "t2", "t1").await;
    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["t1", "r-t1", "t2", "r-t2"]);
    let stored = h.stored(agent);
    assert_eq!(
        (stored.vendor_session.as_str(), stored.adopt),
        ("thread-1", true)
    );
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    h.logged("adopt thread-1").await;
    assert_eq!(h.sent(server).last().unwrap(), "Go on");
}

#[tokio::test]
async fn a_change_the_database_refuses_leaves_the_agent_alone() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let before = (h.agent(agent), h.items(agent).await);
    h.db.execute("ALTER TABLE earlier RENAME TO aside").unwrap();
    let refusal = h.act(rewind(agent, "claude:u2")).await;
    assert!(reason(&refusal).contains("left everything as it was"));
    assert_eq!((h.agent(agent), h.items(agent).await), before);
    assert!(h.holders.stops(session).is_empty());
    h.db.execute("ALTER TABLE aside RENAME TO earlier").unwrap();
    let outcome = h.act(rewind(agent, "claude:u2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    let left = h.reads(agent).await;

    // What went in before the write failed comes out again.
    h.db.execute("ALTER TABLE held RENAME TO aside").unwrap();
    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("left everything as it was"));
    assert_eq!(h.reads(agent).await, left);
    h.db.execute("ALTER TABLE aside RENAME TO held").unwrap();
    h.restart().await;
    assert_eq!(h.reads(agent).await, left);
    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
}

#[tokio::test]
async fn what_an_agent_left_goes_with_it() {
    let mut h = Harness::new();
    let (agent, ..) = h.taken_back().await;
    let (marker, ..) = line(&h.items(agent).await);
    let kept = |h: &Harness| h.db.left_conversation::<TimelineItem>(agent, &marker.0);
    assert_eq!(kept(&h).map(|items| items.len()), Some(2));
    let deleted = h.act(|key| ClientMessage::DeleteAgent {
        key,
        agent,
        worktree: false,
    });
    assert_eq!(deleted.await, ActionOutcome::Done);
    assert_eq!(kept(&h), None);
}

#[tokio::test]
async fn an_acp_agent_goes_back_to_a_smaller_copy_and_can_undo_it() {
    let mut h = Harness::new();
    let account = h.acp_agent(false);
    let mut spec = h.spec(Vendor::Acp, None);
    spec.account = account;
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = h.holders.last();
    let mut items = turn(agent, "acp:t1", "Rework the API", "Reworked.");
    items.extend(turn(agent, "acp:t2", "Now the docs", "Written."));
    let say = Say {
        agents: vec![Agent {
            vendor_session_id: Some("acp-1".into()),
            ..h.reported(agent, Activity::Idle)
        }],
        timeline: items.into_iter().map(|item| upsert(agent, item)).collect(),
        ..Say::default()
    };
    h.say(session, &say).await;
    let before = h.items(agent).await;

    let plan = plan(h.act(read(agent, "acp:t2")).await);
    assert_eq!(plan.session, RewindSession::Summary);
    assert!(!plan.asks_again);
    let outcome = h.act(rewind(agent, "acp:t2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.reads(agent).await, ["acp:t1", "r-acp:t1", BACK]);
    let back = h.items(agent).await.pop().unwrap();
    assert_eq!(back.status, ItemStatus::Pending);

    // Undone, its CLI loads the session it had.
    eventually("the old CLI ending", || h.holders.exited(session)).await;
    assert_eq!(h.act(undo(agent)).await, ActionOutcome::Done);
    assert_eq!(unplaced(&h.items(agent).await), unplaced(&before));
    let stored = h.stored(agent);
    assert_eq!((stored.vendor_session.as_str(), stored.epoch), ("acp-1", 0));
    assert_eq!(stored.handoff, None);

    // Not undone, a new one starts with what fits of the conversation.
    let outcome = h.act(rewind(agent, "acp:t2")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let kept = h.vendors.acp_kept().pop().unwrap();
    assert_eq!((kept.session, kept.epoch), (None, 1));
    let sent = h.sent(h.holders.last());
    assert!(sent[0].contains("Reworked."), "{}", sent[0]);
    assert!(!sent[0].contains("Written."), "{}", sent[0]);
    assert_eq!(after_note(&sent[0]), "Another way");

    // A CLI that can't copy has nothing to open it with.
    let (marker, undoes, opens) = line(&h.items(agent).await);
    assert!(!undoes && !opens);
    let refusal = h.act(open(agent, &marker)).await;
    assert!(reason(&refusal).contains("can't copy a conversation"));
}

#[tokio::test]
async fn a_new_acp_sessions_turns_show_after_a_restart() {
    let mut h = Harness::new();
    let account = h.acp_agent(false);
    let mut spec = h.spec(Vendor::Acp, None);
    spec.account = account;
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = h.holders.last();
    let items = turn(agent, "acp:t1", "Rework the API", "Reworked.");
    h.lived(agent, session, items, Activity::Idle).await;
    let outcome = h.act(rewind(agent, "acp:t1")).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let holder = h.holders.last();
    let items = turn(agent, "acp.1:t1", "Another way", "Sure.");
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        history: vec![(agent, items)],
        ..Say::default()
    };
    h.say(holder, &say).await;
    assert_eq!(h.reads(agent).await, [BACK, "acp.1:t1", "r-acp.1:t1"]);
}
