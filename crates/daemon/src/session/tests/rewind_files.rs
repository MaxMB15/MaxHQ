// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The files of an agent that goes back to one of your messages, over a real
//! repository in a temp folder.

use maxhq_protocol::rewind::{
    RewindBy, RewindChange, RewindFile, RewindFileList, RewindFiles, RewindFilesStay,
    RewindUnderWay, RewindUnsavedList, RewindUnsavedWhy, MAX_LISTED,
};
use maxhq_protocol::timeline::FileOp;

use super::fork::of;
use super::rewind::{edit, plan, read};
use super::*;
use crate::changes::tests::git_in;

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
