// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The commands you ran with `!` and sent an agent, as that agent follows
//! them: it lists them, reads what one wrote so far, waits for its end in
//! its turn, or ends its turn and is woken once the command ends.
//!
//! An agent reaches only its own commands, only those a message of yours
//! took along, and only while they aren't private. Any other answers as
//! one that never was, so a `!!` can't be told from nothing. Once you make
//! a command private its reads and its wake stop, also those under way: a
//! read that comes back is checked again before it's answered.
//!
//! This is the only way from an agent's tool to a terminal, and it only
//! looks: nothing here types, stops or resizes, and what it gives is what
//! the command printed, with what you typed as a secret left out.
//!
//! What an agent waits on is kept with the agent, so it outlives a restart
//! of `maxd` and the agent's CLI being let go while idle.

use std::time::{Duration, Instant};

use maxhq_core::tools::commands::{self, Printed, Ran, ReadCommand, NO_COMMAND};
use maxhq_core::tools::{status, Call};
use maxhq_protocol::context::InlineRef;
use maxhq_protocol::ids::{AgentId, TerminalId};
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::terminal::TerminalStatus;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, ItemId, TimelineItem};
use serde::{Deserialize, Serialize};
use tracing::warn;

use super::agent_tools::{Later, Reply};
use super::runs::run_item;
use super::{Input, Manager};
use crate::drive::Message;
use crate::terminals::Seen;

/// How many of an agent's newest cards a call looks for its command in
/// before it reads them all.
const RECENT: usize = 20;

/// The most commands a list names: those that run, then the newest.
const LISTED: usize = 20;

/// The most characters of a command its agent shows it waits on.
const NAMED_CHARS: usize = 80;

/// What a read says of a command whose terminal is from before `maxd`
/// could look at one.
const TOO_OLD: &str = "It started before MaxHQ could show a command that runs, so what it \
                       printed comes once it ends.";

/// What a read says when the command's terminal didn't answer.
const UNREACHED: &str = "What it printed can't be read right now. Try again in a moment.";

/// What the agent reads about a call for an agent `maxd` no longer holds.
const UNKNOWN_AGENT: &str = "MaxHQ doesn't hold this agent any more.";

/// Where a command is: its card, and its block there unless it ran on its
/// own.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Spot {
    /// The card.
    pub item: ItemId,
    /// The block in the card, or none for a command that ran on its own.
    pub block: Option<u32>,
}

/// A command an agent waits on, which wakes it once the command ends.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Awaited {
    /// Where the command is.
    pub spot: Spot,
    /// The command, as the agent shows that it waits on it.
    pub name: String,
}

/// A read that waits for its command to end.
pub(super) struct Reading {
    reply: Reply,
    lead: AgentId,
    spot: Spot,
    id: String,
    after: Option<u32>,
    until: Instant,
}

/// What a look at a command found, for the read that asked.
pub(super) struct Looked {
    lead: AgentId,
    id: String,
    after: Option<u32>,
    seen: Seen,
}

/// A command the agent may read, as its card holds it.
struct Shared<'a> {
    spot: Spot,
    terminal: TerminalId,
    ran: Ran,
    output: &'a str,
    lines: u32,
}

impl Shared<'_> {
    fn runs(&self) -> bool {
        self.ran.process == TerminalStatus::Running
    }

    /// What it wrote, once it ended.
    fn printed(&self) -> Printed {
        Printed {
            text: maxhq_term::plain(self.output),
            lines: self.lines,
            screen: false,
        }
    }
}

/// The commands in a card that its agent may read: none unless a message
/// took the card along, and never a private one.
fn shared_in(item: &TimelineItem, now: Timestamp) -> Vec<Shared<'_>> {
    let so_far =
        |since: Timestamp, took: Option<u64>| took.or_else(|| Some(now.0.saturating_sub(since.0)));
    match &item.body {
        ItemBody::UserRun {
            terminal,
            command,
            cwd,
            private: false,
            process,
            duration_ms,
            lines,
            output,
            sent: true,
            ..
        } => vec![Shared {
            spot: Spot {
                item: item.id.clone(),
                block: None,
            },
            terminal: *terminal,
            ran: Ran {
                id: commands::id(*terminal, None),
                command: command.clone(),
                cwd: cwd.clone(),
                process: *process,
                ms: (item.started_at).map_or(*duration_ms, |since| so_far(since, *duration_ms)),
            },
            output,
            lines: *lines,
        }],
        ItemBody::UserSession {
            terminal,
            blocks,
            sent: true,
            ..
        } => (blocks.iter())
            .filter(|block| !block.private)
            .map(|block| Shared {
                spot: Spot {
                    item: item.id.clone(),
                    block: Some(block.id),
                },
                terminal: *terminal,
                ran: Ran {
                    id: commands::id(*terminal, Some(block.id)),
                    command: block.command.clone(),
                    cwd: block.cwd.clone(),
                    process: block.process,
                    ms: so_far(block.started_at, block.duration_ms),
                },
                output: &block.output,
                lines: block.lines,
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Sets whether a card says the agent waits for a command's end.
pub(super) fn set_awaited(item: &mut TimelineItem, spot_block: Option<u32>, waits: bool) {
    match (&mut item.body, spot_block) {
        (ItemBody::UserRun { awaited, .. }, None) => *awaited = waits,
        (ItemBody::UserSession { blocks, .. }, Some(block)) => {
            if let Some(kept) = blocks.iter_mut().find(|kept| kept.id == block) {
                kept.awaited = waits;
            }
        }
        _ => {}
    }
}

/// The first line of a command, cut when it's long, for the agent's row.
fn short(command: &str) -> String {
    let line = command.lines().next().unwrap_or_default().trim();
    let mut name: String = line.chars().take(NAMED_CHARS).collect();
    if name.len() < line.len() {
        name.push('…');
    }
    name
}

impl Manager {
    /// Runs an agent's call about a command you ran: a read, or a wait for
    /// its end.
    pub(super) fn command_call(&mut self, reply: Reply, agent: AgentId, call: Call) {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return self.reply_now(reply, Err(UNKNOWN_AGENT.into()));
        }
        match call {
            Call::ReadCommand(ReadCommand { id: None, .. }) => {
                let text = self.list_commands(lead);
                self.reply_now(reply, Ok(text));
            }
            Call::ReadCommand(ReadCommand {
                id: Some(id),
                after,
                wait,
            }) => self.read_command(reply, lead, id, after, wait),
            Call::WaitOn(wait) if commands::is_id(&wait.id) => {
                let result = self.wait_on_command(lead, &wait);
                self.reply_now(reply, result);
            }
            // A driver that sees its CLI's background commands answers
            // for those itself.
            _ => self.reply_now(reply, Err(status::NO_BACKGROUND.into())),
        }
    }

    /// The newest `count` cards an agent's commands are in, newest first.
    fn command_cards(&self, lead: AgentId, count: usize) -> Vec<TimelineItem> {
        match self.db.newest_user_runs::<TimelineItem>(lead, count) {
            Ok(cards) => cards,
            Err(err) => {
                warn!(%err, %lead, "couldn't read the commands an agent was sent");
                Vec::new()
            }
        }
    }

    /// Reads the command the agent calls `id` with `read`, if it may.
    fn with_command<T>(
        &self,
        lead: AgentId,
        id: &str,
        read: impl FnOnce(Shared<'_>) -> T,
    ) -> Option<T> {
        let now = self.clock.wall();
        for count in [RECENT, usize::MAX] {
            let cards = self.command_cards(lead, count);
            let found = (cards.iter())
                .flat_map(|card| shared_in(card, now))
                .find(|shared| shared.ran.id == id);
            if let Some(shared) = found {
                return Some(read(shared));
            }
            if cards.len() < count {
                return None;
            }
        }
        None
    }

    /// The commands the agent may read, those that run first.
    fn list_commands(&self, lead: AgentId) -> String {
        let now = self.clock.wall();
        let cards = self.command_cards(lead, usize::MAX);
        // A card's commands are oldest first.
        let (running, ended): (Vec<_>, Vec<_>) = (cards.iter())
            .flat_map(|card| shared_in(card, now).into_iter().rev())
            .partition(Shared::runs);
        let listed: Vec<Ran> = (running.into_iter().chain(ended))
            .take(LISTED)
            .map(|shared| shared.ran)
            .collect();
        commands::list(&listed)
    }

    /// Answers a read: at once for a command that ended, from its terminal
    /// for one that runs, and once it ends, or `wait` seconds ran out, for a
    /// call that waits.
    fn read_command(
        &mut self,
        reply: Reply,
        lead: AgentId,
        id: String,
        after: Option<u32>,
        wait: Option<u64>,
    ) {
        let found = self.with_command(lead, &id, |shared| {
            let ended = !shared.runs();
            let text = ended.then(|| commands::read(&shared.ran, &shared.printed(), after, ""));
            (shared.spot.clone(), shared.terminal, text)
        });
        match (found, wait) {
            (None, _) => self.reply_now(reply, Err(NO_COMMAND.into())),
            (Some((_, _, Some(text))), _) => self.reply_now(reply, Ok(text)),
            (Some((spot, _, None)), Some(seconds)) => {
                let until = self.clock.now() + Duration::from_secs(seconds);
                let item = spot.item.clone();
                self.reading.push(Reading {
                    reply,
                    lead,
                    spot,
                    id,
                    after,
                    until,
                });
                // Its card says the agent waits.
                self.show_run(lead, &item);
            }
            (Some((spot, terminal, None)), None) => {
                self.look_at(reply, lead, id, after, terminal, spot.block);
            }
        }
    }

    /// Looks at what a command that runs shows, off the loop. What comes
    /// back goes to [`Manager::looked`].
    fn look_at(
        &self,
        reply: Reply,
        lead: AgentId,
        id: String,
        after: Option<u32>,
        terminal: TerminalId,
        block: Option<u32>,
    ) {
        let look = self.terminals.look(terminal, block);
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let looked = Looked {
                lead,
                id,
                after,
                seen: look.await,
            };
            let later = Later::Looked { reply, looked };
            let _ = tx.send(Input::Agents(Box::new(later)));
        });
    }

    /// Answers a read with what its command showed, unless you made the
    /// command private meanwhile.
    pub(super) fn looked(&mut self, reply: Reply, looked: Looked) {
        let Looked {
            lead,
            id,
            after,
            seen,
        } = looked;
        let text = self.with_command(lead, &id, |shared| {
            if !shared.runs() {
                return commands::read(&shared.ran, &shared.printed(), after, "");
            }
            match seen {
                Seen::Shown(look) => {
                    let printed = Printed {
                        text: look.text,
                        lines: look.lines,
                        screen: look.full_screen,
                    };
                    let note = self.waits_for_you(shared.terminal);
                    commands::read(&shared.ran, &printed, after, note)
                }
                Seen::TooOld => format!("{} {TOO_OLD}", commands::list(&[shared.ran])),
                Seen::Gone => format!("{} {UNREACHED}", commands::list(&[shared.ran])),
            }
        });
        self.reply_now(reply, text.ok_or_else(|| NO_COMMAND.into()));
    }

    /// What a read adds when the command waits for something only you can
    /// type.
    fn waits_for_you(&self, terminal: TerminalId) -> &'static str {
        match self.hub.get(&EntityKey::Terminal(terminal)) {
            Some(Entity::Terminal(open)) if open.password_prompt => {
                "It waits for the user's password."
            }
            Some(Entity::Terminal(open)) if open.waiting => "It waits for the user's input.",
            _ => "",
        }
    }

    /// Marks a command the agent waits on, or clears it. One that ended
    /// answers at once.
    fn wait_on_command(&mut self, lead: AgentId, wait: &status::WaitOn) -> Result<String, String> {
        let (spot, name, ended) = self
            .with_command(lead, &wait.id, |shared| {
                let ended = (!shared.runs())
                    .then(|| commands::read(&shared.ran, &shared.printed(), None, ""));
                (shared.spot.clone(), short(&shared.ran.command), ended)
            })
            .ok_or(NO_COMMAND)?;
        if wait.clear {
            self.drop_wait(lead, &spot);
            return Ok(format!("You no longer wait on {}.", wait.id));
        }
        if let Some(text) = ended {
            return Ok(format!(
                "It ended already, so nothing will wake you. {text}"
            ));
        }
        let Some(held) = self.held.get_mut(&lead) else {
            return Err(UNKNOWN_AGENT.into());
        };
        if !held.awaits.iter().any(|kept| kept.spot == spot) {
            held.awaits.push(Awaited {
                spot: spot.clone(),
                name,
            });
            self.save(lead);
            self.change_kept(lead, &spot.item, |card| {
                set_awaited(card, spot.block, true);
            });
            self.publish(lead);
        }
        Ok(format!(
            "You wait on {} until it ends. MaxHQ then wakes you with how it went, so end your \
             turn: until then it shows you as Waiting, not finished.",
            wait.id
        ))
    }

    /// The command the agent shows it waits on once its turn is over: the
    /// first one it named.
    pub(super) fn awaited_command(&self, lead: AgentId) -> Option<AgentWait> {
        let held = self.held.get(&lead)?;
        (held.awaits.first()).map(|awaited| AgentWait::Task {
            name: awaited.name.clone(),
        })
    }

    /// Takes a command off what its agent waits on. Returns it when it was
    /// there. Its card still says so.
    fn take_wait(&mut self, lead: AgentId, spot: &Spot) -> Option<Awaited> {
        let held = self.held.get_mut(&lead)?;
        let at = (held.awaits.iter()).position(|kept| kept.spot == *spot)?;
        let taken = held.awaits.remove(at);
        self.save(lead);
        Some(taken)
    }

    /// Ends an agent's wait for a command that goes on, as its card then
    /// says.
    fn drop_wait(&mut self, lead: AgentId, spot: &Spot) {
        if self.take_wait(lead, spot).is_some() {
            self.change_kept(lead, &spot.item, |card| {
                set_awaited(card, spot.block, false);
            });
            self.publish(lead);
        }
    }

    /// Ends what the agent waits on of your commands, as you stop it. A read
    /// that waits is answered now.
    pub(super) fn drop_waits(&mut self, lead: AgentId) {
        let now = self.clock.now();
        for reading in &mut self.reading {
            if reading.lead == lead {
                reading.until = now;
            }
        }
        let spots: Vec<Spot> = (self.held.get(&lead).into_iter())
            .flat_map(|held| &held.awaits)
            .map(|awaited| awaited.spot.clone())
            .collect();
        for spot in spots {
            self.drop_wait(lead, &spot);
        }
    }

    /// The reads of `spot` that wait for its end, which no longer do.
    fn take_readings(&mut self, lead: AgentId, spot: &Spot) -> Vec<Reading> {
        let (taken, left) = (std::mem::take(&mut self.reading).into_iter())
            .partition(|reading| reading.lead == lead && reading.spot == *spot);
        self.reading = left;
        taken
    }

    /// Makes a card say its agent waits for the commands its turn waits
    /// for now, which nothing keeps.
    pub(super) fn show_readings(&self, lead: AgentId, card: &mut TimelineItem) {
        for reading in &self.reading {
            if reading.lead == lead && reading.spot.item == card.id {
                set_awaited(card, reading.spot.block, true);
            }
        }
    }

    /// Hears that a command ended, which its card now says: the reads that
    /// wait for it are answered, or else the agent that waits on it is
    /// woken, once.
    pub(super) fn command_ended(&mut self, lead: AgentId, spot: &Spot) {
        let readings = self.take_readings(lead, spot);
        let awaited = self.take_wait(lead, spot);
        if readings.is_empty() {
            if let Some(awaited) = awaited {
                self.wake_for(lead, awaited);
            }
            return;
        }
        for reading in readings {
            let text = self.with_command(lead, &reading.id, |shared| {
                commands::read(&shared.ran, &shared.printed(), reading.after, "")
            });
            self.reply_now(reading.reply, text.ok_or_else(|| NO_COMMAND.into()));
        }
        self.publish(lead);
        self.show_run(lead, &spot.item);
    }

    /// Wakes an agent with how the command it waited on ended.
    fn wake_for(&mut self, lead: AgentId, Awaited { spot, name }: Awaited) {
        let Some(card) = self.db.user_run::<TimelineItem>(lead, &spot.item.0) else {
            return;
        };
        let text = (shared_in(&card.record, self.clock.wall()).into_iter())
            .find(|shared| shared.spot == spot)
            .map(|shared| commands::ended(&shared.ran, &shared.printed()));
        let Some(text) = text else {
            return;
        };
        self.reply_sent(lead, AgentWait::Task { name });
        self.publish(lead);
        self.send_own(
            lead,
            Message {
                text,
                refs: Vec::new(),
                attachments: Vec::new(),
            },
        );
    }

    /// Hears that you made a command private: what waits for it stops, and
    /// its reads answer as for a command that never was.
    pub(super) fn command_hidden(&mut self, lead: AgentId, spot: &Spot) {
        for reading in self.take_readings(lead, spot) {
            self.reply_now(reading.reply, Err(NO_COMMAND.into()));
        }
        self.drop_wait(lead, spot);
        self.show_run(lead, &spot.item);
    }

    /// When the first read that waits for its command's end runs out.
    pub(super) fn reading_deadline(&self) -> Option<Instant> {
        self.reading.iter().map(|reading| reading.until).min()
    }

    /// Answers the reads whose time ran out with what their command shows
    /// now.
    pub(super) fn readings_due(&mut self) {
        let now = self.clock.now();
        let (due, left): (Vec<_>, Vec<_>) = (std::mem::take(&mut self.reading).into_iter())
            .partition(|reading| reading.until <= now);
        self.reading = left;
        for reading in due {
            self.show_run(reading.lead, &reading.spot.item);
            self.read_command(reading.reply, reading.lead, reading.id, reading.after, None);
        }
    }

    /// Wakes the agents whose command ended just as an earlier `maxd`
    /// stopped, which kept the end and never said so.
    pub(super) fn wakes_owed(&mut self) {
        let waits: Vec<(AgentId, Spot)> = (self.held.iter())
            .flat_map(|(lead, held)| {
                (held.awaits.iter()).map(|awaited| (*lead, awaited.spot.clone()))
            })
            .collect();
        for (lead, spot) in waits {
            let card = self.db.user_run::<TimelineItem>(lead, &spot.item.0);
            let runs = card.is_some_and(|card| {
                (shared_in(&card.record, self.clock.wall()).iter())
                    .any(|shared| shared.spot == spot && shared.runs())
            });
            if !runs {
                self.command_ended(lead, &spot);
            }
        }
    }

    /// Takes in that a message of yours goes to an agent with these pills:
    /// it seals the agent's cards, as [`Manager::seal_cards`] says, lets the
    /// agent read the commands it took along, and names those that still
    /// run in its pills.
    pub(super) fn commands_sent(&mut self, lead: AgentId, refs: &mut [InlineRef], every: bool) {
        self.seal_cards(lead, refs, every);
        self.runs_sent(lead, refs);
        self.name_commands(lead, refs);
    }

    /// Notes the commands that ran on their own whose output a message you
    /// sent took along, which lets the agent read them.
    fn runs_sent(&mut self, lead: AgentId, refs: &[InlineRef]) {
        for made in refs {
            let InlineRef::Output {
                terminal: Some(terminal),
                lines: None,
                ..
            } = made
            else {
                continue;
            };
            self.change_kept(lead, &run_item(*terminal), |card| {
                if let ItemBody::UserRun { sent, .. } = &mut card.body {
                    *sent = true;
                }
            });
        }
    }

    /// Names each command in a message's pills that still ran for the agent
    /// it goes to, so it can follow the ones it may read.
    fn name_commands(&self, lead: AgentId, refs: &mut [InlineRef]) {
        let now = self.clock.wall();
        for made in refs {
            match made {
                InlineRef::Output {
                    terminal: Some(terminal),
                    lines: None,
                    running: true,
                    follow,
                    ..
                } => {
                    let card = (self.db).user_run::<TimelineItem>(lead, &run_item(*terminal).0);
                    *follow = card.and_then(|card| {
                        shared_in(&card.record, now)
                            .pop()
                            .map(|shared| shared.ran.id)
                    });
                }
                InlineRef::Session {
                    blocks,
                    item: Some(item),
                    ..
                } => {
                    let Some(card) = self.db.user_run::<TimelineItem>(lead, &item.0) else {
                        continue;
                    };
                    // The pill holds what the card shares, in its order.
                    let mut shared = shared_in(&card.record, now).into_iter();
                    for block in blocks {
                        let found = shared.find(|shared| shared.ran.command == block.command);
                        if block.running {
                            block.follow = found.map(|shared| shared.ran.id);
                        }
                    }
                }
                _ => {}
            }
        }
    }
}
