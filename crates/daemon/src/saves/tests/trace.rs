// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whose change each file has, over the turns of an agent in a real
//! repository.

use super::*;
use crate::checkout::Why;
use crate::saves::{Past, Whose};

/// An agent's turns in a repository, each saved before and after.
struct Turns {
    device: Device,
    repo: Repo,
    past: Vec<Past>,
}

impl Turns {
    /// A repository that has `files` before the first turn.
    fn over(files: &[&str]) -> Self {
        let repo = Repo::new();
        for file in files {
            repo.write(file, "before\n");
        }
        Self {
            device: Device::new(),
            repo,
            past: Vec::new(),
        }
    }

    /// A turn that does `work`. `row` changes what's known of it.
    fn turn(&mut self, work: impl FnOnce(&Repo), row: impl FnOnce(&mut TurnSaves)) {
        let before = self.device.save(&self.repo);
        work(&self.repo);
        let mut saves = TurnSaves {
            before: Some(before),
            after: Some(self.device.save(&self.repo)),
            ..TurnSaves::default()
        };
        row(&mut saves);
        self.past.push(Past::Turn(Box::new(saves)));
    }

    /// The save before the first turn.
    fn first(&self) -> Save {
        match &self.past[0] {
            Past::Turn(saves) => saves.before.clone().unwrap(),
            other => panic!("the first is a turn, not {other:?}"),
        }
    }

    /// The files that differ now, as `path whose`.
    fn whose(&self) -> Vec<String> {
        let now = self.device.save(&self.repo);
        let traced = self.device.saves.trace(&self.first(), &self.past, &now);
        (traced.unwrap().iter())
            .map(|one| {
                let whose = match &one.whose {
                    Whose::Others(agents) => format!("others {}", agents.len()),
                    other => format!("{other:?}").to_lowercase(),
                };
                format!("{} {whose}", one.differs.path.shown())
            })
            .collect()
    }
}

fn plain(_: &mut TurnSaves) {}

#[test]
fn a_file_is_the_agents_only_when_nobody_else_can_have_changed_it() {
    let files = ["after", "both", "late", "mine", "shared", "undone", "yours"];
    let mut turns = Turns::over(&files);
    turns.turn(
        |repo| {
            repo.write("both", "1\n");
            repo.write("mine", "1\n");
            repo.write("undone", "1\n");
            repo.write("made/by/a command", "1\n");
        },
        plain,
    );
    // You, between two turns.
    turns.repo.write("both", "2\n");
    turns.repo.write("yours", "2\n");
    let (other, third) = (AgentId::derive("other"), AgentId::derive("third"));
    turns.turn(
        |repo| repo.write("shared", "3\n"),
        |row| row.others = vec![other],
    );
    turns.turn(
        |repo| {
            repo.write("shared", "4\n");
            repo.write("mine", "4\n");
            repo.write("undone", "before\n");
        },
        |row| row.others = vec![other, third],
    );
    turns.turn(|repo| repo.write("late", "5\n"), |row| row.late = true);
    turns.turn(|repo| repo.write("mine", "6\n"), plain);
    turns.repo.write("after", "7\n");
    assert_eq!(
        turns.whose(),
        [
            "after since",
            "both since",
            "late unknown",
            "made/by/a command turns",
            // It changed in a turn another agent worked in too.
            "mine others 2",
            "shared others 2",
            "yours since",
        ]
    );
}

#[test]
fn a_turn_without_saves_makes_what_changed_around_it_nobodys() {
    let mut turns = Turns::over(&["first", "lost", "unwatched", "cut"]);
    turns.turn(|repo| repo.write("first", "1\n"), plain);
    turns.repo.write("lost", "2\n");
    turns.past.push(Past::Unsaved);
    turns.turn(
        |repo| repo.write("unwatched", "3\n"),
        |row| row.unwatched = true,
    );
    // Its last save never came.
    turns.turn(|repo| repo.write("cut", "4\n"), |row| row.after = None);
    assert_eq!(
        turns.whose(),
        [
            "cut unknown",
            "first turns",
            "lost unknown",
            "unwatched unknown"
        ]
    );
}

#[test]
fn a_late_first_save_hides_whose_the_change_before_it_is() {
    let mut turns = Turns::over(&["early"]);
    turns.turn(|_| {}, plain);
    // The turn changed it before its first save was done.
    turns.repo.write("early", "1\n");
    turns.turn(|_| {}, |row| row.late = true);
    assert_eq!(turns.whose(), ["early unknown"]);
}

#[test]
fn saves_of_another_checkout_tell_nothing() {
    let mut turns = Turns::over(&["a"]);
    turns.turn(|repo| repo.write("a", "1\n"), plain);
    let tree = turns.repo.temp.path().join("tree");
    turns
        .repo
        .git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
    let there = turns.device.saves.take(&tree, PLENTY).unwrap();
    turns.past.push(Past::Turn(Box::new(TurnSaves {
        before: Some(there.clone()),
        after: Some(there),
        ..TurnSaves::default()
    })));
    turns.repo.write("b", "2\n");
    assert_eq!(turns.whose(), ["a turns", "b unknown"]);
}

#[test]
fn a_save_in_between_that_cant_be_read_leaves_every_file_unsure() {
    let mut turns = Turns::over(&["a"]);
    turns.turn(|repo| repo.write("a", "1\n"), plain);
    assert_eq!(turns.whose(), ["a turns"]);
    let mut row = match &turns.past[0] {
        Past::Turn(saves) => saves.clone(),
        other => panic!("{other:?}"),
    };
    if let Some(after) = &mut row.after {
        after.id = Id::plain(b"never saved");
    }
    turns.past[0] = Past::Turn(row);
    assert_eq!(turns.whose(), ["a unknown"]);
}

#[test]
fn an_edited_file_that_was_never_saved_is_named_with_why() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write(".gitignore", "ignored\nbuild/\n");
    repo.write("same", "same\n");
    repo.write(".env", "TOKEN=1\n");
    repo.write("ignored", "1\n");
    repo.write("sub/inner", "1\n");
    git_in(&repo.root.join("sub"), &["init", "-q"]);
    let before = device.save(&repo);
    repo.write("ignored", "2\n");
    repo.write("build/out", "2\n");
    let now = device.save(&repo);
    let edits: Vec<(RelPath, bool)> = [
        (".env", false),
        ("build/out", true),
        ("came and went", true),
        ("ignored", false),
        // Gone, and it was there before, so it isn't in a save.
        ("ignored.too", false),
        ("same", false),
        ("sub/inner", false),
    ]
    .iter()
    .map(|(path, made)| (at(path), *made))
    .collect();
    let unsaved = device.saves.unsaved(&before, &now, &edits).unwrap();
    let unsaved: Vec<(String, Why)> = (unsaved.into_iter())
        .map(|(path, why)| (path.shown().into_owned(), why))
        .collect();
    let named = [
        (".env", Why::Secret),
        ("build/out", Why::Ignored),
        ("ignored", Why::Ignored),
        ("ignored.too", Why::Ignored),
        ("sub/inner", Why::Repository),
    ];
    assert_eq!(unsaved, named.map(|(path, why)| (path.to_owned(), why)));
}

#[test]
fn files_go_back_on_the_branch_they_were_on_and_not_in_the_middle_of_a_merge() {
    use maxhq_protocol::rewind::{RewindFilesStay as Stay, RewindUnderWay as Way};

    let (device, repo) = (Device::new(), Repo::new());
    repo.git(&["branch", "side"]);
    repo.write("a.txt", "on main\n");
    repo.commit("main's");
    let save = device.save(&repo);
    let until = || Instant::now() + LONGEST;
    let may = |save: &Save| may_change(&device.saves.open(&repo.root, until()).unwrap(), save);
    assert_eq!(may(&save), Ok(()));

    repo.git(&["checkout", "-q", "side"]);
    let branch = |name: &str| Some(name.to_owned());
    let other = Stay::Branch {
        then: branch("main"),
        now: branch("side"),
    };
    assert_eq!(may(&save), Err(other));
    repo.write("a.txt", "on side\n");
    repo.commit("side's");
    let side = device.save(&repo);

    // Each stops halfway, with a.txt in conflict.
    let stops = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(&repo.root)
            .args([
                "-c",
                "user.name=Robin",
                "-c",
                "user.email=robin@example.com",
            ])
            .args(args)
            .env("GIT_EDITOR", "true")
            .env_remove("GIT_DIR")
            .env_remove("GIT_INDEX_FILE")
            .output()
            .unwrap();
        assert!(!out.status.success(), "{args:?} went through");
    };
    for (start, abort, way) in [
        (&["merge", "main"], &["merge", "--abort"], Way::Merge),
        (
            &["cherry-pick", "main"],
            &["cherry-pick", "--abort"],
            Way::CherryPick,
        ),
        (&["rebase", "main"], &["rebase", "--abort"], Way::Rebase),
    ] {
        stops(start);
        assert_eq!(may(&side), Err(Stay::UnderWay { what: way }), "{start:?}");
        repo.git(abort);
        assert_eq!(may(&side), Ok(()), "{abort:?}");
    }
    // A stash that clashes leaves a conflict and nothing under way.
    repo.write("a.txt", "stashed\n");
    repo.git(&["stash", "-q"]);
    repo.write("a.txt", "newer\n");
    repo.commit("newer");
    stops(&["stash", "pop"]);
    let conflict = Stay::UnderWay {
        what: Way::Conflict,
    };
    assert_eq!(may(&side), Err(conflict));
    repo.git(&["checkout", "-q", "-f", "HEAD"]);

    // Off any branch, a commit after that one is fine and another isn't.
    repo.git(&["checkout", "-q", "--detach", "side"]);
    let loose = device.save(&repo);
    repo.write("a.txt", "loose\n");
    repo.commit("loose");
    assert_eq!(may(&loose), Ok(()));
    repo.git(&["checkout", "-q", "--detach", "main"]);
    let none = Stay::Branch {
        then: None,
        now: None,
    };
    assert_eq!(may(&loose), Err(none));

    // Another checkout, of this repository or not, is never the one.
    let tree = repo.temp.path().join("tree");
    repo.git(&["worktree", "add", "-q", tree.to_str().unwrap(), "main"]);
    let elsewhere = Stay::Elsewhere {
        folder: save.root.clone(),
    };
    let checkout = device.saves.open(&tree, until()).unwrap();
    assert_eq!(may_change(&checkout, &save), Err(elsewhere));
}
