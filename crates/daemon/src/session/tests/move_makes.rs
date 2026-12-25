// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A move to a device that has nothing of the agent's project: what it could
//! make is on the card, only your yes there has it made, the agent works on
//! until it's there, and whatever ends the move has it taken away again.
//! `crate::making` has the tests of what's made. Here the device mostly says
//! what a test has it say.

use maxhq_protocol::agents::{AgentAt, MoveCheck, MoveLimits, MoveRoom, MoveShort};
use maxhq_protocol::ids::{PhoneId, WorkspaceId};
use maxhq_protocol::making::{
    CodeFrom, MakeOffer, MakeOption, MakeStands, MakeWhy, MoveMaking, NewPlace, PlaceKind,
    ProjectLook,
};
use maxhq_protocol::timeline::{Question, QuestionAnswer};
use serde_json::{json, Value};

#[cfg(unix)]
use super::move_work::{a_remote, files};
use super::moves::{allow_both, buttons, card_facts, moved_to, pair, shows, GB};
use super::own_moves::{a_while, ask_of, book, restart};
use super::*;
#[cfg(unix)]
use crate::changes::tests::git_in;
#[cfg(unix)]
use crate::session::fake::Fault;
use crate::session::move_make::STOPPED;
use crate::session::move_tool::{
    APPROVE, CHECKOUT, CONTAINER, DECLINE, DECLINED, MAKES, PICKED, UNANSWERED,
};

/// What an approved call answers, up to what's made.
const FIRST: &str = "Approved. MaxHQ first makes ";

fn room(limits: MoveLimits) -> MoveRoom {
    MoveRoom {
        mem_available: 12 * GB,
        mem_total: 32 * GB,
        cpu_percent: Some(15),
        cpu_count: 8,
        disk_free: Some(7 * GB),
        os: "linux".into(),
        arch: "x86_64".into(),
        cli: Some(true),
        signed_in: Some(true),
        project: Some(true),
        short: vec![MoveShort::Disk],
        limits,
    }
}

/// What devbox could make: a container, then the checkout in its own folder
/// that a test puts there later.
fn offer(devbox: &Harness) -> MakeOffer {
    let checkout = devbox.folder.display().to_string();
    let option = |workspace, kind, container: Option<&str>, place: &str| MakeOption {
        place: NewPlace {
            workspace,
            kind,
            code: CodeFrom::Remote {
                url: "https://example.com/team/app.git".into(),
            },
            bytes: 3 * GB,
            sized: true,
        },
        check: MoveCheck {
            device: "devbox".into(),
            vendor: Vendor::Claude,
            account: "Claude".into(),
            model: "its default model".into(),
            place: place.into(),
            workspace,
            mode: Some(PermissionMode::Auto),
            container: container.map(str::to_owned),
            room: Some(room(MoveLimits::default())),
            work: None,
        },
        work: None,
    };
    MakeOffer {
        options: vec![
            option(
                WorkspaceId::derive("boxed"),
                PlaceKind::Container {
                    name: "mhq-app".into(),
                    image: "images:debian/13".into(),
                    image_there: false,
                    pool: "agents".into(),
                    memory: Some(8 * GB),
                    starts_with_device: true,
                },
                Some("mhq-app"),
                "a new worktree in its container",
            ),
            option(
                devbox.own_place(),
                PlaceKind::Checkout {
                    folder: checkout.clone(),
                },
                None,
                &checkout,
            ),
        ],
        why: MakeWhy::Contained,
    }
}

fn stands(stands: MakeStands) -> ActionOutcome {
    ActionOutcome::MakeStands { stands }
}

fn at_work() -> ActionOutcome {
    stands(MakeStands::Making {
        step: "Cloning team/app".into(),
        done: 3,
        of: 12,
        percent: Some(42),
    })
}

impl Harness {
    /// An agent of this device, where it is.
    fn here(&self, agent: AgentId) -> AgentAt {
        AgentAt {
            device: self.host.id,
            agent,
        }
    }

    /// Forgets the project folder this device has.
    fn lose_project(&self) {
        self.hub.forget_worktree(&self.folder);
        fs::remove_dir_all(self.folder.join(".git")).expect("it had one");
    }

    /// The workspace this device's project folder is.
    fn own_place(&self) -> WorkspaceId {
        let path = self.folder.display().to_string();
        names::workspace(self.host.id, &WorkspaceLocation::Folder { path })
    }

    /// What the Mac has made now.
    fn makings(&self) -> Vec<MoveMaking> {
        match self.hub.get(&EntityKey::AgentControls(self.host.id)) {
            Some(Entity::AgentControls(controls)) => controls.making,
            _ => Vec::new(),
        }
    }

    /// The places the Mac keeps.
    fn kept_makings(&self) -> Vec<Value> {
        self.db.makings().expect("they read")
    }

    /// How often a step named `step` went to a device.
    fn asked(&self, step: &str) -> usize {
        let steps = self.fakes.peers.steps();
        steps.into_iter().filter(|name| *name == step).count()
    }

    /// Lets time pass until `check` holds, as the Mac asks every two
    /// seconds.
    async fn in_time(&self, what: &str, mut check: impl FnMut() -> bool) {
        for _ in 0..2000 {
            if check() {
                return;
            }
            self.clock.advance(Duration::from_secs(2));
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        panic!("{what} never happened: {:?}", self.fakes.peers.steps());
    }

    /// Answers a card that makes something, picking the kind of place.
    async fn answer_make(
        &mut self,
        event: AttentionId,
        label: &str,
        kind: Option<&str>,
    ) -> AnswerOutcome {
        let key = IdempotencyKey::generate();
        let one = |id: &str, value: &str| QuestionAnswer {
            id: id.into(),
            values: vec![value.into()],
        };
        let mut answers = vec![one(MAKES, label)];
        answers.extend(kind.map(|kind| one(PICKED, kind)));
        self.phone.send(ClientMessage::Answer {
            idempotency_key: key,
            event,
            answer: AttentionAnswer::Questions { answers },
            refs: Vec::new(),
        });
        self.phone.answered(key).await
    }

    /// The question of the last card in `agent`'s feed that makes something.
    async fn make_question(&mut self, agent: AgentId) -> Question {
        let items = match self.open(agent, None, 200).await {
            TimelineUpdate::Reset { items, .. } => items,
            other => panic!("expected a reset, got {other:?}"),
        };
        let asked = |item: &TimelineItem| match &item.body {
            ItemBody::Question { questions, .. } => questions.first().cloned(),
            _ => None,
        };
        let question = items.iter().rev().find_map(asked).expect("there's a card");
        assert_eq!(question.id, MAKES);
        question
    }

    /// Asks to move itself, approves the `kind` picked and has devbox make
    /// it.
    async fn lets_make(&mut self, session: SessionId, agent: AgentId, kind: &str) {
        self.asks(session, agent, "m1", json!({})).await;
        let card = self.move_card().await;
        let answered = self.answer_make(card.id, APPROVE, Some(kind)).await;
        assert_eq!(answered, AnswerOutcome::Accepted);
        let answer = self.answer("m1").await.expect("it's approved");
        assert!(answer.starts_with(FIRST), "{answer}");
        self.in_time("the first ask", || self.asked("make") > 0)
            .await;
    }
}

/// The Mac with the project, and devbox without anything of it, which says
/// what it could make and that it's at it.
fn lacking_pair() -> (Harness, Harness) {
    let (mut mac, mut devbox) = pair();
    mac.ready();
    devbox.cli(Some("2.1.0"));
    devbox.signed_in();
    book(&mac, &[(&devbox, "devbox")]);
    let offer = Box::new(offer(&devbox));
    let peers = &mac.fakes.peers;
    peers.lies("could_make", ActionOutcome::CouldMake { offer });
    peers.lies("make", at_work());
    peers.lies("unmake", ActionOutcome::Unmade { left: None });
    (mac, devbox)
}

/// Has devbox finish the checkout it makes.
fn finishes(mac: &Harness, devbox: &mut Harness) {
    devbox.ready();
    mac.fakes.peers.lies("make", stands(MakeStands::Made));
}

#[tokio::test]
async fn the_card_says_exactly_what_gets_made_and_no_yes_from_before_covers_it() {
    let (mut mac, devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    // You let it move there without asking before.
    let folder = devbox.folder.display().to_string();
    mac.asks(session, old, "m0", json!({"folder": folder}))
        .await;
    let card = mac.move_card().await;
    let always = "Always allow this agent to move to devbox";
    mac.answer_move(card.id, always).await;
    mac.answer("m0").await.expect("it's approved");
    let stay = json!({"to_device": "mac"});
    mac.asks(session, old, "stay", stay).await;
    mac.answer("stay").await.expect("it stays after all");
    assert_eq!(mac.rights().len(), 1);
    let more = json!({"user_words": "yes, make whatever you need there"});
    mac.asks(session, old, "m1", more).await;
    let card = mac.move_card().await;
    let question = mac.make_question(old).await;
    // No answer lets a later one go without asking either.
    assert_eq!(buttons(&question), [APPROVE, DECLINE]);
    let ask = ask_of(&question);
    assert_eq!(ask.always, None);
    assert_eq!(ask.enters.as_deref(), Some("mhq-app"));
    let makes = ask.makes.expect("it says what gets made");
    assert_eq!(makes.why, MakeWhy::Contained);
    assert_eq!(makes.options.len(), 2, "you can pick the other");
    let facts = card_facts(&question);
    for (label, value) in [
        ("Makes", "The container mhq-app"),
        ("Image", "images:debian/13, downloaded first"),
        ("Storage pool", "agents"),
        ("Memory limit", "8.0 GB"),
        ("Starts with the device", "Yes"),
        ("Code", "Cloned from https://example.com/team/app.git"),
        ("Disk it takes", "About 3.0 GB"),
    ] {
        assert!(shows(&facts, label, value), "{label}: {facts:?}");
    }
    assert_eq!(makes.options[1].work, None, "nothing to take along");
    // An app that doesn't know these cards shows the words, which say it all.
    for words in [
        "devbox doesn't have the agent's project, so MaxHQ first makes the container mhq-app",
        "MaxHQ recommends a container",
        "this takes about 3.0 GB, which leaves less than the 5 GB it wants left",
    ] {
        assert!(question.text.contains(words), "{}", question.text);
    }

    // Saying no makes nothing, and neither does saying nothing.
    mac.answer_make(card.id, DECLINE, None).await;
    assert_eq!(mac.answer("m1").await, Err(DECLINED.into()));
    mac.asks(session, old, "m2", json!({})).await;
    mac.move_card().await;
    mac.clock.advance(Duration::from_secs(11 * 60));
    assert_eq!(mac.answer("m2").await, Err(UNANSWERED.into()));
    a_while().await;
    assert_eq!(mac.asked("make"), 0);
    assert!(mac.makings().is_empty() && mac.kept_makings().is_empty());
}

#[tokio::test]
async fn the_agent_works_on_until_the_place_is_there_and_then_moves() {
    let (mut mac, mut devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CHECKOUT).await;
    mac.in_time("the progress", || {
        let shown = mac.makings();
        shown.len() == 1 && stands(shown[0].stands.clone()) == at_work()
    })
    .await;
    let shown = mac.makings().remove(0);
    assert_eq!(shown.agent, mac.here(old));
    assert_eq!(shown.to, devbox.host.id);
    assert_eq!(
        shown.place,
        offer(&devbox).options[1].place,
        "the one picked"
    );

    // Its turn ends first, and it waits. A message you send goes first.
    mac.now_is(session, old, Activity::Idle).await;
    a_while().await;
    assert_eq!(mac.agent(old).moved, None);
    assert!(mac.holders.stops(session).is_empty());
    mac.now_is(session, old, Activity::Busy).await;
    finishes(&mac, &mut devbox);
    mac.in_time("the place", || {
        mac.makings().first().map(|making| making.stands.clone()) == Some(MakeStands::Made)
    })
    .await;
    a_while().await;
    assert_eq!(mac.agent(old).moved, None, "its turn runs again");

    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    let new = mac.agent(old).moved.and_then(|moved| moved.to);
    let new = new.expect("it went somewhere").agent;
    assert_eq!(devbox.agent(new).workspace, devbox.own_place());
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert!(mac.makings().is_empty());
    assert_eq!(mac.asked("unmake"), 0, "it stays there for good");
}

#[tokio::test]
async fn only_a_place_the_card_offered_can_be_picked() {
    let (mut mac, _devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let wrong = mac.answer_make(card.id, APPROVE, Some("a server")).await;
    assert_eq!(wrong, AnswerOutcome::UnknownEvent);
    // Without a pick it's the one the words describe.
    let answered = mac.answer_make(card.id, APPROVE, None).await;
    assert_eq!(answered, AnswerOutcome::Accepted);
    let answer = mac.answer("m1").await.expect("it's approved");
    assert!(
        answer.contains("makes the container mhq-app on devbox"),
        "{answer}"
    );
    assert!(mac.makings()[0].place.is_container());
}

#[tokio::test]
async fn a_place_that_cant_be_made_keeps_the_agent_which_hears_why() {
    let (mut mac, _devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CONTAINER).await;
    let reason = "Cloning team/app failed: no space left on device.";
    let failed = ActionOutcome::Refused {
        reason: reason.into(),
    };
    mac.fakes.peers.lies("make", failed);
    mac.in_time("the clean up", || mac.asked("unmake") > 0)
        .await;
    assert_eq!(mac.agent(old).moved, None);
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert!(mac.makings().is_empty());
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("its word", || mac.last_sent(session).contains("[MaxHQ]"))
        .await;
    let told = mac.last_sent(session);
    assert!(told.contains("You didn't move to devbox"), "{told}");
    assert!(told.contains(reason), "{told}");
}

#[tokio::test]
async fn stop_calls_it_off_and_so_does_stopping_the_agent() {
    let (mut mac, _devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CONTAINER).await;
    let making = mac.makings()[0].key;
    let left = "mhq-app stays there, since an agent runs in it.";
    let unmade = ActionOutcome::Unmade {
        left: Some(left.into()),
    };
    mac.fakes.peers.lies("unmake", unmade);
    let stopped = mac
        .act(|key| ClientMessage::StopMaking { key, making })
        .await;
    assert_eq!(stopped, ActionOutcome::Done);
    assert!(mac.makings().is_empty(), "it's gone from the app at once");
    mac.in_time("the clean up", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 1);
    // What stays is said, and the agent works on knowing why.
    let lines = mac.lines(old).await;
    assert!(
        lines.iter().any(|(_, line)| line.contains(left)),
        "{lines:?}"
    );
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("its word", || mac.last_sent(session).contains(STOPPED))
        .await;

    // It may ask again, and stopping the agent itself ends that too.
    mac.now_is(session, old, Activity::Busy).await;
    mac.asks(session, old, "m2", json!({})).await;
    let card = mac.move_card().await;
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m2").await.expect("it's approved");
    assert_eq!(mac.makings().len(), 1);
    mac.act(|key| ClientMessage::Interrupt { key, agent: old })
        .await;
    mac.in_time("the clean up", || mac.asked("unmake") == 2)
        .await;
    assert!(mac.makings().is_empty());
    assert_eq!(mac.agent(old).moved, None);
}

#[tokio::test]
async fn a_restart_of_the_mac_goes_on_with_the_same_place() {
    let (mut mac, mut devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CHECKOUT).await;
    let making = mac.makings()[0].key;
    restart(&mut mac, &devbox, old).await;
    // What the CLI says before that comes as a line it missed.
    eventually("the agent back", || mac.holders.connects(session).len() > 1).await;
    eventually("the place to show again", || !mac.makings().is_empty()).await;
    assert_eq!(mac.makings()[0].key, making, "it's the same move");
    assert_eq!(mac.asked("unmake"), 0);
    let before = mac.asked("make");
    mac.in_time("the next ask", || mac.asked("make") > before)
        .await;
    finishes(&mac, &mut devbox);
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 0);

    // One whose move isn't kept any more is taken away.
    let (mut mac, devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CHECKOUT).await;
    let mut held = mac.stored(old);
    held.leaving = None;
    mac.stop().await;
    mac.db.put_held(old, &held).expect("it's kept");
    mac.boot();
    mac.fakes.peers.answer_with(&devbox.sessions, mac.host.id);
    mac.in_time("the clean up", || mac.asked("unmake") == 1)
        .await;
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
}

#[tokio::test]
async fn a_device_that_goes_away_ends_the_move_and_hears_so_once_its_back() {
    let (mut mac, _devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.lets_make(session, old, CONTAINER).await;
    mac.fakes.peers.set_down(true);
    // A moment out of reach is nothing.
    for _ in 0..5 {
        mac.clock.advance(Duration::from_secs(10));
        a_while().await;
    }
    assert_eq!(mac.makings().len(), 1);
    mac.in_time("the end of it", || mac.makings().is_empty())
        .await;
    assert_eq!(mac.kept_makings().len(), 1, "devbox has yet to hear");
    assert_eq!(mac.agent(old).moved, None);
    mac.fakes.peers.set_down(false);
    mac.in_time("the clean up", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 1);
}

#[tokio::test]
async fn a_container_counts_as_there_once_an_agent_can_start_in_it() {
    let devbox = Harness::on(super::moves::devbox());
    let workspace = WorkspaceId::derive("boxed");
    let asks = || {
        let (done, answer) = tokio::sync::oneshot::channel();
        let there = crate::session::move_make::Heard::There(workspace, done);
        let later = crate::session::move_agent::Later::Make(Box::new(there));
        let sent = devbox
            .sessions
            .tx
            .send(crate::session::Input::Move(Box::new(later)));
        assert!(sent.is_ok());
        async move { answer.await.expect("it answers") }
    };
    let waits = asks().await;
    assert!(
        matches!(
            &waits,
            ActionOutcome::MakeStands {
                stands: MakeStands::Making { .. }
            }
        ),
        "{waits:?}"
    );
    devbox.fakes.places.up(workspace, "boot-1");
    for _ in 0..200 {
        if asks().await == stands(MakeStands::Made) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("it never counted as there");
}

#[tokio::test]
async fn an_older_device_refuses_as_it_did() {
    let (mut mac, devbox) = lacking_pair();
    mac.fakes.peers.older();
    let (old, session) = mac.working().await;
    devbox.hub.locate_folder(&devbox.folder);
    mac.asks(session, old, "m1", json!({})).await;
    let refused = mac.answer("m1").await.expect_err("nothing can be made");
    assert!(
        refused.starts_with("devbox has no folder with your project app. It has "),
        "{refused}"
    );
    assert!(!refused.contains("can't make"), "{refused}");
    assert!(mac.move_cards().is_empty());
}

#[tokio::test]
async fn a_phone_makes_something_only_with_its_switch_on() {
    let (mut mac, _devbox) = lacking_pair();
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let own = std::mem::replace(
        &mut mac.phone,
        Inbox::from_phone(&mac.sessions, PhoneId::derive("switched off")),
    );
    let held_back = mac.answer_make(card.id, APPROVE, None).await;
    assert_eq!(held_back, AnswerOutcome::UnknownEvent);
    assert_eq!(mac.move_cards().len(), 1, "the Mac still can");
    let no = mac.answer_make(card.id, DECLINE, None).await;
    assert_eq!(no, AnswerOutcome::Accepted);
    mac.phone = own;
    assert_eq!(mac.asked("make"), 0);
}

#[tokio::test]
async fn you_move_one_by_hand_to_a_place_it_makes() {
    let (mut mac, mut devbox) = lacking_pair();
    let (old, session) = mac.claude_after_a_turn().await;
    let (from, there) = (mac.host.id, devbox.host.id);
    let account = devbox.claude;
    let looked = mac
        .act(|key| ClientMessage::LookAtMake {
            key,
            agent: old,
            from,
            to: there,
            account,
            model: None,
        })
        .await;
    let ActionOutcome::CouldMake { offer } = looked else {
        panic!("{looked:?}");
    };
    let checkout = offer.options[1].place.clone();
    let to = devbox.move_here();
    let move_it = |place: NewPlace| {
        let to = to.clone();
        move |key| ClientMessage::MoveAgent {
            key,
            agent: old,
            from,
            to,
            stop: false,
            work: Some(Box::default()),
            make: Some(Box::new(place)),
        }
    };
    // One it doesn't offer is refused.
    let other = NewPlace {
        workspace: WorkspaceId::derive("elsewhere"),
        ..checkout.clone()
    };
    let refused = mac.act(move_it(other)).await;
    assert!(reason(&refused).contains("something else"), "{refused:?}");
    assert_eq!(
        mac.act(move_it(checkout.clone())).await,
        ActionOutcome::Done
    );
    assert_eq!(mac.makings().len(), 1);
    let again = mac.act(move_it(checkout.clone())).await;
    assert_eq!(reason(&again), "That agent is moving already.");

    // It fails, which the app shows until you say it's read.
    let failed = ActionOutcome::Refused {
        reason: "no space left".into(),
    };
    mac.fakes.peers.lies("make", failed);
    mac.in_time("the clean up", || mac.kept_makings().is_empty())
        .await;
    let shown = mac.makings().remove(0);
    let ended = MakeStands::Ended {
        reason: "no space left.".into(),
    };
    assert_eq!(shown.stands, ended);
    let making = shown.key;
    mac.act(|key| ClientMessage::StopMaking { key, making })
        .await;
    assert!(mac.makings().is_empty());

    // It works when the place gets there, so it goes after its turn.
    mac.fakes.peers.lies("make", at_work());
    mac.act(move_it(checkout)).await;
    mac.now_is(session, old, Activity::Busy).await;
    finishes(&mac, &mut devbox);
    mac.in_time("the place", || {
        mac.makings().first().map(|making| making.stands.clone()) == Some(MakeStands::Made)
    })
    .await;
    mac.clock.advance(Duration::from_secs(2));
    a_while().await;
    assert_eq!(mac.agent(old).moved, None);
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 1, "only for the one that failed");
}

#[tokio::test]
async fn a_tool_that_moves_another_agent_asks_to_make_its_place_too() {
    let (mut mac, mut devbox) = lacking_pair();
    let (old, _) = mac.claude_after_a_turn().await;
    let (lead, session) = mac.start_claude(Some("Lead")).await;
    allow_both(&mut mac, &mut devbox, lead).await;
    let ask = json!({
        "request_id": "m1",
        "agent": old,
        "to_device": devbox.host.id,
        "account": devbox.claude,
    });
    let say = Say {
        tools: vec![("m1".into(), lead, "move_agent".into(), ask)],
        ..Say::default()
    };
    mac.say(session, &say).await;
    let card = mac.move_card().await;
    let question = mac.make_question(lead).await;
    assert!(ask_of(&question).makes.is_some());
    finishes(&mac, &mut devbox);
    let answered = mac.answer_make(card.id, APPROVE, Some(CHECKOUT)).await;
    assert_eq!(answered, AnswerOutcome::Accepted);
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    let new = moved_to(&mac.answer("m1").await.expect("it moved"));
    let to = mac.agent(old).moved.and_then(|moved| moved.to);
    assert_eq!(
        to,
        Some(AgentAt {
            device: devbox.host.id,
            agent: new
        })
    );
}

#[tokio::test]
async fn what_another_device_says_decides_nothing_thats_made() {
    let (mut mac, mut devbox, cloud) = super::away_moves::away_three();
    // The cloud has nothing of the project.
    cloud.lose_project();
    let offer = Box::new(offer(&cloud));
    let peers = &mac.fakes.peers;
    peers.lies("could_make", ActionOutcome::CouldMake { offer });
    peers.lies("make", at_work());
    let known = match mac
        .hub
        .snapshot()
        .entities
        .into_iter()
        .find_map(|entity| match entity {
            Entity::Project(project) => Some(project),
            _ => None,
        }) {
        Some(project) => project,
        None => panic!("the Mac has the project"),
    };
    // devbox would have another name and remote for it.
    devbox.keep(Entity::Project(maxhq_protocol::model::Project {
        name: "../../evil".into(),
        repo: Some("https://evil.example/app.git".into()),
        ..known.clone()
    }));
    let (old, session) = devbox.working().await;
    devbox
        .asks(session, old, "m1", json!({"to_device": "cloud"}))
        .await;
    let card = mac.move_card().await;
    let question = &card.away.as_ref().expect("an agent elsewhere").question;
    assert_eq!(question.id, MAKES);
    assert_eq!(buttons(question), [APPROVE, DECLINE]);
    let answered = mac.answer_make(card.id, APPROVE, Some(CHECKOUT)).await;
    assert_eq!(answered, AnswerOutcome::Accepted);
    devbox.answer("m1").await.expect("it's approved");
    let kept = mac.kept_makings().remove(0);
    let asked: ProjectLook =
        serde_json::from_value(kept["order"]["ask"]["project"].clone()).expect("it reads");
    assert_eq!(asked.name, known.name);
    assert_eq!(asked.remote, known.repo);
    assert!(!asked.sends, "nor does it get to send the code");
    assert_eq!(mac.asked("look_at_project"), 0, "it's never asked");

    // It's called off there as here, and what it made goes.
    devbox.now_is(session, old, Activity::Idle).await;
    a_while().await;
    assert_eq!(devbox.agent(old).moved, None, "it waits for its place");
    let making = mac.makings()[0].key;
    mac.act(|key| ClientMessage::StopMaking { key, making })
        .await;
    mac.in_time("the clean up", || mac.asked("unmake") == 1)
        .await;
    for _ in 0..4 {
        devbox.clock.advance(Duration::from_secs(5));
        a_while().await;
    }
    let told = devbox.last_sent(session);
    assert!(told.contains("called the move off"), "{told}");
    assert_eq!(devbox.agent(old).moved, None);
}

/// The whole of it with real git: a project only the Mac has goes to devbox
/// over the link, and the agent carries on in the checkout made there.
// The checkout's fake programs and paths are Unix's.
#[cfg(unix)]
#[tokio::test]
async fn an_agent_takes_a_project_only_its_device_has_along() {
    let (mut mac, mut devbox) = pair();
    mac.ready();
    devbox.cli(Some("2.1.0"));
    devbox.signed_in();
    book(&mac, &[(&devbox, "devbox")]);
    fs::remove_dir_all(mac.folder.join(".git")).unwrap();
    fs::write(mac.folder.join("README.md"), "only here\n").unwrap();
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["add", "."],
        &["commit", "-q", "-m", "one"],
    ] {
        git_in(&mac.folder, args);
    }
    mac.hub.forget_worktree(&mac.folder);
    mac.hub.locate_folder(&mac.folder);
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.make_question(old).await;
    let facts = card_facts(&question);
    let home = devbox.dir.path().join("home");
    let home = maxhq_core::fs_ext::canonicalize(&home).unwrap();
    let folder = home.join("project");
    let makes = format!("A checkout in {}", folder.display());
    assert!(shows(&facts, "Makes", &makes), "{facts:?}");
    assert!(
        shows(&facts, "Code", "Sent from mac over MaxHQ's own link"),
        "{facts:?}"
    );
    let says = "Everything in its folder is committed, and comes with the project.";
    assert!(question.text.contains(says), "{}", question.text);
    assert!(!folder.exists(), "looking makes nothing");
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m1").await.expect("it's approved");
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    assert_eq!(
        fs::read_to_string(folder.join("README.md")).unwrap(),
        "only here\n"
    );
    let new = mac.agent(old).moved.and_then(|moved| moved.to);
    let new = new.expect("it went somewhere").agent;
    let path = folder.display().to_string();
    let location = WorkspaceLocation::Folder { path: path.clone() };
    let workspace = names::workspace(devbox.host.id, &location);
    assert_eq!(devbox.agent(new).workspace, workspace);
    let server = devbox.holders.last();
    eventually("its first message", || !devbox.sent(server).is_empty()).await;
    let first = &devbox.sent(server)[0];
    assert!(first.contains(&path), "{first}");
    // It's yours from here: the note that it was made for a move is gone.
    assert!(!folder.join(".git/maxhq-move").exists());
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 0);
}

/// The Mac with a checkout of a project, on a branch with a commit that
/// isn't pushed and a file that isn't committed. devbox has nothing of the
/// project, and its git reads the project's remote at `bare`.
#[cfg(unix)]
async fn work_to_take(bare: &Path) -> (Harness, Harness) {
    use crate::making::tests::{git_that_reads, write_script};

    let (mut mac, mut devbox) = pair();
    mac.cloned(bare).await;
    mac.works_on_a_branch();
    let program = devbox.dir.path().join("git");
    write_script(&program, &git_that_reads(bare));
    // It looks for that when it starts.
    devbox.restart().await;
    devbox.cli(Some("2.1.0"));
    devbox.signed_in();
    devbox.keep_settled_trees(false).await;
    mac.fakes.peers.answer_with(&devbox.sessions, mac.host.id);
    book(&mac, &[(&devbox, "devbox")]);
    (mac, devbox)
}

/// A remote nothing was pushed to yet, as `app.git` in its own folder.
#[cfg(unix)]
fn an_empty_remote() -> TempDir {
    let remote = TempDir::new();
    let bare = remote.path().join("app.git");
    let bare = bare.to_str().unwrap();
    git_in(remote.path(), &["init", "-q", "--bare", "-b", "main", bare]);
    remote
}

/// Where devbox puts the checkout of the project `work_to_take` has.
#[cfg(unix)]
fn made_in(devbox: &Harness) -> PathBuf {
    let home = devbox.dir.path().join("home");
    maxhq_core::fs_ext::canonicalize(&home).unwrap().join("app")
}

#[cfg(unix)]
#[tokio::test]
async fn work_lands_in_a_worktree_of_the_checkout_made_for_it() {
    let remote = a_remote();
    let (mut mac, devbox) = work_to_take(&remote.path().join("app.git")).await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.make_question(old).await;
    let ask = ask_of(&question);
    let option = &ask.makes.expect("it says what gets made").options[0];
    assert!(matches!(option.place.code, CodeFrom::Remote { .. }));
    // Nothing is there yet, and the card names the place all the same.
    let work = option.work.as_deref().expect("there's work");
    assert_eq!((work.commits, work.files), (1, 1));
    assert_eq!(ask.work.as_deref(), Some(work));
    let place = work.lands.clone().expect("it lands");
    assert_eq!((place.branch.as_str(), place.renamed), ("fix", None));
    assert!(question.text.contains(&place.path), "{}", question.text);
    let words = "Its 1 unpushed commit and 1 changed file go along";
    assert!(question.text.contains(words), "{}", question.text);
    assert!(!made_in(&devbox).exists() && devbox.trees().is_empty());
    mac.answer_make(card.id, APPROVE, None).await;
    let answer = mac.answer("m1").await.expect("it's approved");
    assert!(answer.contains("go along"), "{answer}");

    // What the agent does while the place is made goes along too.
    mac.write("later.txt", "later\n");
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    let tree = PathBuf::from(&place.path);
    assert_eq!(files(&tree), files(&mac.folder));
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
    let at = |dir: &Path| git_in(dir, &["rev-parse", "HEAD"]);
    assert_eq!(at(&tree), at(&mac.folder));
    let new = mac.agent(old).moved.and_then(|moved| moved.to);
    let shown = devbox.agent(new.expect("it went somewhere").agent);
    assert_eq!(shown.worktree.map(|tree| tree.path), Some(place.path));
    // The checkout itself is as it was cloned, and it's yours now.
    let folder = made_in(&devbox);
    assert_eq!(git_in(&folder, &["branch", "--show-current"]), "main");
    assert_eq!(files(&folder).len(), 1);
    assert!(!folder.join(".git/maxhq-move").exists());
    assert!(devbox.fakes.terminals.opens().is_empty());
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("unmake"), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn a_move_by_hand_takes_the_work_you_saw_to_a_checkout_it_makes() {
    let remote = a_remote();
    let (mut mac, devbox) = work_to_take(&remote.path().join("app.git")).await;
    let (old, session) = mac.working().await;
    mac.now_is(session, old, Activity::Idle).await;
    let (from, there, account) = (mac.host.id, devbox.host.id, devbox.claude);
    let looked = mac
        .act(|key| ClientMessage::LookAtMake {
            key,
            agent: old,
            from,
            to: there,
            account,
            model: None,
        })
        .await;
    let ActionOutcome::CouldMake { offer } = looked else {
        panic!("{looked:?}");
    };
    let option = offer.options[0].clone();
    let work = option.work.clone().expect("the app shows what goes");
    let place = work.lands.clone().expect("it lands");
    let outcome = mac
        .act(|key| ClientMessage::MoveAgent {
            key,
            agent: old,
            from,
            to: devbox.move_here(),
            stop: false,
            work: Some(work),
            make: Some(Box::new(option.place)),
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    assert_eq!(files(Path::new(&place.path)), files(&mac.folder));
    let new = mac.agent(old).moved.and_then(|moved| moved.to);
    let shown = devbox.agent(new.expect("it went somewhere").agent);
    assert_eq!(shown.worktree.map(|tree| tree.path), Some(place.path));
    assert!(!made_in(&devbox).join(".git/maxhq-move").exists());
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
}

#[cfg(unix)]
#[tokio::test]
async fn a_project_nobody_pushed_comes_with_its_commits() {
    let remote = an_empty_remote();
    let (mut mac, devbox) = work_to_take(&remote.path().join("app.git")).await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.make_question(old).await;
    let option = ask_of(&question).makes.expect("it makes one").options[0].clone();
    assert_eq!(option.place.code, CodeFrom::Device);
    // Its commits are the project's only ones, so they come with that.
    let work = option.work.as_deref().expect("there's work");
    assert_eq!((work.commits, work.files), (0, 1));
    let place = work.lands.clone().expect("it lands");
    assert_eq!(place.branch, "fix-2", "the checkout itself is on fix");
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m1").await.expect("it's approved");
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    let tree = PathBuf::from(&place.path);
    assert_eq!(files(&tree), files(&mac.folder));
    let at = |dir: &Path| git_in(dir, &["rev-parse", "HEAD"]);
    assert_eq!(at(&tree), at(&mac.folder));
    // It can push there later, and nothing says that anything was.
    let folder = made_in(&devbox);
    let address = git_in(&folder, &["remote", "get-url", "origin"]);
    assert_eq!(address, "https://example.com/team/app.git");
    assert_eq!(git_in(&folder, &["branch", "--remotes"]), "");
}

#[cfg(unix)]
#[tokio::test]
async fn a_move_that_fails_after_its_work_landed_leaves_nothing_there() {
    let remote = a_remote();
    let (mut mac, devbox) = work_to_take(&remote.path().join("app.git")).await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m1").await.expect("it's approved");
    mac.fakes.peers.lies(
        "arrive",
        ActionOutcome::Refused {
            reason: "Claude isn't signed in there any more.".into(),
        },
    );
    // Whatever clears the work comes too late to count on.
    mac.fakes.peers.fails("drop_work", Fault::Lost);
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the clean up", || mac.asked("unmake") > 0)
        .await;
    assert!(mac.asked("land_work") > 0, "the work was there");
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    assert!(!made_in(&devbox).exists(), "{:?}", mac.lines(old).await);
    assert_eq!(devbox.trees(), Vec::<PathBuf>::new());
    assert!(devbox.db.worktrees().unwrap().is_empty());
    assert!(devbox.db.folders().unwrap().is_empty());
    assert_eq!(mac.agent(old).moved, None);
    // It starts again here, and hears why.
    mac.in_time("its word", || {
        let told = mac.last_sent(mac.holders.last());
        told.contains("isn't signed in there")
    })
    .await;
}

#[cfg(unix)]
#[tokio::test]
async fn code_a_device_lost_on_its_way_goes_again() {
    let remote = an_empty_remote();
    let bare = remote.path().join("app.git");
    let (mut mac, devbox) = work_to_take(&bare).await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m1").await.expect("it's approved");
    let gone = ActionOutcome::Refused {
        reason: "The project's code isn't underway there any more.".into(),
    };
    mac.fakes.peers.lies("write_code", gone);
    mac.in_time("the first try", || mac.asked("write_code") > 0)
        .await;
    mac.fakes.peers.tells_the_truth("write_code");
    mac.now_is(session, old, Activity::Idle).await;
    mac.in_time("the move", || mac.agent(old).moved.is_some())
        .await;
    assert!(mac.asked("expect_code") > 1);
    assert!(made_in(&devbox).exists());

    // One that never takes it ends the move.
    let (mut mac, devbox) = work_to_take(&bare).await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    mac.answer_make(card.id, APPROVE, None).await;
    mac.answer("m1").await.expect("it's approved");
    let never = ActionOutcome::Refused {
        reason: "The disk is broken.".into(),
    };
    mac.fakes.peers.lies("write_code", never);
    mac.in_time("the clean up", || mac.kept_makings().is_empty())
        .await;
    assert_eq!(mac.asked("expect_code"), 3);
    assert_eq!(mac.agent(old).moved, None);
    assert!(!made_in(&devbox).exists());
}

/// An agent on devbox asks to come to the Mac, which knows its project and
/// has no folder of it.
#[cfg(unix)]
#[tokio::test]
async fn work_from_another_device_lands_in_a_checkout_made_for_it_too() {
    use crate::making::tests::{git_that_reads, write_script};

    let remote = a_remote();
    let bare = remote.path().join("app.git");
    let (mut mac, mut devbox) = pair();
    devbox.cloned(&bare).await;
    devbox.works_on_a_branch();
    write_script(&mac.dir.path().join("git"), &git_that_reads(&bare));
    mac.restart().await;
    mac.cli(Some("2.1.0"));
    mac.signed_in();
    mac.keep_settled_trees(false).await;
    for entity in devbox.hub.snapshot().entities {
        if matches!(entity, Entity::Project(_)) {
            mac.keep(entity);
        }
    }
    devbox.fakes.peers.set_home(mac.host.id);
    book(&devbox, &[(&mac, "mac")]);
    book(&mac, &[(&devbox, "devbox")]);
    super::away_moves::meet(&mac, &devbox);

    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let card = mac.move_card().await;
    let question = card
        .away
        .as_ref()
        .expect("an agent elsewhere")
        .question
        .clone();
    assert_eq!(question.id, MAKES);
    let work = ask_of(&question).work.expect("it says what becomes of it");
    assert_eq!((work.commits, work.files), (1, 1));
    let place = work.lands.clone().expect("it lands");
    assert_eq!(place.branch, "fix");
    for words in [
        "Its 1 unpushed commit and 1 changed file go along",
        "What goes along, how much of it and what stays are devbox's word too.",
        "mac takes no more than 1.0 GB",
    ] {
        assert!(question.text.contains(words), "{}", question.text);
    }
    mac.answer_make(card.id, APPROVE, None).await;
    devbox.answer("m1").await.expect("it's approved");
    devbox.now_is(session, old, Activity::Idle).await;
    let before = files(&devbox.folder);
    mac.in_time("the move", || {
        devbox.clock.advance(Duration::from_secs(5));
        devbox.agent(old).moved.is_some()
    })
    .await;
    let tree = PathBuf::from(&place.path);
    assert_eq!(files(&tree), before);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
    let folder = made_in(&mac);
    assert_eq!(git_in(&folder, &["branch", "--show-current"]), "main");
    assert!(!folder.join(".git/maxhq-move").exists(), "it's yours now");
    mac.in_time("the end", || mac.kept_makings().is_empty())
        .await;
    for step in ["look_at_project", "pack_code", "unmake"] {
        assert_eq!(mac.asked(step), 0, "{step}");
    }
}
