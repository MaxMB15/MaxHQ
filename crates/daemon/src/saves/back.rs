// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Putting a checkout's files back to what a save has, and reversing that.
//!
//! A run has the checkout to itself: saves of it and other runs wait. It
//! starts with a save of the files as they are now, and without one nothing
//! is written. Then each file changes by itself, through [`super::write`],
//! when three things hold: the fresh save says the file is what the caller
//! was shown, the store has both its old and its new contents whole, and the
//! file on disk is still that. Any other file stays, and the caller hears
//! why.
//!
//! Which files a run changes, and to what, is in the database before the
//! first one changes ([`PutBack`]). `maxd` can stop at any point, and what's
//! on disk then says how far it got.

use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Instant;

use maxhq_core::rewind::{Edited, Named};
use maxhq_protocol::rewind::{RewindFilesStay as Stay, RewindLeftWhy as Left};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use tracing::warn;

use super::write::{Change, Goes, Writer};
use super::{may_change, Alone, Id, Limits, Save, Saves, Side, Unreadable, LONGEST};
use crate::checkout::RelPath;

pub(crate) use super::write::Holds;

/// The most bytes of contents read from a store at a time.
const BATCH: usize = 48 * 1024 * 1024;

/// What a run does to one file.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct FileStep {
    /// Where it is, from the checkout's top folder.
    pub(crate) path: RelPath,
    /// What's there before, or none for nothing.
    pub(crate) was: Option<Holds>,
    /// What's there after, or none for nothing.
    pub(crate) now: Option<Holds>,
    /// The mode of a file that goes, which undoing that gives it again. A
    /// save only says whether a file runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) mode: Option<u32>,
    /// Where one of the agent's edits put it, if one named it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) edit: Option<EditPlace>,
}

/// Where a file an agent edited is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EditPlace {
    /// In the agent's folder.
    Inside,
    /// Elsewhere in its checkout, or anywhere.
    Outside,
}

impl EditPlace {
    pub(crate) fn of(place: &Edited) -> Self {
        match place {
            Edited::Inside(_) => Self::Inside,
            Edited::Outside(_) => Self::Outside,
        }
    }
}

impl FileStep {
    /// The step that takes this one back.
    fn reversed(self) -> Self {
        Self {
            path: self.path,
            was: self.now,
            now: self.was,
            mode: self.mode,
            edit: self.edit,
        }
    }
}

impl From<Option<Holds>> for Side {
    fn from(holds: Option<Holds>) -> Self {
        holds.map_or(Self::Nothing, |holds| Self::File(holds.kind, holds.id))
    }
}

/// How far files that go back with a conversation are.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Stage {
    /// They're on their way back, or `maxd` stopped while they were.
    Putting,
    /// They went back.
    Put,
    /// You undo it, or `maxd` stopped while you did.
    Reversing,
}

/// The files that go back with a conversation, as the database keeps them
/// from before the first one changes. It's a row beside the agent's turns,
/// under the ID of the line in the timeline, and goes when those do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PutBack {
    /// The files just before, which undoing goes back to.
    pub(crate) before: Save,
    /// The save the files go back to.
    pub(crate) after: Save,
    pub(crate) put: Journal,
}

/// What a [`PutBack`] does.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Journal {
    pub(crate) stage: Stage,
    /// The files it changes. Once they went back, only those that did.
    pub(crate) files: Vec<FileStep>,
    /// When the agent's turns that go worked there with nobody else, which
    /// tells the folders they made.
    pub(crate) turns: Vec<(Timestamp, Timestamp)>,
    /// The folders it makes for the files.
    pub(crate) made: Vec<RelPath>,
    /// How many commits the agent made since the message.
    pub(crate) commits: u32,
    /// How many files it edited that weren't as they were, in its folder
    /// and outside.
    pub(crate) edited: (u32, u32),
    /// The files that stay changed, since you didn't pick them or they were
    /// never saved.
    pub(crate) still: Named,
}

/// What a run is to do.
#[derive(Clone, Debug)]
pub(crate) struct Aim {
    /// The save that has what the files become.
    to: Save,
    /// Part of the names of the files a run makes beside others.
    name: String,
    files: Vec<FileStep>,
    folders: FoldersGo,
    /// Whether a run before this one was cut short.
    again: bool,
}

/// Why a run stops before its end.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Halt {
    /// Another agent started to work in the checkout.
    Working,
    /// `maxd` stops.
    Stopping,
}

/// Stops a run before its next file, once it's set.
pub(crate) type Stop = Arc<OnceLock<Halt>>;

/// Which folders go once a removed file leaves them empty.
#[derive(Clone, Debug)]
enum FoldersGo {
    /// Those made during one of these stretches of time.
    MadeDuring(Vec<(Timestamp, Timestamp)>),
    /// These.
    These(BTreeSet<RelPath>),
}

impl Aim {
    /// Files that go back to `to`, for the line `marker`. The agent's turns
    /// that go worked there with nobody else during `turns`.
    pub(crate) fn back(
        marker: &str,
        to: Save,
        files: Vec<FileStep>,
        turns: Vec<(Timestamp, Timestamp)>,
    ) -> Self {
        Self {
            to,
            name: name_of(marker),
            files,
            folders: FoldersGo::MadeDuring(turns),
            again: false,
        }
    }
}

impl PutBack {
    /// Carries on with what was cut short.
    pub(crate) fn finish(&self, marker: &str) -> Aim {
        Aim {
            again: true,
            ..Aim::back(
                marker,
                self.after.clone(),
                self.put.files.clone(),
                self.put.turns.clone(),
            )
        }
    }

    /// Takes it back.
    pub(crate) fn undo(&self, marker: &str) -> Aim {
        let files = self.put.files.iter().cloned().map(FileStep::reversed);
        Aim {
            to: self.before.clone(),
            name: name_of(marker),
            files: files.collect(),
            folders: FoldersGo::These(self.put.made.iter().cloned().collect()),
            again: self.put.stage != Stage::Put,
        }
    }
}

/// The part of a run's file names that its line in the timeline gives.
fn name_of(marker: &str) -> String {
    let id = Id::plain(marker.as_bytes()).to_string();
    id[..12].to_owned()
}

/// A run about to start, which has the checkout to itself until it's
/// dropped.
pub(crate) struct Ready {
    /// The files as they are now.
    pub(crate) now: Save,
    /// The folders it makes.
    pub(crate) makes: Vec<RelPath>,
    aim: Aim,
    root: PathBuf,
    /// The files that aren't what they should be, by their place in the
    /// aim, with why they stay.
    stays: HashMap<usize, Left>,
    /// The ones that are what they become already.
    already: HashSet<usize>,
    _alone: Alone,
}

impl Ready {
    /// The files it'll change. Undoing that brings back what's there now.
    pub(crate) fn files(&self) -> Vec<FileStep> {
        let files = self.aim.files.iter().enumerate();
        files
            .filter(|(at, _)| !self.stays.contains_key(at) && !self.already.contains(at))
            .map(|(_, step)| step.clone())
            .collect()
    }
}

/// How a run went, file by file.
#[derive(Debug, Default)]
pub(crate) struct Went {
    /// The files that are as they should be now.
    pub(crate) put: Vec<FileStep>,
    /// The ones that stay as they were, with why.
    pub(crate) left: Vec<(RelPath, Left)>,
    /// Set when `maxd` stopped it, so the next start finds how far it got.
    pub(crate) cut_short: bool,
}

/// How far a run that was cut short got.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Stand {
    /// The files that went back.
    pub(crate) put: Vec<FileStep>,
    /// How many are as they were before.
    pub(crate) waiting: usize,
    /// The ones that are neither.
    pub(crate) left: Vec<(RelPath, Left)>,
}

impl Saves {
    /// Readies a run in the checkout around `cwd`, or says why no file there
    /// can change now. It saves the files first. This blocks, and waits for
    /// the saves and runs in that checkout.
    pub(crate) fn ready(&self, cwd: &Path, limits: Limits, mut aim: Aim) -> Result<Ready, Stay> {
        let until = Instant::now() + LONGEST;
        let era = self.era();
        let checkout = self.open(cwd, until)?;
        let alone = self.alone(checkout.root());
        may_change(&checkout, &aim.to)?;
        let root = checkout.root().to_owned();
        if aim.again {
            self.mend(&root, &aim);
        }
        let now = self.take_in(&checkout, &alone, limits, until, era)?;
        let differs = self.between(&aim.to, &now)?;
        let differs: HashMap<&RelPath, &Side> = (differs.iter())
            .map(|one| (&one.path, &one.after))
            .collect();
        let (mut stays, mut already) = (HashMap::new(), HashSet::new());
        for (at, step) in aim.files.iter().enumerate() {
            let there = match differs.get(&step.path) {
                Some(side) => (*side).clone(),
                None => Side::from(step.now),
            };
            if there == Side::from(step.now) {
                already.insert(at);
            } else if there != Side::from(step.was) {
                stays.insert(at, Left::Changed);
            }
        }
        let writer =
            (self.writer(&root, &aim.name, &|_, _| false)).map_err(|err| Stay::Failed {
                reason: err.to_string(),
            })?;
        let makes = missing_folders(&writer, &aim.files);
        if !aim.again {
            for step in aim.files.iter_mut().filter(|step| step.now.is_none()) {
                step.mode = writer.mode(&step.path);
            }
        }
        drop(writer);
        Ok(Ready {
            now,
            makes,
            aim,
            root,
            stays,
            already,
            _alone: alone,
        })
    }

    /// Changes the files, until `stop` is set. This blocks.
    pub(crate) fn put(&self, ready: &Ready, stop: &Stop) -> Went {
        let files = &ready.aim.files;
        let mut order: Vec<usize> = (0..files.len())
            .filter(|at| !ready.stays.contains_key(at))
            .collect();
        // What's removed goes first, from the inside out, so a folder can
        // make way for a file and a file for a folder.
        order.sort_by(|one, two| {
            let (one, two) = (&files[*one], &files[*two]);
            match (&one.now, &two.now) {
                (None, None) => two.path.cmp(&one.path),
                (None, Some(_)) => Ordering::Less,
                (Some(_), None) => Ordering::Greater,
                (Some(_), Some(_)) => one.path.cmp(&two.path),
            }
        });
        let mut done: HashMap<usize, Result<(), Left>> = HashMap::new();
        let ended = self.put_all(ready, &order, stop, &mut done);
        let unread = match ended {
            Ok(()) => Left::Damaged,
            Err(Unreadable::Failed(reason)) => Left::Failed { reason },
            Err(_) => Left::Damaged,
        };
        let mut went = Went {
            cut_short: stop.get() == Some(&Halt::Stopping),
            ..Went::default()
        };
        for (at, step) in files.iter().enumerate() {
            let result = match ready.stays.get(&at) {
                Some(why) => Err(why.clone()),
                None => done.remove(&at).unwrap_or_else(|| Err(unread.clone())),
            };
            match result {
                Ok(()) => went.put.push(step.clone()),
                Err(why) => went.left.push((step.path.clone(), why)),
            }
        }
        went
    }

    fn put_all(
        &self,
        ready: &Ready,
        order: &[usize],
        stop: &Stop,
        done: &mut HashMap<usize, Result<(), Left>>,
    ) -> Result<(), Unreadable> {
        let files = &ready.aim.files;
        let goes = |path: &[u8], made: Option<i64>| ready.aim.folders.go(path, made);
        let writer = self
            .writer(&ready.root, &ready.aim.name, &goes)
            .map_err(|err| Unreadable::Failed(err.to_string()))?;
        self.look_for(LONGEST, &ready.now, |look| {
            // Deleting everything saved may have taken it meanwhile, and then
            // there'd be no way back.
            look.has(&ready.now)?;
            let ids = |at: &usize| {
                let step = &files[*at];
                [step.was, step.now]
                    .into_iter()
                    .flatten()
                    .map(|holds| holds.id)
            };
            let all: Vec<Id> = order.iter().flat_map(ids).collect();
            let sizes = look.sizes(&all)?;
            let size = |at: &usize| -> usize {
                ids(at).map(|id| sizes.get(&id).copied().unwrap_or(0)).sum()
            };
            let mut rest = order;
            while !rest.is_empty() {
                let mut bytes = 0;
                let count = (rest.iter())
                    .take_while(|at| {
                        bytes += size(at);
                        bytes <= BATCH
                    })
                    .count();
                let (batch, later) = rest.split_at(count.max(1));
                let some: Vec<Id> = batch.iter().flat_map(ids).collect();
                let contents = look.contents(&some, batch.iter().map(size).sum())?;
                for at in batch {
                    let step = &files[*at];
                    let result = if stop.get().is_some() {
                        Err(Left::Working)
                    } else if !ids(at).all(|id| contents.contains_key(&id)) {
                        // Without its old contents there'd be no way back.
                        Err(Left::Damaged)
                    } else {
                        writer.change(&Change {
                            path: &step.path,
                            was: step.was,
                            now: step.now.map(|holds| (holds, &contents[&holds.id][..])),
                            mode: step.mode,
                        })
                    };
                    done.insert(*at, result);
                }
                rest = later;
            }
            Ok(())
        })?;
        let changed: BTreeSet<Vec<&[u8]>> = (done.iter())
            .filter(|(_, result)| result.is_ok())
            .map(|(at, _)| files[*at].path.split().0.collect())
            .collect();
        for folders in changed {
            writer.sync(&folders);
        }
        Ok(())
    }

    /// How far a run that was cut short got. It first clears up what the
    /// stop left beside the files. This blocks.
    pub(crate) fn stand(&self, marker: &str, back: &PutBack) -> Stand {
        let aim = if back.put.stage == Stage::Reversing {
            back.undo(marker)
        } else {
            back.finish(marker)
        };
        let root = Path::new(&aim.to.root);
        let _alone = self.alone(root);
        self.mend(root, &aim);
        let writer = self.writer(root, &aim.name, &|_, _| false);
        let mut stand = Stand::default();
        for step in &back.put.files {
            let there = match &writer {
                Ok(writer) => writer.look(&step.path),
                Err(err) => Err(Left::Failed {
                    reason: err.to_string(),
                }),
            };
            match there {
                Ok(there) if there == step.now => stand.put.push(step.clone()),
                Ok(there) if there == step.was => stand.waiting += 1,
                Ok(_) => stand.left.push((step.path.clone(), Left::Changed)),
                Err(why) => stand.left.push((step.path.clone(), why)),
            }
        }
        stand
    }

    /// Clears up beside the files after a run was cut short.
    fn mend(&self, root: &Path, aim: &Aim) {
        let writer = match self.writer(root, &aim.name, &|_, _| false) {
            Ok(writer) => writer,
            Err(err) => return warn!(%err, "couldn't clear up after files went back"),
        };
        for step in &aim.files {
            if let Err(why) = writer.mend(&step.path, step.was, step.now) {
                warn!(?why, path = ?step.path, "couldn't clear up beside a file");
            }
        }
    }

    fn writer<'a>(&self, root: &Path, name: &'a str, goes: Goes<'a>) -> io::Result<Writer<'a>> {
        let writer = Writer::open(root, name, goes)?;
        #[cfg(test)]
        let writer = writer.disturbed_by(super::lock(&self.0.hook).clone());
        Ok(writer)
    }
}

impl FoldersGo {
    /// Whether the folder at `path`, made at `made`, goes once it's empty.
    fn go(&self, path: &[u8], made: Option<i64>) -> bool {
        match self {
            Self::These(folders) => folders.iter().any(|folder| folder.bytes() == path),
            // A disk that doesn't say when keeps its folders.
            Self::MadeDuring(turns) => made.is_some_and(|made| {
                let made = made / 1_000_000;
                let at = |time: Timestamp| i64::try_from(time.0).unwrap_or(i64::MAX);
                turns
                    .iter()
                    .any(|(from, to)| at(*from) < made && made < at(*to))
            }),
        }
    }
}

/// The folders that aren't there for the files a run makes again.
fn missing_folders(writer: &Writer<'_>, files: &[FileStep]) -> Vec<RelPath> {
    let folders: BTreeSet<RelPath> = (files.iter())
        .filter(|step| step.was.is_none() && step.now.is_some())
        .flat_map(|step| step.path.above())
        .collect();
    (folders.into_iter())
        .filter(|folder| !writer.has_folder(folder))
        .collect()
}
