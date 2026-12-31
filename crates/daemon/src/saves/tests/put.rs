// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Files that go back to what a save has and forward again, in real
//! repositories, with everything that can get in their way: others who
//! write at the same moment, links, other repositories, a full disk, and
//! `maxd` stopping after any step.

use std::collections::{BTreeMap, BTreeSet};
use std::io::ErrorKind;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::AtomicUsize;

use maxhq_core::rewind::Named;
use maxhq_protocol::rewind::{RewindFilesStay as Stay, RewindLeftWhy as Left};

use super::*;
use crate::saves::hook::{Hook, Step};
use crate::testing::folder_link;

/// The line in the timeline the files go back at.
const LINE: &str = "maxhq-rewind-test";

/// Every step of a change, for tests that stop or fail it at each.
const STEPS: [Step; 7] = [
    Step::Checked,
    Step::Write,
    Step::Filled,
    Step::Wrote,
    Step::PutIn,
    Step::Between,
    Step::Moved,
];

/// Longer than the coarsest clock of a disk the tests run on.
const TICK: Duration = Duration::from_millis(30);

/// One turn of an agent in a repository, and what's to go back of it.
struct Story {
    device: Device,
    repo: Repo,
    /// The files before the turn.
    from: Save,
    /// When the turn worked.
    turn: (Timestamp, Timestamp),
    /// The files that changed, as the list showed them.
    steps: Vec<FileStep>,
}

impl Story {
    /// `before` is what's there when the turn starts, and `turn` what it
    /// does.
    fn new(before: impl FnOnce(&Repo), turn: impl FnOnce(&Repo)) -> Self {
        let (device, repo) = (Device::new(), Repo::new());
        before(&repo);
        let from = device.save(&repo);
        std::thread::sleep(TICK);
        turn(&repo);
        std::thread::sleep(TICK);
        let now = device.save(&repo);
        let holds = |side: &Side| match side {
            Side::Nothing => Some(None),
            Side::File(kind, id) => Some(Some(Holds {
                kind: *kind,
                id: *id,
            })),
            Side::LeftOut(_) => None,
        };
        let steps = (device.saves.between(&from, &now).unwrap().iter())
            .filter_map(|one| {
                Some(FileStep {
                    path: one.path.clone(),
                    was: holds(&one.after)?,
                    now: holds(&one.before)?,
                    mode: None,
                    edit: None,
                })
            })
            .collect();
        Self {
            turn: (from.to, now.from),
            device,
            repo,
            from,
            steps,
        }
    }

    /// A turn that changed one file each way: `edit`, `made/new` and `gone`.
    fn three() -> Self {
        Self::new(
            |repo| {
                repo.write("edit", "old\n");
                repo.write("gone", "old\n");
            },
            |repo| {
                repo.write("edit", "new\n");
                repo.write("made/new", "new\n");
                fs::remove_file(repo.root.join("gone")).unwrap();
            },
        )
    }

    fn saves(&self) -> &Saves {
        &self.device.saves
    }

    fn ready(&self) -> Result<Ready, Stay> {
        let aim = Aim::back(LINE, self.from.clone(), self.steps.clone(), vec![self.turn]);
        self.saves().ready(&self.repo.root, PLENTY, aim)
    }

    /// The row the database would keep of `ready`.
    fn row(&self, ready: &Ready) -> PutBack {
        PutBack {
            before: ready.now.clone(),
            after: self.from.clone(),
            put: Journal {
                stage: Stage::Putting,
                files: ready.files(),
                turns: vec![self.turn],
                made: ready.makes.clone(),
                commits: 0,
                edited: (0, 0),
                still: Named::default(),
            },
        }
    }

    /// Puts every file back, and gives the row with what went.
    fn back(&self) -> (PutBack, Went) {
        let ready = self.ready().unwrap();
        let mut row = self.row(&ready);
        let went = self.saves().put(&ready, &Stop::default());
        row.put.files.retain(|step| went.put.contains(step));
        row.put.stage = Stage::Put;
        (row, went)
    }

    fn run(&self, aim: Aim) -> Went {
        let ready = self.saves().ready(&self.repo.root, PLENTY, aim).unwrap();
        self.saves().put(&ready, &Stop::default())
    }

    fn undo(&self, row: &PutBack) -> Went {
        self.run(row.undo(LINE))
    }

    /// Everything in the checkout but `.git`: files with what they hold,
    /// links with where they point, and empty folders.
    fn tree(&self) -> BTreeMap<String, String> {
        tree(&self.repo.root)
    }

    fn text(&self, path: &str) -> Option<String> {
        fs::read_to_string(self.repo.root.join(path)).ok()
    }
}

fn tree(root: &Path) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let mut folders = vec![root.to_owned()];
    while let Some(folder) = folders.pop() {
        let entries: Vec<_> = fs::read_dir(&folder).unwrap().flatten().collect();
        let below = |path: &Path| {
            let parts = path.strip_prefix(root).unwrap().components();
            let parts: Vec<_> = parts.map(|one| one.as_os_str().to_string_lossy()).collect();
            parts.join("/")
        };
        if entries.is_empty() {
            found.insert(format!("{}/", below(&folder)), String::new());
        }
        for path in entries.iter().map(fs::DirEntry::path) {
            let kind = path.symlink_metadata().unwrap().file_type();
            if path == root.join(".git") {
                continue;
            }
            if kind.is_symlink() {
                let to = fs::read_link(&path).unwrap();
                found.insert(below(&path), format!("-> {}", to.display()));
            } else if kind.is_dir() {
                folders.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                found.insert(below(&path), String::from_utf8_lossy(&bytes).into_owned());
            }
        }
    }
    if !knows_when_made(root) {
        found.retain(|name, _| !name.ends_with('/'));
    }
    found
}

/// Whether the disk says when a folder was made. On one that doesn't, every
/// folder stays.
fn knows_when_made(root: &Path) -> bool {
    let dir = maxhq_transfer::beneath::Dir::open(root).unwrap();
    dir.made(".git").is_ok_and(|made| made.is_some())
}

/// The files that stayed, as `path why`.
fn stayed(went: &Went) -> Vec<String> {
    let line = |(path, why): &(RelPath, Left)| format!("{} {why:?}", path.shown());
    went.left.iter().map(line).collect()
}

#[test]
fn files_go_back_to_what_they_were_and_forward_again() {
    let story = Story::new(
        |repo| {
            repo.write("edit.txt", "old\r\nline\n");
            repo.write("deep/er/gone.txt", "old\n");
            repo.write("turns", "a file\n");
            repo.write("into/one.txt", "old\n");
            repo.write("into/two.txt", "old\n");
        },
        |repo| {
            repo.write("edit.txt", "new\n");
            repo.write("new/made/a.txt", "new\n");
            repo.write("new/b.txt", "new\n");
            repo.write("empty.txt", "");
            fs::remove_dir_all(repo.root.join("deep")).unwrap();
            // A file becomes a folder, and a folder a file.
            fs::remove_file(repo.root.join("turns")).unwrap();
            repo.write("turns/into/a folder.txt", "new\n");
            fs::remove_dir_all(repo.root.join("into")).unwrap();
            repo.write("into", "a file\n");
        },
    );
    let before = {
        let copy = Repo::new();
        copy.write("edit.txt", "old\r\nline\n");
        copy.write("deep/er/gone.txt", "old\n");
        copy.write("turns", "a file\n");
        copy.write("into/one.txt", "old\n");
        copy.write("into/two.txt", "old\n");
        tree(&copy.root)
    };
    let changed = story.tree();
    let insides = story.repo.insides();

    let (row, went) = story.back();
    assert_eq!(stayed(&went), [""; 0]);
    assert_eq!(went.put.len(), story.steps.len());
    assert_eq!(story.tree(), before, "no folder the turn made is left");
    assert_eq!(
        story.repo.insides(),
        insides,
        "git's own files are as they were"
    );

    assert_eq!(stayed(&story.undo(&row)), [""; 0]);
    assert_eq!(story.tree(), changed);
    assert_eq!(story.repo.insides(), insides);
    // And once more. The folders are the undo's now and not the turn's, so
    // they stay.
    let (_, went) = story.back();
    assert_eq!(stayed(&went), [""; 0]);
    let mut again = story.tree();
    again.retain(|name, _| !name.ends_with('/'));
    assert_eq!(again, before);
}

#[test]
fn what_git_has_staged_and_committed_stays() {
    let story = Story::new(
        |repo| repo.write("staged.txt", "old\n"),
        |repo| {
            repo.write("staged.txt", "new\n");
            repo.write("made.txt", "new\n");
            repo.git(&["add", "staged.txt", "made.txt"]);
            repo.write("a.txt", "committed\n");
            repo.git(&["commit", "-q", "-m", "the agent's", "a.txt"]);
        },
    );
    let head = story.repo.git(&["rev-parse", "HEAD"]);
    story.back();
    assert_eq!(story.repo.git(&["rev-parse", "HEAD"]), head);
    assert_eq!(story.repo.git(&["show", ":staged.txt"]), "new");
    // The old contents show as changes nobody committed.
    let status = story.repo.git(&["status", "--porcelain"]);
    let status: BTreeSet<&str> = status.lines().map(str::trim).collect();
    assert_eq!(
        status,
        BTreeSet::from(["AD made.txt", "AM staged.txt", "M a.txt"])
    );
}

#[test]
fn line_endings_and_filters_have_no_say() {
    let story = Story::new(
        |repo| {
            repo.write(".gitattributes", "* text=auto eol=crlf\n*.bin filter=sly\n");
            repo.git(&["config", "core.autocrlf", "true"]);
            repo.git(&["config", "filter.sly.smudge", "echo smudged"]);
            repo.git(&["config", "filter.sly.clean", "echo cleaned"]);
            repo.write("mixed.txt", "one\r\ntwo\nthree\r\n");
            repo.write("x.bin", "\u{1} raw\n");
        },
        |repo| {
            repo.write("mixed.txt", "one\n");
            repo.write("x.bin", "new\r\n");
        },
    );
    story.back();
    assert_eq!(
        story.text("mixed.txt").as_deref(),
        Some("one\r\ntwo\nthree\r\n")
    );
    assert_eq!(story.text("x.bin").as_deref(), Some("\u{1} raw\n"));
}

#[test]
fn a_file_that_changed_since_the_list_stays() {
    let story = Story::three();
    let repo = &story.repo;
    repo.write("edit", "mine\n");
    repo.write("gone", "mine too\n");
    fs::remove_file(repo.root.join("made/new")).unwrap();
    let (row, went) = story.back();
    assert_eq!(stayed(&went), ["edit Changed", "gone Changed"]);
    assert_eq!(story.text("edit").as_deref(), Some("mine\n"));
    assert_eq!(story.text("gone").as_deref(), Some("mine too\n"));
    // It's gone already, which is what it was to become. Undoing leaves it
    // as you had it.
    assert_eq!(went.put.len(), 1);
    assert!(row.put.files.is_empty());
    story.undo(&row);
    assert_eq!(story.text("made/new"), None);
}

/// Whether this system can have two files change places in one step.
const EXCHANGES: bool = cfg!(not(windows));

/// Someone writes the file at each step of its change, on disks that can
/// and can't have two files change places.
#[test]
fn a_file_written_at_the_last_moment_is_never_lost() {
    for no_exchange in [false, true] {
        for step in STEPS {
            for path in ["edit", "gone", "made/new"] {
                let mut story = Story::three();
                story.steps.retain(|one| one.path == at(path));
                let full = story.repo.root.join(path);
                let mut hook = Hook::new(move |now| {
                    if now == step {
                        // As an editor saves it, in one step.
                        let mine = full.with_file_name("mine.tmp");
                        fs::write(&mine, "mine\n").unwrap();
                        fs::rename(&mine, &full).unwrap();
                    }
                    Ok(())
                });
                hook.no_exchange = no_exchange;
                story.saves().disturb(hook);
                let (_, went) = story.back();
                let what = format!("{path} at {step:?}, {no_exchange}: {went:?}");
                let after = story.tree();
                let disturbed = after.values().any(|text| text == "mine\n");
                // A removed file has no step that writes, and only a disk
                // that can't exchange has one in between. Windows never can.
                let passes = match step {
                    Step::Write | Step::Filled | Step::Wrote | Step::PutIn => path != "made/new",
                    Step::Between => (no_exchange || !EXCHANGES) && path == "edit",
                    Step::Checked | Step::Moved => true,
                };
                assert_eq!(disturbed, passes, "{what}\n{after:?}");
                if passes {
                    assert_eq!(story.text(path).as_deref(), Some("mine\n"), "{what}");
                }
                assert!(
                    after.keys().all(|name| !name.contains(".maxhq-")),
                    "{what}\n{after:?}"
                );
            }
        }
    }
}

/// A program that writes into the file rather than putting a new one in its
/// place.
#[test]
fn a_file_written_in_place_at_the_last_moment_is_never_lost() {
    for no_exchange in [false, true] {
        for step in [Step::Checked, Step::Write, Step::Wrote, Step::PutIn] {
            let mut story = Story::three();
            story.steps.retain(|one| one.path == at("edit"));
            let full = story.repo.root.join("edit");
            let mut hook = Hook::new(move |now| {
                if now == step {
                    fs::write(&full, "mine\n").unwrap();
                }
                Ok(())
            });
            hook.no_exchange = no_exchange;
            story.saves().disturb(hook);
            let (_, went) = story.back();
            assert_eq!(stayed(&went), ["edit Changed"], "{step:?}");
            assert_eq!(story.text("edit").as_deref(), Some("mine\n"), "{step:?}");
        }
    }
}

#[test]
fn nothing_is_written_through_a_link() {
    let outside = TempDir::new();
    let kept = outside.path().join("kept");
    fs::create_dir(&kept).unwrap();
    for name in ["edit", "new", "gone"] {
        fs::write(kept.join(name), "outside\n").unwrap();
    }
    let untouched = tree(&kept);
    let story = Story::new(
        |repo| {
            repo.write("folder/edit", "old\n");
            repo.write("folder/gone", "old\n");
            repo.write("file", "old\n");
        },
        |repo| {
            repo.write("folder/edit", "new\n");
            repo.write("folder/new", "new\n");
            repo.write("file", "new\n");
            fs::remove_file(repo.root.join("folder/gone")).unwrap();
        },
    );
    let ready = story.ready().unwrap();
    // Between the look and the first change, a link takes the place of the
    // folder, and another that of the file.
    let root = &story.repo.root;
    fs::rename(root.join("folder"), root.join("aside")).unwrap();
    folder_link(&kept, &root.join("folder"));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(kept.join("edit"), root.join("other")).unwrap();
        fs::rename(root.join("other"), root.join("file")).unwrap();
    }
    let went = story.saves().put(&ready, &Stop::default());
    let mut expected = vec![
        "folder/edit Blocked",
        "folder/gone Blocked",
        "folder/new Blocked",
    ];
    if cfg!(unix) {
        expected.insert(0, "file Changed");
    }
    assert_eq!(stayed(&went), expected);
    assert_eq!(tree(&kept), untouched);
    assert_eq!(story.text("aside/edit").as_deref(), Some("new\n"));
}

#[test]
fn a_folder_that_moves_away_during_a_change_takes_nothing_outside_along() {
    let outside = TempDir::new();
    fs::write(outside.path().join("edit"), "outside\n").unwrap();
    let story = Story::new(
        |repo| repo.write("folder/edit", "old\n"),
        |repo| repo.write("folder/edit", "new\n"),
    );
    let (root, kept) = (story.repo.root.clone(), outside.path().to_owned());
    let hook = Hook::new(move |step| {
        if step == Step::PutIn {
            fs::rename(root.join("folder"), root.join("moved")).unwrap();
            folder_link(&kept, &root.join("folder"));
        }
        Ok(())
    });
    story.saves().disturb(hook);
    story.back();
    assert_eq!(
        fs::read_to_string(outside.path().join("edit")).unwrap(),
        "outside\n"
    );
    assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
}

#[test]
fn a_folder_goes_only_when_the_turn_made_it_and_nothing_is_in_it() {
    let story = Story::new(
        |repo| {
            // Git doesn't know an empty folder, and neither does a save.
            fs::create_dir(repo.root.join("yours")).unwrap();
            repo.write(".gitignore", "*.log\n");
        },
        |repo| {
            repo.write("yours/new.txt", "new\n");
            repo.write("logs/new.txt", "new\n");
            repo.write("logs/run.log", "ignored\n");
            repo.write("its/own/new.txt", "new\n");
        },
    );
    let (row, went) = story.back();
    assert_eq!(stayed(&went), [""; 0]);
    let root = &story.repo.root;
    assert!(root.join("yours").is_dir());
    assert_eq!(story.text("logs/run.log").as_deref(), Some("ignored\n"));
    assert_eq!(root.join("its").exists(), !knows_when_made(root));
    story.undo(&row);
    assert_eq!(story.text("its/own/new.txt").as_deref(), Some("new\n"));

    // Undoing takes the folders away that going back made, and no others.
    let story = Story::new(
        |repo| {
            repo.write("gone/a.txt", "old\n");
            repo.write("left/a.txt", "old\n");
        },
        |repo| {
            fs::remove_dir_all(repo.root.join("gone")).unwrap();
            fs::remove_file(repo.root.join("left/a.txt")).unwrap();
        },
    );
    let (row, _) = story.back();
    story.undo(&row);
    let root = &story.repo.root;
    assert!(!root.join("gone").exists());
    assert!(root.join("left").is_dir());
}

#[test]
fn something_in_a_files_place_stays() {
    let story = Story::new(
        |repo| {
            repo.write("a/file.txt", "old\n");
            repo.write("b.txt", "old\n");
        },
        |repo| {
            fs::remove_dir_all(repo.root.join("a")).unwrap();
            fs::remove_file(repo.root.join("b.txt")).unwrap();
        },
    );
    let ready = story.ready().unwrap();
    // You put a file where the folder was, and a folder where the file was.
    story.repo.write("a", "mine\n");
    fs::create_dir(story.repo.root.join("b.txt")).unwrap();
    let went = story.saves().put(&ready, &Stop::default());
    assert_eq!(stayed(&went), ["a/file.txt Blocked", "b.txt Blocked"]);
    assert_eq!(story.text("a").as_deref(), Some("mine\n"));
    assert!(story.repo.root.join("b.txt").is_dir());
}

#[test]
fn names_that_differ_only_by_case_dont_get_mixed_up() {
    let story = Story::new(
        |repo| repo.write("Readme.md", "old\n"),
        |repo| {
            let (from, to) = (repo.root.join("Readme.md"), repo.root.join("README.md"));
            fs::rename(from, &to).unwrap();
            fs::write(to, "new\n").unwrap();
        },
    );
    let names = || -> BTreeSet<String> { story.tree().into_keys().collect() };
    let folds = story.repo.root.join("readme.MD").exists();
    assert!(names().contains("README.md"));
    let (row, went) = story.back();
    assert_eq!(stayed(&went), [""; 0]);
    assert!(names().contains("Readme.md") && !names().contains("README.md"));
    assert_eq!(story.text("Readme.md").as_deref(), Some("old\n"));
    story.undo(&row);
    assert!(names().contains("README.md") && !names().contains("Readme.md"));
    assert_eq!(story.text("README.md").as_deref(), Some("new\n"));

    // Only one of the two goes back. On a disk where they're one file, it
    // stays as it is.
    let mut story = story;
    story.steps.retain(|step| step.path == at("Readme.md"));
    let (_, went) = story.back();
    if folds {
        assert_eq!(stayed(&went), ["Readme.md Changed"]);
        assert_eq!(story.text("README.md").as_deref(), Some("new\n"));
    } else {
        assert_eq!(story.text("Readme.md").as_deref(), Some("old\n"));
    }
}

#[test]
fn a_full_disk_leaves_every_file_as_it_was() {
    for no_exchange in [false, true] {
        for step in STEPS {
            let story = Story::three();
            let changed = story.tree();
            let mut hook = Hook::new(move |now| {
                if now == step && step != Step::Moved {
                    Err(ErrorKind::StorageFull.into())
                } else {
                    Ok(())
                }
            });
            hook.no_exchange = no_exchange;
            story.saves().disturb(hook);
            let (row, went) = story.back();
            let after = story.tree();
            for (path, why) in &went.left {
                assert_eq!(*why, Left::NoRoom, "{path:?} at {step:?}");
                let path = path.shown().into_owned();
                assert_eq!(after.get(&path), changed.get(&path), "{path} at {step:?}");
            }
            assert!(
                after.keys().all(|name| !name.contains(".maxhq-")),
                "{after:?}"
            );
            // With room again, the rest goes back and all of it undoes.
            story.saves().disturb(Hook::default());
            story.undo(&row);
            assert_eq!(story.tree(), changed, "{step:?}");
        }
    }
}

#[test]
fn a_file_that_cant_be_made_leaves_no_folder_behind() {
    let story = Story::new(
        |repo| repo.write("some/where/gone", "old\n"),
        |repo| fs::remove_dir_all(repo.root.join("some")).unwrap(),
    );
    let changed = story.tree();
    story.saves().disturb(Hook::new(|step| match step {
        Step::Wrote => Err(ErrorKind::StorageFull.into()),
        _ => Ok(()),
    }));
    let (_, went) = story.back();
    assert_eq!(stayed(&went), ["some/where/gone NoRoom"]);
    assert_eq!(story.tree(), changed);
}

/// `maxd` stops at each step of each change. The next start clears up and
/// says how far it got, and then it's finished or undone.
#[test]
fn a_stop_at_any_step_can_be_finished_or_undone() {
    let before = {
        let copy = Repo::new();
        copy.write("edit", "old\n");
        copy.write("gone", "old\n");
        tree(&copy.root)
    };
    // How many steps all the changes have together.
    let stops = |no_exchange: bool, undo: bool| {
        for nth in 0.. {
            let story = Story::three();
            let changed = story.tree();
            let ready = story.ready().unwrap();
            let mut row = story.row(&ready);
            let count = AtomicUsize::new(0);
            let mut hook = Hook::new(move |_| {
                assert_ne!(count.fetch_add(1, Ordering::Relaxed), nth, "maxd stops");
                Ok(())
            });
            hook.no_exchange = no_exchange;
            story.saves().disturb(hook);
            let run = AssertUnwindSafe(|| story.saves().put(&ready, &Stop::default()));
            if catch_unwind(run).is_ok() {
                return nth;
            }
            drop(ready);
            story.saves().disturb(Hook::default());

            let stand = story.saves().stand(LINE, &row);
            let what = format!("step {nth}, {no_exchange}, undo {undo}: {stand:?}");
            assert_eq!(stand.put.len() + stand.waiting, 3, "{what}");
            assert!(stand.left.is_empty(), "{what}");
            let tree = story.tree();
            assert!(
                tree.keys().all(|name| !name.contains(".maxhq-")),
                "{what}\n{tree:?}"
            );
            if undo {
                row.put.stage = Stage::Reversing;
                assert_eq!(stayed(&story.run(row.undo(LINE))), [""; 0], "{what}");
                assert_eq!(story.tree(), changed, "{what}");
            } else {
                let went = story.run(row.finish(LINE));
                assert_eq!(went.put.len(), 3, "{what}");
                assert_eq!(story.tree(), before, "{what}");
            }
        }
        unreachable!("a run ends")
    };
    // Each way takes a few seconds, most of them in git.
    std::thread::scope(|all| {
        let ways = [(false, false), (false, true), (true, false), (true, true)];
        let ways = ways.map(|(no_exchange, undo)| all.spawn(move || stops(no_exchange, undo)));
        let steps = ways.map(|way| way.join().unwrap());
        // The one step more is on a disk that can't exchange two files,
        // which Windows never can.
        let with = if EXCHANGES { 14 } else { 15 };
        assert_eq!(steps, [with, with, 15, 15]);
    });
}

/// Someone wrote the file just as `maxd` stopped, so what came out of its
/// place is theirs.
#[test]
fn a_stop_right_after_a_late_write_keeps_what_was_written() {
    for no_exchange in [false, true] {
        let mut story = Story::three();
        story.steps.retain(|one| one.path == at("edit"));
        let ready = story.ready().unwrap();
        let row = story.row(&ready);
        let full = story.repo.root.join("edit");
        let mut hook = Hook::new(move |step| {
            match step {
                Step::PutIn => fs::write(&full, "mine\n").unwrap(),
                Step::Moved => panic!("maxd stops"),
                _ => {}
            }
            Ok(())
        });
        hook.no_exchange = no_exchange;
        story.saves().disturb(hook);
        let run = AssertUnwindSafe(|| story.saves().put(&ready, &Stop::default()));
        assert!(catch_unwind(run).is_err());
        drop(ready);
        story.saves().disturb(Hook::default());
        let stand = story.saves().stand(LINE, &row);
        assert_eq!(stand.left, [(at("edit"), Left::Changed)]);
        assert_eq!(story.text("edit").as_deref(), Some("mine\n"));
        assert_eq!(stayed(&story.undo(&row)), ["edit Changed"]);
        assert_eq!(story.text("edit").as_deref(), Some("mine\n"));
    }
}

#[test]
fn undoing_leaves_what_you_edited_since() {
    let story = Story::three();
    let (row, _) = story.back();
    story.repo.write("edit", "mine\n");
    let went = story.undo(&row);
    assert_eq!(stayed(&went), ["edit Changed"]);
    assert_eq!(story.text("edit").as_deref(), Some("mine\n"));
    assert_eq!(story.text("made/new").as_deref(), Some("new\n"));
    assert_eq!(story.text("gone"), None);
}

#[test]
fn another_agent_that_starts_to_work_ends_the_run() {
    let story = Story::three();
    let ready = story.ready().unwrap();
    let stop = Stop::default();
    let (halt, count) = (stop.clone(), AtomicUsize::new(0));
    story.saves().disturb(Hook::new(move |step| {
        if step == Step::Moved && count.fetch_add(1, Ordering::Relaxed) == 0 {
            halt.set(Halt::Working).unwrap();
        }
        Ok(())
    }));
    let went = story.saves().put(&ready, &stop);
    assert!(!went.cut_short);
    assert_eq!(went.put.len(), 1, "the one under way is done");
    assert_eq!(stayed(&went), ["edit Working", "gone Working"]);
    assert_eq!(story.text("edit").as_deref(), Some("new\n"));
}

#[test]
fn a_run_has_the_checkout_to_itself() {
    let story = Story::three();
    let ready = story.ready().unwrap();
    let (done, saved) = std::sync::mpsc::channel();
    let (saves, root) = (story.saves().clone(), story.repo.root.clone());
    let other = std::thread::spawn(move || {
        let save = saves.take(&root, PLENTY).unwrap();
        done.send(()).unwrap();
        save
    });
    assert!(
        saved.recv_timeout(Duration::from_millis(500)).is_err(),
        "a save ran in the middle"
    );
    story.saves().put(&ready, &Stop::default());
    drop(ready);
    let save = other.join().unwrap();
    assert_eq!(story.device.text(&save, "edit").as_deref(), Ok("old\n"));

    // Another checkout of the repository doesn't wait for it.
    let tree = story.repo.temp.path().join("tree");
    let add = ["worktree", "add", "-q", tree.to_str().unwrap()];
    story.repo.git(&add);
    let _ready = story.ready().unwrap();
    story.saves().take(&tree, PLENTY).unwrap();
}

#[test]
fn no_file_changes_without_a_save_of_it_first() {
    let story = Story::three();
    let changed = story.tree();
    story.saves().leave_free(u64::MAX);
    assert_eq!(story.ready().err(), Some(Stay::DiskFull));
    story.saves().leave_free(0);

    // Everything saved is deleted right before the first change.
    let ready = story.ready().unwrap();
    story.saves().delete_all().unwrap();
    let went = story.saves().put(&ready, &Stop::default());
    assert!(went.put.is_empty());
    assert_eq!(went.left.len(), 3);
    assert_eq!(story.tree(), changed);
}

#[test]
fn a_store_someone_wrote_to_puts_nothing_wrong_back() {
    let wrote = |contents: &[u8]| {
        let story = Story::three();
        let ready = story.ready().unwrap();
        super::tampered::unpack(&story.device, &story.from);
        let id = Id::of(ObjectKind::Blob, contents);
        super::tampered::forge(&story.device, &story.from, id, "blob", b"evil");
        let went = story.saves().put(&ready, &Stop::default());
        assert!(story.tree().values().all(|text| text != "evil"));
        (stayed(&went), story)
    };
    // What two files go back to isn't what was saved.
    let (left, story) = wrote(b"old\n");
    assert_eq!(left, ["edit Damaged", "gone Damaged"]);
    assert_eq!(story.text("edit").as_deref(), Some("new\n"));
    assert_eq!(story.text("made/new"), None);
    // Nor is what two hold now, so there'd be no way back.
    let (left, story) = wrote(b"new\n");
    assert_eq!(left, ["edit Damaged", "made/new Damaged"]);
    assert_eq!(story.text("made/new").as_deref(), Some("new\n"));
    assert_eq!(story.text("gone").as_deref(), Some("old\n"));
}

#[test]
fn two_versions_written_at_the_last_moment_both_stay() {
    let mut story = Story::three();
    story.steps.retain(|one| one.path == at("edit"));
    let full = story.repo.root.join("edit");
    story.saves().disturb(Hook::new(move |step| {
        match step {
            Step::PutIn => fs::write(&full, "first\n").unwrap(),
            Step::Moved => {
                let next = full.with_file_name("next.tmp");
                fs::write(&next, "second\n").unwrap();
                fs::rename(&next, &full).unwrap();
            }
            _ => {}
        }
        Ok(())
    }));
    let (_, went) = story.back();
    let [(_, Left::Kept { name })] = &went.left[..] else {
        panic!("{went:?}");
    };
    assert_eq!(story.text("edit").as_deref(), Some("second\n"));
    assert_eq!(story.text(name).as_deref(), Some("first\n"));
}

/// A folder that became a repository of its own, in each shape one has.
#[test]
fn another_repositorys_files_stay() {
    type Make = fn(&Path);
    let shapes: [(&str, Make); 3] = [
        ("nested", |dir| {
            git_in(dir, &["init", "-q"]);
        }),
        // As a submodule or another worktree has it.
        ("worktree", |dir| {
            fs::write(dir.join(".git"), "gitdir: /elsewhere\n").unwrap();
        }),
        ("bare", |dir| {
            git_in(dir, &["init", "-q", "--bare", "."]);
        }),
    ];
    for (shape, make) in shapes {
        let story = Story::new(
            |repo| {
                repo.write("sub/deep/edit", "old\n");
                repo.write("sub/gone", "old\n");
            },
            |repo| {
                repo.write("sub/deep/edit", "new\n");
                repo.write("sub/new", "new\n");
                fs::remove_file(repo.root.join("sub/gone")).unwrap();
            },
        );
        let ready = story.ready().unwrap();
        make(&story.repo.root.join("sub"));
        let before = story.tree();
        let went = story.saves().put(&ready, &Stop::default());
        let expected = [
            "sub/deep/edit Repository",
            "sub/gone Repository",
            "sub/new Repository",
        ];
        assert_eq!(stayed(&went), expected, "{shape}");
        assert_eq!(story.tree(), before, "{shape}");
    }
}

/// [`RelPath`] lets no such name through, and this is what stands behind it
/// for the names it doesn't know, such as another short name on Windows.
#[test]
fn gits_own_folder_is_out_of_reach_by_any_name() {
    let repo = Repo::new();
    let insides = repo.insides();
    for name in [
        ".git/config",
        ".GIT/config",
        "GIT~1/config",
        "sub/.git/hooks/x",
    ] {
        assert!(RelPath::new(name.as_bytes()).is_none(), "{name}");
    }
    // A folder link by another name is the same entry to no disk, so what's
    // left is a second name the disk itself gives.
    let dir = maxhq_transfer::beneath::Dir::open(&repo.root).unwrap();
    for name in [".git", ".GIT", "GIT~1"] {
        let same = dir.same_entry(name, ".git").unwrap();
        let checked = crate::saves::write::not_gits(&dir, std::ffi::OsStr::new(name));
        assert_eq!(checked, if same { Err(Left::Repository) } else { Ok(()) });
    }
    assert!(dir.same_entry(".git", ".git").unwrap());
    assert_eq!(repo.insides(), insides);
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::{symlink, PermissionsExt};

    use super::*;

    fn mode(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn set_mode(path: &Path, mode: u32) {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }

    #[test]
    fn modes_and_links_go_back() {
        let story = Story::new(
            |repo| {
                repo.write("private", "old\n");
                set_mode(&repo.root.join("private"), 0o600);
                repo.write("run.sh", "old\n");
                set_mode(&repo.root.join("run.sh"), 0o755);
                repo.write("only.sh", "same\n");
                symlink("a.txt", repo.root.join("link")).unwrap();
                symlink("/nowhere/at all", repo.root.join("away")).unwrap();
                repo.write("becomes", "a file\n");
            },
            |repo| {
                repo.write("private", "new\n");
                fs::remove_file(repo.root.join("run.sh")).unwrap();
                repo.write("run.sh", "new\n");
                set_mode(&repo.root.join("only.sh"), 0o755);
                for name in ["link", "away", "becomes"] {
                    fs::remove_file(repo.root.join(name)).unwrap();
                }
                symlink("run.sh", repo.root.join("link")).unwrap();
                symlink("a.txt", repo.root.join("becomes")).unwrap();
                repo.write("made/private", "new\n");
                set_mode(&repo.root.join("made/private"), 0o600);
            },
        );
        let root = &story.repo.root;
        let changed = story.tree();
        let (row, went) = story.back();
        assert_eq!(stayed(&went), [""; 0]);
        assert_eq!(mode(&root.join("private")), 0o600);
        assert_ne!(mode(&root.join("run.sh")) & 0o100, 0);
        assert_eq!(mode(&root.join("only.sh")) & 0o111, 0);
        let points = |name: &str| fs::read_link(root.join(name)).unwrap();
        assert_eq!(points("link"), Path::new("a.txt"));
        assert_eq!(points("away"), Path::new("/nowhere/at all"));
        assert_eq!(story.text("becomes").as_deref(), Some("a file\n"));
        story.undo(&row);
        assert_eq!(story.tree(), changed);
        assert_ne!(mode(&root.join("only.sh")) & 0o100, 0);
        // A save only knows whether a file runs, so the row keeps the rest.
        assert_eq!(mode(&root.join("made/private")), 0o600);
    }

    #[test]
    fn a_read_only_file_goes_back_and_a_read_only_folder_stays() {
        if rustix::process::geteuid().is_root() {
            return;
        }
        let story = Story::new(
            |repo| {
                repo.write("locked", "old\n");
                repo.write("folder/file", "old\n");
            },
            |repo| {
                repo.write("locked", "new\n");
                set_mode(&repo.root.join("locked"), 0o444);
                repo.write("folder/file", "new\n");
                repo.write("folder/new", "new\n");
                set_mode(&repo.root.join("folder"), 0o555);
            },
        );
        let folder = story.repo.root.join("folder");
        let (_, went) = story.back();
        assert_eq!(stayed(&went), ["folder/file Denied", "folder/new Denied"]);
        assert_eq!(story.text("locked").as_deref(), Some("old\n"));
        assert_eq!(mode(&story.repo.root.join("locked")), 0o444);
        assert_eq!(mode(&folder), 0o555);
        assert_eq!(story.text("folder/file").as_deref(), Some("new\n"));
        set_mode(&folder, 0o755);
    }

    #[test]
    fn a_file_with_a_second_name_stays() {
        let story = Story::new(
            |repo| repo.write("one", "old\n"),
            |repo| {
                fs::write(repo.root.join("one"), "new\n").unwrap();
                fs::hard_link(repo.root.join("one"), repo.temp.path().join("two")).unwrap();
            },
        );
        let (_, went) = story.back();
        assert_eq!(stayed(&went), ["one Linked"]);
        assert_eq!(story.text("one").as_deref(), Some("new\n"));
    }

    /// A Mac's disk takes no such name.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_isnt_unicode_goes_back() {
        use std::ffi::OsStr;
        use std::os::unix::ffi::OsStrExt;

        let name = OsStr::from_bytes(b"caf\xe9");
        let story = Story::new(
            |repo| fs::write(repo.root.join(name), "old\n").unwrap(),
            |repo| fs::write(repo.root.join(name), "new\n").unwrap(),
        );
        let (row, _) = story.back();
        let read = || fs::read_to_string(story.repo.root.join(name)).unwrap();
        assert_eq!(read(), "old\n");
        // Also from the database.
        let stored = serde_json::to_string(&row).unwrap();
        story.undo(&serde_json::from_str(&stored).unwrap());
        assert_eq!(read(), "new\n");
    }
}

/// Says how long many files take to go back.
#[test]
#[ignore = "takes a while and only measures"]
fn how_long_many_files_take() {
    let write = |repo: &Repo, text: &str| {
        for n in 0..900 {
            repo.write(
                &format!("many/{}/{n}.txt", n % 20),
                &format!("{text} {n}\n"),
            );
        }
    };
    let story = Story::new(|repo| write(repo, "old"), |repo| write(repo, "new"));
    let from = Instant::now();
    let ready = story.ready().unwrap();
    println!("readied in {:.2?}", from.elapsed());
    let from = Instant::now();
    let went = story.saves().put(&ready, &Stop::default());
    println!("put {} back in {:.2?}", went.put.len(), from.elapsed());
}
