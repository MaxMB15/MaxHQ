// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What GitLab events keep in the database: where each watched project's
//! polls got to, so a restart picks up what happened while `maxd` was
//! down, and the webhook this device made on each project, found again by
//! the token in its URL. The copies waiting for their pair and the
//! deliveries let in share GitHub's tables, by the project's key.

use std::collections::BTreeMap;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::{Db, RecordError};

/// How many of each kind of item a cursor remembers.
const MARKS_KEPT: usize = 300;

/// How far a project's listings have been read. Each listing starts from
/// when it's first read, so what happened before a task watched doesn't
/// run it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Cursor {
    /// From when each listing's items are new, in milliseconds, by its
    /// key.
    pub since: BTreeMap<String, u64>,
    /// The newest of the project's events read, by GitLab's ID, which
    /// grows with each event.
    pub event: Option<u64>,
    /// Where each merge request stood when last listed, by number.
    pub mrs: BTreeMap<u64, Mark>,
    /// Where each issue stood, by number.
    pub issues: BTreeMap<u64, Mark>,
    /// Where each pipeline stood, by ID.
    pub pipelines: BTreeMap<u64, Mark>,
    /// The releases seen, by tag, with when each was made.
    pub releases: BTreeMap<String, u64>,
    /// The latest change each listing showed, as GitLab wrote it, which
    /// the next read asks from.
    pub read_to: BTreeMap<String, String>,
}

/// Where one item stood when it was last listed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Mark {
    /// Its state or status, such as `opened` or `failed`.
    pub state: String,
    /// The commit a merge request's head was at.
    pub sha: Option<String>,
    /// When it last changed, in milliseconds, which keeps the latest when
    /// there are too many.
    pub updated: u64,
}

impl Cursor {
    /// Forgets the items that changed longest ago past [`MARKS_KEPT`] of
    /// each kind.
    pub fn prune(&mut self) {
        for marks in [&mut self.mrs, &mut self.issues, &mut self.pipelines] {
            if marks.len() > MARKS_KEPT {
                let mut times: Vec<u64> = marks.values().map(|mark| mark.updated).collect();
                times.sort_unstable();
                let floor = times[times.len() - MARKS_KEPT - 1];
                marks.retain(|_, mark| mark.updated > floor);
            }
        }
        if self.releases.len() > MARKS_KEPT {
            let mut times: Vec<u64> = self.releases.values().copied().collect();
            times.sort_unstable();
            let floor = times[times.len() - MARKS_KEPT - 1];
            self.releases.retain(|_, at| *at > floor);
        }
    }
}

/// This device's webhook on a project, as kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HookRow {
    /// GitLab's ID for it.
    pub hook: u64,
    /// Whether GitLab signs what it sends, so an unsigned delivery is
    /// refused.
    pub signed: bool,
}

impl Db {
    /// The cursor of a project, by its key.
    pub fn gitlab_cursor(&self, project: &str) -> Result<Option<Cursor>, RecordError> {
        let record: Option<String> = self
            .lock()
            .query_row(
                "SELECT record FROM gitlab_cursors WHERE project = ?1",
                params![project],
                |row| row.get(0),
            )
            .optional()?;
        Ok(record
            .map(|record| serde_json::from_str(&record))
            .transpose()?)
    }

    /// Stores a project's cursor.
    pub fn put_gitlab_cursor(&self, project: &str, cursor: &Cursor) -> Result<(), RecordError> {
        let record = serde_json::to_string(cursor)?;
        self.lock().execute(
            "INSERT INTO gitlab_cursors (project, record) VALUES (?1, ?2)
             ON CONFLICT (project) DO UPDATE SET record = excluded.record",
            params![project, record],
        )?;
        Ok(())
    }

    /// Forgets a project's cursor.
    pub fn remove_gitlab_cursor(&self, project: &str) -> rusqlite::Result<()> {
        self.lock().execute(
            "DELETE FROM gitlab_cursors WHERE project = ?1",
            params![project],
        )?;
        Ok(())
    }

    /// The webhook this device made on a project, by its key.
    pub fn gitlab_hook(&self, project: &str) -> rusqlite::Result<Option<HookRow>> {
        self.lock()
            .query_row(
                "SELECT hook, signed FROM gitlab_hooks WHERE project = ?1",
                [project],
                |row| {
                    Ok(HookRow {
                        hook: row.get::<_, i64>(0)?.max(0) as u64,
                        signed: row.get(1)?,
                    })
                },
            )
            .optional()
    }

    /// The project whose webhook's URL holds the token with SHA-256
    /// `door`, by its key, with the webhook.
    pub fn gitlab_hook_at(&self, door: &[u8]) -> rusqlite::Result<Option<(String, HookRow)>> {
        self.lock()
            .query_row(
                "SELECT project, hook, signed FROM gitlab_hooks WHERE door = ?1",
                [door],
                |row| {
                    Ok((
                        row.get(0)?,
                        HookRow {
                            hook: row.get::<_, i64>(1)?.max(0) as u64,
                            signed: row.get(2)?,
                        },
                    ))
                },
            )
            .optional()
    }

    /// Every project this device made a webhook on, by its key.
    pub fn gitlab_hook_projects(&self) -> rusqlite::Result<Vec<String>> {
        let conn = self.lock();
        let mut query = conn.prepare("SELECT project FROM gitlab_hooks ORDER BY project")?;
        let projects = query.query_map([], |row| row.get(0))?;
        projects.collect()
    }

    /// Notes the webhook this device made on a project, with the SHA-256
    /// of the token in its URL.
    pub fn put_gitlab_hook(
        &self,
        project: &str,
        row: HookRow,
        door: &[u8],
    ) -> rusqlite::Result<()> {
        let conn = self.lock();
        // A token belongs to one project, so a row left with it goes.
        conn.execute(
            "DELETE FROM gitlab_hooks WHERE door = ?1 AND project != ?2",
            params![door, project],
        )?;
        conn.execute(
            "INSERT INTO gitlab_hooks (project, hook, door, signed) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (project) DO UPDATE SET hook = excluded.hook, door = excluded.door,
             signed = excluded.signed",
            params![
                project,
                i64::try_from(row.hook).unwrap_or(i64::MAX),
                door,
                row.signed
            ],
        )?;
        Ok(())
    }

    /// Forgets a project's webhook.
    pub fn remove_gitlab_hook(&self, project: &str) -> rusqlite::Result<()> {
        self.lock()
            .execute("DELETE FROM gitlab_hooks WHERE project = ?1", [project])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROJECT: &str = "gitlab.example.test/group/app";

    #[test]
    fn a_cursor_round_trips_and_goes() {
        let db = Db::open_in_memory().unwrap();
        assert_eq!(db.gitlab_cursor(PROJECT).unwrap(), None);
        let mut cursor = Cursor::default();
        cursor.since.insert("merge_requests".into(), 12);
        cursor.event = Some(900);
        cursor.mrs.insert(
            4,
            Mark {
                state: "opened".into(),
                sha: Some("abc1".into()),
                updated: 13,
            },
        );
        cursor.releases.insert("v1.0".into(), 11);
        db.put_gitlab_cursor(PROJECT, &cursor).unwrap();
        assert_eq!(db.gitlab_cursor(PROJECT).unwrap(), Some(cursor));
        db.remove_gitlab_cursor(PROJECT).unwrap();
        assert_eq!(db.gitlab_cursor(PROJECT).unwrap(), None);
    }

    #[test]
    fn a_hook_is_found_by_its_project_and_by_its_door() {
        let db = Db::open_in_memory().unwrap();
        let row = HookRow {
            hook: 77,
            signed: true,
        };
        db.put_gitlab_hook(PROJECT, row, b"door-hash").unwrap();
        assert_eq!(db.gitlab_hook(PROJECT).unwrap(), Some(row));
        assert_eq!(
            db.gitlab_hook_at(b"door-hash").unwrap(),
            Some((PROJECT.to_owned(), row))
        );
        assert_eq!(db.gitlab_hook_at(b"other").unwrap(), None);
        assert_eq!(db.gitlab_hook_projects().unwrap(), [PROJECT]);
        db.remove_gitlab_hook(PROJECT).unwrap();
        assert_eq!(db.gitlab_hook(PROJECT).unwrap(), None);
    }

    #[test]
    fn forgetting_old_marks_keeps_the_latest() {
        let mut cursor = Cursor::default();
        for number in 0..MARKS_KEPT as u64 + 3 {
            let mark = Mark {
                updated: number,
                ..Mark::default()
            };
            cursor.pipelines.insert(number, mark);
        }
        cursor.prune();
        assert_eq!(cursor.pipelines.len(), MARKS_KEPT);
        assert!(!cursor.pipelines.contains_key(&2));
        assert!(cursor.pipelines.contains_key(&3));
    }
}
