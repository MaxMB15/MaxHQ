// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files of an agent that goes back to one of your messages, over a real
//! repository in a temp folder.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use maxhq_protocol::rewind::{
    RewindBy, RewindChange, RewindFile, RewindFileList, RewindFiles, RewindFilesStay, RewindPick,
    RewindUnderWay, RewindUnsavedList, RewindUnsavedWhy, RewoundFiles, RewoundState, MAX_LISTED,
};
use maxhq_protocol::timeline::{FileOp, TurnId};

use super::fork::of;
use super::rewind::{edit, open, plan, read, undo};
use super::*;
use crate::changes::tests::git_in;
use crate::saves::hook::{Hook, Step};
use crate::session::saves::HOLD;

/// The three lists of a plan.
struct Lists {
    back: RewindFileList,
    ask: RewindFileList,
    unsaved: RewindUnsavedList,
}

/// What the files in a list are, as `path change whose`, with a star for
/// one no edit names.
fn shown(list: &RewindFileList) -> Vec<String> {
    let line = |file: &RewindFile| {
        let change = match file.change {
            RewindChange::Change => "change",
            RewindChange::Make => "make",
            RewindChange::Remove => "remove",
        };
        let by = match &file.by {
            RewindBy::Turns => "turns".to_owned(),
            RewindBy::Since => "since".to_owned(),
            RewindBy::Unknown => "unknown".to_owned(),
            RewindBy::Others { agents } => {
                let titles = agents.iter().map(|agent| agent.title.as_deref());
                format!("{:?}", titles.collect::<Vec<_>>())
            }
        };
        let star = if file.edited { "" } else { " *" };
        format!("{} {change} {by}{star}", file.path)
    };
    list.files.iter().map(line).collect()
}

impl Harness {
    /// A turn of the agent, from your message to both of its saves. `work`
    /// is what it does, with the items that show it.
    async fn works(
        &mut self,
        (agent, session): (AgentId, SessionId),
        name: &str,
        work: impl FnOnce(&Self) -> Vec<TimelineItem>,
    ) {
        assert_eq!(self.send(agent, name).await, ActionOutcome::Done);
        self.begins(session, agent, name).await;
        // Its first tool runs a moment after the save before it.
        self.clock.advance(Duration::from_secs(1));
        let items = work(self).into_iter().map(|item| of(name, item));
        let say = Say {
            timeline: items.map(|item| upsert(agent, item)).collect(),
            ..Say::default()
        };
        self.say(session, &say).await;
        self.ends(session, agent).await;
        self.both(agent, name).await;
    }

    /// An edit of the file at `path` in the agent's folder.
    fn edits(&self, agent: AgentId, path: &str, text: &str) -> TimelineItem {
        let full = self.folder.join(path);
        let made = !full.exists();
        self.write(path, text);
        let id = format!("edit {path} {text}");
        let mut item = edit(agent, &id, &full.display().to_string());
        if let ItemBody::FileChange { changes } = &mut item.body
            && made
        {
            changes[0].op = FileOp::Add;
        }
        item
    }

    /// What going back to `turn` does to the files.
    async fn files(&mut self, agent: AgentId, turn: &str) -> RewindFiles {
        let plan = plan(self.act(read(agent, turn)).await);
        plan.files
            .expect("this build says what becomes of the files")
    }

    async fn lists(&mut self, agent: AgentId, turn: &str) -> Lists {
        match self.files(agent, turn).await {
            RewindFiles::Changed {
                back, ask, unsaved, ..
            } => Lists { back, ask, unsaved },
            other => panic!("expected lists, got {other:?}"),
        }
    }

    async fn stay(&mut self, agent: AgentId, turn: &str) -> RewindFilesStay {
        match self.files(agent, turn).await {
            RewindFiles::Stay { why } => why,
            other => panic!("expected them to stay, got {other:?}"),
        }
    }
}

#[tokio::test]
async fn a_plan_tells_the_agents_changes_from_everyone_elses() {
    let mut h = Harness::saving();
    h.write("yours.txt", "yours\n");
    h.write("gone.txt", "gone\n");
    let one = h.start_claude(None).await;
    let agent = one.0;
    h.works(one, "t1", |h| vec![h.edits(agent, "first.txt", "kept\n")])
        .await;
    h.works(one, "t2", |h| {
        fs::remove_file(h.folder.join("gone.txt")).unwrap();
        h.write("made.txt", "by a command\n");
        vec![
            h.edits(agent, "a.txt", "two\n"),
            h.edits(agent, "yours.txt", "two\n"),
            h.edits(agent, "undone.txt", "two\n"),
        ]
    })
    .await;
    h.write("yours.txt", "yours again\n");
    h.works(one, "t3", |h| {
        fs::remove_file(h.folder.join("undone.txt")).unwrap();
        vec![h.edits(agent, "a.txt", "three\n")]
    })
    .await;

    let plan = plan(h.act(read(agent, "t2")).await);
    let files = plan.files.clone();
    let Some(RewindFiles::Changed { back, ask, .. }) = files else {
        panic!("expected lists, got {files:?}");
    };
    assert_eq!(
        shown(&back),
        [
            "a.txt change turns",
            "gone.txt make turns *",
            "made.txt remove turns *",
        ]
    );
    assert_eq!(shown(&ask), ["yours.txt change since"]);
    assert_eq!((back.count, ask.count), (3, 1));
    // Of the edits only the one that stays is left, since the third file
    // came and went.
    let stays: Vec<&str> = (plan.stays.files.items.iter())
        .map(|item| item.text.as_str())
        .collect();
    assert_eq!(
        (plan.stays.files.count, &stays[..]),
        (1, &["yours.txt"][..])
    );

    // Further back, the first turn's file goes as well.
    let lists = h.lists(agent, "t1").await;
    assert!(shown(&lists.back).contains(&"first.txt remove turns".to_owned()));
    assert_eq!(lists.unsaved.count, 0);
}

#[tokio::test]
async fn a_plan_names_the_agent_that_worked_there_too() {
    let mut h = Harness::saving();
    let one = h.start_claude(None).await;
    let two = h.start_claude(None).await;
    let other = h.agent(two.0).title;
    assert_eq!(h.send(two.0, "other").await, ActionOutcome::Done);
    h.begins(two.1, two.0, "other").await;
    h.works(one, "t1", |h| vec![h.edits(one.0, "a.txt", "changed\n")])
        .await;
    let RewindFilesStay::Working { agents } = h.stay(one.0, "t1").await else {
        panic!("the other agent works there");
    };
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0].agent, two.0);

    h.ends(two.1, two.0).await;
    h.both(two.0, "other").await;
    let lists = h.lists(one.0, "t1").await;
    assert_eq!(
        shown(&lists.ask),
        [format!("a.txt change [Some({other:?})]")]
    );
    assert!(lists.back.files.is_empty());
}

#[tokio::test]
async fn a_plan_names_the_edited_files_that_were_never_saved() {
    let mut h = Harness::saving();
    h.write(".gitignore", "*.log\n");
    h.write(".env", "TOKEN=1\n");
    let one = h.start_claude(None).await;
    h.works(one, "t1", |h| {
        vec![
            h.edits(one.0, ".env", "TOKEN=2\n"),
            h.edits(one.0, "run.log", "ran\n"),
            h.edits(one.0, "a.txt", "changed\n"),
        ]
    })
    .await;
    let outcome = h.act(read(one.0, "t1")).await;
    let plan = plan(outcome);
    let Some(RewindFiles::Changed { unsaved, .. }) = &plan.files else {
        panic!("expected lists, got {:?}", plan.files);
    };
    let unsaved: Vec<(&str, RewindUnsavedWhy)> = (unsaved.files.iter())
        .map(|file| (file.path.as_str(), file.why))
        .collect();
    assert_eq!(
        unsaved,
        [
            (".env", RewindUnsavedWhy::Secret),
            ("run.log", RewindUnsavedWhy::Ignored),
        ]
    );
    assert_eq!(plan.stays.files.count, 2, "those two stay");
}

#[tokio::test]
async fn a_thousand_files_are_counted_and_the_first_are_named() {
    let mut h = Harness::saving();
    let one = h.start_claude(None).await;
    h.works(one, "t1", |h| {
        fs::create_dir(h.folder.join("many")).unwrap();
        for n in 0..1_000 {
            h.write(&format!("many/{n:04}.txt"), "x\n");
        }
        Vec::new()
    })
    .await;
    let lists = h.lists(one.0, "t1").await;
    assert_eq!(lists.back.count, 1_000);
    assert_eq!(lists.back.files.len(), MAX_LISTED);
    assert_eq!(lists.back.files[0].path, "many/0000.txt");
    assert_eq!((lists.ask.count, lists.unsaved.count), (0, 0));
}

#[tokio::test]
async fn a_plan_waits_for_the_saves_after_the_last_turn() {
    let mut h = Harness::saving();
    let (agent, session) = h.start_claude(None).await;
    assert_eq!(h.send(agent, "t1").await, ActionOutcome::Done);
    h.begins(session, agent, "t1").await;
    let saves = h.fakes.saves.clone();
    let stalled = saves.stall().await;
    h.write("a.txt", "changed\n");
    h.ends(session, agent).await;
    let key = IdempotencyKey::generate();
    h.phone.send(read(agent, "t1")(key));
    tokio::time::sleep(QUIET).await;
    drop(stalled);
    let plan = plan(h.phone.result(key).await);
    let Some(RewindFiles::Changed { back, ask, .. }) = plan.files else {
        panic!("expected lists, got {:?}", plan.files);
    };
    assert_eq!(shown(&ask), [""; 0]);
    assert_eq!(shown(&back), ["a.txt change turns *"]);
}

#[tokio::test]
async fn a_plan_says_why_no_file_can_go_back() {
    // No checkout.
    let mut h = Harness::new();
    let (agent, session) = h.start_claude(Some("t1")).await;
    h.begins(session, agent, "t1").await;
    h.ends(session, agent).await;
    assert_eq!(h.stay(agent, "t1").await, RewindFilesStay::NoSave);

    // A message from before files were saved.
    let mut h = Harness::saving();
    let one = h.start_claude(None).await;
    h.works(one, "t1", |h| vec![h.edits(one.0, "a.txt", "changed\n")])
        .await;
    h.db.execute("DELETE FROM turn_saves").unwrap();
    assert_eq!(h.stay(one.0, "t1").await, RewindFilesStay::NoSave);

    // The disk was full just before the message.
    h.fakes.saves.leave_free(u64::MAX);
    assert_eq!(h.send(one.0, "t2").await, ActionOutcome::Done);
    h.begins(one.1, one.0, "t2").await;
    h.ends(one.1, one.0).await;
    eventually("why it wasn't saved", || {
        h.saves_of(one.0, "t2")
            .is_some_and(|row| row.problem.is_some())
    })
    .await;
    assert_eq!(h.stay(one.0, "t2").await, RewindFilesStay::DiskFull);
    h.fakes.saves.leave_free(0);

    h.works(one, "t3", |h| vec![h.edits(one.0, "a.txt", "three\n")])
        .await;
    git_in(&h.folder, &["checkout", "-q", "-b", "other"]);
    let RewindFilesStay::Branch { then, now } = h.stay(one.0, "t3").await else {
        panic!("it's on another branch");
    };
    assert_eq!(
        (then.as_deref(), now.as_deref()),
        (Some("main"), Some("other"))
    );
    git_in(&h.folder, &["checkout", "-q", "main"]);
    let merge = h.folder.join(".git").join("MERGE_HEAD");
    fs::write(&merge, git_in(&h.folder, &["rev-parse", "HEAD"])).unwrap();
    let what = RewindUnderWay::Merge;
    assert_eq!(
        h.stay(one.0, "t3").await,
        RewindFilesStay::UnderWay { what }
    );
    fs::remove_file(&merge).unwrap();

    h.fakes.saves.delete_all().unwrap();
    assert_eq!(h.stay(one.0, "t3").await, RewindFilesStay::NoSave);
}

#[tokio::test]
async fn an_agent_in_a_container_keeps_its_files() {
    let mut h = Harness::on(restarts::server());
    h.container(None);
    let (agent, session) = h.start_boxed_claude(None).await;
    h.lived_in_guest(agent, session).await;
    let why = h.stay(agent, "claude:u2").await;
    assert_eq!(why, RewindFilesStay::Container);
}

/// A request that only lacks its key.
type Request = Box<dyn FnOnce(IdempotencyKey) -> ClientMessage>;

/// The step of a change where a test holds `maxd` up.
struct Held {
    /// Says that it's there.
    reached: Arc<AtomicBool>,
    /// Lets it go on, or ends it there as a stop of `maxd` does.
    go: std::sync::mpsc::Sender<bool>,
}

impl Harness {
    /// Holds the `nth` pass of `step` up until the test says.
    fn hold_files(&self, step: Step, nth: usize) -> Held {
        let reached = Arc::new(AtomicBool::new(false));
        let (go, wait) = std::sync::mpsc::channel();
        let (there, wait) = (reached.clone(), std::sync::Mutex::new(wait));
        let count = AtomicUsize::new(0);
        self.fakes.saves.disturb(Hook::new(move |now| {
            if now == step && count.fetch_add(1, Ordering::SeqCst) == nth {
                there.store(true, Ordering::SeqCst);
                let on = wait.lock().unwrap().recv().unwrap_or(false);
                assert!(on, "maxd stops here");
            }
            Ok(())
        }));
        Held { reached, go }
    }

    /// A Claude agent whose second turn edited `a.txt`, made `new.txt` with
    /// a command and deleted `gone.txt`.
    async fn worked(&mut self) -> (AgentId, SessionId) {
        self.write("gone.txt", "gone\n");
        let one = self.start_claude(None).await;
        self.works(one, "t1", |h| vec![h.edits(one.0, "first.txt", "first\n")])
            .await;
        self.works(one, "t2", |h| {
            fs::remove_file(h.folder.join("gone.txt")).unwrap();
            h.write("new.txt", "new\n");
            vec![h.edits(one.0, "a.txt", "changed\n")]
        })
        .await;
        one
    }

    /// Goes back to `turn` with the files a pick of its lists takes.
    async fn back_with(
        &mut self,
        agent: AgentId,
        turn: &str,
        pick: impl FnOnce(&mut RewindPick, &Lists),
    ) -> ActionOutcome {
        let request = self.picks(agent, turn, pick).await;
        self.act(request).await
    }

    async fn picks(
        &mut self,
        agent: AgentId,
        turn: &str,
        pick: impl FnOnce(&mut RewindPick, &Lists),
    ) -> Request {
        let RewindFiles::Changed {
            list,
            back,
            ask,
            unsaved,
        } = self.files(agent, turn).await
        else {
            panic!("no file can go back");
        };
        let mut files = RewindPick {
            list,
            back: true,
            except: Vec::new(),
            also: Vec::new(),
        };
        pick(&mut files, &Lists { back, ask, unsaved });
        let turn = TurnId(turn.to_owned());
        Box::new(move |key| ClientMessage::RewindAgent {
            key,
            agent,
            turn,
            files: Some(files),
        })
    }

    /// What the line where the agent went back last says of its files, with
    /// how many edits it says stayed.
    async fn line(&self, agent: AgentId) -> (RewoundFiles, u32) {
        (self.items(agent).await.iter().rev())
            .find_map(|item| match &item.body {
                ItemBody::Rewind { files, stays, .. } => {
                    Some((*files.clone().expect("files went back"), stays.files))
                }
                _ => None,
            })
            .expect("a line where it went back")
    }

    fn text(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.folder.join(path)).ok()
    }

    /// What's in the files [`Harness::worked`] left, as
    /// `a.txt gone.txt new.txt`.
    fn texts(&self) -> String {
        ["a.txt", "gone.txt", "new.txt"]
            .map(|path| self.text(path).unwrap_or_else(|| "-\n".into()))
            .concat()
            .replace('\n', " ")
            .trim()
            .to_owned()
    }
}

const BEFORE: &str = "one gone -";
const AFTER: &str = "changed - new";

/// What became of the files, for an answer that says.
fn went(outcome: ActionOutcome) -> RewoundFiles {
    match outcome {
        ActionOutcome::WentBack { files } => *files,
        other => panic!("expected files, got {other:?}"),
    }
}

/// The files that stayed, as `path why`.
fn left(files: &RewoundFiles) -> Vec<String> {
    (files.left.files.iter())
        .map(|one| format!("{} {:?}", one.path, one.why))
        .collect()
}

fn everything(_: &mut RewindPick, _: &Lists) {}

#[tokio::test]
async fn an_agent_goes_back_with_its_files() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    assert_eq!(h.texts(), AFTER);
    let files = went(h.back_with(agent, "t2", everything).await);
    assert_eq!((files.state, files.put), (RewoundState::Done, 3));
    assert_eq!(left(&files), [""; 0]);
    assert_eq!(h.texts(), BEFORE);
    assert_eq!(h.text("first.txt").as_deref(), Some("first\n"));
    assert_eq!(h.line(agent).await, (files, 0), "no edit stayed");
    assert!(h.stored(agent).rewinds.left[0].files);

    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert!(sent.contains("The 3 files that changed since are as they were then"));
    h.restart().await;
    assert_eq!(h.line(agent).await.0.put, 3);
}

#[tokio::test]
async fn only_the_files_you_pick_go_back_and_the_agent_hears_which_stayed() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    h.write("a.txt", "yours\n");
    let pick = |pick: &mut RewindPick, lists: &Lists| {
        assert_eq!(shown(&lists.ask), ["a.txt change since"]);
        pick.also = vec![lists.ask.files[0].id];
        let new = lists.back.files.iter().find(|file| file.path == "new.txt");
        pick.except = vec![new.unwrap().id];
    };
    let files = went(h.back_with(agent, "t2", pick).await);
    assert_eq!(files.put, 2);
    assert_eq!(h.texts(), "one gone new");
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert!(
        sent.contains("still have what changed since: new.txt."),
        "{sent}"
    );
}

#[tokio::test]
async fn none_of_the_files_go_back_when_you_pick_none() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let outcome = h.back_with(agent, "t2", |pick, _| pick.back = false).await;
    assert_eq!(went(outcome).put, 0);
    assert_eq!(h.texts(), AFTER);
    assert_eq!(h.line(agent).await.1, 1, "its edit stayed");
    assert!(!h.stored(agent).rewinds.left[0].files);
}

#[tokio::test]
async fn a_file_that_changed_since_the_list_stays_and_the_rest_goes_back() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let request = h.picks(agent, "t2", everything).await;
    h.write("a.txt", "yours\n");
    let files = went(h.act(request).await);
    assert_eq!(left(&files), ["a.txt Changed"]);
    assert_eq!((files.put, h.texts().as_str()), (2, "yours gone -"));
    let (line, edits) = h.line(agent).await;
    assert_eq!((line, edits), (files, 1));
    // The conversation went back all the same.
    assert!(matches!(
        h.items(agent).await.last().unwrap().body,
        ItemBody::Rewind { .. }
    ));
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert!(
        sent.contains("still have what changed since: a.txt."),
        "{sent}"
    );
}

#[tokio::test]
async fn a_refusal_changes_neither_the_files_nor_the_conversation() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let items = h.items(agent).await;
    let refuses = |outcome: &ActionOutcome, words: &str| {
        assert!(reason(outcome).contains(words), "{outcome:?}");
    };

    let old = h.picks(agent, "t2", |pick, _| pick.list = "another".into());
    let old = old.await;
    refuses(&h.act(old).await, "list of files is too old");
    let other = h.picks(agent, "t1", everything).await;
    let other = move |key| match other(key) {
        ClientMessage::RewindAgent {
            key, agent, files, ..
        } => ClientMessage::RewindAgent {
            key,
            agent,
            turn: TurnId("t2".into()),
            files,
        },
        other => other,
    };
    refuses(&h.act(other).await, "list of files is too old");

    let request = h.picks(agent, "t2", everything).await;
    let merge = h.folder.join(".git").join("MERGE_HEAD");
    fs::write(&merge, git_in(&h.folder, &["rev-parse", "HEAD"])).unwrap();
    refuses(&h.act(request).await, "A merge is under way");
    fs::remove_file(&merge).unwrap();

    let request = h.picks(agent, "t2", everything).await;
    h.fakes.saves.leave_free(u64::MAX);
    refuses(&h.act(request).await, "disk is almost full");
    h.fakes.saves.leave_free(0);

    let request = h.picks(agent, "t2", everything).await;
    h.vendors.fail_fork("the copy didn't end at that turn");
    refuses(&h.act(request).await, "didn't end at that turn");

    // The database can't hold which files change.
    let request = h.picks(agent, "t2", everything).await;
    h.db.execute("ALTER TABLE held RENAME TO aside").unwrap();
    refuses(&h.act(request).await, "left everything as it was");
    h.db.execute("ALTER TABLE aside RENAME TO held").unwrap();

    // Another agent works there, and it isn't held up by any of these.
    let request = h.picks(agent, "t2", everything).await;
    let (two, other) = h.start_claude(None).await;
    assert_eq!(h.send(two, "other").await, ActionOutcome::Done);
    h.begins(other, two, "other").await;
    refuses(&h.act(request).await, "works in the same checkout");

    assert_eq!(h.texts(), AFTER);
    assert_eq!(h.items(agent).await, items);
    assert!(h.stored(agent).rewinds.is_empty());
}

#[tokio::test]
async fn another_agents_message_waits_until_the_files_are_back() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let (two, other) = h.start_claude(None).await;
    let request = h.picks(agent, "t2", everything).await;
    let held = h.hold_files(Step::Moved, 1);
    let key = IdempotencyKey::generate();
    h.phone.send(request(key));
    eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;

    let message = h.post(two, "go");
    tokio::time::sleep(QUIET).await;
    // Longer than it waits for a save.
    h.clock.advance(HOLD);
    tokio::time::sleep(QUIET).await;
    assert!(h.sent(other).is_empty(), "it works among the files");
    held.go.send(true).unwrap();
    assert_eq!(went(h.phone.result(key).await).put, 3);
    assert_eq!(h.phone.result(message).await, ActionOutcome::Done);
    assert_eq!(h.sent(other), ["go"]);
    assert_eq!(h.texts(), BEFORE);
}

#[tokio::test]
async fn an_agent_that_starts_there_by_itself_ends_it() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let request = h.picks(agent, "t2", everything).await;
    let held = h.hold_files(Step::Moved, 0);
    let key = IdempotencyKey::generate();
    h.phone.send(request(key));
    eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;
    // A session in your own terminal.
    h.outside("s1", Activity::Busy);
    tokio::time::sleep(QUIET).await;
    held.go.send(true).unwrap();
    let files = went(h.phone.result(key).await);
    assert_eq!((files.state, files.put), (RewoundState::Done, 1));
    assert_eq!(left(&files), ["a.txt Working", "gone.txt Working"]);
    assert_eq!(h.texts(), "changed - -");
}

#[tokio::test]
async fn files_a_stop_left_halfway_are_finished_when_you_say() {
    // It stops in the middle of the first, the second and the last file.
    for nth in 0..3 {
        let mut h = Harness::saving();
        let (agent, _) = h.worked().await;
        let request = h.picks(agent, "t2", everything).await;
        let held = h.hold_files(Step::Moved, nth);
        let key = IdempotencyKey::generate();
        h.phone.send(request(key));
        eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;
        h.stop().await;
        held.go.send(false).unwrap();
        h.fakes.saves.disturb(Hook::default());
        h.boot();
        let halfway = h.texts();

        // The conversation is back, and the line says how far the files are.
        // The file under way is done.
        let put = u32::try_from(nth).unwrap() + 1;
        let looked = |line: &RewoundFiles| line.state != RewoundState::Writing;
        let line = h.says(agent, looked).await;
        assert_eq!((line.put, line.waiting), (put, 3 - put), "{line:?}");
        assert_eq!(h.texts(), halfway, "nothing changes without you");
        // A resend of the request hears the same.
        h.phone.send(ClientMessage::RewindAgent {
            key,
            agent,
            turn: TurnId("t2".into()),
            files: None,
        });
        assert_eq!(went(h.phone.result(key).await), line);
        let finish = |key| ClientMessage::FinishRewind { key, agent };
        if put == 3 {
            // There's nothing left to ask.
            assert_eq!(line.state, RewoundState::Done);
            let refusal = h.act(finish).await;
            assert!(reason(&refusal).contains("nothing to carry on with"));
        } else {
            assert_eq!(line.state, RewoundState::CutShort);
            let files = went(h.act(finish).await);
            assert_eq!((files.state, files.put), (RewoundState::Done, 3));
        }
        assert_eq!(h.texts(), BEFORE);
        assert_eq!(h.line(agent).await.1, 0, "its edit went back");
        assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
        let sent = h.sent(h.holders.last()).pop().unwrap();
        assert!(sent.contains("The 3 files that changed since"), "{sent}");
    }
}

#[tokio::test]
async fn a_message_after_a_stop_leaves_the_files_as_they_are() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let request = h.picks(agent, "t2", everything).await;
    let held = h.hold_files(Step::Moved, 0);
    h.phone.send(request(IdempotencyKey::generate()));
    eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;
    h.stop().await;
    held.go.send(false).unwrap();
    h.fakes.saves.disturb(Hook::default());
    h.boot();
    let halfway = h.texts();
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert!(
        sent.contains("stopped while it put the files back"),
        "{sent}"
    );
    let refusal = h
        .act(|key| ClientMessage::FinishRewind { key, agent })
        .await;
    assert!(matches!(refusal, ActionOutcome::Refused { .. }));
    assert_eq!(h.texts(), halfway);
}

#[tokio::test]
async fn maxd_stops_between_two_files_and_not_within_one() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let request = h.picks(agent, "t2", everything).await;
    let held = h.hold_files(Step::Checked, 1);
    h.phone.send(request(IdempotencyKey::generate()));
    eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;
    h.stop().await;
    held.go.send(true).unwrap();
    h.boot();
    let found = h.looked(agent).await;
    assert_eq!(
        (found.state, found.put, found.waiting),
        (RewoundState::CutShort, 2, 1)
    );
}

#[tokio::test]
async fn going_back_further_takes_the_files_of_both_along() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let files = went(h.back_with(agent, "t2", everything).await);
    assert_eq!(files.put, 3);
    assert_eq!(h.send(agent, "t3").await, ActionOutcome::Done);
    let session = h.holders.last();
    h.begins(session, agent, "t3").await;
    h.clock.advance(Duration::from_secs(1));
    let edit = of("t3", h.edits(agent, "a.txt", "third\n"));
    let say = Say {
        timeline: vec![upsert(agent, edit)],
        ..Say::default()
    };
    h.say(session, &say).await;
    h.ends(session, agent).await;
    h.both(agent, "t3").await;

    // What went back in between counts as the agent's own change.
    let lists = h.lists(agent, "t1").await;
    assert_eq!(
        shown(&lists.back),
        ["a.txt change turns", "first.txt remove turns"]
    );
    assert_eq!(shown(&lists.ask), [""; 0]);
    let files = went(h.back_with(agent, "t1", everything).await);
    assert_eq!(files.put, 2);
    assert_eq!(h.texts(), BEFORE);
    assert_eq!(h.text("first.txt"), None);
}

#[tokio::test]
async fn a_codex_agent_goes_back_with_its_files() {
    let mut h = Harness::saving();
    let one = h.start_codex("thread-1").await;
    let (agent, server) = one;
    h.works(one, "t1", |h| vec![h.edits(agent, "first.txt", "first\n")])
        .await;
    h.works(one, "t2", |h| vec![h.edits(agent, "a.txt", "changed\n")])
        .await;
    let request = h.picks(agent, "t2", everything).await;
    let key = IdempotencyKey::generate();
    h.phone.send(request(key));
    h.logged(&format!("fork thread-1 after t1 {key}")).await;
    assert_eq!(h.text("a.txt").as_deref(), Some("changed\n"), "not yet");
    let copy = Agent {
        vendor_session_id: Some("thread-2".into()),
        ..h.reported(agent, Activity::Idle)
    };
    let say = Say {
        agents: vec![copy],
        results: vec![(key, ActionOutcome::Started { agent })],
        ..Say::default()
    };
    h.say(server, &say).await;
    assert_eq!(went(h.phone.result(key).await).put, 1);
    assert_eq!(h.text("a.txt").as_deref(), Some("one\n"));
    assert_eq!(h.stored(agent).vendor_session, "thread-2");

    // A thread Codex can't copy lets go of the checkout.
    let request = h.picks(agent, "t1", everything).await;
    assert_eq!(went(h.act(request).await).put, 1);
    assert_eq!(h.text("first.txt"), None);
}

impl Harness {
    /// Waits until the line where the agent went back says how far its files
    /// are, after a restart.
    async fn looked(&self, agent: AgentId) -> RewoundFiles {
        let cut_short = |line: &RewoundFiles| line.state == RewoundState::CutShort;
        self.says(agent, cut_short).await
    }

    /// Waits until the line where the agent went back says `what` of its
    /// files.
    async fn says(&self, agent: AgentId, what: impl Fn(&RewoundFiles) -> bool) -> RewoundFiles {
        for _ in 0..500 {
            let line = self.line(agent).await.0;
            if what(&line) {
                return line;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the line never said: {:?}", self.line(agent).await);
    }

    /// Stops `maxd` at the `nth` file that `request` changes, and starts it
    /// again.
    async fn cut_short(&mut self, nth: usize, request: Request) -> IdempotencyKey {
        let held = self.hold_files(Step::Moved, nth);
        let key = IdempotencyKey::generate();
        self.phone.send(request(key));
        eventually("a file changing", || held.reached.load(Ordering::SeqCst)).await;
        self.stop().await;
        held.go.send(false).unwrap();
        self.fakes.saves.disturb(Hook::default());
        self.boot();
        key
    }

    /// The conversation as [`Harness::worked`] left it.
    async fn whole(&self, agent: AgentId) -> bool {
        let items = self.items(agent).await;
        let back = |item: &TimelineItem| matches!(item.body, ItemBody::Rewind { .. });
        let there = |id: &str| items.iter().any(|item| item.id.0 == id);
        there("said-t1") && there("said-t2") && !items.iter().any(back)
    }
}

#[tokio::test]
async fn undoing_brings_the_files_and_the_conversation_back() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    let marker = h.stored(agent).rewinds.left[0].marker.clone();
    assert_eq!(h.texts(), BEFORE);
    let files = went(h.act(undo(agent)).await);
    assert_eq!((files.state, files.put), (RewoundState::Done, 3));
    assert_eq!(h.texts(), AFTER);
    assert!(h.whole(agent).await);
    assert_eq!(h.db.put_back(agent, &marker.0).unwrap(), None);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert_eq!(sent, "Go on", "everything is as the agent left it");

    // It can go back again, and only its own changes are its own.
    let session = h.holders.last();
    h.begins(session, agent, "t3").await;
    h.ends(session, agent).await;
    h.both(agent, "t3").await;
    let lists = h.lists(agent, "t2").await;
    assert_eq!((lists.back.count, lists.ask.count), (3, 0));
}

#[tokio::test]
async fn undoing_after_a_restart_leaves_what_you_edited_and_says_so() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    h.restart().await;
    h.write("a.txt", "yours\n");
    let key = IdempotencyKey::generate();
    h.phone.send(undo(agent)(key));
    let files = went(h.phone.result(key).await);
    assert_eq!((files.put, left(&files)), (2, vec!["a.txt Changed".into()]));
    assert_eq!(h.texts(), "yours - new");
    assert!(h.whole(agent).await);
    h.restart().await;
    h.phone.send(undo(agent)(key));
    assert_eq!(h.phone.result(key).await, ActionOutcome::Done, "once");

    let lists = h.lists(agent, "t2").await;
    assert_eq!(shown(&lists.ask), ["a.txt change since"]);
    assert_eq!(h.send(agent, "Go on").await, ActionOutcome::Done);
    let sent = h.sent(h.holders.last()).pop().unwrap();
    assert!(
        sent.contains("aren't as the conversation left them: a.txt."),
        "{sent}"
    );
    assert!(maxhq_core::handoff::strip(&sent).ends_with("Go on"));
}

#[tokio::test]
async fn an_undo_that_cant_change_files_changes_nothing_and_goes_without_them() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    let (two, other) = h.start_claude(None).await;
    assert_eq!(h.send(two, "other").await, ActionOutcome::Done);
    h.begins(other, two, "other").await;
    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("works in the same checkout"));
    assert!(reason(&refusal).contains("undo without the files"));
    assert_eq!(h.texts(), BEFORE);
    assert!(!h.whole(agent).await);
    h.ends(other, two).await;

    // The saved files went.
    h.db.execute("DELETE FROM turn_saves").unwrap();
    let refusal = h.act(undo(agent)).await;
    assert!(
        reason(&refusal).contains("no longer has the files"),
        "{refusal:?}"
    );
    let outcome = h
        .act(|key| ClientMessage::UndoRewind {
            key,
            agent,
            files: false,
        })
        .await;
    assert_eq!(outcome, ActionOutcome::Done);
    assert_eq!(h.texts(), BEFORE);
    assert!(h.whole(agent).await);
}

#[tokio::test]
async fn files_a_stop_left_halfway_are_taken_back() {
    for nth in 0..3 {
        let mut h = Harness::saving();
        let (agent, _) = h.worked().await;
        let request = h.picks(agent, "t2", everything).await;
        h.cut_short(nth, request).await;
        let files = went(h.act(undo(agent)).await);
        assert_eq!(files.put, 3, "file {nth}");
        assert_eq!(h.texts(), AFTER);
        assert!(h.whole(agent).await);
    }
}

#[tokio::test]
async fn an_undo_a_stop_left_halfway_goes_either_way() {
    for nth in 0..3 {
        for finish in [false, true] {
            let mut h = Harness::saving();
            let (agent, _) = h.worked().await;
            went(h.back_with(agent, "t2", everything).await);
            h.cut_short(nth, Box::new(undo(agent))).await;
            let halfway = h.texts();
            let line = h.looked(agent).await;
            let undone = u32::try_from(nth).unwrap() + 1;
            assert_eq!((line.put, line.waiting), (3 - undone, undone));
            assert!(!h.whole(agent).await, "the conversation comes last");
            assert_eq!(h.texts(), halfway, "nothing changes without you");

            if finish {
                let outcome = h
                    .act(|key| ClientMessage::FinishRewind { key, agent })
                    .await;
                let files = went(outcome);
                assert_eq!((files.state, files.put), (RewoundState::Done, 3));
                assert_eq!(h.texts(), BEFORE);
                assert_eq!(h.line(agent).await, (files, 0));
            } else {
                assert_eq!(went(h.act(undo(agent)).await).put, 3);
                assert_eq!(h.texts(), AFTER);
                assert!(h.whole(agent).await);
            }
        }
    }
}

#[tokio::test]
async fn a_conversation_that_cant_come_back_after_its_files_says_so() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    // The row of files can be written, and the conversation's can't.
    h.db.execute("ALTER TABLE held RENAME TO aside").unwrap();
    let refusal = h.act(undo(agent)).await;
    assert!(
        reason(&refusal).contains("The files are as they were before you went back"),
        "{refusal:?}"
    );
    h.db.execute("ALTER TABLE aside RENAME TO held").unwrap();
    assert_eq!(h.texts(), AFTER);
    let line = h.looked(agent).await;
    assert_eq!((line.put, line.waiting), (0, 3));
    assert_eq!(went(h.act(undo(agent)).await).put, 3);
    assert!(h.whole(agent).await);
}

#[tokio::test]
async fn files_a_stop_left_halfway_whose_saves_went_stay_where_they_are() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    let request = h.picks(agent, "t2", everything).await;
    h.cut_short(0, request).await;
    h.looked(agent).await;
    h.db.execute("DELETE FROM turn_saves").unwrap();
    h.restart().await;
    let halfway = h.texts();
    let unsure = |line: &RewoundFiles| (line.put, line.waiting, line.left.count) == (0, 0, 0);
    let line = h.says(agent, unsure).await;
    assert_eq!(line.state, RewoundState::CutShort);
    let refusal = h
        .act(|key| ClientMessage::FinishRewind { key, agent })
        .await;
    assert!(reason(&refusal).contains("no longer has the files"));
    let undone = h
        .act(|key| ClientMessage::UndoRewind {
            key,
            agent,
            files: false,
        })
        .await;
    assert_eq!(undone, ActionOutcome::Done);
    assert!(h.whole(agent).await);
    assert_eq!(h.texts(), halfway);
}

#[tokio::test]
async fn each_undo_takes_the_files_one_step() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    let files = went(h.back_with(agent, "t1", everything).await);
    assert_eq!(files.put, 1);
    assert_eq!(h.text("first.txt"), None);
    assert_eq!(went(h.act(undo(agent)).await).put, 1);
    assert_eq!(
        (h.text("first.txt").as_deref(), h.texts().as_str()),
        (Some("first\n"), BEFORE)
    );
    assert_eq!(went(h.act(undo(agent)).await).put, 3);
    assert_eq!(h.texts(), AFTER);
    assert!(h.whole(agent).await);
}

#[tokio::test]
async fn opening_what_was_there_leaves_the_files_alone() {
    let mut h = Harness::saving();
    let (agent, _) = h.worked().await;
    went(h.back_with(agent, "t2", everything).await);
    let marker = h.stored(agent).rewinds.left[0].marker.clone();
    assert_eq!(h.send(agent, "Another way").await, ActionOutcome::Done);
    let refusal = h.act(undo(agent)).await;
    assert!(reason(&refusal).contains("can't be undone"));
    let session = h.holders.last();
    h.begins(session, agent, "t3").await;
    h.ends(session, agent).await;
    let opened = h.act(open(agent, &marker)).await;
    assert!(
        matches!(opened, ActionOutcome::Started { .. }),
        "{opened:?}"
    );
    assert_eq!(h.texts(), BEFORE);
}
