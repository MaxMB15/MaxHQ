// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Waits until something isn't as an open editor has it. It looks at the
//! folders and files the editor shows a few times a second, which costs one
//! `stat` for each and nothing for the rest of the checkout, works on every
//! disk and in every container, and ends with the editor. Only one whose
//! stamp moved is read again, so a file that was touched but holds the same
//! says nothing.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use maxhq_protocol::files::{
    ChangedOnDisk, FilesAnswer, FilesWhy, HeldFile, HeldFolder, MAX_WATCHED, WATCH_WAIT_SECS,
};
use maxhq_protocol::ids::FileWatchId;
use maxhq_transfer::beneath::Stamp;
use tokio::sync::Notify;

use super::place::{Found, Last, Place};
use super::{edit, list, marks, No, BUSY};
use crate::ignores::IGNORES;

/// How often it looks while something changed lately, and once nothing did
/// for [`LATELY`].
const OFTEN: Duration = Duration::from_millis(200);
const SELDOM: Duration = Duration::from_millis(500);
const LATELY: Duration = Duration::from_secs(60);

/// How long after a change it waits for the ones that come with it.
const GATHER: Duration = Duration::from_millis(50);

/// A disk's clock can stand still this long, so a file that changed within it
/// may change again and look the same.
const TICK: i64 = 50_000_000;

/// The asks that wait now, so a newer one can end the one before.
static WAITING: Mutex<Option<HashMap<FileWatchId, Arc<Notify>>>> = Mutex::new(None);

fn waiting() -> MutexGuard<'static, Option<HashMap<FileWatchId, Arc<Notify>>>> {
    WAITING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// What an ask says the editor has.
pub(super) struct Held {
    pub(super) folders: Vec<HeldFolder>,
    pub(super) files: Vec<HeldFile>,
    pub(super) marks: Option<String>,
}

/// An ask's place among the ones that wait.
struct Turn {
    watch: FileWatchId,
    ended: Arc<Notify>,
}

impl Turn {
    fn take(watch: FileWatchId) -> Self {
        let ended = Arc::new(Notify::new());
        let before = waiting()
            .get_or_insert_default()
            .insert(watch, Arc::clone(&ended));
        if let Some(before) = before {
            before.notify_one();
        }
        Self { watch, ended }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        if let Some(all) = &mut *waiting()
            && let Some(now) = all.get(&self.watch)
            && Arc::ptr_eq(now, &self.ended)
        {
            all.remove(&self.watch);
        }
    }
}

/// Answers a watch once something differs from what `held` says, or with
/// nothing when its time is up or a newer one came.
pub(super) async fn wait(
    at: (PathBuf, Option<String>),
    watch: FileWatchId,
    held: Held,
) -> Result<FilesAnswer, No> {
    if held.folders.len() > MAX_WATCHED || held.files.len() > MAX_WATCHED {
        return Err(No::new(
            FilesWhy::Invalid,
            format!("Watch at most {MAX_WATCHED} folders and files."),
        ));
    }
    let turn = Turn::take(watch);
    if held.folders.is_empty() && held.files.is_empty() {
        return Ok(changed(Vec::new(), Vec::new(), false));
    }
    let until = Instant::now() + Duration::from_secs(u64::from(WATCH_WAIT_SECS));
    let mut looks = Looks::new(at, held);
    loop {
        let (back, found) = look(looks).await?;
        looks = back;
        if let Some(mut answer) = found {
            // What comes with it goes in the same answer.
            tokio::time::sleep(GATHER).await;
            let (_, again) = look(looks).await?;
            answer = again.unwrap_or(answer);
            return Ok(answer);
        }
        let now = Instant::now();
        if now >= until {
            return Ok(changed(Vec::new(), Vec::new(), false));
        }
        let pause = looks.pause().min(until - now);
        tokio::select! {
            () = turn.ended.notified() => return Ok(changed(Vec::new(), Vec::new(), false)),
            () = tokio::time::sleep(pause) => {}
        }
    }
}

fn changed(folders: Vec<String>, files: Vec<ChangedOnDisk>, marks: bool) -> FilesAnswer {
    FilesAnswer::Changed {
        folders,
        files,
        marks,
    }
}

/// One look, off the async threads. A disk that hangs keeps its thread, and
/// the watch ends with it.
async fn look(mut looks: Looks) -> Result<(Looks, Option<FilesAnswer>), No> {
    let look = tokio::task::spawn_blocking(move || {
        let found = looks.look();
        (looks, found)
    });
    match tokio::time::timeout(super::ANSWER_IN, look).await {
        Ok(Ok((looks, found))) => Ok((looks, found?)),
        Ok(Err(_)) | Err(_) => Err(No::new(FilesWhy::Unreachable, BUSY)),
    }
}

/// What a folder looked like when it was listed: itself and the ignore
/// patterns in it. None for one that isn't there.
type FolderLook = Option<(Stamp, Option<Stamp>)>;

/// What was last seen of everything an editor shows.
struct Looks {
    /// The folder it's about and the top one it has to be in.
    at: (PathBuf, Option<String>),
    /// The files, once the first look opened them.
    place: Option<Place>,
    held: Held,
    /// By place in `held`, what each looked like when it was the same as what
    /// the editor has. None until then, or while the disk's clock can't tell.
    folders: Vec<Option<FolderLook>>,
    files: Vec<Option<Option<Stamp>>>,
    /// The newest change seen, in nanoseconds since 1970.
    newest: i64,
}

impl Looks {
    fn new(at: (PathBuf, Option<String>), held: Held) -> Self {
        Self {
            at,
            place: None,
            folders: vec![None; held.folders.len()],
            files: vec![None; held.files.len()],
            held,
            newest: 0,
        }
    }

    /// How long until the next look.
    fn pause(&self) -> Duration {
        let quiet = now().saturating_sub(self.newest);
        if quiet < LATELY.as_nanos() as i64 {
            OFTEN
        } else {
            SELDOM
        }
    }

    /// What differs from what the editor has, or none when nothing does.
    fn look(&mut self) -> Result<Option<FilesAnswer>, No> {
        let place = match self.place.take() {
            Some(place) => place,
            None => Place::open(&self.at.0, self.at.1.as_deref())?,
        };
        let looks: Vec<FolderLook> = (self.held.folders.iter())
            .map(|held| folder_look(&place, &held.path))
            .collect();
        // Patterns above a folder say what's ignored in it.
        let patterns = (self.folders.iter().zip(&looks))
            .any(|(before, look)| before.is_some_and(|it| ignore_of(it) != ignore_of(*look)));
        let mut folders = Vec::new();
        let mut ignores = place.ignores();
        for (at, (held, look)) in self.held.folders.iter().zip(looks).enumerate() {
            if self.folders[at] == Some(look) && !patterns {
                continue;
            }
            self.newest = self.newest.max(newest(look.map(|(stamp, _)| stamp)));
            let now = list::folder(&place, &mut ignores, &held.path);
            let stamp = now.refused.is_none().then_some(now.stamp);
            if stamp != held.stamp {
                folders.push(held.path.clone());
            } else if settled(look.map(|(stamp, _)| stamp)) {
                self.folders[at] = Some(look);
            }
        }
        let mut files = Vec::new();
        for (at, held) in self.held.files.iter().enumerate() {
            let found = place.find(&held.path, Last::Follow).ok();
            let look = found.as_ref().and_then(|it| it.stat).map(|it| it.stamp());
            if self.files[at] == Some(look) {
                continue;
            }
            self.newest = self.newest.max(newest(look));
            let now = match found {
                Some(Found { at, stat: Some(_) }) => edit::version(&place, &at),
                _ => Ok(None),
            };
            // One that can't be read right now is looked at again.
            let Ok(now) = now else { continue };
            let version = now.as_ref().map(|(_, version)| version);
            if version != held.version.as_ref() {
                files.push(ChangedOnDisk {
                    path: held.path.clone(),
                    version: version.cloned(),
                    by: None,
                });
            } else if settled(now.as_ref().map(|(stamp, _)| *stamp)) {
                self.files[at] = Some(now.map(|(stamp, _)| stamp));
            }
        }
        let marks = (self.held.marks.as_deref()).is_some_and(|held| marks::moved(&place, held));
        self.place = Some(place);
        let same = folders.is_empty() && files.is_empty() && !marks;
        Ok((!same).then(|| changed(folders, files, marks)))
    }
}

fn ignore_of(look: FolderLook) -> Option<Stamp> {
    look.and_then(|(_, patterns)| patterns)
}

/// What the folder at `path` looks like now.
fn folder_look(place: &Place, path: &str) -> FolderLook {
    let found = place.find(path, Last::Follow).ok()?;
    let stamp = match found.stat {
        Some(stat) => stat.stamp(),
        None if found.at.parts().is_empty() => place.top()?,
        None => return None,
    };
    let patterns = place
        .folder(found.at.parts())
        .and_then(|dir| dir.found(IGNORES))
        .ok()?;
    Some((stamp, patterns.map(|stat| stat.stamp())))
}

/// Whether a change after this look would show in the next one.
fn settled(stamp: Option<Stamp>) -> bool {
    stamp.is_none_or(|stamp| now().saturating_sub(newest(Some(stamp))) > TICK)
}

/// When something last changed, in nanoseconds since 1970.
fn newest(stamp: Option<Stamp>) -> i64 {
    stamp.map_or(0, |stamp| stamp.modified.max(stamp.changed))
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_nanos()).unwrap_or(i64::MAX)
        })
}
