// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What an agent whose turn ended waits on, which wakes it by itself: its
//! sub-agents, a background command or monitor it marked with `wait_on`
//! (or any one, when the device's setting says so), or its soonest wakeup.
//! While it waits it shows as Waiting, never as done.
//!
//! When the last wait ends, the CLI usually starts a turn of its own to
//! carry on. The wait shows a moment longer, so that turn follows the
//! wait directly and the agent doesn't read as done in between.

use maxhq_core::tools::status::WaitOn;
use maxhq_protocol::processes::{AgentRunning, AgentWait};
use maxhq_protocol::time::Timestamp;
use serde_json::json;

use super::actions::Ours;
use super::ClaudeSession;
use crate::drive::Effects;

/// How long a wait shows after it ends, for the turn that follows it to
/// start.
const LINGER_MS: u64 = 15_000;

impl ClaudeSession {
    /// What the agent waits on now. Its sub-agents come first, then a
    /// background command or monitor, since either may end any moment,
    /// then its soonest wakeup. None while a turn runs, once the CLI
    /// ended, and after you stopped it, until its next turn.
    fn waits(&self) -> Option<AgentWait> {
        if self.working() || self.exited || self.unwaited {
            return None;
        }
        if !self.subs.is_empty() {
            let count = u32::try_from(self.subs.len()).unwrap_or(u32::MAX);
            return Some(AgentWait::Agents { count });
        }
        let task = self
            .tasks
            .iter()
            .filter(|(id, task)| task.sub.is_none() && self.waits_for(id))
            .map(|(_, task)| task.description.clone().unwrap_or_default())
            .min();
        if let Some(name) = task {
            return Some(AgentWait::Task { name });
        }
        self.next_wakeup().map(|at| AgentWait::Wakeup { at })
    }

    /// What the agent left running that it doesn't wait for, by the CLI's
    /// own words for each background command, such as `Dev server`, for
    /// its Finished notification. A command its call gave no words for
    /// isn't named.
    pub(super) fn left_running(&self) -> Option<AgentRunning> {
        let mut tasks: Vec<String> = (self.tasks.iter())
            .filter(|(id, task)| task.sub.is_none() && !task.agent && !self.waits_for(id))
            .filter_map(|(_, task)| task.description.clone())
            .filter(|description| !description.trim().is_empty())
            .collect();
        tasks.sort();
        (!tasks.is_empty()).then(|| AgentRunning {
            tasks,
            ..AgentRunning::default()
        })
    }

    /// Whether the agent waits for the background task `id` to end.
    fn waits_for(&self, id: &str) -> bool {
        self.unmarked_waits || self.marked.contains(id)
    }

    /// The soonest wakeup still to fire.
    fn next_wakeup(&self) -> Option<Timestamp> {
        let now = self.now().0;
        self.convo
            .schedule
            .wakeups
            .iter()
            .copied()
            .filter(|&due| due > now)
            .min()
            .map(Timestamp)
    }

    /// What the agent shows it waits on: what it waits on now, else what it
    /// waited on last, for a moment after that ended.
    pub(super) fn waits_on(&self) -> Option<AgentWait> {
        self.waits().or_else(|| {
            self.linger_until
                .filter(|until| *until > self.now())
                .and(self.waited.clone())
        })
    }

    /// Notes what the agent waits on, and starts the moment it shows after
    /// the wait ends.
    pub(super) fn linger(&mut self) {
        if let Some(on) = self.waits() {
            self.waited = Some(on);
            self.linger_until = None;
        } else if self.working() || self.exited || self.unwaited {
            self.waited = None;
            self.linger_until = None;
        } else if self.waited.is_some() {
            let now = self.now();
            match self.linger_until {
                None => self.linger_until = Some(Timestamp(now.0 + LINGER_MS)),
                Some(until) if until <= now => {
                    self.waited = None;
                    self.linger_until = None;
                }
                Some(_) => {}
            }
        }
    }

    /// When what the agent shows it waits on changes by itself: a wakeup
    /// comes due, or the moment after a wait ends is over.
    pub(super) fn wait_changes(&self) -> Option<Timestamp> {
        if self.working() {
            return None;
        }
        let now = self.now();
        [self.linger_until, self.next_wakeup()]
            .into_iter()
            .flatten()
            .filter(|at| *at > now)
            .min()
    }

    /// Ends what the agent waits on when you stop it: its sub-agents and
    /// the background tasks it waits for stop, and a wakeup no longer
    /// counts until its next turn. A command left running for you, such
    /// as a dev server, runs on.
    pub(super) fn end_waits(&mut self, fx: &mut Effects) {
        let mut stops: Vec<String> = self
            .tasks
            .iter()
            .filter(|(id, task)| task.sub.is_some() || self.waits_for(id))
            .map(|(id, _)| id.clone())
            .collect();
        stops.sort();
        for task in stops {
            let body = json!({"subtype": "stop_task", "task_id": task});
            self.send_request(body, Ours::EndWait, fx);
        }
        self.marked.clear();
        self.unwaited = true;
        self.waited = None;
        self.linger_until = None;
    }

    /// Marks the background task a `wait_on` call names, or clears it, and
    /// says what the agent reads back, and whether that's a failure. The
    /// call names the task by the CLI's task ID or its tool call's ID.
    pub(super) fn wait_on(&mut self, wait: &WaitOn) -> (String, bool) {
        let found = self
            .tasks
            .iter()
            .find(|(id, task)| {
                task.sub.is_none()
                    && (**id == wait.id || task.tool_use_id.as_deref() == Some(wait.id.as_str()))
            })
            .map(|(id, _)| id.clone());
        match (found, wait.clear) {
            (Some(id), false) => {
                self.marked.insert(id.clone());
                let said = format!(
                    "You wait on {id} until it ends. Until then MaxHQ shows you as Waiting, \
                     not finished, so you can end your turn."
                );
                (said, false)
            }
            (Some(id), true) => {
                self.marked.remove(&id);
                (format!("You no longer wait on {id}."), false)
            }
            (None, true) => {
                self.marked.remove(&wait.id);
                (
                    format!("{} isn't running, so you don't wait on it.", wait.id),
                    false,
                )
            }
            (None, false) => (self.no_such_task(&wait.id), true),
        }
    }

    /// Why `wait_on` can't find `id`, with the background tasks that run.
    fn no_such_task(&self, id: &str) -> String {
        let mut running: Vec<String> = self
            .tasks
            .iter()
            .filter(|(_, task)| task.sub.is_none())
            .map(|(id, task)| match task.description.as_deref() {
                Some(name) if !name.trim().is_empty() => format!("{id} ({name})"),
                _ => id.clone(),
            })
            .collect();
        running.sort();
        if running.is_empty() {
            format!("No background command or monitor with id {id} runs, and none runs now.")
        } else {
            format!(
                "No background command or monitor with id {id} runs. These run: {}.",
                running.join(", ")
            )
        }
    }
}
