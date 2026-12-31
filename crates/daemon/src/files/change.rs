// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Makes folders, and renames, deletes and brings back files and folders.
//! Nothing here ever takes the place of something else. What you delete
//! moves to a store in MaxHQ's own data folder, whole and in one step, so an
//! undo works the same on every device. It goes for good after a week, or
//! sooner when there's a lot of it.

use std::ffi::OsStr;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use maxhq_os::fsmode;
use maxhq_protocol::files::{FilesWhy, MAX_DELETED_PATHS};
use maxhq_protocol::ids::FileDeleteId;
use maxhq_transfer::beneath::{self, Dir, FileType};
use maxhq_transfer::folder_bytes;
use serde::{Deserialize, Serialize};
use tracing::warn;
use uuid::Uuid;

use super::place::{failed, missing, At, Found, Last, Place};
use super::{still_at_it, No, Turn, SAME_IN};

/// The store's folder in the data folder.
pub(super) const DIR: &str = "deleted";

/// How long a deleted file is kept.
const KEEP: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// How much is kept. Past it the oldest go, but for what went in the last
/// [`FRESH`].
const MOST: u64 = 1024 * 1024 * 1024;

/// How long the last thing you deleted stays, however large it is.
pub(super) const FRESH: Duration = Duration::from_secs(60 * 60);

/// The most bytes that are copied to a store on another disk.
const MOST_COPIED: u64 = 256 * 1024 * 1024;

/// How deep a copied folder may go.
const DEEPEST: usize = 64;

/// How deep a folder is opened up before it's removed.
const OPENED: usize = 128;

/// The name of the file that says where everything was.
const NOTE: &str = "note.json";

/// What one delete took.
#[derive(Debug, Serialize, Deserialize)]
struct Note {
    /// The checkout's top folder.
    root: String,
    /// What was asked for, which tells another delete with the same name.
    asked: Vec<String>,
    /// Where each thing was. It's kept under its number here.
    paths: Vec<String>,
}

/// Makes the folder at `path` and the ones it's in.
pub(super) fn make_folder(place: &Place, path: &str) -> Result<(), No> {
    let Found { at, stat } = place.find(path, Last::Follow)?;
    if stat.is_some() || at.parts().is_empty() {
        return Err(taken(&at));
    }
    folders(place, at.parts()).map(drop)
}

/// Opens the folder at `parts`, and makes what's missing on the way.
fn folders(place: &Place, parts: &[String]) -> Result<Dir, No> {
    let mut dir = place.folder(&[]).map_err(|err| failed(&err))?;
    for name in parts {
        match dir.new_dir(name) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
            Err(err) => return Err(failed(&err)),
        }
        // A link or a file in its place doesn't open.
        dir = dir.subdir(name.as_ref()).map_err(|err| failed(&err))?;
    }
    Ok(dir)
}

/// Renames or moves what's at `from`. A link moves as itself.
pub(super) fn rename(place: &Place, from: &str, to: &str) -> Result<(), No> {
    let from = place.find(from, Last::Keep)?;
    let to = place.find(to, Last::Keep)?;
    let (Some((old_folder, old)), Some((new_folder, new))) = (from.at.split(), to.at.split())
    else {
        return Err(No::new(FilesWhy::Invalid, "The top folder stays."));
    };
    if from.stat.is_none() {
        return Err(missing(&from.at));
    }
    let open = |folder: &[String]| place.folder(folder).map_err(|_| missing(&At::of(folder)));
    let source = open(old_folder)?;
    if to.stat.is_some() {
        // On a disk that takes both as one name, only the capitals change.
        let same = old_folder == new_folder
            && old != new
            && source.same_entry(old, new).map_err(|err| failed(&err))?
            && old.to_lowercase() == new.to_lowercase();
        if !same {
            return Err(taken(&to.at));
        }
        return source.rename(old, new).map_err(|err| failed(&err));
    }
    if to.at.parts().starts_with(from.at.parts()) {
        return Err(No::new(
            FilesWhy::Invalid,
            "A folder can't move into itself.",
        ));
    }
    source
        .move_to(old.as_ref(), &open(new_folder)?, new.as_ref())
        .map_err(|err| failed(&err))
}

/// Moves what's at `paths` to the store in `data`, where `undo` names it for
/// [`undelete`]. When one of them can't go, none does. Asked again with the
/// same `undo`, it goes on where the first one stopped.
pub(super) fn delete(
    place: &Place,
    data: &Path,
    paths: &[String],
    undo: FileDeleteId,
) -> Result<(), No> {
    let store = store_of(data, undo);
    let _turn = Turn::take(store.clone(), SAME_IN).ok_or_else(still_at_it)?;
    let (kept, all) = match Dir::open(&store).ok().and_then(noted) {
        Some((kept, note)) => {
            if Path::new(&note.root) != place.path() || note.asked != paths {
                return Err(No::new(FilesWhy::Invalid, "That names another delete."));
            }
            let all = note.paths.iter().enumerate();
            let all = all.map(|(n, path)| Ok((n, place.find(path, Last::Keep)?.at)));
            (kept, all.collect::<Result<Vec<_>, No>>()?)
        }
        None => {
            let all = to_delete(place, paths)?;
            let kept = open_store(&store).map_err(|err| failed(&err))?;
            if let Err(err) = note_down(&kept, place, paths, &all) {
                let _ = let_go(&store);
                return Err(failed(&err));
            }
            (kept, all.into_iter().enumerate().collect())
        }
    };
    let mut copied = 0;
    for (n, at) in &all {
        let Err(no) = put_away(place, at, &kept, &n.to_string(), undo, &mut copied) else {
            continue;
        };
        // What's in the store goes back first, since it's nowhere else.
        for (n, at) in &all {
            let n = n.to_string();
            if !has(&kept, &n) {
                continue;
            }
            if let Err(no) = put_back(place, at, &kept, &n, undo) {
                warn!(
                    path = at.text(),
                    "a deleted file stays in {undo}: {}", no.reason
                );
                return Err(No::new(
                    no.why,
                    format!("Some of it is deleted, and some couldn't be: {}", no.reason),
                ));
            }
        }
        let _ = let_go(&store);
        return Err(no);
    }
    Ok(())
}

/// Where `paths` lead, without what's in a folder that goes too, since that
/// goes with it.
fn to_delete(place: &Place, paths: &[String]) -> Result<Vec<At>, No> {
    if paths.is_empty() || paths.len() > MAX_DELETED_PATHS {
        return Err(No::new(
            FilesWhy::Invalid,
            format!("Delete 1 to {MAX_DELETED_PATHS} things at once."),
        ));
    }
    let mut all = Vec::with_capacity(paths.len());
    for path in paths {
        let Found { at, stat } = place.find(path, Last::Keep)?;
        if at.parts().is_empty() {
            return Err(No::new(FilesWhy::Invalid, "The top folder stays."));
        }
        if stat.is_none() {
            return Err(missing(&at));
        }
        all.push(at);
    }
    all.sort_by(|one, other| one.parts().cmp(other.parts()));
    all.dedup_by(|later, kept| later.parts().starts_with(kept.parts()));
    Ok(all)
}

/// Where the delete that `undo` names is kept.
fn store_of(data: &Path, undo: FileDeleteId) -> PathBuf {
    data.join(DIR).join(undo.to_string())
}

/// A store with its note, or none when it has no whole one.
fn noted(kept: Dir) -> Option<(Dir, Note)> {
    let file = kept.read_regular(NOTE).ok()?;
    let note = serde_json::from_reader(io::BufReader::new(file)).ok()?;
    Some((kept, note))
}

fn note_down(kept: &Dir, place: &Place, asked: &[String], all: &[At]) -> io::Result<()> {
    let note = Note {
        root: place.path().to_string_lossy().into_owned(),
        asked: asked.to_vec(),
        paths: all.iter().map(At::text).collect(),
    };
    // One that was stopped as it noted this took nothing yet.
    kept.remove_file(NOTE)?;
    let mut file = kept.new_file(NOTE, false)?;
    file.write_all(&serde_json::to_vec(&note)?)?;
    beneath::flush(&file)
}

/// Whether the store holds something under `n`. One that can't tell counts as
/// holding it, so it's never let go with something in it.
fn has(kept: &Dir, n: &str) -> bool {
    !matches!(kept.found(n), Ok(None))
}

/// Removes a store, or anything else at `path` that's kept elsewhere or not
/// needed anymore. A folder in it may be one that nothing goes from, as Go
/// leaves its module cache.
fn let_go(path: &Path) -> io::Result<()> {
    if let Ok(dir) = Dir::open(path) {
        open_up(&dir, 0);
    }
    maxhq_transfer::remove_tree(path)
}

/// Lets files go from every folder in `dir`.
fn open_up(dir: &Dir, depth: usize) {
    let _ = dir.set_own_mode(0o700);
    for (name, kind) in dir.entries().unwrap_or_default() {
        let folder = kind.is_none_or(|kind| kind.is_dir());
        if folder
            && depth < OPENED
            && let Ok(inner) = dir.subdir(&name)
        {
            open_up(&inner, depth + 1);
        }
    }
}

/// A name for something on its way, beside `name`'s place. It says so to
/// whatever lists the folder.
fn passing(undo: FileDeleteId, n: &str, end: &str) -> String {
    let id = undo.to_string().replace('-', "");
    format!(".maxhq-{}-{n}.{end}", &id[id.len() - 12..])
}

/// The folder of one delete, which only you may look into.
fn open_store(store: &Path) -> io::Result<Dir> {
    let dir = Dir::create(store)?;
    dir.set_own_mode(0o700)?;
    Ok(dir)
}

/// Moves what's at `at` to the store under `n`. It's always whole in one of
/// the two, and stays in the checkout when this fails.
fn put_away(
    place: &Place,
    at: &At,
    kept: &Dir,
    n: &str,
    undo: FileDeleteId,
    copied: &mut u64,
) -> Result<(), No> {
    // An earlier ask got this far.
    if has(kept, n) {
        return Ok(());
    }
    let (folder, name) = at.split().ok_or_else(|| missing(at))?;
    let dir = place.folder(folder).map_err(|err| failed(&err))?;
    match shift(&dir, name.as_ref(), kept, n.as_ref()) {
        Err(err) if err.kind() == io::ErrorKind::CrossesDevices => {}
        moved => return moved.map_err(|err| failed(&err)),
    }
    let part = format!("{n}.part");
    let done = remove(kept, &part)
        .and_then(|()| copy(&dir, name.as_ref(), kept, part.as_ref(), copied, 0))
        // Under its own name it's whole.
        .and_then(|()| kept.move_new(&part, n))
        .and_then(|()| kept.sync())
        .and_then(|()| {
            #[cfg(test)]
            tests::meanwhile();
            take_out(&dir, name, kept, n, &passing(undo, n, "old"))
        });
    if done.is_err() {
        let _ = remove(kept, n);
    }
    done.map_err(|err| match err.kind() {
        io::ErrorKind::FileTooLarge => No::new(
            FilesWhy::TooLarge,
            "This folder is on another disk than MaxHQ's data, and it's too large to keep a copy \
             of. Delete it in the terminal.",
        ),
        _ => failed(&err),
    })
}

/// Moves `name` in `from` to `to` in `into`, which fails on another disk.
fn shift(from: &Dir, name: &OsStr, into: &Dir, to: &OsStr) -> io::Result<()> {
    #[cfg(test)]
    if tests::elsewhere() {
        return Err(io::ErrorKind::CrossesDevices.into());
    }
    from.move_to(name, into, to)
}

/// Copies `name` in `from` to `to` in `into`, links as links, and each file
/// and folder with its mode. It's on the disk for good when this is done.
fn copy(
    from: &Dir,
    name: &OsStr,
    into: &Dir,
    to: &OsStr,
    copied: &mut u64,
    depth: usize,
) -> io::Result<()> {
    let stat = from.stat(name)?;
    match stat.kind() {
        FileType::Directory if depth < DEEPEST => {
            into.new_dir(to)?;
            let (from, into) = (from.subdir(name)?, into.subdir(to)?);
            let mut names = from.raw_names()?;
            // A Mac drops `._a` as it makes `a`, so those come after.
            names.sort_by_key(|name| is_companion(name));
            for name in names {
                copy(&from, &name, &into, &name, copied, depth + 1)?;
            }
            into.sync()?;
            // Last, as nothing goes in a folder that's read-only.
            stat.mode().map_or(Ok(()), |mode| into.set_own_mode(mode))
        }
        FileType::Symlink => into.symlink(from.read_link(name)?, to),
        FileType::RegularFile => {
            *copied += stat.size().unwrap_or(0);
            if *copied > MOST_COPIED {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            let mut old = from.read_regular(name)?;
            let mut new = match into.new_file(to, stat.executable()) {
                // On a disk that can't keep a Mac's extra facts of `a`, the
                // system made `._a` as `a` went in. What was kept is right.
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists && is_companion(to) => {
                    into.remove_file(to)?;
                    into.new_file(to, false)?
                }
                made => made?,
            };
            // First, so nobody reads in it who may not.
            fsmode::take_mode(&new, &old.metadata()?)?;
            io::copy(&mut old, &mut new)?;
            beneath::flush(&new)
        }
        _ => Err(io::Error::other("it holds something that can't be copied")),
    }
}

/// Whether a file with this name holds a Mac's extra facts of another one.
fn is_companion(name: &OsStr) -> bool {
    name.to_str().is_some_and(|name| name.starts_with("._"))
}

/// Takes `name` out of `dir`, whose copy is `n` in `kept`. It goes aside in
/// one step first, so nobody adds to it anymore, and is looked at then. This
/// only fails with all of it still in `dir`.
fn take_out(dir: &Dir, name: &str, kept: &Dir, n: &str, aside: &str) -> io::Result<()> {
    dir.move_new(name, aside)?;
    let same = same(dir, aside.as_ref(), kept, n.as_ref());
    if !matches!(same, Ok(true)) {
        let back = dir.move_new(aside, name);
        let changed = "it changed as it was copied";
        return Err(match (same, back) {
            (_, Err(_)) => io::Error::other(format!("{changed}, and it's called {aside} now")),
            (Err(err), _) => err,
            _ => io::Error::other(changed),
        });
    }
    if let Err(err) = remove(dir, aside) {
        // The store has all of it.
        warn!(%err, "part of a deleted folder stays as {aside}");
    }
    Ok(())
}

/// Removes `name` in `dir` and all that's in it. A missing one is fine.
fn remove(dir: &Dir, name: &str) -> io::Result<()> {
    if let Ok(inner) = dir.subdir(name.as_ref()) {
        open_up(&inner, 0);
    }
    dir.remove_tree(name)
}

/// Whether two trees hold the same.
fn same(one: &Dir, name: &OsStr, other: &Dir, to: &OsStr) -> io::Result<bool> {
    let (a, b) = (one.stat(name)?, other.stat(to)?);
    if a.kind() != b.kind() {
        return Ok(false);
    }
    match a.kind() {
        FileType::Directory => {
            let (one, other) = (one.subdir(name)?, other.subdir(to)?);
            let (names, others) = (one.raw_names()?, other.raw_names()?);
            if names.len() != others.len() {
                return Ok(false);
            }
            for name in names {
                if other.found(&name)?.is_none() || !same(&one, &name, &other, &name)? {
                    return Ok(false);
                }
            }
            Ok(true)
        }
        FileType::Symlink => Ok(one.read_link(name)? == other.read_link(to)?),
        _ => {
            let read = |dir: &Dir, name: &OsStr| {
                let mut hash = ring::digest::Context::new(&ring::digest::SHA256);
                let mut file = dir.read_regular(name)?;
                let mut buffer = vec![0; 64 * 1024];
                loop {
                    match io::Read::read(&mut file, &mut buffer)? {
                        0 => return Ok::<_, io::Error>(hash.finish()),
                        n => hash.update(&buffer[..n]),
                    }
                }
            };
            Ok(a.size() == b.size() && read(one, name)?.as_ref() == read(other, to)?.as_ref())
        }
    }
}

/// Moves `n` in the store back to `at`, unless something is there now.
fn put_back(place: &Place, at: &At, kept: &Dir, n: &str, undo: FileDeleteId) -> Result<(), No> {
    let found = place.find(&at.text(), Last::Keep)?;
    if found.stat.is_some() {
        return Err(taken(&found.at));
    }
    let Some((folder, name)) = found.at.split() else {
        return Err(taken(&found.at));
    };
    let dir = folders(place, folder)?;
    match shift(kept, n.as_ref(), &dir, name.as_ref()) {
        Err(err) if err.kind() == io::ErrorKind::CrossesDevices => {}
        moved => return moved.map_err(|err| failed(&err)),
    }
    // It gets its name once it's whole.
    let part = passing(undo, n, "part");
    let done = remove(&dir, &part)
        .and_then(|()| copy(kept, n.as_ref(), &dir, part.as_ref(), &mut 0, 0))
        .and_then(|()| dir.move_new(&part, name));
    if let Err(err) = done {
        let _ = remove(&dir, &part);
        return Err(failed(&err));
    }
    // So the next undo doesn't bring it back again.
    let _ = remove(kept, n);
    Ok(())
}

/// Brings back what the delete `undo` names took.
pub(super) fn undelete(place: &Place, data: &Path, undo: FileDeleteId) -> Result<(), No> {
    let gone = || No::new(FilesWhy::Missing, "That isn't kept anymore.");
    let store = store_of(data, undo);
    let _turn = Turn::take(store.clone(), SAME_IN).ok_or_else(still_at_it)?;
    let (kept, note) = Dir::open(&store).ok().and_then(noted).ok_or_else(gone)?;
    if Path::new(&note.root) != place.path() {
        return Err(gone());
    }
    let mut stays: Vec<(String, No)> = Vec::new();
    for (n, path) in note.paths.iter().enumerate() {
        let n = n.to_string();
        // An earlier undo may have brought some of it back.
        if !has(&kept, &n) {
            continue;
        }
        let back = place
            .find(path, Last::Keep)
            .and_then(|found| put_back(place, &found.at, &kept, &n, undo));
        if let Err(no) = back {
            stays.push((path.clone(), no));
        }
    }
    let Some((path, no)) = stays.first() else {
        let _ = let_go(&store);
        return Ok(());
    };
    let more = match stays.len() - 1 {
        0 => String::new(),
        more => format!(" So do {more} more."),
    };
    Err(No::new(
        no.why,
        format!("{path} stays deleted: {}{more}", no.reason),
    ))
}

fn taken(at: &At) -> No {
    No::new(
        FilesWhy::Exists,
        format!("There's something called {} already.", at.text()),
    )
}

/// Lets go of what's been in the store in `data` too long, and of the oldest
/// when there's too much. It looks at every file in it, so it runs on its
/// own.
pub(super) fn prune(data: &Path) {
    let store = data.join(DIR);
    let Ok(names) = fs::read_dir(&store) else {
        return;
    };
    let mut kept: Vec<(PathBuf, SystemTime)> = (names.flatten())
        .filter(|entry| {
            let name = entry.file_name();
            name.to_str()
                .is_some_and(|name| Uuid::try_parse(name).is_ok())
        })
        .filter_map(|entry| {
            // The note went in as it was made.
            let path = entry.path();
            let made = fs::symlink_metadata(path.join(NOTE)).or_else(|_| entry.metadata());
            Some((path, made.ok()?.modified().ok()?))
        })
        .collect();
    kept.sort_by_key(|(_, at)| std::cmp::Reverse(*at));
    let now = SystemTime::now();
    let mut held = 0;
    for (path, at) in kept {
        let age = now.duration_since(at).unwrap_or_default();
        if age < KEEP {
            held += folder_bytes(&path).unwrap_or(0);
            if held <= MOST || age < FRESH {
                continue;
            }
        }
        if let Err(err) = let_go(&path) {
            warn!(%err, "a deleted file stays longer");
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::cell::{Cell, RefCell};

    use super::*;

    thread_local! {
        static ELSEWHERE: Cell<bool> = const { Cell::new(false) };
        static MEANWHILE: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
    }

    /// A Mac makes such a file by itself on a disk that can't keep what's in
    /// it with the file it's for.
    #[test]
    fn a_companion_file_thats_there_already_gets_what_was_kept() {
        let temp = crate::testing::TempDir::new();
        let dir = |name: &str| Dir::create(&temp.path().join(name)).unwrap();
        let (kept, back) = (dir("kept"), dir("back"));
        for (folder, text) in [("kept", "kept"), ("back", "made by itself")] {
            fs::write(temp.path().join(folder).join("._a"), text).unwrap();
            fs::write(temp.path().join(folder).join("a"), text).unwrap();
        }
        let copied = |name: &str| {
            let name = OsStr::new(name);
            copy(&kept, name, &back, name, &mut 0, 0)
        };
        copied("._a").unwrap();
        assert_eq!(fs::read(temp.path().join("back/._a")).unwrap(), b"kept");
        // Any other file that's there is someone's.
        let err = copied("a").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
    }

    /// Has this thread's store be on another disk while `run` runs. The first
    /// thing copied there goes from the checkout right after `meanwhile`.
    #[cfg(unix)]
    pub(in crate::files) fn on_another_disk<T>(
        meanwhile: impl FnOnce() + 'static,
        run: impl FnOnce() -> T,
    ) -> T {
        ELSEWHERE.set(true);
        MEANWHILE.set(Some(Box::new(meanwhile)));
        let ran = run();
        ELSEWHERE.set(false);
        ran
    }

    pub(super) fn elsewhere() -> bool {
        ELSEWHERE.get()
    }

    pub(super) fn meanwhile() {
        if let Some(act) = MEANWHILE.take() {
            act();
        }
    }
}
