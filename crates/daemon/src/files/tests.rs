// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

use maxhq_protocol::files::{
    FileEntryKind, FileSide, FolderFiles, HeldFile, HeldFolder, LineEdit, MarkKind, TextQuery,
    MAX_EDITED_FILE, MAX_FILE_PART, MAX_FOLDER_ENTRIES,
};
use maxhq_protocol::ids::{FileDeleteId, FileSearchId, FileWatchId};

use super::*;
use crate::testing::TempDir;

/// A checkout, with a file next to it that nothing may reach.
struct Tree {
    temp: TempDir,
}

impl Tree {
    fn new() -> Self {
        let tree = Self {
            temp: TempDir::new(),
        };
        fs::create_dir_all(tree.root()).unwrap();
        tree.git(&["init", "--quiet", "--initial-branch=main"]);
        fs::write(tree.temp.path().join("outside"), "outside\n").unwrap();
        tree.write("src/main.rs", "one\ntwo\nthree\n");
        tree
    }

    /// With its real path, as a temp folder on a Mac is behind a link.
    fn root(&self) -> PathBuf {
        maxhq_core::fs_ext::canonicalize(self.temp.path())
            .unwrap()
            .join("work")
    }

    fn top(&self) -> Option<String> {
        self.root().to_str().map(str::to_owned)
    }

    /// With the store of deleted files beside the checkout.
    fn home(&self, asks: bool) -> Home {
        Home {
            asks,
            data: Some(self.temp.path().join("data")),
        }
    }

    fn at(&self, path: &str) -> PathBuf {
        self.root().join(path)
    }

    fn write(&self, path: &str, text: impl AsRef<[u8]>) {
        let at = self.at(path);
        fs::create_dir_all(at.parent().unwrap()).unwrap();
        fs::write(at, text).unwrap();
    }

    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.at(path)).unwrap()
    }

    fn git(&self, args: &[&str]) {
        let mut command = Command::new("git");
        // Git for Windows checks files out with other line endings.
        command.args(["-c", "core.autocrlf=false", "-C"]);
        command.arg(self.root()).args(args);
        for (name, _) in std::env::vars_os() {
            if name.to_string_lossy().starts_with("GIT_") {
                command.env_remove(name);
            }
        }
        let ran = command
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .envs([
                ("GIT_AUTHOR_NAME", "a"),
                ("GIT_AUTHOR_EMAIL", "a@example.com"),
            ])
            .envs([
                ("GIT_COMMITTER_NAME", "a"),
                ("GIT_COMMITTER_EMAIL", "a@example.com"),
            ])
            .output()
            .unwrap();
        assert!(ran.status.success(), "{args:?}: {ran:?}");
    }

    fn commit(&self) {
        self.git(&["add", "--all"]);
        self.git(&["commit", "--quiet", "--message=all"]);
    }

    fn ask(&self, ask: FilesAsk) -> Result<FilesAnswer, No> {
        let root = self.root();
        run(&root, root.to_str(), ask, &self.home(true))
    }

    fn why(&self, ask: FilesAsk) -> FilesWhy {
        match self.ask(ask.clone()) {
            Err(no) => no.why,
            Ok(answer) => panic!("{ask:?} gave {answer:?}"),
        }
    }

    fn list(&self, path: &str) -> FolderFiles {
        let ask = FilesAsk::List {
            folders: vec![path.into()],
        };
        let FilesAnswer::Listed { mut folders } = self.ask(ask).unwrap() else {
            panic!("not a list");
        };
        folders.remove(0)
    }

    fn names(&self, path: &str) -> Vec<String> {
        let listed = self.list(path);
        listed.entries.into_iter().map(|one| one.name).collect()
    }

    fn read(&self, path: &str) -> maxhq_protocol::files::FilePart {
        match self.ask(reads(path)).unwrap() {
            FilesAnswer::Read { part } => part,
            other => panic!("{other:?}"),
        }
    }

    fn version(&self, path: &str) -> String {
        self.read(path).facts.version
    }

    fn delete(&self, paths: &[&str]) -> Result<FileDeleteId, No> {
        let paths = paths.iter().map(|&path| path.to_owned()).collect();
        let undo = FileDeleteId::generate();
        self.ask(FilesAsk::Delete { paths, undo }).map(|_| undo)
    }

    fn undelete(&self, undo: FileDeleteId) -> Result<(), No> {
        self.ask(FilesAsk::Undelete { undo }).map(drop)
    }
}

fn bare_home() -> Home {
    Home {
        asks: true,
        data: None,
    }
}

fn reads(path: &str) -> FilesAsk {
    FilesAsk::Read {
        path: path.into(),
        side: FileSide::Disk,
        from: 0,
        version: None,
        secret: false,
    }
}

fn shows(path: &str) -> FilesAsk {
    FilesAsk::Read {
        path: path.into(),
        side: FileSide::Disk,
        from: 0,
        version: None,
        secret: true,
    }
}

fn writes(path: &str, base: Option<String>, line: u32, text: &str) -> FilesAsk {
    FilesAsk::Write {
        path: path.into(),
        base,
        edits: vec![LineEdit {
            from: line,
            to: line + 1,
            lines: vec![text.into()],
        }],
    }
}

/// Makes a link, or says this system can't.
fn link(target: impl AsRef<Path>, at: &Path) -> bool {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, at).unwrap();
        true
    }
    #[cfg(not(unix))]
    {
        let _ = (target, at);
        false
    }
}

#[test]
fn the_files_are_the_checkouts_whatever_folder_the_agent_is_in() {
    let tree = Tree::new();
    let FilesAnswer::Opened { root } =
        run(&tree.at("src"), None, FilesAsk::Open, &bare_home()).unwrap()
    else {
        panic!("it opens");
    };
    assert_eq!(Path::new(&root.path), tree.root());
    assert_eq!((root.folder.as_str(), root.git), ("src", true));

    let bare = TempDir::new();
    fs::write(bare.path().join("a"), "a").unwrap();
    let FilesAnswer::Opened { root } =
        run(bare.path(), None, FilesAsk::Open, &bare_home()).unwrap()
    else {
        panic!("it opens");
    };
    assert_eq!((root.folder.as_str(), root.git), ("", false));
    let gone = run(
        &bare.path().join("none"),
        None,
        FilesAsk::Open,
        &bare_home(),
    )
    .unwrap_err();
    assert_eq!(gone.why, FilesWhy::Missing);
}

#[test]
fn a_folder_lists_its_files_and_what_git_ignores() {
    let tree = Tree::new();
    for path in [
        "file10",
        "file2",
        "B/x",
        "a/y",
        ".env",
        "target/debug/app",
        "keep/log",
        "keep/log.txt",
        "src/secrets/mod.rs",
    ] {
        tree.write(path, "x");
    }
    tree.write(".gitignore", "/target\n.env\nlog*\n!log.txt\n");
    tree.write("keep/.gitignore", "log.txt\n");
    let top = tree.list("");
    let names: Vec<&str> = top.entries.iter().map(|one| one.name.as_str()).collect();
    assert_eq!(
        names,
        [
            "a",
            "B",
            "keep",
            "src",
            "target",
            ".env",
            ".gitignore",
            "file2",
            "file10"
        ]
    );
    let entry = |listed: &FolderFiles, name: &str| {
        listed
            .entries
            .iter()
            .find(|one| one.name == name)
            .unwrap()
            .clone()
    };
    assert!(entry(&top, "target").ignored && entry(&top, ".env").ignored);
    assert!(entry(&top, ".env").secret && !entry(&top, "file2").ignored);
    assert_eq!(entry(&top, "a").kind, FileEntryKind::Folder);
    assert!(
        entry(&tree.list("target"), "debug").ignored,
        "in an ignored folder"
    );
    let keep = tree.list("keep");
    // The nearest patterns win.
    assert!(entry(&keep, "log").ignored && entry(&keep, "log.txt").ignored);
    assert!(
        !entry(&tree.list("src/secrets"), "mod.rs").secret,
        "it's code"
    );
    tree.write(".git/info/exclude", "file2\n");
    assert!(entry(&tree.list(""), "file2").ignored);

    assert_eq!(tree.list("none").refused, Some(FilesWhy::Missing));
    assert_eq!(tree.list("file2").refused, Some(FilesWhy::Missing));
    assert_eq!(tree.list(".git").refused, Some(FilesWhy::Outside));
    let stamp = top.stamp;
    assert_ne!(tree.list("").stamp, stamp);
}

#[test]
fn a_long_folder_is_cut_and_says_so() {
    let tree = Tree::new();
    fs::create_dir(tree.at("many")).unwrap();
    for i in 0..=MAX_FOLDER_ENTRIES {
        fs::write(tree.at("many").join(format!("f{i}")), "").unwrap();
    }
    let listed = tree.list("many");
    assert!(listed.truncated);
    assert_eq!(listed.entries.len(), MAX_FOLDER_ENTRIES);
    assert_eq!(listed.entries[10].name, "f10");
    // What's past the cut counts for the stamp.
    fs::write(tree.at("many/z"), "").unwrap();
    assert_ne!(tree.list("many").stamp, listed.stamp);
}

#[test]
fn no_path_leads_out_of_the_checkout_or_into_gits_folder() {
    let tree = Tree::new();
    let outside = tree.root().parent().unwrap().join("outside");
    let full = outside.to_string_lossy().into_owned();
    let mut paths = vec![
        "../outside",
        "src/../../outside",
        "src/../src/main.rs",
        "/etc/hosts",
        &full,
        "./src",
        "src//main.rs",
        ".git/config",
        ".GIT/config",
        "src/.git",
        ".git.",
        "src/",
        "a\0b",
    ];
    if cfg!(windows) {
        paths.extend(["src\\..\\..\\outside", "C:\\Windows", "src/main.rs:stream"]);
    }
    for path in paths {
        for ask in [reads(path), writes(path, None, 0, "x")] {
            assert_eq!(tree.why(ask), FilesWhy::Outside, "{path:?}");
        }
        assert_eq!(tree.list(path).refused, Some(FilesWhy::Outside), "{path:?}");
    }
    assert_eq!(fs::read_to_string(&outside).unwrap(), "outside\n");
    assert_eq!(tree.why(reads("src")), FilesWhy::NotAFile);
    assert_eq!(tree.why(reads("")), FilesWhy::NotAFile);
    assert_eq!(tree.why(reads("src/none")), FilesWhy::Missing);
}

#[test]
fn a_link_opens_what_it_leads_to_here_and_nothing_elsewhere() {
    let tree = Tree::new();
    let up = tree.root().parent().unwrap().to_owned();
    if !link("main.rs", &tree.at("src/same")) {
        return;
    }
    link("../src", &tree.at("src/loop"));
    link(tree.at("src/main.rs"), &tree.at("full"));
    link("../outside", &tree.at("out"));
    link(up.join("outside"), &tree.at("out-full"));
    link(&up, &tree.at("up"));
    link(".git", &tree.at("git"));
    link("nowhere", &tree.at("dangling"));
    link("round", &tree.at("round"));
    fs::create_dir(tree.at("sub")).unwrap();
    link("../../work/src/main.rs", &tree.at("sub/back-in"));

    for (path, real) in [
        ("src/same", "src/main.rs"),
        ("full", "src/main.rs"),
        ("src/loop/loop/main.rs", "src/main.rs"),
    ] {
        let part = tree.read(path);
        assert_eq!(
            (part.facts.path.as_str(), part.text.len()),
            (real, 14),
            "{path}"
        );
    }
    // One that leaves the checkout on its way back in counts as outside.
    for path in [
        "out",
        "out-full",
        "up/outside",
        "git/config",
        "round",
        "sub/back-in",
    ] {
        assert_eq!(tree.why(reads(path)), FilesWhy::Outside, "{path}");
        assert_eq!(
            tree.why(writes(path, None, 0, "x")),
            FilesWhy::Outside,
            "{path}"
        );
    }
    assert_eq!(tree.why(reads("dangling")), FilesWhy::Missing);
    assert_eq!(tree.list("up").refused, Some(FilesWhy::Outside));

    let top = tree.list("");
    let kind = |name: &str| {
        let entry = top.entries.iter().find(|one| one.name == name).unwrap();
        assert!(entry.link, "{name}");
        entry.kind
    };
    assert_eq!(kind("full"), FileEntryKind::File);
    for name in ["out", "up", "git", "dangling", "round"] {
        assert_eq!(kind(name), FileEntryKind::Other, "{name}");
    }
    // A write through a link changes the file, and the link stays.
    let version = tree.version("full");
    tree.ask(writes("full", Some(version), 0, "ONE")).unwrap();
    assert_eq!(tree.text("src/main.rs"), "ONE\ntwo\nthree\n");
    assert!(tree.at("full").is_symlink());
}

#[cfg(unix)]
#[test]
fn a_folder_that_turns_into_a_link_is_never_followed() {
    use std::sync::atomic::{AtomicBool, Ordering};

    let tree = Tree::new();
    let elsewhere = tree.root().parent().unwrap().join("elsewhere");
    fs::create_dir(&elsewhere).unwrap();
    fs::write(elsewhere.join("file"), "theirs").unwrap();
    tree.write("spot/file", "ours");
    fs::rename(tree.at("spot"), tree.at("real")).unwrap();
    link(&elsewhere, &tree.at("fake"));
    let stop = AtomicBool::new(false);
    std::thread::scope(|scope| {
        let (root, done) = (tree.root(), &stop);
        // One moment it's the folder, the next a link out.
        scope.spawn(move || {
            while !done.load(Ordering::Relaxed) {
                for from in ["real", "fake"] {
                    let _ = fs::rename(root.join(from), root.join("spot"));
                    let _ = fs::rename(root.join("spot"), root.join(from));
                }
            }
        });
        let until = Instant::now() + Duration::from_millis(700);
        while Instant::now() < until {
            if let Ok(FilesAnswer::Read { part }) = tree.ask(reads("spot/file")) {
                assert_eq!(part.text, "ours");
            }
            let _ = tree.ask(writes("spot/new", None, 0, "x"));
            if let Ok(FilesAnswer::Listed { folders }) = tree.ask(FilesAsk::List {
                folders: vec!["spot".into()],
            }) {
                assert!(folders[0].entries.iter().all(|one| one.name != "theirs"));
            }
        }
        stop.store(true, Ordering::Relaxed);
    });
    let names: Vec<_> = fs::read_dir(&elsewhere)
        .unwrap()
        .map(|it| it.unwrap().file_name())
        .collect();
    assert_eq!(names, ["file"]);
    assert_eq!(
        fs::read_to_string(elsewhere.join("file")).unwrap(),
        "theirs"
    );
}

#[test]
fn a_file_reads_in_parts_of_one_moment() {
    let tree = Tree::new();
    // Every part ends inside a character.
    let text = format!("x{}", "\u{e9}".repeat(MAX_FILE_PART));
    tree.write("long", &text);
    let first = tree.read("long");
    assert_eq!(first.total as usize, text.len());
    let mut all = first.text;
    let mut next = first.next;
    let part = |from: u32, version: &str| {
        tree.ask(FilesAsk::Read {
            path: "long".into(),
            side: FileSide::Disk,
            from,
            version: Some(version.into()),
            secret: false,
        })
    };
    while let Some(from) = next {
        let FilesAnswer::Read { part } = part(from, &first.facts.version).unwrap() else {
            panic!("a part");
        };
        all.push_str(&part.text);
        next = part.next;
    }
    assert!(all == text);
    assert_eq!(
        part(1, &first.facts.version).unwrap_err().why,
        FilesWhy::Invalid
    );
    tree.write("long", format!("{text}."));
    let late = part(MAX_FILE_PART as u32, &first.facts.version);
    assert_eq!(late.unwrap_err().why, FilesWhy::Changed);
}

#[test]
fn what_isnt_text_or_is_too_large_doesnt_open() {
    let tree = Tree::new();
    tree.write("picture", b"\x89PNG\0\0");
    assert_eq!(tree.why(reads("picture")), FilesWhy::Binary);
    let large = fs::File::create(tree.at("large")).unwrap();
    large.set_len(MAX_EDITED_FILE as u64 + 1).unwrap();
    assert_eq!(tree.why(reads("large")), FilesWhy::TooLarge);
    #[cfg(unix)]
    {
        let made = Command::new("mkfifo")
            .arg(tree.at("pipe"))
            .status()
            .unwrap();
        assert!(made.success());
        assert_eq!(tree.why(reads("pipe")), FilesWhy::NotAFile);
    }
}

#[test]
fn a_secret_shows_only_once_you_say_so() {
    let tree = Tree::new();
    let key = "-----BEGIN OPENSSH PRIVATE KEY-----\nx\n";
    for (path, text) in [(".env", "TOKEN=x\n"), ("notes.txt", key)] {
        tree.write(path, text);
        assert_eq!(tree.why(reads(path)), FilesWhy::Secret, "{path}");
        let FilesAnswer::Read { part } = tree.ask(shows(path)).unwrap() else {
            panic!("it shows");
        };
        assert!(part.facts.secret && part.text == text);
    }
    if link(".env", &tree.at("plain.txt")) {
        assert_eq!(
            tree.why(reads("plain.txt")),
            FilesWhy::Secret,
            "through a link"
        );
    }
}

#[test]
fn a_write_lands_only_on_the_version_it_started_from() {
    let tree = Tree::new();
    let version = tree.version("src/main.rs");
    let FilesAnswer::Written { facts } = tree
        .ask(writes("src/main.rs", Some(version.clone()), 1, "TWO"))
        .unwrap()
    else {
        panic!("it's written");
    };
    assert_eq!(tree.text("src/main.rs"), "one\nTWO\nthree\n");
    assert_eq!(facts, tree.read("src/main.rs").facts);
    assert_eq!(
        tree.why(writes("src/main.rs", Some(version.clone()), 0, "x")),
        FilesWhy::Changed
    );
    // The same bytes again are the same version.
    tree.write("src/main.rs", "one\ntwo\nthree\n");
    assert_eq!(tree.version("src/main.rs"), version);
    fs::remove_file(tree.at("src/main.rs")).unwrap();
    let ask = writes("src/main.rs", Some(version), 0, "x");
    assert_eq!(tree.why(ask), FilesWhy::Changed);
    assert!(!tree.at("src/main.rs").exists());
    assert_eq!(
        tree.names("src"),
        Vec::<String>::new(),
        "nothing is left beside it"
    );
}

#[test]
fn a_new_file_brings_its_folders_and_never_takes_a_place() {
    let tree = Tree::new();
    tree.ask(writes("new/deep/file.txt", None, 0, "hello"))
        .unwrap();
    assert_eq!(tree.text("new/deep/file.txt"), "hello");
    for path in ["new/deep/file.txt", "new"] {
        assert_eq!(
            tree.why(writes(path, None, 0, "x")),
            FilesWhy::Exists,
            "{path}"
        );
    }
    assert_eq!(
        tree.why(writes("src/main.rs/x", None, 0, "x")),
        FilesWhy::Missing
    );
}

#[cfg(unix)]
#[test]
fn a_write_keeps_the_mode_and_leaves_a_locked_file_alone() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let tree = Tree::new();
    for mode in [0o744, 0o600, 0o664] {
        tree.write("run.sh", "one\n");
        fs::set_permissions(tree.at("run.sh"), fs::Permissions::from_mode(mode)).unwrap();
        tree.ask(writes("run.sh", Some(tree.version("run.sh")), 0, "two"))
            .unwrap();
        let now = fs::metadata(tree.at("run.sh")).unwrap().mode() & 0o777;
        assert_eq!(now, mode, "{now:o}");
    }
    fs::set_permissions(tree.at("run.sh"), fs::Permissions::from_mode(0o444)).unwrap();
    let part = tree.read("run.sh");
    assert!(part.facts.read_only);
    let ask = writes("run.sh", Some(part.facts.version), 0, "x");
    assert_eq!(tree.why(ask), FilesWhy::Denied);
    assert_eq!(tree.text("run.sh"), "two\n");
}

#[test]
fn a_file_in_a_repository_inside_this_one_can_be_written() {
    let tree = Tree::new();
    tree.write("vendor/lib/a.txt", "one\n");
    tree.write("vendor/lib/.git", "gitdir: elsewhere\n");
    let version = tree.version("vendor/lib/a.txt");
    tree.ask(writes("vendor/lib/a.txt", Some(version), 0, "two"))
        .unwrap();
    assert_eq!(tree.text("vendor/lib/a.txt"), "two\n");
    assert_eq!(tree.names("vendor/lib"), ["a.txt"]);
}

// Windows lets nobody replace a file that's being read.
#[cfg(unix)]
#[test]
fn an_agent_that_writes_all_the_time_never_loses_a_line() {
    // An agent adds a line to the file's end over and over, and a save
    // changes its first one. Whatever comes between, every line is there.
    let tree = Tree::new();
    tree.write("log", "0\n");
    let path = tree.at("log");
    let (mut saved, mut kept) = (0, 0);
    std::thread::scope(|scope| {
        let agent = scope.spawn(move || {
            for i in 1..=300 {
                let text = fs::read_to_string(&path).unwrap_or_default();
                let part = path.with_file_name("agents-own");
                fs::write(&part, format!("{text}line {i}\n")).unwrap();
                // It loses what's saved between its own read and this. That's
                // the agent's to say, so only its own lines are looked for.
                fs::rename(&part, &path).unwrap();
            }
        });
        while !agent.is_finished() {
            let Ok(FilesAnswer::Read { part }) = tree.ask(reads("log")) else {
                continue;
            };
            let ask = writes("log", Some(part.facts.version), 0, &format!("{saved}"));
            match tree.ask(ask) {
                Ok(_) => saved += 1,
                Err(no) if no.why == FilesWhy::Failed => {
                    // Two of the agent's writes came in the moment of one save,
                    // so nothing says which is the newer, and both stay.
                    assert!(no.reason.contains(".maxhq-"), "{}", no.reason);
                    kept += 1;
                }
                Err(no) => assert_eq!(no.why, FilesWhy::Changed, "{}", no.reason),
            }
        }
    });
    let text = tree.text("log");
    let lines: Vec<&str> = text.lines().skip(1).collect();
    assert_eq!(lines.last(), Some(&"line 300"));
    assert!(saved > 0);
    let left = tree.names("");
    let beside = left
        .iter()
        .filter(|name| name.starts_with(".maxhq"))
        .count();
    assert!(beside <= 2 * kept, "{left:?}");
    // And the file still saves.
    let version = tree.version("log");
    tree.ask(writes("log", Some(version), 0, "last")).unwrap();
}

#[test]
fn marks_say_what_differs_from_the_last_commit() {
    let tree = Tree::new();
    tree.write("gone", "x\n");
    tree.write("moves", "a line that's long enough to know again\n");
    tree.commit();
    tree.write("src/main.rs", "one\n");
    tree.write("new/a", "x");
    fs::remove_file(tree.at("gone")).unwrap();
    tree.git(&["mv", "moves", "moved"]);
    let marks = || match tree.ask(FilesAsk::Marks { trusted: None }).unwrap() {
        FilesAnswer::Marks { marks, stamp, .. } => (marks, stamp),
        other => panic!("{other:?}"),
    };
    let (found, stamp) = marks();
    let mut found: Vec<(&str, MarkKind)> = found
        .iter()
        .map(|one| (one.path.as_str(), one.mark))
        .collect();
    found.sort_by_key(|(path, _)| *path);
    assert_eq!(
        found,
        [
            ("gone", MarkKind::Deleted),
            ("moved", MarkKind::Renamed),
            ("new/", MarkKind::Untracked),
            ("src/main.rs", MarkKind::Modified),
        ]
    );
    assert_eq!(marks().1, stamp, "they stay the same");
    let place = place::Place::open(&tree.root(), None).unwrap();
    assert!(!marks::moved(&place, &stamp));
    tree.commit();
    assert!(marks::moved(&place, &stamp));

    // The last commit's side of a file, and a file it doesn't have.
    tree.write("src/main.rs", "changed\n");
    let committed = |path: &str| {
        tree.ask(FilesAsk::Read {
            path: path.into(),
            side: FileSide::Committed,
            from: 0,
            version: None,
            secret: false,
        })
    };
    let FilesAnswer::Read { part } = committed("src/main.rs").unwrap() else {
        panic!("it's committed");
    };
    assert_eq!(part.text, "one\n");
    assert_eq!(committed("gone").unwrap_err().why, FilesWhy::Missing);
}

#[test]
fn a_repository_that_names_programs_waits_for_a_yes() {
    let tree = Tree::new();
    tree.commit();
    tree.git(&["config", "filter.odd.clean", "touch ran"]);
    let FilesAnswer::NeedsTrust { settings, token } =
        tree.ask(FilesAsk::Marks { trusted: None }).unwrap()
    else {
        panic!("it asks first");
    };
    assert!(settings[0].contains("touch ran"));
    let committed = FilesAsk::Read {
        path: "src/main.rs".into(),
        side: FileSide::Committed,
        from: 0,
        version: None,
        secret: false,
    };
    assert_eq!(tree.why(committed.clone()), FilesWhy::Denied);
    let agreed = FilesAsk::Marks {
        trusted: Some(token),
    };
    assert!(matches!(tree.ask(agreed), Ok(FilesAnswer::Marks { .. })));
    assert!(tree.ask(committed).is_ok());
    // In a container nothing asks.
    let asked = run(
        &tree.root(),
        tree.top().as_deref(),
        FilesAsk::Marks { trusted: None },
        &tree.home(false),
    );
    assert!(matches!(asked, Ok(FilesAnswer::Marks { .. })));
}

#[test]
fn a_rename_moves_a_thing_and_never_takes_a_place() {
    let tree = Tree::new();
    tree.write("a/one", "1");
    tree.write("b/two", "2");
    let rename = |from: &str, to: &str| FilesAsk::Rename {
        from: from.into(),
        to: to.into(),
    };
    assert_eq!(tree.ask(rename("a/one", "b/one")), Ok(FilesAnswer::Done));
    assert_eq!(tree.names("b"), ["one", "two"]);
    assert_eq!(tree.ask(rename("b", "a/c")), Ok(FilesAnswer::Done));
    assert_eq!(tree.text("a/c/two"), "2");
    for (from, to, why) in [
        ("a/c/one", "a/c/two", FilesWhy::Exists),
        ("a/none", "a/x", FilesWhy::Missing),
        ("a/c/one", "none/x", FilesWhy::Missing),
        ("a", "a/c/a", FilesWhy::Invalid),
        ("", "x", FilesWhy::Invalid),
        ("a", "../a", FilesWhy::Outside),
        ("a", ".git/hooks/pre-commit", FilesWhy::Outside),
        (".git/config", "x", FilesWhy::Outside),
    ] {
        assert_eq!(tree.why(rename(from, to)), why, "{from} to {to}");
    }
    // Only its capitals, also where the disk takes both as one name.
    assert_eq!(
        tree.ask(rename("a/c/one", "a/c/ONE")),
        Ok(FilesAnswer::Done)
    );
    assert_eq!(tree.names("a/c"), ["ONE", "two"]);
    if link(
        tree.root().parent().unwrap().join("outside"),
        &tree.at("out"),
    ) {
        assert_eq!(tree.ask(rename("out", "a/out")), Ok(FilesAnswer::Done));
        assert!(tree.at("a/out").is_symlink());
        assert_eq!(tree.why(rename("a/c/ONE", "a/out/x")), FilesWhy::Outside);
    }
    assert_eq!(
        tree.ask(FilesAsk::MakeFolder {
            path: "x/y/z".into()
        }),
        Ok(FilesAnswer::Done)
    );
    assert!(tree.at("x/y/z").is_dir());
    let again = FilesAsk::MakeFolder { path: "x/y".into() };
    assert_eq!(tree.why(again), FilesWhy::Exists);
}

#[test]
fn what_you_delete_comes_back_unless_something_took_its_place() {
    let tree = Tree::new();
    tree.write("a/one", "1");
    tree.write("a/deep/two", "2");
    tree.write("b", "b");
    let linked = link("../outside", &tree.at("a/out"));
    let deleted = |paths: &[&str]| tree.delete(paths).unwrap();
    // A file in a folder that goes too, and one twice.
    let undo = deleted(&["b", "a/deep/two", "a", "b"]);
    assert_eq!(tree.names(""), ["src"]);
    assert!(tree.root().parent().unwrap().join("outside").exists());
    let back = |undo| tree.undelete(undo);
    assert_eq!(back(undo), Ok(()));
    assert_eq!(
        (tree.text("a/deep/two"), tree.text("b")),
        ("2".into(), "b".into())
    );
    assert_eq!(tree.at("a/out").is_symlink(), linked);
    assert_eq!(
        back(undo).unwrap_err().why,
        FilesWhy::Missing,
        "it's back already"
    );

    let undo = deleted(&["a", "b"]);
    tree.write("b", "new");
    let no = back(undo).unwrap_err();
    assert_eq!(no.why, FilesWhy::Exists);
    assert!(no.reason.starts_with("b stays deleted"), "{}", no.reason);
    assert_eq!(
        (tree.text("a/one"), tree.text("b")),
        ("1".into(), "new".into())
    );
    // Once there's room again, the rest comes too.
    fs::remove_file(tree.at("b")).unwrap();
    assert_eq!(back(undo), Ok(()));
    assert_eq!(tree.text("b"), "b");

    // When one can't go, none does.
    for bad in ["none", "../outside", ".git", ""] {
        assert!(tree.delete(&["b", bad]).is_err(), "{bad}");
        assert_eq!(tree.text("b"), "b");
    }
    let never = back(FileDeleteId::generate()).unwrap_err();
    assert_eq!(never.why, FilesWhy::Missing);
    // Another checkout's stay where they are.
    let undo = deleted(&["b"]);
    let other = Tree::new();
    let asked = run(
        &other.root(),
        other.top().as_deref(),
        FilesAsk::Undelete { undo },
        &tree.home(true),
    );
    assert_eq!(asked.unwrap_err().why, FilesWhy::Missing);
    change::prune(&tree.temp.path().join("data"));
    assert_eq!(back(undo), Ok(()), "it's kept a while");
}

#[test]
fn an_ask_never_lands_in_another_checkout_than_the_one_that_was_opened() {
    let tree = Tree::new();
    tree.commit();
    tree.git(&["worktree", "add", "--quiet", "trees/one"]);
    let cwd = tree.at("trees/one");
    let ask = |top: &Path, ask: FilesAsk| run(&cwd, top.to_str(), ask, &tree.home(true));
    // As `open` names it, which on Windows isn't how the test's folder does.
    let opened = tree.root().join("trees").join("one");
    let Ok(FilesAnswer::Read { part }) = ask(&opened, reads("src/main.rs")) else {
        panic!("it reads");
    };
    // It goes, and a build that still runs makes its folder again.
    tree.git(&["worktree", "remove", "--force", "trees/one"]);
    fs::create_dir_all(cwd.join("target")).unwrap();
    let write = || writes("src/main.rs", Some(part.facts.version.clone()), 0, "ONE");
    let delete = || FilesAsk::Delete {
        paths: vec!["src/main.rs".into()],
        undo: FileDeleteId::generate(),
    };
    let list = || FilesAsk::List {
        folders: vec![String::new()],
    };
    for what in [reads("src/main.rs"), write(), delete(), list()] {
        let no = ask(&opened, what.clone()).unwrap_err();
        assert_eq!(no.why, FilesWhy::Moved, "{what:?}");
    }
    assert_eq!(tree.text("src/main.rs"), "one\ntwo\nthree\n");
    // Opened again, it's the other checkout, in so many words.
    let Ok(FilesAnswer::Opened { root }) = run(&cwd, None, FilesAsk::Open, &bare_home()) else {
        panic!("it opens");
    };
    assert_eq!(Path::new(&root.path), tree.root());
    assert!(matches!(
        ask(&tree.root(), write()),
        Ok(FilesAnswer::Written { .. })
    ));

    // A folder in no checkout that becomes one, and one around it.
    let bare = TempDir::new();
    let above = maxhq_core::fs_ext::canonicalize(bare.path()).unwrap();
    let folder = above.join("plain").join("inside");
    fs::create_dir_all(&folder).unwrap();
    let here = |top: &Path| run(&folder, top.to_str(), list(), &bare_home());
    assert!(here(&folder).is_ok());
    fs::create_dir_all(above.join(".git/objects")).unwrap();
    fs::create_dir_all(above.join(".git/refs")).unwrap();
    fs::write(above.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    assert_eq!(here(&folder).unwrap_err().why, FilesWhy::Moved);
    assert!(here(&above).is_ok());
}

#[tokio::test]
async fn every_ask_but_the_first_names_its_folder() {
    let tree = Tree::new();
    let home = tree.home(true);
    let query = || TextQuery {
        text: "one".into(),
        regex: false,
        case: true,
        word: false,
        include: Vec::new(),
        exclude: Vec::new(),
        ignored: false,
    };
    let elsewhere = Some(tree.temp.path().to_string_lossy().into_owned());
    for ask in [
        reads("src/main.rs"),
        FilesAsk::Watch {
            watch: FileWatchId::derive("elsewhere"),
            folders: vec![HeldFolder {
                path: String::new(),
                stamp: None,
            }],
            files: Vec::new(),
            marks: None,
        },
        FilesAsk::Search {
            search: FileSearchId::derive("elsewhere"),
            query: query(),
        },
    ] {
        for (top, why) in [
            (None, FilesWhy::Invalid),
            (elsewhere.clone(), FilesWhy::Moved),
        ] {
            let answer = here(tree.root(), top, ask.clone(), home.clone()).await;
            let FilesAnswer::Refused { why: said, .. } = answer else {
                panic!("{ask:?} gave {answer:?}");
            };
            assert_eq!(said, why, "{ask:?}");
        }
    }
}

#[test]
fn a_delete_asked_again_goes_on_with_the_same_one() {
    let tree = Tree::new();
    tree.write("a/one", "1");
    tree.write("b", "b");
    let undo = FileDeleteId::generate();
    let delete = || {
        tree.ask(FilesAsk::Delete {
            paths: vec!["a".into(), "b".into()],
            undo,
        })
    };
    assert_eq!(delete(), Ok(FilesAnswer::Done));
    // Its answer got lost.
    assert_eq!(delete(), Ok(FilesAnswer::Done));
    // It stopped after the first one, as when a container's process dies.
    let store = tree.temp.path().join("data/deleted").join(undo.to_string());
    fs::rename(store.join("1"), tree.at("b")).unwrap();
    assert_eq!(delete(), Ok(FilesAnswer::Done));
    assert_eq!(tree.names(""), ["src"]);
    tree.undelete(undo).unwrap();
    assert_eq!(
        (tree.text("a/one"), tree.text("b")),
        ("1".into(), "b".into())
    );
    // Or before it took anything, with half a note.
    let undo = FileDeleteId::generate();
    let store = tree.temp.path().join("data/deleted").join(undo.to_string());
    fs::create_dir_all(&store).unwrap();
    fs::write(store.join("note.json"), "{\"root\":").unwrap();
    let paths = vec!["b".into()];
    let deleted = tree.ask(FilesAsk::Delete { paths, undo });
    assert_eq!(deleted, Ok(FilesAnswer::Done));
    tree.undelete(undo).unwrap();
    assert_eq!(tree.text("b"), "b");
}

#[test]
fn a_deletes_name_isnt_taken_by_another_one() {
    let tree = Tree::new();
    tree.write("a", "a");
    tree.write("b", "b");
    let undo = FileDeleteId::generate();
    let delete = |path: &str| {
        let paths = vec![path.to_owned()];
        tree.ask(FilesAsk::Delete { paths, undo })
    };
    assert_eq!(delete("a"), Ok(FilesAnswer::Done));
    assert_eq!(delete("b").unwrap_err().why, FilesWhy::Invalid);
    assert_eq!(tree.names(""), ["src", "b"]);
    tree.undelete(undo).unwrap();
    assert_eq!(tree.text("a"), "a");
}

/// The disks people carry around know neither a rename that spares what's
/// there nor hard links, and keep a Mac's extra facts in files of their own.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "mounts small disk images"]
fn the_files_on_an_exfat_or_fat_disk_change_like_any_other() {
    for kind in ["ExFAT", "MS-DOS"] {
        let temp = TempDir::new();
        let (image, disk) = (temp.path().join("small.dmg"), temp.path().join("disk"));
        fs::create_dir(&disk).unwrap();
        let hdiutil = |args: &[&str]| {
            let ran = Command::new("hdiutil").args(args).output().unwrap();
            assert!(ran.status.success(), "{args:?}: {ran:?}");
        };
        let (image, at) = (image.to_str().unwrap(), disk.to_str().unwrap());
        hdiutil(&["create", "-quiet", "-size", "24m", "-fs", kind, image]);
        hdiutil(&["attach", "-quiet", "-nobrowse", "-mountpoint", at, image]);
        let result = std::panic::catch_unwind(|| {
            let root = maxhq_core::fs_ext::canonicalize(&disk).unwrap();
            let root = root.join("work");
            fs::create_dir(&root).unwrap();
            let home = Home {
                asks: true,
                data: Some(temp.path().join("data")),
            };
            let ask = |ask: FilesAsk| {
                run(&root, root.to_str(), ask.clone(), &home)
                    .unwrap_or_else(|no| panic!("{kind}: {ask:?}: {no:?}"))
            };
            let text = |path: &str| fs::read_to_string(root.join(path)).unwrap();
            let renames = |from: &str, to: &str| FilesAsk::Rename {
                from: from.into(),
                to: to.into(),
            };
            for path in ["pics/a", "pics/deep/b", "one"] {
                ask(writes(path, None, 0, "new"));
            }
            let FilesAnswer::Read { part } = ask(reads("one")) else {
                panic!("it reads");
            };
            ask(writes("one", Some(part.facts.version), 0, "saved"));
            assert_eq!(text("one"), "saved");
            ask(renames("one", "two"));
            ask(renames("pics", "photos"));
            let taken = run(&root, root.to_str(), renames("two", "photos/a"), &home);
            assert_eq!(taken.unwrap_err().why, FilesWhy::Exists);
            // Something of the Mac's own on a file, as a Finder tag is.
            let tagged = Command::new("xattr")
                .args(["-w", "com.example.tag", "red"])
                .arg(root.join("photos/a"))
                .status();
            assert!(tagged.unwrap().success());
            let undo = FileDeleteId::generate();
            let paths = vec!["photos".into(), "two".into()];
            ask(FilesAsk::Delete { paths, undo });
            assert!(!root.join("photos").exists() && !root.join("two").exists());
            ask(FilesAsk::Undelete { undo });
            assert_eq!(
                (text("photos/deep/b"), text("two")),
                ("new".into(), "saved".into())
            );
            let tag = Command::new("xattr")
                .args(["-p", "com.example.tag"])
                .arg(root.join("photos/a"))
                .output()
                .unwrap();
            assert_eq!(tag.stdout, b"red\n", "{kind}");
            let names = fs::read_dir(&root).unwrap().flatten();
            let left: Vec<_> = names
                .map(|entry| entry.file_name().into_string().unwrap())
                .filter(|name| name.contains(".maxhq-"))
                .collect();
            assert_eq!(left, [""; 0], "{kind}");
        });
        hdiutil(&["detach", "-quiet", "-force", at]);
        result.unwrap();
    }
}

#[test]
fn a_stopped_save_leaves_nothing_the_editor_shows_or_finds() {
    let tree = Tree::new();
    let left = "src/.maxhq-1a2b3c4d-0123456789ab.new";
    tree.write(left, "KEY=one");
    let listed = tree.list("src");
    let entry = listed.entries.iter().find(|one| left.ends_with(&one.name));
    assert!(entry.is_some_and(|one| one.secret && one.ignored));
    assert_eq!(tree.why(reads(left)), FilesWhy::Secret);
    let ask = FilesAsk::Find {
        query: "maxhq".into(),
    };
    let Ok(FilesAnswer::Matches { matches }) = tree.ask(ask) else {
        panic!("it looks");
    };
    assert_eq!(matches, []);
}

mod watching {
    use super::*;

    fn held(tree: &Tree, folders: &[&str], files: &[&str]) -> FilesAsk {
        FilesAsk::Watch {
            watch: FileWatchId::derive(&tree.root().to_string_lossy()),
            folders: folders
                .iter()
                .map(|&path| HeldFolder {
                    path: path.into(),
                    stamp: Some(tree.list(path).stamp),
                })
                .collect(),
            files: files
                .iter()
                .map(|&path| HeldFile {
                    path: path.into(),
                    version: Some(tree.version(path)),
                })
                .collect(),
            marks: None,
        }
    }

    /// What a watch that began just now says after `change`.
    async fn after(
        tree: &Tree,
        ask: FilesAsk,
        change: impl FnOnce(),
    ) -> (Vec<String>, Vec<String>) {
        let waits = tokio::spawn(here(tree.root(), tree.top(), ask, tree.home(true)));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(!waits.is_finished(), "nothing changed yet");
        change();
        let answer = tokio::time::timeout(Duration::from_secs(10), waits).await;
        match answer.expect("it hears of the change").unwrap() {
            FilesAnswer::Changed { folders, files, .. } => {
                (folders, files.into_iter().map(|one| one.path).collect())
            }
            other => panic!("{other:?}"),
        }
    }

    fn none() -> Vec<String> {
        Vec::new()
    }

    #[tokio::test]
    async fn it_answers_once_something_shown_changes() {
        let tree = Tree::new();
        tree.write("other/file", "x\n");
        let ask = held(&tree, &["", "src"], &["src/main.rs"]);
        let heard = after(&tree, ask, || {
            // Neither shows: a file in a closed folder, and one that's only
            // touched.
            tree.write("other/file", "y\n");
            tree.write("src/main.rs", "one\ntwo\nthree\n");
            tree.write("src/new", "");
        });
        assert_eq!(heard.await, (vec!["src".to_owned()], none()));

        let ask = held(&tree, &["", "src"], &["src/main.rs"]);
        let heard = after(&tree, ask, || {
            // As an agent's tool replaces a file.
            tree.write("src/part", "ONE\n");
            fs::rename(tree.at("src/part"), tree.at("src/main.rs")).unwrap();
        });
        assert_eq!(heard.await, (none(), vec!["src/main.rs".to_owned()]));

        let ask = held(&tree, &["", "src"], &["src/main.rs"]);
        let heard = after(&tree, ask, || fs::remove_dir_all(tree.at("src")).unwrap());
        let (folders, files) = heard.await;
        assert_eq!(files, ["src/main.rs"]);
        assert!(folders.contains(&"src".to_owned()), "{folders:?}");
    }

    #[tokio::test]
    async fn new_patterns_dim_the_folders_below_them() {
        let tree = Tree::new();
        let ask = held(&tree, &["src"], &[]);
        let FilesAsk::Watch { mut folders, .. } = held(&tree, &[""], &[]) else {
            unreachable!()
        };
        let FilesAsk::Watch {
            watch,
            folders: src,
            files,
            marks,
        } = ask
        else {
            unreachable!()
        };
        folders.extend(src);
        let ask = FilesAsk::Watch {
            watch,
            folders,
            files,
            marks,
        };
        let heard = after(&tree, ask, || tree.write(".gitignore", "main.rs\n"));
        assert_eq!(heard.await.0, ["", "src"]);
    }

    #[tokio::test]
    async fn what_changed_before_it_began_shows_at_once() {
        let tree = Tree::new();
        let ask = held(&tree, &[], &["src/main.rs"]);
        tree.write("src/main.rs", "x\n");
        let began = Instant::now();
        let FilesAnswer::Changed { files, .. } =
            here(tree.root(), tree.top(), ask, tree.home(true)).await
        else {
            panic!("it changed");
        };
        assert_eq!(files[0].version, Some(tree.version("src/main.rs")));
        assert!(began.elapsed() < Duration::from_secs(5));
    }

    #[tokio::test]
    async fn a_newer_ask_ends_the_one_before() {
        let tree = Tree::new();
        let ask = held(&tree, &[""], &["src/main.rs"]);
        let FilesAsk::Watch { watch, .. } = ask else {
            unreachable!()
        };
        let first = tokio::spawn(here(tree.root(), tree.top(), ask, tree.home(true)));
        tokio::time::sleep(Duration::from_millis(100)).await;
        let last = FilesAsk::Watch {
            watch,
            folders: Vec::new(),
            files: Vec::new(),
            marks: None,
        };
        let nothing = FilesAnswer::Changed {
            folders: Vec::new(),
            files: Vec::new(),
            marks: false,
        };
        assert_eq!(
            here(tree.root(), tree.top(), last, tree.home(true)).await,
            nothing
        );
        let first = tokio::time::timeout(Duration::from_secs(5), first).await;
        assert_eq!(first.expect("it ended").unwrap(), nothing);
    }
}

mod searching {
    use maxhq_protocol::files::{FoundFile, TextQuery};
    use maxhq_protocol::ids::FileSearchId;

    use super::*;

    fn query(text: &str) -> TextQuery {
        TextQuery {
            text: text.into(),
            regex: false,
            case: false,
            word: false,
            include: Vec::new(),
            exclude: Vec::new(),
            ignored: false,
        }
    }

    /// Everything a search finds, by path, and how many secrets it left out.
    async fn all(tree: &Tree, query: TextQuery) -> (Vec<FoundFile>, u32) {
        let search = FileSearchId::generate();
        let mut all = Vec::new();
        loop {
            let ask = FilesAsk::Search {
                search,
                query: query.clone(),
            };
            match here(tree.root(), tree.top(), ask, tree.home(true)).await {
                FilesAnswer::Found {
                    files,
                    done,
                    secrets,
                    ..
                } => {
                    all.extend(files);
                    if done {
                        all.sort_by(|one, other| one.path.cmp(&other.path));
                        return (all, secrets);
                    }
                }
                other => panic!("{other:?}"),
            }
        }
    }

    async fn paths(tree: &Tree, query: TextQuery) -> Vec<String> {
        all(tree, query)
            .await
            .0
            .into_iter()
            .map(|one| one.path)
            .collect()
    }

    #[tokio::test]
    async fn it_finds_text_where_it_should_look() {
        let tree = Tree::new();
        tree.write("a.txt", "Needle\nx\nneedles and a needle\n");
        tree.write("deep/b.rs", b"\xff\xfen\0e\0e\0d\0l\0e\0\n\0");
        tree.write("deep/old.txt", b"caf\xe9 needle\r\n");
        tree.write("target/c.txt", "needle\n");
        tree.write("binary", b"needle\0");
        tree.write(".env", "needle\n");
        tree.write(".gitignore", "target\n");
        tree.write(".ignore", "a.txt\n");
        tree.write(".git/needle", "needle\n");
        link("../outside", &tree.at("out"));

        let (found, secrets) = all(&tree, query("needle")).await;
        let names: Vec<&str> = found.iter().map(|one| one.path.as_str()).collect();
        assert_eq!(names, ["a.txt", "deep/b.rs", "deep/old.txt"]);
        assert_eq!(secrets, 1);
        let lines: Vec<(u32, usize)> = (found[0].lines.iter())
            .map(|line| (line.line, line.spans.len()))
            .collect();
        assert_eq!(lines, [(1, 1), (3, 2)]);
        assert_eq!(paths(&tree, query("outside")).await, Vec::<String>::new());

        let with = |change: fn(&mut TextQuery)| {
            let mut query = query("needle");
            change(&mut query);
            query
        };
        let word = all(&tree, with(|it| it.word = true)).await.0;
        assert_eq!(word[0].lines[1].spans.len(), 1, "not in needles");
        let ignored = paths(&tree, with(|it| it.ignored = true)).await;
        assert!(ignored.contains(&"target/c.txt".to_owned()));
        assert_eq!(
            paths(&tree, with(|it| it.include = vec!["deep".into()])).await,
            ["deep/b.rs", "deep/old.txt"]
        );
        assert_eq!(
            paths(&tree, with(|it| it.exclude = vec!["*.txt".into()])).await,
            ["deep/b.rs"]
        );
        let exact = with(|it| {
            it.text = "^Need.e$".into();
            it.regex = true;
            it.case = true;
        });
        assert_eq!(paths(&tree, exact).await, ["a.txt"]);
        assert_eq!(paths(&tree, query("caf\u{e9}")).await, ["deep/old.txt"]);
        let bad = FilesAsk::Search {
            search: FileSearchId::generate(),
            query: with(|it| {
                it.text = "(".into();
                it.regex = true;
            }),
        };
        let answer = here(tree.root(), tree.top(), bad, tree.home(true)).await;
        assert!(matches!(
            answer,
            FilesAnswer::Refused {
                why: FilesWhy::Invalid,
                ..
            }
        ));
    }

    #[tokio::test]
    async fn too_much_is_cut_and_says_so() {
        let tree = Tree::new();
        for i in 0..12 {
            tree.write(&format!("f{i}"), "x\n".repeat(1_000));
        }
        let search = FileSearchId::generate();
        let (mut lines, mut asks) = (0, 0);
        loop {
            let ask = FilesAsk::Search {
                search,
                query: query("x"),
            };
            let FilesAnswer::Found {
                files,
                done,
                truncated,
                ..
            } = here(tree.root(), tree.top(), ask, tree.home(true)).await
            else {
                panic!("it searches");
            };
            lines += files.iter().map(|one| one.lines.len()).sum::<usize>();
            asks += 1;
            if done {
                assert!(truncated);
                break;
            }
        }
        assert_eq!(lines, maxhq_protocol::files::MAX_SEARCH_LINES);
        assert!(asks >= 10, "a message holds so much");
    }

    #[test]
    fn a_file_is_found_by_its_name() {
        let tree = Tree::new();
        tree.write("deep/down/settings.json", "");
        tree.write("target/settings.json", "");
        tree.write(".gitignore", "target\n");
        let find = |query: &str| match tree.ask(FilesAsk::Find {
            query: query.into(),
        }) {
            Ok(FilesAnswer::Matches { matches }) => {
                matches.into_iter().map(|one| one.path).collect::<Vec<_>>()
            }
            other => panic!("{other:?}"),
        };
        assert_eq!(find("setjson"), ["deep/down/settings.json"]);
        assert_eq!(find("main")[0], "src/main.rs");
    }
}

mod boxed {
    use tokio::io::{duplex, split};

    use super::super::boxed::{serve, InContainer, InFolder};
    use super::*;
    use crate::guest::apart::{Apart, Ends};

    #[tokio::test]
    async fn a_container_answers_through_a_process_of_its_own() {
        let tree = Tree::new();
        let editor: Apart<InContainer> = Apart::new(Arc::new(|| {
            let (ours, theirs) = duplex(1 << 16);
            tokio::spawn(async move {
                let (from, to) = split(theirs);
                serve(from, to, Duration::from_secs(60)).await
            });
            let (from, to) = split(ours);
            Ok(Ends {
                to: Box::new(to),
                from: Box::new(from),
                process: None,
            })
        }));
        let ask = |ask: FilesAsk| {
            editor.ask(InFolder {
                cwd: tree.root().to_string_lossy().into_owned(),
                top: tree.top(),
                ask,
            })
        };
        let text = "x".repeat(3 * MAX_FILE_PART);
        let FilesAnswer::Written { facts } = ask(writes("big", None, 0, &text)).await else {
            panic!("it's written");
        };
        assert_eq!(facts.bytes as usize, text.len());
        let (one, two) = tokio::join!(ask(reads("big")), ask(reads("../outside")));
        assert!(matches!(one, FilesAnswer::Read { part } if part.next.is_some()));
        assert!(matches!(
            two,
            FilesAnswer::Refused {
                why: FilesWhy::Outside,
                ..
            }
        ));
    }
}

/// What each ask costs in a checkout of 100,000 files, in wall time and in
/// this process's own CPU time, which says more on a busy computer.
#[test]
#[ignore = "takes minutes: it makes 100,000 files and measures"]
fn what_the_asks_cost_in_a_big_checkout() {
    const FOLDERS: usize = 1_000;
    const FILES: usize = 100;

    fn cpu() -> Duration {
        let pid = std::process::id().to_string();
        let ran = Command::new("ps")
            .args(["-o", "time=", "-p", &pid])
            .output()
            .unwrap();
        let said = String::from_utf8(ran.stdout).unwrap();
        // Such as 1:02.34, and with hours on a long run.
        let secs = (said.trim().split(':')).fold(0.0, |all, part| {
            all * 60.0 + part.replace('-', ":").parse::<f64>().unwrap_or(0.0)
        });
        Duration::from_secs_f64(secs)
    }

    fn cost(what: &str, times: u32, mut run: impl FnMut()) {
        let (began, before) = (Instant::now(), cpu());
        for _ in 0..times {
            run();
        }
        let (wall, used) = (began.elapsed() / times, (cpu() - before) / times);
        println!("{what}: {wall:.1?} wall, {used:.1?} CPU, over {times}");
    }

    let tree = Tree::new();
    let body = "fn work(count: usize) -> usize {\n    count + 1\n}\n\n".repeat(40);
    for folder in 0..FOLDERS {
        let dir = tree.at(&format!("src/part{}/module{folder}", folder % 20));
        fs::create_dir_all(&dir).unwrap();
        for file in 0..FILES {
            fs::write(dir.join(format!("file{file}.rs")), &body).unwrap();
        }
    }
    tree.write("src/part7/module7/needle.rs", "// the needle\n");
    tree.write(
        "long.txt",
        "a line of a long file, with some words in it\n".repeat(180_000),
    );
    tree.write(".gitignore", "target\n*.log\n");
    tree.commit();

    let ask = |ask: FilesAsk| tree.ask(ask).unwrap();
    cost("open", 50, || drop(ask(FilesAsk::Open)));
    cost("list 100 files", 50, || {
        drop(tree.list("src/part7/module7"))
    });
    let folders: Vec<String> = (0..20).map(|n| format!("src/part{n}")).collect();
    cost("list 20 folders of 50", 20, || {
        drop(ask(FilesAsk::List {
            folders: folders.clone(),
        }));
    });
    cost("read a small file", 50, || {
        drop(tree.read("src/part7/module7/file1.rs"))
    });
    let version = tree.version("long.txt");
    cost("read 8 MB in parts", 5, || {
        let mut next = Some(0);
        while let Some(from) = next {
            let FilesAnswer::Read { part } = ask(FilesAsk::Read {
                path: "long.txt".into(),
                side: FileSide::Disk,
                from,
                version: (from > 0).then(|| version.clone()),
                secret: false,
            }) else {
                panic!("a part");
            };
            next = part.next;
        }
    });
    let mut line = 0;
    cost("write one line", 20, || {
        line += 1;
        let ask_ = writes(
            "src/part7/module7/file1.rs",
            Some(tree.version("src/part7/module7/file1.rs")),
            0,
            &format!("// {line}"),
        );
        drop(ask(ask_));
    });
    cost("marks", 3, || drop(ask(FilesAsk::Marks { trusted: None })));
    let find = |query: &str| {
        ask(FilesAsk::Find {
            query: query.into(),
        })
    };
    cost("find a name, the first time", 1, || drop(find("needle")));
    cost("find a name, each letter after", 20, || {
        drop(find("modfile9"))
    });

    cost("the composer's look for a path", 5, || {
        drop(crate::find::find_paths(&tree.root(), "needle"))
    });

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let search = |text: &str| {
        let query = TextQuery {
            text: text.into(),
            regex: false,
            case: false,
            word: false,
            include: Vec::new(),
            exclude: Vec::new(),
            ignored: false,
        };
        let id = FileSearchId::generate();
        let began = Instant::now();
        let mut first = None;
        runtime.block_on(async {
            loop {
                let ask = FilesAsk::Search {
                    search: id,
                    query: query.clone(),
                };
                match here(tree.root(), tree.top(), ask, tree.home(true)).await {
                    FilesAnswer::Found { files, done, .. } => {
                        if !files.is_empty() {
                            first.get_or_insert(began.elapsed());
                        }
                        if done {
                            break;
                        }
                    }
                    other => panic!("{other:?}"),
                }
            }
        });
        println!("  first found after {first:.1?}");
    };
    cost("search with one hit", 3, || search("the needle"));
    cost("search with 10,000 lines", 3, || search("count + 1"));

    // A watch of 20 folders and 10 files for five seconds.
    let held = |path: &str| HeldFolder {
        path: path.into(),
        stamp: Some(tree.list(path).stamp),
    };
    let watch = FilesAsk::Watch {
        watch: FileWatchId::generate(),
        folders: folders.iter().map(|path| held(path)).collect(),
        files: (0..10)
            .map(|n| {
                let path = format!("src/part7/module7/file{n}.rs");
                HeldFile {
                    version: Some(tree.version(&path)),
                    path,
                }
            })
            .collect(),
        marks: None,
    };
    cost("watch for 5 s", 1, || {
        runtime.block_on(async {
            let waits = here(tree.root(), tree.top(), watch.clone(), tree.home(true));
            let waited = tokio::time::timeout(Duration::from_secs(5), waits).await;
            assert!(waited.is_err(), "nothing changed: {waited:?}");
        });
    });
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
}

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
}

#[cfg(unix)]
#[test]
fn a_delete_to_another_disk_keeps_everything_and_brings_it_back_as_it_was() {
    use change::tests::on_another_disk;

    let tree = Tree::new();
    tree.write("mod/cache/a.go", "a");
    tree.write("mod/cache/sub/b.go", "b");
    tree.write("mod/.env", "KEY=x");
    tree.write("mod/run.sh", "x");
    set_mode(&tree.at("mod/.env"), 0o600);
    set_mode(&tree.at("mod/run.sh"), 0o750);
    // As Go leaves its module cache.
    set_mode(&tree.at("mod/cache/sub"), 0o555);
    set_mode(&tree.at("mod/cache"), 0o555);
    let undo = on_another_disk(|| {}, || tree.delete(&["mod"])).unwrap();
    assert!(!tree.at("mod").exists());
    assert_eq!(tree.names(""), ["src"], "nothing is left beside it");
    on_another_disk(|| {}, || tree.undelete(undo)).unwrap();
    assert_eq!(tree.text("mod/cache/sub/b.go"), "b");
    assert_eq!(tree.text("mod/.env"), "KEY=x");
    for (path, mode) in [
        ("mod/.env", 0o600),
        ("mod/run.sh", 0o750),
        ("mod/cache", 0o555),
        ("mod/cache/sub", 0o555),
    ] {
        assert_eq!(mode_of(&tree.at(path)), mode, "{path}");
    }
    assert!(!tree
        .temp
        .path()
        .join("data/deleted")
        .join(undo.to_string())
        .exists());

    // What an agent adds in that moment stays, with the rest of it.
    let late = tree.at("mod/run.log");
    let no = on_another_disk(
        move || fs::write(late, "late").unwrap(),
        || tree.delete(&["mod"]),
    )
    .unwrap_err();
    assert_eq!(no.why, FilesWhy::Failed);
    assert_eq!(tree.text("mod/run.log"), "late");
    assert_eq!(tree.text("mod/cache/a.go"), "a");
    assert_eq!(tree.names(""), ["mod", "src"]);
    for path in ["mod/cache/sub", "mod/cache"] {
        set_mode(&tree.at(path), 0o755);
    }
}

#[cfg(unix)]
#[test]
fn an_undo_from_another_disk_that_stops_halfway_can_be_done_again() {
    use change::tests::on_another_disk;

    let tree = Tree::new();
    tree.write("two/a", "a");
    tree.write("two/b", "b");
    let undo = on_another_disk(|| {}, || tree.delete(&["two"])).unwrap();
    let kept = tree
        .temp
        .path()
        .join("data/deleted")
        .join(undo.to_string())
        .join("0");
    set_mode(&kept.join("b"), 0);
    let no = on_another_disk(|| {}, || tree.undelete(undo)).unwrap_err();
    assert_eq!(no.why, FilesWhy::Denied);
    assert_eq!(tree.names(""), ["src"], "no half of it shows");
    set_mode(&kept.join("b"), 0o644);
    on_another_disk(|| {}, || tree.undelete(undo)).unwrap();
    assert_eq!(
        (tree.text("two/a"), tree.text("two/b")),
        ("a".into(), "b".into())
    );
}

#[test]
fn an_edit_that_makes_a_text_binary_is_refused_before_it_lands() {
    let tree = Tree::new();
    let text = format!("{}\n\0end", "x".repeat(9_000));
    tree.write("long", &text);
    let version = tree.version("long");
    let edits = vec![LineEdit {
        from: 0,
        to: 1,
        lines: Vec::new(),
    }];
    let ask = FilesAsk::Write {
        path: "long".into(),
        base: Some(version),
        edits,
    };
    assert_eq!(tree.why(ask), FilesWhy::Binary);
    assert_eq!(tree.text("long"), text);
}

#[cfg(unix)]
#[test]
fn patterns_behind_a_link_or_a_pipe_arent_read() {
    let tree = Tree::new();
    fs::write(tree.temp.path().join("patterns"), "src/\n").unwrap();
    link("../patterns", &tree.at(".gitignore"));
    let pipe = Command::new("mkfifo")
        .arg(tree.at("src/.gitignore"))
        .status();
    assert!(pipe.unwrap().success());
    let (tx, rx) = std::sync::mpsc::channel();
    let root = tree.root();
    std::thread::spawn(move || {
        let ask = FilesAsk::Find {
            query: "main".into(),
        };
        let found = run(&root, root.to_str(), ask, &bare_home());
        tx.send(found)
    });
    let found = rx.recv_timeout(Duration::from_secs(10)).expect("it ends");
    let FilesAnswer::Matches { matches } = found.unwrap() else {
        panic!("it finds");
    };
    assert_eq!(matches[0].path, "src/main.rs");
}
