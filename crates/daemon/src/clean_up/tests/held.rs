// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The holding place: a worktree comes back exactly as it was, whatever was
//! in it, and only what's in here and past its days is ever deleted.

use super::*;

impl Bench {
    /// Holds a worktree as it is, with no look at it first, as when a look
    /// missed something.
    async fn hold(&self, tree: &Path) -> Result<CleanedUp, String> {
        let ask = hold::Ask {
            repo: &self.repo.root,
            path: tree,
            bytes: Some(1),
            by_itself: true,
            half_made: false,
        };
        hold::hold(self.db(), ask).await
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

    /// Has the worktree held since `days` ago.
    fn since(&self, one: &CleanedUp, days: u64) {
        let rows = &self.clean_up.inner.rows;
        let mut removal = rows.removal(&one.id).unwrap();
        removal.shown.at = Timestamp(Timestamp::now().0 - days * DAY * 1_000);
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
    bench.clean_up.let_go_old().await;
    assert!(folder.exists(), "it's too soon");
    bench.since(&gone, 15);
    bench.set(|settings| settings.mode = CleanUpMode::Off);
    bench.clean_up.let_go_old().await;
    assert!(folder.exists(), "it's turned off");
    bench.set(|settings| settings.hold_days = 30);
    bench.clean_up.let_go_old().await;
    assert!(folder.exists(), "the settings say longer");

    // Before the settings are there, nobody knows how long they say.
    let hub = &bench.clean_up.inner.hub;
    let key = EntityKey::DeviceSettings(hub.device().id);
    hub.apply([Change::Remove { key }]);
    bench.clean_up.let_go_old().await;
    assert!(folder.exists(), "the settings aren't there yet");

    bench.set(|settings| settings.hold_days = 14);
    bench.clean_up.let_go_old().await;
    assert!(!folder.exists());
    assert!(outside.join("mine.txt").exists(), "it followed a link");
    assert!(bench.has_branch("fix") && bench.removed().is_empty());
    assert_eq!(bench.kept_refs(), 0);
    let list = bench.repo.git(&["worktree", "list", "--porcelain"]);
    assert_eq!(list.matches("worktree ").count(), 1, "{list}");
}

#[tokio::test]
async fn one_whose_repository_was_deleted_goes_too_but_not_while_its_disk_is_away() {
    let bench = Bench::new();
    let gone = bench.hold(&bench.finished("fix")).await.unwrap();
    bench.since(&gone, 15);
    let rows = &bench.clean_up.inner.rows;
    let real = rows.removal(&gone.id).unwrap();
    let mut away = real.clone();
    away.shown.repo = "/no/such/disk/repo".into();
    rows.removing(&away).unwrap();
    assert!(hold::due(bench.db(), 14).is_empty());

    rows.removing(&real).unwrap();
    fs::remove_dir_all(&bench.repo.root).unwrap();
    // It can't come back as a worktree, so it says where the files are.
    let refused = bench
        .clean_up
        .bring_back(&gone.id, false)
        .await
        .unwrap_err();
    let files = bench.folder(&gone).join("tree");
    assert!(refused.contains(files.to_str().unwrap()), "{refused}");
    bench.clean_up.let_go_old().await;
    assert!(!bench.folder(&gone).exists() && bench.removed().is_empty());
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
    // The mark of another, none, and a link where the folder was.
    let (first, second) = (bench.folder(&one), bench.folder(&two));
    fs::copy(second.join("held.json"), first.join("held.json")).unwrap();
    assert!(bench.clean_up.let_go(&one.id).await.is_err());
    fs::remove_file(second.join("held.json")).unwrap();
    assert!(bench.clean_up.let_go(&two.id).await.is_err());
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
