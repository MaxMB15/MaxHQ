// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a second review lost with a worktree that looked finished: each of
//! these has to keep it, or to come back.

use super::*;
use crate::testing::lock_skills;

/// Runs git in `tree` and lets it look untouched again.
fn quietly(tree: &Path, args: &[&str]) {
    git_in(tree, args);
    rest(tree);
}

fn write_in(tree: &Path, name: &str, text: &str) {
    let path = tree.join(name);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn holds(name: &str) -> Reason {
    Reason::Holds {
        names: vec![name.to_owned()],
    }
}

fn only_here(names: &[&str]) -> Reason {
    Reason::IgnoredFiles {
        names: names.iter().map(|name| (*name).to_owned()).collect(),
        more: 0,
    }
}

#[tokio::test]
async fn files_in_a_submodules_folder_that_was_never_set_up_keep_it() {
    let bench = Bench::new();
    let other = Repo::new();
    let from = other.root.to_str().unwrap();
    bench
        .repo
        .git(&["submodule", "add", "-q", from, "vendor/lib"]);
    bench.repo.commit("a submodule");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    write_in(&tree, "vendor/lib/patched.c", "mine\n");
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [holds("vendor/lib/")]);
}

#[tokio::test]
async fn work_in_a_virtual_environment_is_named() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    // As uv makes one, with a rule that hides all of it from git.
    for (name, text) in [
        ("experiment/pyvenv.cfg", "home = /usr/bin\n"),
        ("experiment/.gitignore", "*\n"),
        ("experiment/bin/python", ""),
        ("experiment/lib/python3/site-packages/dep.py", ""),
        ("experiment/lib/python3/site-packages/_virtualenv.py", "x\n"),
    ] {
        write_in(&tree, name, text);
    }
    // A package lists what it put elsewhere, with each file's size.
    let info = "experiment/lib/python3/site-packages/dep-1.0.dist-info";
    let record = "dep.py,sha256=x,0\ndep-1.0.dist-info/RECORD,,\n\
                  \"part,two.py\",sha256=x,1\n../../../bin/dep,sha256=x,4\n\
                  ../../../share/man/man1/dep.1,,\n";
    for (name, text) in [
        (format!("{info}/RECORD").as_str(), record),
        ("experiment/lib/python3/site-packages/part,two.py", "2"),
        ("experiment/bin/dep", "run\n"),
        ("experiment/share/man/man1/dep.1", "a page\n"),
        ("experiment/bin/activate", "export VIRTUAL_ENV\n"),
        ("experiment/bin/activate.fish", "set -gx PATH $PATH\n"),
    ] {
        write_in(&tree, name, text);
    }
    rest(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    // What people keep in the folder they made one in, or change in it.
    let mine = [
        ("experiment/analysis.py", "mine\n"),
        ("experiment/bin/activate", "export API_KEY=mine\n"),
        ("experiment/bin/dep", "changed\n"),
        ("experiment/bin/deploy.sh", "mine\n"),
        ("experiment/lib/helpers.py", "mine\n"),
        ("experiment/lib/python/mine.py", "mine\n"),
        ("experiment/lib/python3/notes.md", "mine\n"),
        ("experiment/lib/python3/site-packages/dep.py", "patched\n"),
        ("experiment/lib/python3/site-packages/module/a.py", "mine\n"),
        ("experiment/share/data.json", "mine\n"),
        ("experiment/src/dep/patched.py", "mine\n"),
    ];
    for (name, text) in mine {
        write_in(&tree, name, text);
    }
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    let (named, more) = mine.split_at(MAX_CLEAN_UP_NAMES);
    let names = named.iter().map(|(name, _)| (*name).to_owned()).collect();
    let more = u32::try_from(more.len()).unwrap();
    assert_eq!(reasons, [Reason::IgnoredFiles { names, more }]);
}

#[tokio::test]
async fn a_package_being_patched_is_work() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    package_in(&tree);
    let patched = "node_modules/.pnpm_patches/pkg@1.0.0/index.js";
    write_in(&tree, patched, "mine\n");
    rested(&tree, 30);
    let row = bench.row(&tree).await;
    assert_eq!(row.reasons, [only_here(&[patched])]);
    bench.clean_up.clear(&tree).await.unwrap();
    assert!(tree.join(patched).exists() && !tree.join("node_modules/pkg").exists());
}

#[tokio::test]
async fn a_skill_changed_where_maxhq_put_it_is_named() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    fs::write(bench.repo.root.join(".git/info/exclude"), ".maxhq/\n").unwrap();
    for name in ["lint", "ship"] {
        write_in(&tree, &format!(".maxhq/skills/{name}/SKILL.md"), name);
    }
    lock_skills(&tree);
    rest(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    write_in(&tree, ".maxhq/skills/ship/SKILL.md", "better\n");
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [only_here(&[".maxhq/skills/ship/SKILL.md"])]);
    // The same for the lock itself, by which nothing is known then.
    write_in(&tree, ".maxhq/skills.lock.json", "{}");
    let names = [".maxhq/skills.lock.json", ".maxhq/skills/lint/SKILL.md"];
    let all = [&names[..], &[".maxhq/skills/ship/SKILL.md"]].concat();
    rest(&tree);
    assert_eq!(bench.row(&tree).await.reasons, [only_here(&all)]);
}

#[tokio::test]
async fn a_repository_in_what_a_tool_made_keeps_it_and_isnt_cleared() {
    let bench = Bench::new();
    for (name, place) in [
        ("packages", "node_modules/dep"),
        ("swift", ".build/checkouts/dep"),
        ("rust", "target/debug/build/dep-1/out/dep"),
    ] {
        let tree = bench.finished(name);
        package_in(&tree);
        build_in(&tree);
        write_in(&tree, ".build/workspace-state.json", "{}");
        let clone = tree.join(place);
        fs::create_dir_all(&clone).unwrap();
        git_in(&clone, &["init", "-q"]);
        commit_in(&clone, "work.txt", "work\n");
        rested(&tree, 30);
        let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
        assert!(
            reasons.contains(&holds(&format!("{place}/"))),
            "{reasons:?}"
        );
        let _ = bench.clean_up.clear(&tree).await;
        assert!(clone.join("work.txt").exists(), "{place}");
    }
}

#[tokio::test]
async fn a_repository_in_a_folder_git_has_files_of_keeps_it() {
    let bench = Bench::new();
    bench.repo.write("packages/lib/src/a.js", "a\n");
    bench.repo.commit("a package");
    bench.repo.git(&["push", "-q", "origin", "main"]);
    let tree = bench.finished("fix");
    git_in(&tree.join("packages/lib"), &["init", "-q"]);
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [holds("packages/lib/")]);
}

#[tokio::test]
async fn a_link_in_the_main_checkout_that_leads_here_is_no_copy() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    write_in(&tree, "notes/plan.md", "mine\n");
    maxhq_core::fs_ext::symlink(tree.join("notes"), bench.repo.root.join("notes")).unwrap();
    rest(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::Suggested).await;
    assert_eq!(reasons, [only_here(&["notes/plan.md"])]);
}

#[tokio::test]
async fn commits_are_found_however_git_keeps_its_refs() {
    let bench = Bench::new();
    let migrate = Command::new("git")
        .arg("-C")
        .arg(&bench.repo.root)
        .args(["refs", "migrate", "--ref-format=reftable"])
        .env_remove("GIT_DIR")
        .stderr(Stdio::null())
        .status();
    if !migrate.is_ok_and(|status| status.success()) {
        // An older git has no tables.
        return;
    }
    let tree = bench.finished("fix");
    age_tables(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.standing, CleanUpStanding::Certain, "{:?}", row.reasons);
    assert_eq!(row.branch.as_deref(), Some("fix"));
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "try.txt", "a try\n");
    git_in(&tree, &["checkout", "-q", "fix"]);
    rest(&tree);
    let row = bench.row(&tree).await;
    assert_eq!(row.reasons, [Reason::Recent], "its tables say when");
    age_tables(&tree);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NoBranch { commits: 1 }]);
}

fn age_tables(tree: &Path) {
    let git = PathBuf::from(git_in(tree, &["rev-parse", "--absolute-git-dir"]));
    let then = SystemTime::now() - Duration::from_secs(5 * DAY);
    set_modified(&git.join("reftable/tables.list"), then).unwrap();
    rest(tree);
}

#[tokio::test]
async fn a_worktree_with_no_log_is_nobodys_to_judge() {
    let bench = Bench::new();
    bench
        .repo
        .git(&["config", "core.logAllRefUpdates", "false"]);
    let tree = bench.finished("fix");
    let reasons = bench.unsure(&tree, CleanUpStanding::LookFirst).await;
    assert!(unknown(&reasons), "{reasons:?}");
}

#[tokio::test]
async fn a_ref_that_only_it_has_keeps_it() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    let empty = git_in(&tree, &["rev-parse", "HEAD^{tree}"]);
    let saved = git_in(&tree, &["commit-tree", &empty, "-m", "saved"]);
    quietly(&tree, &["update-ref", "SAVED_HEAD", &saved]);
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NoBranch { commits: 1 }]);
    // Before 2.45 git can't list it, and its file says the same.
    let git = PathBuf::from(git_in(&tree, &["rev-parse", "--absolute-git-dir"]));
    if git.join("SAVED_HEAD").exists() {
        fs::write(git.join("FETCH_HEAD"), format!("{empty}\tnot-for-merge\n")).unwrap();
        assert!(hold::root_refs(&git).unwrap().contains(&saved));
        assert!(!hold::root_refs(&git).unwrap().contains(&empty));
    }
}

#[tokio::test]
async fn commits_only_a_remote_branch_names_are_kept_when_that_goes() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    git_in(&tree, &["checkout", "-q", "--detach"]);
    commit_in(&tree, "wip.txt", "wip\n");
    let wip = git_in(&tree, &["rev-parse", "HEAD"]);
    git_in(&tree, &["push", "-q", "origin", "HEAD:refs/heads/wip"]);
    quietly(&tree, &["checkout", "-q", "fix"]);
    // Nobody here would know when that branch goes.
    let reasons = bench.stays(&tree, CleanUpStanding::LookFirst).await;
    assert_eq!(reasons, [Reason::NoBranch { commits: 1 }]);
    bench.hold(&tree).await.unwrap();
    bench.repo.git(&["push", "-q", "origin", ":refs/heads/wip"]);
    bench.repo.git(&["fetch", "-q", "--prune"]);
    bench.repo.git(&["gc", "-q", "--prune=now"]);
    bench.repo.git(&["cat-file", "-e", &wip]);
}

#[tokio::test]
async fn a_deleted_branch_keeps_the_commits_its_log_named() {
    let bench = Bench::new();
    let repo = &bench.repo;
    repo.git(&["branch", "old", "main"]);
    let commit = repo.git(&["rev-parse", "main"]);
    let empty = repo.git(&["rev-parse", "HEAD^{tree}"]);
    let first = repo.git(&["commit-tree", &empty, "-m", "a first try"]);
    repo.git(&["update-ref", "refs/heads/old", &first]);
    repo.git(&["update-ref", "refs/heads/old", &commit]);
    let one = MergedBranch {
        name: "old".into(),
        commit,
    };
    bench
        .clean_up
        .delete_branch(&repo.root, &one)
        .await
        .unwrap();
    let tidy = || {
        repo.git(&["reflog", "expire", "--expire=now", "--all"]);
        repo.git(&["gc", "-q", "--prune=now"]);
    };
    tidy();
    repo.git(&["cat-file", "-e", &first]);
    // It comes back without its log, so they're kept on.
    let id = bench.removed()[0].id.clone();
    bench.clean_up.bring_back(&id, false).await.unwrap();
    assert!(bench.has_branch("old") && bench.removed().is_empty());
    assert!(bench.clean_up.bring_back(&id, false).await.is_err());
    tidy();
    repo.git(&["cat-file", "-e", &first]);

    // Until the note had its time.
    let rows = &bench.clean_up.inner.rows;
    let mut old = rows.removal(&id).unwrap();
    old.shown.at = Timestamp(Timestamp::now().0 - 91 * DAY * 1_000);
    rows.removing(&old).unwrap();
    hold::forget_branches(bench.db()).await;
    assert!(rows.removal(&id).is_none());
    let kept = ["for-each-ref", "refs/maxhq/kept"];
    assert_eq!(repo.git(&kept), "");
}

#[tokio::test]
async fn what_turned_up_after_the_last_look_is_named_and_comes_back() {
    let bench = Bench::new();
    let tree = bench.finished("fix");
    write_in(&tree, ".env", "KEY=1\n");
    rest(&tree);
    bench.look().await;
    let found = bench.clean_up.again(&tree).await.unwrap();
    write_in(&tree, "notes/idea.md", "mine\n");
    fs::write(tree.join("fix.txt"), "more\n").unwrap();
    let ask = hold::Ask {
        repo: &bench.repo.root,
        path: &tree,
        bytes: None,
        by_itself: true,
        half_made: false,
        agents: Vec::new(),
        session: None,
    };
    let gone = hold::hold(bench.db(), ask).await.unwrap();
    bench.clean_up.name_new(&gone.id, found).await;
    let [row] = &bench.removed()[..] else {
        panic!("it isn't on the list");
    };
    // Not the file it knew of.
    assert_eq!(row.turned_up, ["notes/idea.md", "fix.txt"]);
    bench.clean_up.bring_back(&gone.id, false).await.unwrap();
    assert!(tree.join("notes/idea.md").exists());
    assert_eq!(fs::read_to_string(tree.join("fix.txt")).unwrap(), "more\n");
}
