// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Whether an idle CLI may stop to free its memory. `--resume` brings the
//! conversation back, but nothing the process alone holds: a turn, a
//! prompt, a sub-agent, a background command or monitor, a wakeup or cron
//! job it set for itself, or a message still on its way.

use maxhq_protocol::clis::CliKeeper;

use super::ClaudeSession;
use crate::drive::claude::convo::{Tool, ToolState};
use crate::drive::claude::tools;
use crate::drive::claude::wire::{clip, text};
use crate::drive::Keeper;

/// How long a cron job lasts at most before the CLI drops it.
const CRON_LIFETIME_MS: u64 = 7 * 24 * 60 * 60 * 1000;

/// How long a command's own words get in the log.
const NAME_CHARS: usize = 80;

impl ClaudeSession {
    /// What keeps the CLI from stopping now and resuming later with nothing
    /// lost, if anything does.
    pub(super) fn kept_by(&self) -> Option<Keeper> {
        let kept = |by, what: &str| Some(Keeper::new(by, what));
        // A transcript still being read holds what came meanwhile.
        if !self.initialized || self.seeding.is_some() || self.exited || self.stopping {
            return kept(CliKeeper::Other, "its CLI starts or stops");
        }
        if self.busy {
            return kept(CliKeeper::Turn, "a turn runs");
        }
        if !self.prompts.is_empty() || !self.asked.is_empty() {
            return kept(CliKeeper::Prompt, "a prompt waits on you");
        }
        if !self.subs.is_empty() {
            let what = format!("{} of its sub-agents run", self.subs.len());
            return kept(CliKeeper::SubAgent, &what);
        }
        if let Some(what) = self.left_in_background() {
            return kept(CliKeeper::Command, &what);
        }
        let running = self
            .convo
            .tools
            .values()
            .find(|tool| tool.state != ToolState::Ended);
        if let Some(tool) = running {
            let by = match tools::is_subagent(&tool.name) {
                true => CliKeeper::SubAgent,
                false => CliKeeper::Other,
            };
            return kept(by, &format!("a call to {} hasn't ended", tool.name));
        }
        // A reply only reads the CLI's state back, which the next start
        // reads again, unless an action of yours waits on it.
        if self.ours.values().any(|ours| ours.key().is_some())
            || !self.calls.is_empty()
            || !self.held.is_empty()
            || self.sends.values().any(|sent| !sent.started)
        {
            return kept(CliKeeper::Message, "a message or action is under way");
        }
        if self.wait.is_some() {
            return kept(CliKeeper::Other, "it waits out a usage limit");
        }
        if self.scheduled() {
            let what = "a wakeup or cron job it set is still to fire";
            return kept(CliKeeper::Schedule, what);
        }
        None
    }

    /// The commands and monitors that run in the background, for the log,
    /// or none when none does. They're named by the words their calls gave.
    /// The CLI's own name for one that gave none is its command line, which
    /// may hold a secret, so that stays out.
    fn left_in_background(&self) -> Option<String> {
        let commands: Vec<&Tool> = self
            .convo
            .tools
            .values()
            .filter(|tool| tool.state == ToolState::Background && !tools::is_subagent(&tool.name))
            .collect();
        if commands.is_empty() && self.tasks.is_empty() && !self.background {
            return None;
        }
        let mut names: Vec<String> = commands
            .iter()
            .filter_map(|tool| text(&tool.input, "description"))
            .filter(|name| !name.trim().is_empty())
            .map(|name| clip(name, NAME_CHARS))
            .collect();
        names.sort();
        names.dedup();
        Some(match names.is_empty() {
            true => "a background command or monitor runs".to_owned(),
            false => format!("it left running in the background: {}", names.join(", ")),
        })
    }

    /// Whether a wakeup or a cron job the model set is still to fire.
    /// Only the running CLI fires them. A cron job the model never deleted
    /// counts until a week after the last one it made, when the CLI drops
    /// it anyway.
    fn scheduled(&self) -> bool {
        let now = self.now().0;
        let schedule = &self.convo.schedule;
        schedule.wakeups.iter().any(|&due| due > now)
            || (schedule.crons > 0 && schedule.last_cron + CRON_LIFETIME_MS > now)
    }
}
