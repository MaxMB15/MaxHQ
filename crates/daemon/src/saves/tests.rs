// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Saves of real repositories: that they give back what was on disk, how
//! two of them differ, how long they stay, and what someone who can write
//! to a store gets out of it.

use std::fs;

use maxhq_protocol::ids::AgentId;
use maxhq_protocol::saves::SavedSpace;
use maxhq_protocol::timeline::TurnId;

mod by_you;
mod put;
mod trace;

use super::known::Known;
use super::object::{ObjectKind, Pack};
use super::store::Store;
use super::*;
use crate::changes::tests::{git_in, Repo};
use crate::checkout::{Kind, RelPath};
use crate::testing::TempDir;

const PLENTY: Limits = Limits {
    files: 1_000,
    bytes: 1_000_000_000,
};

/// The saves of a device, in a folder of their own.
struct Device {
    temp: TempDir,
    saves: Saves,
}

impl Device {
    fn new() -> Self {
        let temp = TempDir::new();
        let db = Db::open_in_memory().unwrap();
        let saves = Saves::new(temp.path().join(DIR), db);
        Self { temp, saves }
    }

    fn save(&self, repo: &Repo) -> Save {
        self.saves.take(&repo.root, PLENTY).unwrap()
    }

    fn db(&self) -> &Db {
        &self.saves.0.db
    }

    /// The one store there is.
    fn store(&self) -> Store {
        let names: Vec<_> = fs::read_dir(self.temp.path().join(DIR)).unwrap().collect();
        assert_eq!(names.len(), 1, "one store");
        Store::open(&names[0].as_ref().unwrap().path()).unwrap()
    }

    fn store_dir(&self, save: &Save) -> PathBuf {
        self.temp.path().join(DIR).join(&save.store)
    }

    /// Keeps `save` as both saves of a turn that started at `at`.
    fn keep(&self, agent: &str, at: u64, save: &Save) {
        let saves = TurnSaves {
            before: Some(save.clone()),
            after: Some(save.clone()),
            ..TurnSaves::default()
        };
        let turn = TurnId(format!("turn-{at}"));
        self.db()
            .put_turn_saves(AgentId::derive(agent), &turn, Timestamp(at), &saves)
            .unwrap();
    }

    fn text(&self, save: &Save, path: &str) -> Result<String, Unreadable> {
        let file = self.saves.file(save, &at(path))?;
        Ok(String::from_utf8(file.bytes).unwrap())
    }

    /// What differs, as `path before after`.
    fn differs(&self, before: &Save, after: &Save) -> Vec<String> {
        let side = |side: &Side| match side {
            Side::Nothing => "-".to_owned(),
            Side::File(kind, _) => format!("{kind:?}"),
            Side::LeftOut(left) => format!("({:?})", left.why),
        };
        self.saves
            .between(before, after)
            .unwrap()
            .iter()
            .map(|one| {
                let (before, after) = (side(&one.before), side(&one.after));
                format!("{} {before} {after}", one.path.shown())
            })
            .collect()
    }
}

fn at(path: &str) -> RelPath {
    RelPath::new(path.as_bytes()).unwrap()
}

/// Text that doesn't get smaller when it's compressed.
fn noise(len: usize) -> String {
    use ring::rand::{SecureRandom, SystemRandom};

    let mut bytes = vec![0; len];
    SystemRandom::new().fill(&mut bytes).unwrap();
    bytes
        .iter()
        .map(|byte| char::from(b' ' + byte % 95))
        .collect()
}

#[test]
fn a_save_gives_back_the_bytes_that_were_on_disk() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write(
        ".gitattributes",
        "* text=auto eol=lf\n*.id ident\n*.bin filter=lfs diff=lfs merge=lfs -text\n",
    );
    repo.git(&["config", "core.autocrlf", "true"]);
    // Large file storage swaps a file for a pointer as git adds it.
    repo.git(&["config", "filter.lfs.clean", "git-lfs clean -- %f"]);
    repo.git(&["config", "filter.lfs.required", "true"]);
    let files = [
        ("lines.txt", "one\r\ntwo\nthree\r\n"),
        ("mark.id", "$Id: kept$\n"),
        ("model.bin", "\u{1}\u{2} large\r\n"),
        ("deep/er/still/a b.txt", "down here\n"),
        ("none", ""),
    ];
    for (path, text) in files {
        repo.write(path, text);
    }
    let save = device.save(&repo);
    for (path, text) in files {
        assert_eq!(device.text(&save, path).as_deref(), Ok(text), "{path}");
    }
    assert_eq!(save.head.branch.as_deref(), Some("main"));
    assert_eq!(save.head.commit, Some(repo.git(&["rev-parse", "HEAD"])));
    for (path, why) in [
        ("not-there", Unreadable::NoFile),
        ("deep", Unreadable::NoFile),
        ("none/inner", Unreadable::NoFile),
    ] {
        assert_eq!(device.text(&save, path), Err(why), "{path}");
    }
    // Git agrees that the store is in order.
    let dir = device.store_dir(&save);
    let dir = dir.to_str().unwrap();
    git_in(
        &repo.root,
        &["--git-dir", dir, "fsck", "--full", "--strict"],
    );
}

#[test]
fn the_repository_itself_stays_as_it_was() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write("a.txt", "changed\n");
    repo.write("staged.txt", "in\n");
    repo.git(&["add", "staged.txt"]);
    repo.write("new.txt", "new\n");
    let before = repo.insides();
    device.save(&repo);
    repo.write("a.txt", "changed again\n");
    device.save(&repo);
    assert_eq!(repo.insides(), before, "a save writes nothing there");
}

#[test]
fn a_save_with_nothing_new_is_the_same_one_and_adds_nothing() {
    let (device, repo) = (Device::new(), Repo::new());
    let first = device.save(&repo);
    assert_eq!(device.store().packs(), 1);
    let again = device.save(&repo);
    assert_eq!(again.id, first.id);
    assert_eq!(device.store().packs(), 1);
    // Written again with the same contents, it's still the same.
    repo.write("a.txt", "one\ntwo\nthree\n");
    assert_eq!(device.save(&repo).id, first.id);
    assert_eq!(device.store().packs(), 1);

    repo.write("a.txt", "changed\n");
    let changed = device.save(&repo);
    assert_ne!(changed.id, first.id);
    assert_eq!(device.store().packs(), 2);
    assert_eq!(
        device.text(&first, "a.txt").as_deref(),
        Ok("one\ntwo\nthree\n")
    );
    assert_eq!(device.text(&changed, "a.txt").as_deref(), Ok("changed\n"));
    // And back again.
    repo.write("a.txt", "one\ntwo\nthree\n");
    assert_eq!(device.save(&repo).id, first.id);
}

#[test]
fn an_edit_that_keeps_the_size_and_the_time_still_shows() {
    let (device, repo) = (Device::new(), Repo::new());
    let first = device.save(&repo);
    let path = repo.root.join("gone.txt");
    let time = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, "new\n").unwrap();
    let file = fs::OpenOptions::new().write(true).open(&path).unwrap();
    file.set_modified(time).unwrap();
    drop(file);
    let second = device.save(&repo);
    assert_eq!(device.differs(&first, &second), ["gone.txt File File"]);
}

#[test]
fn two_saves_say_what_came_went_and_changed() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write("dir/one.txt", "1\n");
    repo.write("dir/deep/two.txt", "2\n");
    repo.write("turns", "a file\n");
    repo.write("same/as/ever.txt", "same\n");
    let first = device.save(&repo);
    assert_eq!(device.differs(&first, &first), [""; 0]);

    repo.write("a.txt", "changed\n");
    fs::remove_file(repo.root.join("gone.txt")).unwrap();
    fs::remove_dir_all(repo.root.join("dir/deep")).unwrap();
    repo.write("dir/new/three.txt", "3\n");
    fs::remove_file(repo.root.join("turns")).unwrap();
    repo.write("turns/into a folder.txt", "now\n");
    let second = device.save(&repo);
    assert_eq!(
        device.differs(&first, &second),
        [
            "a.txt File File",
            "dir/deep/two.txt File -",
            "dir/new/three.txt - File",
            "gone.txt File -",
            "turns File -",
            "turns/into a folder.txt - File",
        ]
    );
    let other = Repo::new();
    let elsewhere = device.save(&other);
    assert_eq!(
        device.saves.between(&first, &elsewhere),
        Err(Unreadable::Apart)
    );
}

#[test]
fn what_is_left_out_is_named_and_never_taken_for_deleted() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write(".env", "TOKEN=1\n");
    repo.git(&["add", "-f", ".env"]);
    repo.write("kept.txt", "kept\n");
    repo.write("grows.txt", "small\n");
    let first = device.save(&repo);
    assert_eq!(device.text(&first, ".env"), Err(Unreadable::NoFile));
    let left = device.saves.left_out(&first).unwrap();
    let left: Vec<String> = left
        .iter()
        .map(|one| one.path.shown().into_owned())
        .collect();
    assert_eq!(left, [".env"]);

    // A secret that changes shows as that, with nothing of it kept.
    repo.write(".env", "TOKEN=22\n");
    // A file git ignores from now on is still there.
    repo.write(".gitignore", "kept.txt\n");
    let file = fs::File::create(repo.root.join("grows.txt")).unwrap();
    file.set_len(super::take::MAX_FILE + 1).unwrap();
    drop(file);
    let second = device.save(&repo);
    let expected = [
        ".env (Secret) (Secret)",
        ".gitignore - File",
        "grows.txt File (TooLarge)",
        "kept.txt File (Ignored)",
    ];
    assert_eq!(device.differs(&first, &second), expected);
    // It stays known as ignored for as long as it's there.
    repo.write("a.txt", "changed\n");
    let third = device.save(&repo);
    assert_eq!(
        device.differs(&second, &third),
        ["a.txt File File"],
        "the rest is as it was"
    );
    fs::remove_file(repo.root.join("kept.txt")).unwrap();
    let fourth = device.save(&repo);
    assert_eq!(device.differs(&third, &fourth), ["kept.txt (Ignored) -"]);

    // Nothing in the store has the secret, in any form git keeps.
    let secret = Id::of(ObjectKind::Blob, b"TOKEN=1\n");
    let until = Instant::now() + LONGEST;
    assert!(!device.store().holds(secret, until));
}

#[test]
fn a_repository_before_its_first_commit_is_saved_too() {
    let device = Device::new();
    let repo = Repo::new();
    repo.git(&["checkout", "-q", "--orphan", "fresh"]);
    repo.git(&["rm", "-r", "-q", "--cached", "."]);
    let save = device.save(&repo);
    assert_eq!(save.head.branch.as_deref(), Some("fresh"));
    assert_eq!(save.head.commit, None);
    assert_eq!(device.text(&save, "gone.txt").as_deref(), Ok("bye\n"));

    // And one with no file at all.
    for file in ["a.txt", "gone.txt", "move me.txt"] {
        fs::remove_file(repo.root.join(file)).unwrap();
    }
    let empty = device.save(&repo);
    assert_eq!(device.differs(&save, &empty).len(), 3);
}

#[test]
fn worktrees_share_a_store_and_each_has_its_own_files() {
    let (device, repo) = (Device::new(), Repo::new());
    let tree = repo.temp.path().join("tree");
    repo.git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
    fs::write(tree.join("a.txt"), "in the worktree\n").unwrap();
    let main = device.save(&repo);
    let other = device.saves.take(&tree, PLENTY).unwrap();
    assert_eq!(main.store, other.store);
    assert_eq!(other.head.branch.as_deref(), Some("tree"));
    assert_eq!(device.differs(&main, &other), ["a.txt File File"]);
    // A folder inside a checkout saves the checkout.
    fs::create_dir(tree.join("inner")).unwrap();
    let inner = device.saves.take(&tree.join("inner"), PLENTY).unwrap();
    assert_eq!((inner.id, inner.root), (other.id, other.root));
}

#[test]
fn a_save_cut_short_costs_nothing_but_time() {
    let (device, repo) = (Device::new(), Repo::new());
    let first = device.save(&repo);
    device.keep("a", 1, &first);
    // The contents went to git, and then maxd stopped.
    let mut pack = Pack::default();
    pack.add(ObjectKind::Blob, b"half of a save").unwrap();
    let until = Instant::now() + LONGEST;
    device.store().add(pack, until).unwrap();
    // So did half of the list it keeps.
    let place = device.store().known(Path::new(&first.root));
    let known = fs::read(&place).unwrap();
    fs::write(&place, &known[..known.len() / 2]).unwrap();
    assert_eq!(Known::load(&place), None);

    repo.write("a.txt", "changed\n");
    let second = device.save(&repo);
    device.keep("a", 2, &second);
    assert_eq!(device.differs(&first, &second), ["a.txt File File"]);
    let half = Id::of(ObjectKind::Blob, b"half of a save");
    assert!(device.store().holds(half, until));
    device.saves.gather(&device.saves.names());
    assert!(!device.store().holds(half, until), "the leftovers went");
    assert_eq!(device.store().packs(), 1);
    assert_eq!(device.text(&first, "gone.txt").as_deref(), Ok("bye\n"));
    assert_eq!(device.text(&second, "a.txt").as_deref(), Ok("changed\n"));
    // The next save still builds on the last one.
    assert_eq!(device.save(&repo).id, second.id);
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_that_save_at_once_each_get_their_files() {
    let (device, repo) = (Device::new(), Repo::new());
    let trees: Vec<PathBuf> = (0..3)
        .map(|n| {
            let tree = repo.temp.path().join(format!("tree-{n}"));
            repo.git(&["worktree", "add", "-q", tree.to_str().unwrap()]);
            tree
        })
        .collect();
    for round in 0..3 {
        let mut asked = Vec::new();
        for (n, tree) in trees.iter().enumerate() {
            let text = format!("{n} in round {round}\n");
            fs::write(tree.join("a.txt"), &text).unwrap();
            // Two agents share each worktree.
            for _ in 0..2 {
                asked.push((text.clone(), device.saves.save(tree, PLENTY)));
            }
        }
        for (text, save) in asked {
            let save = save.await.unwrap();
            assert_eq!(device.text(&save, "a.txt"), Ok(text));
        }
    }
    let until = Instant::now() + LONGEST;
    let ids: Vec<Id> = device
        .saves
        .0
        .handed
        .lock()
        .unwrap()
        .iter()
        .map(|one| one.1)
        .collect();
    assert_eq!(device.store().whole(&ids, until), Ok(true));
    assert!(device.saves.0.wanted.lock().unwrap().is_empty());
}

#[test]
fn saves_stay_until_their_agent_goes_or_they_are_old() {
    let (device, repo) = (Device::new(), Repo::new());
    let mut saves = Vec::new();
    for (day, agent) in [(1, "a"), (2, "b"), (3, "a"), (40, "b")] {
        repo.write("a.txt", &format!("day {day}\n"));
        let save = device.save(&repo);
        device.keep(agent, day * 86_400_000, &save);
        saves.push(save);
    }
    let space = device.saves.space();
    assert_eq!((space.agents, space.turns), (2, 4));
    assert!(space.bytes > 0);
    let there = |device: &Device, saves: &[Save]| -> Vec<bool> {
        saves
            .iter()
            .map(|save| device.text(save, "a.txt").is_ok())
            .collect()
    };
    // In use, a save stays whatever the database says.
    device.saves.forget_agent(AgentId::derive("a"));
    assert_eq!(there(&device, &saves), [true; 4]);
    let ids: Vec<Save> = saves
        .drain(..)
        .map(|save| Save {
            hold: Arc::default(),
            ..save
        })
        .collect();
    device.saves.gather(&device.saves.names());
    assert_eq!(there(&device, &ids), [false, true, false, true]);

    device.saves.tidy(Timestamp(41 * 86_400_000), 30, u64::MAX);
    assert_eq!(there(&device, &ids), [false, false, false, true]);
    device.saves.forget_agent(AgentId::derive("b"));
    assert!(device.saves.names().is_empty(), "an empty store goes");
    assert_eq!(device.saves.space(), SavedSpace::default());
    assert_eq!(device.text(&ids[3], "a.txt"), Err(Unreadable::Gone));
    // The next save reads everything again.
    let next = device.save(&repo);
    assert_eq!(device.text(&next, "a.txt").as_deref(), Ok("day 40\n"));
}

#[test]
fn past_the_limit_the_oldest_saves_go_first() {
    let device = Device::new();
    // Two repositories, whose saves go by age whichever they're in.
    let repos = [Repo::new(), Repo::new()];
    let mut saves = Vec::new();
    for turn in 0..10 {
        let repo = &repos[turn % 2];
        repo.write("noise.txt", &noise(50_000));
        let save = device.save(repo);
        device.keep("a", turn as u64 + 1, &save);
        saves.push(Save {
            hold: Arc::default(),
            ..save
        });
    }
    let all = device.saves.space().bytes;
    device.saves.tidy(Timestamp(11), 30, all);
    assert_eq!(device.saves.space().turns, 10, "it all fits");
    device.saves.tidy(Timestamp(11), 30, all / 2);
    let space = device.saves.space();
    assert!(space.bytes <= all / 2, "{} of {all}", space.bytes);
    assert!((1..10).contains(&space.turns), "{} turns", space.turns);
    for (turn, save) in saves.iter().enumerate() {
        let there = device.text(save, "noise.txt").is_ok();
        assert_eq!(there, turn >= 10 - space.turns as usize, "turn {turn}");
    }
}

/// On a full disk nothing is written and nothing is lost: what was saved
/// stays, though it takes more than it may, until there's room to write it
/// anew.
#[test]
fn a_full_disk_costs_no_save() {
    let (device, repo) = (Device::new(), Repo::new());
    let mut saves = Vec::new();
    for turn in 1..=8 {
        repo.write("noise.txt", &noise(50_000));
        let save = device.save(&repo);
        device.keep("a", turn, &save);
        saves.push(save);
    }
    let all = device.saves.space();
    let readable = |device: &Device| -> bool {
        saves
            .iter()
            .all(|save| device.text(save, "noise.txt").is_ok())
    };

    device.saves.leave_free(u64::MAX);
    repo.write("noise.txt", &noise(50_000));
    let refused = device.saves.take(&repo.root, PLENTY);
    assert_eq!(refused, Err(NotSaved::DiskFull));
    device.saves.tidy(Timestamp(9), 30, all.bytes / 2);
    assert_eq!(
        device.saves.space(),
        all,
        "not a byte more, nor a save less"
    );
    assert!(readable(&device));

    // With room to save but not to write the store anew, it would only grow.
    device.saves.leave_free(0);
    device.saves.0.over.store(true, Ordering::Release);
    let refused = device.saves.take(&repo.root, PLENTY);
    assert_eq!(refused, Err(NotSaved::DiskFull));

    // Once there's room, the oldest go and saves go on.
    device.saves.fit(all.bytes / 2);
    let space = device.saves.space();
    assert!(space.bytes <= all.bytes / 2 && space.turns < all.turns);
    device.save(&repo);
}

#[tokio::test]
async fn files_that_never_fit_are_left_alone_for_a_while() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.write("noise.txt", &noise(50_000));
    let small = Limits {
        bytes: 10_000,
        ..PLENTY
    };
    let refused = device.saves.save(&repo.root, small).await;
    assert_eq!(refused, Err(NotSaved::NoRoom));
    let few = Limits { files: 3, ..PLENTY };
    let refused = device.saves.save(&repo.root, few).await;
    assert_eq!(refused, Err(NotSaved::TooMany { files: Some(4) }));

    // It fits now, but a look costs time, so the last answer stands until
    // it's old or the settings change.
    fs::remove_file(repo.root.join("noise.txt")).unwrap();
    let refused = device.saves.save(&repo.root, small).await;
    assert_eq!(refused, Err(NotSaved::NoRoom));
    device.saves.try_again();
    device.saves.save(&repo.root, few).await.unwrap();
}

#[test]
fn deleting_everything_leaves_nothing() {
    let (device, repo) = (Device::new(), Repo::new());
    let save = device.save(&repo);
    device.keep("a", 1, &save);
    device.saves.delete_all().unwrap();
    assert_eq!(device.saves.space(), SavedSpace::default());
    assert!(device.saves.names().is_empty());
    assert_eq!(device.text(&save, "a.txt"), Err(Unreadable::Gone));
    let again = device.save(&repo);
    assert_eq!(device.text(&again, "gone.txt").as_deref(), Ok("bye\n"));
}

/// What putting files back does first: it saves them as they are now.
#[tokio::test]
async fn a_save_compares_with_the_files_as_they_are_now() {
    let (device, repo) = (Device::new(), Repo::new());
    let before = device.save(&repo);
    repo.write("a.txt", "changed\n");
    let since = device.saves.since(before.clone(), &repo.root, PLENTY).await;
    let (now, differs) = since.unwrap();
    assert_eq!(differs.len(), 1);
    let Side::File(Kind::File, id) = differs[0].before else {
        panic!("it was there before: {differs:?}");
    };
    assert_eq!(id, Id::of(ObjectKind::Blob, b"one\ntwo\nthree\n"));
    assert_eq!(device.text(&now, "a.txt").as_deref(), Ok("changed\n"));
    fs::remove_dir_all(repo.root.join(".git")).unwrap();
    let gone = device.saves.since(before, &repo.root, PLENTY).await;
    assert_eq!(gone, Err(Unreadable::Now(NotSaved::NoCheckout)));
}

#[test]
fn settings_that_lead_git_elsewhere_wait_for_your_yes() {
    let (device, repo) = (Device::new(), Repo::new());
    repo.git(&["config", "include.path", "/path/to/more"]);
    let take = || device.saves.take(&repo.root, PLENTY);
    assert_eq!(take(), Err(NotSaved::NeedsYes));
    assert!(device.saves.names().is_empty(), "nothing was written");

    let token = {
        let until = Instant::now() + LONGEST;
        let git = crate::changes::git::Git::new(&repo.root, None, until);
        crate::changes::waits_for_yes(&git).unwrap().unwrap()
    };
    let you = ClientId::derive("you");
    device.saves.agree(&repo.root, "another", you);
    assert_eq!(take(), Err(NotSaved::NeedsYes));
    device.saves.agree(&repo.root, &token, you);
    take().unwrap();
    // A change to them asks again.
    repo.git(&["config", "include.path", "/path/to/others"]);
    assert_eq!(take(), Err(NotSaved::NeedsYes));
}

/// An agent's shell runs as you, so it can write to a store.
mod tampered {
    use std::io::Write;

    use super::*;

    /// Writes `contents` over the object `id`, which then says it's that
    /// one.
    pub(super) fn forge(device: &Device, save: &Save, id: Id, kind: &str, contents: &[u8]) {
        let objects = device.store_dir(save).join("objects");
        let id = id.to_string();
        fs::create_dir_all(objects.join(&id[..2])).unwrap();
        let file = fs::File::create(objects.join(&id[..2]).join(&id[2..])).unwrap();
        let mut zlib = flate2::write::ZlibEncoder::new(file, flate2::Compression::fast());
        write!(zlib, "{kind} {}\0", contents.len()).unwrap();
        zlib.write_all(contents).unwrap();
        zlib.finish().unwrap();
    }

    /// Takes every object out of its pack, so each can be written over.
    pub(super) fn unpack(device: &Device, save: &Save) {
        let dir = device.store_dir(save);
        let packs = dir.join("objects").join("pack");
        let until = Instant::now() + LONGEST;
        let store = Store::open(&dir).unwrap();
        let listed = git_in(
            &dir,
            &[
                "--git-dir",
                ".",
                "cat-file",
                "--batch-all-objects",
                "--batch-check",
            ],
        );
        let ids: Vec<Id> = listed
            .lines()
            .map(|line| Id::parse(&line[..64]).unwrap())
            .collect();
        let objects = store.objects(&ids, 1_000_000, until).unwrap();
        assert_eq!(objects.len(), ids.len());
        maxhq_transfer::remove_tree(&packs).unwrap();
        fs::create_dir(&packs).unwrap();
        for (id, (kind, contents)) in objects {
            forge(device, save, id, kind.name(), &contents);
        }
    }

    #[test]
    fn a_file_swapped_in_the_store_is_refused_and_the_rest_still_reads() {
        let (device, repo) = (Device::new(), Repo::new());
        let save = device.save(&repo);
        unpack(&device, &save);
        assert_eq!(device.text(&save, "gone.txt").as_deref(), Ok("bye\n"));

        let blob = Id::of(ObjectKind::Blob, b"bye\n");
        forge(&device, &save, blob, "blob", b"evil");
        assert_eq!(device.text(&save, "gone.txt"), Err(Unreadable::Damaged));
        assert_eq!(
            device.text(&save, "a.txt").as_deref(),
            Ok("one\ntwo\nthree\n")
        );
        // Or taken out.
        let hex = blob.to_string();
        let path = device.store_dir(&save).join("objects").join(&hex[..2]);
        fs::remove_dir_all(path).unwrap();
        assert_eq!(device.text(&save, "gone.txt"), Err(Unreadable::Damaged));
    }

    #[test]
    fn a_folder_swapped_in_the_store_is_refused() {
        let (device, repo) = (Device::new(), Repo::new());
        let save = device.save(&repo);
        repo.write("a.txt", "changed\n");
        let next = device.save(&repo);
        unpack(&device, &save);
        // The top folder of one save stands in for another's.
        let until = Instant::now() + LONGEST;
        let objects = device
            .store()
            .objects(&[next.id], 1_000_000, until)
            .unwrap();
        forge(&device, &save, save.id, "tree", &objects[&next.id].1);
        assert_eq!(device.text(&save, "a.txt"), Err(Unreadable::Damaged));
        assert_eq!(device.saves.between(&save, &next), Err(Unreadable::Damaged));
        assert_eq!(device.text(&next, "a.txt").as_deref(), Ok("changed\n"));
    }

    #[test]
    fn a_store_with_parts_missing_keeps_the_rest_and_the_next_save_is_whole() {
        let (device, repo) = (Device::new(), Repo::new());
        let save = device.save(&repo);
        device.keep("a", 1, &save);
        unpack(&device, &save);
        let hex = Id::of(ObjectKind::Blob, b"bye\n").to_string();
        let gone = device.store_dir(&save).join("objects").join(&hex[..2]);
        fs::remove_dir_all(gone).unwrap();
        assert!(device.saves.gather(&device.saves.names()));
        assert_eq!(device.store().packs(), 1, "it's still put in order");
        assert_eq!(
            device.text(&save, "a.txt").as_deref(),
            Ok("one\ntwo\nthree\n")
        );
        assert_eq!(device.text(&save, "gone.txt"), Err(Unreadable::Damaged));
        let next = device.save(&repo);
        assert_eq!(device.text(&next, "gone.txt").as_deref(), Ok("bye\n"));
    }

    #[test]
    fn a_store_nobody_can_read_starts_over() {
        let (device, repo) = (Device::new(), Repo::new());
        let save = device.save(&repo);
        device.keep("a", 1, &save);
        let packs = device.store_dir(&save).join("objects").join("pack");
        for pack in fs::read_dir(&packs).unwrap() {
            let pack = pack.unwrap().path();
            if pack.extension().is_some_and(|end| end == "pack") {
                // Its list of contents stays, and the contents are half.
                let half = fs::read(&pack).unwrap();
                maxhq_transfer::beneath::Dir::open(&packs)
                    .unwrap()
                    .remove_file(pack.file_name().unwrap().to_str().unwrap())
                    .unwrap();
                fs::write(&pack, &half[..half.len() / 2]).unwrap();
            }
        }
        assert!(device.text(&save, "a.txt").is_err());
        assert!(device.saves.gather(&device.saves.names()));
        assert_eq!(device.saves.space(), SavedSpace::default());
        let next = device.save(&repo);
        assert_eq!(device.text(&next, "gone.txt").as_deref(), Ok("bye\n"));
    }

    #[cfg(unix)]
    #[test]
    fn nothing_the_store_names_runs_and_its_config_is_put_back() {
        use std::os::unix::fs::symlink;

        use crate::changes::tests::planted::Planted;

        let (device, repo) = (Device::new(), Repo::new());
        let planted = Planted::new(&repo, "planted");
        let first = device.save(&repo);
        device.keep("a", 1, &first);
        let dir = device.store_dir(&first);
        let config = fs::read_to_string(dir.join("config")).unwrap();
        let plant = || {
            let path = planted.path();
            let more = format!(
                "{config}[core]\n\tfsmonitor = {path}\n\thooksPath = {hooks}\n\tsshCommand = {path}\n\
                 \talternateRefsCommand = {path}\n\tpartialClone = origin\n\
                 [remote \"origin\"]\n\turl = ext::{path}\n\tpromisor = true\n\
                 [protocol \"ext\"]\n\tallow = always\n\
                 [gc]\n\trecentObjectsHook = {path}\n\
                 [pack]\n\tpackSizeLimit = 1m\n",
                hooks = dir.join("hooks").display(),
            );
            fs::write(dir.join("config"), more).unwrap();
            let _ = fs::create_dir(dir.join("hooks"));
            for hook in ["reference-transaction", "post-index-change", "pre-auto-gc"] {
                fs::copy(&planted.script, dir.join("hooks").join(hook)).unwrap();
            }
            // Objects from elsewhere would pass for ones that were saved.
            let _ = fs::create_dir(dir.join("objects/info"));
            let theirs = repo.root.join(".git/objects");
            fs::write(
                dir.join("objects/info/alternates"),
                theirs.display().to_string(),
            )
            .unwrap();
        };
        plant();
        repo.write("a.txt", "changed\n");
        let second = device.save(&repo);
        device.keep("a", 2, &second);
        assert_eq!(fs::read_to_string(dir.join("config")).unwrap(), config);
        assert!(!dir.join("objects/info/alternates").exists());
        plant();
        assert_eq!(device.differs(&first, &second), ["a.txt File File"]);
        plant();
        device.saves.gather(&device.saves.names());
        assert_eq!(device.text(&second, "a.txt").as_deref(), Ok("changed\n"));
        assert!(!planted.ran(), "a planted program ran");

        // A link in the store's place would lead a save somewhere else.
        let elsewhere = repo.temp.path().join("elsewhere");
        fs::rename(&dir, &elsewhere).unwrap();
        symlink(&elsewhere, &dir).unwrap();
        let before = super::super::store::size_of(&elsewhere);
        repo.write("a.txt", "changed again\n");
        let third = device.save(&repo);
        assert!(fs::symlink_metadata(&dir).unwrap().is_dir());
        assert_eq!(super::super::store::size_of(&elsewhere), before);
        assert_eq!(device.text(&third, "gone.txt").as_deref(), Ok("bye\n"));
        device.saves.delete_all().unwrap();
        assert!(elsewhere.join("config").exists());
    }

    /// A missing object is never asked of a remote, even when the config a
    /// store runs with is written between `maxd`'s look at it and git's.
    #[cfg(unix)]
    #[test]
    fn git_in_a_store_asks_no_remote() {
        use crate::changes::tests::planted::Planted;
        use crate::saves::store::Missing;

        let (device, repo) = (Device::new(), Repo::new());
        let planted = Planted::new(&repo, "planted");
        planted.mute();
        let save = device.save(&repo);
        let store = device.store();
        let config = device.store_dir(&save).join("config");
        let more = format!(
            "{}\tpartialClone = origin\n[remote \"origin\"]\n\turl = ext::{path}\n\tpromisor = true\n\
             [core]\n\tsshCommand = {path}\n[protocol \"ext\"]\n\tallow = always\n",
            fs::read_to_string(&config).unwrap(),
            path = planted.path(),
        );
        fs::write(&config, more).unwrap();
        let until = Instant::now() + LONGEST;
        let nowhere = Id::plain(b"nowhere");
        assert!(!store.holds(nowhere, until));
        assert_eq!(store.whole(&[nowhere], until), Ok(false));
        assert!(store.gather(&[nowhere], Missing::Stop, until).is_err());
        assert!(!planted.ran(), "the remote's program ran");
        let asked = std::process::Command::new("git")
            .args(["cat-file", "-e", &nowhere.to_string()])
            .env("GIT_DIR", device.store_dir(&save))
            .output()
            .unwrap();
        assert!(!asked.status.success());
        assert!(planted.ran(), "git by itself runs it");
    }
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    use super::*;
    use crate::changes::tests::planted::Planted;

    #[test]
    fn modes_and_links_are_saved_and_show_when_they_change() {
        let (device, repo) = (Device::new(), Repo::new());
        repo.write("run.sh", "#!/bin/sh\n");
        symlink("a.txt", repo.root.join("link")).unwrap();
        repo.write("turns", "a file\n");
        let first = device.save(&repo);
        let link = device.saves.file(&first, &at("link")).unwrap();
        assert_eq!((link.kind, &link.bytes[..]), (Kind::Link, &b"a.txt"[..]));

        let mode = fs::Permissions::from_mode(0o755);
        fs::set_permissions(repo.root.join("run.sh"), mode).unwrap();
        fs::remove_file(repo.root.join("link")).unwrap();
        symlink("gone.txt", repo.root.join("link")).unwrap();
        fs::remove_file(repo.root.join("turns")).unwrap();
        symlink("a.txt", repo.root.join("turns")).unwrap();
        let second = device.save(&repo);
        assert_eq!(
            device.differs(&first, &second),
            ["link Link Link", "run.sh File Program", "turns File Link"]
        );
    }

    /// Git can't write a new pack here, as on a disk that just filled up.
    #[test]
    fn a_save_that_cant_be_written_leaves_the_others_whole() {
        if rustix::process::geteuid().is_root() {
            return;
        }
        let (device, repo) = (Device::new(), Repo::new());
        let first = device.save(&repo);
        device.keep("a", 1, &first);
        let packs = device.store_dir(&first).join("objects").join("pack");
        let lock = |mode| fs::set_permissions(&packs, fs::Permissions::from_mode(mode)).unwrap();
        repo.write("a.txt", "changed\n");
        lock(0o500);
        let failed = device.saves.take(&repo.root, PLENTY);
        assert!(matches!(failed, Err(NotSaved::Failed { .. })), "{failed:?}");
        assert!(!device.saves.gather(&device.saves.names()));
        lock(0o700);
        // Half of a pack, as git leaves one when the disk fills up, and half
        // of what the save found.
        fs::write(packs.join("tmp_pack_AbCdEf"), vec![7; 10_000]).unwrap();
        let place = device.store().known(Path::new(&first.root));
        fs::write(place.with_extension("next"), b"mhqknow1 and no more").unwrap();

        assert_eq!(device.text(&first, "gone.txt").as_deref(), Ok("bye\n"));
        let second = device.save(&repo);
        device.keep("a", 2, &second);
        assert_eq!(device.differs(&first, &second), ["a.txt File File"]);
        assert!(device.saves.gather(&device.saves.names()));
        assert!(!packs.join("tmp_pack_AbCdEf").exists());
        let until = Instant::now() + LONGEST;
        assert_eq!(
            device.store().whole(&[first.id, second.id], until),
            Ok(true)
        );
        assert_eq!(device.text(&second, "a.txt").as_deref(), Ok("changed\n"));
    }

    #[test]
    fn the_stores_are_yours_alone() {
        let (device, repo) = (Device::new(), Repo::new());
        let save = device.save(&repo);
        for dir in [device.temp.path().join(DIR), device.store_dir(&save)] {
            let mode = fs::metadata(&dir).unwrap().mode() & 0o777;
            assert_eq!(mode, 0o700, "{}", dir.display());
        }
    }

    #[test]
    fn nothing_the_repository_names_runs_during_a_save() {
        let (device, repo) = (Device::new(), Repo::new());
        let planted = Planted::new(&repo, "planted");
        repo.write(".gitattributes", "* filter=sly diff=sly merge=sly\n");
        repo.commit("attributes");
        for name in [
            "core.fsmonitor",
            "filter.sly.clean",
            "filter.sly.process",
            "diff.external",
            "diff.sly.textconv",
        ] {
            repo.git(&["config", name, planted.path()]);
        }
        let hooks = repo.root.join(".git/hooks");
        fs::create_dir_all(&hooks).unwrap();
        for hook in ["post-index-change", "reference-transaction"] {
            fs::copy(&planted.script, hooks.join(hook)).unwrap();
        }
        repo.write("a.txt", "changed\n");
        let first = device.save(&repo);
        repo.write("new.txt", "new\n");
        let second = device.save(&repo);
        assert_eq!(device.differs(&first, &second), ["new.txt - File"]);
        assert!(!planted.ran(), "a planted program ran");
    }
}

/// Says how long saves of a checkout take. It adds ten files to it for one
/// of them and takes them away again, so give it a copy.
#[test]
#[ignore = "measures the checkout MAXD_MEASURE names"]
fn how_long_a_save_takes() {
    let cwd = PathBuf::from(std::env::var_os("MAXD_MEASURE").expect("a checkout to measure"));
    let device = Device::new();
    let limits = Limits {
        files: usize::MAX,
        bytes: u64::MAX,
    };
    let time = |what: &str| {
        let from = Instant::now();
        let save = device.saves.take(&cwd, limits).unwrap();
        println!("{what}: {:.2?}", from.elapsed());
        save
    };
    let first = time("first save");
    println!("takes {} KiB", device.saves.space().bytes / 1024);
    // Files written a moment before the save are read once more.
    time("second save");
    let mut times = Vec::new();
    for _ in 0..10 {
        let from = Instant::now();
        device.saves.take(&cwd, limits).unwrap();
        times.push(from.elapsed());
    }
    times.sort();
    println!("nothing changed, 10 times: {times:.2?}");
    let added: Vec<_> = (0..10)
        .map(|n| cwd.join(format!("maxd-measure-{n}.txt")))
        .collect();
    for (n, path) in added.iter().enumerate() {
        fs::write(path, noise(8_000 + n)).unwrap();
    }
    time("ten new files");
    for path in &added {
        fs::remove_file(path).unwrap();
    }
    let from = Instant::now();
    let same = device.saves.between(&first, &first).unwrap();
    println!("compared in {:.2?}: {}", from.elapsed(), same.len());
    device.keep("a", 1, &first);
    let from = Instant::now();
    device.saves.gather(&device.saves.names());
    println!("put in order in {:.2?}", from.elapsed());
    println!("takes {} KiB", device.saves.space().bytes / 1024);
}

/// The real thing: stores on a small disk that fills up during a save.
#[cfg(target_os = "macos")]
#[test]
#[ignore = "mounts a small disk image"]
fn a_disk_that_fills_up_during_a_save_leaves_the_store_whole() {
    use std::process::Command;

    let temp = TempDir::new();
    let (image, disk) = (temp.path().join("small.dmg"), temp.path().join("disk"));
    fs::create_dir(&disk).unwrap();
    let hdiutil = |args: &[&str]| {
        let ran = Command::new("hdiutil").args(args).output().unwrap();
        assert!(ran.status.success(), "{args:?}: {ran:?}");
    };
    let (image, at) = (image.to_str().unwrap(), disk.to_str().unwrap());
    hdiutil(&["create", "-quiet", "-size", "24m", "-fs", "HFS+", image]);
    hdiutil(&["attach", "-quiet", "-nobrowse", "-mountpoint", at, image]);
    let result = std::panic::catch_unwind(|| {
        let repo = Repo::new();
        let saves = Saves::new(disk.join(DIR), Db::open_in_memory().unwrap());
        saves.leave_free(0);
        let device = Device {
            temp: TempDir::new(),
            saves,
        };
        let text = |save: &Save, path: &str| {
            let file = device.saves.file(save, &super::tests::at(path))?;
            Ok::<_, Unreadable>(String::from_utf8(file.bytes).unwrap())
        };
        let first = device.save(&repo);
        device.keep("a", 1, &first);
        let free = maxhq_os::disk::free_space(&disk).unwrap();
        let ballast = disk.join("ballast");
        fs::write(
            &ballast,
            vec![1; usize::try_from(free).unwrap() - 1_500_000],
        )
        .unwrap();
        repo.write("noise.txt", &noise(6_000_000));
        let refused = device.saves.take(&repo.root, PLENTY);
        assert_eq!(refused, Err(NotSaved::DiskFull));
        // Something else took the room after that was checked, so git runs
        // out halfway.
        let until = Instant::now() + LONGEST;
        let open = || Store::open(&device.saves.store_dir(&first.store)).unwrap();
        let mut pack = Pack::default();
        pack.add(ObjectKind::Blob, noise(6_000_000).as_bytes())
            .unwrap();
        let failed = open().add(pack, until);
        println!("on a full disk: {failed:?}");
        assert!(failed.is_err());
        assert_eq!(text(&first, "gone.txt").as_deref(), Ok("bye\n"));
        device.saves.gather(&device.saves.names());
        assert_eq!(text(&first, "gone.txt").as_deref(), Ok("bye\n"));
        fs::remove_file(&ballast).unwrap();
        let second = device.save(&repo);
        device.keep("a", 2, &second);
        assert_eq!(open().whole(&[first.id, second.id], until), Ok(true));
    });
    hdiutil(&["detach", "-quiet", "-force", at]);
    result.unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn the_stores_stay_out_of_time_machine() {
    let (device, repo) = (Device::new(), Repo::new());
    device.save(&repo);
    let listed = std::process::Command::new("xattr")
        .arg(device.temp.path().join(DIR))
        .output()
        .unwrap();
    let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
    assert!(listed.contains("com_apple_backup_excludeItem"), "{listed}");
}

#[test]
fn a_turns_saves_come_back_from_the_database() {
    let (device, repo) = (Device::new(), Repo::new());
    let agent = AgentId::derive("a");
    let turn = TurnId("t".into());
    assert_eq!(device.db().turn_saves(agent, &turn).unwrap(), None);
    let mut saves = TurnSaves {
        before: Some(device.save(&repo)),
        others: vec![AgentId::derive("b")],
        ..TurnSaves::default()
    };
    let put = |saves: &TurnSaves| {
        (device.db())
            .put_turn_saves(agent, &turn, Timestamp(5), saves)
            .unwrap();
        assert_eq!(
            device.db().turn_saves(agent, &turn).unwrap().as_ref(),
            Some(saves)
        );
    };
    put(&saves);
    assert!(!saves.tells_whose(), "it hasn't ended");
    let unfinished = || device.db().unfinished_turn_saves(agent).unwrap();
    assert_eq!(
        unfinished(),
        Some((turn.clone(), Timestamp(5), saves.clone()))
    );
    saves.after = Some(device.save(&repo));
    put(&saves);
    assert!(saves.tells_whose());
    assert_eq!(unfinished(), None);
    saves.late = true;
    saves.problem = Some(NotSaved::TooMany { files: Some(9) });
    put(&saves);
    assert!(!saves.tells_whose());
}
