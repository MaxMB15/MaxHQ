// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Worktrees of real repositories: what's made, what comes along, what's
//! left when it fails or goes, and that no program the repository names
//! runs unasked.

mod start;

use std::fs;

use maxhq_core::fs_ext::symlink;
use maxhq_core::git::head_branch;

use super::*;
use crate::changes::tests::Repo;
use crate::session::clock::BoxFuture;
use crate::testing::lock_skills;
use crate::workspace;

/// The check auto-settle uses, on the folder itself.
struct Real;

impl Unsaved for Real {
    fn unsaved(&self, checkout: Checkout) -> BoxFuture<Option<bool>> {
        Box::pin(async move {
            match checkout {
                Checkout::Folder(dir) => workspace::unsaved_in(&dir).await,
                Checkout::Container { .. } => None,
            }
        })
    }
}

/// A check that says everything is saved, so only what's here keeps a
/// worktree.
struct AllSaved;

impl Unsaved for AllSaved {
    fn unsaved(&self, _checkout: Checkout) -> BoxFuture<Option<bool>> {
        Box::pin(async { Some(false) })
    }
}

/// A repository that's pushed to a remote, and where its worktrees go.
struct Bench {
    repo: Repo,
    db: Db,
    root: PathBuf,
}

impl Bench {
    fn new() -> Self {
        let repo = Repo::new();
        let remote = repo.temp.path().join("remote.git");
        fs::create_dir(&remote).unwrap();
        repo.git(&["init", "-q", "--bare", remote.to_str().unwrap()]);
        repo.git(&["remote", "add", "origin", remote.to_str().unwrap()]);
        repo.git(&["push", "-q", "-u", "origin", "main"]);
        let db = Db::open_in_memory().unwrap();
        db.hold_in(repo.temp.path().join(hold::DIR));
        Self {
            root: repo.root.with_file_name("worktrees"),
            db,
            repo,
        }
    }

    fn ask(&self, branch: &str) -> Ask {
        Ask {
            folder: self.repo.root.clone(),
            new: NewWorktree {
                branch: Some(branch.to_owned()),
                base: None,
                trusted: None,
            },
            branch: "maxhq/12345678".into(),
            project: "My app".into(),
            root: self.root.to_string_lossy().into_owned(),
            kept: ProjectWorktrees::default(),
            fetch: None,
            now: Timestamp(1),
        }
    }

    async fn made(&self, ask: Ask) -> Tree {
        match make(&self.db, ask).await.unwrap() {
            Made::Ready(tree) => *tree,
            other => panic!("not made: {other:?}"),
        }
    }

    async fn remove(&self, tree: &Tree) -> Removed {
        self.settle(tree, agent("worker")).await
    }

    /// Removes a worktree that `agent` comes back to.
    async fn settle(&self, tree: &Tree, agent: AgentId) -> Removed {
        let saved = Arc::new(AllSaved);
        remove(&self.db, saved, &tree.path, &[], vec![agent]).await
    }

    /// How many worktrees git lists besides the main checkout and those in
    /// the holding place.
    fn listed(&self) -> usize {
        self.places().filter(|held| !held).count() - 1
    }

    /// Deletes what's held for good, as when its days are over.
    async fn let_go(&self) {
        for id in hold::all(&self.db) {
            hold::let_go(&self.db, &id).await.unwrap();
        }
        assert_eq!(self.held(), 0);
    }

    /// How many worktrees are held.
    fn held(&self) -> usize {
        self.places().filter(|held| *held).count()
    }

    /// Whether each worktree git lists is held.
    fn places(&self) -> impl Iterator<Item = bool> {
        let list = self.repo.git(&["worktree", "list", "--porcelain"]);
        let trees = list.lines().filter(|line| line.starts_with("worktree "));
        let place = format!("/{}/", hold::DIR);
        let held: Vec<bool> = trees.map(|line| line.contains(&place)).collect();
        held.into_iter()
    }

    fn has_branch(&self, branch: &str) -> bool {
        !self.repo.git(&["branch", "--list", branch]).is_empty()
    }

    /// Nothing of a worktree is left: no folder, no note of git's and no
    /// record.
    fn nothing_left(&self) {
        let folders: Vec<_> = fs::read_dir(self.root.join("My-app"))
            .map(|entries| entries.flatten().map(|entry| entry.path()).collect())
            .unwrap_or_default();
        assert_eq!(folders, Vec::<PathBuf>::new());
        assert_eq!(self.listed(), 0);
        assert_eq!(self.db.worktrees().unwrap(), []);
    }
}

fn agent(name: &str) -> AgentId {
    AgentId::derive(name)
}

fn kept(removed: Removed) -> String {
    match removed {
        Removed::Kept(reason) => reason,
        Removed::Gone => panic!("it went"),
    }
}

#[tokio::test]
async fn a_new_branch_starts_where_the_changes_reader_says_and_leaves_the_checkout_alone() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.git(&["switch", "-q", "-c", "mine"]);
    repo.write("mine.txt", "mine\n");
    repo.commit("mine");
    repo.write("a.txt", "not committed\n");

    let tree = bench.made(bench.ask("feat/login")).await;
    assert_eq!(tree.path, bench.root.join("My-app").join("feat-login"));
    assert_eq!(tree.cwd, tree.path);
    assert_eq!(head_branch(&tree.path).as_deref(), Some("feat/login"));
    assert_eq!(
        repo.git(&["rev-parse", "feat/login"]),
        repo.git(&["rev-parse", "origin/main"]),
    );
    assert!(!tree.path.join("mine.txt").exists());
    // A push makes the branch under its own name, so it follows nothing.
    assert_eq!(
        repo.git(&[
            "for-each-ref",
            "--format=%(upstream)",
            "refs/heads/feat/login"
        ]),
        ""
    );
    assert_eq!(head_branch(&repo.root).as_deref(), Some("mine"));
    assert_eq!(
        fs::read_to_string(repo.root.join("a.txt")).unwrap(),
        "not committed\n"
    );
    let record = bench.db.worktree(&tree.path).unwrap();
    assert!(record.making, "no agent has it yet");
    assert_eq!(record.repo, repo.root);

    let mut named = bench.ask("from-mine");
    named.new.base = Some("mine".into());
    let tree = bench.made(named).await;
    assert!(tree.path.join("mine.txt").exists());
}

#[tokio::test]
async fn a_branch_thats_here_or_on_the_remote_is_checked_out_and_none_is_named() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.git(&["switch", "-q", "-c", "old"]);
    repo.write("old.txt", "old\n");
    repo.commit("old");
    repo.git(&["push", "-q", "origin", "old:pushed"]);
    repo.git(&["switch", "-q", "main"]);

    let tree = bench.made(bench.ask("old")).await;
    assert!(tree.path.join("old.txt").exists());
    let tree = bench.made(bench.ask("pushed")).await;
    assert!(tree.path.join("old.txt").exists());
    assert_eq!(
        repo.git(&[
            "for-each-ref",
            "--format=%(upstream:short)",
            "refs/heads/pushed"
        ]),
        "origin/pushed"
    );
    let mut unnamed = bench.ask("");
    unnamed.new.branch = None;
    let tree = bench.made(unnamed).await;
    assert_eq!(head_branch(&tree.path).as_deref(), Some("maxhq/12345678"));
}

#[tokio::test]
async fn an_agent_in_a_subfolder_gets_the_same_one_in_its_worktree() {
    let bench = Bench::new();
    bench.repo.write("apps/web/index.ts", "x\n");
    bench.repo.commit("web");
    bench.repo.git(&["push", "-q"]);
    let mut ask = bench.ask("web");
    ask.folder = bench.repo.root.join("apps/web");
    let tree = bench.made(ask).await;
    assert_eq!(tree.cwd, tree.path.join("apps/web"));

    // One the branch doesn't have falls back on the top.
    bench.repo.write("later/x.txt", "x\n");
    let mut ask = bench.ask("later");
    ask.folder = bench.repo.root.join("later");
    let tree = bench.made(ask).await;
    assert_eq!(tree.cwd, tree.path);
}

#[tokio::test]
async fn env_files_come_along_with_their_modes_and_links_dont() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.write(".gitignore", ".env*\n*.log\nconf\nout/\n");
    repo.write("in/kept.txt", "x\n");
    repo.commit("ignore");
    repo.git(&["push", "-q"]);
    repo.write(".env", "TOKEN=1\n");
    fsmode::set_mode(&repo.root.join(".env"), 0o640).unwrap();
    repo.write("in/.env.local", "PORT=2\n");
    repo.write("out/.env", "a whole folder that's ignored\n");
    repo.write("debug.log", "x\n");
    let outside = repo.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join(".env"), "secret\n").unwrap();
    symlink(outside.join(".env"), repo.root.join(".env.link")).unwrap();

    let tree = bench.made(bench.ask("envs")).await;
    let read = |path: &str| fs::read_to_string(tree.path.join(path)).ok();
    assert_eq!(read(".env").as_deref(), Some("TOKEN=1\n"));
    assert_eq!(read("in/.env.local").as_deref(), Some("PORT=2\n"));
    for path in ["out", "debug.log", ".env.link"] {
        assert!(
            tree.path.join(path).symlink_metadata().is_err(),
            "{path} came along"
        );
    }
    assert_eq!(tree.missed, Vec::<String>::new());
    let names: Vec<&str> = (tree.record.copied.iter())
        .map(|one| one.path.as_str())
        .collect();
    assert_eq!(names, [".env", "in/.env.local"]);
    if cfg!(unix) {
        let meta = fs::metadata(tree.path.join(".env")).unwrap();
        assert_eq!(fsmode::mode_of(&meta) & 0o777, 0o640);
    }

    let mut none = bench.ask("none");
    none.kept.copy.clear();
    let tree = bench.made(none).await;
    assert!(!tree.path.join(".env").exists());
}

/// A branch can have a link where the checkout has a folder, which would
/// send a copied file outside the worktree.
#[tokio::test]
async fn a_copy_never_follows_a_link_the_branch_has() {
    let bench = Bench::new();
    let repo = &bench.repo;
    let outside = repo.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    repo.git(&["switch", "-q", "-c", "linked"]);
    symlink(&outside, repo.root.join("conf")).unwrap();
    repo.commit("a link");
    repo.git(&["switch", "-q", "main"]);
    repo.write(".gitignore", ".env\n");
    repo.write("conf/kept.txt", "x\n");
    repo.commit("a folder");
    repo.write("conf/.env", "TOKEN=1\n");

    let tree = bench.made(bench.ask("linked")).await;
    assert!(!outside.join(".env").exists());
    assert_eq!(tree.missed, ["conf/.env"]);
}

#[tokio::test]
async fn a_start_that_fails_leaves_nothing_behind() {
    let bench = Bench::new();
    // It's checked out already, so git says no.
    let taken = make(&bench.db, bench.ask("main")).await.unwrap_err();
    assert!(taken.contains("main"), "{taken}");
    bench.nothing_left();

    let mut nowhere = bench.ask("new");
    nowhere.new.base = Some("no-such-branch".into());
    assert!(make(&bench.db, nowhere).await.is_err());
    bench.nothing_left();

    for (branch, base) in [("--force", None), ("a..b", None), ("fine", Some("--force"))] {
        let mut odd = bench.ask(branch);
        odd.new.base = base.map(str::to_owned);
        assert!(make(&bench.db, odd).await.is_err(), "{branch} {base:?}");
        bench.nothing_left();
    }
}

#[tokio::test]
async fn a_folder_thats_no_repository_or_has_no_commits_is_refused() {
    let bench = Bench::new();
    let mut ask = bench.ask("x");
    ask.folder = bench.repo.temp.path().to_owned();
    let err = make(&bench.db, ask).await.unwrap_err();
    assert!(err.contains("isn't in a git repository"), "{err}");

    let empty = bench.repo.temp.path().join("empty");
    fs::create_dir(&empty).unwrap();
    bench.repo.git(&["init", "-q", empty.to_str().unwrap()]);
    let mut ask = bench.ask("x");
    ask.folder = empty;
    let err = make(&bench.db, ask).await.unwrap_err();
    assert!(err.contains("no commits yet"), "{err}");

    let mut ask = bench.ask("x");
    ask.root = bench.repo.root.join("trees").display().to_string();
    let err = make(&bench.db, ask).await.unwrap_err();
    assert!(err.contains("inside this repository"), "{err}");
    let mut ask = bench.ask("x");
    ask.root = "trees".into();
    assert!(make(&bench.db, ask).await.is_err(), "not a full path");
    bench.nothing_left();
}

#[tokio::test]
async fn names_that_come_to_the_same_folder_get_a_number() {
    let bench = Bench::new();
    let first = bench.made(bench.ask("fix/a")).await;
    let second = bench.made(bench.ask("fix-a")).await;
    assert_eq!(first.path.file_name().unwrap(), "fix-a");
    assert_eq!(second.path.file_name().unwrap(), "fix-a-2");
}

#[test]
fn a_folder_name_is_one_every_system_takes() {
    for (name, folder) in [
        ("feat/log in", "feat-log-in"),
        ("../..", "worktree"),
        ("..", "worktree"),
        ("", "worktree"),
        (".hidden.", "hidden"),
        ("nul", "worktree-nul"),
        ("Com1.txt", "worktree-Com1.txt"),
        ("com", "com"),
        ("console", "console"),
        ("日本", "worktree"),
    ] {
        assert_eq!(folder_name(name), folder, "{name}");
    }
    assert_eq!(folder_name(&"x".repeat(300)).len(), MAX_NAME);
}

/// Programs run through `sh`, so this runs on Unix.
#[cfg(unix)]
mod planted {
    use super::*;

    /// Writes a program that leaves a mark when it runs and passes its
    /// input on.
    fn plant(bench: &Bench, name: &str) -> (String, PathBuf) {
        let program = bench.repo.temp.path().join(format!("{name}.sh"));
        let mark = bench.repo.temp.path().join(format!("{name}-ran"));
        let text = format!("#!/bin/sh\ntouch '{}'\ncat\n", mark.display());
        fs::write(&program, text).unwrap();
        fsmode::set_mode(&program, 0o755).unwrap();
        (program.display().to_string(), mark)
    }

    #[tokio::test]
    async fn hooks_and_monitors_never_run_and_nothing_is_asked() {
        let bench = Bench::new();
        let repo = &bench.repo;
        let (hook, hook_ran) = plant(&bench, "hook");
        let (monitor, monitor_ran) = plant(&bench, "monitor");
        let hooks = repo.root.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        fs::copy(&hook, hooks.join("post-checkout")).unwrap();
        repo.git(&["config", "core.fsmonitor", &monitor]);

        bench.made(bench.ask("safe")).await;
        assert!(!hook_ran.exists(), "the hook ran");
        assert!(!monitor_ran.exists(), "the monitor ran");

        // The same without our options runs the hook, so it would have.
        let path = repo.temp.path().join("plain");
        repo.git(&[
            "worktree",
            "add",
            "-q",
            path.to_str().unwrap(),
            "-b",
            "plain",
        ]);
        assert!(hook_ran.exists(), "the hook can't run at all");
    }

    #[tokio::test]
    async fn a_smudge_filter_waits_for_your_yes_and_a_changed_one_asks_again() {
        let bench = Bench::new();
        let repo = &bench.repo;
        let (program, ran) = plant(&bench, "smudge");
        repo.git(&["config", "filter.x.smudge", &program]);
        repo.write(".gitattributes", "* filter=x\n");
        repo.commit("attributes");
        repo.git(&["push", "-q"]);

        let asked = |trusted: Option<String>| {
            let mut ask = bench.ask("filtered");
            ask.new.trusted = trusted;
            make(&bench.db, ask)
        };
        let Made::NeedsTrust(first) = asked(None).await.unwrap() else {
            panic!("it didn't ask");
        };
        assert_eq!(first.settings, [format!("filter.x.smudge = {program}")]);
        bench.nothing_left();
        assert!(!bench.has_branch("filtered"));

        repo.git(&["config", "filter.x.smudge", &format!("{program} again")]);
        let changed = asked(Some(first.token)).await.unwrap();
        let Made::NeedsTrust(second) = changed else {
            panic!("a changed filter didn't ask");
        };
        assert!(!ran.exists(), "the filter ran unasked");

        let made = asked(Some(second.token)).await.unwrap();
        assert!(matches!(made, Made::Ready(_)));
        assert!(ran.exists(), "the filter can't run at all");
    }

    #[tokio::test]
    async fn everything_else_git_would_run_or_follow_asks() {
        let bench = Bench::new();
        let repo = &bench.repo;
        let (program, ran) = plant(&bench, "other");
        let included = repo.temp.path().join("included");
        fs::write(&included, format!("[filter \"x\"]\n\tsmudge = {program}\n")).unwrap();
        for (name, value) in [
            ("filter.x.process", program.as_str()),
            ("filter.x.clean", program.as_str()),
            ("include.path", included.to_str().unwrap()),
            ("core.worktree", "/tmp"),
            ("remote.origin.promisor", "true"),
        ] {
            repo.git(&["config", name, value]);
            let made = make(&bench.db, bench.ask("other")).await.unwrap();
            assert!(matches!(made, Made::NeedsTrust(_)), "{name} didn't ask");
            repo.git(&["config", "--unset", name]);
        }
        assert!(!ran.exists());
        bench.nothing_left();
    }

    #[tokio::test]
    async fn one_that_went_isnt_made_again_under_a_new_filter() {
        let bench = Bench::new();
        let tree = bench.made(bench.ask("back")).await;
        assert_eq!(bench.remove(&tree).await, Removed::Gone);
        let (program, ran) = plant(&bench, "late");
        bench.repo.git(&["config", "filter.x.smudge", &program]);
        // One that's held only moves back, which runs nothing.
        let kept_along = ProjectWorktrees::default();
        let back = again(&bench.db, &tree.path, &kept_along, agent("worker"))
            .await
            .unwrap();
        assert!(back.whole && !ran.exists());
        assert_eq!(bench.remove(&tree).await, Removed::Gone);
        bench.let_go().await;
        let err = again(&bench.db, &tree.path, &kept_along, agent("worker"))
            .await
            .unwrap_err();
        assert!(err.contains(&program), "{err}");
        assert!(!ran.exists());
        assert!(!tree.path.exists());
        assert!(bench.db.worktree(&tree.path).is_some());
    }
}

#[tokio::test]
async fn a_saved_worktree_goes_and_its_branch_stays() {
    let bench = Bench::new();
    let tree = bench.made(bench.ask("done")).await;
    // As skills are kept.
    let skills = tree.path.join(".maxhq/skills/one");
    fs::create_dir_all(&skills).unwrap();
    fs::write(skills.join("SKILL.md"), "x").unwrap();
    lock_skills(&tree.path);
    fsmode::set_mode(&skills.join("SKILL.md"), 0o444).unwrap();
    fsmode::set_mode(&skills, 0o555).unwrap();
    fs::write(bench.repo.root.join(".git/info/exclude"), ".maxhq/\n").unwrap();

    let removed = remove(
        &bench.db,
        Arc::new(Real),
        &tree.path,
        &[],
        vec![agent("worker")],
    )
    .await;
    assert_eq!(removed, Removed::Gone);
    assert!(!tree.path.exists());
    assert_eq!((bench.listed(), bench.held()), (0, 1));
    assert!(bench.has_branch("done"));
    assert!(
        !bench.root.join("My-app").exists(),
        "the empty folder stays"
    );
    assert!(
        bench.db.worktree(&tree.path).is_some(),
        "the record goes when its last agent does"
    );
}

#[tokio::test]
async fn anything_unsaved_or_unknown_keeps_it() {
    let bench = Bench::new();
    let tree = bench.made(bench.ask("work")).await;
    let real = || {
        remove(
            &bench.db,
            Arc::new(Real),
            &tree.path,
            &[],
            vec![agent("worker")],
        )
    };

    fs::write(tree.path.join("new.txt"), "x").unwrap();
    assert_eq!(
        kept(real().await),
        "It has changes or commits that aren't pushed."
    );
    // The clean-up's own proof sees it too, should the first one miss it.
    assert_eq!(
        kept(bench.remove(&tree).await),
        "It has changes that aren't committed."
    );

    // Commits on a branch that follows nothing may be pushed elsewhere.
    crate::changes::tests::git_in(&tree.path, &["add", "-A"]);
    crate::changes::tests::git_in(&tree.path, &["commit", "-q", "-m", "work"]);
    assert_eq!(
        kept(real().await),
        "MaxHQ couldn't tell whether everything in it is saved."
    );
    crate::changes::tests::git_in(&tree.path, &["push", "-q", "-u", "origin", "work"]);
    assert_eq!(real().await, Removed::Gone);
}

#[tokio::test]
async fn what_git_doesnt_see_keeps_it_too() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.write(".gitignore", ".env\n.maxhq/\n");
    repo.commit("ignore");
    repo.git(&["push", "-q"]);
    repo.write(".env", "TOKEN=1\n");
    let mut tree = bench.made(bench.ask("ignored")).await;
    finished(&bench.db, &tree.path, &mut tree.record);

    fs::write(tree.path.join(".env"), "TOKEN=2\n").unwrap();
    assert_eq!(kept(bench.remove(&tree).await), ".env is only in it.");
    fs::remove_file(tree.path.join(".env")).unwrap();

    let proposal = tree.path.join(".maxhq/proposals/better");
    fs::create_dir_all(&proposal).unwrap();
    assert_eq!(
        kept(bench.remove(&tree).await),
        "It has skill proposals you haven't answered."
    );
    fs::remove_dir(&proposal).unwrap();

    // This process runs on, as a CLI that won't end does.
    let pid = std::process::id();
    let busy = remove(
        &bench.db,
        Arc::new(AllSaved),
        &tree.path,
        &[pid],
        vec![agent("worker")],
    )
    .await;
    assert_eq!(kept(busy), "The agent's process is still running there.");

    let on = head_branch(&tree.path).unwrap();
    crate::changes::tests::git_in(&tree.path, &["switch", "-q", "--detach"]);
    assert!(kept(bench.remove(&tree).await).starts_with("No branch is checked out"));
    crate::changes::tests::git_in(&tree.path, &["switch", "-q", &on]);
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
}

#[tokio::test]
async fn a_worktree_you_made_yourself_never_goes() {
    let bench = Bench::new();
    let path = bench.repo.temp.path().join("yours");
    bench.repo.git(&[
        "worktree",
        "add",
        "-q",
        path.to_str().unwrap(),
        "-b",
        "yours",
    ]);
    let removed = remove(&bench.db, Arc::new(AllSaved), &path, &[], Vec::new()).await;
    assert_eq!(kept(removed), "MaxHQ didn't make it.");
    assert!(path.join("a.txt").exists());
}

#[tokio::test]
async fn one_that_went_is_made_again_on_the_branch_it_was_on_last() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.write(".gitignore", ".env\n");
    repo.commit("ignore");
    repo.git(&["push", "-q"]);
    let mut tree = bench.made(bench.ask("first")).await;
    finished(&bench.db, &tree.path, &mut tree.record);
    crate::changes::tests::git_in(&tree.path, &["switch", "-q", "-c", "second"]);
    assert_eq!(bench.remove(&tree).await, Removed::Gone);

    repo.write(".env", "TOKEN=1\n");
    let kept = ProjectWorktrees::default();
    let back = again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap();
    assert!(back.whole, "it's still held");
    assert_eq!(head_branch(&tree.path).as_deref(), Some("second"));
    assert!(!tree.path.join(".env").exists(), "it's just as it was");
    assert_eq!(bench.held(), 0);

    assert_eq!(bench.remove(&tree).await, Removed::Gone);
    bench.let_go().await;
    let Again {
        record,
        whole,
        missed,
        ..
    } = again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap();
    let record = record.unwrap();
    assert_eq!(record.branch, "second");
    assert!(!whole && !record.making && missed.is_empty());
    assert_eq!(head_branch(&tree.path).as_deref(), Some("second"));
    assert!(tree.path.join(".env").exists());

    // One whose folder you removed by hand comes back as well.
    fs::remove_dir_all(&tree.path).unwrap();
    again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap();
    assert!(tree.path.join("a.txt").exists());

    // A branch that's elsewhere now says so.
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
    repo.git(&["switch", "-q", "second"]);
    let back = again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap();
    assert!(back.said.unwrap().contains("second"));
    assert_eq!(head_branch(&tree.path), None);
    repo.git(&["switch", "-q", "main"]);
    crate::changes::tests::git_in(&tree.path, &["switch", "-q", "second"]);

    // One that has to be made again can be tried another time.
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
    bench.let_go().await;
    repo.git(&["switch", "-q", "second"]);
    let err = again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap_err();
    assert!(err.contains("second"), "{err}");
    assert!(!tree.path.exists());
    repo.git(&["switch", "-q", "main"]);
    again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap();

    // A disk that isn't there isn't made up for.
    fs::rename(&bench.root, bench.root.with_file_name("away")).unwrap();
    let err = again(&bench.db, &tree.path, &kept, agent("worker"))
        .await
        .unwrap_err();
    assert!(err.contains("isn't there"), "{err}");
    assert!(!bench.root.exists());
}

#[tokio::test]
async fn a_start_after_a_stop_clears_only_what_was_half_made() {
    let bench = Bench::new();
    let half = bench.made(bench.ask("half")).await;
    fs::write(half.path.join("mine.txt"), "mine").unwrap();
    let mut whole = bench.made(bench.ask("whole")).await;
    finished(&bench.db, &whole.path, &mut whole.record);
    let mut gone = bench.made(bench.ask("gone")).await;
    finished(&bench.db, &gone.path, &mut gone.record);
    assert_eq!(bench.remove(&gone).await, Removed::Gone);
    let mut settled = bench.made(bench.ask("settled")).await;
    finished(&bench.db, &settled.path, &mut settled.record);
    assert_eq!(bench.remove(&settled).await, Removed::Gone);

    let used = settled.path.clone();
    clean_up(&bench.db, |path| path == used).await;
    assert!(!half.path.exists());
    // Only a record says that nobody worked in it, so what's in it is held.
    let held: Vec<PathBuf> = fs::read_dir(bench.db.holding().unwrap())
        .unwrap()
        .map(|entry| entry.unwrap().path().join("tree/mine.txt"))
        .collect();
    assert_eq!(held.iter().filter(|mine| mine.exists()).count(), 1);
    assert_eq!(
        hold::held_from(&bench.db, &half.path, agent("worker")),
        None
    );
    assert!(whole.path.join("a.txt").exists());
    let rows = bench.db.worktrees().unwrap();
    let left: Vec<&Path> = rows.iter().map(|(path, _)| path.as_path()).collect();
    assert_eq!(left, [settled.path.as_path(), whole.path.as_path()]);
    assert!(bench.has_branch("half"), "a branch never goes");
}

#[tokio::test]
async fn an_agents_worktree_stays_when_the_word_that_it_was_made_got_lost() {
    let bench = Bench::new();
    let tree = bench.made(bench.ask("work")).await;
    assert!(bench.db.worktree(&tree.path).unwrap().making);
    fs::write(tree.path.join("a.txt"), "hours of work\n").unwrap();
    clean_up(&bench.db, |path| path == tree.path).await;
    let text = fs::read_to_string(tree.path.join("a.txt")).unwrap();
    assert_eq!(text, "hours of work\n");
    assert!(!bench.db.worktree(&tree.path).unwrap().making);
}

#[tokio::test]
async fn a_start_that_fails_never_deletes_what_is_in_its_folder() {
    let bench = Bench::new();
    let tree = bench.made(bench.ask("work")).await;
    fs::write(tree.path.join("new.txt"), "x").unwrap();
    discard(&bench.db, &tree.path, &tree.record).await;
    bench.nothing_left();
    assert_eq!(bench.held(), 1);

    // On a device with no place to hold it, it stays where it is.
    let tree = bench.made(bench.ask("more")).await;
    fs::write(tree.path.join("new.txt"), "x").unwrap();
    let nowhere = Db::open_in_memory().unwrap();
    discard(&nowhere, &tree.path, &tree.record).await;
    assert!(tree.path.join("new.txt").exists());
    // What isn't a worktree is nobody's to clear.
    let other = bench.repo.temp.path().join("other");
    fs::create_dir(&other).unwrap();
    fs::write(other.join("photo.jpg"), "mine").unwrap();
    discard(&bench.db, &other, &tree.record).await;
    assert!(other.join("photo.jpg").exists());
}

#[tokio::test]
async fn an_agent_gets_its_own_worktree_back_and_nobody_elses() {
    let bench = Bench::new();
    let kept = ProjectWorktrees::default();
    let mut first = bench.made(bench.ask("fix")).await;
    finished(&bench.db, &first.path, &mut first.record);
    // Something that comes back with it and doesn't keep it.
    fs::write(bench.repo.root.join(".git/info/exclude"), ".maxhq/\n").unwrap();
    let whose = first.path.join(".maxhq/skills/whose/SKILL.md");
    let mark = |text: &str| {
        fs::create_dir_all(whose.parent().unwrap()).unwrap();
        fs::write(&whose, text).unwrap();
        lock_skills(&first.path);
    };
    mark("the first's\n");
    let yours = || clean_up::is_yours(&bench.db, &bench.repo.root, &first.path);
    clean_up::leave(&bench.db, &first.path);
    assert!(yours());
    assert_eq!(bench.settle(&first, agent("one")).await, Removed::Gone);
    // Another starts on the same branch, and so in the same folder. What was
    // noted of the one before isn't about it.
    let mut second = bench.made(bench.ask("fix")).await;
    assert!(!yours());
    assert_eq!(second.path, first.path);
    finished(&bench.db, &second.path, &mut second.record);
    let there = again(&bench.db, &first.path, &kept, agent("one")).await;
    assert!(there.unwrap_err().contains("another worktree"));
    mark("the second's\n");
    assert_eq!(bench.settle(&second, agent("two")).await, Removed::Gone);

    let report = || fs::read_to_string(&whose).unwrap();
    let back = again(&bench.db, &first.path, &kept, agent("one")).await;
    assert!(back.unwrap().whole);
    assert_eq!(report(), "the first's\n");
    assert_eq!(bench.settle(&first, agent("one")).await, Removed::Gone);
    let back = again(&bench.db, &first.path, &kept, agent("two")).await;
    assert!(back.unwrap().whole);
    assert_eq!(report(), "the second's\n");
    // One that had none there gets a new one.
    assert_eq!(bench.settle(&second, agent("two")).await, Removed::Gone);
    let back = again(&bench.db, &first.path, &kept, agent("three")).await;
    assert!(!back.unwrap().whole);
}

#[tokio::test]
async fn what_made_its_folder_again_is_put_aside() {
    let bench = Bench::new();
    let kept = ProjectWorktrees::default();
    let mut tree = bench.made(bench.ask("fix")).await;
    finished(&bench.db, &tree.path, &mut tree.record);
    assert!(!went(&tree.path));
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
    // As a dev server does that writes by its folder's full path.
    fs::create_dir_all(tree.path.join(".next/cache")).unwrap();
    fs::write(tree.path.join(".next/cache/x"), "x").unwrap();
    assert!(went(&tree.path), "there's no worktree in it");
    let back = again(&bench.db, &tree.path, &kept, agent("worker")).await;
    let back = back.unwrap();
    let aside = tree.path.with_file_name("fix-left");
    assert!(back.whole && back.said.unwrap().contains(aside.to_str().unwrap()));
    assert!(tree.path.join("a.txt").exists() && aside.join(".next/cache/x").exists());

    // Also when it has to be made again, and an empty one just goes.
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
    bench.let_go().await;
    fs::create_dir_all(&tree.path).unwrap();
    let back = again(&bench.db, &tree.path, &kept, agent("worker")).await;
    let back = back.unwrap();
    assert!(!back.whole && back.said.is_none());
    assert!(tree.path.join("a.txt").exists());
}

#[cfg(unix)]
#[tokio::test]
async fn what_runs_in_it_keeps_an_agents_worktree() {
    let bench = Bench::new();
    let mut tree = bench.made(bench.ask("fix")).await;
    finished(&bench.db, &tree.path, &mut tree.record);
    let mut shell = std::process::Command::new("sleep")
        .arg("60")
        .current_dir(&tree.path)
        .spawn()
        .unwrap();
    let why = kept(bench.remove(&tree).await);
    shell.kill().unwrap();
    shell.wait().unwrap();
    assert_eq!(why, "sleep runs in it.");
    assert!(tree.path.join("a.txt").exists());
    assert_eq!(bench.remove(&tree).await, Removed::Gone);
}

#[tokio::test]
async fn what_only_it_has_keeps_an_agents_worktree_though_it_is_pushed() {
    use crate::changes::tests::git_in;

    let bench = Bench::new();
    let repo = &bench.repo;
    repo.write(".gitignore", "docs/\n.env\n");
    repo.commit("ignore");
    repo.git(&["push", "-q"]);
    let stays = async |name: &str, change: &dyn Fn(&Path)| {
        let mut tree = bench.made(bench.ask(name)).await;
        finished(&bench.db, &tree.path, &mut tree.record);
        change(&tree.path);
        let why = kept(bench.remove(&tree).await);
        assert!(tree.path.join("a.txt").exists());
        assert_eq!(bench.held(), 0);
        why
    };
    let report = |tree: &Path| {
        fs::create_dir(tree.join("docs")).unwrap();
        fs::write(tree.join("docs/report.md"), "mine\n").unwrap();
    };
    assert_eq!(
        stays("ignored", &report).await,
        "docs/report.md is only in it."
    );
    let hidden = |tree: &Path| {
        git_in(tree, &["update-index", "--skip-worktree", "a.txt"]);
        fs::write(tree.join("a.txt"), "hidden\n").unwrap();
    };
    let changes = "It has changes that aren't committed.";
    assert_eq!(stays("hidden", &hidden).await, changes);
    let detached = |tree: &Path| {
        git_in(tree, &["checkout", "-q", "--detach"]);
        git_in(tree, &["commit", "-q", "--allow-empty", "-m", "a try"]);
        git_in(tree, &["checkout", "-q", "detached"]);
    };
    let commits = "It has commits that are on no branch.";
    assert_eq!(stays("detached", &detached).await, commits);
    let clone = |tree: &Path| {
        fs::create_dir_all(tree.join("docs/dep")).unwrap();
        git_in(&tree.join("docs/dep"), &["init", "-q"]);
    };
    let inside = "Another repository is in docs/dep/.";
    assert_eq!(stays("clone", &clone).await, inside);
}

#[tokio::test]
async fn a_worktree_is_found_by_any_way_to_its_folder() {
    let bench = Bench::new();
    let way = bench.repo.temp.path().join("way");
    fs::create_dir(&bench.root).unwrap();
    symlink(&bench.root, &way).unwrap();
    let mut ask = bench.ask("linked");
    ask.root = way.to_string_lossy().into_owned();
    let mut tree = bench.made(ask).await;
    finished(&bench.db, &tree.path, &mut tree.record);
    // The clean-up has the folder's real path, and the record this one.
    let real = bench.root.join("My-app/linked");
    assert_ne!(tree.path, real);
    assert!(is_in(&tree.path.join("web"), &real) && is_in(&real, &tree.path));
    let (at, record) = record_at(&bench.db, &real).unwrap();
    assert_eq!((at, record.branch.as_str()), (tree.path.clone(), "linked"));
    let saved = Arc::new(AllSaved);
    let removed = remove(&bench.db, saved, &real, &[], vec![agent("worker")]).await;
    assert_eq!(removed, Removed::Gone);
    let kept_along = ProjectWorktrees::default();
    let back = again(&bench.db, &tree.path, &kept_along, agent("worker")).await;
    assert!(back.unwrap().whole && real.join("a.txt").exists());
}
