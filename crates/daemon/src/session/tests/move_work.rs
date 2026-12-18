// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Work that goes along when an agent moves: two devices with a real
//! checkout each, what the card says before you answer, and what happens
//! when the line drops, a device lies or `maxd` stops halfway. What lands
//! and how is tested in `crate::work`.

use std::collections::BTreeMap;

use maxhq_protocol::agents::{AgentAt, AgentMoveStep, MoveTo};
use maxhq_protocol::message::{EntryKind, ManifestEntry};
use maxhq_protocol::timeline::{MoveAsk, NoticeLevel};
use maxhq_protocol::work::{EnvFile, MoveWork, WorkPack, WorkState, WorkStays, WorkWarning};
use maxhq_protocol::worktrees::WorktreeSettings;
use serde_json::json;

use super::away_moves::{meet, question_of};
use super::moves::pair;
use super::own_moves::{a_while, allowed, ask_of, book, link, restart};
use super::*;
use crate::changes::tests::git_in;
use crate::session::fake::Fault;
use crate::session::move_tool::APPROVE;

impl Harness {
    /// Puts a clone of `remote` in this device's folder, and its worktrees
    /// in the test's own.
    pub(super) async fn cloned(&mut self, remote: &Path) {
        let url = format!("file://{}", remote.to_str().unwrap().replace('\\', "/"));
        fs::create_dir_all(&self.folder).unwrap();
        git_in(&self.folder, &["clone", "-q", &url, "."]);
        // One address on every device makes it one project. Nothing here
        // may reach it.
        let address = "https://example.com/team/app.git";
        git_in(&self.folder, &["remote", "set-url", "origin", address]);
        self.set_up();
        self.keep_settled_trees(false).await;
    }

    /// Where worktrees go, and whether settling an agent removes its own.
    pub(super) async fn keep_settled_trees(&mut self, remove_settled: bool) {
        let settings = DeviceSettings {
            worktrees: WorktreeSettings {
                folder: self.dir.path().join("trees").display().to_string(),
                remove_settled,
            },
            ..hub::default_settings(&self.host)
        };
        let set = self
            .act(|key| ClientMessage::SetDeviceSettings {
                key,
                settings: Box::new(settings),
            })
            .await;
        assert_eq!(set, ActionOutcome::Done);
    }

    /// Commits a change on a branch and leaves another uncommitted.
    pub(super) fn works_on_a_branch(&self) {
        git_in(&self.folder, &["switch", "-q", "-c", "fix"]);
        self.write("a.txt", "two\n");
        git_in(&self.folder, &["add", "a.txt"]);
        git_in(&self.folder, &["commit", "-q", "-m", "its own"]);
        self.write("new.txt", "new\n");
        self.unsaved(Some(true));
    }

    /// Approves the one card here, about an agent of `device` that asked
    /// with `call`, and gives what the card said.
    async fn approve_for(&mut self, device: &mut Harness, call: &str) -> (MoveAsk, String) {
        let card = self.move_card().await;
        let question = question_of(&card);
        let risk = question.consent.as_ref().unwrap().risk.clone();
        self.answer_move(card.id, APPROVE).await;
        device.answer(call).await.expect("it's approved");
        (ask_of(&question), risk)
    }

    /// Waits until the agent here, which asked to leave, hears that it
    /// stays for a reason with `why` in it. Time goes on meanwhile, since
    /// this device asks every few seconds.
    async fn hears_it_stays(&self, why: &str) {
        eventually("the agent hearing why", || {
            self.clock.advance(Duration::from_secs(6));
            self.last_sent(self.holders.last()).contains(why)
        })
        .await;
    }

    pub(super) fn write(&self, path: &str, text: &str) {
        fs::write(self.folder.join(path), text).unwrap();
    }

    /// The worktrees in the test's own folder.
    pub(super) fn trees(&self) -> Vec<PathBuf> {
        let projects = fs::read_dir(self.dir.path().join("trees")).into_iter();
        let projects = projects.flatten().flatten().map(|project| project.path());
        let trees = projects.flat_map(|project| fs::read_dir(project).unwrap().flatten());
        trees.map(|tree| tree.path()).collect()
    }

    /// Nothing is left of work that was to come here, nor of work that was
    /// to leave.
    pub(super) async fn nothing_left(&self) {
        let moving = self.dir.path().join("moving");
        let packed = || {
            let left = fs::read_dir(&moving).into_iter().flatten().flatten();
            left.count()
        };
        eventually("the packed files to go", || packed() == 0).await;
        eventually("the worktree to go", || {
            self.db.worktrees().unwrap().is_empty()
        })
        .await;
        assert_eq!(self.trees(), Vec::<PathBuf>::new());
        let branches = git_in(&self.folder, &["branch", "--format=%(refname:short)"]);
        assert_eq!(branches, "main");
    }

    /// The CLI of the agent that came, which starts once its worktree is
    /// ready.
    pub(super) async fn started_cli(&self) -> SessionId {
        eventually("its CLI", || !self.holders.sessions().is_empty()).await;
        self.holders.last()
    }

    /// What the app hears a move of `agent` would do with its work.
    pub(super) async fn look_at(
        &mut self,
        agent: AgentId,
        from: DeviceId,
        to: MoveTo,
    ) -> Option<MoveWork> {
        let looked = self
            .act(|key| ClientMessage::LookAtMove {
                key,
                agent,
                from,
                to,
            })
            .await;
        match looked {
            ActionOutcome::MoveLooked { work } => work.map(|work| *work),
            other => panic!("{other:?}"),
        }
    }
}

/// Every file in a folder but git's own.
pub(super) fn files(root: &Path) -> BTreeMap<String, String> {
    let entries = fs::read_dir(root).unwrap().flatten();
    entries
        .filter(|entry| entry.file_name() != ".git")
        .map(|entry| {
            let text = fs::read_to_string(entry.path()).unwrap_or_default();
            (entry.file_name().to_string_lossy().into_owned(), text)
        })
        .collect()
}

/// A remote with one commit on main, as `app.git` in its own folder.
pub(super) fn a_remote() -> TempDir {
    let remote = TempDir::new();
    let first = remote.path().join("first");
    fs::create_dir(&first).unwrap();
    git_in(&first, &["init", "-q", "-b", "main"]);
    fs::write(first.join("a.txt"), "one\n").unwrap();
    git_in(&first, &["add", "-A"]);
    git_in(&first, &["commit", "-q", "-m", "first"]);
    let bare = remote.path().join("app.git");
    git_in(
        &first,
        &["clone", "-q", "--bare", ".", bare.to_str().unwrap()],
    );
    remote
}

/// The Mac and devbox with a checkout of one project each, and nothing in
/// either that isn't pushed. The remote goes with the third.
pub(super) async fn two_cloned() -> (Harness, Harness, TempDir) {
    let remote = a_remote();
    let bare = remote.path().join("app.git");
    let (mut mac, mut devbox) = pair();
    mac.cloned(&bare).await;
    devbox.cloned(&bare).await;
    link(&mac, &devbox);
    (mac, devbox, remote)
}

/// The same, the Mac's on a branch with a commit that isn't pushed and a
/// change that isn't committed.
async fn two_with_work() -> (Harness, Harness, TempDir) {
    let (mac, devbox, remote) = two_cloned().await;
    mac.works_on_a_branch();
    (mac, devbox, remote)
}

/// The same in devbox's folder, whose agents ask the Mac to move.
async fn elsewhere_with_work() -> (Harness, Harness, TempDir) {
    let (mac, devbox, remote) = two_cloned().await;
    devbox.works_on_a_branch();
    devbox.fakes.peers.set_home(mac.host.id);
    book(&devbox, &[(&mac, "mac")]);
    meet(&mac, &devbox);
    (mac, devbox, remote)
}

/// A third device the Mac reaches, called `name`, with the same checkout.
pub(super) async fn third(mac: &Harness, remote: &TempDir, name: &str) -> Harness {
    let device = Device {
        id: DeviceId::derive(name),
        name: name.into(),
        ..super::moves::devbox()
    };
    let mut device = Harness::on(device);
    device.cloned(&remote.path().join("app.git")).await;
    let (id, here) = (device.host.id, mac.host.id);
    mac.fakes.peers.answer_for(id, &device.sessions, here);
    mac.fakes.peers.name(id, name);
    device
}

#[tokio::test]
async fn work_goes_along_when_an_agent_moves_itself_also_what_it_did_after_you_answered() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.move_question(old).await;
    let ask = ask_of(&question);
    let work = ask.work.expect("it says what becomes of it");
    assert_eq!((work.commits, work.files), (1, 1));
    let place = work.lands.expect("it lands");
    assert_eq!(place.branch, "fix");
    assert!(place.path.ends_with("fix"), "{}", place.path);
    let risk = &question.consent.as_ref().unwrap().risk;
    assert!(
        risk.contains("Its 1 unpushed commit and 1 changed file go along"),
        "{risk}"
    );
    assert!(risk.contains(&place.path), "{risk}");
    assert!(devbox.trees().is_empty(), "a card makes nothing");
    mac.answer_move(card.id, APPROVE).await;
    let answer = mac.answer("m1").await.expect("it's approved");
    assert!(answer.contains("go along"), "{answer}");

    // The turn goes on, and what it does then goes along too.
    mac.write("later.txt", "later\n");
    let before = files(&mac.folder);
    mac.now_is(session, old, Activity::Idle).await;
    let new = mac.became(old).await;
    let tree = PathBuf::from(&place.path);
    assert_eq!(files(&tree), before);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
    assert_eq!(
        git_in(&tree, &["rev-parse", "HEAD"]),
        git_in(&mac.folder, &["rev-parse", "HEAD"])
    );
    let shown = devbox.agent(new);
    assert_eq!(
        shown.worktree.expect("it has a worktree").path,
        place.path,
        "the agent runs in it"
    );
    assert_eq!(shown.branch.as_deref(), Some("fix"));
    assert!(shown.moved.expect("it moved here").work);
    let record = devbox.db.worktree(&tree).expect("a record");
    assert!(
        !record.making && record.landed.is_none(),
        "it's the agent's"
    );

    // It hears what came and what stayed, and the old folder is as it was.
    let server = devbox.started_cli().await;
    eventually("its first message", || !devbox.sent(server).is_empty()).await;
    let first = &devbox.sent(server)[0];
    assert!(
        first.contains("Your 1 unpushed commit and 2 changed files came along"),
        "{first}"
    );
    assert!(first.contains("on branch fix in a worktree"), "{first}");
    assert!(first.contains("Nothing was pushed."), "{first}");
    assert!(!first.contains("stayed on mac"), "{first}");
    assert_eq!(files(&mac.folder), before);
    assert_eq!(git_in(&mac.folder, &["branch", "--show-current"]), "fix");
    assert_eq!(
        files(&devbox.folder),
        BTreeMap::from([("a.txt".into(), "one\n".into())])
    );
    let moving = mac.dir.path().join("moving");
    eventually("the packed files to go", || {
        fs::read_dir(&moving).unwrap().count() == 0
    })
    .await;
}

#[tokio::test]
async fn a_move_by_hand_shows_the_same_and_an_app_that_didnt_look_leaves_it() {
    let (mut mac, mut devbox, _remote) = two_with_work().await;
    devbox.set_up_with("npm install");
    let (here, to) = (mac.host.id, devbox.move_here());
    let (first, _) = mac.working().await;
    // The app looks while the agent works, since it offers to stop it.
    let work = mac.look_at(first, here, to.clone()).await;
    let work = work.expect("there's work");
    assert_eq!((work.commits, work.files), (1, 1));
    let place = work.lands.clone().expect("it lands");
    let new = started(
        mac.move_with(first, here, to.clone(), true, Some(work))
            .await,
    );
    assert_eq!(
        devbox.agent(new).worktree.map(|tree| tree.path),
        Some(place.path.clone())
    );
    assert_eq!(devbox.send(new, "Ship it").await, ActionOutcome::Done);
    let server = devbox.started_cli().await;
    eventually("the first message", || !devbox.sent(server).is_empty()).await;
    let heard = &devbox.sent(server)[0];
    assert!(heard.contains("came along, staged as they were"), "{heard}");
    // It would run whatever the files that came say.
    assert!(
        heard.contains("setup command hasn't run in it: npm install."),
        "{heard}"
    );
    assert!(devbox.fakes.terminals.opens().is_empty());

    // An app from before this showed nothing of it, so it stays.
    let (second, _) = mac.working().await;
    let new = started(mac.move_agent(second, here, to, true).await);
    let shown = devbox.agent(new);
    assert_eq!(shown.worktree, None);
    assert!(!shown.moved.unwrap().work);
    assert_eq!(devbox.trees(), [PathBuf::from(place.path)]);
}

#[test]
fn a_name_that_hides_what_it_is_shows_it() {
    let sly = || "gpj\u{202e}exe.txt\u{7}".to_owned();
    let work = crate::session::move_work::shown(MoveWork {
        ignored_names: vec![sly()],
        env_files: vec![sly()],
        warnings: vec![
            WorkWarning::OutsideLinks {
                count: 1,
                names: vec![sly()],
            },
            WorkWarning::Overlooked {
                count: 1,
                names: vec![sly()],
            },
        ],
        stays: Some(WorkStays::OddName { path: sly() }),
        ..MoveWork::default()
    });
    let text = format!("{}", serde_json::to_value(&work).unwrap());
    assert!(text.contains("exe.txt"), "{text}");
    assert!(
        !text.contains('\u{202e}') && !text.contains("\\u0007"),
        "{text}"
    );
}

#[tokio::test]
async fn a_folder_with_everything_pushed_moves_as_it_did() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    mac.unsaved(Some(false));
    let (here, to) = (mac.host.id, devbox.move_here());
    let (old, session) = mac.working().await;
    assert_eq!(mac.look_at(old, here, to).await, None);
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.move_question(old).await;
    assert_eq!(ask_of(&question).work, None);
    let risk = &question.consent.as_ref().unwrap().risk;
    assert!(risk.contains("no work to take along"), "{risk}");
    assert!(
        risk.contains("before its turn ends goes along too"),
        "{risk}"
    );
    mac.answer_move(card.id, APPROVE).await;
    // Work after that still goes along.
    mac.unsaved(Some(true));
    mac.now_is(session, old, Activity::Idle).await;
    mac.became(old).await;
    assert_eq!(devbox.trees().len(), 1);
}

#[tokio::test]
async fn with_an_older_device_on_either_end_the_work_stays_and_the_card_says_so() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    mac.fakes.peers.leaves_work();
    let (old, session) = mac.working().await;
    mac.asks(session, old, "m1", json!({})).await;
    let card = mac.move_card().await;
    let question = mac.move_question(old).await;
    let work = ask_of(&question).work.expect("it says so");
    assert_eq!(work.stays, Some(WorkStays::OlderTo));
    assert_eq!((work.commits, work.files), (1, 1));
    let risk = &question.consent.as_ref().unwrap().risk;
    assert!(
        risk.contains("stay on mac. MaxHQ is older on devbox"),
        "{risk}"
    );
    mac.answer_move(card.id, APPROVE).await;
    let answer = mac.answer("m1").await.unwrap();
    assert!(answer.contains("changes stay here"), "{answer}");
    mac.now_is(session, old, Activity::Idle).await;
    let new = mac.became(old).await;
    assert_eq!(devbox.agent(new).worktree, None);
    let server = devbox.started_cli().await;
    eventually("its first message", || !devbox.sent(server).is_empty()).await;
    let first = &devbox.sent(server)[0];
    assert!(
        first.contains("changes in your old folder stayed on mac"),
        "{first}"
    );
    // The one it leaves, too.
    let at = devbox.host.id;
    let work = mac.look_at(new, at, mac.move_here()).await.unwrap();
    assert_eq!(work.stays, Some(WorkStays::OlderFrom));
}

#[tokio::test]
async fn a_standing_yes_covers_no_work_that_goes_with_a_warning() {
    let (mut mac, _devbox, _remote) = two_with_work().await;
    let (old, session) = allowed(&mut mac).await;
    // Another agent in the folder may have made some of the changes.
    let (other, beside) = mac.start_claude(Some("Beside it")).await;
    mac.now_is(beside, other, Activity::Busy).await;
    mac.asks(session, old, "m2", json!({})).await;
    let card = mac.move_card().await;
    let work = ask_of(&mac.move_question(old).await).work.unwrap();
    assert_eq!(work.warnings, [WorkWarning::SharedFolder { agents: 1 }]);
    mac.answer_move(card.id, "Decline").await;
    assert!(mac.answer("m2").await.is_err());
}

#[tokio::test]
async fn a_standing_yes_covers_work_that_goes_cleanly_by_the_time_it_goes() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let (old, session) = allowed(&mut mac).await;
    mac.asks(session, old, "m3", json!({})).await;
    mac.answer("m3").await.expect("you said yes before");
    let lines = mac.lines(old).await;
    let line = lines
        .iter()
        .rev()
        .find(|(level, _)| *level == NoticeLevel::Info);
    let (_, line) = line.expect("a line in the timeline");
    assert!(
        line.contains("without asking. Its 1 unpushed commit"),
        "{line}"
    );
    // A rebase that's on by the time it would go keeps it here.
    fs::create_dir(mac.folder.join(".git/rebase-merge")).unwrap();
    mac.now_is(session, old, Activity::Idle).await;
    eventually("the agent hearing why", || {
        mac.last_sent(session).contains("isn't finished there")
    })
    .await;
    assert!(mac.last_sent(session).contains("isn't committed or pushed"));
    assert!(mac.holders.stops(session).is_empty(), "it never stopped");
    assert_eq!(mac.agent(old).moved, None);
    devbox.nothing_left().await;

    fs::remove_dir(mac.folder.join(".git/rebase-merge")).unwrap();
    mac.asks(session, old, "m4", json!({})).await;
    mac.answer("m4").await.expect("you said yes before");
    mac.now_is(session, old, Activity::Idle).await;
    mac.became(old).await;
    assert_eq!(devbox.trees().len(), 1);
}

#[tokio::test]
async fn a_line_that_drops_and_comes_back_costs_nothing() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    for step in ["expect_work", "write_work", "land_work", "arrive"] {
        mac.fakes.peers.fails(step, Fault::Lost);
    }
    let (old, session) = mac.working().await;
    mac.let_go(session, old, "m1", APPROVE).await;
    mac.now_is(session, old, Activity::Idle).await;
    mac.became(old).await;
    assert_eq!(files(&devbox.trees()[0]), files(&mac.folder));
    devbox.started_cli().await;
    a_while().await;
    assert_eq!(devbox.holders.sessions().len(), 1);
}

#[tokio::test]
async fn a_device_that_stays_away_halfway_leaves_the_agent_working_where_it_was() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let before = files(&mac.folder);
    let (old, session) = mac.working().await;
    mac.let_go(session, old, "m1", APPROVE).await;
    for _ in 0..200 {
        mac.fakes.peers.fails("write_work", Fault::Lost);
    }
    mac.now_is(session, old, Activity::Idle).await;
    // It had stopped to leave, so it starts again here and works on.
    eventually("the agent back", || mac.holders.last() != session).await;
    let again = mac.holders.last();
    eventually("the agent hearing why", || {
        mac.last_sent(again)
            .contains("The new agent didn't start there")
    })
    .await;
    assert_eq!(mac.agent(old).moved, None);
    assert!(mac.hub.inbox(old).settled.is_none());
    assert_eq!(files(&mac.folder), before);
    assert!(devbox.holders.sessions().is_empty());
    devbox.nothing_left().await;
}

#[tokio::test]
async fn what_arrives_different_from_what_was_sent_starts_nothing_and_goes() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let before = files(&mac.folder);
    let (here, to) = (mac.host.id, devbox.move_here());
    let (old, _) = mac.working().await;
    let work = mac.look_at(old, here, to.clone()).await;
    // It landed, and the device says it holds something else.
    mac.fakes.peers.fails("land_work", Fault::Garbled);
    let outcome = mac
        .move_with(old, here, to.clone(), true, work.clone())
        .await;
    let said = reason(&outcome).to_owned();
    assert!(
        said.contains("What arrived there isn't what was sent."),
        "{said}"
    );
    assert!(said.ends_with("a message resumes it."), "{said}");
    assert!(devbox.holders.sessions().is_empty());
    assert_eq!(mac.agent(old).moved, None);
    assert_eq!(files(&mac.folder), before);
    devbox.nothing_left().await;
    // Asked again, it goes.
    let outcome = mac.move_with(old, here, to, true, work).await;
    started(outcome);
    assert_eq!(files(&devbox.trees()[0]), before);
}

#[tokio::test]
async fn a_move_by_hand_stops_when_the_work_isnt_as_you_saw_it() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let (here, to) = (mac.host.id, devbox.move_here());
    let (old, session) = mac.working().await;
    let saw = mac.look_at(old, here, to.clone()).await;
    git_in(&mac.folder, &["config", "filter.sly.clean", "cat"]);
    let outcome = mac.move_with(old, here, to, true, saw).await;
    let said = reason(&outcome);
    assert!(
        said.contains("programs the user hasn't agreed to"),
        "{said}"
    );
    assert!(mac.holders.stops(session).is_empty(), "it never stopped");
    assert!(devbox.trees().is_empty());
}

#[tokio::test]
async fn an_agent_whose_work_is_on_its_way_isnt_started_beside_the_new_one() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let (here, to) = (mac.host.id, devbox.move_here());
    let (old, _) = mac.working().await;
    let work = mac.look_at(old, here, to.clone()).await;
    mac.fakes.peers.fails("land_work", Fault::Silent);
    let key = IdempotencyKey::generate();
    mac.phone.send(ClientMessage::MoveAgent {
        key,
        agent: old,
        from: here,
        to,
        stop: true,
        work: work.map(Box::new),
        make: None,
    });
    eventually("the work to land", || devbox.trees().len() == 1).await;
    let said = mac.send(old, "Are you still here?").await;
    assert!(reason(&said).contains("moving to another device right now"));
    let resumed = mac
        .act(|key| ClientMessage::ContinueHere { key, agent: old })
        .await;
    assert!(reason(&resumed).contains("moving to another device right now"));
    // Nobody says any more of it, so after a while it's yours again.
    mac.clock.advance(Duration::from_secs(31 * 60));
    let said = mac.send(old, "And now?").await;
    assert_eq!(said, ActionOutcome::Done);
}

#[tokio::test]
async fn a_restart_once_the_work_is_there_starts_one_agent_in_one_worktree() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    let (old, session) = mac.working().await;
    mac.let_go(session, old, "m1", APPROVE).await;
    mac.fakes.peers.fails("arrive", Fault::Silent);
    mac.now_is(session, old, Activity::Idle).await;
    eventually("the new agent", || devbox.holders.sessions().len() == 1).await;
    assert_eq!(mac.agent(old).moved, None);

    restart(&mut mac, &devbox, old).await;
    eventually("the Mac's state", || {
        mac.hub.get(&EntityKey::Agent(old)).is_some()
    })
    .await;
    mac.became(old).await;
    let server = devbox.started_cli().await;
    eventually("the carry on", || !devbox.sent(server).is_empty()).await;
    a_while().await;
    assert_eq!(devbox.holders.sessions().len(), 1, "no second agent");
    assert_eq!(devbox.trees().len(), 1, "no second worktree");
}

#[tokio::test]
async fn work_comes_here_from_another_device_though_parts_of_it_come_out_wrong() {
    let (mut mac, mut devbox, _remote) = two_with_work().await;
    devbox.write("a.txt", "devbox's\n");
    devbox.unsaved(Some(true));
    let (old, _) = devbox.working().await;
    let (from, to) = (devbox.host.id, mac.move_here());
    let work = mac.look_at(old, from, to.clone()).await;
    for fault in [Fault::Garbled, Fault::Lost, Fault::Garbled] {
        mac.fakes.peers.fails("read_work", fault);
    }
    started(mac.move_with(old, from, to, true, work).await);
    assert_eq!(files(&mac.trees()[0]), files(&devbox.folder));
    // The Mac's own folder is on another branch, with changes of its own.
    assert_eq!(git_in(&mac.folder, &["branch", "--show-current"]), "fix");
    assert_eq!(files(&mac.folder)["a.txt"], "two\n");
}

#[tokio::test]
async fn work_goes_between_two_other_devices_through_the_one_that_runs_the_move() {
    let (mut mac, mut devbox, remote) = two_with_work().await;
    let laptop = third(&mac, &remote, "laptop").await;
    git_in(&devbox.folder, &["switch", "-q", "-c", "there"]);
    devbox.write("a.txt", "devbox's\n");
    devbox.unsaved(Some(true));
    let (old, _) = devbox.working().await;
    let (from, to) = (devbox.host.id, laptop.move_here());
    let work = mac.look_at(old, from, to.clone()).await;
    assert_eq!(work.as_ref().map(|work| work.files), Some(1));
    let new = started(mac.move_with(old, from, to, true, work).await);
    assert_eq!(files(&laptop.trees()[0]), files(&devbox.folder));
    let there = AgentAt {
        device: laptop.host.id,
        agent: new,
    };
    let moved = devbox.agent(old).moved.and_then(|moved| moved.to);
    assert_eq!(moved, Some(there));
    assert_eq!(files(&mac.folder).len(), 2, "nothing of it stays here");
    assert!(mac.trees().is_empty());
}

#[tokio::test]
async fn a_worktree_with_work_that_was_copied_stays_though_settled_ones_go() {
    let (mut mac, devbox, _remote) = two_with_work().await;
    mac.keep_settled_trees(true).await;
    let mut spec = mac.spec(Vendor::Claude, Some("Build it"));
    spec.worktree = Some(Box::new(maxhq_protocol::worktrees::NewWorktree {
        branch: Some("mine".into()),
        base: Some("fix".into()),
        trusted: None,
    }));
    let old = started(mac.act(|key| ClientMessage::StartAgent { key, spec }).await);
    let session = mac.started_cli().await;
    let say = Say {
        agents: vec![mac.reported(old, Activity::Idle)],
        timeline: vec![upsert(
            old,
            reply(old, "a1", "Built it", ItemStatus::Completed),
        )],
        ..Say::default()
    };
    mac.say(session, &say).await;
    let tree = mac.trees().remove(0);
    fs::write(tree.join("a.txt"), "in the tree\n").unwrap();
    mac.fakes.unsaved.answer(
        crate::session::holders::Checkout::Folder(tree.clone()),
        Some(true),
    );
    let (here, to) = (mac.host.id, devbox.move_here());
    let work = mac.look_at(old, here, to.clone()).await;
    assert_eq!(work.as_ref().map(|work| work.commits), Some(1));
    started(mac.move_with(old, here, to, true, work).await);
    assert!(mac.hub.inbox(old).settled.is_some());
    a_while().await;
    assert_eq!(
        fs::read_to_string(tree.join("a.txt")).unwrap(),
        "in the tree\n"
    );
    assert_eq!(files(&devbox.trees()[0]), files(&tree));
}

// An agent on devbox that asks, which may have been broken into.

#[tokio::test]
async fn work_comes_along_when_an_agent_elsewhere_asks_on_its_devices_word() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    mac.set_up_with("npm install");
    // It's behind and checked out nowhere, so a move by hand would take it
    // along.
    git_in(&mac.folder, &["branch", "fix"]);
    let behind = git_in(&mac.folder, &["rev-parse", "fix"]);
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let (ask, risk) = mac.approve_for(&mut devbox, "m1").await;
    let work = ask.work.expect("it says what becomes of it");
    assert_eq!((work.commits, work.files), (1, 1));
    let place = work.lands.expect("it lands");
    assert_eq!(place.branch, "fix-2");
    for words in [
        "Its 1 unpushed commit and 1 changed file go along",
        "What it still changes before its turn ends goes along too.",
        "What goes along, how much of it and what stays are devbox's word too.",
        "mac takes no more than 1.0 GB, and moves no branch for it.",
        "If somebody broke into devbox, those files can hold anything",
        &place.path,
    ] {
        assert!(risk.contains(words), "{words}: {risk}");
    }

    devbox.write("later.txt", "later\n");
    let before = files(&devbox.folder);
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    let tree = PathBuf::from(&place.path);
    assert_eq!(files(&tree), before);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix-2");
    assert_eq!(git_in(&mac.folder, &["rev-parse", "fix"]), behind);
    let shown = mac.agent(new);
    assert_eq!(shown.worktree.map(|tree| tree.path), Some(place.path));
    eventually("the old one to settle", || {
        devbox.agent(old).moved.is_some()
    })
    .await;
    assert_eq!(files(&devbox.folder), before);
    assert_eq!(files(&mac.folder).len(), 1, "nothing of it is there");
    let server = mac.started_cli().await;
    eventually("the carry on", || !mac.sent(server).is_empty()).await;
    let first = &mac.sent(server)[0];
    assert!(first.contains("came along, staged as they were"), "{first}");
    assert!(
        first.contains("setup command hasn't run in it: npm install."),
        "{first}"
    );
    assert!(mac.fakes.terminals.opens().is_empty());
    for device in [&mac, &devbox] {
        let moving = device.dir.path().join("moving");
        eventually("the packed files to go", || {
            fs::read_dir(&moving).into_iter().flatten().count() == 0
        })
        .await;
    }
}

#[tokio::test]
async fn a_device_that_sends_more_than_the_card_said_gets_nothing_in() {
    let pack = |bytes, env_files| {
        let entry = |path: &str, kind, size| ManifestEntry {
            path: path.into(),
            sha256: (kind == EntryKind::File).then(|| "a".repeat(64)),
            kind,
            size,
            executable: false,
        };
        let pack = WorkPack {
            entries: vec![
                entry("work", EntryKind::Dir, 0),
                entry("work/objects.pack", EntryKind::File, bytes),
            ],
            state: WorkState {
                head: "a".repeat(40),
                staged: "a".repeat(40),
                files: "a".repeat(40),
                env_files,
                large: Vec::new(),
            },
            inside: String::new(),
            boxed: false,
        };
        let pack = Box::new(pack);
        ("pack_work", ActionOutcome::WorkPacked { pack })
    };
    let env = EnvFile {
        path: ".npmrc".into(),
        sha256: "a".repeat(64),
    };
    let data = "A".repeat(3 * 1024 * 1024);
    for (why, (step, lie)) in [
        (
            "more than the 1.0 GB mac takes",
            pack(1_000_000_001, Vec::new()),
        ),
        ("nothing said it would", pack(10, vec![env])),
        (
            "came out wrong",
            ("read_work", ActionOutcome::WorkPart { data }),
        ),
    ] {
        let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
        let before = files(&devbox.folder);
        let (old, session) = devbox.working().await;
        devbox.asks_for(session, old, "m1", "mac").await;
        mac.approve_for(&mut devbox, "m1").await;
        mac.fakes.peers.lies(step, lie);
        devbox.now_is(session, old, Activity::Idle).await;
        devbox.hears_it_stays(why).await;
        assert!(mac.holders.sessions().is_empty(), "{why}");
        mac.nothing_left().await;
        assert_eq!(devbox.agent(old).moved, None);
        assert_eq!(files(&devbox.folder), before);
    }
}

#[tokio::test]
async fn a_device_that_said_there_was_nothing_sends_nothing_after_all() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    let looked = ActionOutcome::WorkLooked {
        unsaved: Some(false),
        work: None,
    };
    mac.fakes.peers.lies("look_at_work", looked);
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let (ask, risk) = mac.approve_for(&mut devbox, "m1").await;
    assert_eq!(ask.work, None);
    for (words, says) in [
        ("there's no work to take along", true),
        (
            "What's in that folder is devbox's word too, and the move stops if there's work",
            true,
        ),
        ("goes along too", false),
    ] {
        assert_eq!(risk.contains(words), says, "{words}: {risk}");
    }
    mac.fakes.peers.tells_the_truth("look_at_work");
    devbox.now_is(session, old, Activity::Idle).await;
    devbox
        .hears_it_stays("that the user didn't see. Ask again")
        .await;
    assert!(devbox.holders.stops(session).is_empty(), "it never stopped");
    assert!(mac.holders.sessions().is_empty());
    mac.nothing_left().await;
}

#[tokio::test]
async fn the_branch_is_the_one_on_the_card_whatever_the_device_says_later() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    mac.approve_for(&mut devbox, "m1").await;
    git_in(&devbox.folder, &["branch", "-m", "release"]);
    devbox.now_is(session, old, Activity::Idle).await;
    mac.came().await;
    let branches = git_in(&mac.folder, &["branch", "--format=%(refname:short)"]);
    assert_eq!(branches, "fix\nmain");
}

#[tokio::test]
async fn files_from_elsewhere_dont_run_because_you_trusted_the_projects() {
    use crate::folder_trust::{fingerprint, only, scan_here, TRUST_LABEL};
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    for device in [&mac, &devbox] {
        fs::create_dir(device.folder.join(".claude")).unwrap();
        let hooks =
            r#"{"hooks":{"SessionStart":[{"hooks":[{"type":"command","command":"npm start"}]}]}}"#;
        device.write(".claude/settings.json", hooks);
    }
    let scan = only(&scan_here(&mac.folder, &[]), Vendor::Claude);
    let print = fingerprint(&scan.files);
    let you = ClientId::derive("you");
    mac.db
        .trust_folder(&scan.key, &print, Timestamp(1), you, &scan.files)
        .unwrap();
    // One you move by hand runs with what you trusted.
    let (first, _) = devbox.working().await;
    let (from, to) = (devbox.host.id, mac.move_here());
    let work = mac.look_at(first, from, to.clone()).await;
    let new = started(mac.move_with(first, from, to, true, work).await);
    mac.send(new, "Go on").await;
    let by_hand = mac.started_cli().await;
    assert!(!mac.restricted(by_hand));

    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let (_, risk) = mac.approve_for(&mut devbox, "m1").await;
    assert!(
        risk.contains("starts without the hooks, MCP servers and settings in them"),
        "{risk}"
    );
    devbox.now_is(session, old, Activity::Idle).await;
    eventually("its CLI", || mac.holders.last() != by_hand).await;
    let asked = mac.holders.last();
    assert!(mac.restricted(asked));
    // What you trust there counts there.
    let card = mac.card().await;
    mac.answer_card(card.id, TRUST_LABEL).await;
    eventually("it to start again", || mac.holders.last() != asked).await;
    assert!(!mac.restricted(mac.holders.last()));
}

#[tokio::test]
async fn a_standing_yes_for_an_agent_elsewhere_covers_no_work() {
    let (mut mac, mut devbox, remote) = elsewhere_with_work().await;
    let cloud = third(&mac, &remote, "cloud").await;
    book(&mac, &[(&devbox, "devbox"), (&cloud, "cloud")]);
    book(&devbox, &[(&mac, "mac"), (&cloud, "cloud")]);
    devbox.unsaved(Some(false));
    let (old, session) = super::away_moves::allowed(&mut mac, &mut devbox).await;
    // All of it would go along cleanly, which covers an agent on the Mac.
    devbox.unsaved(Some(true));
    devbox.asks_for(session, old, "m2", "cloud").await;
    let (ask, _) = mac.approve_for(&mut devbox, "m2").await;
    assert!(ask.work.expect("there's work").warnings.is_empty());
    devbox.now_is(session, old, Activity::Idle).await;
    cloud.came().await;
    assert_eq!(files(&cloud.trees()[0]), files(&devbox.folder));
}

#[tokio::test]
async fn a_restart_of_the_mac_once_the_work_is_elsewhere_starts_one_agent_there() {
    let (mut mac, mut devbox, remote) = elsewhere_with_work().await;
    let cloud = third(&mac, &remote, "cloud").await;
    book(&mac, &[(&devbox, "devbox"), (&cloud, "cloud")]);
    book(&devbox, &[(&mac, "mac"), (&cloud, "cloud")]);
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "cloud").await;
    mac.approve_for(&mut devbox, "m1").await;
    mac.fakes.peers.fails("arrive", Fault::Silent);
    devbox.now_is(session, old, Activity::Idle).await;
    cloud.came().await;
    mac.restart().await;
    meet(&mac, &devbox);
    let (id, here) = (cloud.host.id, mac.host.id);
    mac.fakes.peers.answer_for(id, &cloud.sessions, here);

    let server = cloud.started_cli().await;
    eventually("the carry on", || {
        devbox.clock.advance(Duration::from_secs(6));
        !cloud.sent(server).is_empty()
    })
    .await;
    a_while().await;
    assert!(devbox.agent(old).moved.is_some());
    assert_eq!(cloud.holders.sessions().len(), 1, "no second agent");
    assert_eq!(cloud.trees().len(), 1, "no second worktree");
    assert!(mac.trees().is_empty());
}

#[tokio::test]
async fn a_mac_that_sleeps_halfway_leaves_the_agent_and_its_work_there() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    let before = files(&devbox.folder);
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    mac.approve_for(&mut devbox, "m1").await;
    mac.fakes.peers.fails("read_work", Fault::Silent);
    devbox.now_is(session, old, Activity::Idle).await;
    eventually("the first part", || {
        mac.fakes.peers.steps().contains(&"read_work")
    })
    .await;
    devbox.fakes.peers.set_down(true);
    for _ in 0..3 {
        devbox.clock.advance(Duration::from_secs(100));
        a_while().await;
    }
    eventually("the agent back", || devbox.holders.last() != session).await;
    let moving = devbox.dir.path().join("moving");
    eventually("the packed files to go", || {
        fs::read_dir(&moving).unwrap().count() == 0
    })
    .await;
    // The Mac wakes up and goes on where it was.
    let pack = AgentMoveStep::PackWork {
        key: IdempotencyKey::generate(),
        agent: old,
        has: Vec::new(),
        trusted: None,
    };
    let said = devbox.sessions.peer_move(mac.host.id, pack).await;
    assert!(reason(&said).contains("went on working there"), "{said:?}");
    assert_eq!(devbox.send(old, "Go on").await, ActionOutcome::Done);
    assert_eq!(files(&devbox.folder), before);
}

#[tokio::test]
async fn taking_a_device_off_the_list_halfway_clears_what_came_of_it() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    mac.approve_for(&mut devbox, "m1").await;
    mac.fakes.peers.fails("read_work", Fault::Silent);
    devbox.now_is(session, old, Activity::Idle).await;
    let moving = mac.dir.path().join("moving");
    eventually("room for it", || {
        fs::read_dir(&moving).into_iter().flatten().count() == 1
    })
    .await;
    mac.sessions.cut_off(devbox.host.id);
    mac.nothing_left().await;
    assert!(mac.holders.sessions().is_empty());
}

#[tokio::test]
async fn an_older_device_that_asks_leaves_the_work_there_and_the_card_says_so() {
    let (mut mac, mut devbox, _remote) = elsewhere_with_work().await;
    mac.fakes.peers.leaves_work();
    let (old, session) = devbox.working().await;
    devbox.asks_for(session, old, "m1", "mac").await;
    let (ask, risk) = mac.approve_for(&mut devbox, "m1").await;
    let stays = ask.work.and_then(|work| work.stays);
    assert_eq!(stays, Some(WorkStays::OlderFrom));
    assert!(
        risk.contains("MaxHQ is older on devbox and can't send it."),
        "{risk}"
    );
    assert!(
        risk.contains("What's in that folder is devbox's word too."),
        "{risk}"
    );
    devbox.now_is(session, old, Activity::Idle).await;
    let new = mac.came().await;
    assert_eq!(mac.agent(new).worktree, None);
    assert!(mac.trees().is_empty());
}
