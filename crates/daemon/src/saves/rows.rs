// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The saves in `maxd`'s database: for each agent's turn, the one before it
//! and the one after it. A save no row names goes from its store.

use std::collections::HashSet;

use maxhq_core::rewind::MARKER;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::TurnId;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{Id, NotSaved, Past, PutBack, Save};
use crate::db::{Db, RecordError};

/// What the files of one turn were, as the database keeps it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct TurnSaves {
    /// The files just before the turn's message went to the CLI.
    pub(crate) before: Option<Save>,
    /// The files when the turn ended.
    pub(crate) after: Option<Save>,
    /// Set when the turn may have started before its first save was done, so
    /// that save can hold changes the turn made.
    #[serde(default)]
    pub(crate) late: bool,
    /// Set when `maxd` didn't watch all of the turn, so another agent may
    /// have worked there unseen.
    #[serde(default)]
    pub(crate) unwatched: bool,
    /// The other agents that worked in the same checkout during the turn.
    #[serde(default)]
    pub(crate) others: Vec<AgentId>,
    /// The turn IDs of the messages that steered the turn. They have no row
    /// of their own, since what changed after one is this turn's too.
    #[serde(default)]
    pub(crate) joined: Vec<TurnId>,
    /// Why a save is missing.
    #[serde(default)]
    pub(crate) problem: Option<NotSaved>,
}

impl TurnSaves {
    /// Whether what changed between the two saves is the turn's, or another
    /// agent's in [`TurnSaves::others`]. Otherwise nobody can tell whose a
    /// change is.
    pub(crate) fn tells_whose(&self) -> bool {
        self.before.is_some() && self.after.is_some() && !self.late && !self.unwatched
    }

    /// The store that has its saves. Both are in the same one.
    fn store(&self) -> Option<&str> {
        let save = self.before.as_ref().or(self.after.as_ref())?;
        Some(&save.store)
    }
}

/// What becomes of the row of files that went back with a conversation, as
/// the agent takes up another one.
pub(crate) enum FilesRow<'a> {
    /// Nothing does.
    Stays,
    /// It's made, as of then. The files change next.
    New(Timestamp, &'a PutBack),
    /// It goes, since they're as they were.
    #[allow(dead_code)] // Undoing takes it.
    Goes,
}

impl FilesRow<'_> {
    /// Does that for `agent`, whose line in the timeline is `marker`.
    pub(crate) fn store(
        &self,
        conn: &Connection,
        agent: AgentId,
        marker: &str,
    ) -> Result<(), RecordError> {
        match self {
            Self::Stays => {}
            Self::New(at, back) => {
                conn.execute(
                    "INSERT INTO turn_saves (agent, turn, at, store, before_save, after_save, record)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        agent.to_string(),
                        marker,
                        millis(*at),
                        back.before.store,
                        back.before.id.to_string(),
                        back.after.id.to_string(),
                        serde_json::to_string(back)?
                    ],
                )?;
            }
            Self::Goes => {
                conn.execute(
                    "DELETE FROM turn_saves WHERE agent = ?1 AND turn = ?2",
                    params![agent.to_string(), marker],
                )?;
            }
        }
        Ok(())
    }
}

impl Db {
    /// The files that went back with `agent`'s conversation at the line
    /// `marker`, or none when they didn't or their saves went.
    pub(crate) fn put_back(
        &self,
        agent: AgentId,
        marker: &str,
    ) -> Result<Option<PutBack>, RecordError> {
        let record: Option<String> = self
            .lock()
            .query_row(
                "SELECT record FROM turn_saves WHERE agent = ?1 AND turn = ?2",
                params![agent.to_string(), marker],
                |row| row.get(0),
            )
            .optional()?;
        Ok(record
            .map(|record| serde_json::from_str(&record))
            .transpose()?)
    }

    /// Keeps how far the files at the line `marker` are. One whose row went
    /// meanwhile has nothing to keep.
    pub(crate) fn keep_put_back(
        &self,
        agent: AgentId,
        marker: &str,
        back: &PutBack,
    ) -> Result<(), RecordError> {
        self.lock().execute(
            "UPDATE turn_saves SET record = ?3 WHERE agent = ?1 AND turn = ?2",
            params![agent.to_string(), marker, serde_json::to_string(back)?],
        )?;
        Ok(())
    }

    /// Keeps the saves of `agent`'s turn, which started at `at`.
    pub(crate) fn put_turn_saves(
        &self,
        agent: AgentId,
        turn: &TurnId,
        at: Timestamp,
        saves: &TurnSaves,
    ) -> Result<(), RecordError> {
        let id = |save: &Option<Save>| save.as_ref().map(|save| save.id.to_string());
        self.lock().execute(
            "INSERT INTO turn_saves (agent, turn, at, store, before_save, after_save, record)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (agent, turn) DO UPDATE SET store = excluded.store,
                 before_save = excluded.before_save, after_save = excluded.after_save,
                 record = excluded.record",
            params![
                agent.to_string(),
                turn.0,
                millis(at),
                saves.store(),
                id(&saves.before),
                id(&saves.after),
                serde_json::to_string(saves)?
            ],
        )?;
        Ok(())
    }

    /// The saves of `agent`'s turn.
    pub(crate) fn turn_saves(
        &self,
        agent: AgentId,
        turn: &TurnId,
    ) -> Result<Option<TurnSaves>, RecordError> {
        let record: Option<String> = self
            .lock()
            .query_row(
                "SELECT record FROM turn_saves WHERE agent = ?1 AND turn = ?2",
                params![agent.to_string(), turn.0],
                |row| row.get(0),
            )
            .optional()?;
        Ok(record
            .map(|record| serde_json::from_str(&record))
            .transpose()?)
    }

    /// The turns of `agent` from `turn` on and the times its files went back
    /// since, with when each started, oldest first. None when that turn has
    /// no row.
    pub(crate) fn turn_saves_from(
        &self,
        agent: AgentId,
        turn: &TurnId,
    ) -> Result<Vec<(TurnId, Timestamp, Past)>, RecordError> {
        let conn = self.lock();
        let mut query = conn.prepare(
            "SELECT turn, at, record FROM turn_saves
             WHERE agent = ?1 AND (at, rowid) >=
                   (SELECT at, rowid FROM turn_saves WHERE agent = ?1 AND turn = ?2)
             ORDER BY at, rowid",
        )?;
        let rows = query.query_map(params![agent.to_string(), turn.0], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?))
        })?;
        rows.map(|row| {
            let (turn, at, record): (String, i64, String) = row?;
            let past = if turn.starts_with(MARKER) {
                Past::PutBack(serde_json::from_str(&record)?)
            } else {
                Past::Turn(serde_json::from_str(&record)?)
            };
            Ok((TurnId(turn), started(at), past))
        })
        .collect()
    }

    /// The newest turn of `agent` with when it started, when its last save
    /// never came.
    pub(crate) fn unfinished_turn_saves(
        &self,
        agent: AgentId,
    ) -> Result<Option<(TurnId, Timestamp, TurnSaves)>, RecordError> {
        let newest: Option<(String, i64, Option<String>, String)> = self
            .lock()
            .query_row(
                "SELECT turn, at, after_save, record FROM turn_saves
                 WHERE agent = ?1 ORDER BY at DESC, rowid DESC LIMIT 1",
                params![agent.to_string()],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let Some((turn, at, None, record)) = newest else {
            return Ok(None);
        };
        let saves = serde_json::from_str(&record)?;
        Ok(Some((TurnId(turn), started(at), saves)))
    }

    /// The saves a store has to keep.
    pub(super) fn kept_saves(&self, store: &str) -> rusqlite::Result<HashSet<Id>> {
        let conn = self.lock();
        let mut query =
            conn.prepare("SELECT before_save, after_save FROM turn_saves WHERE store = ?1")?;
        let rows = query.query_map([store], |row| {
            Ok([row.get::<_, Option<String>>(0)?, row.get(1)?])
        })?;
        let mut kept = HashSet::new();
        for row in rows {
            kept.extend(row?.into_iter().flatten().filter_map(|id| Id::parse(&id)));
        }
        Ok(kept)
    }

    /// Forgets the saves of `agent`'s turns, and says which stores had them.
    pub(super) fn forget_agent_saves(&self, agent: AgentId) -> rusqlite::Result<HashSet<String>> {
        self.forget_saves("agent = ?1", params![agent.to_string()])
    }

    /// Forgets the saves of turns that started before `before`, and says
    /// which stores had them.
    pub(super) fn forget_saves_before(
        &self,
        before: Timestamp,
    ) -> rusqlite::Result<HashSet<String>> {
        self.forget_saves("at < ?1", params![millis(before)])
    }

    /// Forgets the oldest `count` turns with saves, and says which stores had
    /// them.
    pub(super) fn forget_oldest_saves(&self, count: usize) -> rusqlite::Result<HashSet<String>> {
        self.forget_saves(
            "rowid IN (SELECT rowid FROM turn_saves WHERE store IS NOT NULL
                       ORDER BY at, rowid LIMIT ?1)",
            params![i64::try_from(count).unwrap_or(i64::MAX)],
        )
    }

    /// Forgets the turns whose saves the store `store` had.
    pub(super) fn forget_store_saves(&self, store: &str) -> rusqlite::Result<HashSet<String>> {
        self.forget_saves("store = ?1", params![store])
    }

    /// Forgets every save.
    #[allow(dead_code)] // The settings call it.
    pub(super) fn forget_all_saves(&self) -> rusqlite::Result<()> {
        self.lock().execute("DELETE FROM turn_saves", [])?;
        Ok(())
    }

    fn forget_saves(
        &self,
        which: &str,
        params: impl rusqlite::Params,
    ) -> rusqlite::Result<HashSet<String>> {
        let conn = self.lock();
        let mut query = conn.prepare(&format!(
            "DELETE FROM turn_saves WHERE {which} RETURNING store"
        ))?;
        let stores = query
            .query_map(params, |row| row.get::<_, Option<String>>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(stores.into_iter().flatten().collect())
    }

    /// How many turns have a save, and of how many agents.
    pub(super) fn count_saves(&self) -> rusqlite::Result<(usize, usize)> {
        self.lock().query_row(
            "SELECT count(*), count(DISTINCT agent) FROM turn_saves WHERE store IS NOT NULL",
            [],
            |row| Ok((count(row.get(0)?), count(row.get(1)?))),
        )
    }
}

fn count(rows: i64) -> usize {
    usize::try_from(rows).unwrap_or(0)
}

/// When a row's turn started.
fn started(at: i64) -> Timestamp {
    Timestamp(u64::try_from(at).unwrap_or(0))
}

fn millis(at: Timestamp) -> i64 {
    i64::try_from(at.0).unwrap_or(i64::MAX)
}
