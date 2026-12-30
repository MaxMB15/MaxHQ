// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Stopping the CLI of an agent left idle, and starting it again for the
//! next message.

use maxhq_protocol::model::DeviceSettingChange;
use maxhq_protocol::state::Delta;
use tokio::sync::broadcast;

use super::*;
use crate::session::holders::Credentials as _;
use crate::session::unprompted::ClaudeSession;

/// Sets how long an agent stays idle before its CLI stops, with 0 for
/// never.
pub(super) async fn release_after(h: &mut Harness, minutes: u16) {
    let outcome = h
        .act(|key| ClientMessage::UpdateDeviceSettings {
            key,
            device: device().id,
            changes: vec![DeviceSettingChange::IdleReleaseMinutes { value: minutes }],
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
}

/// A message the CLI has in its transcript.
fn said(agent: AgentId, id: &str, text: &str) -> TimelineItem {
    let body = ItemBody::UserMessage {
        text: text.into(),
        attachments: Vec::new(),
        refs: Vec::new(),
        delivery: Delivery::Sent,
    };
    item(agent, id, ItemStatus::Completed, body)
}

/// An idle Claude agent with a conversation `--resume` can load.
pub(super) async fn idle_claude(h: &mut Harness) -> (AgentId, SessionId) {
    let (agent, session) = h.start_claude(Some("hi")).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        timeline: vec![upsert(agent, said(agent, "u1", "hi"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    (agent, session)
}

/// Moves the clock on by `minutes`.
pub(super) fn wait(h: &Harness, minutes: u64) {
    h.clock.advance(Duration::from_secs(minutes * 60));
}

/// Moves the clock on by `minutes` and checks the CLI still runs.
pub(super) async fn still_runs(h: &Harness, session: SessionId, minutes: u64, why: &str) {
    wait(h, minutes);
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(session).is_empty(), "{why}");
}

/// Moves the clock on by `minutes` and waits for the CLI to stop.
pub(super) async fn stops(h: &Harness, session: SessionId, minutes: u64) {
    wait(h, minutes);
    eventually("the stop", || h.holders.stops(session) == [STOP_GRACE]).await;
    eventually("the holder's files going", || h.holders.forgotten(session)).await;
}

/// The upserts of `agent` the hub sent since `deltas` began.
fn upserts(deltas: &mut broadcast::Receiver<Delta>, agent: AgentId) -> Vec<Agent> {
    let mut out = Vec::new();
    while let Ok(delta) = deltas.try_recv() {
        for change in delta.changes {
            if let Change::Upsert {
                value: Entity::Agent(sent),
            } = change
                && sent.id == agent
            {
                out.push(sent);
            }
        }
    }
    out
}

#[tokio::test]
async fn an_idle_cli_stops_after_the_set_time_and_its_agent_stays_as_it_was() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    let before = h.agent(agent);

    still_runs(&h, session, 14, "not idle long enough yet").await;
    stops(&h, session, 2).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions(), [session], "nothing starts it again");
    let shown = h.agent(agent);
    assert_eq!(shown.activity, Activity::Idle);
    assert_eq!(shown.link, AgentLink::Live);
    assert_eq!(shown.last_activity_at, before.last_activity_at);
    assert_eq!(shown.inbox, before.inbox);

    // The next message starts it again on the same session.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    let resumed = h.holders.last();
    assert_ne!(resumed, session);
    assert_eq!(
        h.vendors.launches().last().map(|launch| launch.1),
        Some(true)
    );
    assert_eq!(h.sent(resumed), ["go on"]);
}

#[tokio::test]
async fn a_point_picked_while_the_cli_is_stopped_waits_for_its_next_start() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    stops(&h, session, 16).await;

    h.compact_at(agent, Some(300_000)).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions(), [session], "nothing starts it again");
    assert!(h.told_compact().is_empty());
    assert!(h.agent(agent).asleep);

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert_eq!(h.launched_compact(), Some(300_000));
}

/// Asks to restart `agent`'s CLI now.
pub(super) async fn restart_cli(h: &mut Harness, agent: AgentId) -> ActionOutcome {
    h.act(|key| ClientMessage::RestartCli { key, agent }).await
}

#[tokio::test]
async fn restart_cli_now_stops_an_idle_cli_and_resumes_it_at_once() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    let launches = h.vendors.launches().len();

    assert_eq!(restart_cli(&mut h, agent).await, ActionOutcome::Done);
    eventually("the stop", || h.holders.stops(session) == [STOP_GRACE]).await;
    eventually("the new holder", || h.holders.last() != session).await;
    let launched = h.vendors.launches();
    assert_eq!(launched.len(), launches + 1, "one start");
    assert_eq!(
        launched.last().map(|launch| launch.1),
        Some(true),
        "it resumes"
    );
    tokio::time::sleep(QUIET).await;
    let shown = h.agent(agent);
    assert_eq!(shown.link, AgentLink::Live);
    assert!(!shown.asleep, "it runs again, with nothing to resume");
    assert!(h.sent(h.holders.last()).is_empty(), "nothing is sent");

    // Its next message goes to the new CLI.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(h.holders.last()), ["go on"]);
}

#[tokio::test]
async fn restart_cli_now_waits_for_a_turn_and_needs_a_running_cli() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        turn: Some(true),
        ..Say::default()
    };
    h.say(session, &say).await;
    assert_eq!(
        reason(&restart_cli(&mut h, agent).await),
        "Not while a turn runs. Try again once it ends."
    );
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(session).is_empty(), "the turn goes on");

    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        turn: Some(false),
        ..Say::default()
    };
    h.say(session, &say).await;
    stops(&h, session, 16).await;
    assert_eq!(
        reason(&restart_cli(&mut h, agent).await),
        "Its CLI isn't running."
    );
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions(), [session], "nothing starts it");

    let gone = AgentId::derive("gone");
    assert_eq!(restart_cli(&mut h, gone).await, ActionOutcome::UnknownAgent);
}

#[tokio::test]
async fn a_stopped_cli_marks_its_agent_asleep_once_and_the_next_message_wakes_it() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    assert!(!h.agent(agent).asleep);
    let mut deltas = h.hub.subscribe(None).deltas;

    stops(&h, session, 16).await;
    // Later checks find it asleep already and send nothing.
    for _ in 0..3 {
        wait(&h, 2);
        tokio::time::sleep(QUIET).await;
    }
    assert_eq!(h.holders.sessions(), [session], "nothing starts it again");
    let sent = upserts(&mut deltas, agent);
    assert_eq!(sent.len(), 1, "{sent:#?}");
    assert!(sent[0].asleep);
    assert_eq!(sent[0].link, AgentLink::Live);
    assert!(h.agent(agent).asleep);

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert!(!h.agent(agent).asleep);
    assert!(upserts(&mut deltas, agent).iter().any(|sent| !sent.asleep));
}

#[tokio::test]
async fn the_default_stops_an_idle_cli_after_an_hour() {
    let mut h = Harness::new();
    let (_, session) = idle_claude(&mut h).await;
    still_runs(&h, session, 59, "not idle an hour yet").await;
    stops(&h, session, 2).await;
}

#[tokio::test]
async fn never_keeps_every_cli_running() {
    let mut h = Harness::new();
    release_after(&mut h, 0).await;
    let (_, session) = idle_claude(&mut h).await;
    still_runs(&h, session, 3 * 24 * 60, "the setting says never").await;
}

#[tokio::test]
async fn a_released_agent_stays_released_across_a_restart() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    stops(&h, session, 16).await;

    h.restart().await;
    eventually("the agent coming back", || {
        h.hub.get(&EntityKey::Agent(agent)).is_some()
    })
    .await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions(), [session], "it isn't resumed");
    let shown = h.agent(agent);
    assert_eq!(shown.activity, Activity::Idle);
    assert_eq!(shown.link, AgentLink::Live);
    assert!(shown.asleep, "it follows the stored release");

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(h.holders.last()), ["go on"]);
    assert!(!h.agent(agent).asleep);
}

#[tokio::test]
async fn a_turn_keeps_the_cli_and_idle_time_counts_from_its_end() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        turn: Some(true),
        ..Say::default()
    };
    h.say(session, &say).await;
    still_runs(&h, session, 30, "a turn runs").await;

    // A message waits behind the turn.
    assert_eq!(h.send(agent, "next").await, ActionOutcome::Done);
    still_runs(&h, session, 30, "a turn runs").await;

    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        turn: Some(false),
        ..Say::default()
    };
    h.say(session, &say).await;
    still_runs(&h, session, 14, "the turn just ended").await;
    stops(&h, session, 2).await;
}

#[tokio::test]
async fn a_question_for_you_keeps_the_cli() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.ask(session, &h.prompt(agent, "Run cargo test?")).await;
    still_runs(&h, session, 60, "a question waits on you").await;
}

#[tokio::test]
async fn work_only_the_cli_holds_keeps_it() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (_, session) = idle_claude(&mut h).await;
    let keeps = |keeps| Say {
        keeps: Some(keeps),
        ..Say::default()
    };
    h.say(session, &keeps(true)).await;
    still_runs(&h, session, 60, "a background command runs").await;
    h.say(session, &keeps(false)).await;
    still_runs(&h, session, 14, "it just ended").await;
    stops(&h, session, 2).await;
}

#[tokio::test]
async fn an_open_pane_keeps_the_cli() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.open(agent, None, 50).await;
    still_runs(&h, session, 60, "you're watching it").await;

    close(&h, agent).await;
    still_runs(&h, session, 14, "you just looked away").await;
    stops(&h, session, 2).await;
}

/// The phone closes a timeline.
async fn close(h: &Harness, agent: AgentId) {
    h.phone.send(ClientMessage::CloseTimeline { agent });
    tokio::time::sleep(QUIET).await;
}

/// The phone says which of its open timelines someone looks at.
async fn watching(h: &Harness, agents: Vec<AgentId>) {
    h.phone.send(ClientMessage::Watching { agents });
    tokio::time::sleep(QUIET).await;
}

#[tokio::test]
async fn an_open_pane_keeps_the_cli_only_while_someone_looks_at_it() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.open(agent, None, 50).await;
    watching(&h, vec![agent]).await;
    still_runs(&h, session, 60, "you're looking at it").await;

    // Its window lost focus, or the phone app went to the background.
    watching(&h, Vec::new()).await;
    still_runs(&h, session, 14, "you just looked away").await;
    stops(&h, session, 2).await;

    // The view keeps its timeline, so what the woken CLI says reaches it.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    let resumed = h.holders.last();
    let say = Say {
        timeline: vec![upsert(agent, said(agent, "u2", "go on"))],
        ..Say::default()
    };
    h.say(resumed, &say).await;
    let (_, shown) = events(h.phone.timeline(agent).await);
    assert_eq!(event_ids(&shown), ["u2"]);
}

#[tokio::test]
async fn a_view_coming_back_counts_again() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.open(agent, None, 50).await;
    watching(&h, Vec::new()).await;
    still_runs(&h, session, 10, "not idle long enough").await;

    watching(&h, vec![agent]).await;
    still_runs(&h, session, 60, "you came back to it").await;
}

#[tokio::test]
async fn looking_at_a_timeline_that_isnt_open_keeps_nothing() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    watching(&h, vec![agent]).await;
    stops(&h, session, 16).await;
}

#[tokio::test]
async fn a_driver_hears_which_timelines_someone_has_open() {
    let mut h = Harness::new();
    let (agent, _) = idle_claude(&mut h).await;
    assert!(h.vendors.timelines().is_empty(), "nobody opened it");
    h.open(agent, None, 50).await;
    assert_eq!(h.vendors.timelines(), [(agent, true)]);
    // A window without focus still shows it.
    watching(&h, Vec::new()).await;
    assert_eq!(h.vendors.timelines(), [(agent, true)]);
    close(&h, agent).await;
    assert_eq!(h.vendors.timelines(), [(agent, true), (agent, false)]);
}

/// Moves the clock on to the next look for idle agents.
pub(super) async fn look(h: &Harness) {
    wait(h, 1);
    tokio::time::sleep(QUIET).await;
}

#[tokio::test]
async fn a_timeline_nobody_opens_for_two_looks_forgets_its_events() {
    let mut h = Harness::new();
    let (agent, session) = idle_claude(&mut h).await;
    let (seen, ..) = reset(h.open(agent, None, 50).await);
    close(&h, agent).await;
    let say = Say {
        timeline: vec![upsert(agent, said(agent, "u2", "more"))],
        ..Say::default()
    };
    h.say(session, &say).await;

    // Back within the minute, the client catches up from where it was.
    look(&h).await;
    let (_, caught) = events(h.open(agent, Some(seen), 50).await);
    assert_eq!(event_ids(&caught), ["u2"]);
    close(&h, agent).await;

    // Later it starts over from a reset.
    look(&h).await;
    look(&h).await;
    let (_, items, _) = reset(h.open(agent, Some(seen), 50).await);
    assert_eq!(ids(&items), ["u1", "u2"]);
}

#[tokio::test]
async fn a_session_nobody_sent_a_message_lets_its_cli_go_and_starts_fresh() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = h.start_claude(None).await;
    let (uuid, _) = h.vendors.launches()[0];
    // The CLI wrote no file, since nobody sent it a message.
    h.vendors
        .claude_files(&uuid.to_string(), ClaudeSession::Unstarted);
    stops(&h, session, 16).await;

    // The next message starts the same session fresh, as `--resume` of it
    // would exit at once.
    assert_eq!(h.send(agent, "hello").await, ActionOutcome::Done);
    let next = h.holders.last();
    assert_ne!(next, session);
    assert_eq!(h.vendors.launches().last().copied(), Some((uuid, false)));
    eventually("the message", || h.sent(next) == ["hello"]).await;
    assert!(!matches!(h.agent(agent).activity, Activity::Error { .. }));
}

#[tokio::test]
async fn a_session_whose_file_holds_no_conversation_starts_under_a_new_id() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = h.start_claude(None).await;
    let (uuid, _) = h.vendors.launches()[0];
    h.vendors
        .claude_files(&uuid.to_string(), ClaudeSession::Empty);
    stops(&h, session, 16).await;

    assert_eq!(h.send(agent, "hello").await, ActionOutcome::Done);
    let (fresh, resume) = h.vendors.launches().last().copied().unwrap();
    assert!(!resume);
    assert_ne!(
        fresh, uuid,
        "the CLI won't start a session whose file is there"
    );
    assert_eq!(h.stored(agent).vendor_session, fresh.to_string());
}

#[tokio::test]
async fn a_session_whose_file_cant_be_read_keeps_its_cli() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    // As in a container: no message in the timeline, and no file to read,
    // so `--resume` might find nothing and the CLI stays.
    let (_, session) = h.start_claude(None).await;
    let (uuid, _) = h.vendors.launches()[0];
    h.vendors
        .claude_files(&uuid.to_string(), ClaudeSession::Unknown);
    still_runs(&h, session, 60, "--resume might find nothing").await;
}

#[tokio::test]
async fn a_conversation_only_the_clis_own_file_holds_resumes() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    // The timeline shows no message, as one this run didn't load, but the
    // CLI's file holds the conversation.
    let (agent, session) = h.start_claude(None).await;
    let (uuid, _) = h.vendors.launches()[0];
    h.vendors
        .claude_files(&uuid.to_string(), ClaudeSession::Started);
    stops(&h, session, 16).await;

    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert_eq!(h.vendors.launches().last().copied(), Some((uuid, true)));
}

#[tokio::test]
async fn a_message_sent_while_the_cli_stops_waits_for_it_to_start_again() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.holders.linger_on_stop();
    wait(&h, 16);
    eventually("the stop", || h.holders.stops(session) == [STOP_GRACE]).await;

    let key = IdempotencyKey::generate();
    h.phone.send(ClientMessage::SendInput {
        key,
        agent,
        input: UserInput {
            text: "go on".into(),
            attachments: Vec::new(),
            refs: Vec::new(),
        },
        mode: SendMode::Queue,
    });
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.sent(session), ["hi"], "the stopping CLI gets nothing");

    h.holders.exit(session, None, Some(15));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    let resumed = h.holders.last();
    assert_ne!(resumed, session);
    assert_eq!(h.sent(resumed), ["go on"]);
}

#[tokio::test]
async fn a_codex_thread_let_go_keeps_a_new_point_and_stays_asleep() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (first, server) = h.start_codex("thread-1").await;
    // A busy thread keeps the app-server running.
    let _busy = h.start_codex("thread-2").await;
    let say = Say {
        agents: vec![h.reported(first, Activity::Idle)],
        ..Say::default()
    };
    h.say(server, &say).await;
    wait(&h, 16);
    h.logged(&format!("release {first}")).await;
    assert!(h.agent(first).asleep);

    // The driver keeps the point for the thread's next resume.
    h.compact_at(first, Some(300_000)).await;
    h.logged(&format!("compact {first} at 300000")).await;
    assert!(h.agent(first).asleep);
}

#[tokio::test]
async fn an_idle_codex_thread_lets_go_and_its_app_server_stops_once_none_is_in_use() {
    let mut h = Harness::new();
    release_after(&mut h, 15).await;
    let (first, server) = h.start_codex("thread-1").await;
    let (second, _) = h.start_codex("thread-2").await;
    let idle = |h: &Harness, agent| Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        ..Say::default()
    };
    h.say(server, &idle(&h, first)).await;

    wait(&h, 16);
    h.logged(&format!("release {first}")).await;
    tokio::time::sleep(QUIET).await;
    assert!(
        h.holders.stops(server).is_empty(),
        "the other thread is busy"
    );
    assert_eq!(h.agent(first).link, AgentLink::Live);
    assert!(h.agent(first).asleep);
    assert!(!h.agent(second).asleep);

    h.say(server, &idle(&h, second)).await;
    wait(&h, 16);
    h.logged(&format!("release {second}")).await;
    eventually("the app-server's stop", || {
        h.holders.stops(server) == [STOP_GRACE]
    })
    .await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.holders.sessions(), [server]);
    assert_eq!(h.agent(first).link, AgentLink::Live);
    assert_eq!(h.agent(first).activity, Activity::Idle);

    // The next message starts a new app-server, which takes the thread up.
    let from = h.vendors.log().len();
    assert_eq!(h.send(first, "go on").await, ActionOutcome::Done);
    let log = h.vendors.log()[from..].to_vec();
    assert!(
        log.iter().any(|logged| logged == "adopt thread-1"),
        "{log:#?}"
    );
    let again = h.holders.last();
    assert_ne!(again, server);
    let sent = h.sent(again);
    assert_eq!(sent.last().map(String::as_str), Some("go on"), "{sent:#?}");
    assert!(!h.agent(first).asleep);
    assert!(h.agent(second).asleep);
}

#[tokio::test]
async fn signing_in_again_stops_the_accounts_idle_clis_even_with_a_pane_open() {
    let mut h = Harness::new();
    // Never releasing on a timer doesn't keep them from the new login.
    release_after(&mut h, 0).await;
    let (agent, session) = idle_claude(&mut h).await;
    h.open(agent, None, 50).await;
    let (busy, running) = h.start_claude(Some("work")).await;
    let say = Say {
        agents: vec![h.reported(busy, Activity::Busy)],
        turn: Some(true),
        ..Say::default()
    };
    h.say(running, &say).await;
    let (thread, server) = h.start_codex("thread-1").await;
    let say = Say {
        agents: vec![h.reported(thread, Activity::Idle)],
        ..Say::default()
    };
    h.say(server, &say).await;

    h.sessions.signed_in(h.claude);
    eventually("the stop", || h.holders.stops(session) == [STOP_GRACE]).await;
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(running).is_empty(), "a turn runs");
    assert!(h.holders.stops(server).is_empty(), "another account's");
    assert!(h.agent(agent).asleep);
    assert!(!h.agent(busy).asleep);

    // The next message starts it again, on the new login.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    assert_eq!(h.sent(h.holders.last()), ["go on"]);
}

#[tokio::test]
async fn signing_in_to_codex_again_stops_its_idle_app_server() {
    let mut h = Harness::new();
    let (thread, server) = h.start_codex("thread-1").await;

    // A busy thread keeps it running.
    h.sessions.signed_in(h.codex);
    tokio::time::sleep(QUIET).await;
    assert!(h.holders.stops(server).is_empty());

    let say = Say {
        agents: vec![h.reported(thread, Activity::Idle)],
        ..Say::default()
    };
    h.say(server, &say).await;
    h.sessions.signed_in(h.codex);
    eventually("the app-server's stop", || {
        h.holders.stops(server) == [STOP_GRACE]
    })
    .await;
    assert!(h.agent(thread).asleep);
}

/// An idle agent on the local account's model server, with its account.
async fn idle_local(h: &mut Harness) -> (AccountId, AgentId, SessionId) {
    let local = h.local_account();
    let mut spec = h.spec(Vendor::Claude, Some("hi"));
    spec.account = local;
    let agent = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = h.holders.last();
    eventually("the first message", || {
        h.sent(session).contains(&"hi".to_owned())
    })
    .await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        timeline: vec![upsert(agent, said(agent, "u1", "hi"))],
        ..Say::default()
    };
    h.say(session, &say).await;
    (local, agent, session)
}

#[tokio::test]
async fn a_replaced_server_key_stops_a_local_agents_idle_cli_even_with_a_pane_open() {
    let mut h = Harness::new();
    // Never releasing on a timer doesn't keep it on the old key.
    release_after(&mut h, 0).await;
    let (local, agent, session) = idle_local(&mut h).await;
    h.open(agent, None, 50).await;
    assert_eq!(
        h.vendors.claude_logins().last(),
        Some(&LoginKind::ModelServer)
    );

    // A run on the same settings keeps it.
    h.sessions.local_run(local);
    still_runs(&h, session, 1, "the server is as it started on").await;

    // A sign-in replaces the key.
    let mut server = h
        .fakes
        .credentials
        .model_server(local)
        .expect("the local account has a server");
    server.token = maxhq_protocol::secret::Secret::new("signed-in-key".into());
    h.fakes.credentials.set_model_server(local, server);
    h.sessions.local_run(local);
    eventually("the stop", || h.holders.stops(session) == [STOP_GRACE]).await;
    assert!(h.agent(agent).asleep);
    assert_eq!(h.agent(agent).link, AgentLink::Live);

    // The next message starts it again, on the new key.
    assert_eq!(h.send(agent, "go on").await, ActionOutcome::Done);
    let resumed = h.holders.last();
    assert_ne!(resumed, session);
    assert_eq!(h.sent(resumed), ["go on"]);
    still_runs(&h, resumed, 3, "it runs on the new key").await;
}

#[tokio::test]
async fn a_local_agents_cli_waits_for_its_turn_to_end_before_a_new_cap_reaches_it() {
    let mut h = Harness::new();
    release_after(&mut h, 0).await;
    let (local, agent, session) = idle_local(&mut h).await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        turn: Some(true),
        ..Say::default()
    };
    h.say(session, &say).await;

    // The server counts as cloud now, so its output cap grows.
    let mut server = h
        .fakes
        .credentials
        .model_server(local)
        .expect("the local account has a server");
    server.cloud = true;
    h.fakes.credentials.set_model_server(local, server);
    h.sessions.local_run(local);
    still_runs(&h, session, 3, "a turn runs").await;

    let say = Say {
        agents: vec![h.reported(agent, Activity::Idle)],
        turn: Some(false),
        ..Say::default()
    };
    h.say(session, &say).await;
    stops(&h, session, 2).await;
}
