// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a clean-up keeps in the database, in one table: what was removed
//! and how to bring it back, what to leave alone, what agents said they're
//! done with, how large things are, and whether you confirmed a list.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use maxhq_protocol::clean_up::CleanedUp;
use maxhq_protocol::time::Timestamp;
use rusqlite::params;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::db::{Db, RecordError};

/// How long a removal stays on the list.
const REMOVED_KEPT_DAYS: u64 = 90;

/// The most removals a list carries.
const MAX_REMOVED: usize = 200;

/// What a row is about, as the table's first column has it.
const REMOVED: &str = "removed";
const KEPT: &str = "kept";
const DONE: &str = "done";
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
    /// What went by itself since.
    #[serde(default)]
    pub(super) since: Tally,
}

/// How much went.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Tally {
    pub(super) worktrees: u32,
    /// The worktrees that stay and had their build folders cleared.
    pub(super) builds: u32,
    pub(super) bytes: u64,
}

/// The rows, in the device's database.
#[derive(Clone)]
pub(super) struct Rows(pub(super) Db);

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
    pub(super) fn removing(&self, one: &CleanedUp) -> Result<(), RecordError> {
        self.put(REMOVED, &one.id, one)
    }

    /// Takes back a removal that didn't come to pass, or that was undone.
    pub(super) fn not_removed(&self, id: &str) {
        self.drop(REMOVED, id);
    }

    pub(super) fn removal(&self, id: &str) -> Option<CleanedUp> {
        self.one(REMOVED, id)
    }

    /// What was removed, newest first. Old ones are forgotten.
    pub(super) fn removed(&self, now: Timestamp) -> rusqlite::Result<Vec<CleanedUp>> {
        let oldest = now
            .0
            .saturating_sub(REMOVED_KEPT_DAYS * 24 * 60 * 60 * 1_000);
        let (mut kept, old): (Vec<CleanedUp>, Vec<CleanedUp>) = (self.all(REMOVED)?.into_iter())
            .map(|(_, one)| one)
            .partition(|one: &CleanedUp| one.at.0 >= oldest);
        for one in old {
            self.drop(REMOVED, &one.id);
        }
        kept.sort_by(|a, b| b.at.0.cmp(&a.at.0).then_with(|| a.id.cmp(&b.id)));
        kept.truncate(MAX_REMOVED);
        Ok(kept)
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
        }
    }

    pub(super) fn state(&self) -> State {
        self.one(STATE, "").unwrap_or_default()
    }

    pub(super) fn set_state(&self, state: State) -> Result<(), RecordError> {
        self.put(STATE, "", &state)
    }
}
