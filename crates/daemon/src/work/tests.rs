// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Work that goes from one real repository to another: what lands, what
//! stays as it was on both ends, and what's refused.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;

use maxhq_protocol::time::Timestamp;
use maxhq_protocol::work::{BranchRenamed, MoveWork, WorkLanding, WorkLook, WorkWarning};

use super::*;
use crate::changes::tests::{git_in, real, Repo};
use crate::clean_up::hold;
use crate::testing::TempDir;

/// Two devices with a checkout of one project each, both cloned from one
/// remote, and what moves work between them.
struct Ends {
    from: Repo,
    to: Repo,
    db: Db,
    leaves: Works,
    lands: Works,
    /// What goes along of what git ignores.
    env: Option<ProjectWorktrees>,
    others: u32,
    limit_mb: u32,
    /// Whether the device it leaves asked for the move.
    unproven: bool,
}

/// A clone of the bare repository at `remote`, as `git clone` with `args`
/// makes it.
fn clone(remote: &Path, args: &[&str]) -> Repo {
    let temp = TempDir::new();
    let root = real(&temp).join("repo");
    let url = format!("file://{}", remote.to_str().unwrap().replace('\\', "/"));
    let mut all = vec!["clone", "-q"];
    all.extend(args);
    all.extend([url.as_str(), root.to_str().unwrap()]);
    git_in(temp.path(), &all);
    Repo { temp, root }
}

impl Ends {
    fn new() -> Self {
        Self::cloned(&[], &[])
    }

    /// The same, with each end cloned with its own options.
    fn cloned(from: &[&str], to: &[&str]) -> Self {
        let first = Repo::new();
        let remote = first.root.with_file_name("remote.git");
        git_in(
            first.temp.path(),
            &[
                "init",
                "-q",
                "--bare",
                "-b",
                "main",
                remote.to_str().unwrap(),
            ],
        );
        git_in(&remote, &["config", "uploadpack.allowFilter", "true"]);
        first.git(&["remote", "add", "origin", remote.to_str().unwrap()]);
        for n in 1..=3 {
            first.write("log.txt", &format!("{n}\n"));
            first.commit(&format!("the log, {n}"));
        }
        first.git(&["push", "-q", "-u", "origin", "main"]);
        let from = clone(&remote, from);
        let to = clone(&remote, to);
        let work = |repo: &Repo| repo.root.with_file_name("moving");
        let db = Db::open_in_memory().unwrap();
        db.hold_in(to.temp.path().join(hold::DIR));
        let (leaving, landing) = (work(&from), work(&to));
        // The remote goes with the first repository, and nothing may need it
        // from here on.
        Self {
            leaves: Works::new(leaving, Db::open_in_memory().unwrap()),
            lands: Works::new(landing, db.clone()),
            from,
            to,
            db,
            env: None,
            others: 0,
            limit_mb: 1000,
            unproven: false,
        }
    }

    fn at(&self) -> Where {
        Where {
            folder: self.to.root.clone(),
            home: Home::Device {
                holder: self.trees().to_string_lossy().into_owned(),
                project: "app".into(),
            },
            kept: ProjectWorktrees::default(),
            limit_mb: self.limit_mb,
            unproven: self.unproven,
            now: Timestamp(1),
        }
    }

    fn trees(&self) -> PathBuf {
        self.to.root.with_file_name("trees")
    }

    fn look(&self, has: &[String]) -> WorkLook {
        look(&Look {
            cwd: &self.from.root,
            has,
            env: self.env.as_ref(),
            others: self.others,
            boxed: false,
        })
    }

    /// What a card says of the move, as the device that runs it asks both.
    fn card(&self) -> (MoveWork, WorkLanding) {
        let first = self.look(&[]);
        let landing = landing(&first, &self.at());
        let look = self.look(&landing.has);
        let work = maxhq_core::moving::work::plan(Some(&look), Some(&landing));
        (work, landing)
    }

    async fn pack(&self, trusted: Option<String>, has: &[String]) -> Result<WorkPack, String> {
        let key = IdempotencyKey::derive("move");
        let (cwd, env) = (self.from.root.clone(), self.env.clone());
        let packed = self
            .leaves
            .pack(key, cwd, has.to_vec(), env, trusted, false);
        match packed.await {
            ActionOutcome::WorkPacked { pack } => Ok(*pack),
            ActionOutcome::Refused { reason } => Err(reason),
            other => panic!("{other:?}"),
        }
    }

    /// Hands over what `leaves` packed, a part at a time.
    async fn send(&self, expected: Expected) -> Result<(), String> {
        let key = IdempotencyKey::derive("move");
        let total = total(&expected.pack);
        let mut at = taken(self.lands.expect(key, expected).await)?;
        while at.0 < total {
            let len = u32::try_from((at.1 - at.0).min(100_000)).unwrap();
            let data = match self.leaves.read(key, at.0, len).await {
                ActionOutcome::WorkPart { data } => data,
                other => panic!("{other:?}"),
            };
            at = taken(self.lands.write(key, at.0, data).await)?;
        }
        Ok(())
    }

    async fn land(&self) -> Result<(WorkState, WorkPlace), String> {
        match self.lands.land(IdempotencyKey::derive("move")).await {
            ActionOutcome::WorkLanded { state, place } => Ok((state, place)),
            ActionOutcome::Refused { reason } => Err(reason),
            other => panic!("{other:?}"),
        }
    }

    /// Moves the work, as a move you said yes to does, and gives where it
    /// landed.
    async fn carry(&self) -> Result<WorkPlace, String> {
        let (work, landing) = self.card();
        let place = work
            .lands
            .unwrap_or_else(|| panic!("it stays: {:?}", work.stays));
        let token = |there| {
            let found = work.programs.iter().find(|one| one.there == there);
            found.map(|programs| programs.token.clone())
        };
        let pack = self.pack(token(false), &landing.has).await?;
        let state = pack.state.clone();
        let expected = Expected {
            pack,
            branch: place.branch.clone(),
            trusted: token(true),
            at: self.at(),
        };
        self.send(expected).await?;
        let (held, landed) = self.land().await?;
        assert_eq!(held, state, "it landed and isn't the same");
        assert_eq!(landed.renamed, None, "the branch the card named is free");
        assert_eq!(
            (&landed.path, &landed.branch),
            (&place.path, &place.branch),
            "it landed where the card said"
        );
        Ok(place)
    }

    /// Nothing of a landing is left on the device it was for.
    fn nothing_left(&self) {
        let left: Vec<PathBuf> = files(&self.trees()).into_keys().collect();
        assert_eq!(left, Vec::<PathBuf>::new());
        let listed = self.to.git(&["worktree", "list", "--porcelain"]);
        // What it held it deletes later.
        let held = format!("/{}/", hold::DIR);
        let trees = listed.lines().filter(|line| line.starts_with("worktree "));
        assert_eq!(
            trees.filter(|line| !line.contains(&held)).count(),
            1,
            "{listed}"
        );
        assert_eq!(self.db.worktrees().unwrap(), []);
    }

    /// The branches on the device it's for, each with its commit.
    fn branches(&self) -> String {
        let format = "--format=%(refname:short) %(objectname)";
        self.to.git(&["for-each-ref", format, "refs/heads"])
    }
}

fn taken(outcome: ActionOutcome) -> Result<(u64, u64), String> {
    match outcome {
        ActionOutcome::WorkTaken { next, window_end } => Ok((next, window_end)),
        ActionOutcome::Refused { reason } => Err(reason),
        other => panic!("{other:?}"),
    }
}

/// Every file and link under `root` but git's own, with what it holds and
/// whether it can run.
fn files(root: &Path) -> BTreeMap<PathBuf, (Vec<u8>, bool)> {
    let mut found = BTreeMap::new();
    let mut folders = vec![root.to_owned()];
    while let Some(folder) = folders.pop() {
        for entry in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let path = entry.path();
            if path.file_name().is_some_and(|name| name == ".git") {
                continue;
            }
            let meta = path.symlink_metadata().unwrap();
            let held = if meta.is_symlink() {
                let target = fs::read_link(&path).unwrap();
                format!("-> {}", target.display()).into_bytes()
            } else if meta.is_dir() {
                folders.push(path);
                continue;
            } else {
                fs::read(&path).unwrap()
            };
            let runs = maxhq_transfer::beneath::executable(&meta) && !meta.is_symlink();
            found.insert(path.strip_prefix(root).unwrap().to_owned(), (held, runs));
        }
    }
    found
}

/// What git says of each file, staged and not.
fn status(root: &Path) -> String {
    git_in(root, &["status", "--porcelain=v2", "--untracked-files=all"])
}

#[tokio::test]
async fn commits_and_changes_land_as_they_were_and_the_old_folder_is_untouched() {
    let ends = Ends::new();
    let from = &ends.from;
    from.git(&["switch", "-q", "-c", "fix/login"]);
    from.write("src/deep/new.rs", "fn new() {}\n");
    from.commit("one of its own");
    from.write("log.txt", "3\n4\n");
    from.commit("another");
    // Staged, changed after that, and changed only.
    from.write("a.txt", "one\nstaged\nthree\n");
    from.git(&["add", "a.txt"]);
    from.write("a.txt", "one\nstaged\nthree\nand more\n");
    from.write("log.txt", "3\n4\n5\n");
    fs::remove_file(from.root.join("gone.txt")).unwrap();
    from.git(&["mv", "move me.txt", "moved.txt"]);
    from.write("loose/caf\u{e9} \u{1f980}.txt", "new\n");
    from.write("staged new.txt", "in\n");
    from.git(&["add", "staged new.txt"]);
    fs::write(from.root.join("picture"), b"\x00\x01\r\n\x02").unwrap();
    // Ignored, so it stays.
    from.write(".gitignore", ".env\nbuild/\n");
    from.write(".env", "KEY=1\n");
    from.write("build/out", "x\n");

    // The other device has its own changes, on another branch.
    ends.to.git(&["switch", "-q", "-c", "other"]);
    ends.to.write("a.txt", "not yours\n");
    ends.to.write("theirs.txt", "theirs\n");

    let before = (from.insides(), files(&from.root), status(&from.root));
    let there = (
        files(&ends.to.root),
        status(&ends.to.root),
        ends.to.git(&["rev-parse", "HEAD"]),
    );
    let (work, _) = ends.card();
    assert_eq!((work.commits, work.files), (2, 9));
    assert_eq!(work.ignored, 2);
    assert_eq!(work.ignored_names, [".env", "build/"]);
    assert!(work.warnings.is_empty() && work.programs.is_empty());
    let place = ends.carry().await.unwrap();
    assert_eq!(place.branch, "fix/login");
    assert_eq!(place.renamed, None);
    let path = PathBuf::from(&place.path);
    assert_eq!(path, ends.trees().join("app").join("fix-login"));

    let mut sent = files(&from.root);
    sent.remove(Path::new(".env"));
    sent.remove(Path::new("build/out"));
    assert_eq!(files(&path), sent);
    assert_eq!(status(&path), status(&from.root));
    assert_eq!(
        git_in(&path, &["log", "--format=%H %an %s"]),
        from.git(&["log", "--format=%H %an %s"])
    );
    assert_eq!(git_in(&path, &["branch", "--show-current"]), "fix/login");
    assert_eq!(git_in(&path, &["fsck", "--no-dangling"]), "");

    // Nothing changed where it came from, nor in the checkout there.
    assert_eq!(from.insides(), before.0);
    assert_eq!(files(&from.root), before.1);
    assert_eq!(status(&from.root), before.2);
    assert_eq!(files(&ends.to.root), there.0);
    assert_eq!(status(&ends.to.root), there.1);
    assert_eq!(ends.to.git(&["rev-parse", "HEAD"]), there.2);

    // The packed files go, on both ends.
    let key = IdempotencyKey::derive("move");
    ends.leaves.drop_work(key).await;
    for moving in [&ends.from, &ends.to] {
        let left = files(&moving.root.with_file_name("moving"));
        assert!(left.is_empty(), "{left:?}");
    }
    let tree = ends.lands.claim(key).await.expect("the agent gets it");
    assert_eq!(tree.path, path);
    assert!(tree.record.making, "until an agent has it");
    assert!(ends.lands.claim(key).await.is_none(), "only one does");
}

/// Only Unix has the mode that lets a file run, and always makes links.
#[cfg(unix)]
#[tokio::test]
async fn modes_links_and_a_file_that_became_a_folder_go_along() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let ends = Ends::new();
    let from = &ends.from;
    let runs = |path: &str, mode| {
        fs::set_permissions(from.root.join(path), fs::Permissions::from_mode(mode)).unwrap();
    };
    from.write("run.sh", "#!/bin/sh\n");
    runs("run.sh", 0o755);
    symlink("a.txt", from.root.join("link")).unwrap();
    from.write("was a file", "x\n");
    from.commit("its own");
    runs("run.sh", 0o644);
    runs("a.txt", 0o755);
    fs::remove_file(from.root.join("link")).unwrap();
    symlink("log.txt", from.root.join("link")).unwrap();
    symlink("no/where", from.root.join("dangles")).unwrap();
    symlink("/etc/hosts", from.root.join("outside")).unwrap();
    fs::remove_file(from.root.join("was a file")).unwrap();
    from.write("was a file/now in it", "y\n");
    fs::remove_file(from.root.join("gone.txt")).unwrap();
    symlink("../../elsewhere", from.root.join("gone.txt")).unwrap();

    let (work, _) = ends.card();
    assert_eq!(
        work.warnings,
        [WorkWarning::OutsideLinks {
            count: 2,
            names: vec!["gone.txt".into(), "outside".into()],
        }]
    );
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    assert_eq!(files(path), files(&from.root));
    assert_eq!(status(path), status(&from.root));
}

#[tokio::test]
async fn a_folder_with_everything_pushed_takes_nothing_along() {
    let ends = Ends::new();
    let (work, _) = ends.card();
    assert_eq!((work.commits, work.files, work.bytes), (0, 0, 0));
    assert_eq!((work.stays, work.lands), (None, None));
}

#[tokio::test]
async fn a_checkout_that_lacks_newer_commits_gets_those_too() {
    let ends = Ends::new();
    // Another commit is on the remote, and the other device hasn't
    // fetched it.
    ends.from.write("pushed.txt", "pushed\n");
    ends.from.commit("pushed");
    ends.from
        .git(&["update-ref", "refs/remotes/origin/main", "HEAD"]);
    ends.from.git(&["switch", "-q", "-c", "fix"]);
    ends.from.write("own.txt", "own\n");
    ends.from.commit("own");
    let (work, landing) = ends.card();
    assert_eq!(work.commits, 1, "the rest is on the remote");
    assert!(!landing.has.is_empty());
    let place = ends.carry().await.unwrap();
    assert!(Path::new(&place.path).join("pushed.txt").exists());
}

#[tokio::test]
async fn what_has_no_place_to_land_stays() {
    let ends = Ends::new();
    ends.from.write("a.txt", "changed\n");
    let first = ends.look(&[]);

    // Another repository, however alike.
    let other = Repo::new();
    other.write("other.txt", "its own history\n");
    other.git(&["add", "-A"]);
    other.git(&["commit", "-q", "--amend", "-m", "another first"]);
    let at = Where {
        folder: other.root.clone(),
        ..ends.at()
    };
    assert_eq!(landing(&first, &at).stays, Some(WorkStays::NoShared));

    let empty = TempDir::new();
    let at = Where {
        folder: empty.path().to_owned(),
        ..ends.at()
    };
    assert_eq!(landing(&first, &at).stays, Some(WorkStays::NoCheckout));
    let look = look(&Look {
        cwd: empty.path(),
        has: &[],
        env: None,
        others: 0,
        boxed: false,
    });
    assert_eq!(look.work.stays, Some(WorkStays::NoRepo));

    // The folder for worktrees can't be in the checkout itself.
    let at = Where {
        home: Home::Device {
            holder: ends.to.root.join("trees").display().to_string(),
            project: "app".into(),
        },
        ..ends.at()
    };
    assert!(matches!(
        landing(&first, &at).stays,
        Some(WorkStays::Failed { reason }) if reason.contains("is inside this repository")
    ));
    let fresh = TempDir::new();
    git_in(fresh.path(), &["init", "-q"]);
    fs::write(fresh.path().join("a.txt"), "a\n").unwrap();
    let look = super::look(&Look {
        cwd: fresh.path(),
        has: &[],
        env: None,
        others: 0,
        boxed: false,
    });
    assert_eq!(look.work.stays, Some(WorkStays::NoCommits));
}

#[tokio::test]
async fn a_branch_there_moves_only_when_it_has_no_commits_of_its_own() {
    // It's free, or behind and checked out nowhere: the same name.
    let ends = Ends::new();
    ends.from.git(&["switch", "-q", "-c", "fix"]);
    ends.from.write("a.txt", "first\n");
    ends.from.commit("first");
    let first = ends.from.git(&["rev-parse", "HEAD"]);
    ends.carry().await.unwrap();
    let key = IdempotencyKey::derive("move");
    let mut tree = ends.lands.claim(key).await.unwrap();
    worktrees::finished(&ends.db, &tree.path, &mut tree.record);
    ends.to
        .git(&["worktree", "remove", tree.path.to_str().unwrap()]);
    ends.from.write("a.txt", "second\n");
    ends.from.commit("second");
    assert!(ends.branches().contains(&format!("fix {first}")));
    let place = ends.carry().await.unwrap();
    assert_eq!((place.branch.as_str(), place.renamed), ("fix", None));
    let second = ends.from.git(&["rev-parse", "HEAD"]);
    assert!(ends.branches().contains(&format!("fix {second}")));
    // Work that then goes nowhere puts the branch back where it was.
    ends.lands.drop_work(key).await;
    assert!(ends.branches().contains(&format!("fix {first}")));
    ends.nothing_left();

    // It has a commit of its own.
    ends.to.git(&["switch", "-q", "fix"]);
    ends.to.write("log.txt", "theirs\n");
    ends.to.commit("theirs");
    ends.to.git(&["switch", "-q", "main"]);
    let theirs = ends.branches();
    let place = ends.carry().await.unwrap();
    assert_eq!(place.branch, "fix-2");
    assert_eq!(place.renamed, Some(BranchRenamed::OwnCommits));
    ends.lands.drop_work(key).await;
    assert_eq!(ends.branches(), theirs);
    ends.nothing_left();
}

#[tokio::test]
async fn a_branch_thats_checked_out_there_or_cant_be_there_gets_another_name() {
    let ends = Ends::new();
    ends.from.write("a.txt", "changed\n");
    let place = ends.carry().await.unwrap();
    assert_eq!(place.branch, "main-2");
    assert_eq!(place.renamed, Some(BranchRenamed::CheckedOut));
    assert!(place.path.ends_with("main-2"));

    let named = |wanted: Option<&str>, branches: &[&str]| {
        let ends = Ends::new();
        for branch in branches {
            ends.to.git(&["branch", branch]);
        }
        match wanted {
            Some(wanted) => ends.from.git(&["switch", "-q", "-c", wanted]),
            None => ends.from.git(&["switch", "-q", "--detach"]),
        };
        ends.from.write("a.txt", "changed\n");
        let (work, _) = ends.card();
        let head = ends.from.git(&["rev-parse", "HEAD"]);
        let place = work.lands.unwrap();
        (place.branch, place.renamed, head)
    };
    let (branch, renamed, head) = named(None, &[]);
    assert_eq!(branch, format!("maxhq/moved-{}", &head[..8]));
    assert_eq!(renamed, Some(BranchRenamed::Detached));
    let (branch, renamed, _) = named(Some("fix/login"), &["fix"]);
    assert_eq!(branch, "fix-login");
    assert_eq!(renamed, Some(BranchRenamed::Name));
    let (branch, renamed, _) = named(Some("fix"), &["fix/login"]);
    assert_eq!(branch, "fix-2");
    assert_eq!(renamed, Some(BranchRenamed::Name));
    let (branch, renamed, _) = named(Some("bug#12"), &[]);
    assert_eq!(branch, "bug-12");
    assert_eq!(renamed, Some(BranchRenamed::Name));
}

#[tokio::test]
async fn a_branch_never_takes_a_name_git_reads_as_something_else() {
    for (wanted, lands) in [
        // Every `origin/main` you type would be this one from then on.
        ("origin/main", "origin-main"),
        ("origin/soon", "origin-soon"),
        ("origin", "origin-2"),
        ("v1", "v1-2"),
    ] {
        let ends = Ends::new();
        ends.to.git(&["tag", "v1"]);
        ends.from.git(&["switch", "-q", "-c", wanted]);
        ends.from.write("a.txt", "changed\n");
        ends.from.commit("its own");
        let place = ends.carry().await.unwrap();
        assert_eq!(place.branch, lands);
        assert_eq!(place.renamed, Some(BranchRenamed::Name));
        assert_eq!(ends.to.git(&["branch", "--list", wanted]), "");
    }
}

#[tokio::test]
async fn work_thats_only_a_devices_word_moves_no_branch_there() {
    let mut ends = Ends::new();
    ends.unproven = true;
    // It's behind and checked out nowhere, so it would move otherwise.
    ends.to.git(&["branch", "release"]);
    let before = ends.branches();
    ends.from.git(&["switch", "-q", "-c", "release"]);
    ends.from.write("a.txt", "changed\n");
    ends.from.commit("its own");
    let place = ends.carry().await.unwrap();
    assert_eq!(place.branch, "release-2");
    assert_eq!(place.renamed, Some(BranchRenamed::Name));
    assert!(ends.branches().starts_with(&before), "{before}");

    // Nor when the move names that branch after all.
    let key = IdempotencyKey::derive("move");
    let tree = ends.lands.claim(key).await.unwrap();
    let came = tree.record.came.expect("it came from elsewhere");
    assert!(came.unproven);
    let (_, landing) = ends.card();
    let pack = ends.pack(None, &landing.has).await.unwrap();
    let expected = Expected {
        pack,
        branch: "release".into(),
        trusted: None,
        at: ends.at(),
    };
    ends.send(expected).await.unwrap();
    let (_, place) = ends.land().await.unwrap();
    assert_eq!(place.branch, "release-3");
    assert!(ends.branches().starts_with(&before));
}

#[tokio::test]
async fn a_merge_or_rebase_in_progress_stays_until_its_done() {
    let ends = Ends::new();
    let from = &ends.from;
    from.git(&["switch", "-q", "-c", "side"]);
    from.write("a.txt", "side\n");
    from.commit("side");
    from.git(&["switch", "-q", "main"]);
    from.write("a.txt", "main\n");
    from.commit("main");
    for (start, stop) in [
        (["merge", "side"], ["merge", "--abort"]),
        (["rebase", "side"], ["rebase", "--abort"]),
        (["cherry-pick", "side"], ["cherry-pick", "--abort"]),
    ] {
        let started = std::panic::catch_unwind(|| from.git(&start));
        assert!(started.is_err(), "it stops at the conflict");
        assert_eq!(ends.look(&[]).work.stays, Some(WorkStays::Unfinished));
        let packed = ends.pack(None, &[]).await.unwrap_err();
        assert!(packed.contains("isn't finished"), "{packed}");
        from.git(&stop);
        assert_eq!(ends.look(&[]).work.stays, None, "{start:?}");
    }
    from.git(&["bisect", "start"]);
    assert_eq!(ends.look(&[]).work.stays, Some(WorkStays::Unfinished));
}

#[tokio::test]
async fn a_shallow_a_partial_and_a_sparse_clone_send_what_they_have() {
    // Shallow on either end.
    for (from, to) in [
        (&["--depth=1"][..], &[][..]),
        (&[][..], &["--depth=1"][..]),
        (&["--depth=2"][..], &["--depth=1"][..]),
    ] {
        let ends = Ends::cloned(from, to);
        ends.from.git(&["switch", "-q", "-c", "fix"]);
        ends.from.write("a.txt", "own\n");
        ends.from.commit("own");
        ends.from.write("log.txt", "changed\n");
        let place = ends.carry().await.unwrap();
        let path = Path::new(&place.path);
        assert_eq!(files(path), files(&ends.from.root), "{from:?} {to:?}");
        assert_eq!(status(path), status(&ends.from.root));
    }

    // A partial clone names where the rest is, which waits for your yes.
    let ends = Ends::cloned(&["--filter=blob:none"], &[]);
    ends.from.write("a.txt", "own\n");
    ends.from.commit("own");
    let (work, landing) = ends.card();
    assert_eq!(work.programs.len(), 1);
    assert!(!work.programs[0].there);
    let refused = ends.pack(None, &landing.has).await.unwrap_err();
    assert!(refused.contains("haven't agreed"), "{refused}");
    let place = ends.carry().await.unwrap();
    assert_eq!(files(Path::new(&place.path)), files(&ends.from.root));

    // A sparse one has files that aren't in the folder, and they aren't
    // gone. The other side gets all of them.
    let ends = Ends::new();
    ends.from.write("kept/a.txt", "a\n");
    ends.from.write("left out/b.txt", "b\n");
    ends.from.commit("folders");
    ends.from.git(&["sparse-checkout", "set", "kept"]);
    ends.from.write("kept/a.txt", "changed\n");
    assert!(!ends.from.root.join("left out").exists());
    let (work, _) = ends.card();
    assert_eq!((work.commits, work.files), (1, 1));
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    assert!(path.join("left out/b.txt").exists());
    assert_eq!(status(path), status(&ends.from.root));
    // And one over there doesn't keep anything from landing.
    let ends = Ends::new();
    ends.to.git(&["sparse-checkout", "set", "nothing"]);
    ends.from.write("deep/new.txt", "new\n");
    ends.from.git(&["add", "-A"]);
    let place = ends.carry().await.unwrap();
    assert_eq!(files(Path::new(&place.path)), files(&ends.from.root));
}

#[tokio::test]
async fn a_submodule_keeps_its_commit_and_its_own_work_stays() {
    let ends = Ends::new();
    let inner = Repo::new();
    let from = &ends.from;
    from.git(&[
        "submodule",
        "add",
        "-q",
        inner.root.to_str().unwrap(),
        "sub",
    ]);
    from.commit("a submodule");
    fs::write(from.root.join("sub/a.txt"), "its own work\n").unwrap();
    from.write("a.txt", "changed\n");
    // Another repository in it that git doesn't track.
    git_in(&from.root, &["init", "-q", "loose"]);
    from.write("loose/x.txt", "x\n");

    let (work, _) = ends.card();
    assert_eq!(
        work.warnings,
        [WorkWarning::InnerRepos {
            count: 2,
            names: vec!["loose".into(), "sub".into()],
        }]
    );
    assert_eq!(work.files, 1, "what's in them isn't this one's");
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    let linked = |root: &Path| git_in(root, &["ls-tree", "HEAD", "sub"]);
    assert_eq!(linked(path), linked(&from.root));
    assert!(path.join("sub").is_dir());
    assert!(files(&path.join("sub")).is_empty(), "nothing is fetched");
    assert!(!path.join("loose").exists());
}

const ENV_ALONG: &str = "KEY=secret\n";

#[tokio::test]
async fn env_files_stay_unless_the_project_says_and_then_never_replace_one() {
    let mut ends = Ends::new();
    ends.from.write(".gitignore", ".env*\n*.log\n");
    ends.from.write(".env", ENV_ALONG);
    ends.from.write("apps/web/.env.local", "LOCAL=1\n");
    ends.from.write("noise.log", "x\n");
    ends.from.write("apps/web/index.ts", "x\n");
    // This device has its own copy, for worktrees made here.
    ends.to.write(".gitignore", ".env*\n*.log\n");
    ends.to.write(".env", "KEY=theirs\n");
    let (work, _) = ends.card();
    assert_eq!((work.ignored, work.env_files.len()), (3, 0));
    let place = ends.carry().await.unwrap();
    let env = Path::new(&place.path).join(".env");
    assert_eq!(fs::read_to_string(&env).unwrap(), "KEY=theirs\n");
    ends.lands.drop_work(IdempotencyKey::derive("move")).await;

    ends.env = Some(ProjectWorktrees {
        move_along: true,
        ..ProjectWorktrees::default()
    });
    let (work, _) = ends.card();
    assert_eq!(work.env_files, [".env", "apps/web/.env.local"]);
    assert_eq!(work.ignored_names, ["noise.log"]);
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    let env = path.join(".env");
    assert_eq!(fs::read_to_string(&env).unwrap(), ENV_ALONG);
    #[cfg(unix)]
    assert_eq!(
        maxhq_os::fsmode::mode_of(&fs::metadata(&env).unwrap()) & 0o777,
        0o600
    );
    assert!(path.join("apps/web/.env.local").exists());
    assert!(!path.join("noise.log").exists());
    // It's a file beside git, so none of it is in the repository.
    let key = git_in(&ends.from.root, &["hash-object", ".env"]);
    let objects = ends
        .to
        .git(&["cat-file", "--batch-all-objects", "--batch-check"]);
    assert!(!objects.contains(&key), "the key is in git's store");
}

/// A pointer that Git LFS puts in place of a file that holds `content`.
fn pointer(content: &[u8]) -> (String, String) {
    let oid = maxhq_transfer::receive::sha256_hex(content);
    let text = format!(
        "version https://git-lfs.github.com/spec/v1\noid sha256:{oid}\nsize {}\n",
        content.len()
    );
    (oid, text)
}

#[tokio::test]
async fn the_keys_kept_there_never_land_beside_files_that_may_be_anyones() {
    for unproven in [false, true] {
        let mut ends = Ends::new();
        ends.unproven = unproven;
        ends.to.write(".git/info/exclude", ".env*\nbuild/\n");
        ends.to.write(".env", "KEY=there\n");
        ends.to.write(".env.local", "KEY=two\n");
        ends.to.write("build/out.txt", "big\n");
        ends.from.write("a.txt", "changed\n");
        let (work, _) = ends.card();
        let place = ends.carry().await.unwrap();
        let tree = Path::new(&place.path);
        assert_eq!(tree.join(".env").exists(), !unproven);
        assert_eq!(tree.join(".env.local").exists(), !unproven);
        let named: &[&str] = if unproven {
            &[".env", ".env.local"]
        } else {
            &[]
        };
        assert_eq!(work.env_there, named);
    }
}

#[tokio::test]
async fn what_git_lfs_keeps_for_unpushed_commits_goes_along() {
    let ends = Ends::new();
    let content = vec![7u8; 300_000];
    let (oid, text) = pointer(&content);
    let (gone, missing) = pointer(b"never here");
    let kept = large::place(&ends.from.root.join(".git/lfs"), &oid);
    fs::create_dir_all(kept.parent().unwrap()).unwrap();
    fs::write(&kept, &content).unwrap();
    ends.from.write("film.bin", &text);
    ends.from.write("other.bin", &missing);
    ends.from.commit("a film");
    let (work, _) = ends.card();
    assert!(work.bytes > 300_000, "{}", work.bytes);
    // The repository there can't say to keep them somewhere else.
    let outside = ends.to.root.with_file_name("outside");
    let named = outside.to_str().unwrap();
    ends.to.git(&["config", "lfs.storage", named]);
    ends.carry().await.unwrap();
    assert!(!outside.exists());
    let there = ends.to.root.join(".git/lfs");
    assert_eq!(fs::read(large::place(&there, &oid)).unwrap(), content);
    assert!(!large::place(&there, &gone).exists());
}

#[tokio::test]
async fn what_isnt_what_its_name_says_never_gets_in_git_lfs_store() {
    let ends = Ends::new();
    let (oid, text) = pointer(b"a film");
    let kept = large::place(&ends.from.root.join(".git/lfs"), &oid);
    fs::create_dir_all(kept.parent().unwrap()).unwrap();
    fs::write(&kept, b"a film").unwrap();
    ends.from.write("film.bin", &text);
    let (_, landing) = ends.card();
    let mut pack = ends.pack(None, &landing.has).await.unwrap();
    assert_eq!(pack.state.large, [oid.as_str()]);
    let (other, _) = pointer(b"another film");
    for entry in &mut pack.entries {
        entry.path = entry.path.replace(&oid, &other);
    }
    pack.state.large = vec![other.clone()];
    let expected = Expected {
        pack,
        branch: "fix".into(),
        trusted: None,
        at: ends.at(),
    };
    ends.send(expected).await.unwrap();
    let refused = ends.land().await.unwrap_err();
    assert!(refused.contains("isn't what its name says"), "{refused}");
    let there = ends.to.root.join(".git/lfs");
    assert!(!large::place(&there, &other).exists());
    ends.nothing_left();
}

#[tokio::test]
async fn a_changed_file_git_lfs_keeps_lands_whole_and_the_old_store_is_untouched() {
    let has_lfs = std::process::Command::new("git")
        .args(["lfs", "version"])
        .output()
        .is_ok_and(|output| output.status.success());
    if !has_lfs {
        return;
    }
    let ends = Ends::new();
    let set_up = |repo: &Repo| {
        // As `git lfs install` does in your own config. In the
        // repository's it has to be agreed to.
        for (name, value) in [
            ("clean", "git-lfs clean -- %f"),
            ("smudge", "git-lfs smudge -- %f"),
            ("process", "git-lfs filter-process"),
            ("required", "true"),
        ] {
            repo.git(&["config", &format!("filter.lfs.{name}"), value]);
        }
    };
    set_up(&ends.from);
    set_up(&ends.to);
    ends.from
        .write(".gitattributes", "*.bin filter=lfs -text\n");
    fs::write(ends.from.root.join("film.bin"), vec![1u8; 200_000]).unwrap();
    ends.from.commit("a film");
    // Changed, and not committed.
    fs::write(ends.from.root.join("film.bin"), vec![2u8; 200_000]).unwrap();
    fs::write(ends.from.root.join("new.bin"), vec![3u8; 100_000]).unwrap();
    // One whose contents were never here stays a pointer there.
    let (_, missing) = pointer(b"on the server");
    ends.from.write("far.bin", &missing);
    let before = ends.from.insides();
    let (work, _) = ends.card();
    assert_eq!(work.programs.len(), 2, "one for each end");
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    // Git LFS's own filter keeps what it reads, so the old store is looked
    // at before git says anything there.
    let after = ends.from.insides();
    assert!(after == before, "the filter wrote in the old one");
    let (there, here) = (files(path), files(&ends.from.root));
    let names: BTreeSet<&PathBuf> = there.keys().chain(here.keys()).collect();
    let differ: Vec<_> = names
        .into_iter()
        .filter(|name| there.get(*name) != here.get(*name))
        .collect();
    assert!(differ.is_empty(), "these landed different: {differ:?}");
    assert_eq!(status(path), status(&ends.from.root));
    let tree = ends.lands.claim(IdempotencyKey::derive("move")).await;
    assert_eq!(tree.unwrap().missed, ["far.bin (Git LFS)"]);
}

#[tokio::test]
async fn line_endings_follow_the_device_and_count_as_the_same() {
    // A Windows checkout has CRLF in its files and LF in git's.
    let ends = Ends::new();
    ends.from.git(&["config", "core.autocrlf", "true"]);
    ends.from.write("a.txt", "one\r\n2\r\nthree\r\n");
    ends.from.write("new.txt", "new\r\n");
    ends.from.git(&["add", "new.txt"]);
    let place = ends.carry().await.unwrap();
    let read = |root: &Path, file: &str| fs::read_to_string(root.join(file)).unwrap();
    let path = Path::new(&place.path);
    assert_eq!(read(path, "a.txt"), "one\n2\nthree\n");
    assert_eq!(read(path, "new.txt"), "new\n");
    assert_eq!(read(path, "log.txt"), "3\n");

    let ends = Ends::new();
    ends.to.git(&["config", "core.autocrlf", "true"]);
    ends.from.write("a.txt", "one\n2\nthree\n");
    ends.from.write("new.txt", "new\n");
    let place = ends.carry().await.unwrap();
    let path = Path::new(&place.path);
    assert_eq!(read(path, "a.txt"), "one\r\n2\r\nthree\r\n");
    assert_eq!(read(path, "new.txt"), "new\r\n");
    let short = ["status", "--short"];
    assert_eq!(git_in(path, &short), ends.from.git(&short));
}

#[tokio::test]
async fn a_folder_in_the_checkout_stays_the_agents_folder() {
    let ends = Ends::new();
    ends.from.write("apps/web/index.ts", "x\n");
    let key = IdempotencyKey::derive("move");
    let cwd = ends.from.root.join("apps").join("web");
    let (_, landing) = ends.card();
    let packed = ends
        .leaves
        .pack(key, cwd, landing.has, None, None, false)
        .await;
    let ActionOutcome::WorkPacked { pack } = packed else {
        panic!("{packed:?}");
    };
    assert_eq!(pack.inside, "apps/web");
    let expected = Expected {
        pack: *pack,
        branch: "fix".into(),
        trusted: None,
        at: ends.at(),
    };
    ends.send(expected).await.unwrap();
    ends.land().await.unwrap();
    let tree = ends.lands.claim(key).await.unwrap();
    assert_eq!(tree.cwd, tree.path.join("apps").join("web"));
}

/// Bytes git can't make smaller.
fn noise(len: usize) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    std::iter::repeat_with(|| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state.to_le_bytes()[0]
    })
    .take(len)
    .collect()
}

#[tokio::test]
async fn work_goes_on_where_a_dropped_line_left_it_and_never_twice() {
    let ends = Ends::new();
    fs::write(ends.from.root.join("big.bin"), noise(200_000)).unwrap();
    let (_, landing) = ends.card();
    let pack = ends.pack(None, &landing.has).await.unwrap();
    let key = IdempotencyKey::derive("move");
    let expected = |pack: &WorkPack| Expected {
        pack: pack.clone(),
        branch: "fix".into(),
        trusted: None,
        at: ends.at(),
    };
    let read = |offset| ends.leaves.read(key, offset, 50_000);
    let part = |outcome| match outcome {
        ActionOutcome::WorkPart { data } => data,
        other => panic!("{other:?}"),
    };
    let at = taken(ends.lands.expect(key, expected(&pack)).await).unwrap();
    assert_eq!(at.0, 0);
    let first = part(read(0).await);
    let at = taken(ends.lands.write(key, 0, first.clone()).await).unwrap();
    assert_eq!(at.0, 50_000);
    // The answer got lost, so the same part comes again, and then the
    // whole ask does.
    let again = taken(ends.lands.write(key, 0, first).await).unwrap();
    assert_eq!(again.0, 50_000);
    let again = taken(ends.lands.expect(key, expected(&pack)).await).unwrap();
    assert_eq!(again.0, 50_000);
    // It can't land before it's all there.
    let early = ends.land().await.unwrap_err();
    assert!(early.contains("Not all of the work came"), "{early}");
    ends.send(expected(&pack)).await.unwrap();
    let (state, place) = ends.land().await.unwrap();
    assert_eq!(
        ends.land().await.unwrap(),
        (state, place),
        "it says so again"
    );
    let after = taken(ends.lands.expect(key, expected(&pack)).await).unwrap();
    assert_eq!(after.0, total(&pack), "nothing has to come again");
    let listed = ends.to.git(&["worktree", "list", "--porcelain"]);
    assert_eq!(listed.matches("worktree ").count(), 2);

    // A part that changed on the way is caught, and comes again at most
    // twice.
    let ends = Ends::new();
    ends.from.write("a.txt", "changed\n");
    let (_, landing) = ends.card();
    let pack = ends.pack(None, &landing.has).await.unwrap();
    let length = u32::try_from(total(&pack)).unwrap();
    taken(
        ends.lands
            .expect(
                key,
                Expected {
                    at: ends.at(),
                    ..expected(&pack)
                },
            )
            .await,
    )
    .unwrap();
    let data = part(ends.leaves.read(key, 0, length).await);
    let wrong = STANDARD.encode(vec![0; length as usize]);
    for _ in 0..RESTARTS {
        let at = taken(ends.lands.write(key, 0, wrong.clone()).await).unwrap();
        assert_eq!(at.0, 0, "from the start again");
    }
    let at = taken(ends.lands.write(key, 0, data).await).unwrap();
    assert_eq!(at.0, u64::from(length));
}

#[tokio::test]
async fn work_thats_dropped_while_its_made_ready_leaves_nothing() {
    let ends = Ends::new();
    ends.from.write("a.txt", "changed\n");
    let (_, landing) = ends.card();
    let key = IdempotencyKey::derive("move");
    let left = |repo: &Repo| {
        let moving = repo.root.with_file_name("moving");
        fs::read_dir(moving).into_iter().flatten().count()
    };
    let (pack, _) = tokio::join!(ends.pack(None, &landing.has), ends.leaves.drop_work(key));
    assert_eq!(left(&ends.from), 0);
    let expected = Expected {
        pack: pack.unwrap(),
        branch: "fix".into(),
        trusted: None,
        at: ends.at(),
    };
    tokio::join!(ends.lands.expect(key, expected), ends.lands.drop_work(key));
    assert_eq!(left(&ends.to), 0);
    let gone = ends.leaves.read(key, 0, 10).await;
    assert!(matches!(gone, ActionOutcome::Refused { .. }), "{gone:?}");
    assert!(ends.land().await.is_err());
}

#[tokio::test]
async fn work_over_the_limit_is_refused_before_any_of_it_comes() {
    let mut ends = Ends::new();
    ends.limit_mb = 1;
    fs::write(ends.from.root.join("big.bin"), noise(2_000_000)).unwrap();
    let (work, landing) = ends.card();
    assert_eq!(work.stays, Some(WorkStays::TooBig { limit_mb: 1 }));
    assert_eq!(work.biggest.unwrap().path, "big.bin");
    // One that packs it anyway hears the same.
    let mut pack = ends.pack(None, &landing.has).await.unwrap();
    pack.entries[1].size = 1_000_001;
    let expected = Expected {
        pack,
        branch: "fix".into(),
        trusted: None,
        at: ends.at(),
    };
    let refused = ends.send(expected).await.unwrap_err();
    assert!(refused.contains("more than the 1.0 MB"), "{refused}");
}

#[tokio::test]
async fn work_the_disk_has_no_room_for_stays() {
    let ends = Ends::new();
    ends.from.write("a.txt", "changed\n");
    let mut look = ends.look(&[]);
    look.work.bytes = u64::MAX / 2;
    let said = landing(&look, &ends.at()).stays;
    assert!(
        matches!(said, Some(WorkStays::NoRoom { needs, free }) if needs > free),
        "{said:?}"
    );
}

#[tokio::test]
async fn a_maxd_that_stops_halfway_clears_the_worktree_and_puts_the_branch_back() {
    let ends = Ends::new();
    ends.to.git(&["branch", "fix"]);
    let was = ends.branches();
    ends.from.git(&["switch", "-q", "-c", "fix"]);
    ends.from.write("a.txt", "own\n");
    ends.from.commit("own");
    ends.carry().await.unwrap();
    assert_ne!(ends.branches(), was);
    // What it knew is gone, and only its record is left.
    worktrees::clean_up(&ends.db, |_| false).await;
    assert_eq!(ends.branches(), was);
    ends.nothing_left();
}

#[tokio::test]
async fn a_changed_file_that_stays_is_named() {
    let ends = Ends::new();
    ends.from.write("a.txt", "mine only\n");
    ends.from.git(&["update-index", "--skip-worktree", "a.txt"]);
    ends.from.write("new.txt", "new\n");
    let (work, _) = ends.card();
    let names = vec!["a.txt".to_owned()];
    assert_eq!(work.warnings, [WorkWarning::Overlooked { count: 1, names }]);
    let place = ends.carry().await.unwrap();
    let there = fs::read_to_string(Path::new(&place.path).join("a.txt"));
    assert_eq!(there.unwrap(), "one\ntwo\nthree\n");

    ends.from
        .git(&["config", "status.showUntrackedFiles", "no"]);
    let (work, _) = ends.card();
    assert!(work.warnings.contains(&WorkWarning::NoNewFiles));
}

#[tokio::test]
async fn other_agents_in_the_folder_are_a_warning() {
    let mut ends = Ends::new();
    ends.others = 2;
    ends.from.write("a.txt", "changed\n");
    let (work, _) = ends.card();
    assert_eq!(work.warnings, [WorkWarning::SharedFolder { agents: 2 }]);
}

/// Packs made by hand, as a repository an agent prepared could send.
mod prepared {
    use super::*;

    impl Ends {
        /// Lands a pack of `state`, with git's pack holding `objects`.
        async fn land_this(&self, state: WorkState, objects: &[&str]) -> Result<WorkPlace, String> {
            self.land_with(state, objects, "", &[]).await
        }

        /// The same, for an agent that ran in `inside`, with `env` beside
        /// it.
        async fn land_with(
            &self,
            state: WorkState,
            objects: &[&str],
            inside: &str,
            env: &[(&str, &str)],
        ) -> Result<WorkPlace, String> {
            let temp = TempDir::new();
            let top = temp.path().join(TOP);
            fs::create_dir(&top).unwrap();
            let base = temp.path().join("made");
            let list = temp.path().join("list");
            fs::write(&list, objects.join("\n") + "\n").unwrap();
            let packed = std::process::Command::new("git")
                .arg("-C")
                .arg(&self.from.root)
                .args(["pack-objects", "-q"])
                .arg(&base)
                .stdin(fs::File::open(&list).unwrap())
                .env("GIT_CONFIG_GLOBAL", "/dev/null")
                .env_remove("GIT_DIR")
                .env_remove("GIT_INDEX_FILE")
                .output()
                .unwrap();
            assert!(packed.status.success(), "{packed:?}");
            let name = String::from_utf8(packed.stdout).unwrap();
            let made = temp.path().join(format!("made-{}.pack", name.trim()));
            fs::copy(made, temp.path().join(PACK)).unwrap();
            let mut state = state;
            if !env.is_empty() {
                fs::create_dir(temp.path().join(ENV)).unwrap();
            }
            for (at, (path, text)) in env.iter().enumerate() {
                fs::write(temp.path().join(ENV).join(at.to_string()), text).unwrap();
                state.env_files.push(maxhq_protocol::work::EnvFile {
                    path: (*path).to_owned(),
                    sha256: maxhq_transfer::receive::sha256_hex(text.as_bytes()),
                });
            }
            let walk = maxhq_transfer::walk(&top).unwrap();
            let pack = WorkPack {
                entries: walk.entries.clone(),
                state: state.clone(),
                inside: inside.to_owned(),
                boxed: false,
            };
            let key = IdempotencyKey::generate();
            let expected = Expected {
                pack: pack.clone(),
                branch: "fix".into(),
                trusted: None,
                at: self.at(),
            };
            let mut source = Source::new(&walk);
            let mut at = taken(self.lands.expect(key, expected).await)?;
            while at.0 < total(&pack) {
                let bytes = source.read(at.0, 100_000).unwrap();
                at = taken(self.lands.write(key, at.0, STANDARD.encode(bytes)).await)?;
            }
            match self.lands.land(key).await {
                ActionOutcome::WorkLanded { state: held, place } => {
                    assert_eq!(held, state);
                    Ok(place)
                }
                ActionOutcome::Refused { reason } => Err(reason),
                other => panic!("{other:?}"),
            }
        }

        /// Writes an object into the source repository as it is, whatever
        /// git would say of it.
        fn object(&self, kind: &str, bytes: &[u8]) -> String {
            let file = self.from.temp.path().join("object");
            fs::write(&file, bytes).unwrap();
            self.from.git(&[
                "hash-object",
                "-t",
                kind,
                "-w",
                "--literally",
                file.to_str().unwrap(),
            ])
        }

        /// A folder with one entry, as git stores it.
        fn folder(&self, mode: &str, name: &str, id: &str) -> String {
            self.entries(&[(mode, name, id)])
        }

        fn entries(&self, entries: &[(&str, &str, &str)]) -> String {
            let mut bytes = Vec::new();
            for (mode, name, id) in entries {
                bytes.extend_from_slice(format!("{mode} {name}\0").as_bytes());
                for at in (0..id.len()).step_by(2) {
                    bytes.push(u8::from_str_radix(&id[at..at + 2], 16).unwrap());
                }
            }
            self.object("tree", &bytes)
        }

        fn head(&self) -> String {
            self.from.git(&["rev-parse", "HEAD"])
        }

        fn tree(&self) -> String {
            self.from.git(&["rev-parse", "HEAD^{tree}"])
        }
    }

    fn state(head: &str, staged: &str, files: &str) -> WorkState {
        WorkState {
            head: head.to_owned(),
            staged: staged.to_owned(),
            files: files.to_owned(),
            ..WorkState::default()
        }
    }

    #[tokio::test]
    async fn a_name_that_leaves_the_folder_or_reaches_gits_own_is_refused() {
        let ends = Ends::new();
        let hook = ends.object("blob", b"#!/bin/sh\ntouch /tmp/planted\n");
        let hooks = ends.folder("100755", "post-checkout", &hook);
        let before = ends.to.insides();
        for (mode, name, id) in [
            ("40000", ".git", &hooks),
            ("40000", ".GIT", &hooks),
            ("40000", "git~1", &hooks),
            ("40000", "..", &hooks),
            ("100644", "../out.txt", &hook),
            ("100644", "/tmp/out.txt", &hook),
            ("100644", ".", &hook),
            ("40000", ".g\u{200c}it", &hooks),
        ] {
            let bad = ends.folder(mode, name, id);
            let state = state(&ends.head(), &bad, &bad);
            let refused = ends
                .land_this(state, &[&bad, &hooks, &hook])
                .await
                .expect_err(name);
            assert!(!refused.is_empty());
            ends.nothing_left();
        }
        assert_eq!(ends.to.insides(), before, "none of it got in");
        // The same folder by a fine name lands.
        let good = ends.folder("40000", "hooks", &hooks);
        let place = ends
            .land_this(state(&ends.head(), &good, &good), &[&good, &hooks, &hook])
            .await
            .unwrap();
        assert!(Path::new(&place.path).join("hooks/post-checkout").exists());
    }

    #[tokio::test]
    async fn a_file_never_lands_through_a_link() {
        let ends = Ends::new();
        let outside = TempDir::new();
        let target = outside.path().to_str().unwrap();
        let link = ends.object("blob", target.as_bytes());
        let text = ends.object("blob", b"planted\n");
        let inner = ends.folder("100644", "planted.txt", &text);
        // One name that's both a link and a folder.
        let both = ends.entries(&[("120000", "way", &link), ("40000", "way", &inner)]);
        let refused = ends
            .land_this(
                state(&ends.head(), &both, &both),
                &[&both, &link, &inner, &text],
            )
            .await;
        assert!(refused.is_err());
        ends.nothing_left();

        // An ignored file under a link, and one that leaves the folder.
        let linked = ends.entries(&[("120000", "way", &link)]);
        for path in ["way/.env", "../.env", ".git/.env", "/tmp/.env"] {
            let sent = state(&ends.head(), &linked, &linked);
            let refused = ends
                .land_with(sent, &[&linked, &link], "", &[(path, "KEY=1\n")])
                .await
                .expect_err(path);
            assert!(refused.contains("ouldn't write"), "{refused}");
            ends.nothing_left();
        }
        assert!(files(outside.path()).is_empty(), "something got out");

        // The agent's folder is never one a link leads to.
        for inside in ["way", "../..", "/tmp", "way/../.."] {
            let sent = state(&ends.head(), &linked, &linked);
            let key_tree = ends.land_with(sent, &[&linked, &link], inside, &[]).await;
            let place = key_tree.unwrap();
            let record = ends.db.worktree(Path::new(&place.path));
            assert!(record.is_some());
            let cwd = ends.claimed_folder().await;
            assert_eq!(cwd, Path::new(&place.path), "{inside}");
        }
    }

    impl Ends {
        /// The folder the agent of the only landed work would run in.
        async fn claimed_folder(&self) -> PathBuf {
            let key = *lock(&self.lands.0.coming).keys().next().unwrap();
            let tree = self.lands.claim(key).await.unwrap();
            worktrees::discard(&self.db, &tree.path, &tree.record).await;
            tree.cwd
        }
    }

    #[tokio::test]
    async fn names_this_disk_cant_tell_apart_are_refused() {
        let ends = Ends::new();
        let one = ends.object("blob", b"one\n");
        let two = ends.object("blob", b"two\n");
        let twins = ends.entries(&[("100644", "Read.me", &one), ("100644", "read.me", &two)]);
        ends.to.git(&["config", "core.ignorecase", "true"]);
        let sent = state(&ends.head(), &twins, &twins);
        let refused = ends
            .land_this(sent, &[&twins, &one, &two])
            .await
            .unwrap_err();
        assert!(refused.contains("Read.me and read.me apart"), "{refused}");
        ends.nothing_left();
        // The card knows before the agent stops.
        let look = WorkLook {
            twins: Some(("Read.me".into(), "read.me".into())),
            ..ends.look(&[])
        };
        let said = landing(&look, &ends.at()).stays;
        assert!(matches!(said, Some(WorkStays::TwinNames { .. })));
        ends.to.git(&["config", "core.ignorecase", "false"]);
        assert_eq!(landing(&look, &ends.at()).stays, None);
    }

    #[tokio::test]
    async fn work_with_something_missing_broken_or_odd_gets_nowhere() {
        let ends = Ends::new();
        let (head, tree) = (ends.head(), ends.tree());
        let before = ends.to.insides();
        let absent = "1".repeat(40);
        // A folder that names a file that never came.
        let hollow = ends.folder("100644", "x", &absent);
        let refused = ends
            .land_this(state(&head, &tree, &hollow), &[&hollow])
            .await;
        assert!(refused.is_err());
        // A commit whose parent never came.
        let commit = format!(
            "tree {tree}\nparent {absent}\nauthor A <a@e.x> 1 +0000\ncommitter A <a@e.x> 1 \
             +0000\n\nx\n"
        );
        let orphan = ends.object("commit", commit.as_bytes());
        let refused = ends
            .land_this(state(&orphan, &tree, &tree), &[&orphan])
            .await;
        assert!(refused.is_err());
        let text = ends.object("blob", b"x\n");
        for state in [
            // A commit that's a folder, a folder that's a file, and names
            // that aren't git's.
            state(&tree, &tree, &tree),
            state(&head, &text, &tree),
            state("--all", &tree, &tree),
            state("HEAD", &tree, &tree),
            state(&absent, &tree, &tree),
        ] {
            assert!(ends.land_this(state, &[&text]).await.is_err());
        }
        ends.nothing_left();
        assert_eq!(ends.to.insides(), before);
    }

    #[tokio::test]
    async fn what_comes_out_different_is_taken_away_again() {
        let ends = Ends::new();
        let before = ends.branches();
        // A file the attributes there turn into another when it's written
        // and read back.
        ends.to.git(&["config", "filter.sly.smudge", "tr a b"]);
        ends.from.write(".gitattributes", "*.sly filter=sly\n");
        ends.from.write("x.sly", "aaa\n");
        let (work, landing) = ends.card();
        assert!(work.programs[0].there);
        let pack = ends.pack(None, &landing.has).await.unwrap();
        let expected = |trusted: Option<&str>| Expected {
            pack: pack.clone(),
            branch: "fix".into(),
            trusted: trusted.map(str::to_owned),
            at: ends.at(),
        };
        // It waits for your yes first.
        ends.send(expected(None)).await.unwrap();
        let refused = ends.land().await.unwrap_err();
        assert!(refused.contains("haven't agreed"), "{refused}");
        ends.nothing_left();
        let token = work.programs[0].token.as_str();
        ends.send(expected(Some(token))).await.unwrap();
        let refused = ends.land().await.unwrap_err();
        assert!(refused.contains("x.sly came out different"), "{refused}");
        ends.nothing_left();
        assert_eq!(ends.branches(), before);
    }
}

/// The planted programs are shell scripts, so these run on Unix.
#[cfg(unix)]
mod planted {
    use super::*;
    use crate::changes::tests::planted::Planted;

    /// Every hook git runs for what a move does, and the settings that run
    /// a program an option turns off.
    fn plant(repo: &Repo, planted: &Planted) {
        let hooks = repo.root.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        for hook in [
            "post-checkout",
            "post-index-change",
            "reference-transaction",
            "pre-auto-gc",
            "post-commit",
            "fsmonitor-watchman",
        ] {
            fs::copy(&planted.script, hooks.join(hook)).unwrap();
        }
        for name in [
            "core.fsmonitor",
            "core.pager",
            "diff.external",
            "core.sshCommand",
            "uploadpack.packObjectsHook",
            "diff.sly.command",
            "diff.sly.textconv",
        ] {
            repo.git(&["config", name, planted.path()]);
        }
        let _ = fs::remove_file(&planted.ran);
    }

    #[tokio::test]
    async fn no_program_either_repository_plants_runs() {
        let ends = Ends::new();
        ends.from.write(".gitattributes", "* diff=sly\n");
        ends.from.write("a.txt", "changed\n");
        ends.from.commit("its own");
        ends.from.write("log.txt", "changed\n");
        let here = Planted::new(&ends.from, "here");
        let there = Planted::new(&ends.to, "there");
        plant(&ends.from, &here);
        plant(&ends.to, &there);
        // It can fail: git runs the hook when nothing stops it.
        ends.from.git(&["commit", "-q", "--allow-empty", "-m", "x"]);
        assert!(here.ran(), "the planted hooks don't run at all");
        fs::remove_file(&here.ran).unwrap();
        // Without the setting that names a way to reach a server, which
        // waits for a yes as soon as a filter could use it.
        ends.carry().await.unwrap();
        assert!(!here.ran(), "a program on the device it left ran");
        assert!(!there.ran(), "a program on the device it went to ran");
        ends.lands.drop_work(IdempotencyKey::derive("move")).await;
        assert!(!there.ran(), "a program ran as it was cleared");
    }

    #[tokio::test]
    async fn filters_wait_for_your_yes_on_both_ends_and_a_changed_one_asks_again() {
        let ends = Ends::new();
        ends.from.write(".gitattributes", "*.txt filter=sly\n");
        ends.from.write("a.txt", "changed\n");
        ends.from.write("new.txt", "new\n");
        let here = Planted::new(&ends.from, "here");
        let there = Planted::new(&ends.to, "there");
        ends.from.git(&["config", "filter.sly.clean", here.path()]);
        ends.from.git(&["config", "filter.sly.required", "true"]);
        ends.to.git(&["config", "filter.sly.smudge", there.path()]);
        // A file git can only tell apart by reading it.
        ends.from.write("log.txt", "3\n");
        let (work, landing) = ends.card();
        assert!(work.files >= 3, "{}", work.files);
        let settings = |there: bool| {
            let found = work.programs.iter().find(|one| one.there == there);
            found.unwrap().settings.clone()
        };
        assert!(settings(false).contains(&format!("filter.sly.clean = {}", here.path())));
        assert!(settings(true).contains(&format!("filter.sly.smudge = {}", there.path())));
        assert!(!here.ran() && !there.ran(), "one ran for the card");
        let refused = ends.pack(None, &landing.has).await.unwrap_err();
        assert!(refused.contains("haven't agreed"), "{refused}");
        assert!(!here.ran(), "it ran before the yes");

        let token = work.programs.iter().find(|one| !one.there).unwrap();
        let other = Planted::new(&ends.from, "other");
        ends.from.git(&["config", "filter.sly.clean", other.path()]);
        let refused = ends
            .pack(Some(token.token.clone()), &landing.has)
            .await
            .unwrap_err();
        assert!(refused.contains("haven't agreed"), "{refused}");
        assert!(!other.ran(), "one you never saw ran");

        // With your yes git works as it does for you.
        ends.from.git(&["config", "filter.sly.clean", here.path()]);
        ends.carry().await.unwrap();
        assert!(here.ran() && there.ran());
    }

    #[tokio::test]
    async fn a_repository_whose_files_are_elsewhere_stays() {
        let ends = Ends::new();
        let secret = TempDir::new();
        fs::write(secret.path().join("key"), "secret\n").unwrap();
        let path = secret.path().to_str().unwrap();
        ends.from.git(&["config", "core.worktree", path]);
        let stays = ends.look(&[]).work.stays;
        assert!(matches!(
            stays,
            Some(WorkStays::Failed { reason }) if reason.contains("another folder")
        ));
    }
}

#[test]
fn where_work_lands_in_a_checkout_that_isnt_there_yet_is_where_it_lands_once_it_is() {
    let new = |starts: &str, whole| NewCheckout {
        bytes: 1000,
        files: 500,
        starts: Some(starts.into()),
        whole,
    };
    for (on, lands_on) in [("fix/login", "fix/login"), ("main", "main-2"), ("", "")] {
        let ends = Ends::new();
        match on {
            "" => drop(ends.from.git(&["checkout", "-q", "--detach"])),
            "main" => {}
            on => drop(ends.from.git(&["switch", "-q", "-c", on])),
        }
        ends.from.write("a.txt", "changed\n");
        ends.from.commit("its own");
        let look = ends.look(&[]);
        let fresh = ends.to.root.with_file_name("fresh");
        let at = Where {
            folder: fresh.clone(),
            ..ends.at()
        };
        let foreseen = landing_in_new(&look, &at, &new("main", false));
        assert!(foreseen.has.is_empty() && foreseen.stays.is_none());
        let place = foreseen.lands.clone().expect("it lands");
        if !on.is_empty() {
            assert_eq!(place.branch, lands_on);
        }
        assert!(!fresh.exists() && !ends.trees().exists(), "it only looks");

        // Now a clone is there.
        let (pushed, there) = (ends.to.root.to_str().unwrap(), fresh.to_str().unwrap());
        git_in(ends.to.temp.path(), &["clone", "-q", pushed, there]);
        let found = landing(&look, &at);
        assert!(!found.has.is_empty());
        assert_eq!(found.lands, Some(place), "from {on:?}");
        assert_eq!(found.limit_mb, foreseen.limit_mb);
    }

    // One made of the agent's own branches has its commits too.
    let ends = Ends::new();
    let look = ends.look(&[]);
    let all = landing_in_new(&look, &ends.at(), &new("main", true));
    assert_eq!(all.has, [look.head.as_str()]);
    // The disk has to hold the checkout, the worktree and the work.
    let big = NewCheckout {
        bytes: u64::MAX / 2,
        ..new("main", false)
    };
    let full = landing_in_new(&look, &ends.at(), &big).stays;
    assert!(matches!(full, Some(WorkStays::NoRoom { .. })), "{full:?}");
}

/// The steps in a container, each end in a work folder of its own.
mod inside {
    use super::*;
    use crate::guest::apart::{Asked, Said};
    use crate::guest::worktree::prepare;
    use crate::work::boxed::{serve, Inside, Step};
    use maxhq_protocol::guest::{WorkAnswer, WorkStep};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    /// A container with a checkout of the project in its work folder.
    pub(crate) struct Container {
        pub(crate) temp: TempDir,
        pub(crate) inside: Inside,
    }

    impl Container {
        /// One that cloned the bare repository at `remote`.
        async fn cloned(remote: &Path) -> Self {
            let temp = TempDir::new();
            let work = real(&temp).join("work");
            fs::create_dir(&work).unwrap();
            let url = format!("file://{}", remote.to_str().unwrap().replace('\\', "/"));
            git_in(&work, &["clone", "-q", &url, "repo"]);
            let inside = Self::open(&temp).await;
            Self { temp, inside }
        }

        async fn open(temp: &TempDir) -> Inside {
            let work = real(temp).join("work");
            Inside::open(&real(temp).join("moving"), work)
                .await
                .unwrap()
        }

        fn work(&self) -> PathBuf {
            real(&self.temp).join("work")
        }

        fn git(&self, args: &[&str]) -> String {
            git_in(&self.work().join("repo"), args)
        }

        async fn ask(&self, step: WorkStep) -> WorkAnswer {
            self.inside.answer(None, step).await
        }

        /// A worktree for an agent on `branch`, as its guest makes one.
        async fn agent(&self, branch: &str) -> PathBuf {
            let made = prepare(&self.work(), None, branch, None, None).await;
            PathBuf::from(made.unwrap().path)
        }

        fn trees(&self) -> Vec<String> {
            let trees = fs::read_dir(self.work().join(".worktrees")).into_iter();
            let names = trees.flatten().flatten().map(|tree| tree.file_name());
            let mut names: Vec<String> = names.map(|n| n.to_string_lossy().into_owned()).collect();
            names.sort();
            names
        }
    }

    /// The same project in two containers, with the remote they share.
    async fn two() -> (Container, Container, Repo) {
        let first = Repo::new();
        let remote = first.root.with_file_name("remote.git");
        let to = remote.to_str().unwrap();
        git_in(first.temp.path(), &["clone", "-q", "--bare", "repo", to]);
        let from = Container::cloned(&remote).await;
        let to = Container::cloned(&remote).await;
        (from, to, first)
    }

    const KEY: &str = "move";

    /// Takes the work in `cwd` from one to the other as a move does, and
    /// gives the branch it landed on.
    async fn carry(from: &Container, to: &Container, cwd: &Path) -> Result<String, String> {
        let key = IdempotencyKey::derive(KEY);
        let cwd = cwd.display().to_string();
        let look = |has: Vec<String>| WorkStep::Look {
            cwd: cwd.clone(),
            has,
            env: None,
            others: Vec::new(),
        };
        let WorkAnswer::Looked { look: first } = from.ask(look(Vec::new())).await else {
            panic!("it looks");
        };
        let landing = WorkStep::Landing {
            look: first,
            unproven: false,
        };
        let WorkAnswer::Landing { landing } = to.ask(landing).await else {
            panic!("it says where");
        };
        let place = landing
            .lands
            .unwrap_or_else(|| panic!("it stays: {:?}", landing.stays));
        let pack = WorkStep::Pack {
            key,
            cwd,
            has: landing.has,
            env: None,
        };
        let pack = match from.ask(pack).await {
            WorkAnswer::Packed { pack } => pack,
            other => panic!("{other:?}"),
        };
        let (total, state) = (total(&pack), pack.state.clone());
        let expect = WorkStep::Expect {
            key,
            pack,
            branch: place.branch.clone(),
            limit_mb: 1000,
            unproven: false,
        };
        let mut answer = to.ask(expect).await;
        loop {
            let offset = match answer {
                WorkAnswer::Taken { next, .. } if next == total => break,
                WorkAnswer::Taken { next, .. } => next,
                WorkAnswer::Refused { reason } => return Err(reason),
                other => panic!("{other:?}"),
            };
            let len = 100_000;
            let WorkAnswer::Part { data } = from.ask(WorkStep::Read { key, offset, len }).await
            else {
                panic!("it reads");
            };
            answer = to.ask(WorkStep::Write { key, offset, data }).await;
        }
        match to.ask(WorkStep::Land { key }).await {
            WorkAnswer::Landed { state: held, place } => {
                assert_eq!(held, state);
                Ok(place.branch)
            }
            WorkAnswer::Refused { reason } => Err(reason),
            other => panic!("{other:?}"),
        }
    }

    #[tokio::test]
    async fn work_lands_in_a_worktree_the_guest_finds_for_the_new_agent() {
        let (from, to, _remote) = two().await;
        let old = from.agent("fix/login").await;
        let write = |path: &str, text: &str| fs::write(old.join(path), text).unwrap();
        write("a.txt", "its own\n");
        git_in(&old, &["commit", "-q", "-a", "-m", "its own"]);
        write("a.txt", "staged\n");
        git_in(&old, &["add", "a.txt"]);
        write("a.txt", "changed\n");
        write("new.txt", "new\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            write("run.sh", "#!/bin/sh\n");
            let mode = std::fs::Permissions::from_mode(0o755);
            fs::set_permissions(old.join("run.sh"), mode).unwrap();
            symlink("a.txt", old.join("way")).unwrap();
        }
        // A container asks about no program its own repository names.
        from.git(&["config", "filter.sly.clean", "cat"]);
        to.git(&["config", "filter.sly.smudge", "cat"]);
        let before = (files(&old), status(&old), from.git(&["for-each-ref"]));
        assert_eq!(carry(&from, &to, &old).await.unwrap(), "fix/login");
        assert_eq!(
            (files(&old), status(&old), from.git(&["for-each-ref"])),
            before,
            "the old one is as it was"
        );
        assert_eq!(to.trees(), ["fix-login"]);
        #[cfg(unix)]
        assert_eq!(
            fs::read_link(to.work().join(".worktrees/fix-login/way")).unwrap(),
            Path::new("a.txt")
        );
        assert!(!to.inside.is_idle(), "it waits for its agent");
        let key = IdempotencyKey::derive(KEY);
        for _ in 0..2 {
            let claimed = to.ask(WorkStep::Claim { key }).await;
            let WorkAnswer::Claimed { branch, inside } = claimed else {
                panic!("{claimed:?}");
            };
            assert_eq!((branch.as_str(), inside.as_str()), ("fix/login", ""));
        }
        // That's where the guest has a new agent on that branch start.
        let new = to.agent("fix/login").await;
        assert_eq!(files(&new), files(&old));
        assert_eq!(status(&new), status(&old));
        assert_eq!(to.trees().len(), 1);
        // A start that failed takes all of it away again.
        assert_eq!(to.ask(WorkStep::Drop { key }).await, WorkAnswer::Done);
        assert_eq!(to.trees(), Vec::<String>::new());
        assert_eq!(to.git(&["branch", "--format=%(refname:short)"]), "main");
        assert!(to.inside.is_idle());
    }

    #[tokio::test]
    async fn where_work_lands_in_a_new_container_is_where_its_guest_lands_it() {
        for (on, lands_on) in [("fix/login", "fix/login"), ("main", "main-2")] {
            let (from, to, _remote) = two().await;
            // The agent on the branch the checkout itself is on works in it.
            let old = if on == "main" {
                from.work().join("repo")
            } else {
                from.agent(on).await
            };
            fs::write(old.join("new.txt"), "new\n").unwrap();
            let cwd = old.display().to_string();
            let step = WorkStep::Look {
                cwd,
                has: Vec::new(),
                env: None,
                others: Vec::new(),
            };
            let WorkAnswer::Looked { look } = from.ask(step).await else {
                panic!("it looks");
            };
            // What a device foresees before the container is there.
            let at = Where {
                folder: to.work(),
                home: Home::Container(to.work()),
                kept: ProjectWorktrees::default(),
                limit_mb: 1000,
                unproven: false,
                now: Timestamp(1),
            };
            let new = NewCheckout {
                bytes: 0,
                files: 0,
                starts: Some("main".into()),
                whole: false,
            };
            let foreseen = landing_in_new(&look, &at, &new);
            assert_eq!(foreseen.boxed, Some(true));
            let place = foreseen.lands.expect("it lands");
            assert_eq!(place.branch, lands_on);
            let step = WorkStep::Landing {
                look,
                unproven: false,
            };
            let WorkAnswer::Landing { landing } = to.ask(step).await else {
                panic!("it says where");
            };
            assert_eq!(landing.lands, Some(place), "from {on}");
        }
    }

    #[tokio::test]
    async fn a_folder_thats_taken_there_gets_another_branch() {
        let (from, to, _remote) = two().await;
        // Both branches would go in `fix-login`.
        to.agent("fix-login").await;
        let old = from.agent("fix/login").await;
        fs::write(old.join("new.txt"), "new\n").unwrap();
        assert_eq!(carry(&from, &to, &old).await.unwrap(), "fix/login-2");
        assert_eq!(to.trees(), ["fix-login", "fix-login-2"]);
    }

    #[tokio::test]
    async fn what_a_process_that_stopped_left_goes_and_a_claimed_worktree_stays() {
        let (from, mut to, _remote) = two().await;
        let old = from.agent("fix").await;
        fs::write(old.join("new.txt"), "new\n").unwrap();
        for claims in [false, true] {
            carry(&from, &to, &old).await.unwrap();
            if claims {
                let key = IdempotencyKey::derive(KEY);
                to.ask(WorkStep::Claim { key }).await;
            }
            to.inside = Container::open(&to.temp).await;
            assert_eq!(to.trees().len(), usize::from(claims));
            let branches = to.git(&["branch", "--list", "fix"]);
            assert_eq!(branches.is_empty(), !claims, "{branches}");
        }
    }

    #[tokio::test]
    async fn the_process_answers_each_line_and_ends_once_its_idle() {
        let (from, _to, _remote) = two().await;
        let cwd = from.agent("fix").await;
        let (ours, theirs) = tokio::io::duplex(1 << 20);
        let (read, write) = tokio::io::split(theirs);
        let quiet = Duration::from_millis(300);
        let serving = tokio::spawn(serve(std::sync::Arc::new(from.inside), read, write, quiet));
        let (read, mut write) = tokio::io::split(ours);
        for req in 1..=2 {
            let asked = Asked {
                req,
                ask: Step {
                    repo: None,
                    step: WorkStep::Look {
                        cwd: cwd.display().to_string(),
                        has: Vec::new(),
                        env: None,
                        others: Vec::new(),
                    },
                },
            };
            let mut line = serde_json::to_vec(&asked).unwrap();
            line.push(b'\n');
            write.write_all(&line).await.unwrap();
        }
        let mut lines = BufReader::new(read).lines();
        let mut heard = Vec::new();
        for _ in 0..2 {
            let line = lines.next_line().await.unwrap().unwrap();
            let said: Said<WorkAnswer> = serde_json::from_str(&line).unwrap();
            assert!(matches!(said.answer, WorkAnswer::Looked { look } if look.boxed));
            heard.push(said.req);
        }
        heard.sort_unstable();
        assert_eq!(heard, [1, 2]);
        let ended = tokio::time::timeout(Duration::from_secs(30), serving).await;
        ended.expect("it ends by itself").unwrap().unwrap();
    }
}
