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
use std::path::Path;
use std::time::Duration;

use maxhq_protocol::files::{FilesWhy, MAX_DELETED_PATHS};
use maxhq_protocol::time::Timestamp;
use maxhq_transfer::beneath::{self, Dir, FileType};
use maxhq_transfer::folder_bytes;
use serde::{Deserialize, Serialize};
use tracing::warn;
use uuid::Uuid;

use super::place::{failed, missing, At, Found, Last, Place};
use super::No;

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

/// The name of the file that says where everything was.
const NOTE: &str = "note.json";

/// What one delete took.
#[derive(Debug, Serialize, Deserialize)]
struct Note {
    /// The checkout's top folder.
    root: String,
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

/// Moves what's at `paths` to the store in `data`, and gives what
/// [`undelete`] takes. When one of them can't go, none does.
pub(super) fn delete(place: &Place, data: &Path, paths: &[String]) -> Result<String, No> {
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
    // What's in a folder that goes too goes with it.
    all.sort_by(|one, other| one.parts().cmp(other.parts()));
    all.dedup_by(|later, kept| later.parts().starts_with(kept.parts()));

    let id = Uuid::now_v7().to_string();
    let store = data.join(DIR).join(&id);
    let kept = open_store(&store)?;
    let note = Note {
        root: place.path().to_string_lossy().into_owned(),
        paths: all.iter().map(At::text).collect(),
    };
    let noted = serde_json::to_vec(&note)
        .map_err(io::Error::from)
        .and_then(|note| {
            let mut file = kept.new_file(NOTE, false)?;
            file.write_all(&note)?;
            beneath::flush(&file)
        });
    if let Err(err) = noted {
        let _ = fs::remove_dir_all(&store);
        return Err(failed(&err));
    }
    let mut copied = 0;
    for (n, at) in all.iter().enumerate() {
        if let Err(no) = put_away(place, at, &kept, &n.to_string(), &mut copied) {
            for (n, at) in all.iter().enumerate().take(n) {
                if let Err(no) = put_back(place, at, &kept, &n.to_string()) {
                    warn!(
                        path = at.text(),
                        "a deleted file stays in {id}: {}", no.reason
                    );
                    return Err(No::new(
                        no.why,
                        format!("Some of it is deleted, and some couldn't be: {}", no.reason),
                    ));
                }
            }
            let _ = fs::remove_dir_all(&store);
            return Err(no);
        }
    }
    Ok(id)
}

/// The folder of one delete, which only you may look into.
fn open_store(store: &Path) -> Result<Dir, No> {
    let open = || -> io::Result<Dir> {
        let dir = Dir::create(store)?;
        dir.set_own_mode(0o700)?;
        Ok(dir)
    };
    open().map_err(|err| failed(&err))
}

fn put_away(place: &Place, at: &At, kept: &Dir, n: &str, copied: &mut u64) -> Result<(), No> {
    let Some((folder, name)) = at.split() else {
        return Err(missing(at));
    };
    let dir = place.folder(folder).map_err(|err| failed(&err))?;
    match dir.move_to(name.as_ref(), kept, n.as_ref()) {
        Err(err) if err.kind() == io::ErrorKind::CrossesDevices => {
            let done = copy(&dir, name.as_ref(), kept, n.as_ref(), copied, 0)
                .and_then(|()| remove_copied(&dir, name.as_ref(), kept, n.as_ref()));
            done.map_err(|err| match err.kind() {
                io::ErrorKind::FileTooLarge => No::new(
                    FilesWhy::TooLarge,
                    "This folder is on another disk than MaxHQ's data, and it's too large to keep \
                     a copy of. Delete it in the terminal.",
                ),
                _ => failed(&err),
            })
        }
        moved => moved.map_err(|err| failed(&err)),
    }
}

/// Copies `name` in `from` to `to` in `into`, links as links.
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
            for (name, _) in from.entries()? {
                copy(&from, &name, &into, &name, copied, depth + 1)?;
            }
            Ok(())
        }
        FileType::Symlink => into.symlink(from.read_link(name)?, to),
        FileType::RegularFile => {
            *copied += stat.size().unwrap_or(0);
            if *copied > MOST_COPIED {
                return Err(io::ErrorKind::FileTooLarge.into());
            }
            let mut old = from.read_regular(name)?;
            let mut new = into.new_file(to, stat.executable())?;
            io::copy(&mut old, &mut new).map(drop)
        }
        _ => Err(io::Error::other("it holds something that can't be copied")),
    }
}

/// Removes what [`copy`] copied, unless some of it isn't as the copy is.
fn remove_copied(from: &Dir, name: &OsStr, into: &Dir, to: &OsStr) -> io::Result<()> {
    if !same(from, name, into, to)? {
        return Err(io::Error::other("it changed as it was copied"));
    }
    match name.to_str() {
        Some(name) => from.remove_tree(name),
        None => Err(io::Error::other("its name isn't text")),
    }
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
fn put_back(place: &Place, at: &At, kept: &Dir, n: &str) -> Result<(), No> {
    let found = place.find(&at.text(), Last::Keep)?;
    if found.stat.is_some() {
        return Err(taken(&found.at));
    }
    let Some((folder, name)) = found.at.split() else {
        return Err(taken(&found.at));
    };
    let dir = folders(place, folder)?;
    match kept.move_to(n.as_ref(), &dir, name.as_ref()) {
        Err(err) if err.kind() == io::ErrorKind::CrossesDevices => {
            copy(kept, n.as_ref(), &dir, name.as_ref(), &mut 0, 0).map_err(|err| failed(&err))
        }
        moved => moved.map_err(|err| failed(&err)),
    }
}

/// Brings back what the delete `undo` names took.
pub(super) fn undelete(place: &Place, data: &Path, undo: &str) -> Result<(), No> {
    let gone = || No::new(FilesWhy::Missing, "That isn't kept anymore.");
    // Its name is one MaxHQ made, so it's no path.
    let id = Uuid::try_parse(undo).map_err(|_| gone())?.to_string();
    let store = data.join(DIR).join(id);
    let kept = Dir::open(&store).map_err(|_| gone())?;
    let note: Note = kept
        .read_regular(NOTE)
        .ok()
        .and_then(|file| serde_json::from_reader(io::BufReader::new(file)).ok())
        .ok_or_else(gone)?;
    if Path::new(&note.root) != place.path() {
        return Err(gone());
    }
    let mut stays: Vec<(String, No)> = Vec::new();
    for (n, path) in note.paths.iter().enumerate() {
        let n = n.to_string();
        // An earlier undo may have brought some of it back.
        if kept.found(&n).is_ok_and(|found| found.is_none()) {
            continue;
        }
        let back = place
            .find(path, Last::Keep)
            .and_then(|found| put_back(place, &found.at, &kept, &n));
        if let Err(no) = back {
            stays.push((path.clone(), no));
        }
    }
    let Some((path, no)) = stays.first() else {
        let _ = fs::remove_dir_all(&store);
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
    // Their names begin with when they were made.
    let mut kept: Vec<(Uuid, u64)> = (names.flatten())
        .filter_map(|entry| Uuid::try_parse(entry.file_name().to_str()?).ok())
        .filter_map(|id| {
            let (secs, nanos) = id.get_timestamp()?.to_unix();
            Some((id, secs * 1_000 + u64::from(nanos) / 1_000_000))
        })
        .collect();
    kept.sort_by_key(|(_, at)| std::cmp::Reverse(*at));
    let now = Timestamp::now().0;
    let mut held = 0;
    for (id, at) in kept {
        let age = Duration::from_millis(now.saturating_sub(at));
        let path = store.join(id.to_string());
        if age < KEEP {
            held += folder_bytes(&path).unwrap_or(0);
            if held <= MOST || age < FRESH {
                continue;
            }
        }
        if let Err(err) = fs::remove_dir_all(&path) {
            warn!(%err, "a deleted file stays longer");
        }
    }
}
