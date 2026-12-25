// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The tasks whose home is this device, and each one's latest runs, by
//! the key of the fire that made them.

use maxhq_protocol::ids::TaskId;
use maxhq_protocol::tasks::{Run, RunOutcome, Task, TaskCheck};
use rusqlite::params;
use serde::Deserialize;
use serde_json::json;

use crate::db::{Db, RecordError};

/// How many runs each task keeps.
pub const KEEP_RUNS: usize = 50;

/// The row of a task with a check. It has a shape of its own because 1.0.0
/// would read the task without its check, and start an agent each time. It
/// skips a row it can't read, and leaves it for the `maxd` that can.
#[derive(Deserialize)]
struct Checked {
    checked: Task,
    /// The check you approved, which is kept apart from the task's own.
    approved: Option<TaskCheck>,
}

impl Db {
    /// Every stored task, with the check you approved for it. A row that
    /// doesn't parse is skipped.
    pub fn tasks(&self) -> rusqlite::Result<Vec<(Task, Option<TaskCheck>)>> {
        let conn = self.lock();
        let mut query = conn.prepare("SELECT id, record FROM tasks")?;
        let rows = query.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut found = Vec::new();
        for row in rows {
            let (id, record) = row?;
            let read = serde_json::from_str(&record)
                .map(|Checked { checked, approved }| (checked, approved))
                .or_else(|_| serde_json::from_str(&record).map(|task| (task, None)));
            match read {
                Ok(task) => found.push(task),
                Err(_) => tracing::warn!(id, "skipping a task that doesn't parse"),
            }
        }
        Ok(found)
    }

    /// Stores a task, over the one with its id, with the check you approved.
    pub fn put_task(&self, task: &Task, approved: Option<&TaskCheck>) -> Result<(), RecordError> {
        let record = match &task.check {
            Some(_) => json!({ "checked": task, "approved": approved }).to_string(),
            None => serde_json::to_string(task)?,
        };
        self.lock().execute(
            "INSERT INTO tasks (id, record) VALUES (?1, ?2)
             ON CONFLICT (id) DO UPDATE SET record = excluded.record",
            params![task.id.to_string(), record],
        )?;
        Ok(())
    }

    /// Forgets a task and its runs.
    pub fn remove_task(&self, task: TaskId) -> rusqlite::Result<()> {
        let conn = self.lock();
        let id = task.to_string();
        conn.execute("DELETE FROM tasks WHERE id = ?1", params![id])?;
        conn.execute("DELETE FROM task_runs WHERE task = ?1", params![id])?;
        Ok(())
    }

    /// Stores a run under its fire's key, and drops the task's oldest runs
    /// past [`KEEP_RUNS`].
    pub fn put_run(&self, key: &str, run: &Run) -> Result<(), RecordError> {
        let record = serde_json::to_string(run)?;
        let conn = self.lock();
        let task = run.task.to_string();
        conn.execute(
            "INSERT INTO task_runs (task, fire_key, started, record) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (task, fire_key) DO UPDATE SET record = excluded.record",
            params![
                task,
                key,
                i64::try_from(run.started.0).unwrap_or(i64::MAX),
                record
            ],
        )?;
        conn.execute(
            "DELETE FROM task_runs WHERE task = ?1 AND fire_key NOT IN (
                 SELECT fire_key FROM task_runs WHERE task = ?1
                 ORDER BY started DESC, rowid DESC LIMIT ?2)",
            params![task, KEEP_RUNS as i64],
        )?;
        Ok(())
    }

    /// Stores a run under `key`, in the place of the one under `old`.
    pub fn move_run(&self, old: &str, key: &str, run: &Run) -> Result<(), RecordError> {
        self.lock().execute(
            "DELETE FROM task_runs WHERE task = ?1 AND fire_key = ?2",
            params![run.task.to_string(), old],
        )?;
        self.put_run(key, run)
    }

    /// A task's runs, newest first.
    pub fn runs(&self, task: TaskId) -> rusqlite::Result<Vec<Run>> {
        Ok(self
            .keyed_runs(Some(task))?
            .into_iter()
            .map(|(_, run)| run)
            .collect())
    }

    /// Every run still going, with its fire's key, for a restart to pick
    /// up.
    pub fn open_runs(&self) -> rusqlite::Result<Vec<(String, Run)>> {
        let mut runs = self.keyed_runs(None)?;
        runs.retain(|(_, run)| run.outcome == RunOutcome::Running);
        Ok(runs)
    }

    /// The runs of `task`, or of every task, newest first. A row that
    /// doesn't parse is skipped.
    fn keyed_runs(&self, task: Option<TaskId>) -> rusqlite::Result<Vec<(String, Run)>> {
        let conn = self.lock();
        let mut query = conn.prepare(
            "SELECT fire_key, record FROM task_runs WHERE ?1 IS NULL OR task = ?1
             ORDER BY started DESC, rowid DESC",
        )?;
        let rows = query.query_map(params![task.map(|task| task.to_string())], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut found = Vec::new();
        for row in rows {
            let (key, record) = row?;
            match serde_json::from_str(&record) {
                Ok(run) => found.push((key, run)),
                Err(_) => tracing::warn!(key, "skipping a task run that doesn't parse"),
            }
        }
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use maxhq_protocol::ids::{AgentId, DeviceId, PermissionId};
    use maxhq_protocol::tasks::{Maker, RunCause, TaskTarget, Trigger};
    use maxhq_protocol::time::Timestamp;

    use super::*;

    fn run(task: TaskId, started: u64, outcome: RunOutcome) -> Run {
        Run {
            task,
            cause: RunCause::Timer,
            started: Timestamp(started),
            ended: None,
            outcome,
            agent: None,
            delivery: None,
            error: None,
            due: None,
            checks: None,
        }
    }

    #[test]
    fn a_task_with_a_check_is_kept_where_1_0_0_doesnt_read_it() {
        let db = Db::open_in_memory().expect("the db opens");
        let id = TaskId::derive("a");
        let check = TaskCheck {
            command: "gh pr list".into(),
            minutes: 5,
            folder: Some("/work".into()),
        };
        let plain = Task {
            id,
            name: "PRs".into(),
            prompt: "Review them".into(),
            trigger: Trigger::Every { minutes: 5 },
            target: TaskTarget::Agent {
                device: DeviceId::derive("mac"),
                agent: AgentId::derive("a"),
                fresh: false,
            },
            enabled: true,
            permission: PermissionId::derive("p"),
            made_by: Maker::User,
            next_run: None,
            last_run: None,
            approval_asked: None,
            by_dispatcher: false,
            check: None,
            quiet: None,
        };
        // It reads a task's record as this, less the fields it doesn't know.
        let reads = || {
            let sql = "SELECT record FROM tasks";
            let record: String = db.lock().query_row(sql, [], |row| row.get(0)).unwrap();
            serde_json::from_str::<Task>(&record).ok()
        };
        let checked = Task {
            check: Some(check.clone()),
            ..plain.clone()
        };
        for approved in [None, Some(check)] {
            db.put_task(&checked, approved.as_ref()).unwrap();
            assert_eq!(db.tasks().unwrap(), [(checked.clone(), approved)]);
            assert_eq!(reads(), None);
        }
        // Without its check it's one that 1.0.0 may run.
        db.put_task(&plain, None).unwrap();
        assert_eq!(db.tasks().unwrap(), [(plain.clone(), None)]);
        assert_eq!(reads(), Some(plain));
    }

    #[test]
    fn a_task_keeps_its_newest_runs_and_loses_them_with_it() {
        let db = Db::open_in_memory().expect("the db opens");
        let (task, other) = (TaskId::derive("a"), TaskId::derive("b"));
        for n in 0..60u64 {
            db.put_run(&n.to_string(), &run(task, n, RunOutcome::Done))
                .expect("it stores");
        }
        db.put_run("x", &run(other, 5, RunOutcome::Running))
            .expect("it stores");
        let runs = db.runs(task).expect("it reads");
        assert_eq!(runs.len(), KEEP_RUNS);
        assert_eq!(runs[0].started, Timestamp(59));
        assert_eq!(runs[KEEP_RUNS - 1].started, Timestamp(10));

        let open = db.open_runs().expect("it reads");
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].0, "x");

        db.move_run("59", "quiet:9", &run(task, 9, RunOutcome::Nothing))
            .expect("it stores");
        let runs = db.runs(task).expect("it reads");
        assert_eq!(runs.len(), KEEP_RUNS);
        assert_eq!(runs[0].started, Timestamp(58));
        assert_eq!(runs[KEEP_RUNS - 1].outcome, RunOutcome::Nothing);

        db.remove_task(task).expect("it removes");
        assert!(db.runs(task).expect("it reads").is_empty());
        assert_eq!(db.runs(other).expect("it reads").len(), 1);
    }
}
