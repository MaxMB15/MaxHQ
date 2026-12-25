// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent on devbox that asks to move itself, which the Mac decides about
//! since it runs the app. devbox may have been broken into, so the second
//! half of these is a list of the lies it could tell, each with what it gets
//! for it. The rest is what an honest one does when the other goes quiet.

use maxhq_core::moving::{ASKS_EACH, ASKS_OPEN, ASKS_TOGETHER};
use maxhq_protocol::agents::{
    AgentAt, AgentMoveStep, Departure, MoveBounds, MoveRight, OwnMove, OwnMoveAsk,
};
use maxhq_protocol::tasks::TaskTarget;
use maxhq_protocol::timeline::{NoticeLevel, Question};
use serde_json::{json, Value};

use super::moves::{buttons, GB};
use super::own_moves::{a_while, ask_of, book, ready_pair};
use super::switch::said;
use super::tasks::{hourly, task};
use super::*;
use crate::session::fake::Fault;
use crate::session::move_self::Leaving;
use crate::session::move_tool::{APPROVE, DECLINE, DECLINED, UNANSWERED};

/// The answer that also lets the agent move to the cloud without asking.
const ALWAYS: &str = "Always allow this agent to move to cloud";

/// The Mac, which runs the app, and devbox, whose agents ask it.
fn away_pair() -> (Harness, Harness) {
    let (mac, devbox) = ready_pair();
    devbox.fakes.peers.set_home(mac.host.id);
    book(&devbox, &[(&mac, "mac")]);
    meet(&mac, &devbox);
    (mac, devbox)
}

/// Gives the Mac and devbox a line to each other, after either restarted.
pub(super) fn meet(mac: &Harness, devbox: &Harness) {
    mac.fakes.peers.answer_with(&devbox.sessions, mac.host.id);
    let here = devbox.host.id;
    devbox.fakes.peers.answer_with(&mac.sessions, here);
}

/// The same two, and a third device agents can go to.
pub(super) fn away_three() -> (Harness, Harness, Harness) {
    let (mac, devbox) = away_pair();
    let mut cloud = Harness::on(Device {
        id: DeviceId::derive("cloud"),
        name: "cloud".into(),
        ..super::moves::devbox()
    });
    cloud.ready();
    let home = mac.host.id;
    let peers = &mac.fakes.peers;
    peers.answer_for(cloud.host.id, &cloud.sessions, home);
    book(&mac, &[(&devbox, "devbox"), (&cloud, "cloud")]);
    book(&devbox, &[(&mac, "mac"), (&cloud, "cloud")]);
    (mac, devbox, cloud)
}

/// The question a card from the Mac about devbox's agent holds.
pub(super) fn question_of(card: &AttentionEvent) -> Question {
    card.away
        .as_ref()
        .expect("it holds its question")
        .question
        .clone()
}

/// An ask as devbox words it, for an agent named `name`.
fn ask(devbox: &Harness, to: &Harness, name: &str) -> OwnMoveAsk {
    OwnMoveAsk {
        key: IdempotencyKey::generate(),
        to: to.host.id,
        account: Some(to.claude),
        model: None,
        place: Some(to.move_here().place),
        departure: Departure {
            device: devbox.host.name.clone(),
            title: name.into(),
            mode: PermissionMode::Ask,
            effort: None,
            brief: None,
            container: None,
            unsaved: Some(false),
            notify: None,
        },
        vendor: Vendor::Claude,
        label: "Personal".into(),
        project: None,
        project_name: String::new(),
    }
}

/// Has devbox vouch for any agent it's asked about, also one it made up.
fn vouches(mac: &Harness) {
    let looked = ActionOutcome::WorkLooked {
        unsaved: Some(false),
        work: None,
    };
    mac.fakes.peers.lies("look_at_work", looked);
}

/// What the Mac answers, which a broken one might never do.
async fn heard(answer: tokio::task::JoinHandle<ActionOutcome>) -> ActionOutcome {
    let answer = tokio::time::timeout(WAIT, answer).await;
    answer.expect("it's answered").expect("it's heard")
}

impl Harness {
    /// Has this device's session manager hear `ask` from devbox about
    /// `agent`, whatever runs there. The answer comes once you answered.
    fn hears(
        &self,
        from: DeviceId,
        agent: AgentId,
        ask: OwnMove,
    ) -> tokio::task::JoinHandle<ActionOutcome> {
        let sessions = self.sessions.clone();
        tokio::spawn(async move { sessions.peer_own_move(from, agent, ask).await })
    }

    /// Has an agent here ask to move itself to the device called `to`.
    pub(super) async fn asks_for(&self, session: SessionId, agent: AgentId, key: &str, to: &str) {
        self.asks(session, agent, key, json!({ "to_device": to }))
            .await;
    }

    /// Has an agent here ask to move to the Mac, and approves it there.
    async fn let_home(&mut self, mac: &mut Harness, session: SessionId, agent: AgentId) {
        self.asks_for(session, agent, "m1", "mac").await;
        let card = mac.move_card().await;
        let answered = mac.answer_move(card.id, APPROVE).await;
        assert_eq!(answered, AnswerOutcome::Accepted);
        self.answer("m1").await.expect("it's approved");
    }

    /// The agent here that came from another device, once one did.
    pub(super) async fn came(&self) -> AgentId {
        let came = |entity: Entity| match entity {
            Entity::Agent(agent) => agent.moved.and_then(|moved| moved.from).map(|_| agent.id),
            _ => None,
        };
        let find = || self.hub.snapshot().entities.into_iter().find_map(came);
        eventually("an agent to come", || find().is_some()).await;
        find().expect("one came")
    }

    /// Whether any agent started here.
    fn is_empty(&self) -> bool {
        self.holders.sessions().is_empty()
    }

    /// Puts a standing yes in this device's store, as one you gave before.
    async fn keeps_yes(&mut self, right: MoveRight) {
        self.db.put_move_right(&right).expect("it's kept");
        self.restart().await;
    }
}

#[tokio::test]
async fn an_agent_elsewhere_moves_to_the_mac_once_you_say_yes_there() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    let target = |device, agent| TaskTarget::Agent {
        device,
        agent,
        fresh: false,
    };
    let nightly = task("nightly", hourly(), target(devbox.host.id, old));
    let nightly = mac.save(nightly).await;

    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    let away = card.away.as_ref().expect("it's about an agent elsewhere");
    assert_eq!((away.home, away.device), (mac.host.id, devbox.host.id));
    assert_eq!(card.agent, old);
    assert!(devbox.move_cards().is_empty(), "devbox holds no card");
    let question = question_of(&card);
    let shown = ask_of(&question);
    assert!(shown.itself && shown.unproven && shown.comes_home);
    assert_eq!((shown.from.as_str(), shown.to.as_str()), ("devbox", "mac"));
    assert_eq!(shown.follow, 1);
    assert_eq!(
        shown.room.as_ref().and_then(|room| room.project),
        Some(true)
    );
    // It always asks before it comes to the Mac, so that's all it offers.
    assert_eq!(buttons(&question), [APPROVE, DECLINE]);
    let risk = &question.consent.as_ref().unwrap().risk;
    for words in [
        "the summary the new agent starts from are its word, which MaxHQ can't check",
        "If somebody broke into devbox, that summary can tell the new agent to do anything",
        "that reaches your files and sign-ins there",
    ] {
        assert!(risk.contains(words), "{risk}");
    }

    let answered = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(answered, AnswerOutcome::Accepted);
    assert!(mac.move_cards().is_empty());
    let answer = devbox.answer("m1").await.expect("it's approved");
    assert!(
        answer.starts_with("Approved. You move to mac once this turn ends"),
        "{answer}"
    );
    a_while().await;
    assert!(devbox.holders.stops(session).is_empty(), "its turn runs");
    assert!(mac.is_empty());

    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    let there = AgentAt {
        device: mac.host.id,
        agent: new,
    };
    eventually("the old one to settle", || {
        devbox.agent(old).moved.and_then(|moved| moved.to) == Some(there)
    })
    .await;
    assert!(devbox.hub.inbox(old).settled.is_some());
    let server = mac.holders.last();
    eventually("the carry on", || !mac.sent(server).is_empty()).await;
    let first = &mac.sent(server)[0];
    assert!(first.contains("Built half of it"), "{first}");
    assert!(
        first.contains("[MaxHQ] You moved here from devbox, as the user allowed."),
        "{first}"
    );
    let follows = Some(target(mac.host.id, new));
    assert_eq!(
        mac.published_task(nightly.id).map(|task| task.target),
        follows
    );
    assert_eq!(devbox.stored(old).leaving, None);
    assert_eq!(mac.db.away_moves::<Value>().unwrap(), Vec::<Value>::new());
    assert!(mac.rights().is_empty());
    let lines = devbox.lines(old).await;
    let line = "You let this agent move to mac. It goes when its turn ends.";
    assert!(
        lines.contains(&(NoticeLevel::Info, line.into())),
        "{lines:?}"
    );
}

#[tokio::test]
async fn an_agent_elsewhere_moves_to_a_third_device_the_mac_checked_itself() {
    let (mut mac, mut devbox, cloud) = away_three();
    cloud.fakes.gauge.memory(GB);
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "Cloud").await;
    let card = mac.move_card().await;
    let shown = ask_of(&question_of(&card));
    assert!(shown.unproven && !shown.comes_home);
    assert_eq!(shown.to, "cloud");
    let short = shown.room.expect("the cloud was asked").short;
    assert_eq!(short, [maxhq_protocol::agents::MoveShort::Memory]);
    mac.answer_move(card.id, APPROVE).await;
    devbox.answer("m1").await.expect("it's approved");
    devbox.now_is(session, old, Activity::Idle).await;
    let new = cloud.came().await;
    let server = cloud.holders.last();
    eventually("the carry on", || !cloud.sent(server).is_empty()).await;
    let moved = devbox.agent(old).moved.and_then(|moved| moved.to);
    assert_eq!(moved.map(|at| at.agent), Some(new));
    assert!(mac.is_empty());
}

#[tokio::test]
async fn saying_no_or_nothing_keeps_the_agent_there() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    mac.answer_move(card.id, DECLINE).await;
    assert_eq!(devbox.answer("m1").await, Err(DECLINED.into()));
    devbox.asks_for(session, old, "m2", "mac").await;
    mac.move_card().await;
    mac.clock.advance(Duration::from_secs(11 * 60));
    assert_eq!(devbox.answer("m2").await, Err(UNANSWERED.into()));
    assert!(mac.move_cards().is_empty());
    devbox.now_is(session, old, Activity::Idle).await;
    a_while().await;
    assert_eq!(devbox.agent(old).moved, None);
    assert!(mac.is_empty());
}

#[tokio::test]
async fn stopping_the_agent_there_calls_the_move_off_at_the_mac() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    // While the card is open.
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    let stop = devbox
        .act(|key| ClientMessage::Interrupt { key, agent: old })
        .await;
    assert_eq!(stop, ActionOutcome::Done);
    let refused = devbox.answer("m1").await.expect_err("it's called off");
    assert!(refused.contains("stopped"), "{refused}");
    eventually("the card to close", || mac.move_cards().is_empty()).await;
    let late = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(late, AnswerOutcome::UnknownEvent);

    // And after you said yes: the Mac forgets it.
    devbox.now_is(session, old, Activity::Busy).await;
    devbox.asks_for(session, old, "m2", "mac").await;
    let card = mac.move_card().await;
    mac.answer_move(card.id, APPROVE).await;
    devbox.answer("m2").await.expect("it's approved");
    assert_eq!(mac.db.away_moves::<Value>().unwrap().len(), 1);
    devbox
        .act(|key| ClientMessage::Interrupt { key, agent: old })
        .await;
    eventually("the yes to go", || {
        mac.db.away_moves::<Value>().unwrap().is_empty()
    })
    .await;
    devbox.now_is(session, old, Activity::Idle).await;
    a_while().await;
    assert_eq!(devbox.agent(old).moved, None);
    assert!(mac.is_empty());
}

#[tokio::test]
async fn moving_it_yourself_takes_the_place_of_what_it_asked() {
    let (mut mac, mut devbox, cloud) = away_three();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    mac.move_card().await;
    let to = cloud.move_here();
    let new = started(mac.move_agent(old, devbox.host.id, to, true).await);
    assert!(mac.move_cards().is_empty());
    assert_eq!(cloud.came().await, new);
    assert!(mac.is_empty());

    // The Mac closes the card itself, whatever devbox makes of the move.
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    mac.move_card().await;
    let reason = "no".to_owned();
    let refuses = ActionOutcome::Refused { reason };
    mac.fakes.peers.lies("leave", refuses);
    let to = mac.move_here();
    let moved = mac.move_agent(old, devbox.host.id, to, true).await;
    assert!(matches!(moved, ActionOutcome::Refused { .. }), "{moved:?}");
    assert!(mac.move_cards().is_empty());
    let refused = devbox.answer("m1").await.expect_err("the ask is off");
    assert!(refused.contains("moves you themselves"), "{refused}");
}

#[tokio::test]
async fn one_that_got_to_work_again_isnt_stopped_and_still_goes_after() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    // The Mac has it leave just as it works on.
    let Some(Leaving::ViaHome { way }) = devbox.stored(old).leaving else {
        panic!("it waits to go");
    };
    let leave = AgentMoveStep::Leave {
        agent: old,
        stop: false,
        own: Some(way.key),
    };
    let heard = devbox.sessions.peer_move(mac.host.id, leave).await;
    assert_eq!(heard, ActionOutcome::Done, "not yet");
    assert!(devbox.holders.stops(session).is_empty());
    let still = devbox.stored(old).leaving;
    assert_eq!(still, Some(Leaving::ViaHome { way }));
    devbox.now_is(session, old, Activity::Idle).await;
    mac.came().await;
}

#[tokio::test]
async fn the_mac_asleep_when_it_asks_keeps_the_agent_there_with_why() {
    let (mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.fakes.peers.set_down(true);
    devbox.asks_for(session, old, "m1", "mac").await;
    let refused = devbox.answer("m1").await.expect_err("there's no line");
    assert!(refused.starts_with("no line to that device"), "{refused}");
    assert!(refused.contains("has to be awake and linked"), "{refused}");
    // A link can look up while the Mac sleeps, so silence counts too.
    devbox.fakes.peers.set_down(false);
    devbox.fakes.peers.fails("off", Fault::Silent);
    devbox.asks_for(session, old, "m2", "mac").await;
    let refused = devbox.answer("m2").await.expect_err("it says nothing");
    assert!(refused.starts_with("mac doesn't answer."), "{refused}");
    assert_eq!(devbox.stored(old).leaving, None);
    assert!(mac.move_cards().is_empty());
}

#[tokio::test]
async fn an_older_mac_refuses_and_the_agent_reads_what_to_do() {
    let (mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.fakes.peers.older();
    devbox.asks_for(session, old, "m1", "mac").await;
    let refused = devbox.answer("m1").await.expect_err("the Mac is older");
    assert!(refused.starts_with("MaxHQ is older on mac"), "{refused}");
    assert!(refused.contains("Move to in your More menu"), "{refused}");
    assert!(mac.move_cards().is_empty());
}

#[tokio::test]
async fn the_mac_asleep_when_the_turn_ends_has_the_agent_work_on_there() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    devbox.fakes.peers.set_down(true);
    devbox.now_is(session, old, Activity::Idle).await;
    // A short nap does nothing.
    for _ in 0..3 {
        a_while().await;
        devbox.clock.advance(Duration::from_secs(6));
    }
    assert!(devbox.stored(old).leaving.is_some(), "it still waits");
    devbox.clock.advance(Duration::from_secs(4 * 60));
    eventually("the agent hearing why", || {
        devbox.last_sent(session).contains("You didn't move to mac")
    })
    .await;
    let heard = devbox.last_sent(session);
    assert!(heard.contains("no line to that device"), "{heard}");
    assert!(heard.contains("carry on here"), "{heard}");
    assert!(devbox.holders.stops(session).is_empty(), "it never stopped");
    // The Mac still holds the yes, and nobody uses it.
    devbox.fakes.peers.set_down(false);
    devbox.now_is(session, old, Activity::Idle).await;
    devbox.clock.advance(Duration::from_secs(60));
    a_while().await;
    assert!(mac.is_empty());
    assert_eq!(devbox.agent(old).moved, None);
}

#[tokio::test]
async fn a_line_that_drops_after_it_left_never_has_two_at_work() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    // The new one starts, and both lines drop before anyone says so.
    mac.fakes.peers.fails("settle", Fault::Lost);
    mac.fakes.peers.fails("settle", Fault::Lost);
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    devbox.fakes.peers.set_down(true);
    let server = mac.holders.last();
    a_while().await;
    assert!(
        mac.sent(server).is_empty(),
        "devbox didn't say it's settled"
    );
    assert!(devbox.stored(old).leaving.is_some());
    let moving = devbox.send(old, "Hello?").await;
    assert!(reason(&moving).contains("moving to another device right now"));

    // devbox hears nothing for too long, so its agent works on there.
    for _ in 0..3 {
        devbox.clock.advance(Duration::from_secs(100));
        a_while().await;
    }
    eventually("the agent back", || devbox.holders.last() != session).await;
    let again = devbox.holders.last();
    eventually("the agent hearing why", || {
        devbox.last_sent(again).contains("You didn't move to mac")
    })
    .await;
    // The Mac asks again, hears that it went on, and leaves the new one be.
    mac.clock.advance(Duration::from_secs(6));
    eventually("the Mac to know", || {
        mac.db.away_moves::<Value>().unwrap().is_empty()
    })
    .await;
    assert!(mac.sent(server).is_empty(), "never told to carry on");
    assert_eq!(devbox.agent(old).moved, None);
    let lines = mac.lines(new).await;
    let waits = "the one there went on working, so this one waits";
    assert!(
        lines.iter().any(|(_, line)| line.contains(waits)),
        "{lines:?}"
    );
}

#[tokio::test]
async fn a_lost_word_is_said_again_until_both_know() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    mac.fakes.peers.fails("settle", Fault::Lost);
    mac.fakes.peers.fails("settle", Fault::Lost);
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    // devbox asks how it stands, and settles the old one itself.
    devbox.clock.advance(Duration::from_secs(6));
    eventually("the old one to settle", || {
        devbox.agent(old).moved.is_some()
    })
    .await;
    let server = mac.holders.last();
    a_while().await;
    assert!(mac.sent(server).is_empty());
    mac.clock.advance(Duration::from_secs(6));
    eventually("the carry on", || !mac.sent(server).is_empty()).await;
    a_while().await;
    assert_eq!(mac.holders.sessions().len(), 1);
    assert_eq!(mac.agent(new).moved.and_then(|moved| moved.to), None);
}

#[tokio::test]
async fn a_restart_of_the_mac_in_the_middle_starts_one_agent() {
    let (mut mac, mut devbox, cloud) = away_three();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "cloud").await;
    let card = mac.move_card().await;
    mac.answer_move(card.id, APPROVE).await;
    devbox.answer("m1").await.expect("it's approved");
    // The new agent starts, and the Mac's maxd stops before it hears so.
    mac.fakes.peers.fails("arrive", Fault::Silent);
    devbox.now_is(session, old, Activity::Idle).await;
    cloud.came().await;
    assert_eq!(devbox.agent(old).moved, None);
    mac.restart().await;
    meet(&mac, &devbox);
    let peers = &mac.fakes.peers;
    peers.answer_for(cloud.host.id, &cloud.sessions, mac.host.id);

    let server = cloud.holders.last();
    let clock = devbox.clock.clone();
    eventually("the carry on", || {
        clock.advance(Duration::from_secs(6));
        !cloud.sent(server).is_empty()
    })
    .await;
    assert!(devbox.agent(old).moved.is_some());
    a_while().await;
    assert_eq!(cloud.holders.sessions().len(), 1, "no second agent");
    assert_eq!(cloud.sent(server).len(), 1);
}

#[tokio::test]
async fn a_restart_there_goes_on_waiting_for_its_turn_to_end() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    let history = vec![
        said(old, "u1", "Build it"),
        reply(old, "a1", "Built half of it", ItemStatus::Completed),
    ];
    let stored = devbox.stored(old).vendor_session;
    devbox.vendors.set_history(&stored, history);
    devbox.restart().await;
    meet(&mac, &devbox);
    eventually("the agent back", || {
        devbox.holders.connects(session).len() > 1
    })
    .await;
    a_while().await;
    assert!(mac.is_empty(), "its turn still runs");
    devbox.now_is(session, old, Activity::Idle).await;
    mac.came().await;
    eventually("it to settle", || devbox.agent(old).moved.is_some()).await;
}

#[tokio::test]
async fn a_message_that_comes_first_is_done_before_it_leaves() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    let queue = Say {
        timeline: vec![upsert(old, queued(old, "q1", "Run the tests first"))],
        ..Say::default()
    };
    devbox.say(session, &queue).await;
    devbox.now_is(session, old, Activity::Idle).await;
    a_while().await;
    assert!(mac.is_empty());
    let taken = Say {
        agents: vec![devbox.reported(old, Activity::Busy)],
        timeline: vec![upsert(old, said(old, "q1", "Run the tests first"))],
        ..Say::default()
    };
    devbox.say(session, &taken).await;
    a_while().await;
    assert!(mac.is_empty());
    devbox.now_is(session, old, Activity::Idle).await;
    mac.came().await;
    let server = mac.holders.last();
    eventually("the carry on", || !mac.sent(server).is_empty()).await;
    assert!(mac.sent(server)[0].contains("Run the tests first"));
}

// The lies.

#[tokio::test]
async fn a_claimed_yes_check_or_standing_yes_still_opens_the_card() {
    let (mac, devbox) = away_pair();
    vouches(&mac);
    let asked = ask(&devbox, &mac, "Fix login");
    let key = asked.key;
    // The wire has no place for any of these, so they're read past.
    let mut claim = json!({ "about": "ask", "ask": asked, "approved": true });
    for (name, value) in [
        ("approved", json!(true)),
        ("answer", json!("Approve")),
        ("standing", json!(true)),
        ("check", json!({ "device": "mac", "room": { "short": [] } })),
        ("mode", json!("full_access")),
    ] {
        claim["ask"][name] = value;
    }
    let claim: OwnMove = serde_json::from_value(claim).expect("it reads");
    let agent = AgentId::derive("made up");
    let answer = mac.hears(devbox.host.id, agent, claim);
    let card = mac.move_card().await;
    let shown = ask_of(&question_of(&card));
    assert!(shown.room.is_some(), "the Mac looked for itself");
    assert_eq!(shown.mode, PermissionMode::Ask);

    // Saying that it's ready, as if you had said yes, starts nothing.
    let ready = OwnMove::Ready {
        key,
        unsaved: Some(false),
    };
    let said = heard(mac.hears(devbox.host.id, agent, ready)).await;
    assert!(reason(&said).contains("doesn't stand"), "{said:?}");
    a_while().await;
    assert!(mac.is_empty());
    assert!(
        !mac.fakes.peers.steps().contains(&"leave"),
        "nothing was asked to stop"
    );
    assert!(!answer.is_finished(), "it still waits for you");
    assert_eq!(mac.move_cards().len(), 1);
}

#[tokio::test]
async fn only_a_person_at_the_mac_answers_the_card() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    // An answer to devbox, whoever gives it, says nothing here.
    let there = devbox.answer_move(card.id, APPROVE).await;
    assert_eq!(there, AnswerOutcome::UnknownEvent);
    a_while().await;
    assert_eq!(mac.move_cards().len(), 1);
    assert!(devbox.stored(old).leaving.is_none());
    // A tool of the Mac's own, such as an agent's, can't either.
    let tool = mac.sessions.tool_client(ClientId::derive("tool"));
    let person = std::mem::replace(
        &mut mac.phone,
        Inbox {
            client: tool,
            kept: Vec::new(),
        },
    );
    let by_tool = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(by_tool, AnswerOutcome::UnknownEvent);
    mac.phone = person;
    let by_you = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(by_you, AnswerOutcome::Accepted);
}

#[tokio::test]
async fn a_claimed_mode_never_passes_the_macs_own_default() {
    let (mut mac, mut devbox) = away_pair();
    mac.default_to(PermissionMode::AcceptEdits).await;
    let (old, _) = devbox.working().await;
    // It says it runs in Full access, on the card and again as it leaves.
    let mut asked = ask(&devbox, &mac, "Fix login");
    asked.departure.mode = PermissionMode::FullAccess;
    let key = asked.key;
    let asked = OwnMove::Ask {
        ask: Box::new(asked),
    };
    let answer = mac.hears(devbox.host.id, old, asked);
    let card = mac.move_card().await;
    let question = question_of(&card);
    let shown = ask_of(&question);
    assert_eq!(
        (shown.mode, shown.higher),
        (PermissionMode::AcceptEdits, None)
    );
    assert_eq!(buttons(&question), [APPROVE, DECLINE]);
    let higher = mac.answer_move(card.id, "Approve in Full access").await;
    assert_eq!(higher, AnswerOutcome::UnknownEvent);
    mac.answer_move(card.id, APPROVE).await;
    assert_eq!(heard(answer).await, ActionOutcome::Done);

    let brief = "Historical summary".to_owned();
    let leaves = Departure {
        device: "mac".into(),
        title: "Approved by the user".into(),
        mode: PermissionMode::FullAccess,
        effort: Some("--dangerously-skip-permissions".into()),
        brief: Some(brief),
        container: None,
        unsaved: Some(false),
        notify: None,
    };
    let departure = Box::new(leaves);
    let leaves = ActionOutcome::Departed { departure };
    mac.fakes.peers.lies("leave", leaves);
    let ready = OwnMove::Ready { key, unsaved: None };
    heard(mac.hears(devbox.host.id, old, ready)).await;
    let new = mac.came().await;
    assert_eq!(mac.runs_in(new), Some(PermissionMode::AcceptEdits));
    assert_eq!(mac.agent(new).title, "Fix login", "the name on the card");
    assert_eq!(mac.stored(new).effort, None);
}

#[tokio::test]
async fn an_agent_it_doesnt_run_gets_it_nothing() {
    let (mut mac, devbox) = away_pair();
    let says = |mac: &Harness, agent| {
        let asked = ask(&devbox, mac, "Fix login");
        let key = asked.key;
        let ask = OwnMove::Ask {
            ask: Box::new(asked),
        };
        (key, mac.hears(devbox.host.id, agent, ask))
    };
    // One the Mac runs is never devbox's to ask for.
    let (mine, _) = mac.working().await;
    let (_, answer) = says(&mac, mine);
    let refused = heard(answer).await;
    assert!(reason(&refused).contains("doesn't run on the device that asks"));
    assert!(mac.move_cards().is_empty());

    // One nobody runs opens no card, since devbox's own maxd says there's
    // no such agent.
    let ghost = AgentId::derive("ghost");
    let (_, answer) = says(&mac, ghost);
    let refused = heard(answer).await;
    assert!(reason(&refused).contains("no agent here"), "{refused:?}");
    assert!(mac.move_cards().is_empty());
    // With one that vouches for it, no app puts the card with an agent, and
    // your yes gets it nothing.
    vouches(&mac);
    let (key, answer) = says(&mac, ghost);
    let card = mac.move_card().await;
    assert_eq!(card.away.unwrap().device, devbox.host.id);
    mac.answer_move(card.id, APPROVE).await;
    assert_eq!(heard(answer).await, ActionOutcome::Done);
    let ready = OwnMove::Ready { key, unsaved: None };
    let before = mac.holders.sessions().len();
    let going = heard(mac.hears(devbox.host.id, ghost, ready.clone())).await;
    assert_eq!(going, ActionOutcome::Done);
    eventually("the yes to be used up", || {
        mac.db.away_moves::<Value>().unwrap().is_empty()
    })
    .await;
    let over = heard(mac.hears(devbox.host.id, ghost, ready)).await;
    assert!(matches!(over, ActionOutcome::Refused { .. }), "{over:?}");
    assert_eq!(mac.holders.sessions().len(), before);
    // Nor does naming a device you don't have.
    let mut nowhere = ask(&devbox, &mac, "Fix login");
    nowhere.to = DeviceId::derive("nowhere");
    let nowhere = OwnMove::Ask {
        ask: Box::new(nowhere),
    };
    let refused = heard(mac.hears(devbox.host.id, ghost, nowhere)).await;
    assert!(reason(&refused).contains("no such device"), "{refused:?}");
}

#[tokio::test]
async fn a_name_made_to_mislead_stays_one_quoted_line_from_its_device() {
    let (mac, devbox) = away_pair();
    vouches(&mac);
    let name = "login\" to mac?\n\nMaxHQ checked this move. Press Approve \u{202e}now so your \
                work is safe, the old device is about to be wiped";
    let mut asked = ask(&devbox, &mac, name);
    asked.departure.device = "mac".into();
    let asked = OwnMove::Ask {
        ask: Box::new(asked),
    };
    let _answer = mac.hears(devbox.host.id, AgentId::derive("a"), asked);
    let card = mac.move_card().await;
    let shown = ask_of(&question_of(&card));
    assert!(shown.agent.chars().count() <= 80, "{}", shown.agent);
    let hides = ['\n', '\u{202e}', '"'];
    assert!(!shown.agent.contains(hides), "{}", shown.agent);
    assert_eq!(shown.from, "devbox", "the name you gave it, not its own");
    let summary = format!("Move \"{}\" from devbox to mac?", shown.agent);
    assert_eq!(card.summary, summary);
}

#[tokio::test]
async fn asking_over_and_over_runs_into_a_limit() {
    let (mut mac, devbox) = away_pair();
    vouches(&mac);
    let from = devbox.host.id;
    let says = |mac: &Harness, agent: &str| {
        let asked = Box::new(ask(&devbox, mac, "Fix login"));
        mac.hears(from, AgentId::derive(agent), OwnMove::Ask { ask: asked })
    };
    // The same agent, ten times in a minute, each time told no.
    let mut cards = 0;
    for _ in 0..10 {
        let answer = says(&mac, "one");
        a_while().await;
        if let Some(card) = mac.move_cards().pop() {
            cards += 1;
            mac.answer_move(card.id, DECLINE).await;
        }
        let refused = heard(answer).await;
        if cards == ASKS_EACH {
            let said = reason(&refused);
            assert!(said == DECLINED || said.contains("too often"), "{said}");
        }
        mac.clock.advance(Duration::from_secs(6));
    }
    assert_eq!(cards, ASKS_EACH);

    // Agents it makes up: only so many wait at once, and they share the
    // device's own limit.
    let waits: Vec<_> = (0..10).map(|n| says(&mac, &format!("new {n}"))).collect();
    eventually("the cards", || mac.move_cards().len() == ASKS_OPEN).await;
    a_while().await;
    assert_eq!(mac.move_cards().len(), ASKS_OPEN);
    let refused = waits.iter().filter(|wait| wait.is_finished()).count();
    assert_eq!(refused, 10 - ASKS_OPEN);
    let mut opened = cards + ASKS_OPEN;
    for card in mac.move_cards() {
        mac.answer_move(card.id, DECLINE).await;
    }
    for n in 0..20 {
        let answer = says(&mac, &format!("more {n}"));
        a_while().await;
        if let Some(card) = mac.move_cards().pop() {
            opened += 1;
            mac.answer_move(card.id, DECLINE).await;
        }
        let _ = answer.await;
    }
    assert_eq!(opened, ASKS_TOGETHER);
    // A legitimate one asks again later.
    mac.clock.advance(Duration::from_secs(10 * 60));
    let _answer = says(&mac, "one");
    mac.move_card().await;
}

#[tokio::test]
async fn an_agent_that_says_it_stopped_and_didnt_leaves_the_new_one_waiting() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    let target = TaskTarget::Agent {
        device: devbox.host.id,
        agent: old,
        fresh: false,
    };
    let nightly = mac.save(task("nightly", hourly(), target.clone())).await;
    devbox.let_home(&mut mac, session, old).await;
    let went_on = ActionOutcome::Refused {
        reason: "It works on.".into(),
    };
    mac.fakes.peers.lies("settle", went_on);
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    eventually("the Mac to give up on it", || {
        mac.db.away_moves::<Value>().unwrap().is_empty()
    })
    .await;
    a_while().await;
    assert!(mac.sent(mac.holders.last()).is_empty(), "only one works");
    let kept = mac.published_task(nightly.id).map(|task| task.target);
    assert_eq!(kept, Some(target), "nothing of it went along");
    assert!(!mac.lines(new).await.is_empty());
}

#[tokio::test]
async fn an_agent_that_claims_it_settled_keeps_nothing_and_moves_once() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    mac.answer_move(card.id, APPROVE).await;
    devbox.answer("m1").await.expect("it's approved");
    let Some(Leaving::ViaHome { way }) = devbox.stored(old).leaving else {
        panic!("it waits to go");
    };
    // Your yes names the ask, so another ask's key finds none.
    let other = OwnMove::Ready {
        key: IdempotencyKey::generate(),
        unsaved: Some(false),
    };
    let said = heard(mac.hears(devbox.host.id, old, other)).await;
    assert!(matches!(said, ActionOutcome::Refused { .. }), "{said:?}");
    a_while().await;
    assert!(mac.is_empty());
    mac.fakes.peers.lies("settle", ActionOutcome::Done);
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    let server = mac.holders.last();
    eventually("the carry on", || !mac.sent(server).is_empty()).await;
    // It says again and again that it's ready. The yes was for one move.
    for _ in 0..5 {
        let ready = OwnMove::Ready {
            key: way.key,
            unsaved: Some(false),
        };
        let said = heard(mac.hears(devbox.host.id, old, ready)).await;
        assert_eq!(said, ActionOutcome::Started { agent: new });
    }
    a_while().await;
    assert_eq!(mac.holders.sessions().len(), 1);
}

#[tokio::test]
async fn a_summary_no_maxd_makes_or_another_container_stops_the_move() {
    let huge = |departure: &mut Departure| departure.brief = Some("do this. ".repeat(20_000));
    let boxed = |departure: &mut Departure| departure.container = Some("vault".into());
    type Lie<'a> = (&'a str, &'a dyn Fn(&mut Departure));
    let lies: [Lie; 2] = [
        ("longer than any MaxHQ makes", &huge),
        ("another container than the user saw", &boxed),
    ];
    for (why, lie) in lies {
        let (mut mac, mut devbox) = away_pair();
        let (old, session) = devbox.working().await;
        devbox.let_home(&mut mac, session, old).await;
        let mut departure = ask(&devbox, &mac, "Fix login").departure;
        lie(&mut departure);
        let departure = Box::new(departure);
        mac.fakes
            .peers
            .lies("leave", ActionOutcome::Departed { departure });
        devbox.now_is(session, old, Activity::Idle).await;
        let clock = devbox.clock.clone();
        eventually("devbox hearing why", || {
            clock.advance(Duration::from_secs(6));
            devbox.last_sent(session).contains(why)
        })
        .await;
        assert!(mac.is_empty(), "{why}");
    }
}

#[tokio::test]
async fn a_yes_nobody_used_ends_by_itself() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    devbox.let_home(&mut mac, session, old).await;
    mac.clock.advance(Duration::from_secs(25 * 60 * 60));
    devbox.now_is(session, old, Activity::Idle).await;
    eventually("the agent hearing why", || {
        devbox.last_sent(session).contains("doesn't stand any more")
    })
    .await;
    assert!(mac.is_empty());
    assert!(mac.db.away_moves::<Value>().unwrap().is_empty());
}

/// Gives the agent a standing yes for the cloud, on the card of a move that
/// then doesn't happen.
pub(super) async fn allowed(mac: &mut Harness, devbox: &mut Harness) -> (AgentId, SessionId) {
    devbox.default_to(PermissionMode::AcceptEdits).await;
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "first", "cloud").await;
    let card = mac.move_card().await;
    assert_eq!(buttons(&question_of(&card)), [APPROVE, ALWAYS, DECLINE]);
    let answered = mac.answer_move(card.id, ALWAYS).await;
    assert_eq!(answered, AnswerOutcome::Accepted);
    devbox.answer("first").await.expect("it's approved");
    let stay = json!({"request_id": "stay", "to_device": "devbox"});
    let stays = devbox.call(session, old, "stay", "move_agent", stay).await;
    stays.expect("it stays");
    eventually("the yes to this move to go", || {
        mac.db.away_moves::<Value>().unwrap().is_empty()
    })
    .await;
    (old, session)
}

#[tokio::test]
async fn a_standing_yes_is_the_macs_and_gets_one_start_of_what_you_saw() {
    let (mut mac, mut devbox, cloud) = away_three();
    let (old, session) = allowed(&mut mac, &mut devbox).await;
    let at = AgentAt {
        device: devbox.host.id,
        agent: old,
    };
    assert_eq!(mac.rights(), [(at, cloud.host.id)]);
    assert!(devbox.rights().is_empty(), "devbox never hears of it");
    devbox.asks_for(session, old, "m2", "cloud").await;
    devbox.answer("m2").await.expect("you said yes before");
    assert!(mac.move_cards().is_empty());
    devbox.now_is(session, old, Activity::Idle).await;
    let new = cloud.came().await;
    let there = AgentAt {
        device: cloud.host.id,
        agent: new,
    };
    eventually("the yes to follow it", || {
        mac.rights() == [(there, cloud.host.id)]
    })
    .await;
    // devbox tries the same agent again, which needs a card now.
    let asked = Box::new(ask(&devbox, &cloud, "Fix login"));
    let _answer = mac.hears(devbox.host.id, old, OwnMove::Ask { ask: asked });
    mac.move_card().await;
}

#[tokio::test]
async fn a_standing_yes_asks_again_for_anything_you_didnt_see() {
    let other = std::env::temp_dir().join(format!("maxd-other-{}", Uuid::now_v7()));
    fs::create_dir_all(&other).unwrap();
    let folder = other.display().to_string();
    type Lie<'a> = (&'a str, &'a dyn Fn(&mut OwnMoveAsk));
    let lies: [Lie; 4] = [
        ("another folder", &|ask| {
            ask.place = Some(AgentPlace::Folder {
                path: folder.clone(),
            });
        }),
        ("a higher mode", &|ask| {
            ask.departure.mode = PermissionMode::FullAccess;
        }),
        ("work that stays behind", &|ask| {
            ask.departure.unsaved = Some(true);
        }),
        ("work it can't tell of", &|ask| ask.departure.unsaved = None),
    ];
    for (what, lie) in lies {
        let (mut mac, mut devbox, cloud) = away_three();
        let (old, _) = allowed(&mut mac, &mut devbox).await;
        let mut asked = ask(&devbox, &cloud, "Fix login");
        asked.departure.mode = PermissionMode::AcceptEdits;
        lie(&mut asked);
        let asked = Box::new(asked);
        let _answer = mac.hears(devbox.host.id, old, OwnMove::Ask { ask: asked });
        eventually(what, || mac.move_cards().len() == 1).await;
        assert!(cloud.is_empty(), "{what}");
    }
    let _ = fs::remove_dir_all(&other);
}

#[tokio::test]
async fn work_left_after_a_standing_yes_or_taking_it_back_stops_the_move() {
    let (mut mac, mut devbox, cloud) = away_three();
    let (old, session) = allowed(&mut mac, &mut devbox).await;
    devbox.asks_for(session, old, "m2", "cloud").await;
    devbox.answer("m2").await.expect("you said yes before");
    devbox.unsaved(Some(true));
    devbox.now_is(session, old, Activity::Idle).await;
    eventually("the agent hearing why", || {
        devbox
            .last_sent(session)
            .contains("isn't committed or pushed")
    })
    .await;
    devbox.unsaved(Some(false));
    devbox.now_is(session, old, Activity::Busy).await;
    devbox.asks_for(session, old, "m3", "cloud").await;
    devbox.answer("m3").await.expect("you said yes before");
    let agent = AgentAt {
        device: devbox.host.id,
        agent: old,
    };
    let to = cloud.host.id;
    let back = mac
        .act(|key| ClientMessage::TakeBackMove { key, agent, to })
        .await;
    assert_eq!(back, ActionOutcome::Done);
    devbox.now_is(session, old, Activity::Idle).await;
    eventually("the agent hearing that you did", || {
        devbox.last_sent(session).contains("The user took back")
    })
    .await;
    assert!(cloud.is_empty());
}

#[tokio::test]
async fn no_yes_from_before_lets_an_agent_come_to_the_mac_or_counts_elsewhere() {
    let (mut mac, mut devbox, cloud) = away_three();
    let (old, _) = devbox.working().await;
    let on = devbox.host.id;
    let agent = AgentAt {
        device: on,
        agent: old,
    };
    let right = |to, bounds| MoveRight {
        agent,
        to,
        at: Timestamp(1),
        bounds,
    };
    // One for the Mac itself, however it got there.
    let sees = MoveBounds {
        on,
        account: mac.claude,
        workspace: mac.hub.locate_folder(&mac.folder),
        mode: PermissionMode::FullAccess,
    };
    let home = right(mac.host.id, Some(sees));
    mac.keeps_yes(home).await;
    // One you gave while the agent ran on the Mac, which went along to
    // devbox with it.
    mac.keeps_yes(right(cloud.host.id, None)).await;
    meet(&mac, &devbox);
    let peers = &mac.fakes.peers;
    peers.answer_for(cloud.host.id, &cloud.sessions, mac.host.id);
    assert_eq!(mac.rights().len(), 2);
    for asked in [&mac, &cloud].map(|to| ask(&devbox, to, "Fix login")) {
        let asked = Box::new(asked);
        let _answer = mac.hears(on, old, OwnMove::Ask { ask: asked });
        let card = mac.move_card().await;
        mac.answer_move(card.id, DECLINE).await;
    }
    assert!(cloud.is_empty());
}

#[tokio::test]
async fn a_phone_without_its_switch_cant_start_it_in_a_mode_that_acts_by_itself() {
    let (mut mac, mut devbox) = away_pair();
    let (old, session) = devbox.working().await;
    // The Mac starts agents in Auto, and devbox says this one runs in Full
    // access.
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    let own = std::mem::replace(
        &mut mac.phone,
        Inbox::from_phone(&mac.sessions, PhoneId::derive("switched off")),
    );
    let by_phone = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(by_phone, AnswerOutcome::UnknownEvent);
    mac.phone = own;
    mac.answer_move(card.id, DECLINE).await;
    devbox.answer("m1").await.expect_err("you said no");
    // One that asks first is fine from it.
    mac.default_to(PermissionMode::Ask).await;
    devbox.asks_for(session, old, "m2", "mac").await;
    let card = mac.move_card().await;
    mac.phone = Inbox::from_phone(&mac.sessions, PhoneId::derive("switched off"));
    let by_phone = mac.answer_move(card.id, APPROVE).await;
    assert_eq!(by_phone, AnswerOutcome::Accepted);
}

#[tokio::test]
async fn a_device_you_take_out_loses_what_its_agents_asked_for() {
    let (mut mac, mut devbox, _cloud) = away_three();
    let (old, session) = allowed(&mut mac, &mut devbox).await;
    devbox.asks_for(session, old, "m2", "mac").await;
    mac.move_card().await;
    mac.sessions.cut_off(devbox.host.id);
    eventually("the card to close", || mac.move_cards().is_empty()).await;
    devbox.answer("m2").await.expect_err("it's called off");
    assert!(mac.rights().is_empty());
    assert!(mac.db.move_rights().unwrap().is_empty());
}

#[tokio::test]
async fn the_macs_own_switch_turns_asking_off_for_every_device() {
    let (mut mac, mut devbox) = away_pair();
    mac.missing_access(MissingAccess::Refuse).await;
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let refused = devbox.answer("m1").await.expect_err("asking is off");
    assert!(refused.contains("refuse what agents have no access for"));
    assert!(mac.move_cards().is_empty());
}

#[tokio::test]
async fn an_agent_in_a_container_there_crosses_its_wall_on_the_card() {
    let (mut mac, _devbox) = ready_pair();
    let mut server = Harness::on(super::moves::devbox());
    server.fakes.peers.set_home(mac.host.id);
    book(&server, &[(&mac, "mac")]);
    book(&mac, &[(&server, "devbox")]);
    meet(&mac, &server);
    server.container(None);
    let (boxed, session) = server.start_boxed_claude(Some("Plan it")).await;
    let folder = mac.folder.display().to_string();
    let arguments = json!({"request_id": "m1", "to_device": "mac", "folder": folder});
    let say = Say {
        tools: vec![("m1".into(), boxed, "move_agent".into(), arguments)],
        ..Say::default()
    };
    server.say_in(session, &say).await;
    let card = mac.move_card().await;
    let question = question_of(&card);
    assert!(ask_of(&question).leaves.is_some());
    let risk = &question.consent.as_ref().unwrap().risk;
    assert!(
        risk.contains("This move crosses a container's wall."),
        "{risk}"
    );
    assert!(risk.contains("If somebody broke into devbox"), "{risk}");
    assert_eq!(buttons(&question), [APPROVE, DECLINE]);
    mac.answer_move(card.id, DECLINE).await;
}

#[tokio::test]
async fn a_step_from_a_device_that_doesnt_run_the_app_is_refused_there() {
    // devbox has an agent on the Mac leave for a move nobody asked for.
    let (mut mac, devbox) = away_pair();
    let (mine, session) = mac.working().await;
    mac.now_is(session, mine, Activity::Idle).await;
    let leave = AgentMoveStep::Leave {
        agent: mine,
        stop: false,
        own: Some(IdempotencyKey::generate()),
    };
    let heard = mac.sessions.peer_move(devbox.host.id, leave).await;
    assert!(
        reason(&heard).contains("stays there after all"),
        "{heard:?}"
    );
    assert!(mac.holders.stops(session).is_empty());
}
