// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The command a task on a timer runs before a run, so an agent starts only
//! when there's work.
//!
//! A check is the first part of its run, so a timer that comes due while it
//! goes is skipped, and pausing, changing or deleting the task stops it. The
//! run is kept as running from the start, without an agent, so a restart of
//! `maxd` runs the check again before anything is sent. Until it finds work,
//! the task's last run stays the one before. Checks in a row that find
//! nothing share one line in the history, so they never push out the runs
//! that did something.
//!
//! You approve a command in a folder, and that's kept apart from the task.
//! A run compares the two, so no change to a task gets another command run:
//! not an agent's, an older app's, a move's or one while a run waited.

use std::path::PathBuf;

use maxhq_core::agents as rules;
use maxhq_core::task_check::{self, End, Verdict};
use maxhq_core::tools::commands::Printed;
use maxhq_protocol::ids::{IdempotencyKey, TaskId};
use maxhq_protocol::message::{AgentPlace, TASK_ONCE_SINCE};
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::tasks::{Maker, QuietChecks, Run, RunOutcome, Task, TaskCheck, TaskTarget};
use tokio::sync::oneshot;
use tracing::warn;

use super::super::{Input, Manager};
use super::Later;
use crate::phones::PHONE_CANT;
use crate::tasks::check::Ask;

/// Why a task whose agent is on another device takes no check.
const ELSEWHERE: &str = "A check runs in the folder of the task's agent, so that agent must be on \
                         the device the task lives on.";

/// Why a task in a container takes no check, as no `!` command opens there.
const IN_CONTAINER: &str = "A check can't run in a container yet. Take it off, or have the prompt \
                            look first.";

/// What Run now reads for a task with a check that waits for approval.
pub const APPROVE_FIRST: &str =
    "This task runs a command before its agent starts. Read it and approve the task first.";

/// What a client too old to show a check reads when it would approve one.
const UNSEEN: &str = "This task runs a command before its agent starts, which this version of \
                      MaxHQ can't show. Update MaxHQ here first, or approve the task on its card.";

/// What you read when the command changed since your app showed it.
const NOT_THAT_ONE: &str =
    "The command this task runs before its agent starts has changed, or runs in another \
     folder now. Read it again, then turn the task on.";

/// What an agent reads that gives a task a command while the task stays off.
pub(super) const ASK_ON: &str =
    "Leave `enabled` out when you give a `check`, so the user can read the command and \
     approve it.";

/// What a run reads whose check stopped with it.
pub(super) const PAUSED: &str = "The task was paused.";
pub(super) const CHANGED: &str = "The task changed.";

/// How a check of a run ended.
pub(in crate::session) struct Checked {
    task: TaskId,
    /// The run's fire's own part of its key.
    id: String,
    check: TaskCheck,
    end: End,
    printed: Printed,
}

impl Manager {
    /// Begins the run that's next for a task: its check, when it has one.
    pub(super) fn begin_run(&mut self, task: TaskId) {
        let Some(found) = self.tasks.tasks.get(&task) else {
            return;
        };
        let Some(check) = found.check.clone() else {
            return self.go(task);
        };
        // A worktree that's being removed gets nothing new started in it.
        let cwd = match (self.check_folder(found))
            .and_then(|cwd| self.going(&cwd).map_or(Ok(cwd), Err))
        {
            Ok(cwd) => cwd,
            Err(reason) => return self.end_run(task, RunOutcome::Failed, Some(reason.into())),
        };
        // Whatever happened to the task since the run was queued or since a
        // restart left it going, only the command you approved runs, in the
        // folder you approved it for.
        let here = TaskCheck {
            folder: Some(cwd.display().to_string()),
            ..check.clone()
        };
        if found.approval_asked.is_some() || self.tasks.approved.get(&task) != Some(&here) {
            // One that's on still, as when its folder moved, asks you again.
            if found.enabled {
                let found = found.clone();
                if let Err(err) = self.store_task(found, None) {
                    warn!(%err, %task, "couldn't have a task wait for you");
                }
            }
            return self.end_run(task, RunOutcome::Failed, Some(APPROVE_FIRST.to_owned()));
        }
        let ask = Ask {
            check: check.clone(),
            cwd,
            shell: self.device_settings().windows_shell,
        };
        let (stop, stopped) = oneshot::channel();
        let Some(active) = self.tasks.active.get_mut(&task) else {
            return;
        };
        active.checking = Some(stop);
        let id = active.id.clone();
        if let Err(err) = self.db.put_run(&id, &active.run) {
            warn!(%err, %task, "couldn't store a task's run");
        }
        let checks = self.tasks.checks.clone();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let (end, printed) = checks.run(ask, stopped).await;
            let later = Later::Checked(Checked {
                task,
                id,
                check,
                end,
                printed,
            });
            let _ = tx.send(Input::Tasks(Box::new(later)));
        });
    }

    /// Hears how a check ended, unless its run was stopped meanwhile.
    pub(super) fn task_checked(&mut self, checked: Checked) {
        let Checked {
            task,
            id,
            check,
            end,
            printed,
        } = checked;
        let Some(active) = self
            .tasks
            .active
            .get_mut(&task)
            .filter(|run| run.id == id && run.checking.is_some())
        else {
            return;
        };
        active.checking = None;
        match task_check::verdict(&check, &end, &printed) {
            Verdict::Work => {
                active.found = Some((check, printed));
                self.go(task);
            }
            Verdict::Nothing(last) => self.found_nothing(task, last),
            Verdict::Failed(reason) => self.end_run(task, RunOutcome::Failed, Some(reason)),
        }
    }

    /// Ends a run whose check found nothing, whose last line was `last`,
    /// and adds it to the line for those before it.
    fn found_nothing(&mut self, task: TaskId, last: Option<String>) {
        let Some(active) = self.tasks.active.remove(&task) else {
            return;
        };
        let now = self.clock.wall();
        if let Some(found) = self.tasks.tasks.get_mut(&task) {
            let quiet = match found.quiet {
                Some(before) => QuietChecks {
                    last: now,
                    times: before.times.saturating_add(1),
                    ..before
                },
                None => QuietChecks {
                    since: active.run.started,
                    last: now,
                    times: 1,
                },
            };
            found.quiet = Some(quiet);
            if let Err(err) = self.db.put_task(found, self.tasks.approved.get(&task)) {
                warn!(%err, %task, "couldn't store a task's checks");
            }
            let line = Run {
                started: quiet.since,
                ended: Some(now),
                outcome: RunOutcome::Nothing,
                error: last,
                checks: Some(quiet.times),
                ..active.run
            };
            let key = format!("quiet:{}", quiet.since.0);
            if let Err(err) = self.db.move_run(&active.id, &key, &line) {
                warn!(%err, %task, "couldn't store a task's checks");
            }
        }
        self.publish_tasks();
        self.begin_next(task);
    }

    /// Stops a task's check, and its run with it, for this reason. A run
    /// that got past its check goes on.
    pub(super) fn stop_check(&mut self, task: TaskId, why: &str) {
        let checking = |run: &super::Active| run.checking.is_some();
        if self.tasks.active.get(&task).is_some_and(checking) {
            self.end_run(task, RunOutcome::Stopped, Some(why.to_owned()));
        }
    }

    /// Whether a task's check can run, or why not.
    pub(super) fn check_fits(&self, task: &Task) -> Result<(), String> {
        let Some(check) = &task.check else {
            return Ok(());
        };
        task_check::validate(check, &task.trigger)?;
        self.check_folder(task)?;
        Ok(())
    }

    /// The folder a task's check runs in, which is the one its agent works
    /// in, or why it can't run there.
    pub(super) fn check_folder(&self, task: &Task) -> Result<PathBuf, &'static str> {
        if rules::target_device(&task.target) != self.device {
            return Err(ELSEWHERE);
        }
        // An agent in a container gets no command run outside it.
        if matches!(task.made_by, Maker::Tools { origin } if origin.container.is_some()) {
            return Err(IN_CONTAINER);
        }
        match &task.target {
            TaskTarget::Agent { agent, .. } => {
                let held = self.held.get(agent).ok_or("The task's agent is gone.")?;
                if held.guest.is_some() {
                    return Err(IN_CONTAINER);
                }
                if self.worktree_went(*agent) {
                    return Err(super::super::worktrees::WENT);
                }
                Ok(held.cwd.clone())
            }
            TaskTarget::New { spec, .. } => match &spec.place {
                AgentPlace::Folder { path } => Ok(PathBuf::from(path)),
                AgentPlace::Workspace { workspace } => {
                    match self.hub.get(&EntityKey::Workspace(*workspace)) {
                        Some(Entity::Workspace(found)) => match found.location {
                            WorkspaceLocation::Folder { path } => Ok(PathBuf::from(path)),
                            WorkspaceLocation::Container { .. } => Err(IN_CONTAINER),
                        },
                        _ => Err("The folder the task's agent starts in is gone."),
                    }
                }
            },
        }
    }

    /// Whether the client behind `conn` shows a task's check. MaxHQ's own
    /// changes come from no client, after a card or a plan that showed it.
    pub(super) fn shows_checks(&self, conn: u64) -> bool {
        self.clients
            .get(&conn)
            .is_none_or(|viewer| viewer.protocol >= TASK_ONCE_SINCE)
    }

    /// Puts a task's check back into a save from a client that can't show
    /// it, which would take it off unseen.
    pub(super) fn keep_check(&self, task: &mut Task) {
        if let Some(old) = self.tasks.tasks.get(&task.id)
            && task.trigger.is_timer()
        {
            task.check.clone_from(&old.check);
        }
    }

    /// Puts the folder a task's check runs in with it, whatever the task's
    /// sender said. While it can't tell, as when the agent is on another
    /// device, the one it had stays.
    pub(super) fn pin_check(&self, task: &mut Task) {
        if task.check.is_none() {
            return;
        }
        let kept = || {
            self.tasks
                .tasks
                .get(&task.id)?
                .check
                .as_ref()?
                .folder
                .clone()
        };
        let folder = match self.check_folder(task) {
            Ok(folder) => Some(folder.display().to_string()),
            Err(_) => kept(),
        };
        if let Some(check) = &mut task.check {
            check.folder = folder;
        }
    }

    /// Whether you approved the check a task has, which one without a check
    /// doesn't need.
    pub(super) fn check_approved(&self, task: &Task) -> bool {
        task.check.is_none() || task.check.as_ref() == self.tasks.approved.get(&task.id)
    }

    /// Whether the request `key` from `conn` approves the check it names:
    /// it's yours, from an app that shows the command, or from a plan of the
    /// dispatcher's you confirmed. A phone whose switch is off runs no
    /// command, so it approves none.
    pub(super) fn approves_checks(&self, conn: u64, key: IdempotencyKey) -> bool {
        match self.clients.get(&conn) {
            Some(viewer) => viewer.person && self.shows_checks(conn) && !viewer.held_back(),
            None => self.planned_save(key),
        }
    }

    /// Why `conn` can't turn on a task whose check you didn't approve.
    pub(super) fn cant_approve(&self, conn: u64) -> &'static str {
        match self.clients.get(&conn) {
            Some(viewer) if !viewer.person => super::approval::YOURS_TO_TURN_ON,
            Some(viewer) if viewer.held_back() => PHONE_CANT,
            Some(_) if self.shows_checks(conn) => NOT_THAT_ONE,
            Some(_) => UNSEEN,
            None => super::approval::YOURS_TO_TURN_ON,
        }
    }
}
