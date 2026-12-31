// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Changes one file of a checkout at a time, without losing what anyone
//! wrote there, whatever else happens in the checkout meanwhile.
//!
//! The new contents go in a file of their own beside the old one, and then
//! the two change places in one step. What came out has to be byte for byte
//! what the caller said is there. When it isn't, someone wrote the file at
//! the last moment, and theirs goes back in place. So one rule holds at
//! every step: contents only leave the disk when the store has them.
//!
//! Every path starts at the checkout's top folder and goes down a folder at
//! a time. It stops at a link, at `.git` under any of its names, and at a
//! folder that's a repository of its own. Nothing here knows of git's index,
//! a branch or a commit.
//!
//! `maxd` can stop after any step. [`Writer::mend`] then clears up beside
//! the file, so the caller finds either the old contents or the new ones.

use std::cell::RefCell;
use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

use maxhq_os::fsmode;
use maxhq_protocol::rewind::RewindLeftWhy as Left;
use maxhq_transfer::beneath::{self, Dir};
use serde::{Deserialize, Serialize};
use tracing::warn;

use super::object::{Id, ObjectKind};
use super::take::MAX_FILE;
use crate::checkout::{self, os, Contents, Kind, RelPath, Why};

/// What a path has: a file or a link, by its contents.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub(crate) struct Holds {
    /// What it is.
    pub(crate) kind: Kind,
    /// What it holds. For a link that's where it points.
    pub(crate) id: Id,
}

impl Holds {
    fn of(contents: &Contents) -> Self {
        Self {
            kind: contents.kind,
            id: Id::of(ObjectKind::Blob, &contents.bytes),
        }
    }
}

/// A change to one file.
pub(super) struct Change<'a> {
    pub(super) path: &'a RelPath,
    /// What has to be there, or none when nothing may be.
    pub(super) was: Option<Holds>,
    /// What to put there, with its bytes, or none to remove it.
    pub(super) now: Option<(Holds, &'a [u8])>,
    /// The mode of a file that's made again, when it's known. Otherwise it
    /// gets the one new files get.
    pub(super) mode: Option<u32>,
}

/// Whether a folder that a removed file left empty goes too, by its path and
/// when it was made, in nanoseconds since 1970, if the disk says.
pub(super) type Goes<'a> = &'a dyn Fn(&[u8], Option<i64>) -> bool;

/// Changes files in one checkout.
pub(super) struct Writer<'a> {
    root: Dir,
    /// Part of the names of the files it makes, which nobody else uses.
    id: &'a str,
    goes: Goes<'a>,
    /// Whether you change the file yourself, in the editor. Then it may be in
    /// a repository of its own, keeps its exact mode, and one with a second
    /// name parts from it, as with any program that replaces a file.
    by_you: bool,
    /// The folders it left empty that stay.
    emptied: RefCell<BTreeSet<Vec<u8>>>,
    #[cfg(test)]
    test: super::hook::Hook,
}

/// Puts `bytes` in the file at `path`, which has to hold `was` until the very
/// moment they go in, or nothing for a new file. It's for the editor. While
/// it's underway a note of it is in the folder `notes`, for [`mend_yours`].
pub(crate) fn put(
    root: &Path,
    path: &RelPath,
    was: Option<&Contents>,
    bytes: &[u8],
    notes: Option<&Path>,
) -> Result<(), Left> {
    // A name of its own, so what an earlier one had to leave is in no one's
    // way.
    let id = uuid::Uuid::now_v7().simple().to_string();
    let writer = Writer::yours(root, &id[24..]).map_err(failed)?;
    put_noted(&writer, root, path, was, bytes, notes)
}

/// [`put`] with `writer`.
pub(super) fn put_noted(
    writer: &Writer<'_>,
    root: &Path,
    path: &RelPath,
    was: Option<&Contents>,
    bytes: &[u8],
    notes: Option<&Path>,
) -> Result<(), Left> {
    let noted = Noted {
        root: root.to_owned(),
        path: path.clone(),
        was: was.map(Holds::of),
        now: Holds {
            kind: was.map_or(Kind::File, |was| was.kind),
            id: Id::of(ObjectKind::Blob, bytes),
        },
        id: writer.id.to_owned(),
    };
    // Without a note the save is as good, but nobody clears up after a stop.
    let note = notes.and_then(|notes| match noted.write(notes) {
        Ok(note) => Some(note),
        Err(err) => {
            warn!(%err, "couldn't note a save");
            None
        }
    });
    let result = writer.change(&Change {
        path,
        was: noted.was,
        now: Some((noted.now, bytes)),
        mode: None,
    });
    // What the disk kept it from clearing up waits for the next start.
    let done = match &result {
        Ok(()) | Err(Left::Changed | Left::Kept { .. }) => true,
        Err(_) => writer.is_clear(path),
    };
    if done && let Some(note) = note {
        let _ = fs::remove_file(note);
    }
    result
}

/// A save of yours that's underway.
#[derive(Serialize, Deserialize)]
struct Noted {
    root: PathBuf,
    path: RelPath,
    was: Option<Holds>,
    now: Holds,
    /// The writer's, which is in the names beside the file.
    id: String,
}

/// What this process's notes begin with, as theirs may still be underway.
static RUN: LazyLock<String> = LazyLock::new(|| uuid::Uuid::now_v7().simple().to_string());

/// How long a note waits for a checkout that isn't there, such as on a disk
/// you took out.
const NOTED_FOR: Duration = Duration::from_secs(7 * 24 * 60 * 60);

impl Noted {
    /// Writes it down in the folder `notes`, and gives where.
    fn write(&self, notes: &Path) -> io::Result<PathBuf> {
        let bytes = serde_json::to_vec(self)?;
        let path = notes.join(format!("{}-{}.json", *RUN, self.id));
        let open = || File::create_new(&path);
        let mut file = match open() {
            Err(err) if err.kind() == ErrorKind::NotFound => {
                fsmode::private_dir_all(notes)?;
                open()?
            }
            opened => opened?,
        };
        file.write_all(&bytes)?;
        beneath::flush(&file)?;
        Ok(path)
    }

    /// Clears up beside the file. Fails when the checkout isn't there.
    fn mend(&self) -> io::Result<()> {
        let writer = Writer::yours(&self.root, &self.id)?;
        if let Err(why) = writer.mend(&self.path, self.was, Some(self.now)) {
            warn!(?why, path = ?self.path, "couldn't clear up after a save");
        }
        Ok(())
    }
}

/// Clears up after the saves noted in the folder `notes` that a process
/// before this one didn't end.
pub(crate) fn mend_yours(notes: &Path) {
    mend_all(notes, &RUN);
}

/// [`mend_yours`], but for the notes that begin with `mine`.
pub(super) fn mend_all(notes: &Path, mine: &str) {
    let Ok(entries) = fs::read_dir(notes) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !mine.is_empty() && name.to_string_lossy().starts_with(mine) {
            continue;
        }
        let path = entry.path();
        let noted = fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Noted>(&bytes).ok());
        let waits = noted.is_some_and(|noted| noted.mend().is_err())
            && entry
                .metadata()
                .and_then(|meta| meta.modified())
                .is_ok_and(|at| at.elapsed().unwrap_or_default() < NOTED_FOR);
        if !waits {
            let _ = fs::remove_file(path);
        }
    }
}

/// The names a change uses beside a file.
struct Beside {
    /// The new contents while they're written.
    part: String,
    /// The new contents once they're whole. After the two changed places,
    /// what was there.
    new: String,
    /// What was there, on a disk where two files can't change places, or
    /// what's removed.
    old: String,
    /// What it put in place, while someone else's version goes back there.
    aside: String,
}

impl<'a> Writer<'a> {
    /// A writer in the checkout at `root`, whose files beside others have
    /// `id` in their names.
    pub(super) fn open(root: &Path, id: &'a str, goes: Goes<'a>) -> io::Result<Self> {
        Ok(Self {
            root: Dir::open(root)?,
            id,
            goes,
            by_you: false,
            emptied: RefCell::default(),
            #[cfg(test)]
            test: super::hook::Hook::default(),
        })
    }

    /// One for the files you change yourself.
    pub(super) fn yours(root: &Path, id: &'a str) -> io::Result<Self> {
        Ok(Self {
            by_you: true,
            ..Self::open(root, id, &|_, _| false)?
        })
    }

    /// What a test does at each step.
    #[cfg(test)]
    pub(super) fn disturbed_by(self, test: super::hook::Hook) -> Self {
        Self { test, ..self }
    }

    /// Makes one change, or says why the file stays as it is. One that's
    /// made already is fine.
    pub(super) fn change(&self, change: &Change<'_>) -> Result<(), Left> {
        let folders: Vec<&[u8]> = change.path.split().0.collect();
        let there = (1..=folders.len())
            .take_while(|depth| matches!(self.folder(&folders[..*depth], false), Ok(Some(_))))
            .count();
        let result = self.change_in(&folders, change);
        if result.is_err() {
            // The folders it made for the file go again.
            for depth in (there + 1..=folders.len()).rev() {
                if let Ok(Some(parent)) = self.folder(&folders[..depth - 1], false) {
                    let _ = parent.unlink(&os(folders[depth - 1]), true);
                }
            }
        }
        result
    }

    fn change_in(&self, folders: &[&[u8]], change: &Change<'_>) -> Result<(), Left> {
        let name = os(change.path.split().1);
        let now = change.now.map(|(holds, _)| holds);
        let makes = change.was.is_none() && now.is_some();
        let Some(dir) = self.folder(folders, makes)? else {
            return match now {
                None => Ok(()),
                Some(_) => Err(Left::Changed),
            };
        };
        not_gits(&dir, &name)?;
        let beside = self.beside(change.path);
        // An earlier change that was stopped may have left something.
        settle(&dir, &name, &beside, change.was, now)?;
        self.clear(&dir, change.path, &name);
        let found = there(&dir, &name)?;
        if found == now {
            if now.is_none() {
                // A stop may have come right after the file went.
                self.tidy(folders);
            }
            return Ok(());
        }
        if found != change.was {
            return Err(Left::Changed);
        }
        self.at(Step::Checked).map_err(failed)?;
        let moved = match change.now {
            None => dir.move_new(&*name, &beside.old),
            Some((holds, bytes)) => {
                let old = change.was.is_some().then_some(&*name);
                let mode = change.mode;
                if let Err(why) = self.write(&dir, &beside, holds.kind, bytes, (old, mode)) {
                    // It holds only what was written just now.
                    let _ = dir.remove_file(&beside.part);
                    return Err(why);
                }
                self.put_in(&dir, &beside, &name, old.is_some())
            }
        };
        let settled = self.at(Step::Moved).map_err(failed).and_then(|()| {
            // What came out goes, or goes back.
            settle(&dir, &name, &beside, change.was, now)
        });
        match moved {
            Err(err) if matches!(err.kind(), ErrorKind::AlreadyExists | ErrorKind::NotFound) => {
                settled.and(Err(Left::Changed))
            }
            Err(err) => settled.and(Err(failed(err))),
            Ok(()) => settled,
        }?;
        if now.is_none() {
            self.tidy(folders);
        }
        Ok(())
    }

    /// Clears up beside a file after `maxd` stopped during its change: the
    /// file then is as it was, or as it was to be, or as someone else made
    /// it.
    pub(super) fn mend(
        &self,
        path: &RelPath,
        was: Option<Holds>,
        now: Option<Holds>,
    ) -> Result<(), Left> {
        let (folders, name) = path.split();
        match self.folder(&folders.collect::<Vec<_>>(), false)? {
            Some(dir) => settle(&dir, &os(name), &self.beside(path), was, now),
            None => Ok(()),
        }
    }

    /// Whether nothing of a change to `path` is left beside it.
    fn is_clear(&self, path: &RelPath) -> bool {
        let (folders, _) = path.split();
        let Beside {
            part,
            new,
            old,
            aside,
        } = self.beside(path);
        match self.folder(&folders.collect::<Vec<_>>(), false) {
            Ok(Some(dir)) => [part, new, old, aside]
                .iter()
                .all(|name| dir.found(name).is_ok_and(|found| found.is_none())),
            Ok(None) => true,
            Err(_) => false,
        }
    }

    /// What's at `path` now, or none when nothing is.
    pub(super) fn look(&self, path: &RelPath) -> Result<Option<Holds>, Left> {
        let (folders, name) = path.split();
        match self.folder(&folders.collect::<Vec<_>>(), false)? {
            Some(dir) => there(&dir, &os(name)),
            None => Ok(None),
        }
    }

    /// The mode of the file at `path`, when it's one and has any.
    pub(super) fn mode(&self, path: &RelPath) -> Option<u32> {
        let (folders, name) = path.split();
        let dir = self.folder(&folders.collect::<Vec<_>>(), false).ok()??;
        let meta = dir.read_regular(&*os(name)).ok()?.metadata().ok()?;
        cfg!(unix).then(|| fsmode::mode_of(&meta) & 0o777)
    }

    /// Whether the folder at `path` is there.
    pub(super) fn has_folder(&self, path: &RelPath) -> bool {
        self.folder(&path.parts(), false)
            .is_ok_and(|dir| dir.is_some())
    }

    /// Has the disk write down for good what the folder that `folders` leads
    /// to has now.
    pub(super) fn sync(&self, folders: &[&[u8]]) {
        if let Ok(Some(dir)) = self.folder(folders, false) {
            let _ = dir.sync();
        }
    }

    fn beside(&self, path: &RelPath) -> Beside {
        let of = Id::plain(path.bytes()).to_string();
        let name = |end| format!(".maxhq-{}-{}.{end}", self.id, &of[..12]);
        Beside {
            part: name("part"),
            new: name("new"),
            old: name("old"),
            aside: name("aside"),
        }
    }

    /// The folder that `folders` leads to, or none when it isn't there. With
    /// `make` set the missing ones are made.
    fn folder(&self, folders: &[&[u8]], make: bool) -> Result<Option<Dir>, Left> {
        let mut at = self.root.dir(&[]).map_err(failed)?;
        for part in folders {
            let name = os(part);
            match at.found(&*name).map_err(failed)? {
                Some(found) if found.kind().is_dir() => not_gits(&at, &name)?,
                Some(_) => return Err(Left::Blocked),
                None if make => at.new_dir(&*name).map_err(failed)?,
                None => return Ok(None),
            }
            at = at.subdir(&name).map_err(failed)?;
            if !self.by_you && is_repository(&at).map_err(failed)? {
                return Err(Left::Repository);
            }
        }
        Ok(Some(at))
    }

    /// Writes the new contents beside the file. One that takes the place of
    /// `old` gets its mode, and any other one `mode` if it's known.
    fn write(
        &self,
        dir: &Dir,
        beside: &Beside,
        kind: Kind,
        bytes: &[u8],
        (old, mode): (Option<&OsStr>, Option<u32>),
    ) -> Result<(), Left> {
        self.at(Step::Write).map_err(failed)?;
        if let Some(old) = old
            && !self.by_you
            && dir.stat(old).map_err(failed)?.second_name()
        {
            return Err(Left::Linked);
        }
        if kind == Kind::Link {
            return dir.symlink(&*os(bytes), &beside.new).map_err(|err| {
                if beneath::cannot_link(&err) {
                    Left::Denied
                } else {
                    failed(err)
                }
            });
        }
        let program = kind == Kind::Program;
        let mut file = dir.new_file(&beside.part, program).map_err(failed)?;
        // Its mode goes first, so nobody reads in it who may not.
        if let Some(old) = old
            && dir.stat(old).map_err(failed)?.kind().is_file()
        {
            let program = (!self.by_you).then_some(program);
            take_after(&file, &dir.read_regular(old).map_err(failed)?, program)?;
        } else if let Some(mode) = mode {
            fsmode::set_file_mode(&file, mode).map_err(failed)?;
        }
        file.write_all(bytes).map_err(failed)?;
        self.at(Step::Filled).map_err(failed)?;
        beneath::flush(&file).map_err(failed)?;
        drop(file);
        self.at(Step::Wrote).map_err(failed)?;
        dir.move_new(&beside.part, &beside.new).map_err(failed)
    }

    /// Puts the new contents in place: where nothing is, or in exchange for
    /// what's there.
    fn put_in(&self, dir: &Dir, beside: &Beside, name: &OsStr, over: bool) -> io::Result<()> {
        self.at(Step::PutIn)?;
        if !over {
            return dir.move_new(&beside.new, name);
        }
        if self.exchanges() && dir.exchange(&beside.new, name)? {
            return Ok(());
        }
        // Nothing has its name for a moment, as when an editor saves a file.
        dir.move_new(name, &beside.old)?;
        self.at(Step::Between)?;
        dir.move_new(&beside.new, name)
    }

    /// Makes way for a file where a folder is now that this run emptied.
    /// There was a file here once, so the folder came after it.
    fn clear(&self, dir: &Dir, path: &RelPath, name: &OsStr) {
        let mut inside = path.bytes().to_vec();
        let mut emptied = self.emptied.borrow_mut();
        let own = emptied.remove(&inside);
        inside.push(b'/');
        let deeper: Vec<Vec<u8>> = (emptied.iter())
            .filter(|folder| folder.starts_with(&inside))
            .cloned()
            .collect();
        drop(emptied);
        // Only an empty folder goes this way, so what's left in one stays.
        for folder in deeper.iter().rev() {
            let parts: Vec<&[u8]> = folder.split(|&byte| byte == b'/').collect();
            let top = path.parts().len();
            for depth in (top + 1..=parts.len()).rev() {
                if let Ok(Some(parent)) = self.folder(&parts[..depth - 1], false) {
                    let _ = parent.unlink(&os(parts[depth - 1]), true);
                }
            }
        }
        if own || !deeper.is_empty() {
            let _ = dir.unlink(name, true);
        }
    }

    /// Removes the folders on the way to a file that went, as far as they're
    /// empty now and may go.
    fn tidy(&self, folders: &[&[u8]]) {
        for depth in (1..=folders.len()).rev() {
            let Ok(Some(parent)) = self.folder(&folders[..depth - 1], false) else {
                return;
            };
            let name = os(folders[depth - 1]);
            let names = parent.subdir(&name).and_then(|dir| dir.raw_names());
            if !names.is_ok_and(|names| names.is_empty()) {
                return;
            }
            let path = folders[..depth].join(&b'/');
            let made = parent.made(&*name).ok().flatten();
            if !(self.goes)(&path, made) {
                self.emptied.borrow_mut().insert(path);
                return;
            }
            if parent.unlink(&name, true).is_err() {
                return;
            }
        }
    }
}

/// Where a change is, for a test that stops or disturbs it there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    /// What's there was looked at, and nothing is written yet.
    Checked,
    /// The new contents are about to be written beside it.
    Write,
    /// They're in the file beside it, which isn't on the disk for good yet.
    Filled,
    /// They're written, under the name of a file that isn't whole.
    Wrote,
    /// They're about to go in place.
    PutIn,
    /// What was there is out and the new contents aren't in, on a disk where
    /// the two can't change places.
    Between,
    /// What was there is beside the file.
    Moved,
}

impl Writer<'_> {
    /// Passes `step`, where a test may stop the change or disturb it.
    #[cfg(not(test))]
    #[allow(clippy::unnecessary_wraps, clippy::unused_self)]
    fn at(&self, _step: Step) -> io::Result<()> {
        Ok(())
    }

    #[cfg(test)]
    fn at(&self, step: Step) -> io::Result<()> {
        self.test.at(step)
    }

    /// Whether to try to have two files change places.
    #[cfg(not(test))]
    #[allow(clippy::unused_self)]
    fn exchanges(&self) -> bool {
        true
    }

    #[cfg(test)]
    fn exchanges(&self) -> bool {
        !self.test.no_exchange
    }
}

/// What's at `name`, or none when nothing is.
fn there(dir: &Dir, name: &OsStr) -> Result<Option<Holds>, Left> {
    match dir.found(name).map_err(failed)? {
        None => return Ok(None),
        Some(found) if found.kind().is_dir() => return Err(Left::Blocked),
        Some(found) if found.kind().is_file() || found.kind().is_symlink() => {}
        // A pipe or a device was never saved.
        Some(_) => return Err(Left::Changed),
    }
    match checkout::read_at(dir, name, MAX_FILE) {
        Ok(contents) => Ok(contents.as_ref().map(Holds::of)),
        Err(Why::Unreadable) => Err(Left::Denied),
        Err(_) => Err(Left::Changed),
    }
}

/// Clears up beside `name` after a change. What the store has goes, and what
/// it doesn't have is someone's, so that goes back in place.
fn settle(
    dir: &Dir,
    name: &OsStr,
    beside: &Beside,
    was: Option<Holds>,
    now: Option<Holds>,
) -> Result<(), Left> {
    dir.remove_file(&beside.part).map_err(failed)?;
    let stored = |at: &str| match there(dir, OsStr::new(at)) {
        Ok(Some(holds)) => Some(holds) == was || Some(holds) == now,
        _ => false,
    };
    let is_there = |at: &OsStr| Ok(dir.found(at).map_err(failed)?.is_some());
    let mut result = Ok(());
    for out in [&beside.aside, &beside.old, &beside.new] {
        if !is_there(OsStr::new(out))? {
            continue;
        }
        if stored(out) {
            // `maxd` stopped with the old contents out and the new ones not
            // in.
            let nothing = *out == beside.old && now.is_some() && !is_there(name)?;
            if nothing {
                dir.move_new(out, name).map_err(failed)?;
            } else {
                dir.remove_file(out).map_err(failed)?;
            }
            continue;
        }
        result = Err(Left::Changed);
        let kept = Left::Kept { name: out.clone() };
        if is_there(name)? {
            // What this change put there makes way. Anything else is newer,
            // and then both stay.
            if *out == beside.aside || dir.move_new(name, &beside.aside).is_err() {
                result = Err(kept);
                continue;
            }
            if !stored(&beside.aside) {
                if dir.move_new(&beside.aside, name).is_err() {
                    result = Err(Left::Kept {
                        name: beside.aside.clone(),
                    });
                } else {
                    result = Err(kept);
                }
                continue;
            }
        }
        if dir.move_new(out, name).is_err() {
            result = Err(kept);
        }
        if stored(&beside.aside) {
            dir.remove_file(&beside.aside).map_err(failed)?;
        }
    }
    result
}

/// Refuses `name` when it leads to the folder's `.git`, whatever it's called
/// by: in another case, or by its short name on Windows.
pub(super) fn not_gits(dir: &Dir, name: &OsStr) -> Result<(), Left> {
    match dir.same_entry(name, ".git") {
        Ok(false) => Ok(()),
        Ok(true) => Err(Left::Repository),
        Err(err) => Err(failed(err)),
    }
}

/// Whether a folder below the checkout's top is a repository of its own: a
/// nested one, a submodule, another worktree, or one without files.
fn is_repository(dir: &Dir) -> io::Result<bool> {
    let has = |name: &str| Ok::<_, io::Error>(dir.found(name)?.is_some());
    Ok(has(".git")? || (has("HEAD")? && has("objects")? && has("refs")?))
}

/// Gives a new file the mode of the one whose place it takes, but for
/// whether it runs when `program` says. One that belongs to another user
/// stays that user's.
fn take_after(file: &File, old: &File, program: Option<bool>) -> Result<(), Left> {
    let (meta, new) = (
        old.metadata().map_err(failed)?,
        file.metadata().map_err(failed)?,
    );
    if fsmode::owner_of(&meta) != fsmode::owner_of(&new) {
        return Err(Left::Denied);
    }
    let mode = fsmode::mode_of(&meta) & 0o777;
    match program.filter(|_| cfg!(unix)) {
        Some(true) => fsmode::set_file_mode(file, mode | (mode & 0o444) >> 2),
        Some(false) => fsmode::set_file_mode(file, mode & !0o111),
        None => fsmode::take_mode(file, &meta),
    }
    .map_err(failed)
}

/// Why the disk left a file as it is.
fn failed(err: io::Error) -> Left {
    match err.kind() {
        ErrorKind::StorageFull | ErrorKind::QuotaExceeded => Left::NoRoom,
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => Left::Denied,
        _ => Left::Failed {
            reason: err.to_string(),
        },
    }
}
