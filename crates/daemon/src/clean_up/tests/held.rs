// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The holding place: a worktree comes back exactly as it was, whatever was
//! in it, and only what's in here and past its days is ever deleted.

use super::*;

impl Bench {
    /// Holds a worktree as it is, with no look at it first, as when a look
    /// missed something.
    pub(super) async fn hold(&self, tree: &Path) -> Result<CleanedUp, String> {
        let ask = hold::Ask {
            repo: &self.repo.root,
            path: tree,
            bytes: Some(1),
            by_itself: true,
            half_made: false,
            agents: Vec::new(),
            session: None,
        };
        hold::hold(self.db(), ask).await
    }

    /// Looks twice whether its days are over, with a day of running time
    /// between.
    async fn days_pass(&self) {
        self.clean_up.let_go_old().await;
        self.ran_on(25);
        self.clean_up.let_go_old().await;
    }

    fn ran_on(&self, hours: u64) {
        let rows = &self.clean_up.inner.rows;
        let mut state = rows.state();
        state.ran += hours * 60 * 60 * 1_000;
        rows.set_state(state).unwrap();
    }

    /// Changes the row of a held worktree.
    fn change(&self, one: &CleanedUp, change: impl FnOnce(&mut Removal)) {
        let rows = &self.clean_up.inner.rows;
        let mut removal = rows.removal(&one.id).unwrap();
        change(&mut removal);
        rows.removing(&removal).unwrap();
    }

    fn holding(&self) -> PathBuf {
        self.db().holding().unwrap()
    }

    fn folder(&self, one: &CleanedUp) -> PathBuf {
        self.holding().join(&one.id)
    }

    fn kept_refs(&self) -> usize {
        let list = ["for-each-ref", "--format=%(refname)", "refs/maxhq/kept"];
        self.repo.git(&list).lines().count()
    }

    /// Has the worktree held since `days` ago, when the bell named it.
    fn since(&self, one: &CleanedUp, days: u64) {
        let rows = &self.clean_up.inner.rows;
        let mut removal = rows.removal(&one.id).unwrap();
        removal.shown.at = Timestamp(Timestamp::now().0 - days * DAY * 1_000);
        removal.shown.counts_from = Some(removal.shown.at);
        rows.removing(&removal).unwrap();
    }
}

/// Every file and link below `top`, with what it holds and its rights, but
/// not git's own link in it.
fn everything(top: &Path) -> std::collections::BTreeMap<PathBuf, (Vec<u8>, u32)> {
    let mut found = std::collections::BTreeMap::new();
    let mut left = vec![top.to_owned()];
    while let Some(dir) = left.pop() {
        for entry in fs::read_dir(&dir).unwrap().flatten() {
            let path = entry.path();
            let meta = path.symlink_metadata().unwrap();
            let holds = if meta.is_symlink() {
                let to = fs::read_link(&path).unwrap();
                to.to_string_lossy().into_owned().into_bytes()
            } else if meta.is_dir() {
                left.push(path.clone());
                Vec::new()
            } else {
                fs::read(&path).unwrap()
            };
            let name = path.strip_prefix(top).unwrap().to_owned();
            if name != Path::new(".git") {
                found.insert(name, (holds, maxhq_os::fsmode::mode_of(&meta)));
            }
        }
    }
    found
}

/// Moves the repository's refs into one table, if this git can.
fn into_reftable(bench: &Bench) -> bool {
    let done = Command::new("git")
        .arg("-C")
        .arg(&bench.repo.root)
        .args(["refs", "migrate", "--ref-format=reftable"])
        .env_remove("GIT_DIR")
        .stderr(Stdio::null())
        .status();
    done.is_ok_and(|status| status.success())
}

#[tokio::test]
async fn whatever_a_worktree_had_comes_back() {
    for reftable in [false, true] {
        let bench = Bench::new();
        if reftable && !into_reftable(&bench) {
            return;
        }
        let tree = bench.tree("fix");
        commit_in(&tree, "fix.txt", "mine\n");
        // A commit that only the log names.
        git_in(&tree, &["checkout", "-q", "--detach"]);
        commit_in(&tree, "try.txt", "a try\n");
        let tried = git_in(&tree, &["rev-parse", "HEAD"]);
        git_in(&tree, &["checkout", "-q", "fix"]);
        // Everything a look could miss.
        fs::write(tree.join(".env"), "KEY=1\n").unwrap();
        fs::write(tree.join("new.txt"), "new\n").unwrap();
        fs::write(tree.join("staged.txt"), "staged\n").unwrap();
        git_in(&tree, &["add", "staged.txt"]);
        git_in(&tree, &["update-index", "--skip-worktree", "a.txt"]);
        fs::write(tree.join("a.txt"), "hidden\n").unwrap();
        let clone = tree.join("build/clone");
        fs::create_dir_all(&clone).unwrap();
        git_in(&clone, &["init", "-q"]);
        fs::write(clone.join("work.txt"), "work\n").unwrap();
        package_in(&tree);
        maxhq_core::fs_ext::symlink(&bench.repo.root, tree.join("notes")).unwrap();
        let before = everything(&tree);
        let status = ["status", "--porcelain", "--ignored"];
        let said = git_in(&tree, &status);

        let gone = bench.hold(&tree).await.unwrap();
        assert!(!tree.exists());
        assert_eq!(bench.kept_refs(), 1, "the commit only the log names");
        // Its branch is free, and git's own tidying takes nothing of it.
        bench.repo.git(&["checkout", "-q", "fix"]);
        bench.repo.git(&["checkout", "-q", "main"]);
        bench.repo.git(&["worktree", "prune"]);
        let expire = ["reflog", "expire", "--expire=now", "--all"];
        bench.repo.git(&expire);
        bench.repo.git(&["gc", "-q", "--prune=now"]);
        bench.repo.git(&["cat-file", "-e", &tried]);

        let said_back = hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
        assert_eq!(said_back, None);
        assert_eq!(everything(&tree), before);
        assert_eq!(git_in(&tree, &status), said);
        assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
        assert_eq!(bench.kept_refs(), 0);
        assert!(!bench.folder(&gone).exists() && bench.removed().is_empty());
        let list = bench.repo.git(&["worktree", "list", "--porcelain"]);
        assert!(!list.contains("locked"), "{list}");
        // Nothing keeps it from going another time.
        bench.hold(&tree).await.unwrap();
    }
}

#[tokio::test]
async fn a_branch_that_moved_on_is_left_where_it_is() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let gone = bench.hold(&tree).await.unwrap();
    bench.repo.git(&["branch", "-f", "fix", "main~1"]);
    let at = bench.repo.git(&["rev-parse", "fix"]);
    let said = hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    assert!(said.unwrap().contains("moved on"));
    assert_eq!(bench.repo.git(&["rev-parse", "fix"]), at);
    assert_eq!(git_in(&tree, &["rev-parse", "HEAD"]), gone.commit);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "");
    assert_eq!(git_in(&tree, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn what_is_in_its_place_now_stays_and_it_goes_beside_that() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let gone = bench.hold(&tree).await.unwrap();
    // Even an empty folder, which git would put it in.
    fs::create_dir(&tree).unwrap();
    let [row] = &bench.removed()[..] else {
        panic!("it isn't on the list");
    };
    assert!(row.taken);
    let clean_up = &bench.clean_up;
    assert!(clean_up.bring_back(&gone.id, false).await.is_err());
    assert!(fs::read_dir(&tree).unwrap().next().is_none());
    assert!(clean_up.bring_back(&gone.id, true).await.unwrap().is_none());
    let beside = tree.with_file_name("fix-2");
    assert_eq!(git_in(&beside, &["branch", "--show-current"]), "fix");
    assert!(bench.removed().is_empty());
}

#[tokio::test]
async fn a_held_worktree_isnt_one_to_clean_up() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    bench.hold(&tree).await.unwrap();
    bench.look().await;
    assert!(bench.clean_up.seen().found.is_empty());
}

#[tokio::test]
async fn a_folder_with_someone_elses_worktree_in_it_stays() {
    let bench = Bench::new();
    let other = Repo::new();
    let tree = bench.finished("fix");
    let inside = tree.join("build/deep/other");
    let add = [
        "worktree",
        "add",
        "-q",
        "--detach",
        inside.to_str().unwrap(),
    ];
    other.git(&add);
    let refused = bench.hold(&tree).await.unwrap_err();
    assert_eq!(refused, "Another worktree is in it.");
    assert!(inside.join("a.txt").exists() && bench.removed().is_empty());
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
}

#[tokio::test]
async fn what_git_wont_move_stays_as_it_was() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "try.txt", "a try\n");
    git_in(&tree, &["checkout", "-q", "fix"]);
    let lock = ["worktree", "lock", tree.to_str().unwrap()];
    bench.repo.git(&lock);
    assert!(bench.hold(&tree).await.is_err());
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
    assert!(bench.removed().is_empty());
    assert_eq!(bench.kept_refs(), 0);
    assert!(fs::read_dir(bench.holding()).unwrap().next().is_none());
    // The main checkout has a folder where a worktree has a file.
    let main = bench.repo.root.clone();
    assert!(bench.hold(&main).await.is_err());
    assert!(main.join("a.txt").exists());
}

#[tokio::test]
async fn one_with_more_loose_commits_than_can_be_kept_stays() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["checkout", "-q", "--detach"]);
    for n in 0..=20 {
        let what = format!("try {n}");
        git_in(&tree, &["commit", "-q", "--allow-empty", "-m", &what]);
    }
    git_in(&tree, &["checkout", "-q", "fix"]);
    let refused = bench.hold(&tree).await.unwrap_err();
    assert!(refused.starts_with("21 commits"), "{refused}");
    assert!(tree.join("fix.txt").exists() && bench.removed().is_empty());
    assert_eq!(bench.kept_refs(), 0);
}

/// Why a process Windows says nothing of may count as another user's.
#[cfg(windows)]
#[tokio::test]
async fn windows_moves_no_folder_that_a_process_is_in() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let inside = tree.join("build/deep");
    fs::create_dir_all(&inside).unwrap();
    let mut sleeper = Command::new("ping")
        .args(["-n", "120", "127.0.0.1"])
        .current_dir(&inside)
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let held = bench.hold(&tree).await;
    sleeper.kill().unwrap();
    sleeper.wait().unwrap();
    assert!(held.is_err(), "it moved");
    assert!(tree.join("fix.txt").exists() && bench.removed().is_empty());
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
}

#[tokio::test]
async fn it_goes_for_good_only_after_its_days() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let outside = bench.repo.temp.path().join("outside");
    fs::create_dir(&outside).unwrap();
    fs::write(outside.join("mine.txt"), "mine").unwrap();
    maxhq_core::fs_ext::symlink(&outside, tree.join("link")).unwrap();
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "try.txt", "a try\n");
    let gone = bench.hold(&tree).await.unwrap();
    let folder = bench.folder(&gone);

    bench.since(&gone, 13);
    bench.days_pass().await;
    assert!(folder.exists(), "it's too soon");
    bench.since(&gone, 15);
    bench.set(|settings| settings.mode = CleanUpMode::Off);
    bench.days_pass().await;
    assert!(folder.exists(), "it's turned off");
    bench.set(|settings| settings.hold_days = 30);
    bench.days_pass().await;
    assert!(folder.exists(), "the settings say longer");

    // Before the settings are there, nobody knows how long they say.
    let hub = &bench.clean_up.inner.hub;
    let key = EntityKey::DeviceSettings(hub.device().id);
    hub.apply([Change::Remove { key }]);
    bench.days_pass().await;
    assert!(folder.exists(), "the settings aren't there yet");

    bench.set(|settings| settings.hold_days = 14);
    bench.days_pass().await;
    assert!(!folder.exists());
    assert!(outside.join("mine.txt").exists(), "it followed a link");
    assert!(bench.has_branch("fix") && bench.removed().is_empty());
    assert_eq!(bench.kept_refs(), 0);
    let list = bench.repo.git(&["worktree", "list", "--porcelain"]);
    assert_eq!(list.matches("worktree ").count(), 1, "{list}");
}

#[tokio::test]
async fn its_days_count_from_when_you_were_told() {
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    let ago = |days: u64| Some(Timestamp(Timestamp::now().0 - days * DAY * 1_000));
    let count = |from: Option<Timestamp>| {
        bench.change(&gone, |removal| removal.shown.counts_from = from);
    };
    let untold = || hold::untold(&bench.clean_up.inner.rows).len();
    // It went by itself long ago, and the bell never said so.
    for from in [None, ago(13)] {
        bench.since(&gone, 100);
        count(from);
        assert_eq!(untold(), usize::from(from.is_none()));
        bench.days_pass().await;
        assert!(bench.folder(&gone).exists(), "{from:?}");
    }
    count(ago(15));
    bench.days_pass().await;
    assert!(!bench.folder(&gone).exists());

    // One you removed yourself needs no telling, and you never saw one that
    // wasn't all made.
    for (by_itself, half_made) in [(false, false), (true, true)] {
        let tree = bench.finished(&format!("fix-{by_itself}"));
        let ask = hold::Ask {
            repo: &bench.repo.root,
            path: &tree,
            bytes: None,
            by_itself,
            half_made,
            agents: Vec::new(),
            session: None,
        };
        let gone = hold::hold(bench.db(), ask).await.unwrap();
        assert!(gone.counts_from == Some(gone.at) && untold() == 0);
    }
}

#[tokio::test]
async fn one_that_git_doesnt_know_any_more_comes_back_as_a_folder() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::write(tree.join("fix.txt"), "more\n").unwrap();
    let gone = bench.hold(&tree).await.unwrap();
    bench.since(&gone, 15);
    // Cloned anew in the same place.
    let remote = bench.repo.temp.path().join("remote.git");
    fs::remove_dir_all(&bench.repo.root).unwrap();
    git_in(
        bench.repo.temp.path(),
        &[
            "clone",
            "-q",
            remote.to_str().unwrap(),
            bench.repo.root.to_str().unwrap(),
        ],
    );
    // It couldn't come back whole, so it never goes by itself, and the list
    // says why.
    bench.days_pass().await;
    assert!(bench.folder(&gone).exists());
    let waits = bench.removed()[0].waits.clone();
    assert!(waits.unwrap().contains("only when you delete it"));
    let said = hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    assert!(said.unwrap().contains("a folder and no worktree"));
    assert_eq!(fs::read_to_string(tree.join("fix.txt")).unwrap(), "more\n");
    assert!(bench.removed().is_empty() && !bench.folder(&gone).exists());

    // With no repository at all, you can still delete it.
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    fs::remove_dir_all(&bench.repo.root).unwrap();
    bench.since(&gone, 15);
    bench.days_pass().await;
    assert!(bench.folder(&gone).exists());
    bench.clean_up.delete_now(vec![gone.id.clone()]).await;
    assert!(!bench.folder(&gone).exists() && bench.removed().is_empty());
}

#[tokio::test]
async fn one_that_nothing_ran_in_goes_with_its_repository() {
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    bench.change(&gone, |removal| removal.half_made = true);
    fs::remove_dir_all(&bench.repo.root).unwrap();
    bench.since(&gone, 15);
    bench.days_pass().await;
    assert!(!bench.folder(&gone).exists() && bench.removed().is_empty());
}

#[tokio::test]
async fn a_wrong_clock_deletes_nothing() {
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    // As the clock would have it when it's months ahead.
    bench.since(&gone, 100);
    bench.clean_up.let_go_old().await;
    bench.ran_on(23);
    bench.clean_up.let_go_old().await;
    assert!(bench.folder(&gone).exists(), "a day hasn't passed");
    // It's right again, so the count starts over.
    bench.since(&gone, 1);
    bench.ran_on(25);
    bench.clean_up.let_go_old().await;
    bench.since(&gone, 100);
    bench.clean_up.let_go_old().await;
    assert!(bench.folder(&gone).exists(), "it's the first look at that");
    bench.ran_on(25);
    bench.clean_up.let_go_old().await;
    assert!(!bench.folder(&gone).exists());
}

/// Every setting of git's that names a program, by its own list of them, but
/// a filter's, which the look refuses before anything reads a file.
#[cfg(unix)]
const PROGRAMS: [&str; 30] = [
    "core.fsmonitor",
    "core.pager",
    "core.editor",
    "core.askPass",
    "core.sshCommand",
    "core.gitProxy",
    "core.alternateRefsCommand",
    "credential.helper",
    "diff.external",
    "diff.x.command",
    "diff.x.textconv",
    "merge.x.driver",
    "gpg.program",
    "gpg.openpgp.program",
    "gpg.x509.program",
    "gpg.ssh.program",
    "gpg.ssh.defaultKeyCommand",
    "sequence.editor",
    "gc.recentObjectsHook",
    "trailer.x.command",
    "trailer.x.cmd",
    "uploadpack.packObjectsHook",
    "interactive.diffFilter",
    "remote.origin.uploadpack",
    "remote.origin.receivepack",
    "pager.log",
    "pager.stash",
    "pager.reflog",
    "pager.worktree",
    "alias.reflog",
];

/// Gives the commit that's checked out in `dir` what looks like a signature.
#[cfg(unix)]
fn sign_in(dir: &Path) {
    let commit = git_in(dir, &["cat-file", "commit", "HEAD"]);
    let (head, message) = commit.split_once("\n\n").unwrap();
    let signature = "gpgsig -----BEGIN PGP SIGNATURE-----\n \n x\n -----END PGP SIGNATURE-----";
    let file = dir.with_extension("signed");
    fs::write(&file, format!("{head}\n{signature}\n\n{message}\n")).unwrap();
    let write = ["hash-object", "-t", "commit", "-w", file.to_str().unwrap()];
    let signed = git_in(dir, &write);
    git_in(dir, &["reset", "-q", "--hard", &signed]);
}

#[cfg(unix)]
#[tokio::test]
async fn no_program_that_a_repository_names_ever_runs() {
    use std::os::unix::fs::PermissionsExt;

    let bench = Bench::new();
    let root = &bench.repo.root;
    let trap = bench.repo.temp.path().join("traps");
    fs::create_dir(&trap).unwrap();
    let ran = trap.join("ran.txt");
    let plant = |name: &str, at: &Path| {
        let text = format!("#!/bin/sh\necho '{name}' >> '{}'\n", ran.display());
        fs::write(at, text).unwrap();
        fs::set_permissions(at, fs::Permissions::from_mode(0o755)).unwrap();
    };
    bench.repo.write(".gitattributes", "*.txt diff=x merge=x\n");
    bench.repo.commit("attributes");
    sign_in(root);
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    sign_in(&tree);
    bench.merge("fix");
    let other = bench.tree("squashed");
    commit_in(&other, "one.txt", "one\n");
    sign_in(&other);
    bench.repo.write("a.txt", "stashed\n");
    bench.repo.git(&["stash", "-q"]);
    bench.repo.git(&["branch", "old", "main~1"]);

    for name in PROGRAMS {
        let at = trap.join(name);
        plant(name, &at);
        let value = match name {
            "alias.reflog" => format!("!{}", at.display()),
            _ => at.display().to_string(),
        };
        bench.repo.git(&["config", name, &value]);
    }
    for (name, value) in [
        ("log.showSignature", "true"),
        ("merge.verifySignatures", "true"),
        ("commit.gpgSign", "true"),
    ] {
        bench.repo.git(&["config", name, value]);
    }
    let hooks = trap.join("hooks");
    fs::create_dir(&hooks).unwrap();
    for event in crate::changes::git::HOOKS {
        plant(event, &hooks.join(event));
        fs::create_dir_all(root.join(".git/hooks")).unwrap();
        fs::copy(hooks.join(event), root.join(".git/hooks").join(event)).unwrap();
    }
    bench
        .repo
        .git(&["config", "core.hooksPath", hooks.to_str().unwrap()]);
    let _ = fs::remove_file(&ran);
    let nothing = |what: &str| {
        let text = fs::read_to_string(&ran).unwrap_or_default();
        assert_eq!(text, "", "{what} ran something");
    };
    // The trap works: git itself does run them.
    git_in(&tree, &["log", "-1"]);
    assert!(fs::read_to_string(&ran).unwrap().contains("gpg"));
    fs::remove_file(&ran).unwrap();

    rest(&tree);
    rest(&other);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    nothing("a look");
    let gone = bench.hold(&tree).await.unwrap();
    nothing("holding one");
    hold::go_on(bench.db()).await;
    nothing("a start");
    hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    nothing("bringing it back");
    let gone = bench.hold(&tree).await.unwrap();
    hold::let_go(bench.db(), &gone.id).await.unwrap();
    nothing("deleting it for good");
    let old = MergedBranch {
        name: "old".into(),
        commit: bench.repo.git(&["rev-parse", "old"]),
    };
    let _ = fs::remove_file(&ran);
    bench.clean_up.delete_branch(root, &old).await.unwrap();
    let id = bench.removed()[0].id.clone();
    bench.clean_up.bring_back(&id, false).await.unwrap();
    nothing("deleting a branch and bringing it back");
}

#[tokio::test]
async fn a_repository_whose_config_names_a_hook_is_left_alone() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // Made first, since a new git runs the hook for the bench's own commits.
    let two = bench.finished("two");
    for (name, value) in [
        ("hook.mine.command", "touch ran"),
        ("hook.mine.event", "reference-transaction"),
    ] {
        bench.repo.git(&["config", name, value]);
    }
    // Only this git runs it whatever the options say.
    bench.repo.git(&["config", "maxhq.testgit", "2.54.1"]);
    let refused = bench.hold(&tree).await.unwrap_err();
    assert!(refused.contains("a hook"), "{refused}");
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::LookFirst);
    assert!(tree.join("fix.txt").exists() && bench.removed().is_empty());
    // Any other is told not to, so it's as finished as it was.
    bench.repo.git(&["config", "maxhq.testgit", "2.55.0"]);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    assert_eq!(bench.remove(&tree).await, None);
    // Not when the settings name another program as well.
    bench.repo.git(&["config", "filter.x.clean", "touch ran"]);
    let row = bench.row(&two).await;
    assert_eq!(row.standing, CleanUpStanding::LookFirst);
}

#[tokio::test]
async fn a_hook_thats_named_while_one_is_held_never_runs() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // A commit that only the log names, so letting go of it changes a ref.
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "try.txt", "a try\n");
    git_in(&tree, &["checkout", "-q", "fix"]);
    let gone = bench.hold(&tree).await.unwrap();
    let held = bench.folder(&gone).join("tree");
    bench.repo.git(&["branch", "old", "main"]);
    let one = MergedBranch {
        name: "old".into(),
        commit: bench.repo.git(&["rev-parse", "main"]),
    };
    let root = &bench.repo.root;
    bench.clean_up.delete_branch(root, &one).await.unwrap();
    let branch = bench.removed()[0].id.clone();
    // As when maxd stopped before it let go of the branch.
    git_in(&held, &["symbolic-ref", "HEAD", "refs/heads/fix"]);
    // Where a hook can be named: here, and in a file that's read as well.
    let more = bench.repo.temp.path().join("more");
    fs::write(&more, "[hook \"mine\"]\n\tcommand = touch ran\n").unwrap();
    let more = more.to_str().unwrap();
    let shown = |one: &CleanedUp| bench.clean_up.inner.rows.removal(&one.id).unwrap().shown;
    bench.repo.git(&["config", "maxhq.testgit", "2.54.1"]);
    for (name, value) in [("hook.mine.command", "touch ran"), ("include.path", more)] {
        bench.repo.git(&["config", name, value]);
        hold::go_on(bench.db()).await;
        let on = git_in(&held, &["branch", "--show-current"]);
        assert_eq!(on, "fix", "it changed a ref, with {name}");
        let refused = hold::put_back(bench.db(), &gone.id, &tree).await;
        assert!(refused.unwrap_err().contains("a hook"), "{name}");
        bench.clean_up.delete_now(vec![gone.id.clone()]).await;
        assert!(held.join("fix.txt").exists() && bench.kept_refs() == 1);
        let refused = bench.clean_up.bring_back(&branch, false).await;
        assert!(refused.unwrap_err().contains("a hook") && !bench.has_branch("old"));
        // Once its days are over the list says why it's still there.
        bench.since(&gone, 15);
        bench.days_pass().await;
        let row = shown(&gone);
        assert!(
            row.waits.unwrap().contains("a hook") && held.exists(),
            "{name}"
        );
        bench.since(&gone, 1);
        bench.clean_up.let_go_old().await;
        assert_eq!(shown(&gone).waits, None);
        bench.repo.git(&["config", "--unset", name]);
    }
    // Any other git is told not to run it, so nothing has to wait.
    bench
        .repo
        .git(&["config", "hook.mine.command", "touch ran"]);
    bench.repo.git(&["config", "maxhq.testgit", "2.55.0"]);
    hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
}

#[tokio::test]
async fn one_whose_repository_is_on_a_disk_thats_away_waits() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let gone = bench.hold(&tree).await.unwrap();
    let repo = gone.repo.clone();
    let away = bench.repo.temp.path().join("disk/app");
    bench.change(&gone, |removal| {
        removal.shown.repo = away.display().to_string();
    });
    let refused = hold::put_back(bench.db(), &gone.id, &tree).await;
    assert!(refused.unwrap_err().contains("plug it in"));
    assert!(bench.folder(&gone).exists() && !tree.exists());
    bench.change(&gone, |removal| removal.shown.repo = repo);
    hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
}

#[tokio::test]
async fn work_that_went_on_in_a_held_one_comes_back_on_its_branch() {
    let bench = Bench::new();
    for (name, from) in [("one", "its branch"), ("two", "no branch")] {
        let tree = bench.finished(name);
        let gone = bench.hold(&tree).await.unwrap();
        let held = bench.folder(&gone).join("tree");
        if from == "its branch" {
            // As when maxd stopped between the move and what follows it.
            let head = format!("refs/heads/{name}");
            git_in(&held, &["symbolic-ref", "HEAD", &head]);
        }
        commit_in(&held, "later.txt", "later\n");
        let later = git_in(&held, &["rev-parse", "HEAD"]);
        hold::go_on(bench.db()).await;
        assert_eq!(git_in(&held, &["rev-parse", "HEAD"]), later, "{from}");
        let said = hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
        assert!(said.unwrap().contains("went on in it"), "{from}");
        assert_eq!(git_in(&tree, &["branch", "--show-current"]), name);
        assert_eq!(git_in(&tree, &["rev-parse", "HEAD"]), later);
        assert_eq!(git_in(&tree, &["status", "--porcelain"]), "");
    }
}

#[tokio::test]
async fn a_repository_inside_with_worktrees_elsewhere_keeps_it() {
    let bench = Bench::new();
    for (name, bare) in [("clone", false), ("bare", true)] {
        let tree = bench.finished(name);
        let inside = tree.join("build/inner");
        fs::create_dir_all(&inside).unwrap();
        let from = bench.repo.root.to_str().unwrap();
        let how = if bare { "--bare" } else { "--no-hardlinks" };
        git_in(&inside, &["clone", "-q", how, from, "dep"]);
        let other = bench.repo.temp.path().join(format!("other-{name}"));
        let add = ["worktree", "add", "-q", "-b", "work"];
        let other_name = other.to_str().unwrap();
        git_in(&inside.join("dep"), &[&add[..], &[other_name]].concat());
        let refused = bench.hold(&tree).await.unwrap_err();
        assert_eq!(refused, "Another worktree is in it.", "{name}");
        git_in(&other, &["status"]);
        // Without them it goes, and comes back with the clone.
        git_in(&inside.join("dep"), &["worktree", "remove", other_name]);
        let gone = bench.hold(&tree).await.unwrap();
        hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
        assert!(inside.join("dep").exists());
    }
}

#[test]
fn a_folder_bound_from_the_same_disk_shows_in_linuxs_list() {
    let mounts = "36 35 98:0 / / rw,noatime - ext4 /dev/root rw\n\
                  40 36 98:0 /srv/data /home/dev/my\\040trees/fix/data rw - ext4 /dev/root rw\n";
    let below = |top: &str| hold::mounts_below(mounts, Path::new(top));
    assert!(below("/home/dev/my trees/fix"));
    assert!(!below("/home/dev/my trees/fix-2") && !below("/home/dev/my trees/fix/data"));
}

/// A folder bound to another place, for as long as this is around.
#[cfg(target_os = "linux")]
struct Bound(PathBuf);

#[cfg(target_os = "linux")]
impl Bound {
    /// Binds `from` to `to`, or gives none where this user may not. GitHub's
    /// machines let it, so there it has to work.
    fn new(from: &Path, to: &Path) -> Option<Self> {
        let bind = ["-n", "mount", "--bind"];
        let done = Command::new("sudo")
            .args(bind)
            .args([from, to])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let bound = done.is_ok_and(|status| status.success());
        let must = std::env::var_os("GITHUB_ACTIONS").is_some();
        assert!(bound || !must, "a folder couldn't be bound here");
        bound.then(|| Self(to.to_owned()))
    }
}

#[cfg(target_os = "linux")]
impl Drop for Bound {
    fn drop(&mut self) {
        let undo = ["-n", "umount"];
        let _ = Command::new("sudo").args(undo).arg(&self.0).status();
    }
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn a_worktree_with_a_folder_bound_in_it_stays_whole() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // Data of your own, which a removal that goes through would delete.
    let data = bench.repo.temp.path().join("my data");
    fs::create_dir(&data).unwrap();
    fs::write(data.join("mine.txt"), "mine").unwrap();
    for place in ["notes/my data", "node_modules/pkg/data"] {
        package_in(&tree);
        fs::create_dir_all(tree.join(place)).unwrap();
        rested(&tree, 30);
        let Some(bound) = Bound::new(&data, &tree.join(place)) else {
            return;
        };
        let refused = bench.hold(&tree).await.unwrap_err();
        assert_eq!(refused, "Another disk is mounted in it.", "{place}");
        bench.look().await;
        assert!(bench.remove(&tree).await.is_some(), "{place}");
        let _ = bench.clean_up.clear(&tree).await;
        assert!(data.join("mine.txt").exists(), "{place}");
        drop(bound);
    }
    // One that was bound in a held worktree keeps that from being deleted.
    let gone = bench.hold(&tree).await.unwrap();
    let held = bench.folder(&gone).join("tree/notes/my data");
    let bound = Bound::new(&data, &held).unwrap();
    bench.clean_up.delete_now(vec![gone.id.clone()]).await;
    assert!(data.join("mine.txt").exists() && bench.folder(&gone).exists());
    drop(bound);
    bench.clean_up.delete_now(vec![gone.id.clone()]).await;
    assert!(data.join("mine.txt").exists() && !bench.folder(&gone).exists());
}

#[tokio::test]
async fn a_maxd_that_stopped_while_one_came_back_goes_on() {
    let bench = Bench::new();
    // Git moved it and noted that, or was stopped inside its move. Its own
    // place, or one beside it.
    for (at, (name, noted, beside)) in [
        ("one", true, false),
        ("two", true, true),
        ("three", false, false),
        ("four", false, true),
    ]
    .into_iter()
    .enumerate()
    {
        let tree = bench.finished(name);
        fs::write(tree.join("new.txt"), "new\n").unwrap();
        let gone = bench.hold(&tree).await.unwrap();
        let held = bench.folder(&gone).join("tree");
        let to = if beside {
            tree.with_file_name(format!("{name}-2"))
        } else {
            tree.clone()
        };
        bench.change(&gone, |removal| removal.to = Some(to.clone()));
        let (from, there) = (held.to_str().unwrap(), to.to_str().unwrap());
        bench.repo.git(&["worktree", "unlock", from]);
        if noted {
            bench.repo.git(&["worktree", "move", from, there]);
        } else {
            fs::rename(&held, &to).unwrap();
        }
        hold::go_on(bench.db()).await;
        assert_eq!(git_in(&to, &["branch", "--show-current"]), name);
        assert_eq!(git_in(&to, &["status", "--porcelain"]), "?? new.txt");
        assert!(bench.removed().is_empty() && !bench.folder(&gone).exists());
        let list = bench.repo.git(&["worktree", "list", "--porcelain"]);
        assert_eq!(list.matches("worktree ").count(), at + 2, "{list}");
    }
    // Before anything moved, it's still held.
    let tree = bench.finished("five");
    let gone = bench.hold(&tree).await.unwrap();
    bench.change(&gone, |removal| removal.to = Some(tree.clone()));
    hold::go_on(bench.db()).await;
    assert_eq!(bench.removed().len(), 1);
    hold::put_back(bench.db(), &gone.id, &tree).await.unwrap();
    assert!(tree.join("five.txt").exists());
}

#[tokio::test]
async fn the_row_says_whats_held_when_the_file_beside_it_is_gone() {
    let bench = Bench::new();
    let one = bench.hold(&bench.finished("one")).await.unwrap();
    let tree = bench.finished("two");
    let two = bench.hold(&tree).await.unwrap();
    fs::write(bench.folder(&one).join("held.json"), "").unwrap();
    fs::remove_file(bench.folder(&two).join("held.json")).unwrap();
    bench.clean_up.let_go(&one.id).await.unwrap();
    assert!(!bench.folder(&one).exists());
    hold::put_back(bench.db(), &two.id, &tree).await.unwrap();
    assert!(tree.join("two.txt").exists());
}

#[tokio::test]
async fn a_new_database_learns_whats_held_from_the_files_beside_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let gone = bench.hold(&tree).await.unwrap();
    bench.since(&gone, 100);
    let db = Db::open_in_memory().unwrap();
    db.hold_in(bench.holding());
    hold::go_on(&db).await;
    let rows = Rows(db.clone());
    let [found] = &rows.removed(Timestamp::now()).unwrap()[..] else {
        panic!("it wasn't found");
    };
    assert_eq!((&found.id, &found.branch), (&gone.id, &gone.branch));
    assert!(since(found.at) < 60_000, "its days start now");
    hold::put_back(&db, &gone.id, &tree).await.unwrap();
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "fix");
}

/// A file with Finder's Locked on it can't be deleted.
#[cfg(target_os = "macos")]
#[tokio::test]
async fn one_that_cant_be_deleted_still_shows() {
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    let locked = bench.folder(&gone).join("tree/fix.txt");
    let flag = |how: &str| {
        let done = Command::new("chflags").arg(how).arg(&locked).status();
        assert!(done.unwrap().success());
    };
    flag("uchg");
    bench.clean_up.delete_now(vec![gone.id.clone()]).await;
    assert_eq!(bench.clean_up.seen().stayed.len(), 1);
    let [row] = &bench.removed()[..] else {
        panic!("nobody hears of it");
    };
    assert!(row.stuck.as_ref().unwrap().contains("couldn't be deleted"));
    assert!(bench.clean_up.bring_back(&gone.id, false).await.is_err());
    // It's tried again at every look.
    flag("nouchg");
    bench.clean_up.let_go_old().await;
    assert!(bench.removed().is_empty() && !bench.folder(&gone).exists());
}

#[tokio::test]
async fn a_repository_says_whether_agents_worked_in_what_is_held_of_it() {
    let bench = Bench::new();
    let git = bench.repo.root.join(".git");
    assert!(hold::only_half_made(&git), "it has none");
    let half = bench.finished("half");
    assert!(!hold::only_half_made(&git), "one that isn't held");
    let ask = hold::Ask {
        repo: &bench.repo.root,
        path: &half,
        bytes: None,
        by_itself: true,
        half_made: true,
        agents: Vec::new(),
        session: None,
    };
    hold::hold(bench.db(), ask).await.unwrap();
    assert!(hold::only_half_made(&git));
    bench.hold(&bench.finished("whole")).await.unwrap();
    assert!(!hold::only_half_made(&git), "one an agent worked in");
}

#[tokio::test]
async fn only_what_has_its_own_mark_is_deleted() {
    let bench = Bench::new();
    let one = bench.hold(&bench.finished("one")).await.unwrap();
    let two = bench.hold(&bench.finished("two")).await.unwrap();
    // The mark of another, and a link where the folder was.
    let (first, second) = (bench.folder(&one), bench.folder(&two));
    fs::copy(second.join("held.json"), first.join("held.json")).unwrap();
    assert!(bench.clean_up.let_go(&one.id).await.is_err());
    assert!(first.join("tree/one.txt").exists() && second.join("tree/two.txt").exists());

    let three = bench.hold(&bench.finished("three")).await.unwrap();
    let third = bench.folder(&three);
    let away = bench.repo.temp.path().join("away");
    fs::rename(third.join("tree"), &away).unwrap();
    maxhq_core::fs_ext::symlink(&away, third.join("tree")).unwrap();
    assert!(bench.clean_up.let_go(&three.id).await.is_err());
    assert!(away.join("three.txt").exists());
    for id in ["", "..", "/", "../repo"] {
        assert!(bench.clean_up.let_go(id).await.is_err());
    }
}

#[tokio::test]
async fn you_can_delete_it_now() {
    let bench = Bench::new();
    let one = bench.hold(&bench.finished("one")).await.unwrap();
    let two = bench.hold(&bench.finished("two")).await.unwrap();
    bench.clean_up.delete_now(vec![one.id.clone()]).await;
    assert!(!bench.folder(&one).exists() && bench.folder(&two).exists());
    assert!(bench.clean_up.seen().stayed.is_empty());
    let ids: Vec<String> = bench.removed().into_iter().map(|one| one.id).collect();
    assert_eq!(ids, std::slice::from_ref(&two.id));
    // Someone deleted its folder by hand, so only the notes are left to go.
    fs::remove_dir_all(bench.folder(&two)).unwrap();
    bench.clean_up.delete_now(vec![two.id]).await;
    assert!(bench.removed().is_empty());
}

#[tokio::test]
async fn a_maxd_that_stopped_halfway_goes_on() {
    let bench = Bench::new();
    let rows = &bench.clean_up.inner.rows;
    // Before git moved it.
    let stays = bench.finished("stays");
    let gone = bench.hold(&stays).await.unwrap();
    let removal = rows.removal(&gone.id).unwrap();
    hold::put_back(bench.db(), &gone.id, &stays).await.unwrap();
    rows.removing(&removal).unwrap();
    fs::create_dir(bench.folder(&gone)).unwrap();
    // After that, with the branch still on it and no lock.
    let moved = bench.hold(&bench.finished("moved")).await.unwrap();
    let tree = bench.folder(&moved).join("tree");
    let place = tree.to_str().unwrap();
    bench.repo.git(&["worktree", "unlock", place]);
    git_in(&tree, &["symbolic-ref", "HEAD", "refs/heads/moved"]);
    // Halfway through deleting one for good.
    let going = bench.hold(&bench.finished("going")).await.unwrap();
    let mut half = rows.removal(&going.id).unwrap();
    half.going = true;
    rows.removing(&half).unwrap();
    fs::remove_dir_all(bench.folder(&going).join("tree")).unwrap();

    hold::go_on(bench.db()).await;
    assert!(stays.join("stays.txt").exists());
    let left: Vec<String> = bench.removed().into_iter().map(|one| one.id).collect();
    assert_eq!(left, [moved.id]);
    assert_eq!(git_in(&tree, &["branch", "--show-current"]), "");
    let list = bench.repo.git(&["worktree", "list", "--porcelain"]);
    assert_eq!(list.matches("worktree ").count(), 3, "{list}");
    assert_eq!(list.matches("locked").count(), 1, "{list}");
    let folders = fs::read_dir(bench.holding()).unwrap().count();
    assert_eq!(folders, 1);
}
