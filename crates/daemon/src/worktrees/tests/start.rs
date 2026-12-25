// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Where a new worktree starts, against a real remote that someone else
//! pushes to: behind it, ahead of it, both, without one, and when it can't
//! be reached.

use std::net::TcpListener;

use super::*;
use crate::changes::tests::git_in;
#[cfg(unix)]
use crate::changes::tests::planted::Planted;

/// Long enough for a real fetch from a folder on a busy computer.
const PLENTY: Duration = Duration::from_secs(60);

/// A bench whose remote someone else pushes to from a clone of their own.
struct Shared {
    bench: Bench,
    remote: PathBuf,
    other: PathBuf,
}

impl Shared {
    fn new() -> Self {
        let bench = Bench::new();
        let temp = bench.repo.root.parent().unwrap();
        let remote = temp.join("remote.git");
        let other = temp.join("other");
        // A bare one made without -b names master, whatever was pushed.
        bench.repo.git(&[
            "--git-dir",
            remote.to_str().unwrap(),
            "symbolic-ref",
            "HEAD",
            "refs/heads/main",
        ]);
        bench.repo.git(&[
            "clone",
            "-q",
            remote.to_str().unwrap(),
            other.to_str().unwrap(),
        ]);
        Self {
            bench,
            remote,
            other,
        }
    }

    /// Someone else pushes a commit with the file `name` to `branch`.
    fn pushed(&self, branch: &str, name: &str) {
        fs::write(self.other.join(name), "theirs\n").unwrap();
        git_in(&self.other, &["add", "-A"]);
        git_in(&self.other, &["commit", "-q", "-m", name]);
        let to = format!("HEAD:refs/heads/{branch}");
        git_in(&self.other, &["push", "-q", "origin", &to]);
    }

    /// You commit the file `name` here and don't push it.
    fn committed(&self, name: &str) {
        self.bench.repo.write(name, "mine\n");
        self.bench.repo.commit(name);
    }

    fn ask(&self, branch: &str, base: Option<&str>) -> Ask {
        let mut ask = self.bench.ask(branch);
        ask.new.base = base.map(str::to_owned);
        ask.fetch = Some(PLENTY);
        ask
    }

    async fn made(&self, branch: &str, base: Option<&str>) -> Tree {
        self.bench.made(self.ask(branch, base)).await
    }

    /// Takes the remote away, as a network that's down does.
    fn offline(&self) {
        fs::rename(&self.remote, self.remote.with_extension("away")).unwrap();
    }
}

fn has(tree: &Tree, name: &str) -> bool {
    tree.path.join(name).exists()
}

fn said(tree: &Tree) -> &str {
    tree.said.as_deref().unwrap_or_default()
}

#[tokio::test]
async fn a_checkout_thats_behind_starts_its_worktrees_from_the_remotes_newest_commit() {
    let shared = Shared::new();
    shared.pushed("main", "new.txt");
    let git = &shared.bench.repo;
    let before = git.git(&["rev-parse", "main"]);

    let tree = shared.made("fresh", None).await;
    assert!(has(&tree, "new.txt"), "it starts from last week's main");
    assert_eq!(tree.said, None);
    // The branch here stays where it was, and the new one follows nothing.
    assert_eq!(git.git(&["rev-parse", "main"]), before);
    assert!(!git.root.join("new.txt").exists());
    let follows = ["for-each-ref", "--format=%(upstream)", "refs/heads/fresh"];
    assert_eq!(git.git(&follows), "");

    // So does one you picked by its name here.
    shared.pushed("main", "newer.txt");
    let tree = shared.made("picked", Some("main")).await;
    assert!(has(&tree, "newer.txt"));
    assert_eq!(tree.said, None);
}

#[tokio::test]
async fn commits_that_arent_pushed_are_never_left_out() {
    let shared = Shared::new();
    shared.committed("mine.txt");
    let tree = shared.made("ahead", None).await;
    assert!(has(&tree, "mine.txt"));
    assert_eq!(
        said(&tree),
        "This worktree starts from main on this device, which has 1 commit that origin/main \
         doesn't."
    );

    // Both moved on.
    shared.pushed("main", "new.txt");
    let tree = shared.made("both", None).await;
    assert!(has(&tree, "mine.txt") && !has(&tree, "new.txt"));
    assert!(
        said(&tree).ends_with("origin/main has 1 commit it goes without."),
        "{}",
        said(&tree)
    );

    // The remote's branch by its own name is what you get.
    let tree = shared.made("theirs", Some("origin/main")).await;
    assert!(!has(&tree, "mine.txt") && has(&tree, "new.txt"));
    assert_eq!(tree.said, None);
}

#[tokio::test]
async fn a_commit_a_tag_or_a_branch_only_you_have_needs_no_remote() {
    let shared = Shared::new();
    let git = &shared.bench.repo;
    let first = git.git(&["rev-parse", "HEAD"]);
    git.git(&["tag", "v1"]);
    git.git(&["switch", "-q", "-c", "mine"]);
    shared.committed("mine.txt");
    git.git(&["switch", "-q", "main"]);
    shared.pushed("main", "new.txt");
    // A fetch would fail now, and say so.
    shared.offline();

    for (branch, base, mine) in [
        ("from-commit", first.as_str(), false),
        ("from-tag", "v1", false),
        ("from-back", "mine~1", false),
        ("from-mine", "mine", true),
    ] {
        let tree = shared.made(branch, Some(base)).await;
        assert_eq!(has(&tree, "mine.txt"), mine, "{base}");
        assert!(!has(&tree, "new.txt"), "{base}");
        assert_eq!(tree.said, None, "{base}");
    }
    // A worktree on a branch that's here takes it as it is.
    let tree = shared.made("mine", None).await;
    assert!(has(&tree, "mine.txt"));
    assert_eq!(tree.said, None);
}

#[tokio::test]
async fn a_repository_without_a_remote_starts_from_whats_here() {
    let bench = Bench::new();
    bench.repo.git(&["remote", "remove", "origin"]);
    bench.repo.write("mine.txt", "mine\n");
    bench.repo.commit("mine");
    let mut ask = bench.ask("alone");
    ask.fetch = Some(PLENTY);
    let tree = bench.made(ask).await;
    assert!(has(&tree, "mine.txt"));
    assert_eq!(tree.said, None);
}

#[tokio::test]
async fn a_branch_only_the_remote_has_comes_as_it_is_there_now() {
    let shared = Shared::new();
    shared.pushed("theirs", "one.txt");
    // Not even its name is here yet.
    let tree = shared.made("new", Some("origin/theirs")).await;
    assert!(has(&tree, "one.txt"));

    shared.pushed("theirs", "two.txt");
    let tree = shared.made("theirs", None).await;
    assert!(has(&tree, "two.txt"));
    let follows = [
        "for-each-ref",
        "--format=%(upstream:short)",
        "refs/heads/theirs",
    ];
    assert_eq!(shared.bench.repo.git(&follows), "origin/theirs");

    let nowhere = shared.ask("other", Some("origin/nowhere"));
    let refused = make(&shared.bench.db, nowhere).await.unwrap_err();
    assert!(
        refused.starts_with("origin/nowhere isn't here yet"),
        "{refused}"
    );
}

#[tokio::test]
async fn a_remote_that_cant_be_reached_holds_nothing_up_and_says_so() {
    let shared = Shared::new();
    shared.pushed("main", "new.txt");
    shared.offline();
    let tree = shared.made("offline", None).await;
    assert!(!has(&tree, "new.txt"));
    let start = "This worktree starts from origin/main as it was last fetched here. MaxHQ \
                 couldn't fetch origin/main: git says: ";
    assert!(said(&tree).starts_with(start), "{}", said(&tree));

    // One that takes the call and never answers.
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("git://{}/repo.git", silent.local_addr().unwrap());
    let git = &shared.bench.repo;
    git.git(&["remote", "set-url", "origin", &url]);
    let mut ask = shared.ask("slow", None);
    ask.fetch = Some(Duration::from_millis(500));
    let started = Instant::now();
    let tree = shared.bench.made(ask).await;
    assert!(started.elapsed() < PLENTY, "it waited for the remote");
    assert!(
        said(&tree).ends_with("MaxHQ couldn't fetch origin/main: git took too long."),
        "{}",
        said(&tree)
    );
    let left = fs::read_dir(git.root.join(".git/refs/remotes/origin")).unwrap();
    for one in left.flatten() {
        assert_ne!(one.path().extension(), Some("lock".as_ref()));
    }
}

#[tokio::test]
async fn with_the_setting_off_nothing_is_fetched_or_said() {
    let shared = Shared::new();
    shared.pushed("main", "new.txt");
    let mut ask = shared.ask("off", None);
    ask.fetch = None;
    let tree = shared.bench.made(ask).await;
    assert!(!has(&tree, "new.txt"));
    assert_eq!(tree.said, None);
}

#[cfg(unix)]
#[tokio::test]
async fn a_fetch_brings_the_one_branch_and_changes_nothing_else() {
    let shared = Shared::new();
    let git = &shared.bench.repo;
    shared.pushed("other", "other.txt");
    git.git(&["fetch", "-q", "origin"]);
    let other = git.git(&["rev-parse", "origin/other"]);
    fs::remove_file(git.root.join(".git/FETCH_HEAD")).unwrap();
    shared.pushed("other", "more.txt");
    git_in(&shared.other, &["tag", "v9"]);
    git_in(&shared.other, &["push", "-q", "origin", "v9"]);
    git_in(&shared.other, &["push", "-q", "origin", ":refs/heads/gone"]);
    // A hook of the repository's own that would run as the branch moves.
    let hook = Planted::new(git, "hook");
    let to = git.root.join(".git/hooks/reference-transaction");
    fs::create_dir_all(to.parent().unwrap()).unwrap();
    fs::copy(hook.path(), &to).unwrap();
    fsmode::set_mode(&to, 0o755).unwrap();
    git.git(&["config", "fetch.prune", "true"]);
    git.git(&["config", "remote.origin.tagOpt", "--tags"]);

    shared.pushed("main", "new.txt");
    let tree = shared.made("one", None).await;
    assert!(has(&tree, "new.txt"));
    assert_eq!(git.git(&["rev-parse", "origin/other"]), other);
    assert_eq!(git.git(&["tag", "--list"]), "");
    assert!(!git.root.join(".git/FETCH_HEAD").exists());
    assert!(!hook.ran(), "a hook ran");
}

/// A repository's config can have every fetch write its own branches and
/// tags too, as a mirror's does, where work that isn't pushed would go.
#[tokio::test]
async fn whatever_a_repository_fetches_into_only_the_remotes_branch_moves() {
    let heads = [("remote.origin.fetch", "+refs/heads/*:refs/heads/*")];
    let mirror = [
        ("remote.origin.fetch", "+refs/*:refs/*"),
        ("remote.origin.mirror", "true"),
    ];
    let tags = [
        ("remote.origin.fetch", "+refs/tags/*:refs/tags/*"),
        ("remote.origin.tagOpt", "--tags"),
        ("remote.origin.prune", "true"),
        ("remote.origin.pruneTags", "true"),
        ("fetch.prune", "true"),
        ("fetch.pruneTags", "true"),
    ];
    let head = [("remote.origin.followRemoteHEAD", "always")];
    for config in [&heads[..], &mirror, &tags, &head, &[]] {
        let shared = Shared::new();
        let git = &shared.bench.repo;
        // Git leaves a branch that's checked out alone, so this one isn't.
        shared.committed("mine.txt");
        git.git(&["branch", "only-here"]);
        git.git(&["tag", "mine"]);
        git.git(&["switch", "-q", "-c", "elsewhere"]);
        for (name, value) in config {
            git.git(&["config", name, value]);
        }
        shared.pushed("other", "other.txt");
        git_in(&shared.other, &["tag", "theirs"]);
        git_in(&shared.other, &["push", "-q", "origin", "theirs"]);
        shared.pushed("main", "new.txt");
        // Every name but the two that a start may write.
        let refs = || {
            let format = "--format=%(refname) %(objectname) %(symref)";
            let listed = git.git(&["for-each-ref", format]);
            let ours = |line: &&str| {
                !line.starts_with("refs/remotes/origin/main ")
                    && !line.starts_with("refs/heads/started ")
            };
            let kept: Vec<String> = listed.lines().filter(ours).map(str::to_owned).collect();
            kept
        };
        let before = refs();

        let tree = shared.made("started", None).await;
        assert_eq!(refs(), before, "{config:?}");
        assert!(has(&tree, "mine.txt"), "{config:?}");
        assert_eq!(
            said(&tree),
            "This worktree starts from main on this device, which has 1 commit that origin/main \
             doesn't. origin/main has 2 commits it goes without.",
            "{config:?}"
        );
    }
}

#[tokio::test]
async fn a_remotes_branch_that_stands_for_yours_isnt_written_through() {
    let shared = Shared::new();
    let git = &shared.bench.repo;
    shared.committed("mine.txt");
    git.git(&["switch", "-q", "-c", "elsewhere"]);
    git.git(&[
        "symbolic-ref",
        "refs/remotes/origin/main",
        "refs/heads/main",
    ]);
    let before = git.git(&["rev-parse", "main"]);
    shared.pushed("main", "new.txt");
    let tree = shared.made("started", None).await;
    assert_eq!(git.git(&["rev-parse", "main"]), before);
    assert!(has(&tree, "mine.txt"));
    assert!(
        said(&tree).ends_with("it only stands for refs/heads/main here."),
        "{}",
        said(&tree)
    );
}

/// An agent can write a repository's config, and a fetch runs outside any
/// sandbox with your sign-ins.
#[cfg(unix)]
#[tokio::test]
async fn a_repository_that_says_how_to_fetch_isnt_fetched() {
    for name in [
        "core.sshCommand",
        "core.askPass",
        "core.gitProxy",
        "core.alternateRefsCommand",
        "credential.helper",
        "credential.https://git.example.helper",
        "remote.origin.uploadpack",
        "remote.origin.vcs",
        "remote.origin.proxy",
        "http.proxy",
        "http.https://git.example/.sslVerify",
        "protocol.ext.allow",
        "fetch.bundleURI",
    ] {
        let shared = Shared::new();
        shared.pushed("main", "new.txt");
        let git = &shared.bench.repo;
        let program = Planted::new(git, "fetches");
        git.git(&["config", name, program.path()]);
        let tree = shared.made("safe", None).await;
        assert!(!has(&tree, "new.txt"), "{name}");
        assert!(!program.ran(), "{name}");
        assert!(
            said(&tree).contains("own git settings say how to fetch"),
            "{name}: {}",
            said(&tree)
        );
    }
    // What only names the remote or tunes the transfer is fine.
    let shared = Shared::new();
    shared.pushed("main", "new.txt");
    let git = &shared.bench.repo;
    git.git(&["config", "http.postBuffer", "1000000"]);
    git.git(&["config", "credential.username", "me"]);
    let tree = shared.made("fine", None).await;
    assert!(has(&tree, "new.txt"), "{}", said(&tree));
}
