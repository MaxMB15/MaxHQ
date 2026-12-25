// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a clean-up keeps in the database, in one table: what was removed
//! and how to bring it back, what to leave alone, what agents said they're
//! done with, how large things are, and whether you confirmed a list.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use maxhq_protocol::clean_up::CleanedUp;
use maxhq_protocol::time::Timestamp;
use rusqlite::params;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tracing::warn;

use super::hold::Removal;
use crate::db::{Db, RecordError};
use crate::worktrees::there;

/// How long a deleted branch stays on the list.
const REMOVED_KEPT_DAYS: u64 = 90;

/// The most deleted branches a list carries. Held worktrees all show.
const MAX_BRANCHES: usize = 200;

/// What a row is about, as the table's first column has it.
const REMOVED: &str = "removed";
const KEPT: &str = "kept";
const DONE: &str = "done";
const LEFT: &str = "left";
const USED: &str = "used";
const SIZE: &str = "size";
const STATE: &str = "state";

/// How large a worktree was, and when it had last changed then, since one
/// that hasn't changed isn't measured again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Size {
    pub(super) changed_at: Timestamp,
    pub(super) bytes: u64,
    pub(super) build_bytes: u64,
}

/// What isn't about one worktree.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct State {
    /// When you confirmed the first list, so the rest goes by itself.
    #[serde(default)]
    pub(super) confirmed_at: Option<Timestamp>,
    /// When the last notice went out.
    #[serde(default)]
    pub(super) told_at: Option<Timestamp>,
    /// When the day began in which worktrees last went by themselves.
    #[serde(default)]
    pub(super) went_at: Option<Timestamp>,
    /// How many of that day's are used up. Once its round is over all are.
    #[serde(default)]
    pub(super) went: usize,
    /// How long `maxd` had run in all at the last look, in milliseconds.
    #[serde(default)]
    pub(super) ran: u64,
}

/// The rows, in the device's database.
#[derive(Clone)]
pub(super) struct Rows(pub(super) Db);

/// Whether the note of a deleted branch had its time.
fn is_old(one: &Removal, now: Timestamp) -> bool {
    now.0.saturating_sub(one.shown.at.0) > REMOVED_KEPT_DAYS * 24 * 60 * 60 * 1_000
}

impl Rows {
    fn put(&self, kind: &str, id: &str, record: &impl Serialize) -> Result<(), RecordError> {
        let record = serde_json::to_string(record)?;
        self.0.lock().execute(
            "INSERT INTO clean_up (kind, id, record) VALUES (?1, ?2, ?3) \
             ON CONFLICT (kind, id) DO UPDATE SET record = excluded.record",
            params![kind, id, record],
        )?;
        Ok(())
    }

    fn drop(&self, kind: &str, id: &str) {
        let dropped = (self.0.lock()).execute(
            "DELETE FROM clean_up WHERE kind = ?1 AND id = ?2",
            params![kind, id],
        );
        if let Err(err) = dropped {
            warn!(%err, kind, "couldn't forget a clean-up's row");
        }
    }

    fn one<T: DeserializeOwned>(&self, kind: &str, id: &str) -> Option<T> {
        let record: String = (self.0.lock())
            .query_row(
                "SELECT record FROM clean_up WHERE kind = ?1 AND id = ?2",
                params![kind, id],
                |row| row.get(0),
            )
            .ok()?;
        serde_json::from_str(&record).ok()
    }

    /// The rows of a kind, by ID. One that doesn't read is skipped.
    fn all<T: DeserializeOwned>(&self, kind: &str) -> rusqlite::Result<Vec<(String, T)>> {
        let conn = self.0.lock();
        let mut query = conn.prepare("SELECT id, record FROM clean_up WHERE kind = ?1")?;
        let rows = query.query_map(params![kind], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut found = Vec::new();
        for row in rows {
            let (id, record) = row?;
            if let Ok(record) = serde_json::from_str(&record) {
                found.push((id, record));
            }
        }
        Ok(found)
    }

    /// The folders with a row of this kind.
    fn folders(&self, kind: &str) -> rusqlite::Result<HashSet<PathBuf>> {
        let rows = self.all::<Timestamp>(kind)?;
        Ok(rows.into_iter().map(|(path, _)| path.into()).collect())
    }

    /// Writes down a removal, before it's made.
    pub(super) fn removing(&self, one: &Removal) -> Result<(), RecordError> {
        self.put(REMOVED, &one.shown.id, one)
    }

    /// Takes back a removal that didn't come to pass, or that was undone.
    pub(super) fn not_removed(&self, id: &str) {
        self.drop(REMOVED, id);
    }

    pub(super) fn removal(&self, id: &str) -> Option<Removal> {
        self.one(REMOVED, id)
    }

    /// Every removal, newest first.
    pub(super) fn removals(&self) -> rusqlite::Result<Vec<Removal>> {
        let mut all: Vec<Removal> = (self.all(REMOVED)?.into_iter())
            .map(|(_, one)| one)
            .collect();
        all.sort_by(|a, b| (b.shown.at.0, &a.shown.id).cmp(&(a.shown.at.0, &b.shown.id)));
        Ok(all)
    }

    /// What was removed, newest first: every held worktree, and the newest
    /// deleted branches.
    pub(super) fn removed(&self, now: Timestamp) -> rusqlite::Result<Vec<CleanedUp>> {
        let mut branches = 0;
        let mut shown = Vec::new();
        for mut one in self.removals()? {
            if one.shown.held {
                // One whose deletion began can't come back. When that's
                // stuck, it still takes disk.
                if !one.going || one.shown.stuck.is_some() {
                    let was = one.shown.path.as_deref().map(Path::new);
                    one.shown.taken = was.is_some_and(|path| !matches!(there(path), Ok(false)));
                    shown.push(one.shown);
                }
            } else if !one.going && !is_old(&one, now) && branches < MAX_BRANCHES {
                branches += 1;
                shown.push(one.shown);
            }
        }
        Ok(shown)
    }

    /// The deleted branches whose notes are too old to keep.
    pub(super) fn old_branches(&self, now: Timestamp) -> Vec<Removal> {
        let mut all = self.removals().unwrap_or_default();
        all.retain(|one| !one.shown.held && is_old(one, now));
        all
    }

    pub(super) fn keep(&self, path: &Path, keep: bool, now: Timestamp) -> Result<(), RecordError> {
        let id = path.to_string_lossy();
        if keep {
            return self.put(KEPT, &id, &now);
        }
        self.drop(KEPT, &id);
        Ok(())
    }

    pub(super) fn kept(&self) -> rusqlite::Result<HashSet<PathBuf>> {
        self.folders(KEPT)
    }

    /// Notes that an agent said it's done with the worktree at `path`.
    pub(super) fn done_with(&self, path: &Path, now: Timestamp) -> Result<(), RecordError> {
        self.put(DONE, &path.to_string_lossy(), &now)
    }

    pub(super) fn done(&self) -> rusqlite::Result<HashSet<PathBuf>> {
        self.folders(DONE)
    }

    /// Notes that the agent of the worktree at `path` was deleted without it.
    pub(super) fn leave(&self, path: &Path, now: Timestamp) -> Result<(), RecordError> {
        self.put(LEFT, &path.to_string_lossy(), &now)
    }

    pub(super) fn left(&self) -> rusqlite::Result<HashSet<PathBuf>> {
        self.folders(LEFT)
    }

    /// Notes that something worked in the worktree at `path`.
    pub(super) fn used(&self, path: &Path, now: Timestamp) {
        if let Err(err) = self.put(USED, &path.to_string_lossy(), &now) {
            warn!(%err, "couldn't note that a worktree is used");
        }
    }

    /// When something was last found at work in each worktree.
    pub(super) fn all_used(&self) -> rusqlite::Result<HashMap<PathBuf, Timestamp>> {
        let rows = self.all(USED)?;
        Ok(rows
            .into_iter()
            .map(|(path, at)| (path.into(), at))
            .collect())
    }

    pub(super) fn size(&self, path: &Path) -> Option<Size> {
        self.one(SIZE, &path.to_string_lossy())
    }

    pub(super) fn measured(&self, path: &Path, size: Size) {
        if let Err(err) = self.put(SIZE, &path.to_string_lossy(), &size) {
            warn!(%err, "couldn't keep the size of a worktree");
        }
    }

    /// Forgets what was noted about a worktree that went, or its size alone
    /// when only its build folders did.
    pub(super) fn forget(&self, path: &Path, whole: bool) {
        let id = path.to_string_lossy();
        self.drop(SIZE, &id);
        if whole {
            self.drop(DONE, &id);
            self.drop(KEPT, &id);
            self.drop(LEFT, &id);
            self.drop(USED, &id);
        }
    }

    pub(super) fn state(&self) -> State {
        self.one(STATE, "").unwrap_or_default()
    }

    pub(super) fn set_state(&self, state: State) -> Result<(), RecordError> {
        self.put(STATE, "", &state)
    }
}
