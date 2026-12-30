// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a running command printed so far. The CLI sends a command's output
//! only with its result, but answers a request for the last of it once the
//! command is a task, about two seconds in. The driver asks while a client
//! has the command's timeline open, and for nothing otherwise.
//!
//! What a command printed since the last answer goes out as an append. Only
//! output the driver can't join to what it has, as when more came than one
//! answer holds, replaces the item's. The result replaces all of it.

use std::collections::HashSet;

use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, TextField};
use serde_json::{json, Value};

use super::actions::Ours;
use super::tasks::Task;
use super::ClaudeSession;
use crate::drive::claude::convo::{self, ToolState};
use crate::drive::claude::tools::OUTPUT_CAP;
use crate::drive::claude::wire::{flag, number, text, text_or_empty};
use crate::drive::Effects;

/// How long after an answer to ask again, while a command prints.
const ASK_MS: u64 = 1_000;

/// The longest between two asks, once a command prints nothing new.
const SLOWEST_MS: u64 = 5_000;

/// Commands due this soon after another are asked along with it, so
/// several that run at once share a wake-up.
const TOGETHER_MS: u64 = 250;

/// What the driver knows of which commands to ask for.
#[derive(Debug, Default)]
pub(super) struct Watch {
    /// The agents whose timelines a client has open.
    open: HashSet<AgentId>,
    /// Whether the CLI is too old to answer.
    unsupported: bool,
}

/// The output of a running command, as last read.
#[derive(Clone, Debug)]
pub(super) struct Live {
    /// How many bytes the command had printed.
    total: u64,
    /// How long that left the item's output. Another length means its
    /// result wrote it since.
    shown: usize,
    /// Whether an ask waits for its answer.
    asked: bool,
    /// When to ask next.
    due: Timestamp,
    /// How long after an answer that brings nothing new to ask again.
    every: u64,
}

impl Live {
    /// A command that's asked for at `at`.
    pub fn from(at: Timestamp) -> Self {
        Self {
            total: 0,
            shown: 0,
            asked: false,
            due: at,
            every: ASK_MS,
        }
    }

    /// Asks again now, as often as at first.
    fn restart(&mut self, at: Timestamp) {
        self.asked = false;
        self.due = at;
        self.every = ASK_MS;
    }

    /// Notes an answer at `at`, and whether it brought anything new.
    fn answered(&mut self, at: Timestamp, news: bool) {
        self.asked = false;
        self.every = if news {
            ASK_MS
        } else {
            (self.every * 2).min(SLOWEST_MS)
        };
        self.due = Timestamp(at.0 + self.every);
    }

    /// What `tail`, the last of `total` bytes printed, adds to `shown`, the
    /// output the item has. None when the two don't join, or make more than
    /// an item keeps.
    fn more<'a>(&self, shown: &str, tail: &'a str, total: u64) -> Option<&'a str> {
        if shown.len() != self.shown {
            return None;
        }
        let new = usize::try_from(total.checked_sub(self.total)?).ok()?;
        let (seen, more) = tail.split_at_checked(tail.len().checked_sub(new)?)?;
        // A tail can start in the middle of a character.
        let seen = seen.trim_start_matches(char::REPLACEMENT_CHARACTER);
        (shown.ends_with(seen) && shown.len() + more.len() <= OUTPUT_CAP).then_some(more)
    }
}

impl ClaudeSession {
    /// Notes whether a client has `agent`'s timeline open, and says whether
    /// there's a command to ask for now.
    pub(super) fn opened(&mut self, agent: AgentId, open: bool) -> bool {
        if !open {
            self.watch.open.remove(&agent);
            return false;
        }
        if !self.watch.open.insert(agent) {
            return false;
        }
        let now = self.now();
        let mut any = false;
        for task in self.tasks.values_mut() {
            if let Some(live) = task.live.as_mut().filter(|live| !live.asked) {
                live.restart(now);
                any = true;
            }
        }
        any
    }

    /// Starts over after a reconnect: an answer to an earlier ask may never
    /// come, and one that does is old. Only a CLI that just started may
    /// answer where the one before it couldn't.
    pub(super) fn ask_again(&mut self, fresh: bool) {
        self.ours
            .retain(|_, ours| !matches!(ours, Ours::Output { .. }));
        let now = self.now();
        for live in self
            .tasks
            .values_mut()
            .filter_map(|task| task.live.as_mut())
        {
            live.restart(now);
        }
        self.watch.unsupported &= !fresh;
    }

    /// The running commands someone looks at that no ask is out for.
    fn to_ask(&self) -> impl Iterator<Item = (&String, &Live)> {
        let none = self.watch.unsupported || self.watch.open.is_empty();
        self.tasks
            .iter()
            .filter(move |_| !none)
            .filter_map(|(id, task)| Some((id, task.live.as_ref()?, self.running_for(task)?)))
            .filter(|(_, live, agent)| !live.asked && self.watch.open.contains(agent))
            .map(|(id, live, _)| (id, live))
    }

    /// The agent whose timeline shows a task's command, while it runs.
    fn running_for(&self, task: &Task) -> Option<AgentId> {
        let tool = self.convo.tools.get(task.tool_use_id.as_deref()?)?;
        (tool.state != ToolState::Ended).then_some(tool.agent)
    }

    /// When to ask for output next.
    pub(super) fn output_due(&self) -> Option<Timestamp> {
        self.to_ask().map(|(_, live)| live.due).min()
    }

    /// Asks for the output of each command that's due.
    pub(super) fn ask_output(&mut self, fx: &mut Effects) {
        let now = self.now().0;
        let mut due: Vec<(Timestamp, String)> = self
            .to_ask()
            .filter(|(_, live)| live.due.0 <= now + TOGETHER_MS)
            .map(|(id, live)| (live.due, id.clone()))
            .collect();
        // One that comes due within the moment waits for one that is.
        if !due.iter().any(|(at, _)| at.0 <= now) {
            return;
        }
        due.sort();
        for (_, task) in due {
            if let Some(live) = self.live(&task) {
                live.asked = true;
            }
            let body = json!({"subtype": "get_task_output", "task_id": task});
            self.send_request(body, Ours::Output { task }, fx);
        }
    }

    /// The output of the task `id`, while it runs.
    fn live(&mut self, id: &str) -> Option<&mut Live> {
        self.tasks.get_mut(id)?.live.as_mut()
    }

    /// The CLI didn't say what `task` printed: it's too old to, or the task
    /// just ended.
    pub(super) fn output_refused(&mut self, task: &str, response: &Value) {
        if text(response, "error_code") == Some("unsupported_request") {
            self.watch.unsupported = true;
        }
        let now = self.now();
        if let Some(live) = self.live(task) {
            live.answered(now, false);
        }
    }

    /// Shows what a command printed so far. An answer that comes once it
    /// ended changes nothing, since its result has all of it.
    pub(super) fn output_came(&mut self, task: &str, answer: &Value) {
        let now = self.now();
        let Some(known) = self.tasks.get(task) else {
            return;
        };
        let (Some(call), Some(live), Some(_)) = (
            known.tool_use_id.as_deref(),
            known.live.as_ref(),
            self.running_for(known),
        ) else {
            return;
        };
        let id = convo::item_id(call);
        let Some(ItemBody::Command { output, .. }) =
            self.convo.book.get(&id).map(|item| &item.body)
        else {
            return;
        };
        // A command that just ended answers with nothing.
        let tail = text_or_empty(answer, "output");
        let total = number(answer, "total_bytes").unwrap_or(tail.len() as u64);
        let news = !tail.is_empty() && (total != live.total || output.len() != live.shown);
        let mut shown = live.shown;
        if news {
            if let Some(more) = live.more(output, tail, total) {
                shown += more.len();
                self.convo.book.append(&id, TextField::Output, more);
            } else {
                // One cut short can start in the middle of a character.
                let cut = flag(answer, "truncated");
                let tail = if cut {
                    tail.trim_start_matches(char::REPLACEMENT_CHARACTER)
                } else {
                    tail
                };
                shown = tail.len();
                self.convo.book.update(&id, |item| {
                    if let ItemBody::Command {
                        output,
                        output_truncated,
                        ..
                    } = &mut item.body
                    {
                        tail.clone_into(output);
                        *output_truncated = cut;
                    }
                });
            }
        }
        if let Some(live) = self.live(task) {
            live.answered(now, news);
            if news {
                (live.total, live.shown) = (total, shown);
            }
        }
    }
}
