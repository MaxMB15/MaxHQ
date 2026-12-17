// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Looks at real repositories: what's listed, what's left out, and that
//! what's read is what's on disk.

use std::fs;
use std::time::Duration;

use super::files::Contents;
use super::*;
use crate::changes::tests::{git_in, Repo};

const SOME: Limits = Limits {
    files: 1_000,
    file_bytes: 1_000,
};

fn open(repo: &Repo) -> Result<Checkout, NotOpen> {
    Checkout::open(
        &repo.root,
        |_| false,
        Instant::now() + Duration::from_secs(60),
    )
}

fn list(repo: &Repo) -> Listing {
    let checkout = open(repo).ok().unwrap();
    checkout
        .list(&mut checkout.files().unwrap(), &SOME)
        .unwrap()
}

fn names(listing: &Listing) -> Vec<String> {
    let name = |entry: &Entry| format!("{} {:?}", entry.path.shown(), entry.kind);
    listing.files.iter().map(name).collect()
}

fn left(listing: &Listing) -> Vec<String> {
    let name = |left: &LeftOut| format!("{} {:?}", left.path.shown(), left.why);
    listing.left_out.iter().map(name).collect()
}

fn read(repo: &Repo, path: &str) -> Result<Option<Contents>, Why> {
    let mut files = open(repo).ok().unwrap().files().unwrap();
    files.read(&RelPath::new(path.as_bytes()).unwrap(), SOME.file_bytes)
}

#[test]
fn it_lists_the_files_on_disk_and_says_what_it_leaves_out() {
    let repo = Repo::new();
    repo.write(".gitignore", "*.log\nbuild/\n");
    repo.write("build/out.o", "x");
    repo.write("noise.log", "x");
    repo.write("src/new file.rs", "fn main() {}\n");
    repo.write("config/.env.production", "TOKEN=1\n");
    repo.write("big.bin", &"x".repeat(1_001));
    repo.write("fits.bin", &"x".repeat(1_000));
    repo.git(&["add", "-f", "config/.env.production"]);
    fs::remove_file(repo.root.join("gone.txt")).unwrap();
    fs::create_dir(repo.root.join("empty")).unwrap();
    // Another repository, and one git tracks as a submodule.
    repo.write("nested/inside.txt", "theirs\n");
    git_in(&repo.root.join("nested"), &["init", "-q"]);
    let inner = Repo::new();
    let from = inner.root.to_str().unwrap();
    repo.git(&["submodule", "add", "-q", from, "sub"]);

    let listing = list(&repo);
    assert_eq!(
        names(&listing),
        [
            ".gitignore File",
            ".gitmodules File",
            "a.txt File",
            "fits.bin File",
            "move me.txt File",
            "src/new file.rs File",
        ]
    );
    assert_eq!(
        left(&listing),
        [
            "big.bin TooLarge",
            "config/.env.production Secret",
            "nested Repository",
            "sub Repository",
        ]
    );
}

#[test]
fn it_reads_what_is_on_disk_whatever_git_would_make_of_it() {
    let repo = Repo::new();
    repo.write(
        ".gitattributes",
        "*.txt text eol=lf\n*.id ident\n*.sly filter=sly\n*.w working-tree-encoding=UTF-16\n",
    );
    repo.git(&["config", "core.autocrlf", "true"]);
    for (path, text) in [
        ("lines.txt", "one\r\ntwo\nthree\r\n"),
        ("mark.id", "$Id: kept$\n"),
        ("a.sly", "as it is\n"),
        ("b.w", "plain\n"),
        ("none", ""),
    ] {
        repo.write(path, text);
        let contents = read(&repo, path).unwrap().unwrap();
        assert_eq!(contents.bytes, text.as_bytes(), "{path}");
        assert_eq!(contents.kind, Kind::File);
        assert_eq!(contents.stamp.size, text.len() as u64);
    }
    assert_eq!(read(&repo, "not/there"), Ok(None));
    repo.write("big", &"x".repeat(1_001));
    assert_eq!(read(&repo, "big"), Err(Why::TooLarge));
    // A key under a name that doesn't say so.
    repo.write("deploy", "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n");
    assert_eq!(read(&repo, "deploy"), Err(Why::Secret));
}

#[test]
fn a_checkout_with_too_many_files_says_how_many() {
    let repo = Repo::new();
    let checkout = open(&repo).ok().unwrap();
    let mut files = checkout.files().unwrap();
    let few = Limits { files: 2, ..SOME };
    assert_eq!(
        checkout.list(&mut files, &few),
        Err(NoListing::TooMany(Some(3)))
    );
}

#[test]
fn new_files_stay_out_where_git_is_told_not_to_look() {
    let repo = Repo::new();
    repo.write("new.txt", "new\n");
    repo.git(&["config", "status.showUntrackedFiles", "no"]);
    assert_eq!(
        names(&list(&repo)),
        ["a.txt File", "gone.txt File", "move me.txt File"]
    );
}

#[test]
fn a_folder_outside_a_checkout_has_nothing_and_settings_wait_for_a_yes() {
    let temp = crate::testing::TempDir::new();
    let until = Instant::now() + Duration::from_secs(60);
    let outside = Checkout::open(temp.path(), |_| true, until);
    assert!(matches!(outside, Err(NotOpen::NoCheckout)));

    for (name, value) in [
        ("include.path", "/path/to/more"),
        ("core.worktree", "/"),
        ("remote.origin.promisor", "true"),
    ] {
        let repo = Repo::new();
        repo.git(&["config", name, value]);
        let Err(NotOpen::NeedsYes(token)) = open(&repo) else {
            panic!("{name} didn't wait");
        };
        // The yes is to exactly those settings.
        let agreed = |yes: &str| Checkout::open(&repo.root, |token| token == yes, until).is_ok();
        assert!(!agreed("another"), "{name}");
        if name != "core.worktree" {
            assert!(agreed(&token), "{name}");
        }
    }
    // A filter never runs here, so it asks nothing.
    let repo = Repo::new();
    repo.git(&["config", "filter.sly.clean", "cat"]);
    assert!(open(&repo).is_ok());
}

/// A file someone writes to all the while either comes whole or not at all.
#[test]
fn a_file_that_changes_while_its_read_is_never_half_of_each() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let repo = Repo::new();
    let path = repo.root.join("busy");
    fs::write(&path, [b'a'; 900]).unwrap();
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            // Each write replaces the whole file with one letter.
            let letters = (b'a'..=b'z').cycle();
            for letter in letters.take_while(|_| !stop.load(Ordering::Relaxed)) {
                let next = repo.root.join("next");
                fs::write(&next, vec![letter; 100 + usize::from(letter)]).unwrap();
                // Windows can't replace a file that's open.
                let _ = fs::rename(&next, &path);
            }
        });
        for _ in 0..200 {
            if let Ok(Some(contents)) = read(&repo, "busy") {
                let first = contents.bytes[0];
                assert!(contents.bytes.iter().all(|byte| *byte == first));
                assert_eq!(contents.bytes.len() as u64, contents.stamp.size);
            }
        }
        stop.store(true, Ordering::Relaxed);
    });
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::{symlink, PermissionsExt};

    use super::*;
    use crate::changes::tests::planted::Planted;

    #[test]
    fn modes_and_links_come_as_they_are_and_no_link_is_followed() {
        let repo = Repo::new();
        repo.write("run.sh", "#!/bin/sh\n");
        let mode = fs::Permissions::from_mode(0o755);
        fs::set_permissions(repo.root.join("run.sh"), mode).unwrap();
        fs::write(repo.temp.path().join("outside.txt"), "not ours\n").unwrap();
        symlink("../outside.txt", repo.root.join("link")).unwrap();
        symlink("/nowhere", repo.root.join("broken")).unwrap();
        // A folder git tracks a file in became a link out of the checkout.
        repo.write("dir/outside.txt", "ours\n");
        repo.commit("more");
        fs::remove_dir_all(repo.root.join("dir")).unwrap();
        symlink("..", repo.root.join("dir")).unwrap();

        assert_eq!(
            names(&list(&repo)),
            [
                "a.txt File",
                "broken Link",
                "dir Link",
                "gone.txt File",
                "link Link",
                "move me.txt File",
                "run.sh Program",
            ]
        );
        assert_eq!(read(&repo, "dir/outside.txt"), Ok(None));
        let link = read(&repo, "link").unwrap().unwrap();
        assert_eq!(
            (link.kind, &link.bytes[..]),
            (Kind::Link, &b"../outside.txt"[..])
        );
        assert_eq!(read(&repo, "run.sh").unwrap().unwrap().kind, Kind::Program);
    }

    #[test]
    fn what_cant_be_read_is_named_and_a_pipe_holds_nothing_up() {
        // Root reads everything, so there's nothing to check as root.
        if rustix::process::geteuid().is_root() {
            return;
        }
        let repo = Repo::new();
        let close = |path: &str| {
            let mode = fs::Permissions::from_mode(0o000);
            fs::set_permissions(repo.root.join(path), mode).unwrap();
        };
        repo.write("shut/in.txt", "x");
        repo.commit("more");
        close("a.txt");
        close("shut");
        assert_eq!(read(&repo, "a.txt"), Err(Why::Unreadable));
        assert_eq!(left(&list(&repo)), ["shut/in.txt Unreadable"]);
        let mode = fs::Permissions::from_mode(0o700);
        fs::set_permissions(repo.root.join("shut"), mode).unwrap();

        fs::remove_file(repo.root.join("gone.txt")).unwrap();
        let made = std::process::Command::new("mkfifo")
            .arg(repo.root.join("gone.txt"))
            .status()
            .unwrap();
        assert!(made.success());
        assert_eq!(read(&repo, "gone.txt"), Ok(None));
        assert!(!names(&list(&repo)).contains(&"gone.txt File".to_owned()));
    }

    /// Macs keep only names that are UTF-8.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_isnt_utf_8_is_listed_and_read() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let repo = Repo::new();
        let name = b"caf\xe9.txt";
        fs::write(repo.root.join(OsStr::from_bytes(name)), "hi\n").unwrap();
        let listing = list(&repo);
        assert!(listing.files.iter().any(|one| one.path.bytes() == name));
        let mut files = open(&repo).ok().unwrap().files().unwrap();
        let contents = files.read(&RelPath::new(name).unwrap(), 100);
        assert_eq!(contents.unwrap().unwrap().bytes, b"hi\n");
    }

    #[test]
    fn nothing_the_repository_names_runs() {
        let repo = Repo::new();
        let planted = Planted::new(&repo, "planted");
        repo.write(
            ".gitattributes",
            "* filter=sly diff=sly merge=sly\n*.txt text eol=crlf\n",
        );
        repo.commit("attributes");
        for name in [
            "core.fsmonitor",
            "core.pager",
            "core.editor",
            "core.sshCommand",
            "diff.external",
            "diff.sly.textconv",
            "filter.sly.clean",
            "filter.sly.smudge",
            "filter.sly.process",
            "gc.recentObjectsHook",
        ] {
            repo.git(&["config", name, planted.path()]);
        }
        let hooks = repo.root.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        for hook in ["post-index-change", "reference-transaction", "pre-auto-gc"] {
            fs::copy(&planted.script, hooks.join(hook)).unwrap();
        }
        repo.write("a.txt", "changed\n");
        repo.write("new.txt", "new\n");
        let listing = list(&repo);
        assert_eq!(listing.files.len(), 5);
        for entry in &listing.files {
            read(&repo, &entry.path.shown()).unwrap().unwrap();
        }
        let checkout = open(&repo).ok().unwrap();
        assert_eq!(checkout.head().unwrap().branch.as_deref(), Some("main"));
        assert!(!planted.ran(), "a planted program ran");
        repo.git(&["add", "-A"]);
        assert!(planted.ran(), "git by itself runs it");
    }
}
