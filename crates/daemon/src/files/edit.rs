// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Reading a file for the editor and writing its changes. A read is of one
//! moment, however many parts it goes out in. A write lands only on the
//! version it started from: `saves::put` writes the new file beside the old
//! one, has the two change places in one step, and looks at what came out.
//! If an agent wrote the file in that instant, its version goes back.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use maxhq_core::secret_names;
use maxhq_protocol::files::{
    FileFacts, FilePart, FileSide, FilesWhy, LineEdit, MAX_EDITED_FILE, MAX_FILE_PART,
};
use maxhq_protocol::rewind::RewindLeftWhy as Left;
use maxhq_protocol::time::Timestamp;
use maxhq_transfer::beneath::{FileType, Stamp, Stat};

use super::place::{failed, missing, At, Found, Last, Place};
use super::text::{self, Text};
use super::{hash, No};
use crate::checkout::{self, os, Contents, Why};
use crate::saves;

/// How long a file of several parts stays in memory for the rest of them.
pub(super) const KEEP_PARTS: Duration = Duration::from_secs(10);

/// What to read of which file.
pub(super) struct Part<'a> {
    pub(super) path: &'a str,
    pub(super) side: FileSide,
    pub(super) from: u32,
    pub(super) version: Option<&'a str>,
    /// Whether you said to show one that looks like it holds a secret.
    pub(super) secret: bool,
    /// Whether a repository's own git settings wait for your yes.
    pub(super) asks: bool,
}

/// A file as it was at one moment.
struct Whole {
    facts: FileFacts,
    text: String,
}

/// The last file of several parts, so its other parts are of the same moment
/// and cost no second read.
struct Kept {
    root: PathBuf,
    at: At,
    stamp: Stamp,
    whole: Arc<Whole>,
    until: Instant,
}

static KEPT: Mutex<Option<Kept>> = Mutex::new(None);

fn kept() -> MutexGuard<'static, Option<Kept>> {
    KEPT.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Lets go of a file whose other parts nobody asked for.
pub(super) fn forget_parts() {
    let mut kept = kept();
    if kept.as_ref().is_some_and(|it| it.until <= Instant::now()) {
        *kept = None;
    }
}

/// Part of a file's text. Its first says which version the others have to be.
pub(super) fn read(place: &Place, part: &Part<'_>) -> Result<FilePart, No> {
    let from = part.from as usize;
    if !from.is_multiple_of(MAX_FILE_PART) {
        return Err(No::new(FilesWhy::Invalid, "A part doesn't start there."));
    }
    let whole = match part.side {
        FileSide::Disk => on_disk(place, part)?,
        FileSide::Committed => super::marks::committed(place, part.path, part.secret, part.asks)
            .map(|(facts, text)| Arc::new(Whole { facts, text }))?,
    };
    if part
        .version
        .is_some_and(|version| version != whole.facts.version)
    {
        return Err(changed(&whole.facts.path));
    }
    let text = &whole.text;
    if from > text.len() {
        return Err(No::new(FilesWhy::Invalid, "The file is shorter than that."));
    }
    let end = (from + MAX_FILE_PART).min(text.len());
    // A character over the edge belongs to the part it starts in.
    let cut = |at: usize| (at..=text.len()).find(|&at| text.is_char_boundary(at));
    let (start, stop) = (cut(from).unwrap_or(end), cut(end).unwrap_or(text.len()));
    Ok(FilePart {
        facts: whole.facts.clone(),
        text: text[start..stop].to_owned(),
        next: (end < text.len()).then(|| size(end)),
        total: size(text.len()),
    })
}

fn on_disk(place: &Place, part: &Part<'_>) -> Result<Arc<Whole>, No> {
    let Found { at, stat } = place.find(part.path, Last::Follow)?;
    let stat = plain_file(&at, stat)?;
    let secret = named_secret(part.path, &at);
    if secret && !part.secret {
        return Err(holds_secret(&at));
    }
    if part.version.is_some()
        && let Some(kept) = &*kept()
        && kept.root == place.path()
        && kept.at == at
        && kept.stamp == stat.stamp()
        && (part.secret || !kept.whole.facts.secret)
    {
        return Ok(Arc::clone(&kept.whole));
    }
    let contents = contents(place, &at)?;
    let secret = secret || secret_names::is_private_key(&contents.bytes);
    if secret && !part.secret {
        return Err(holds_secret(&at));
    }
    let text = text::read(&contents.bytes).ok_or_else(text::not_text)?;
    let (modified, locked) = (contents.stamp.modified, locked(&stat));
    let (facts, text) = facts(&at, &contents.bytes, modified, locked, text, secret);
    let whole = Arc::new(Whole { facts, text });
    if whole.text.len() > MAX_FILE_PART {
        *kept() = Some(Kept {
            root: place.path().to_owned(),
            at,
            stamp: contents.stamp,
            whole: Arc::clone(&whole),
            until: Instant::now() + KEEP_PARTS,
        });
    }
    Ok(whole)
}

/// Changes lines of the file at `path`, or makes it when `base` is none.
pub(super) fn write(
    place: &Place,
    path: &str,
    base: Option<&str>,
    edits: &[LineEdit],
) -> Result<FileFacts, No> {
    let Found { at, stat } = place.find(path, Last::Follow)?;
    let rel = at.rel().ok_or_else(|| not_a_file(&at))?;
    // Two of your windows may save at once. An agent doesn't wait here, and
    // what it writes is found out.
    let _turn = Turn::take(place.path().join(at.text()));
    let was = match (base, stat) {
        (None, None) => None,
        (None, Some(_)) => {
            return Err(No::new(
                FilesWhy::Exists,
                format!("{} is there already.", at.text()),
            ))
        }
        (Some(_), None) => return Err(changed(&at.text())),
        (Some(base), stat) => {
            let stat = plain_file(&at, stat)?;
            if locked(&stat) {
                return Err(No::new(
                    FilesWhy::Denied,
                    format!(
                        "This device's file rights don't let you write {}.",
                        at.text()
                    ),
                ));
            }
            let was = contents(place, &at)?;
            if hash(&was.bytes) != base {
                return Err(changed(&at.text()));
            }
            Some(was)
        }
    };
    let old = was.as_ref().map_or(&[][..], |was| &was.bytes);
    let new = text::edited(old, edits)?;
    if was.is_none() || new != old {
        saves::put(place.path(), &rel, was.as_ref(), &new).map_err(|why| not_put(&at, why))?;
    }
    let (folders, name) = at.split().ok_or_else(|| not_a_file(&at))?;
    let stat = place
        .folder(folders)
        .and_then(|dir| dir.stat(name))
        .map_err(|err| failed(&err))?;
    let text = text::read(&new).ok_or_else(text::not_text)?;
    let secret = named_secret(path, &at) || secret_names::is_private_key(&new);
    // An agent may have written it again since, which the next watch tells.
    let modified = stat.stamp().modified;
    Ok(facts(&at, &new, modified, locked(&stat), text, secret).0)
}

/// The version of the file at `at` now, and what it looked like, or none when
/// there's no plain file.
pub(super) fn version(place: &Place, at: &At) -> Result<Option<(Stamp, String)>, No> {
    match contents(place, at) {
        Ok(contents) => Ok(Some((contents.stamp, hash(&contents.bytes)))),
        Err(no) if matches!(no.why, FilesWhy::Missing | FilesWhy::NotAFile) => Ok(None),
        Err(no) => Err(no),
    }
}

/// The file at `at`, whole.
fn contents(place: &Place, at: &At) -> Result<Contents, No> {
    let (folders, name) = at.split().ok_or_else(|| not_a_file(at))?;
    let dir = place.folder(folders).map_err(|err| failed(&err))?;
    match checkout::read_at(&dir, &os(name.as_bytes()), MAX_EDITED_FILE as u64) {
        Ok(Some(contents)) if contents.kind != checkout::Kind::Link => Ok(contents),
        // It was a file a moment ago.
        Ok(Some(_)) => Err(changed(&at.text())),
        Ok(None) => Err(missing(at)),
        Err(Why::TooLarge) => Err(text::too_large()),
        Err(Why::Changing) => Err(No::new(
            FilesWhy::Changed,
            format!("{} keeps changing. Try again in a moment.", at.text()),
        )),
        Err(_) => Err(No::new(
            FilesWhy::Denied,
            format!(
                "This device's file rights don't let you read {}.",
                at.text()
            ),
        )),
    }
}

/// What the app hears of a file that holds `bytes`, last changed at `modified`
/// in nanoseconds since 1970, and its text.
pub(super) fn facts(
    at: &At,
    bytes: &[u8],
    modified: i64,
    read_only: bool,
    text: Text,
    secret: bool,
) -> (FileFacts, String) {
    let facts = FileFacts {
        path: at.text(),
        version: hash(bytes),
        bytes: size(bytes.len()),
        changed_at: Timestamp(u64::try_from(modified / 1_000_000).unwrap_or(0)),
        lines: text.lines,
        encoding: text.encoding,
        endings: text.endings,
        read_only,
        secret,
    };
    (facts, text.text)
}

/// Whether the file's rights keep this user from writing it: it's marked
/// read-only, or another user's, which a new file in its place wouldn't be.
fn locked(stat: &Stat) -> bool {
    stat.read_only() || stat.owner().is_some_and(|owner| owner != me())
}

#[cfg(unix)]
fn me() -> u32 {
    rustix::process::geteuid().as_raw()
}

#[cfg(not(unix))]
fn me() -> u32 {
    0
}

/// Whether the name you asked for or the file's own looks like it holds a
/// secret.
pub(super) fn named_secret(path: &str, at: &At) -> bool {
    secret_names::looks_secret(path) || secret_names::looks_secret(&at.text())
}

fn plain_file(at: &At, stat: Option<Stat>) -> Result<Stat, No> {
    match stat {
        Some(stat) if stat.kind() == FileType::RegularFile => Ok(stat),
        Some(_) => Err(not_a_file(at)),
        None if at.parts().is_empty() => Err(not_a_file(at)),
        None => Err(missing(at)),
    }
}

/// Bytes as a count on the wire. Every text here is far below its limit.
fn size(bytes: usize) -> u32 {
    u32::try_from(bytes).unwrap_or(u32::MAX)
}

fn not_a_file(at: &At) -> No {
    No::new(FilesWhy::NotAFile, format!("{} isn't a file.", at.text()))
}

pub(super) fn holds_secret(at: &At) -> No {
    No::new(
        FilesWhy::Secret,
        format!("{} looks like it holds a secret.", at.text()),
    )
}

fn changed(path: &str) -> No {
    No::new(FilesWhy::Changed, format!("{path} changed on disk."))
}

/// Why a file stays as it was.
fn not_put(at: &At, why: Left) -> No {
    let path = at.text();
    match why {
        Left::Changed => changed(&path),
        // Someone wrote it more than once in that instant.
        Left::Kept { name } => No::new(
            FilesWhy::Failed,
            format!(
                "{path} changed as you saved it, more than once. An earlier version of it is \
                 beside it, in {name}."
            ),
        ),
        Left::NoRoom => No::new(FilesWhy::NoSpace, "The disk is full."),
        Left::Denied => No::new(
            FilesWhy::Denied,
            format!("This device's file rights don't let you write {path}."),
        ),
        Left::Blocked => No::new(
            FilesWhy::NotAFile,
            format!("Something else is in the place of {path}."),
        ),
        Left::Repository => super::place::outside(),
        Left::Failed { reason } => No::new(FilesWhy::Failed, format!("It wasn't saved: {reason}")),
        _ => No::new(FilesWhy::Failed, "It wasn't saved."),
    }
}

/// A file's turn to be written, one at a time for each file.
struct Turn(PathBuf);

static WRITING: LazyLock<(Mutex<HashSet<PathBuf>>, Condvar)> = LazyLock::new(Default::default);

impl Turn {
    fn take(path: PathBuf) -> Self {
        let (writing, freed) = &*WRITING;
        let held = writing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut held = freed
            .wait_while(held, |held| held.contains(&path))
            .unwrap_or_else(PoisonError::into_inner);
        held.insert(path.clone());
        Self(path)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        let (writing, freed) = &*WRITING;
        let mut held = writing.lock().unwrap_or_else(PoisonError::into_inner);
        held.remove(&self.0);
        freed.notify_all();
    }
}
