// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Worktrees that Claude Code made for sub-agents: only its own record
//! proves that, and they come back with their session.

use maxhq_core::names;

use super::*;

const SESSION: &str = "11111111-2222-4333-8444-555555555555";

/// The ID of the `n`th sub-agent.
fn id(n: u8) -> String {
    format!("a{n:016x}")
}

impl Bench {
    fn subagents(&self) -> PathBuf {
        let projects = self.repo.temp.path().join("claude/projects/-work-app");
        projects.join(SESSION).join("subagents")
    }

    fn record(&self, n: u8) -> PathBuf {
        self.subagents().join(format!("agent-{}.meta.json", id(n)))
    }

    /// A finished worktree that Claude Code made for a sub-agent, whose
    /// session has been quiet for five days.
    fn subagent(&self, n: u8) -> PathBuf {
        let name = format!("agent-{}", id(n));
        let place = self.repo.root.join(".claude/worktrees").join(&name);
        let tree = self.tree_at(&place, &format!("worktree-{name}"));
        commit_in(&tree, &format!("{n}.txt"), "done\n");
        self.merge(&format!("worktree-{name}"));
        rest(&tree);
        self.write_record(n, &tree, true);
        for transcript in self.transcripts(n) {
            fs::write(&transcript, "{}\n").unwrap();
        }
        self.quiet(n, 5);
        tree
    }

    fn write_record(&self, n: u8, tree: &Path, own: bool) {
        fs::create_dir_all(self.subagents()).unwrap();
        let record = serde_json::json!({
            "agentType": "general-purpose",
            "description": format!("Task {n}"),
            "worktreePath": tree,
            "spawnedWithWorktree": own,
            "finished": true,
        });
        fs::write(self.record(n), record.to_string()).unwrap();
    }

    fn transcripts(&self, n: u8) -> [PathBuf; 2] {
        let session = self.subagents().parent().unwrap().to_owned();
        [
            session.with_file_name(format!("{SESSION}.jsonl")),
            self.subagents().join(format!("agent-{}.jsonl", id(n))),
        ]
    }

    /// Has the session and the sub-agent quiet for `days`.
    fn quiet(&self, n: u8, days: u64) {
        let then = SystemTime::now() - Duration::from_secs(days * DAY);
        for transcript in self.transcripts(n) {
            set_modified(&transcript, then).unwrap();
        }
    }

    /// The session as an agent in the main folder that did something at
    /// `last`.
    fn session(&self, activity: Activity, last: Timestamp) {
        self.session_in(&self.repo.root, SESSION, AgentLink::Live, activity, last);
    }

    fn session_in(
        &self,
        folder: &Path,
        session: &str,
        link: AgentLink,
        activity: Activity,
        last: Timestamp,
    ) {
        let hub = &self.clean_up.inner.hub;
        let agent: Agent = serde_json::from_value(serde_json::json!({
            "id": names::agent(Vendor::Claude, session),
            "workspace": hub.locate_folder(folder),
            "vendor": Vendor::Claude,
            "vendor_session_id": session,
            "control": Control::Observed,
            "link": link,
            "title": "The lead",
            "activity": activity,
            "started_at": 1,
            "last_activity_at": last,
        }))
        .unwrap();
        hub.apply([Change::Upsert {
            value: Entity::Agent(agent),
        }]);
    }
}

#[tokio::test]
async fn one_whose_record_names_it_is_certain_and_says_what_it_was_for() {
    let bench = Bench::new();
    let tree = bench.subagent(1);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    assert_eq!(row.title.as_deref(), Some("Task 1"));
    bench.confirm();
    bench.clean_up.by_itself().await;
    bench.clean_up.tell_went().await;
    assert!(!tree.exists());
    // The bell names it by that too, since its folder's name says nothing.
    let words = "Removed 1 finished worktree: Task 1. MaxHQ keeps it whole for 14 days";
    assert!(
        bench.notices()[0].starts_with(words),
        "{:?}",
        bench.notices()
    );
    let [gone] = &bench.removed()[..] else {
        panic!("it wasn't written down");
    };
    assert_eq!(gone.title.as_deref(), Some("Task 1"));
    bench.clean_up.bring_back(&gone.id, false).await.unwrap();
    assert!(tree.join("1.txt").exists());
    // You wanted it back, so it stays from now on.
    assert!(bench.row(&tree).await.kept);
}

#[tokio::test]
async fn without_that_proof_it_waits_for_you() {
    type Change = fn(&Bench, &Path);
    let changes: [(&str, Change); 6] = [
        ("no record", |bench, _| {
            fs::remove_file(bench.record(1)).unwrap();
        }),
        ("another folder", |bench, tree| {
            bench.write_record(1, &tree.with_file_name("other"), true);
        }),
        ("one it was only told to work in", |bench, tree| {
            bench.write_record(1, tree, false);
        }),
        ("a record that doesn't read", |bench, _| {
            fs::write(bench.record(1), "{").unwrap();
        }),
        ("no transcript of its session", |bench, _| {
            fs::remove_file(&bench.transcripts(1)[0]).unwrap();
        }),
        ("two records", |bench, _| {
            let other = bench
                .repo
                .temp
                .path()
                .join("claude/projects/-else/s/subagents");
            fs::create_dir_all(&other).unwrap();
            let name = bench.record(1).file_name().unwrap().to_owned();
            fs::copy(bench.record(1), other.join(name)).unwrap();
        }),
    ];
    for (what, change) in changes {
        let bench = Bench::new();
        let tree = bench.subagent(1);
        change(&bench, &tree);
        let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
        assert_eq!(reasons, [Reason::NotOurs], "{what}");
    }
    // Another name or another place, whatever a record says.
    for (place, n) in [(".claude/worktrees/feature", 1), ("../agent-place", 2)] {
        let bench = Bench::new();
        let known = bench.subagent(n);
        let name = known.file_name().unwrap();
        let path = match n {
            1 => bench.repo.root.join(place),
            _ => bench.repo.root.with_file_name(name),
        };
        let tree = bench.tree_at(&path, "elsewhere");
        rest(&tree);
        bench.write_record(n, &tree, true);
        let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
        assert_eq!(reasons, [Reason::NotOurs], "{place}");
    }
}

#[tokio::test]
async fn its_session_has_to_be_quiet() {
    let bench = Bench::new();
    let tree = bench.subagent(1);
    bench.quiet(1, 1);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::SessionLately]);
    bench.quiet(1, 5);
    // One that still works, or waits for your answer.
    bench.session(Activity::Busy, Timestamp(1));
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::SessionLately]);
    bench.session(Activity::Idle, Timestamp(1));
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    // A time that's still to come says nothing of when it was at work.
    let later = SystemTime::now() + Duration::from_secs(400 * DAY);
    set_modified(&bench.transcripts(1)[0], later).unwrap();
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    set_modified(&bench.transcripts(1)[1], later).unwrap();
    assert_eq!(bench.row(&tree).await.reasons, [Reason::NotOurs]);
}

#[tokio::test]
async fn one_that_couldnt_come_back_by_itself_waits_for_you() {
    let bench = Bench::new();
    let tree = bench.subagent(1);
    // Another session of yours was in it, and ended.
    let ended = AgentLink::Down {
        reason: "exited".into(),
        since: None,
    };
    let idle = Activity::Idle;
    bench.session_in(&tree, "another", ended, idle, Timestamp(1));
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::NotOurs]);

    // MaxHQ hears nothing more of a session you deleted.
    let bench = Bench::new();
    let tree = bench.subagent(1);
    bench.session(Activity::Idle, Timestamp(1));
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    let lead = names::agent(Vendor::Claude, SESSION);
    bench.clean_up.inner.hub.hide_deleted([lead]);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::AgentDeleted]);
}

#[tokio::test]
async fn the_bell_says_once_why_one_cant_come_back() {
    let bench = Bench::new();
    let tree = bench.subagent(1);
    bench.look().await;
    assert_eq!(bench.remove(&tree).await, None);
    let at = Timestamp(Timestamp::now().0 + 1);
    bench.session(Activity::Busy, at);
    // Another repository was put there.
    fs::create_dir_all(tree.join(".git")).unwrap();
    for _ in 0..3 {
        bench.clean_up.put_back_used().await;
    }
    bench.look().await;
    bench.clean_up.put_back_used().await;
    let [line] = &bench.notices()[..] else {
        panic!("{:?}", bench.notices());
    };
    assert!(
        line.contains("The session that made Task 1 goes on"),
        "{line}"
    );
    let waits = bench.removed()[0].waits.clone().unwrap();
    assert!(line.contains(&waits) && waits.contains("Something else is at"));

    // Once that's gone, the next look has it tried again. What a build left
    // there meanwhile is put aside.
    fs::remove_dir(tree.join(".git")).unwrap();
    fs::write(tree.join("built.txt"), "x").unwrap();
    bench.clean_up.put_back_used().await;
    assert!(!tree.join("1.txt").exists());
    bench.look().await;
    bench.clean_up.put_back_used().await;
    assert!(tree.join("1.txt").exists() && !tree.join("built.txt").exists());
    assert!(bench.removed().is_empty() && bench.notices()[1].contains("-left now."));
}

#[tokio::test]
async fn it_comes_back_when_its_session_goes_on() {
    let bench = Bench::new();
    let (one, two) = (bench.subagent(1), bench.subagent(2));
    bench.session(Activity::Idle, Timestamp(1));
    bench.look().await;
    bench.confirm();
    bench.clean_up.by_itself().await;
    assert!(!one.exists() && !two.exists());
    let watch = tokio::spawn(bench.clean_up.clone().put_back_for_sessions());
    // Nothing new of it, such as another look at the same session.
    bench.session(Activity::Idle, Timestamp(2));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!one.exists());
    bench.session(Activity::Busy, Timestamp(Timestamp::now().0 + 1));
    // Every test here shares one turn to move worktrees.
    for _ in 0..3_000 {
        if one.exists() && two.exists() && bench.removed().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    watch.abort();
    assert!(bench.removed().is_empty());
    for (tree, n) in [(&one, 1), (&two, 2)] {
        let branch = format!("worktree-agent-{}", id(n));
        assert_eq!(git_in(tree, &["branch", "--show-current"]), branch);
    }
}
