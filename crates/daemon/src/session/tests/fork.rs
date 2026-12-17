// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Forking an agent after one of its turns.

use maxhq_protocol::agents::AccessLevel;
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::timeline::TurnId;

use super::*;
use crate::drive::FORK_RUNNING;

pub(super) fn fork(agent: AgentId, turn: &str) -> impl FnOnce(IdempotencyKey) -> ClientMessage {
    let turn = TurnId(turn.to_owned());
    move |key| ClientMessage::ForkAgent { key, agent, turn }
}

/// An item of `turn`.
pub(super) fn of(turn: &str, mut item: TimelineItem) -> TimelineItem {
    item.turn = Some(TurnId(turn.to_owned()));
    item
}

/// A message of yours, which started the turn with its ID.
pub(super) fn asked(agent: AgentId, turn: &str, text: &str, refs: Vec<InlineRef>) -> TimelineItem {
    let body = ItemBody::UserMessage {
        text: text.into(),
        attachments: Vec::new(),
        refs,
        delivery: Delivery::Sent,
    };
    of(turn, item(agent, turn, ItemStatus::Completed, body))
}

/// Two turns that ended.
pub(super) fn two_turns(agent: AgentId) -> Vec<TimelineItem> {
    vec![
        asked(agent, "claude:u1", "Rework the API", Vec::new()),
        of(
            "claude:u1",
            reply(agent, "r1", "Done.", ItemStatus::Completed),
        ),
        asked(agent, "claude:u2", "Now the docs", Vec::new()),
        of(
            "claude:u2",
            reply(agent, "r2", "Done too.", ItemStatus::Completed),
        ),
    ]
}

impl Harness {
    /// Has the agent's driver report `items`, with the agent doing
    /// `activity`.
    pub(super) async fn lived(
        &self,
        agent: AgentId,
        session: SessionId,
        items: Vec<TimelineItem>,
        activity: Activity,
    ) {
        let say = Say {
            agents: vec![self.reported(agent, activity)],
            timeline: items.into_iter().map(|item| upsert(agent, item)).collect(),
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// What the agent's timeline shows: each item's ID, or the title on a
    /// fork's line.
    async fn shows(&mut self, agent: AgentId) -> Vec<String> {
        let (_, items, _) = reset(self.open(agent, None, 50).await);
        self.phone.send(ClientMessage::CloseTimeline { agent });
        assert!(items.iter().all(|item| item.agent == agent), "{items:?}");
        items
            .into_iter()
            .map(|item| match item.body {
                ItemBody::Fork { title, .. } => format!("fork of {title}"),
                _ => item.id.0,
            })
            .collect()
    }
}

#[tokio::test]
async fn a_claude_fork_has_the_conversation_and_runs_nothing_until_you_write() {
    let mut h = Harness::new();
    let mut spec = h.spec(Vendor::Claude, Some("Rework the API"));
    spec.model = Some("opus".into());
    spec.permission = Some(PermissionMode::Plan);
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = h.holders.last();
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let before = h.agent(agent);
    let original = h.stored(agent).vendor_session;

    let new = started(h.act(fork(agent, "claude:u1")).await);
    assert_ne!(new, agent);
    let asked = &h.vendors.forks()[0];
    assert_eq!(
        (asked.session.as_str(), asked.turn.as_str()),
        (original.as_str(), "u1")
    );
    assert_eq!(asked.cwd, h.folder.display().to_string());
    assert!(!asked.busy);
    assert_eq!(h.holders.sessions().len(), 1, "the fork starts no CLI");

    let shown = h.agent(new);
    assert_eq!(shown.title, "Fork of Rework the API");
    assert_eq!(shown.model.as_deref(), Some("opus"));
    assert_eq!(shown.workspace, before.workspace);
    assert_eq!(shown.account, before.account);
    assert_eq!(
        shown.permission.map(|permission| permission.requested),
        Some(PermissionMode::Plan)
    );
    assert_eq!(shown.activity, Activity::Idle);
    assert!(shown.asleep);
    assert_eq!(
        h.shows(new).await,
        ["claude:u1", "r1", "fork of Rework the API"]
    );

    // The original is as it was.
    assert_eq!(h.agent(agent), before);
    assert_eq!(h.stored(agent).vendor_session, original);
    let all = h.shows(agent).await;
    assert!(all.ends_with(&["claude:u2".into(), "r2".into()]), "{all:?}");

    // Your message starts it on its own session.
    assert_eq!(h.send(new, "Another way").await, ActionOutcome::Done);
    let holder = h.holders.last();
    assert_ne!(holder, session);
    let copy: Uuid = h.stored(new).vendor_session.parse().unwrap();
    assert_eq!(h.vendors.launches().last(), Some(&(copy, true)));
    eventually("the message", || h.sent(holder) == ["Another way"]).await;
}

#[tokio::test]
async fn a_fork_reads_the_same_after_a_restart() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.vendors
        .set_history(&h.stored(agent).vendor_session, two_turns(agent));
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let new = started(h.act(fork(agent, "claude:u1")).await);
    let shown = h.shows(new).await;

    // The CLI's own record names the same turn's items differently, as
    // Codex's does.
    let copy = h.stored(new).vendor_session;
    let mut history = two_turns(new);
    history.truncate(2);
    history[0].id = ItemId("renamed".into());
    history.push(asked(new, "claude:u3", "Another way", Vec::new()));
    h.vendors.set_history(&copy, history);
    h.restart().await;
    let mut after = shown.clone();
    after.push("claude:u3".into());
    assert_eq!(h.shows(new).await, after);
    assert!(h.agent(new).asleep, "a restart starts no CLI for it");
}

#[tokio::test]
async fn a_resend_makes_one_agent_even_after_a_restart() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    let key = IdempotencyKey::generate();
    h.phone.send(fork(agent, "claude:u1")(key));
    h.phone.send(fork(agent, "claude:u1")(key));
    let new = started(h.phone.result(key).await);
    h.restart().await;
    h.phone.send(fork(agent, "claude:u1")(key));
    assert_eq!(started(h.phone.result(key).await), new);
    assert_eq!(h.vendors.forks().len(), 1);
}

#[tokio::test]
async fn a_working_agent_forks_after_the_turns_that_ended() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    for activity in [Activity::BusyInSubagents, Activity::Busy] {
        h.lived(agent, session, two_turns(agent), activity).await;
        let refusal = h.act(fork(agent, "claude:u2")).await;
        assert_eq!(reason(&refusal), FORK_RUNNING);
    }
    assert!(h.vendors.forks().is_empty());

    started(h.act(fork(agent, "claude:u1")).await);
    assert!(h.vendors.forks()[0].busy);
    assert_eq!(h.activity(agent), Activity::Busy);

    let refusal = h.act(fork(agent, "claude:gone")).await;
    assert!(reason(&refusal).contains("doesn't have that turn"));
}

#[tokio::test]
async fn queued_messages_and_what_still_runs_dont_come_along() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    let items = vec![
        asked(agent, "claude:u1", "Start the server", Vec::new()),
        of(
            "claude:u1",
            command(agent, "c1", "npm run dev", ItemStatus::Running),
        ),
        queued(agent, "q1", "And then the docs"),
        of(
            "claude:u1",
            reply(agent, "r1", "It runs.", ItemStatus::Completed),
        ),
    ];
    // Its turn ended with a sub-agent still at work.
    let on = AgentWait::Agents { count: 1 };
    h.lived(agent, session, items, Activity::Waiting { on })
        .await;
    let new = started(h.act(fork(agent, "claude:u1")).await);
    let (_, items, _) = reset(h.open(new, None, 50).await);
    assert_eq!(ids(&items)[..3], ["claude:u1", "c1", "r1"]);
    assert_eq!(items[1].status, ItemStatus::Interrupted);
    assert!(h.stored(new).queued.is_empty());
}

#[tokio::test]
async fn a_copy_that_fails_leaves_no_agent() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(None).await;
    h.lived(agent, session, two_turns(agent), Activity::Idle)
        .await;
    h.vendors.fail_fork("the copy didn't end at that turn");
    let refusal = h.act(fork(agent, "claude:u1")).await;
    assert_eq!(reason(&refusal), "the copy didn't end at that turn");
    let held: Vec<Held> = h.db.held().unwrap();
    assert_eq!(held.len(), 1);
}

#[tokio::test]
async fn a_session_in_a_terminal_forks_and_keeps_running_there() {
    let mut h = Harness::new();
    let session = Uuid::now_v7().to_string();
    let agent = h.outside(&session, Activity::Busy);
    h.vendors.run_elsewhere(&session, true);
    h.vendors.set_history(&session, two_turns(agent));

    let new = started(h.act(fork(agent, "claude:u1")).await);
    assert_eq!(h.shows(new).await, ["claude:u1", "r1", "fork of Outside"]);
    assert_eq!(h.agent(agent).control, Control::Observed);
    assert!(h.holders.sessions().is_empty());
    assert_eq!(h.agent(new).control, Control::Held);
}

#[tokio::test]
async fn an_agent_in_a_container_forks_there() {
    let mut h = Harness::on(restarts::server());
    let workspace = h.container(None);
    let (agent, session) = h.start_boxed_claude(None).await;
    h.lived_in_guest(agent, session).await;

    let new = started(h.act(fork(agent, "claude:u1")).await);
    let (from, to) = (h.stored(agent), h.stored(new));
    assert_eq!(to.guest, Some(workspace));
    assert_eq!((to.cwd, to.branch), (from.cwd.clone(), from.branch));
    assert_eq!(
        h.vendors.forks()[0].cwd,
        from.cwd.to_string_lossy().into_owned()
    );

    h.fakes.places.down(workspace, "the container stopped");
    eventually("the link going down", || {
        matches!(h.agent(agent).link, AgentLink::Down { .. })
    })
    .await;
    let refusal = h.act(fork(agent, "claude:u1")).await;
    assert!(reason(&refusal).contains("isn't reachable"));
}

impl Harness {
    pub(super) async fn lived_in_guest(&self, agent: AgentId, session: SessionId) {
        let say = Say {
            agents: vec![self.reported(agent, Activity::Idle)],
            timeline: (two_turns(agent).into_iter())
                .map(|item| upsert(agent, item))
                .collect(),
            ..Say::default()
        };
        let from = self.vendors.log().len();
        let seq = self.guest().say(session, &say);
        self.read(from, seq).await;
    }
}

#[tokio::test]
async fn a_codex_fork_exists_once_its_thread_does() {
    let mut h = Harness::new();
    let (agent, server) = h.start_codex("thread-1").await;
    let turns = vec![
        asked(agent, "t1", "Ship it", Vec::new()),
        of("t1", reply(agent, "r1", "Shipped.", ItemStatus::Completed)),
        asked(agent, "t2", "And the docs", Vec::new()),
    ];
    h.lived(agent, server, turns, Activity::Busy).await;

    let key = IdempotencyKey::generate();
    h.phone.send(fork(agent, "t1")(key));
    h.logged(&format!("fork thread-1 after t1 {key}")).await;
    let copy = Agent {
        title: "Fork of Ship it".into(),
        ..h.codex_agent("thread-2", Activity::Idle)
    };
    let new = copy.id;
    let say = Say {
        agents: vec![copy],
        results: vec![(key, ActionOutcome::Started { agent: new })],
        ..Say::default()
    };
    h.say(server, &say).await;
    assert_eq!(started(h.phone.result(key).await), new);
    assert_eq!(h.agent(new).title, "Fork of Ship it");
    assert_eq!(h.shows(new).await, ["t1", "r1", "fork of Ship it"]);
    assert_eq!(h.stored(new).vendor_session, "thread-2");
    assert_eq!(h.activity(agent), Activity::Busy);

    // One whose thread can't be copied makes no agent.
    let key = IdempotencyKey::generate();
    h.phone.send(fork(agent, "t1")(key));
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
    let held: Vec<Held> = h.db.held().unwrap();
    assert_eq!(held.len(), 2);
}

#[tokio::test]
async fn other_vendors_sub_agents_and_strangers_dont_fork() {
    let mut h = Harness::new();
    let account = h.acp_agent(false);
    let mut spec = h.spec(Vendor::Acp, None);
    spec.account = account;
    let acp = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let refusal = h.act(fork(acp, "t")).await;
    assert_eq!(
        reason(&refusal),
        "Gemini can't copy a conversation, so its agents can't be forked yet."
    );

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
    let refusal = h.act(fork(sub.id, "t")).await;
    assert!(reason(&refusal).contains("Fork the agent that started it"));

    let nobody = h.act(fork(AgentId::derive("nobody"), "t")).await;
    assert_eq!(nobody, ActionOutcome::UnknownAgent);
}

#[tokio::test]
async fn a_pill_in_the_copied_conversation_lets_the_fork_read_nothing() {
    let mut h = Harness::new();
    h.read_others(false).await;
    h.missing_access(MissingAccess::Refuse).await;
    let (secret, _) = h.start_claude(None).await;
    let (agent, session) = h.start_claude(None).await;
    let pill = InlineRef::Agent {
        agent: secret,
        title: "Secret".into(),
        vendor: Vendor::Claude,
        device: device().id,
        excerpt: None,
        level: AccessLevel::Read,
    };
    let text = format!("Read {}", maxhq_protocol::context::REF_MARK);
    let items = vec![
        asked(agent, "claude:u1", &text, vec![pill]),
        of(
            "claude:u1",
            reply(agent, "r1", "Ok.", ItemStatus::Completed),
        ),
    ];
    h.lived(agent, session, items, Activity::Idle).await;
    let reads = |from: AgentId, key: &str| Say {
        reads: vec![(key.into(), from, secret.to_string(), None, None, None, None)],
        ..Say::default()
    };
    let outcome = |h: &Harness, key: &str| {
        let key = key.to_owned();
        h.vendors
            .log()
            .into_iter()
            .find(|entry| entry.contains(&key) && entry.starts_with("tool"))
    };
    h.say(session, &reads(agent, "by-original")).await;
    eventually("the original's read", || {
        outcome(&h, "by-original").is_some()
    })
    .await;

    let new = started(h.act(fork(agent, "claude:u1")).await);
    h.send(new, "Go on").await;
    let holder = h.holders.last();
    h.say(holder, &reads(new, "by-fork")).await;
    eventually("the fork's read", || outcome(&h, "by-fork").is_some()).await;
    let (first, second) = (outcome(&h, "by-original"), outcome(&h, "by-fork"));
    assert!(first.unwrap().contains(" read "));
    assert!(second.unwrap().contains(" failed "));
}
