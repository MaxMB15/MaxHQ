// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Clean-ups of real repositories in temporary folders: above all, every
//! case in which a worktree must stay.

use std::fs;
use std::process::{Command, Stdio};
use std::time::SystemTime;

use maxhq_core::pulls::key;
use maxhq_os::fsmode::set_modified;
use maxhq_protocol::agents::Actor;
use maxhq_protocol::clean_up::{
    CleanUpCheck, CleanUpLanded as Landed, CleanUpReason as Reason, CleanUpWorktree,
};
use maxhq_protocol::ids::{AgentId, LeaseId, PermissionId, TestHostId, WorkspaceId};
use maxhq_protocol::leases::{LeaseState, TestKind, TestLease};
use maxhq_protocol::model::{Activity, Agent, AgentLink, Control, Inbox, Settled, Settler, Vendor};
use maxhq_protocol::pulls::{
    ChecksState, LinkSource, Mergeable, PullLink, PullSnapshot, PullState, ReviewState,
};
use maxhq_protocol::state::Change;

mod alone;
mod claude;
mod held;
mod lost;

use super::around::{processes, whole, AgentAt, Checked, Process, Row};
use super::*;
use crate::changes::tests::{git_in, Repo};
use crate::hub::default_settings;
use crate::secrets::testing::hub_for;
use crate::worktrees::Record;

const DAY: u64 = 24 * 60 * 60;

/// A repository that's pushed to a remote and used on this device, with a
/// clean-up for it.
struct Bench {
    repo: Repo,
    clean_up: CleanUp,
}

/// A session manager with no agent anywhere.
struct Free;

impl Folders for Free {
    fn take(&self, _path: &Path) -> BoxFuture<Result<(), String>> {
        Box::pin(async { Ok(()) })
    }

    fn give(&self, _path: &Path) {}
}

impl Bench {
    fn new() -> Self {
        let repo = Repo::new();
        let remote = repo.temp.path().join("remote.git");
        fs::create_dir(&remote).unwrap();
        repo.write(
            ".gitignore",
            ".env*\ntarget/\nnode_modules/\nbuild/\n.claude/\nnotes/\n",
        );
        // Beside these, `target` and `node_modules` are what they say.
        repo.write("Cargo.toml", "[workspace]\n");
        repo.write("package.json", "{}\n");
        repo.commit("ignore");
        repo.git(&[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            remote.to_str().unwrap(),
        ]);
        repo.git(&["remote", "add", "origin", remote.to_str().unwrap()]);
        repo.git(&["push", "-q", "-u", "origin", "main"]);
        let hub = hub_for("devbox");
        hub.first_pass().done();
        hub.locate_folder(&repo.root);
        let db = Db::open_in_memory().unwrap();
        db.hold_in(repo.temp.path().join(hold::DIR));
        let claude = Some(vec![repo.temp.path().join("claude")]);
        let clean_up = CleanUp::listing(hub, db, Arc::new(Free), processes, claude);
        let bench = Self { repo, clean_up };
        bench.set(|_| {});
        bench
    }

    fn set(&self, change: impl FnOnce(&mut CleanUpSettings)) {
        let hub = &self.clean_up.inner.hub;
        let mut settings = default_settings(hub.device());
        change(&mut settings.clean_up);
        hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
    }

    /// A worktree on its own branch that MaxHQ made, with its record.
    fn tree(&self, name: &str) -> PathBuf {
        let trees = self.repo.root.with_file_name("trees");
        let tree = self.tree_at(&trees.join(name), name);
        let record = Record {
            repo: self.repo.root.clone(),
            project: self.repo.root.display().to_string(),
            branch: name.to_owned(),
            trusted: None,
            made_at: Timestamp(1),
            copied: Vec::new(),
            making: false,
            landed: None,
            came: None,
        };
        self.db().put_worktree(&tree, &record).unwrap();
        tree
    }

    /// Has the last look that found something at work in it be days ago.
    fn unused(&self, tree: &Path) {
        let then = Timestamp(Timestamp::now().0 - 5 * DAY * 1_000);
        self.clean_up.inner.rows.used(tree, then);
    }

    /// What the list has first.
    fn first(&self) -> Listed {
        self.clean_up.every(&self.clean_up.repos()).0.remove(0)
    }

    fn tree_at(&self, path: &Path, branch: &str) -> PathBuf {
        let place = path.to_str().unwrap();
        self.repo.git(&[
            "worktree",
            "add",
            "-q",
            "--no-track",
            "-b",
            branch,
            place,
            "origin/main",
        ]);
        path.to_owned()
    }

    /// A worktree whose one commit is in the remote's main branch, and that
    /// nothing touched for days: the kind that may go by itself.
    fn finished(&self, name: &str) -> PathBuf {
        let tree = self.tree(name);
        commit_in(&tree, &format!("{name}.txt"), "done\n");
        self.merge(name);
        rest(&tree);
        tree
    }

    /// Puts a branch into the remote's main branch.
    fn merge(&self, branch: &str) {
        self.repo
            .git(&["merge", "-q", "--no-ff", "--no-edit", branch]);
        self.repo.git(&["push", "-q", "origin", "main"]);
    }

    async fn look(&self) {
        self.clean_up.look().await;
    }

    /// Where the worktree stands after a new look.
    async fn row(&self, tree: &Path) -> CleanUpWorktree {
        self.look().await;
        self.shown(tree).expect("it isn't on the list")
    }

    fn shown(&self, tree: &Path) -> Option<CleanUpWorktree> {
        let mut seen = self.clean_up.seen();
        row_of(&mut seen, tree).map(|found| found.row.clone())
    }

    /// Asks to remove the worktree as the list shows it, and gives why it
    /// stayed, or nothing when it went.
    async fn remove(&self, tree: &Path) -> Option<String> {
        let shown = self.shown(tree);
        let pick = CleanUpPick {
            path: tree.display().to_string(),
            commit: shown
                .as_ref()
                .map_or("none".into(), |row| row.commit.clone()),
            reasons: shown.map_or(Vec::new(), |row| row.reasons),
        };
        self.clean_up.remove_picked(vec![pick]).await;
        let seen = self.clean_up.seen();
        assert_eq!(seen.stayed.is_empty(), !tree.exists());
        seen.stayed.first().map(|one| one.reason.clone())
    }

    /// The same repository with its processes listed by `list`.
    fn listing(self, list: Lister) -> Self {
        self.with(Arc::new(Free), list)
    }

    /// The same with `folders` saying where agents may start.
    fn with(self, folders: Arc<dyn Folders>, list: Lister) -> Self {
        let clean_up = {
            let inner = &self.clean_up.inner;
            let (hub, db) = (inner.hub.clone(), inner.rows.0.clone());
            CleanUp::listing(hub, db, folders, list, inner.claude.clone())
        };
        Self {
            repo: self.repo,
            clean_up,
        }
    }

    fn db(&self) -> &Db {
        &self.clean_up.inner.rows.0
    }

    /// Checks that nothing of the worktree goes while a check couldn't look,
    /// and gives what the list says.
    async fn unsure(&self, tree: &Path, standing: CleanUpStanding) -> Vec<Reason> {
        build_in(tree);
        rested(tree, 30);
        let row = self.row(tree).await;
        assert_eq!(row.standing, standing, "{:?}", row.reasons);
        assert!(!row.clear_builds || standing == CleanUpStanding::LookFirst);
        self.confirm();
        self.clean_up.by_itself().await;
        assert!(self.remove(tree).await.is_some());
        assert!(tree.join(".git").exists() && tree.join("target/debug/app").exists());
        assert!(self.removed().is_empty());
        row.reasons
    }

    /// Checks that the worktree stays: where it stands after a look, when
    /// you ask for it to go, and when what's certain goes by itself.
    async fn stays(&self, tree: &Path, standing: CleanUpStanding) -> Vec<Reason> {
        let row = self.row(tree).await;
        assert_eq!(row.standing, standing, "{:?} {:?}", row.landed, row.reasons);
        self.confirm();
        self.clean_up.by_itself().await;
        assert!(tree.exists(), "it went by itself");
        if standing != CleanUpStanding::Suggested {
            assert!(self.remove(tree).await.is_some());
            assert!(tree.join(".git").exists());
        }
        assert!(self.removed().is_empty());
        row.reasons
    }

    fn confirm(&self) {
        let mut state = self.clean_up.inner.rows.state();
        state.confirmed_at = Some(Timestamp::now());
        self.clean_up.inner.rows.set_state(state).unwrap();
    }

    fn removed(&self) -> Vec<CleanedUp> {
        self.clean_up.inner.rows.removed(Timestamp::now()).unwrap()
    }

    /// What the bell says, oldest first.
    fn notices(&self) -> Vec<String> {
        let db = self.db().lock();
        let mut query = db
            .prepare("SELECT json_extract(record, '$.summary') FROM notices ORDER BY id")
            .unwrap();
        let rows = query.query_map([], |row| row.get(0)).unwrap();
        rows.map(Result::unwrap).collect()
    }

    fn has_branch(&self, name: &str) -> bool {
        !self.repo.git(&["branch", "--list", name]).is_empty()
    }
}

fn commit_in(tree: &Path, file: &str, text: &str) {
    fs::write(tree.join(file), text).unwrap();
    git_in(tree, &["add", "-A"]);
    git_in(tree, &["commit", "-q", "-m", file]);
}

/// Makes the worktree look untouched and unused for five days.
fn rest(tree: &Path) {
    rested(tree, 5);
}

fn rested(tree: &Path, days: u64) {
    let then = SystemTime::now() - Duration::from_secs(days * DAY);
    let git = PathBuf::from(git_in(tree, &["rev-parse", "--absolute-git-dir"]));
    for place in ["HEAD", "index", "logs/HEAD", "ORIG_HEAD"].map(|name| git.join(name)) {
        if place.exists() {
            set_modified(&place, then).unwrap();
        }
    }
    set_modified(tree, then).unwrap();
    let mut left = vec![tree.to_owned()];
    while let Some(dir) = left.pop() {
        // Some tests leave what can't be read.
        for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
            let kind = entry.file_type().unwrap();
            if kind.is_dir() {
                left.push(entry.path());
            }
            if !kind.is_symlink() {
                let _ = set_modified(&entry.path(), then);
            }
        }
    }
}

/// A package, as an install leaves it. Git doesn't list an empty folder.
fn package_in(tree: &Path) {
    fs::create_dir_all(tree.join("node_modules/pkg")).unwrap();
    fs::write(tree.join("node_modules/pkg/index.js"), "").unwrap();
}

/// A folder with cargo's marks, as a build leaves it.
fn build_in(tree: &Path) {
    fs::create_dir_all(tree.join("target/debug/.fingerprint")).unwrap();
    fs::write(tree.join("target/debug/app.d"), "app: src/main.rs").unwrap();
    fs::write(tree.join("target/debug/.cargo-lock"), "").unwrap();
    fs::write(tree.join("target/debug/app"), [0; 4096]).unwrap();
    let tag = "Signature: 8a477f597d28d172789f06886806bc55\n";
    fs::write(tree.join("target/CACHEDIR.TAG"), tag).unwrap();
}

#[tokio::test]
async fn what_is_certain_goes_by_itself_once_the_list_was_confirmed() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    build_in(&tree);
    rest(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    let into = "origin/main".to_owned();
    assert_eq!(row.landed, Some(Landed::Merged { into }));

    bench.clean_up.by_itself().await;
    assert!(tree.exists(), "nobody confirmed the list yet");
    bench.confirm();
    bench.set(|settings| settings.mode = CleanUpMode::Suggest);
    bench.clean_up.by_itself().await;
    assert!(tree.exists(), "it only suggests");
    bench.set(|settings| settings.mode = CleanUpMode::Automatic);
    bench.clean_up.by_itself().await;
    assert!(!tree.exists());

    // Its branch stays, and so does a note of where it was.
    assert!(bench.has_branch("fix"));
    let [gone] = &bench.removed()[..] else {
        panic!("it wasn't written down");
    };
    assert!(gone.by_itself);
    // As paths, since Windows takes either slash.
    assert_eq!(gone.path.as_deref().map(Path::new), Some(&*tree));
    assert_eq!(gone.commit, row.commit);
    assert!(bench.shown(&tree).is_none());
}

#[tokio::test]
async fn a_removed_worktree_comes_back_on_its_branch() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let commit = bench.row(&tree).await.commit;
    assert_eq!(bench.remove(&tree).await, None);
    // Even when someone deleted its branch since.
    bench.repo.git(&["branch", "-D", "fix"]);
    let id = bench.removed()[0].id.clone();
    bench.clean_up.bring_back(&id, false).await.unwrap();
    assert_eq!(git_in(&tree, &["rev-parse", "HEAD"]), commit);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
    assert!(tree.join("fix.txt").exists());
    assert!(bench.removed().is_empty());
    assert!(bench.clean_up.bring_back(&id, false).await.is_err());
}

#[tokio::test]
async fn a_worktree_with_files_that_arent_committed_stays() {
    let bench = Bench::new();
    let edited = bench.finished("edited");
    fs::write(edited.join("edited.txt"), "more\n").unwrap();
    let new = bench.finished("new");
    fs::write(new.join("new-file.txt"), "new\n").unwrap();
    let staged = bench.finished("staged");
    fs::write(staged.join("staged-file.txt"), "new\n").unwrap();
    git_in(&staged, &["add", "-A"]);
    let deleted = bench.finished("deleted");
    fs::remove_file(deleted.join("a.txt")).unwrap();
    for tree in [edited, new, staged, deleted] {
        rest(&tree);
        let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
        assert_eq!(
            reasons[0],
            Reason::Changed { files: 1 },
            "{}",
            tree.display()
        );
    }
}

#[tokio::test]
async fn a_change_git_was_told_not_to_see_counts() {
    let bench = Bench::new();
    for (name, flag) in [
        ("assumed", "--assume-unchanged"),
        ("skipped", "--skip-worktree"),
    ] {
        let tree = bench.finished(name);
        git_in(&tree, &["update-index", flag, "a.txt"]);
        fs::write(tree.join("a.txt"), "mine\n").unwrap();
        assert_eq!(git_in(&tree, &["status", "--porcelain"]), "");
        rest(&tree);
        let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
        assert_eq!(reasons, [Reason::Hidden { files: 1 }], "{name}");
    }
}

#[tokio::test]
async fn commits_the_main_branch_doesnt_have_keep_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    commit_in(&tree, "after.txt", "after the merge\n");
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NotMerged { commits: 1 }]);

    // Merged here and not pushed isn't merged.
    let local = bench.tree("local");
    commit_in(&local, "local.txt", "local\n");
    bench.repo.git(&["merge", "-q", "--no-edit", "local"]);
    rest(&local);
    let reasons = bench.stays(&local, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NotMerged { commits: 1 }]);
}

#[tokio::test]
async fn commits_on_no_branch_keep_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "loose.txt", "loose\n");
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert!(
        reasons.contains(&Reason::NoBranch { commits: 1 }),
        "{reasons:?}"
    );
}

#[tokio::test]
async fn an_unfinished_merge_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let git = PathBuf::from(git_in(&tree, &["rev-parse", "--absolute-git-dir"]));
    fs::write(
        git.join("MERGE_HEAD"),
        git_in(&tree, &["rev-parse", "HEAD"]),
    )
    .unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::UnderWay]);
}

#[tokio::test]
async fn one_that_changed_lately_stays() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    rested(&tree, 2);
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    assert_eq!(reasons, [Reason::Recent]);
    // The days are yours to say.
    bench.set(|settings| settings.after_days = 1);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
}

#[tokio::test]
async fn a_fresh_one_stays_though_all_it_has_is_merged() {
    // It has no commits of its own, and an agent may be about to start.
    let bench = Bench::new();
    let fresh = bench.tree("fresh");
    assert_eq!(
        bench.stays(&fresh, CleanUpStanding::InUse).await,
        [Reason::Recent]
    );
    rest(&fresh);
    let row = bench.row(&fresh).await;
    let into = "origin/main".to_owned();
    assert_eq!(row.landed, Some(Landed::Nothing { into }));
}

#[cfg(unix)]
#[tokio::test]
async fn a_process_in_it_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    let mut sleeper = Command::new("sleep")
        .arg("60")
        .current_dir(&tree)
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    // It started after the look, so only the look right before sees it.
    let stayed = bench.remove(&tree).await;
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    sleeper.kill().unwrap();
    sleeper.wait().unwrap();
    assert!(stayed.is_some());
    assert!(
        matches!(&reasons[..], [Reason::Process { pid, .. }] if *pid == sleeper.id()),
        "{reasons:?}"
    );
    bench.unused(&tree);
    assert_eq!(bench.remove(&tree).await, None);
}

#[tokio::test]
async fn an_agent_in_it_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let one = bench.first();
    let said = bench.clean_up.said().unwrap();
    let at = |folder: &Path, active| Around {
        agents: Ok(vec![AgentAt {
            id: Some(AgentId::derive("worker")),
            title: "Fix it".into(),
            folder: folder.to_owned(),
            active,
            held: true,
        }]),
        ..bench.clean_up.around()
    };
    let stands = |around: &Around| {
        look::look(&one, around, &said, Timestamp::now())
            .row
            .standing
    };
    assert_eq!(stands(&at(&tree, true)), CleanUpStanding::InUse);
    assert_eq!(
        stands(&at(&tree.join("apps/web"), true)),
        CleanUpStanding::InUse
    );
    assert_eq!(stands(&at(&tree, false)), CleanUpStanding::Certain);
    assert_eq!(
        stands(&at(&bench.repo.root, true)),
        CleanUpStanding::Certain
    );
}

#[tokio::test]
async fn a_lock_keeps_it_unless_who_took_it_is_gone() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let place = tree.to_str().unwrap();
    let mine = format!("claude agent fix (pid {} start now)", std::process::id());
    for reason in ["", "on the travel drive", &mine] {
        bench
            .repo
            .git(&["worktree", "lock", "--reason", reason, place]);
        rest(&tree);
        let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
        let reason = reason.to_owned();
        assert_eq!(reasons, [Reason::Locked { reason }]);
        bench.repo.git(&["worktree", "unlock", place]);
    }
    // A process that ended can't come back for it, but it's still yours to
    // say.
    let mut gone = Command::new("git")
        .arg("--version")
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    gone.wait().unwrap();
    let left = format!("claude agent fix (pid {} start then)", gone.id());
    bench
        .repo
        .git(&["worktree", "lock", "--reason", &left, place]);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::LockLeft { reason: left }]);
    assert_eq!(bench.remove(&tree).await, None);
}

#[tokio::test]
async fn ignored_files_nobody_else_has_are_named_and_never_go_by_themselves() {
    let bench = Bench::new();
    bench.repo.write(".env", "KEY=1\n");
    let tree = bench.finished("fix");
    // The same as the main checkout's, and what tools make again.
    fs::write(tree.join(".env"), "KEY=1\n").unwrap();
    package_in(&tree);
    build_in(&tree);
    rest(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);

    fs::write(tree.join(".env"), "KEY=2\n").unwrap();
    fs::write(tree.join(".env.local"), "MINE=1\n").unwrap();
    fs::create_dir_all(tree.join("target/notes")).unwrap();
    fs::write(tree.join("target/notes/plan.md"), "a plan\n").unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    let names = [".env", ".env.local", "target/notes/plan.md"]
        .map(str::to_owned)
        .to_vec();
    assert_eq!(reasons, [Reason::IgnoredFiles { names, more: 0 }]);
    // Clearing its build folders leaves them all.
    bench.clean_up.clear(&tree).await.unwrap();
    assert!(!tree.join("target/debug/app").exists() && !tree.join("node_modules").exists());
    assert!(tree.join("target/notes/plan.md").exists() && tree.join(".env.local").exists());
}

#[tokio::test]
async fn a_repository_or_worktree_inside_it_keeps_it() {
    let bench = Bench::new();
    for (name, inside) in [("notes", "notes/clone"), ("build", "build/tools/clone")] {
        let tree = bench.finished(name);
        let clone = tree.join(inside);
        fs::create_dir_all(&clone).unwrap();
        git_in(&clone, &["init", "-q"]);
        rest(&tree);
        let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
        let names = vec![format!("{inside}/")];
        assert_eq!(reasons, [Reason::Holds { names }]);
    }
    let outer = bench.finished("outer");
    let inner = bench.tree_at(&outer.join("node_modules/inner"), "inner");
    rest(&outer);
    let reasons = bench.stays(&outer, CleanUpStanding::LookFirst).await;
    let names = vec!["node_modules/inner/".to_owned()];
    assert_eq!(reasons, [Reason::Holds { names }]);
    // Nor does it go as part of a build folder.
    bench.clean_up.clear(&outer).await.unwrap();
    assert!(inner.join("a.txt").exists());
}

#[tokio::test]
async fn a_repository_whose_settings_name_a_program_is_left_alone() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let ran = bench.repo.temp.path().join("ran");
    let program = format!("touch '{}'; cat", ran.display());
    bench.repo.git(&["config", "filter.x.clean", &program]);
    fs::write(bench.repo.root.join(".git/info/attributes"), "* filter=x\n").unwrap();
    set_modified(&tree.join("a.txt"), SystemTime::now()).unwrap();
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert!(
        matches!(&reasons[..], [Reason::Unknown { .. }]),
        "{reasons:?}"
    );
    assert!(!ran.exists(), "the filter ran");
}

#[tokio::test]
async fn a_merge_driver_never_runs_and_never_makes_it_look_merged() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "a.txt", "mine\n");
    bench.repo.write("a.txt", "theirs\n");
    bench.repo.commit("theirs");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let ran = bench.repo.temp.path().join("ran");
    let driver = format!("touch '{}'", ran.display());
    bench.repo.git(&["config", "merge.keep.driver", &driver]);
    fs::write(
        bench.repo.root.join(".git/info/attributes"),
        "a.txt merge=keep\n",
    )
    .unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NotMerged { commits: 1 }]);
    assert!(!ran.exists(), "the driver ran");
}

#[tokio::test]
async fn one_maxhq_didnt_make_waits_for_you() {
    // Where a CLI makes them, and anywhere else.
    for (place, name) in [
        ("mine", "mine"),
        ("repo/.claude/worktrees/agent-1", "agent-1"),
    ] {
        let bench = Bench::new();
        let tree = bench.tree_at(&bench.repo.root.with_file_name(place), name);
        build_in(&tree);
        rest(&tree);
        let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
        assert_eq!(reasons, [Reason::NotOurs]);
        // Not even its build folders go unasked.
        assert!(tree.join("target/debug/app").exists());
        assert_eq!(bench.remove(&tree).await, None);
    }
}

#[tokio::test]
async fn squashed_work_waits_for_you_and_work_that_went_on_elsewhere_stays() {
    let bench = Bench::new();
    let squashed = bench.tree("squashed");
    commit_in(&squashed, "one.txt", "one\n");
    commit_in(&squashed, "one.txt", "one\ntwo\n");
    bench.repo.git(&["merge", "-q", "--squash", "squashed"]);
    bench.repo.git(&["commit", "-q", "-m", "squashed"]);
    // The main branch went on in the same file, so a merge would conflict.
    bench.repo.write("one.txt", "one\nthree\n");
    bench.repo.commit("on");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    rest(&squashed);
    assert_eq!(bench.stays(&squashed, CleanUpStanding::Suggested).await, []);
    let into = "origin/main".to_owned();
    assert_eq!(
        bench.shown(&squashed).unwrap().landed,
        Some(Landed::Same { into })
    );

    let first = bench.tree("first");
    commit_in(&first, "first.txt", "first\n");
    git_in(&first, &["push", "-q", "origin", "first"]);
    rest(&first);
    // Its own branch on the remote isn't another one.
    let reasons = bench.stays(&first, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NotMerged { commits: 1 }]);
    git_in(&first, &["push", "-q", "origin", "first:second"]);
    git_in(&first, &["fetch", "-q", "origin"]);
    rest(&first);
    assert_eq!(bench.stays(&first, CleanUpStanding::LookFirst).await, []);
    let by = "origin/second".to_owned();
    assert_eq!(
        bench.shown(&first).unwrap().landed,
        Some(Landed::Carried { by })
    );
}

#[tokio::test]
async fn a_pull_request_that_isnt_merged_waits_for_you() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.repo.git(&[
        "remote",
        "set-url",
        "origin",
        "https://github.com/Acme/App.git",
    ]);
    let one = bench.first();
    let said = bench.clean_up.said().unwrap();
    let commit = git_in(&tree, &["rev-parse", "HEAD"]);
    let pull = |state, head_sha: &str| PullLink {
        key: key("acme/app", 7),
        source: LinkSource::Branch,
        at: Timestamp(1),
        snapshot: Some(PullSnapshot {
            title: "Fix".into(),
            state,
            draft: false,
            author: "robin".into(),
            head: "fix".into(),
            base: "main".into(),
            head_sha: head_sha.into(),
            checks: ChecksState::None,
            mergeable: Mergeable::Unknown,
            review: ReviewState::None,
            additions: 1,
            deletions: 0,
            updated_at: Timestamp(1),
            merged_at: None,
            url: None,
        }),
        watch: None,
    };
    let look = |pull: PullLink| {
        let around = Around {
            pulls: vec![pull],
            ..bench.clean_up.around()
        };
        look::look(&one, &around, &said, Timestamp::now()).row
    };
    for (state, reasons) in [
        (PullState::Open, vec![Reason::PullOpen { number: 7 }]),
        (PullState::Closed, vec![Reason::PullClosed { number: 7 }]),
    ] {
        let row = look(pull(state, &commit));
        assert_eq!(
            (row.standing, row.reasons),
            (CleanUpStanding::Suggested, reasons)
        );
    }
    assert_eq!(
        look(pull(PullState::Merged, &commit)).standing,
        CleanUpStanding::Certain
    );

    // Merged with exactly these commits, which the main branch here doesn't
    // know of yet. With any other commit it says nothing.
    commit_in(&tree, "more.txt", "more\n");
    rest(&tree);
    let commit = git_in(&tree, &["rev-parse", "HEAD"]);
    let row = look(pull(PullState::Merged, &commit));
    assert_eq!(row.landed, Some(Landed::Pull { number: 7 }));
    assert_eq!(row.standing, CleanUpStanding::Suggested);
    let row = look(pull(PullState::Merged, "0123456789"));
    assert_eq!(row.standing, CleanUpStanding::LookFirst);
}

#[tokio::test]
async fn changes_stashed_on_its_branch_wait_for_you() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::write(tree.join("a.txt"), "later\n").unwrap();
    git_in(&tree, &["stash"]);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::Stashed]);
    // Another branch's stash isn't this one's.
    let other = bench.finished("fix-2");
    assert_eq!(bench.row(&other).await.standing, CleanUpStanding::Certain);
}

#[tokio::test]
async fn one_you_said_to_keep_stays() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let rows = &bench.clean_up.inner.rows;
    for kept in [&tree, &bench.repo.root] {
        rows.keep(kept, true, Timestamp::now()).unwrap();
        assert!(bench.row(&tree).await.kept);
        bench.confirm();
        bench.clean_up.by_itself().await;
        assert!(bench.remove(&tree).await.is_some());
        assert!(bench.clean_up.clear(&tree).await.is_err());
        rows.keep(kept, false, Timestamp::now()).unwrap();
    }
    assert!(!bench.row(&tree).await.kept);
    assert_eq!(bench.remove(&tree).await, None);
}

#[tokio::test]
async fn one_that_moved_on_since_you_saw_it_stays() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let seen = bench.row(&tree).await;
    commit_in(&tree, "more.txt", "more\n");
    bench.merge("fix");
    rest(&tree);
    // It's as finished as before, at a commit you didn't see.
    let pick = CleanUpPick {
        path: seen.path,
        commit: seen.commit,
        reasons: seen.reasons,
    };
    assert!(bench.clean_up.remove(&pick, false).await.is_err());
    assert!(tree.exists());
}

#[tokio::test]
async fn nothing_outside_the_list_can_be_named() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.look().await;
    let elsewhere = bench
        .repo
        .temp
        .path()
        .canonicalize()
        .unwrap()
        .join("photos");
    fs::create_dir(&elsewhere).unwrap();
    for path in [&bench.repo.root, &elsewhere, &tree.join("..")] {
        let pick = CleanUpPick {
            path: path.display().to_string(),
            commit: git_in(&bench.repo.root, &["rev-parse", "HEAD"]),
            reasons: Vec::new(),
        };
        assert!(bench.clean_up.remove(&pick, false).await.is_err());
        assert!(bench.clean_up.clear(path).await.is_err());
        assert!(path.exists());
    }
    assert!(tree.exists() && bench.repo.root.join("a.txt").exists());
}

#[tokio::test]
async fn another_repository_put_in_its_folder_stays() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.look().await;
    fs::remove_dir_all(&tree).unwrap();
    fs::create_dir(&tree).unwrap();
    git_in(&tree, &["init", "-q", "-b", "main"]);
    commit_in(&tree, "other.txt", "another project\n");
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert!(
        matches!(&reasons[..], [Reason::Unknown { .. }]),
        "{reasons:?}"
    );
    assert!(tree.join("other.txt").exists());
}

#[tokio::test]
async fn nothing_goes_when_what_you_said_cant_be_read_or_written() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.confirm();
    let row = bench.row(&tree).await;
    let db = &bench.clean_up.inner.rows.0;
    db.execute("DROP TABLE clean_up").unwrap();
    bench.clean_up.by_itself().await;
    assert!(tree.exists());
    let pick = CleanUpPick {
        path: row.path,
        commit: row.commit,
        reasons: row.reasons,
    };
    assert!(bench.clean_up.remove(&pick, false).await.is_err());
    // Readable again but not writable, so it can't be written down.
    db.execute("CREATE VIEW clean_up AS SELECT 'kept' AS kind, '/nowhere' AS id, '1' AS record")
        .unwrap();
    assert!(bench.clean_up.remove(&pick, false).await.is_err());
    assert!(tree.exists());
}

#[tokio::test]
async fn an_agents_word_marks_it_and_changes_nothing_else() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "fix.txt", "not merged\n");
    let before = bench.row(&tree).await;
    let say = |folder: &Path, path: &Path| {
        let paths = [path.display().to_string()];
        bench.clean_up.note_done(folder, &paths)
    };
    say(&bench.repo.root, &tree).unwrap();
    bench.confirm();
    let after = bench.row(&tree).await;
    assert!(after.said_done);
    assert_eq!(
        after,
        CleanUpWorktree {
            said_done: true,
            ..before
        }
    );
    bench.clean_up.by_itself().await;
    assert!(tree.exists());

    // It can't name the main checkout, a folder in one, or another
    // repository's.
    assert!(say(&tree, &bench.repo.root).is_err());
    assert!(say(&tree, &tree.join("..")).is_err());
    let other = Bench::new();
    let theirs = other.tree("theirs");
    assert!(say(&tree, &theirs).is_err());
}

#[tokio::test]
async fn build_folders_go_and_what_isnt_a_builds_stays() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "fix.txt", "not merged\n");
    build_in(&tree);
    package_in(&tree);
    fs::write(tree.join("target/report.txt"), "keep me").unwrap();
    rested(&tree, 5);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::LookFirst);
    assert!(!row.clear_builds, "it's too soon to suggest it");
    rested(&tree, 20);
    let before = bench.row(&tree).await;
    assert!(before.clear_builds);
    bench.clean_up.measure().await;
    let measured = bench.shown(&tree).unwrap();
    assert!(measured.build_bytes >= Some(4096) && measured.bytes > measured.build_bytes);

    assert_eq!(before.builds, ["node_modules", "target"]);
    bench.clean_up.clear(&tree).await.unwrap();
    assert!(!tree.join("target/debug/app").exists() && !tree.join("node_modules").exists());
    assert!(tree.join("target/report.txt").exists() && tree.join("fix.txt").exists());
    // It's still as old as it was.
    let after = bench.shown(&tree).unwrap();
    assert_eq!(after.changed_at.0 / 1_000, before.changed_at.0 / 1_000);
    assert!(!after.clear_builds && after.builds.is_empty());
}

#[tokio::test]
async fn merged_branches_can_go_and_come_back() {
    let bench = Bench::new();
    let commit = git_in(&bench.repo.root, &["rev-parse", "HEAD"]);
    bench.repo.git(&["branch", "merged", "HEAD"]);
    bench.tree("used");
    let later = Timestamp(Timestamp::now().0 + 10 * DAY * 1_000);
    let found = look::merged_branches(&bench.repo.root, 3, later).unwrap();
    let names: Vec<&str> = found.iter().map(|one| one.name.as_str()).collect();
    assert_eq!(names, ["merged"], "not main, nor one a worktree has");
    let soon = look::merged_branches(&bench.repo.root, 3, Timestamp::now()).unwrap();
    assert_eq!(soon, [], "its commit is too new");

    let one = MergedBranch {
        name: "merged".into(),
        commit: commit.clone(),
    };
    // Moved since, so git says no.
    let moved = MergedBranch {
        commit: git_in(&bench.repo.root, &["rev-parse", "HEAD~1"]),
        ..one.clone()
    };
    let clean_up = &bench.clean_up;
    assert!(clean_up
        .delete_branch(&bench.repo.root, &moved)
        .await
        .is_err());
    assert!(bench.has_branch("merged") && bench.removed().is_empty());
    clean_up
        .delete_branch(&bench.repo.root, &one)
        .await
        .unwrap();
    assert!(!bench.has_branch("merged"));
    let id = bench.removed()[0].id.clone();
    clean_up.bring_back(&id, false).await.unwrap();
    assert_eq!(bench.repo.git(&["rev-parse", "merged"]), commit);
}

#[tokio::test]
async fn a_look_changes_nothing_in_the_repository() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "fix.txt", "not merged\n");
    bench.repo.write("b.txt", "main went on\n");
    bench.repo.commit("on");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    rest(&tree);
    let before = bench.repo.insides();
    bench.look().await;
    assert_eq!(bench.repo.insides(), before);
}

#[tokio::test]
async fn a_notice_comes_once_a_week_when_theres_enough_to_say() {
    let bench = Bench::new();
    let notices = || bench.notices();
    let tree = bench.finished("fix");
    bench.look().await;
    bench.clean_up.tell();
    assert!(notices().is_empty(), "too little to say so");
    let grow = |bytes| {
        let mut seen = bench.clean_up.seen();
        row_of(&mut seen, &tree).unwrap().row.bytes = Some(bytes);
    };
    grow(12 * GB);
    bench.clean_up.tell();
    assert_eq!(
        notices(),
        ["You can remove 1 finished worktree, about 11.2 GiB."]
    );
    bench.clean_up.tell();
    assert_eq!(notices().len(), 1);

    let mut state = bench.clean_up.inner.rows.state();
    state.told_at = Some(Timestamp(Timestamp::now().0 - NOTICE_EVERY));
    bench.clean_up.inner.rows.set_state(state).unwrap();
    bench.clean_up.tell();
    assert_eq!(notices().len(), 2);
}

#[tokio::test]
async fn a_yes_counts_only_for_the_list_you_saw_and_only_when_its_taken() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let me = bench.clean_up.inner.hub.device().id;
    let confirm = |looked_at| {
        let call = CleanUpCall::Confirm { looked_at };
        bench.clean_up.answer(me, call)
    };
    let refused = |outcome: ActionOutcome| matches!(outcome, ActionOutcome::Refused { .. });
    let confirmed = || bench.clean_up.inner.rows.state().confirmed_at.is_some();
    assert!(refused(confirm(Timestamp(1)).await), "there's no list yet");
    bench.look().await;
    let seen = bench.clean_up.seen().looked_at.unwrap();
    assert!(
        refused(confirm(Timestamp(seen.0 - 1)).await),
        "that was an older one"
    );
    // Refused since something works, so it isn't kept for later either.
    let turn = bench.clean_up.turn().unwrap();
    assert!(refused(confirm(seen).await));
    assert!(!confirmed());
    drop(turn);
    assert!(!refused(confirm(seen).await));
    assert!(confirmed());
    // What the list was certain of goes now.
    let _done = bench.clean_up.inner.turn.lock().await;
    assert!(!tree.exists());
}

#[tokio::test]
async fn nothing_goes_before_its_known_which_agents_run() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.look().await;
    let mut pass = bench.clean_up.inner.hub.first_pass();
    assert!(bench.remove(&tree).await.is_some());
    pass.done();
    assert_eq!(bench.remove(&tree).await, None);
}

#[tokio::test]
async fn a_file_that_came_since_you_saw_the_list_keeps_it() {
    let bench = Bench::new();
    bench.repo.write("web/index.html", "hi\n");
    bench.repo.commit("web");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    // Down in a folder, so nothing at the top or in git's own files says
    // that anything changed.
    fs::write(tree.join("web/.env"), "MINE=1\n").unwrap();
    assert!(bench.remove(&tree).await.is_some());
    assert!(tree.join("web/.env").exists() && bench.removed().is_empty());
    // Now the list names it, so once it's as old as the rest it's yours to
    // say.
    let names = vec!["web/.env".to_owned()];
    let named = Reason::IgnoredFiles { names, more: 0 };
    let reasons = bench.shown(&tree).unwrap().reasons;
    assert_eq!(reasons, [Reason::Recent, named.clone()]);
    rest(&tree);
    assert_eq!(bench.row(&tree).await.reasons, [named]);
    assert_eq!(bench.remove(&tree).await, None);
}

#[tokio::test]
async fn a_folder_that_isnt_a_worktree_any_more_is_never_held() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::remove_dir_all(&tree).unwrap();
    fs::create_dir(&tree).unwrap();
    fs::write(tree.join("photo.jpg"), "mine").unwrap();
    let ask = hold::Ask {
        repo: &bench.repo.root,
        path: &tree,
        bytes: None,
        by_itself: false,
        half_made: false,
        agents: Vec::new(),
        session: None,
    };
    assert!(hold::hold(bench.db(), ask).await.is_err());
    assert!(tree.join("photo.jpg").exists());
}

/// What the list says when `what` couldn't be checked.
fn unchecked(reasons: &[Reason], what: CleanUpCheck) -> bool {
    matches!(reasons, [Reason::Unchecked { what: one, .. }] if *one == what)
}

fn unknown(reasons: &[Reason]) -> bool {
    matches!(reasons, [Reason::Unknown { .. }])
}

#[tokio::test]
async fn nothing_goes_when_the_processes_cant_be_listed() {
    fn denied(_: &[u32]) -> Checked<Vec<Process>> {
        Err("the system said no".to_owned())
    }
    // What a system call that fails quietly comes to.
    fn empty(expected: &[u32]) -> Checked<Vec<Process>> {
        whole(Vec::new(), std::process::id(), expected)
    }
    for list in [denied as Lister, empty as Lister] {
        let bench = Bench::new().listing(list);
        let tree = bench.finished("fix");
        let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
        assert!(unchecked(&reasons, CleanUpCheck::Processes), "{reasons:?}");
        assert!(bench.clean_up.clear(&tree).await.is_err());
        assert!(tree.join("target/debug/app").exists());
    }
}

#[tokio::test]
async fn nothing_goes_when_the_list_fails_only_right_before() {
    fn denied(_: &[u32]) -> Checked<Vec<Process>> {
        Err("the system said no".to_owned())
    }
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain);
    let found = bench.clean_up.seen().found.clone();
    let bench = bench.listing(denied);
    bench.clean_up.seen().found = found;
    let stayed = bench.remove(&tree).await.unwrap();
    assert!(stayed.contains("the system said no"), "{stayed}");
}

/// A process of this user's that's in `folder`, or hides where it is.
fn listed(pid: u32, parent: u32, folder: Option<&str>) -> Row {
    Row {
        process: Process {
            pid,
            name: "node".into(),
            since: Timestamp(1),
            places: folder.iter().map(PathBuf::from).collect(),
            args: Vec::new(),
        },
        mine: true,
        placed: folder.is_some(),
        parent: Some(parent),
    }
}

#[test]
fn only_a_whole_list_of_processes_is_an_answer() {
    // Three that run for sure: this test, what started it, and one of its
    // own that waits to be told something.
    let me = std::process::id();
    let started = processes(&[]).expect("the real list is whole");
    assert!(started.len() > 1);
    let mut waits = Command::new("git")
        .args(["hash-object", "--stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let other = waits.id();
    let fine = || {
        vec![
            listed(me, 0, Some("/")),
            listed(4_000_000, me, Some("/code")),
        ]
    };
    assert_eq!(whole(fine(), me, &[]).unwrap().len(), 1);

    let is_missed = |rows: Vec<Row>, expected: &[u32]| whole(rows, me, expected).is_err();
    assert!(is_missed(Vec::new(), &[]), "an empty one");
    assert!(
        is_missed(vec![listed(7, 1, Some("/code"))], &[]),
        "one without MaxHQ"
    );
    assert!(
        is_missed(vec![listed(me, 0, None)], &[]),
        "one with no folders"
    );
    let mut foreign = fine();
    foreign[0].mine = false;
    assert!(
        is_missed(foreign, &[]),
        "one that doesn't say whose they are"
    );
    // An agent's process that runs and isn't on it.
    assert!(is_missed(fine(), &[other]), "a part of one");
    assert!(
        !is_missed(fine(), &[4_100_000]),
        "one that ended isn't missed"
    );
    let mut hiding = fine();
    hiding.push(listed(8, me, None));
    assert!(
        is_missed(hiding, &[]),
        "one of yours that hides where it is"
    );
    let mut theirs = fine();
    theirs.push(Row {
        mine: false,
        ..listed(9, me, None)
    });
    assert!(!is_missed(theirs, &[]), "another user's can't say");
    waits.kill().unwrap();
    waits.wait().unwrap();
}

/// An agent MaxHQ runs in `folder`, settled, so it uses nothing by itself.
fn settled_agent(bench: &Bench, folder: &Path) -> AgentId {
    let hub = &bench.clean_up.inner.hub;
    let id = AgentId::derive("worker");
    let agent: Agent = serde_json::from_value(serde_json::json!({
        "id": id,
        "workspace": hub.locate_folder(folder),
        "vendor": Vendor::Claude,
        "control": Control::Held,
        "link": AgentLink::Live,
        "title": "Fix it",
        "activity": Activity::Idle,
        "started_at": 1,
        "last_activity_at": 1,
    }))
    .unwrap();
    hub.apply([Change::Upsert {
        value: Entity::Agent(agent),
    }]);
    let settled = Some(Settled {
        at: Timestamp(1),
        by: Settler::You,
    });
    hub.set_inbox(
        id,
        Inbox {
            settled,
            ..Inbox::default()
        },
    );
    id
}

#[tokio::test]
async fn nothing_goes_while_maxhqs_own_agents_arent_all_loaded() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // It's stored, and not back after a start yet.
    let id = AgentId::derive("worker");
    bench.db().put_held(id, &serde_json::json!({})).unwrap();
    let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
    assert!(unchecked(&reasons, CleanUpCheck::Agents), "{reasons:?}");
    // Once it is, and it doesn't use the worktree, that can go.
    settled_agent(&bench, &bench.repo.root);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    // A database that can't say which there are is no better.
    bench.db().execute("DROP TABLE held").unwrap();
    let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
    assert!(unchecked(&reasons, CleanUpCheck::Agents), "{reasons:?}");
}

#[tokio::test]
async fn an_agent_whose_folder_isnt_known_keeps_everything() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let id = settled_agent(&bench, &bench.repo.root);
    let hub = &bench.clean_up.inner.hub;
    let Some(Entity::Agent(mut agent)) = hub.get(&EntityKey::Agent(id)) else {
        panic!("no agent");
    };
    agent.workspace = WorkspaceId::derive("gone");
    hub.apply([Change::Upsert {
        value: Entity::Agent(agent),
    }]);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    hub.set_inbox(id, Inbox::default());
    let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
    assert!(unchecked(&reasons, CleanUpCheck::Agents), "{reasons:?}");
}

#[tokio::test]
async fn a_test_machine_an_agent_holds_keeps_its_worktree() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let agent = settled_agent(&bench, &tree);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    let hub = &bench.clean_up.inner.hub;
    let lease = |state| TestLease {
        id: LeaseId::derive("lease"),
        device: hub.device().id,
        host: TestHostId::derive("host"),
        kind: TestKind::AndroidEmulator,
        holder: Actor::Agent { agent },
        permission: PermissionId::derive("p"),
        started_at: Timestamp(1),
        ends_at: Timestamp(2),
        idle_ends_at: Timestamp(2),
        state,
        target: None,
        ended: None,
        recent: Vec::new(),
    };
    let show = |state| {
        hub.apply([Change::Upsert {
            value: Entity::TestLease(lease(state)),
        }]);
    };
    show(LeaseState::Ready);
    let title = "Fix it".to_owned();
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    assert_eq!(reasons, [Reason::Agent { title }]);
    show(LeaseState::Ended);
    bench.unused(&tree);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
    // Not knowing which are held is no answer either.
    bench.db().execute("DROP TABLE leases").unwrap();
    let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
    assert!(unchecked(&reasons, CleanUpCheck::Agents), "{reasons:?}");
}

#[tokio::test]
async fn nothing_goes_when_git_cant_read_its_files() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let git = PathBuf::from(git_in(&tree, &["rev-parse", "--absolute-git-dir"]));
    let index = git.join("index");
    let whole = fs::read(&index).unwrap();
    fs::write(&index, "not an index").unwrap();
    // It can't be aged through git now, so only the index's time matters.
    set_modified(&index, SystemTime::now() - Duration::from_secs(30 * DAY)).unwrap();
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::LookFirst);
    assert!(unknown(&row.reasons), "{:?}", row.reasons);
    bench.confirm();
    bench.clean_up.by_itself().await;
    assert!(bench.remove(&tree).await.is_some());
    fs::write(&index, whole).unwrap();
    rest(&tree);
    assert_eq!(bench.row(&tree).await.standing, CleanUpStanding::Certain);
}

#[tokio::test]
async fn nothing_goes_when_the_stashes_cant_be_listed() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::write(bench.repo.root.join(".git/refs/stash"), "not a commit\n").unwrap();
    let reasons = bench.unsure(&tree, CleanUpStanding::LookFirst).await;
    assert!(unknown(&reasons), "{reasons:?}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_folder_that_cant_be_read_isnt_an_empty_one() {
    use std::os::unix::fs::PermissionsExt;

    if maxhq_os::proc::is_root() {
        return;
    }
    let bench = Bench::new();
    // Git only warns about the first, and never looks in the second.
    for (name, folder) in [("untracked", "drafts"), ("ignored", "notes")] {
        let tree = bench.finished(name);
        let closed = tree.join(folder);
        fs::create_dir(&closed).unwrap();
        fs::write(closed.join("only-here.md"), "mine\n").unwrap();
        let open = |mode| fs::set_permissions(&closed, fs::Permissions::from_mode(mode)).unwrap();
        open(0o000);
        let reasons = bench.unsure(&tree, CleanUpStanding::LookFirst).await;
        open(0o755);
        assert!(unknown(&reasons), "{name}: {reasons:?}");
        assert!(closed.join("only-here.md").exists());
    }
}

#[tokio::test]
async fn a_worktree_of_a_repository_nobody_uses_here_keeps_what_its_in() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let other = Repo::new();
    let inside = tree.join("build/deep/other");
    let add = [
        "worktree",
        "add",
        "-q",
        "--detach",
        inside.to_str().unwrap(),
    ];
    other.git(&add);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    let names = vec!["build/deep/other/".to_owned()];
    assert_eq!(reasons, [Reason::Holds { names }]);
}

#[tokio::test]
async fn a_remote_that_cant_be_reached_makes_nothing_count_as_merged() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "fix.txt", "not merged\n");
    fs::remove_dir_all(bench.repo.temp.path().join("remote.git")).unwrap();
    // It goes by what git fetched last, and asks nobody.
    let reasons = bench.unsure(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NotMerged { commits: 1 }]);
}

#[tokio::test]
async fn a_branch_here_never_stands_in_for_the_remotes() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let name = "refs/remotes/origin/main";
    bench.repo.git(&["update-ref", "-d", name]);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::NoRemote]);
}

// What a review found: each of these went, or took something along.

#[tokio::test]
async fn new_files_git_is_told_not_to_show_keep_it() {
    let bench = Bench::new();
    bench.repo.write("web/index.html", "hi\n");
    bench.repo.commit("web");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    bench
        .repo
        .git(&["config", "status.showUntrackedFiles", "no"]);
    fs::write(tree.join("web/draft.md"), "mine\n").unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    // It counts, and it's named.
    let names = vec!["web/draft.md".to_owned()];
    let named = Reason::IgnoredFiles { names, more: 0 };
    assert_eq!(reasons, [Reason::Changed { files: 1 }, named]);
}

#[tokio::test]
async fn a_file_in_an_ignored_folder_that_differs_is_named() {
    let bench = Bench::new();
    bench.repo.write("notes/plan.md", "the plan\n");
    bench.repo.write("notes/same.md", "the same\n");
    let tree = bench.finished("fix");
    fs::create_dir(tree.join("notes")).unwrap();
    fs::write(tree.join("notes/plan.md"), "a better plan\n").unwrap();
    fs::write(tree.join("notes/same.md"), "the same\n").unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    let names = vec!["notes/plan.md".to_owned()];
    assert_eq!(reasons, [Reason::IgnoredFiles { names, more: 0 }]);
}

#[tokio::test]
async fn a_folders_name_says_nothing_about_whats_in_it() {
    let bench = Bench::new();
    bench.repo.write(
        ".gitignore",
        ".env*\ntarget/\nnode_modules/\n*.p12\nout/\n.claude/\n",
    );
    bench.repo.write("build/icon.txt", "tracked\n");
    bench.repo.commit("a build folder of ours");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    fs::write(tree.join("build/cert.p12"), "a key").unwrap();
    fs::create_dir(tree.join("out")).unwrap();
    fs::write(tree.join("out/report.md"), "a report\n").unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    let names = ["build/cert.p12", "out/report.md"]
        .map(str::to_owned)
        .to_vec();
    assert_eq!(reasons, [Reason::IgnoredFiles { names, more: 0 }]);
}

#[tokio::test]
async fn commits_left_behind_on_a_detached_head_keep_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "loose.txt", "loose\n");
    git_in(&tree, &["checkout", "-q", "--detach", "origin/main"]);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NoBranch { commits: 1 }]);
}

#[tokio::test]
async fn a_live_session_with_no_process_of_its_own_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let id = settled_agent(&bench, &tree);
    let hub = &bench.clean_up.inner.hub;
    let Some(Entity::Agent(mut agent)) = hub.get(&EntityKey::Agent(id)) else {
        panic!("no agent");
    };
    // As a Codex session in a server that runs others shows.
    agent.control = Control::Observed;
    hub.set_inbox(id, Inbox::default());
    agent.inbox = Inbox::default();
    hub.apply([Change::Upsert {
        value: Entity::Agent(agent),
    }]);
    let title = "Fix it".to_owned();
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    assert_eq!(reasons, [Reason::Agent { title }]);
}

#[tokio::test]
async fn a_branch_that_stands_for_another_is_never_offered_nor_followed() {
    let bench = Bench::new();
    bench
        .repo
        .git(&["symbolic-ref", "refs/heads/trunk-alias", "refs/heads/main"]);
    let later = Timestamp(Timestamp::now().0 + 10 * DAY * 1_000);
    let found = look::merged_branches(&bench.repo.root, 3, later).unwrap();
    assert_eq!(found, []);
    let alias = MergedBranch {
        name: "trunk-alias".into(),
        commit: git_in(&bench.repo.root, &["rev-parse", "HEAD"]),
    };
    let _ = bench.clean_up.delete_branch(&bench.repo.root, &alias).await;
    assert!(bench.has_branch("main"), "it deleted the branch behind it");
}

#[tokio::test]
async fn a_bare_repositorys_worktrees_are_listed_once_and_stay() {
    let bench = Bench::new();
    // As git takes it on Windows too, so without `\\?\`.
    let home = bench.repo.root.parent().unwrap().to_owned();
    let bare = home.join("app.git");
    git_in(
        &home,
        &[
            "clone",
            "-q",
            "--bare",
            bench.repo.root.to_str().unwrap(),
            "app.git",
        ],
    );
    let mut trees = Vec::new();
    for name in ["one", "two"] {
        let tree = home.join(name);
        let git = [
            "--git-dir",
            bare.to_str().unwrap(),
            "worktree",
            "add",
            "-q",
            "-b",
            name,
        ];
        git_in(
            &home,
            &[&git[..], &[tree.to_str().unwrap(), "main"]].concat(),
        );
        rest(&tree);
        bench.clean_up.inner.hub.locate_folder(&tree);
        trees.push(tree);
    }
    bench.look().await;
    let shown = bench.clean_up.seen().found.len();
    assert_eq!(shown, 2, "each once");
    for tree in trees {
        bench.stays(&tree, CleanUpStanding::LookFirst).await;
    }
}

#[tokio::test]
async fn a_settled_agent_that_couldnt_come_back_makes_it_yours_to_say() {
    let bench = Bench::new();
    let path = bench.repo.root.join(".claude/worktrees/agent-1");
    let tree = bench.tree_at(&path, "agent-1");
    rest(&tree);
    settled_agent(&bench, &tree);
    let title = "Fix it".to_owned();
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [Reason::NotOurs, Reason::Settled { title }]);
    // MaxHQ makes its own again at your next message, by its record.
    let own = Bench::new();
    let tree = own.finished("fix");
    settled_agent(&own, &tree);
    assert_eq!(own.row(&tree).await.standing, CleanUpStanding::Certain);
    assert_eq!(own.remove(&tree).await, None);
    assert!(own.db().worktree(&tree).is_some());
}

#[tokio::test]
async fn a_session_that_isnt_shown_keeps_its_worktree() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let hub = &bench.clean_up.inner.hub;
    hub.set_unshown(Some(vec![tree.join("web")]));
    let title = "Codex".to_owned();
    let reasons = bench.stays(&tree, CleanUpStanding::InUse).await;
    assert_eq!(reasons, [Reason::Agent { title }]);
    // One that doesn't say where it is may be anywhere.
    hub.set_unshown(None);
    bench.unused(&tree);
    let reasons = bench.unsure(&tree, CleanUpStanding::InUse).await;
    assert!(unchecked(&reasons, CleanUpCheck::Agents), "{reasons:?}");
}

#[tokio::test]
async fn a_rule_that_hides_a_file_doesnt_hide_it_from_here() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // Someone's own rules, and the repository's private ones.
    let rules = bench.repo.temp.path().join("my-ignores");
    fs::write(&rules, "*.draft\n").unwrap();
    bench
        .repo
        .git(&["config", "core.excludesFile", rules.to_str().unwrap()]);
    fs::write(bench.repo.root.join(".git/info/exclude"), "*.private\n").unwrap();
    fs::write(tree.join("one.draft"), "mine\n").unwrap();
    fs::write(tree.join("two.private"), "mine\n").unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    let names = ["one.draft", "two.private"].map(str::to_owned).to_vec();
    assert_eq!(reasons, [Reason::IgnoredFiles { names, more: 0 }]);
}

#[tokio::test]
async fn files_git_doesnt_have_come_back_with_the_worktree() {
    let bench = Bench::new();
    bench.repo.write(".env", "KEY=1\n");
    let tree = bench.finished("fix");
    fs::write(tree.join(".env"), "KEY=1\n").unwrap();
    fs::create_dir_all(tree.join("notes/deep")).unwrap();
    fs::write(tree.join("notes/deep/plan.md"), "mine\n").unwrap();
    rest(&tree);
    bench.look().await;
    assert_eq!(bench.remove(&tree).await, None);
    let gone = bench.removed().remove(0);
    // Also the one the main checkout has, which can change.
    bench.repo.write(".env", "KEY=2\n");
    bench.clean_up.bring_back(&gone.id, false).await.unwrap();
    let read = |name: &str| fs::read_to_string(tree.join(name)).unwrap();
    assert_eq!(read(".env"), "KEY=1\n");
    assert_eq!(read("notes/deep/plan.md"), "mine\n");
}

#[tokio::test]
async fn a_bisect_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["update-ref", "refs/bisect/bad", "HEAD"]);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::UnderWay]);
}

#[tokio::test]
async fn an_amended_commit_on_its_branch_doesnt_keep_it() {
    let bench = Bench::new();
    let tree = bench.tree("fix");
    commit_in(&tree, "fix.txt", "first try\n");
    git_in(&tree, &["commit", "-q", "--amend", "-m", "again"]);
    bench.merge("fix");
    rest(&tree);
    // The first try is in the log of the branch, which stays.
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
}

/// Says no to every folder, or notes which ones are taken.
#[derive(Default)]
struct Noting {
    no: bool,
    taken: Mutex<Vec<String>>,
}

impl Folders for Noting {
    fn take(&self, path: &Path) -> BoxFuture<Result<(), String>> {
        self.note("take", path);
        let answer = if self.no {
            Err("An agent works in it.".to_owned())
        } else {
            Ok(())
        };
        Box::pin(async { answer })
    }

    fn give(&self, path: &Path) {
        self.note("give", path);
    }
}

impl Noting {
    fn note(&self, what: &str, path: &Path) {
        let there = if path.exists() { "there" } else { "gone" };
        self.taken.lock().unwrap().push(format!("{what} {there}"));
    }
}

#[tokio::test]
async fn nothing_goes_unless_its_folder_is_reserved() {
    let folders = Arc::new(Noting {
        no: true,
        ..Noting::default()
    });
    let bench = Bench::new().with(folders.clone(), processes);
    let tree = bench.finished("fix");
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain);
    assert_eq!(
        bench.remove(&tree).await.as_deref(),
        Some("An agent works in it.")
    );
    bench.confirm();
    bench.clean_up.by_itself().await;
    assert!(bench.clean_up.clear(&tree).await.is_err());
    assert!(tree.join("a.txt").exists() && bench.removed().is_empty());

    // It's reserved from before the look until it's gone, and given back.
    let folders = Arc::new(Noting::default());
    let bench = bench.with(folders.clone(), processes);
    bench.look().await;
    assert_eq!(bench.remove(&tree).await, None);
    assert_eq!(*folders.taken.lock().unwrap(), ["take there", "give gone"]);
}
