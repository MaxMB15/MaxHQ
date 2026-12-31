// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files saved around turns: what a message waits for and for how long,
//! which turn each save belongs to, and whose changes nobody can tell. The
//! repository is a real one, in a temp folder.

use maxhq_protocol::model::ProjectSettings;
use maxhq_protocol::saves::SavedFilesSettings;
use maxhq_protocol::timeline::TurnId;

use super::*;
use crate::changes::tests::git_in;
use crate::saves::{NotSaved, Save, TurnSaves};
use crate::session::saves::HOLD;

fn turn(name: &str) -> TurnId {
    TurnId(name.into())
}

/// Your message that started `turn`.
fn opening(agent: AgentId, name: &str) -> (AgentId, TimelineEvent) {
    let body = ItemBody::UserMessage {
        text: name.into(),
        attachments: Vec::new(),
        refs: Vec::new(),
        delivery: Delivery::Sent,
    };
    let mut item = item(agent, &format!("said-{name}"), ItemStatus::Completed, body);
    item.turn = Some(turn(name));
    upsert(agent, item)
}

impl Harness {
    /// A harness whose folder is a repository with one commit.
    pub(super) fn saving() -> Self {
        let h = Self::new();
        git_in(&h.folder, &["init", "-q", "-b", "main"]);
        h.write("a.txt", "one\n");
        git_in(&h.folder, &["add", "-A"]);
        git_in(&h.folder, &["commit", "-q", "-m", "first"]);
        h
    }

    /// A tool of `turn` that started `secs` seconds after the test did.
    fn tool(&self, agent: AgentId, name: &str, secs: u64) -> (AgentId, TimelineEvent) {
        let mut item = command(
            agent,
            &format!("ran-{name}-{secs}"),
            "make",
            ItemStatus::Running,
        );
        item.turn = Some(turn(name));
        item.started_at = Some(self.epoch.after(Duration::from_secs(secs)));
        upsert(agent, item)
    }

    /// The CLI starts `turn` with your message.
    pub(super) async fn begins(&self, session: SessionId, agent: AgentId, name: &str) {
        let say = Say {
            agents: vec![self.reported(agent, Activity::Busy)],
            timeline: vec![opening(agent, name)],
            turn: Some(true),
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    /// The turn that runs ends.
    pub(super) async fn ends(&self, session: SessionId, agent: AgentId) {
        let say = Say {
            agents: vec![self.reported(agent, Activity::Idle)],
            turn: Some(false),
            ..Say::default()
        };
        self.say(session, &say).await;
    }

    pub(super) fn saves_of(&self, agent: AgentId, name: &str) -> Option<TurnSaves> {
        self.db.turn_saves(agent, &turn(name)).unwrap()
    }

    /// The saves of a turn once both are in.
    pub(super) async fn both(&self, agent: AgentId, name: &str) -> (TurnSaves, Save, Save) {
        let there = || {
            self.saves_of(agent, name)
                .is_some_and(|saves| saves.before.is_some() && saves.after.is_some())
        };
        eventually(&format!("both saves of {name}"), there).await;
        let saves = self.saves_of(agent, name).unwrap();
        let (before, after) = (saves.before.clone(), saves.after.clone());
        (saves, before.unwrap(), after.unwrap())
    }

    /// The files that differ between two saves.
    fn differ(&self, before: &Save, after: &Save) -> Vec<String> {
        let differs = self.fakes.saves.between(before, after).unwrap();
        differs
            .iter()
            .map(|one| one.path.shown().into_owned())
            .collect()
    }

    /// Sends a message without waiting for its outcome.
    pub(super) fn post(&mut self, agent: AgentId, text: &str) -> IdempotencyKey {
        let key = IdempotencyKey::generate();
        self.phone.send(ClientMessage::SendInput {
            key,
            agent,
            input: UserInput {
                text: text.into(),
                attachments: Vec::new(),
                refs: Vec::new(),
            },
            mode: SendMode::Queue,
        });
        key
    }
}

#[tokio::test]
async fn each_turn_has_the_files_from_before_and_after_it() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.write("a.txt", "by the first turn\n");
    h.write("new.txt", "by the first turn\n");
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt", "new.txt"]);
    assert_eq!(before.head.branch.as_deref(), Some("main"));
    assert!(before.head.commit.is_some());
    assert_eq!(saves.others, []);

    // You change a file between the turns, and then the agent goes on.
    h.write("yours.txt", "by you\n");
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    h.write("a.txt", "by the second turn\n");
    h.ends(session, agent).await;
    let (saves, next, last) = h.both(agent, "two").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&after, &next), ["yours.txt"], "between the turns");
    assert_eq!(h.differ(&next, &last), ["a.txt"], "during the second");
}

#[tokio::test]
async fn a_new_codex_agents_first_message_waits_for_the_files_too() {
    let mut h = Harness::saving();
    let (agent, server) = h.start_codex("t1").await;
    h.begins(server, agent, "one").await;
    h.write("a.txt", "changed\n");
    h.ends(server, agent).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt"]);
}

#[tokio::test]
async fn a_message_waits_two_seconds_for_a_slow_save_and_no_longer() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(None).await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    let key = h.post(agent, "go");
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(session).is_empty(), "it waits for the save");
    // The manager takes other requests meanwhile.
    let nobody = AgentId::generate();
    let outcome = h
        .act(|key| ClientMessage::Interrupt { key, agent: nobody })
        .await;
    assert_eq!(outcome, ActionOutcome::UnknownAgent);

    h.clock.advance(HOLD);
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    assert_eq!(h.sent(session), ["go"]);
    h.begins(session, agent, "one").await;
    // The agent runs a tool before the save is in.
    let say = Say {
        timeline: vec![h.tool(agent, "one", 2)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.clock.advance(Duration::from_secs(1));
    drop(stalled);
    let before = || {
        h.saves_of(agent, "one")
            .is_some_and(|saves| saves.before.is_some())
    };
    eventually("the save before", before).await;
    h.ends(session, agent).await;
    let (saves, ..) = h.both(agent, "one").await;
    assert!(saves.late && !saves.tells_whose());
}

#[tokio::test]
async fn a_slow_save_thats_in_before_the_turn_runs_a_tool_is_in_time() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(None).await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    let key = h.post(agent, "go");
    tokio::time::sleep(QUIET).await;
    h.clock.advance(HOLD);
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done);
    h.begins(session, agent, "one").await;
    drop(stalled);
    let before = || {
        h.saves_of(agent, "one")
            .is_some_and(|saves| saves.before.is_some())
    };
    eventually("the save before", before).await;
    h.clock.advance(Duration::from_secs(1));
    let say = Say {
        timeline: vec![h.tool(agent, "one", 3)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt"]);
}

#[tokio::test]
async fn a_message_after_a_slow_save_goes_at_once() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    h.ends(session, agent).await;
    // Only the test's clock says that the save was slow, not how long this
    // computer took for it.
    h.clock.advance(HOLD + Duration::from_secs(1));
    drop(stalled);
    h.both(agent, "one").await;

    let stalled = saves.stall().await;
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    assert_eq!(h.sent(session), ["one", "two"]);
    drop(stalled);
}

#[tokio::test]
async fn messages_keep_their_order_and_a_stop_sends_them_on() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(None).await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    let first = h.post(agent, "first");
    let second = h.post(agent, "second");
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(session).is_empty());
    let outcome = h.act(|key| ClientMessage::Interrupt { key, agent }).await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.phone.result(first).await, ActionOutcome::Done);
    assert_eq!(h.phone.result(second).await, ActionOutcome::Done);
    let asked: Vec<String> = (h.vendors.log().into_iter())
        .filter(|entry| entry.starts_with("send") || entry == "interrupt")
        .collect();
    assert_eq!(asked, ["send first", "send second", "interrupt"]);
    drop(stalled);
}

#[tokio::test]
async fn a_message_held_back_isnt_lost_when_maxd_stops() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(None).await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    h.post(agent, "go");
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(session).is_empty());
    h.stop().await;
    assert_eq!(h.sent(session), ["go"]);
    drop(stalled);
}

#[tokio::test]
async fn a_queued_message_starts_the_next_turn_with_a_save_between() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.write("a.txt", "by the first turn\n");
    // The CLI goes straight on to a message it had queued.
    let say = Say {
        timeline: vec![opening(agent, "two")],
        ..Say::default()
    };
    h.say(session, &say).await;
    let (first, _, between) = h.both(agent, "one").await;
    assert!(first.tells_whose());
    let before = || {
        h.saves_of(agent, "two")
            .is_some_and(|saves| saves.before.is_some())
    };
    eventually("the save before", before).await;
    h.clock.advance(Duration::from_secs(1));
    let say = Say {
        timeline: vec![h.tool(agent, "two", 1)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.write("new.txt", "by the second turn\n");
    h.ends(session, agent).await;
    let (second, before, after) = h.both(agent, "two").await;
    assert!(second.tells_whose());
    assert_eq!(before.id, between.id);
    assert_eq!(h.differ(&before, &after), ["new.txt"]);
    // A late word about the first turn starts none.
    let say = Say {
        timeline: vec![h.tool(agent, "one", 0)],
        ..Say::default()
    };
    h.say(session, &say).await;
    assert_eq!(h.saves_of(agent, "one"), Some(first));
}

#[tokio::test]
async fn a_message_that_steers_a_turn_is_part_of_it() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.write("a.txt", "before the steer\n");
    // Claude gives what comes after it the message's own turn.
    let mut steer = opening(agent, "steer");
    if let TimelineEvent::Upsert { item } = &mut steer.1
        && let ItemBody::UserMessage { delivery, .. } = &mut item.body
    {
        *delivery = Delivery::Steer;
    }
    let say = Say {
        timeline: vec![steer, h.tool(agent, "steer", 4)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.write("new.txt", "after it\n");
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert_eq!(saves.joined, [turn("steer")]);
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt", "new.txt"]);
    assert_eq!(h.saves_of(agent, "steer"), None);
}

#[tokio::test]
async fn a_turn_the_cli_starts_by_itself_is_saved_as_it_shows() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    h.both(agent, "one").await;
    let say = Say {
        agents: vec![h.reported(agent, Activity::Busy)],
        ..Say::default()
    };
    h.say(session, &say).await;
    let say = Say {
        timeline: vec![{
            let mut said = reply(agent, "woke", "It ended.", ItemStatus::Completed);
            said.turn = Some(turn("woke"));
            upsert(agent, said)
        }],
        ..Say::default()
    };
    h.say(session, &say).await;
    let before = || {
        h.saves_of(agent, "woke")
            .is_some_and(|saves| saves.before.is_some())
    };
    eventually("the save before", before).await;
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "woke").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt"]);
}

#[tokio::test]
async fn a_turn_that_goes_on_after_it_ended_cant_tell_whose() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    let (first, ..) = h.both(agent, "one").await;
    assert!(first.tells_whose());
    // The limit it waited for reset.
    h.begins(session, agent, "one").await;
    let say = Say {
        timeline: vec![h.tool(agent, "one", 9)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    let changed = || {
        h.saves_of(agent, "one")
            .is_some_and(|saves| saves.after != first.after)
    };
    eventually("the new save after", changed).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert!(!saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["a.txt"]);
}

#[tokio::test]
async fn agents_that_work_in_one_checkout_are_named_in_each_others_turns() {
    let mut h = Harness::saving();
    let (one, first) = h.start_claude(Some("one")).await;
    h.begins(first, one, "one").await;
    let (two, second) = h.start_claude(Some("two")).await;
    h.begins(second, two, "two").await;
    let named = |agent, name: &'static str, others: Vec<AgentId>| {
        let h = &h;
        async move {
            let there = || {
                let saves = h.saves_of(agent, name);
                saves.is_some_and(|saves| others.iter().all(|one| saves.others.contains(one)))
            };
            eventually("the other agent named", there).await;
        }
    };
    named(one, "one", vec![two]).await;
    named(two, "two", vec![one]).await;
    h.ends(first, one).await;
    let (saves, ..) = h.both(one, "one").await;
    assert!(saves.tells_whose(), "it's the turn's or the other agent's");
    // A session in your own terminal counts as well.
    let theirs = h.outside("s1", Activity::Busy);
    named(two, "two", vec![one, theirs]).await;
    h.ends(second, two).await;
    h.both(two, "two").await;
    // An agent in another checkout doesn't.
    let elsewhere = h.dir.path().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    git_in(&elsewhere, &["init", "-q"]);
    let mut spec = h.spec(Vendor::Claude, Some("three"));
    spec.place = AgentPlace::Folder {
        path: elsewhere.display().to_string(),
    };
    let three = started(h.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let third = h.holders.last();
    eventually("its message", || h.sent(third) == ["three"]).await;
    h.begins(third, three, "three").await;
    h.ends(third, three).await;
    let (saves, ..) = h.both(three, "three").await;
    assert_eq!(saves.others, []);
}

#[tokio::test]
async fn a_restart_during_a_turn_keeps_its_first_save() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    let before = || {
        h.saves_of(agent, "one")
            .is_some_and(|saves| saves.before.is_some())
    };
    eventually("the save before", before).await;
    h.restart().await;
    h.write("a.txt", "changed\n");
    eventually("the agent back", || {
        let back = h.hub.get(&EntityKey::Agent(agent));
        matches!(back, Some(Entity::Agent(agent)) if agent.link == AgentLink::Live)
    })
    .await;
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "one").await;
    assert_eq!(h.differ(&before, &after), ["a.txt"]);
    assert!(saves.unwatched && !saves.tells_whose());
}

#[tokio::test]
async fn a_folder_thats_not_in_a_checkout_has_no_saves_and_waits_once() {
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    h.ends(session, agent).await;
    drop(stalled);
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.saves_of(agent, "one"), None);
    assert_eq!(h.saves_of(agent, "two"), None);
    assert!(!h.dir.path().join(crate::saves::DIR).exists());
}

#[tokio::test]
async fn a_save_that_fails_says_why_and_the_turn_goes_on() {
    let mut h = Harness::saving();
    // Something is in the way of the stores.
    fs::write(h.dir.path().join(crate::saves::DIR), "").unwrap();
    let (agent, session) = h.start_claude(Some("one")).await;
    assert_eq!(h.sent(session), ["one"]);
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    let why = || h.saves_of(agent, "one").and_then(|saves| saves.problem);
    eventually("why nothing was saved", || why().is_some()).await;
    assert!(matches!(why(), Some(NotSaved::Failed { .. })));
    assert!(!h.saves_of(agent, "one").unwrap().tells_whose());
}

#[tokio::test]
async fn a_full_disk_loses_no_message_and_fails_no_turn() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.fakes.saves.leave_free(u64::MAX);
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    let problem = |h: &Harness, name: &str| h.saves_of(agent, name).and_then(|one| one.problem);
    eventually("why it wasn't saved", || {
        problem(&h, "one") == Some(NotSaved::DiskFull)
    })
    .await;
    let first = h.saves_of(agent, "one").unwrap();
    assert!(first.before.is_some() && !first.tells_whose());

    // The database is on the same disk, so nothing can be noted either.
    h.db.execute("ALTER TABLE turn_saves RENAME TO gone")
        .unwrap();
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    assert_eq!(h.activity(agent), Activity::Busy);
    h.ends(session, agent).await;
    assert_eq!(h.sent(session), ["one", "two"]);
    h.db.execute("ALTER TABLE gone RENAME TO turn_saves")
        .unwrap();

    // With room again, the next turn is saved and the first save still reads.
    h.fakes.saves.leave_free(0);
    assert_eq!(h.send(agent, "three").await, ActionOutcome::Done);
    h.begins(session, agent, "three").await;
    h.write("new.txt", "new\n");
    h.ends(session, agent).await;
    let (saves, before, after) = h.both(agent, "three").await;
    assert!(saves.tells_whose());
    assert_eq!(h.differ(&before, &after), ["new.txt"]);
    assert_eq!(h.differ(&first.before.unwrap(), &before), ["a.txt"]);
}

#[tokio::test]
async fn deleting_an_agent_deletes_its_saves() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    h.both(agent, "one").await;
    assert!(h.fakes.saves.space().bytes > 0);
    let outcome = h
        .act(|key| ClientMessage::DeleteAgent {
            key,
            agent,
            worktree: false,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    eventually("the saves gone", || h.fakes.saves.space().bytes == 0).await;
    assert_eq!(h.saves_of(agent, "one"), None);
}

#[tokio::test]
async fn saves_wait_for_your_yes_to_the_repositorys_git_settings() {
    use maxhq_protocol::changes::{ChangesAsk, ChangesOf, ChangesPart, ChangesRead};

    let mut h = Harness::saving();
    git_in(&h.folder, &["config", "include.path", "/path/to/more"]);
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    let why = || h.saves_of(agent, "one").and_then(|saves| saves.problem);
    eventually("why nothing was saved", || {
        why() == Some(NotSaved::NeedsYes)
    })
    .await;

    let ask = |trusted| ChangesAsk {
        of: ChangesOf::Uncommitted,
        part: ChangesPart::Files,
        trusted,
        ignore_space: false,
    };
    let read = h
        .act(|key| ClientMessage::ReadChanges {
            key,
            agent,
            ask: ask(None),
        })
        .await;
    let ActionOutcome::Changes {
        read: ChangesRead::NeedsTrust { token, .. },
    } = read
    else {
        panic!("it didn't ask: {read:?}");
    };
    h.act(|key| ClientMessage::ReadChanges {
        key,
        agent,
        ask: ask(Some(token)),
    })
    .await;
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    h.ends(session, agent).await;
    h.both(agent, "two").await;
}

#[tokio::test]
async fn the_settings_say_whether_how_much_and_for_how_long() {
    let mut h = Harness::saving();
    let set = |saved_files| DeviceSettings {
        saved_files,
        ..hub::default_settings(&device())
    };
    let defaults = SavedFilesSettings::default();
    let keep = |settings| {
        move |key| ClientMessage::SetDeviceSettings {
            key,
            settings: Box::new(settings),
        }
    };
    let off = SavedFilesSettings {
        on: false,
        ..defaults
    };
    assert_eq!(h.act(keep(set(off))).await, ActionOutcome::Done);
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    tokio::time::sleep(QUIET).await;
    assert_eq!(h.saves_of(agent, "one"), None);

    // A checkout past the limit isn't saved until its project's switch is on.
    let small = SavedFilesSettings {
        max_files: 1_000,
        ..defaults
    };
    assert_eq!(h.act(keep(set(small))).await, ActionOutcome::Done);
    for n in 0..1_000 {
        h.write(&format!("{n}.txt"), "");
    }
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    h.ends(session, agent).await;
    let why = |h: &Harness| h.saves_of(agent, "two").and_then(|saves| saves.problem);
    eventually("why it wasn't saved", || {
        why(&h) == Some(NotSaved::TooMany { files: Some(1_001) })
    })
    .await;
    let workspace = h.hub.locate_folder(&h.folder);
    let Some(Entity::Workspace(workspace)) = h.hub.get(&EntityKey::Workspace(workspace)) else {
        panic!("the folder has no workspace");
    };
    h.keep(Entity::ProjectSettings(ProjectSettings {
        project: workspace.project.unwrap(),
        device: h.host.id,
        resume_on_restart: true,
        ignored_ports: Vec::new(),
        git_author: None,
        auto_settle_days: None,
        settle_on_merge: true,
        workflow_env: true,
        memory_soft: None,
        workflow_env_allowed: None,
        worktrees: Default::default(),
        save_large: true,
        routing: None,
        commands: Vec::new(),
        notify: None,
    }));
    assert_eq!(h.send(agent, "three").await, ActionOutcome::Done);
    h.begins(session, agent, "three").await;
    h.ends(session, agent).await;
    h.both(agent, "three").await;

    // Keeping them for less time lets go of what's older at once.
    h.clock.advance(Duration::from_secs(3 * 24 * 60 * 60));
    let short = SavedFilesSettings {
        keep_days: 2,
        ..defaults
    };
    assert_eq!(h.act(keep(set(short))).await, ActionOutcome::Done);
    eventually("the old saves gone", || {
        h.saves_of(agent, "three").is_none() && h.fakes.saves.space().bytes == 0
    })
    .await;
}

#[tokio::test]
async fn everything_saved_can_be_counted_and_deleted() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(Some("one")).await;
    h.begins(session, agent, "one").await;
    h.ends(session, agent).await;
    h.both(agent, "one").await;
    let device = h.host.id;
    let read = h
        .act(|key| ClientMessage::ReadSavedFiles { key, device })
        .await;
    let ActionOutcome::SavedFiles { space } = read else {
        panic!("it wasn't counted: {read:?}");
    };
    assert!(space.bytes > 0);
    assert_eq!((space.agents, space.turns), (1, 1));

    // Only for the device that's named.
    let device = DeviceId::derive("another");
    for outcome in [
        h.act(|key| ClientMessage::ReadSavedFiles { key, device })
            .await,
        h.act(|key| ClientMessage::DeleteSavedFiles { key, device })
            .await,
    ] {
        assert!(
            matches!(outcome, ActionOutcome::Refused { .. }),
            "{outcome:?}"
        );
    }
    assert!(h.saves_of(agent, "one").is_some());
    let device = h.host.id;

    // A turn under way loses the save before it, and the next has both.
    assert_eq!(h.send(agent, "two").await, ActionOutcome::Done);
    h.begins(session, agent, "two").await;
    let deleted = h
        .act(|key| ClientMessage::DeleteSavedFiles { key, device })
        .await;
    assert_eq!(deleted, ActionOutcome::Done);
    assert_eq!(h.fakes.saves.space().bytes, 0);
    assert_eq!(h.saves_of(agent, "one"), None);
    h.ends(session, agent).await;
    let after = || {
        h.saves_of(agent, "two")
            .is_some_and(|saves| saves.after.is_some())
    };
    eventually("the save after", after).await;
    assert!(!h.saves_of(agent, "two").unwrap().tells_whose());
    assert_eq!(h.send(agent, "three").await, ActionOutcome::Done);
    h.begins(session, agent, "three").await;
    h.ends(session, agent).await;
    assert!(h.both(agent, "three").await.0.tells_whose());
}
