// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Reads of real repositories: what shows, what stays untouched, and that
//! no program the repository names runs.

use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::process::Command;

use super::*;
use crate::testing::TempDir;

/// A repository with one commit, on branch `main`.
pub(crate) struct Repo {
    pub(crate) temp: TempDir,
    pub(crate) root: PathBuf,
}

impl Repo {
    pub(crate) fn new() -> Self {
        let temp = TempDir::new();
        let root = real(&temp).join("repo");
        fs::create_dir(&root).unwrap();
        let repo = Self { temp, root };
        repo.git(&["init", "-q", "-b", "main"]);
        // A newer git tidies up after a commit in the background, which
        // writes in `.git` while a test looks there.
        repo.git(&["config", "maintenance.auto", "false"]);
        repo.git(&["config", "gc.auto", "0"]);
        repo.write("a.txt", "one\ntwo\nthree\n");
        repo.write("move me.txt", "keep\nthis\ntext\nas\nit\nis\n");
        repo.write("gone.txt", "bye\n");
        repo.commit("first");
        repo
    }

    pub(crate) fn git(&self, args: &[&str]) -> String {
        git_in(&self.root, args)
    }

    pub(crate) fn write(&self, path: &str, text: &str) {
        let path = self.root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    pub(crate) fn commit(&self, what: &str) {
        self.git(&["add", "-A"]);
        self.git(&["commit", "-q", "-m", what]);
    }

    fn ask(&self, of: ChangesOf, part: ChangesPart, trusted: Option<String>) -> ChangesRead {
        let ask = ChangesAsk {
            of,
            part,
            trusted,
            ignore_space: false,
        };
        read(&self.root, &ask, &Place::Device).unwrap()
    }

    fn changes(&self, of: ChangesOf) -> Changes {
        match self.ask(of, ChangesPart::Files, None) {
            ChangesRead::Files { changes } => *changes,
            other => panic!("expected files, got {other:?}"),
        }
    }

    fn patches(&self, paths: &[ChangedPath]) -> Vec<ChangedPatch> {
        let paths = paths.to_vec();
        match self.ask(ChangesOf::Uncommitted, ChangesPart::Patches { paths }, None) {
            ChangesRead::Patches { patches } => patches,
            other => panic!("expected patches, got {other:?}"),
        }
    }

    /// Every file under `.git` with its bytes, which a read must not change.
    pub(crate) fn insides(&self) -> BTreeMap<PathBuf, Vec<u8>> {
        let mut found = BTreeMap::new();
        let mut folders = vec![self.root.join(".git")];
        while let Some(folder) = folders.pop() {
            for entry in fs::read_dir(folder).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    folders.push(path);
                } else {
                    found.insert(path.clone(), fs::read(path).unwrap());
                }
            }
        }
        found
    }
}

/// The folder as git names it: a Mac's temp folder is behind a link, and a
/// Windows one may be in its short form.
pub(crate) fn real(temp: &TempDir) -> PathBuf {
    maxhq_os::path::plain(temp.path().canonicalize().unwrap())
}

/// Runs git with nobody's config, and without what a git hook running
/// these tests sets.
pub(crate) fn git_in(dir: &Path, args: &[&str]) -> String {
    let output = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["-c", "protocol.file.allow=always"])
        .args(args)
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_AUTHOR_NAME", "Robin")
        .env("GIT_AUTHOR_EMAIL", "robin@example.com")
        .env("GIT_COMMITTER_NAME", "Robin")
        .env("GIT_COMMITTER_EMAIL", "robin@example.com")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .env_remove("GIT_OBJECT_DIRECTORY")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn named(path: &str) -> ChangedPath {
    ChangedPath {
        path: path.to_owned(),
        from: None,
    }
}

fn branch(base: Option<&str>) -> ChangesOf {
    ChangesOf::Branch {
        base: base.map(str::to_owned),
    }
}

/// Each file as `path status +added -deleted`, with its marks.
fn lines(changes: &Changes) -> Vec<String> {
    changes
        .files
        .iter()
        .map(|file| {
            let mut line = format!(
                "{} {:?} +{} -{}",
                file.path, file.status, file.additions, file.deletions
            );
            if let Some(from) = &file.from {
                line += &format!(" from {from}");
            }
            for (on, mark) in [
                (file.binary, " binary"),
                (file.untracked, " new"),
                (file.conflict, " conflict"),
            ] {
                if on {
                    line += mark;
                }
            }
            line
        })
        .collect()
}

#[test]
fn it_lists_what_isnt_committed_and_leaves_the_repository_as_it_was() {
    let repo = Repo::new();
    repo.write("a.txt", "one\n2\nthree\nfour\n");
    repo.write("staged.txt", "in\n");
    repo.git(&["add", "staged.txt"]);
    repo.write("src/new file.rs", "fn main() {}\n");
    fs::write(repo.root.join("picture"), b"\x00\x01\x02").unwrap();
    fs::rename(repo.root.join("move me.txt"), repo.root.join("moved.txt")).unwrap();
    fs::remove_file(repo.root.join("gone.txt")).unwrap();
    repo.write(".gitignore", "*.log\n");
    repo.write("noise.log", "x\n");
    let before = repo.insides();

    let changes = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(
        lines(&changes),
        [
            ".gitignore Added +1 -0 new",
            "a.txt Modified +2 -1",
            "gone.txt Removed +0 -1",
            "moved.txt Renamed +0 -0 from move me.txt new",
            "picture Added +0 -0 binary new",
            "src/new file.rs Added +1 -0 new",
            "staged.txt Added +1 -0",
        ]
    );
    assert_eq!(changes.files_total, 7);
    assert_eq!((changes.additions, changes.deletions), (5, 2));
    assert_eq!(changes.branch.as_deref(), Some("main"));
    assert_eq!(changes.head, Some(repo.git(&["rev-parse", "HEAD"])));
    assert_eq!(changes.upstream, None);
    assert_eq!(changes.unpushed, 1);

    repo.patches(&[named("a.txt"), named("src/new file.rs")]);
    assert_eq!(repo.insides(), before, "a read writes nothing");
}

#[test]
fn what_a_filter_of_your_own_could_run_counts_as_git_writes_files() {
    for name in [
        "lfs.customtransfer.x.path",
        "lfs.standalonetransferagent",
        "lfs.extension.x.smudge",
        "credential.helper",
        "credential.https://example.com.helper",
        "core.sshcommand",
        "remote.origin.vcs",
    ] {
        assert!(git::helps(name), "{name}");
    }
    for name in ["lfs.url", "remote.origin.url", "core.bare", "user.name"] {
        assert!(!git::helps(name), "{name}");
    }
}

#[test]
fn a_files_stamp_changes_with_its_text_even_when_its_counts_dont() {
    let repo = Repo::new();
    repo.write("a.txt", "one\n2\nthree\n");
    fs::remove_file(repo.root.join("gone.txt")).unwrap();
    let first = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(first.root, repo.root.to_str().unwrap());
    assert_eq!(Some(&first.against), first.head.as_ref());
    assert_eq!(first.files[1].stamp, None, "a file that's gone has none");
    let again = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(first, again);

    let path = repo.root.join("a.txt");
    let before = fs::metadata(&path).unwrap().modified().unwrap();
    repo.write("a.txt", "one\nII\nthree\n");
    // A file system may count time in steps longer than this test.
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_modified(before + std::time::Duration::from_secs(1))
        .unwrap();
    let next = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(lines(&first), lines(&next));
    assert_ne!(first.files[0].stamp, next.files[0].stamp);
}

#[test]
fn it_reads_from_a_folder_inside_the_checkout_and_a_linked_worktree() {
    let repo = Repo::new();
    repo.write("a.txt", "changed\n");
    fs::create_dir(repo.root.join("deep")).unwrap();
    let ask = ChangesAsk {
        of: ChangesOf::Uncommitted,
        part: ChangesPart::Files,
        trusted: None,
        ignore_space: false,
    };
    let read_at = |dir: &Path| match read(dir, &ask, &Place::Device).unwrap() {
        ChangesRead::Files { changes } => {
            assert!(dir.starts_with(&changes.root), "{}", changes.root);
            lines(&changes)
        }
        other => panic!("expected files, got {other:?}"),
    };
    assert_eq!(read_at(&repo.root.join("deep")), ["a.txt Modified +1 -3"]);

    let other = repo.root.with_file_name("other");
    repo.git(&[
        "worktree",
        "add",
        "-q",
        "-b",
        "side",
        other.to_str().unwrap(),
    ]);
    fs::write(other.join("b.txt"), "b\n").unwrap();
    assert_eq!(read_at(&other), ["b.txt Added +1 -0 new"]);
}

#[test]
fn patches_come_in_the_order_asked_with_odd_names_and_reasons_for_none() {
    let repo = Repo::new();
    repo.write("a.txt", "one\ntwo\nthree\ndiff --git a/x b/x\n");
    fs::rename(repo.root.join("move me.txt"), repo.root.join("moved.txt")).unwrap();
    repo.write("moved.txt", "keep\nthis\ntext\nas\nit\nwas\n");
    fs::write(repo.root.join("picture"), b"\x00\x01\x02").unwrap();
    repo.write("caf\u{e9}.txt", "hot\n");
    repo.write("-dash.txt", "d\n");
    let moved = ChangedPath {
        path: "moved.txt".into(),
        from: Some("move me.txt".into()),
    };
    let found = repo.patches(&[
        moved,
        named("picture"),
        named("a.txt"),
        named("gone.txt"),
        named("caf\u{e9}.txt"),
        named("-dash.txt"),
    ]);
    let paths: Vec<&str> = found.iter().map(|one| one.path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "moved.txt",
            "picture",
            "a.txt",
            "gone.txt",
            "caf\u{e9}.txt",
            "-dash.txt"
        ]
    );
    let text = |at: usize| found[at].patch.as_deref().unwrap_or_default();
    assert!(text(0).contains("rename from move me.txt"));
    assert!(text(0).contains("-is\n+was\n"));
    assert_eq!(found[1].missing, Some(NoPatch::Binary));
    assert!(text(2).ends_with("+diff --git a/x b/x\n"), "{}", text(2));
    assert_eq!(found[3].missing, Some(NoPatch::Same));
    assert!(text(4).contains("+hot"));
    assert!(text(5).contains("+d"));
}

/// Windows allows none of these characters in a name.
#[cfg(unix)]
#[test]
fn a_name_git_puts_in_quotes_still_has_its_patch() {
    let repo = Repo::new();
    let name = "we\"ird\ttab.txt";
    repo.write(name, "q\n");
    let changes = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(changes.files[0].path, name);
    let found = repo.patches(&[named(name)]);
    assert!(found[0].patch.as_deref().unwrap().contains("+q"));
}

#[test]
fn a_long_patch_isnt_sent_and_what_doesnt_fit_waits_for_the_next_ask() {
    let repo = Repo::new();
    let some = "some text that fills a line well enough\n";
    let fits = some.repeat(MAX_PATCH_LEN / some.len() * 9 / 10);
    repo.write("0-long.txt", &some.repeat(MAX_PATCH_LEN / some.len() + 100));
    for n in 1..=6 {
        repo.write(&format!("{n}.txt"), &fits);
    }
    let mut asked: Vec<ChangedPath> = std::iter::once(named("0-long.txt"))
        .chain((1..=6).map(|n| named(&format!("{n}.txt"))))
        .collect();
    let mut asks = 0;
    let mut found = Vec::new();
    while !asked.is_empty() {
        let patches = repo.patches(&asked);
        assert!(!patches.is_empty());
        let bytes: usize = patches.iter().map(sent_len).sum();
        assert!(bytes <= MAX_PATCHES_LEN);
        asked.drain(..patches.len());
        found.extend(patches);
        asks += 1;
    }
    assert!((2..=4).contains(&asks), "took {asks} asks");
    assert_eq!(found[0].missing, Some(NoPatch::TooLong));
    assert!(found[1..].iter().all(|one| one.patch.is_some()));
}

#[test]
fn a_branch_compares_with_the_one_it_left_last() {
    let repo = Repo::new();
    let remote = repo.root.with_file_name("remote.git");
    git_in(
        repo.temp.path(),
        &[
            "init",
            "-q",
            "--bare",
            "-b",
            "main",
            remote.to_str().unwrap(),
        ],
    );
    repo.git(&["remote", "add", "origin", remote.to_str().unwrap()]);
    repo.git(&["push", "-q", "origin", "main"]);
    repo.git(&["remote", "set-head", "origin", "main"]);
    repo.git(&["switch", "-q", "-c", "dev"]);
    repo.write("dev.txt", "dev\n");
    repo.commit("dev's own");
    repo.git(&["push", "-q", "origin", "dev"]);
    repo.git(&["switch", "-q", "-c", "fix-login"]);
    repo.write("fix.txt", "fix\n");
    repo.commit("the fix");
    repo.git(&["push", "-q", "-u", "origin", "fix-login"]);
    repo.write("fix.txt", "fix\nmore\n");
    repo.commit("more of it");
    repo.write("loose.txt", "loose\n");

    let changes = repo.changes(branch(None));
    assert_eq!(changes.base.as_deref(), Some("origin/dev"));
    assert_eq!(changes.bases, ["origin/dev", "origin/main"]);
    assert_eq!(
        lines(&changes),
        ["fix.txt Added +2 -0", "loose.txt Added +1 -0 new"]
    );
    assert_eq!(changes.upstream.as_deref(), Some("origin/fix-login"));
    assert_eq!((changes.ahead, changes.behind, changes.unpushed), (1, 0, 1));

    let changes = repo.changes(branch(Some("origin/main")));
    assert_eq!(changes.files.len(), 3);
    assert_eq!(repo.changes(ChangesOf::Uncommitted).files.len(), 1);

    // A base that isn't there, or that's trying to be something else.
    for base in ["origin/nope", "--output=/tmp/x", "../../HEAD"] {
        let ask = ChangesAsk {
            of: branch(Some(base)),
            part: ChangesPart::Files,
            trusted: None,
            ignore_space: false,
        };
        let refused = read(&repo.root, &ask, &Place::Device).unwrap_err();
        assert!(refused.contains("there's no branch"), "{refused}");
    }
}

#[test]
fn a_repository_with_no_commit_lists_everything_as_new() {
    let temp = TempDir::new();
    let root = real(&temp).join("fresh");
    fs::create_dir(&root).unwrap();
    git_in(&root, &["init", "-q", "-b", "main"]);
    fs::write(root.join("a.txt"), "a\n").unwrap();
    let repo = Repo { temp, root };
    for of in [ChangesOf::Uncommitted, branch(None)] {
        let changes = repo.changes(of);
        assert_eq!(lines(&changes), ["a.txt Added +1 -0 new"]);
        assert_eq!((changes.head, changes.base), (None, None));
        assert_eq!(changes.branch.as_deref(), Some("main"));
    }
}

#[test]
fn a_conflict_shows_as_one() {
    let repo = Repo::new();
    repo.git(&["switch", "-q", "-c", "side"]);
    repo.write("a.txt", "one\nside\nthree\n");
    repo.commit("side");
    repo.git(&["switch", "-q", "main"]);
    repo.write("a.txt", "one\nmain\nthree\n");
    repo.commit("main");
    let merged = Command::new("git")
        .arg("-C")
        .arg(&repo.root)
        .args(["merge", "-q", "side"])
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_COMMITTER_NAME", "Robin")
        .env("GIT_COMMITTER_EMAIL", "robin@example.com")
        .env_remove("GIT_DIR")
        .env_remove("GIT_INDEX_FILE")
        .env_remove("GIT_WORK_TREE")
        .output()
        .unwrap();
    assert!(!merged.status.success());
    let changes = repo.changes(ChangesOf::Uncommitted);
    assert_eq!(lines(&changes), ["a.txt Modified +4 -0 conflict"]);
    let found = repo.patches(&[named("a.txt")]);
    assert!(found[0].patch.as_deref().unwrap().contains("+<<<<<<< HEAD"));
}

#[test]
fn a_folder_outside_a_checkout_says_so_and_paths_stay_inside() {
    let temp = TempDir::new();
    let ask = |part| ChangesAsk {
        of: ChangesOf::Uncommitted,
        part,
        trusted: None,
        ignore_space: false,
    };
    let root = real(&temp);
    assert_eq!(
        read(&root, &ask(ChangesPart::Files), &Place::Device),
        Ok(ChangesRead::NoCheckout)
    );
    let repo = Repo::new();
    for path in ["../up.txt", "/etc/passwd", "", "a\0b"] {
        let part = ChangesPart::Patches {
            paths: vec![named(path)],
        };
        assert!(read(&repo.root, &ask(part), &Place::Device).is_err());
    }
    for count in [0, MAX_PATCH_PATHS + 1] {
        let part = ChangesPart::Patches {
            paths: vec![named("a.txt"); count],
        };
        assert!(read(&repo.root, &ask(part), &Place::Device).is_err());
    }
}

#[test]
fn what_a_guest_sends_is_checked() {
    let patch = |path: &str, len: usize| ChangesRead::Patches {
        patches: vec![ChangedPatch {
            path: path.into(),
            patch: Some("x".repeat(len)),
            missing: None,
        }],
    };
    assert!(checked(patch("a.txt", 10)).is_ok());
    assert!(checked(patch("../a.txt", 10)).is_err());
    assert!(checked(patch("a.txt", MAX_PATCH_LEN + 1)).is_err());
    assert!(checked(ChangesRead::NoCheckout).is_ok());
    let repo = Repo::new();
    let mut changes = repo.changes(ChangesOf::Uncommitted);
    for (root, fine) in [
        ("/home/agent/work/app", true),
        ("home/agent", false),
        ("/home/agent/../../etc", false),
        ("", false),
    ] {
        changes.root = root.to_owned();
        let sent = ChangesRead::Files {
            changes: Box::new(changes.clone()),
        };
        assert_eq!(checked(sent).is_ok(), fine, "{root}");
    }
    assert!(checked(ChangesRead::NeedsTrust {
        settings: Vec::new(),
        token: String::new(),
    })
    .is_err());
}

/// The planted programs are shell scripts, so these run on Unix.
#[cfg(unix)]
pub(crate) mod planted {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// A script that leaves a file behind when it runs, and passes on what
    /// it's given.
    pub(crate) struct Planted {
        pub(crate) script: PathBuf,
        pub(crate) ran: PathBuf,
    }

    impl Planted {
        pub(crate) fn new(repo: &Repo, name: &str) -> Self {
            let script = repo.temp.path().join(name);
            let ran = repo.temp.path().join(format!("{name}.ran"));
            fs::write(
                &script,
                format!("#!/bin/sh\ntouch '{}'\ncat\n", ran.display()),
            )
            .unwrap();
            fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
            Self { script, ran }
        }

        pub(crate) fn path(&self) -> &str {
            self.script.to_str().unwrap()
        }

        pub(crate) fn ran(&self) -> bool {
            self.ran.exists()
        }

        /// Has it say nothing back, for a place where git would go on
        /// talking with a program that repeats what it hears.
        pub(crate) fn mute(&self) {
            fs::write(
                &self.script,
                format!("#!/bin/sh\ntouch '{}'\n", self.ran.display()),
            )
            .unwrap();
        }
    }

    fn files_and_patch(repo: &Repo, trusted: Option<String>) {
        for part in [
            ChangesPart::Files,
            ChangesPart::Patches {
                paths: vec![named("a.txt"), named("new.txt")],
            },
        ] {
            let read = repo.ask(branch(None), part, trusted.clone());
            assert!(
                !matches!(read, ChangesRead::NeedsTrust { .. }),
                "it had nothing to ask"
            );
        }
    }

    #[test]
    fn programs_an_option_turns_off_never_run_and_nothing_is_asked() {
        let repo = Repo::new();
        repo.write(".gitattributes", "*.txt diff=sly\n");
        repo.commit("attributes");
        let planted = Planted::new(&repo, "planted");
        repo.git(&["config", "core.fsmonitor", planted.path()]);
        repo.git(&["config", "diff.external", planted.path()]);
        repo.git(&["config", "diff.sly.command", planted.path()]);
        repo.git(&["config", "diff.sly.textconv", planted.path()]);
        repo.git(&["config", "core.pager", planted.path()]);
        repo.git(&["config", "diff.submodule", "log"]);
        let hooks = repo.root.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        fs::copy(&planted.script, hooks.join("post-index-change")).unwrap();
        let _ = fs::remove_file(&planted.ran);
        repo.write("a.txt", "changed\n");
        repo.write("new.txt", "new\n");
        files_and_patch(&repo, None);
        assert!(!planted.ran(), "a planted program ran");
    }

    #[test]
    fn a_submodules_own_config_runs_nothing() {
        let repo = Repo::new();
        let inner = Repo::new();
        repo.git(&[
            "submodule",
            "add",
            "-q",
            inner.root.to_str().unwrap(),
            "sub",
        ]);
        repo.commit("a submodule");
        let planted = Planted::new(&repo, "planted");
        let sub = repo.root.join("sub");
        git_in(&sub, &["config", "core.fsmonitor", planted.path()]);
        git_in(&sub, &["config", "filter.sly.clean", planted.path()]);
        fs::write(sub.join(".gitattributes"), "* filter=sly\n").unwrap();
        fs::write(sub.join("a.txt"), "changed in the submodule\n").unwrap();
        repo.write("a.txt", "changed\n");
        repo.write("new.txt", "new\n");
        files_and_patch(&repo, None);
        assert!(!planted.ran(), "the submodule's program ran");
    }

    #[test]
    fn a_filter_waits_for_your_yes_and_a_changed_one_asks_again() {
        let repo = Repo::new();
        repo.write(".gitattributes", "*.txt filter=sly\n");
        repo.commit("attributes");
        let planted = Planted::new(&repo, "planted");
        repo.git(&["config", "filter.sly.clean", planted.path()]);
        repo.write("a.txt", "changed\n");
        repo.write("new.txt", "new\n");

        let asked =
            |trusted: Option<String>| repo.ask(ChangesOf::Uncommitted, ChangesPart::Files, trusted);
        let ChangesRead::NeedsTrust { settings, token } = asked(None) else {
            panic!("the filter wasn't asked about");
        };
        assert_eq!(settings, [format!("filter.sly.clean = {}", planted.path())]);
        assert!(!planted.ran(), "the filter ran before the yes");

        files_and_patch(&repo, Some(token.clone()));
        assert!(planted.ran(), "agreeing reads the way git does");

        let other = Planted::new(&repo, "other");
        repo.git(&["config", "filter.sly.clean", other.path()]);
        assert!(matches!(asked(Some(token)), ChangesRead::NeedsTrust { .. }));
        assert!(!other.ran(), "a filter you never saw ran");
    }

    #[test]
    fn includes_other_work_trees_and_worktree_config_are_asked_about() {
        for (name, value) in [
            ("include.path", "/path/to/more"),
            ("includeIf.gitdir:/.path", "/path/to/more"),
            ("core.worktree", "/"),
            ("remote.origin.promisor", "true"),
        ] {
            let repo = Repo::new();
            repo.git(&["config", name, value]);
            let read = repo.ask(ChangesOf::Uncommitted, ChangesPart::Files, None);
            assert!(
                matches!(read, ChangesRead::NeedsTrust { .. }),
                "{name} wasn't asked about"
            );
        }
        let repo = Repo::new();
        repo.git(&["config", "extensions.worktreeConfig", "true"]);
        repo.git(&["config", "--worktree", "filter.sly.process", "/path/to/sly"]);
        let read = repo.ask(ChangesOf::Uncommitted, ChangesPart::Files, None);
        assert!(matches!(read, ChangesRead::NeedsTrust { .. }));
    }

    #[test]
    fn a_container_reads_without_asking() {
        let repo = Repo::new();
        repo.git(&["config", "filter.sly.clean", "cat"]);
        let ask = ChangesAsk {
            of: ChangesOf::Uncommitted,
            part: ChangesPart::Files,
            trusted: None,
            ignore_space: false,
        };
        let read = read(&repo.root, &ask, &Place::Container(None)).unwrap();
        assert!(matches!(read, ChangesRead::Files { .. }));
    }
}

#[test]
fn a_commit_shows_only_what_it_changed() {
    let repo = Repo::new();
    repo.write("a.txt", "one\n2\nthree\n");
    repo.write("b.txt", "new\n");
    repo.commit("second: a number");
    repo.write("a.txt", "one\n2\n3\n");
    repo.write("loose.txt", "not committed\n");

    let commits = repo
        .changes(ChangesOf::Uncommitted)
        .commits
        .expect("commits");
    let titles: Vec<&str> = commits.iter().map(|one| one.title.as_str()).collect();
    assert_eq!(titles, ["second: a number", "first"]);
    assert_eq!(commits[0].id, repo.git(&["rev-parse", "HEAD"]).trim());
    assert!(commits[0].at.0 > 0);

    let of = |n: usize| ChangesOf::Commit {
        id: commits[n].id.clone(),
    };
    let second = repo.changes(of(0));
    let names = |changes: &Changes| -> Vec<String> {
        changes.files.iter().map(|file| file.path.clone()).collect()
    };
    assert_eq!(names(&second), ["a.txt", "b.txt"]);
    assert_eq!((second.additions, second.deletions), (2, 1));
    assert!(second.files.iter().all(|file| file.stamp.is_none()));
    let part = ChangesPart::Patches {
        paths: vec![ChangedPath {
            path: "a.txt".into(),
            from: None,
        }],
    };
    let ChangesRead::Patches { patches } = repo.ask(of(0), part, None) else {
        panic!("expected patches");
    };
    let patch = patches[0].patch.as_deref().expect("a patch");
    assert!(patch.contains("-two\n+2\n") && !patch.contains("+3"));

    // The first commit has none before it, so it adds everything.
    let first = repo.changes(of(1));
    assert_eq!(names(&first), ["a.txt", "gone.txt", "move me.txt"]);
    assert!(first.files.iter().all(|file| file.deletions == 0));

    // Only a commit's full ID names one.
    let ask = ChangesAsk {
        of: ChangesOf::Commit { id: "HEAD".into() },
        part: ChangesPart::Files,
        trusted: None,
        ignore_space: false,
    };
    assert!(read(&repo.root, &ask, &Place::Device).is_err());
}

#[test]
fn whitespace_can_stay_out_of_the_patches() {
    let repo = Repo::new();
    repo.write("a.txt", "one\n\ttwo\nTHREE\n");
    repo.write("gone.txt", "  bye\n");
    let ask = |ignore_space| ChangesAsk {
        of: ChangesOf::Uncommitted,
        part: ChangesPart::Patches {
            paths: ["a.txt", "gone.txt"]
                .map(|path| ChangedPath {
                    path: path.into(),
                    from: None,
                })
                .to_vec(),
        },
        trusted: None,
        ignore_space,
    };
    let patches = |ignore_space| match read(&repo.root, &ask(ignore_space), &Place::Device) {
        Ok(ChangesRead::Patches { patches }) => patches,
        other => panic!("expected patches, got {other:?}"),
    };
    let with = patches(false);
    assert!(with[0].patch.as_deref().unwrap().contains("+\ttwo\n"));
    assert!(with[1].patch.is_some());
    let without = patches(true);
    let text = without[0].patch.as_deref().unwrap();
    assert!(text.contains("+THREE\n") && !text.contains("+\ttwo\n"));
    // Nothing is left of a file where only whitespace changed.
    assert_eq!(without[1].missing, Some(NoPatch::Same));
}

#[test]
fn files_that_look_like_they_hold_a_secret_are_marked() {
    let repo = Repo::new();
    repo.write("src/main.rs", "fn main() {}\n");
    repo.write(".env.local", "TOKEN=1\n");
    repo.write("deploy/id_ed25519", "key\n");
    let mut read = repo.ask(ChangesOf::Uncommitted, ChangesPart::Files, None);
    mark_secrets(&mut read);
    let ChangesRead::Files { changes } = read else {
        panic!("{read:?}");
    };
    let marked: Vec<(&str, bool)> = changes
        .files
        .iter()
        .map(|file| (file.path.as_str(), file.secret))
        .collect();
    assert_eq!(
        marked,
        [
            (".env.local", true),
            ("deploy/id_ed25519", true),
            ("src/main.rs", false)
        ]
    );
}
