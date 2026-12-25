// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the manager does with each reading of what agents use. It shows
//! the usage on each agent and on the device. When memory runs short it
//! releases idle CLIs sooner, restarts big ones between turns and lines up
//! new turns until memory frees up. On Linux it caps all agents together,
//! and it stops one process when you ask. It never stops a running turn,
//! and never a process on its own.
//!
//! The dispatcher may tighten limits at once, and loosen them back to what
//! you last set. Anything looser asks you first, so the manager keeps what
//! you set apart from what the dispatcher changed since.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;
use std::time::Duration;

use maxhq_core::inbox;
use maxhq_core::tools::admin::{self, AgentRoom};
use maxhq_protocol::dispatch::{AdminAction, PlanStep};
use maxhq_protocol::ids::{AgentId, IdempotencyKey};
use maxhq_protocol::limits::{AgentLimits, AgentUsage, DeviceLimits, MemoryWait, RunawayKind};
use maxhq_protocol::message::{ActionOutcome, SendMode};
use maxhq_protocol::model::{DeviceSettingChange, InboxChange, PauseReason};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::timeline::{
    Delivery, ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem,
};
use tracing::info;
use uuid::Uuid;

use super::held::{internal_key, Internal};
use super::{refused, Manager};
use crate::drive::Message;
use crate::limits::cgroup::Cgroup;
use crate::limits::decide::{self, Decision, Why};
use crate::limits::line::Line;
use crate::limits::measure::{self, Reading};
use crate::limits::stop;

/// How long low memory waits after releasing an idle agent before it
/// releases another, so the system's reading can catch up with what freed.
const SETTLE_MS: u64 = 15_000;

/// What a client is told when it names a process that isn't the agent's.
const NOT_ITS: &str = "That process isn't one of this agent's.";
/// What a client is told when it names the agent's CLI.
const ITS_CLI: &str = "That's the agent's CLI. Stop the agent instead.";
/// What a client is told for Start now when nothing waits.
const NOT_WAITING: &str = "That agent isn't waiting for memory.";

/// What the ID of a message starts with that waits for memory, or for its
/// agent's worktree.
pub(super) const FOR_MEMORY: &str = "maxhq-memory-";

/// A runaway cleared from the bell: its agent, its kind, and its process's
/// ID and start.
type Cleared = (AgentId, RunawayKind, u32, u64);

/// A message that waits in line for memory.
pub(super) struct Waiting {
    /// The queued item that shows it in the timeline.
    item: ItemId,
    /// The key it reaches its agent under, which carries your words.
    key: IdempotencyKey,
    /// The message.
    message: Message,
}

/// What the manager keeps of agents' memory and CPU.
#[derive(Default)]
pub(super) struct Memory {
    /// The last reading, which names each agent's processes.
    reading: Option<Reading>,
    /// What the last reading decided.
    decision: Decision,
    /// The turns waiting for memory.
    line: Line<Waiting>,
    /// The processes you let run, by ID and start, which raise no runaway.
    silenced: HashSet<(u32, u64)>,
    /// The runaways someone cleared from the bell, while they last.
    cleared: HashSet<Cleared>,
    /// Each agent's limits as you last set them, while the dispatcher has
    /// changed them since.
    own: HashMap<AgentId, AgentRoom>,
    /// The device's agent limits as you last set them, while the
    /// dispatcher has changed them since.
    own_device: Option<AgentLimits>,
    /// Each agent's usage as clients were last sent it.
    shown: HashMap<AgentId, AgentUsage>,
    /// The Linux caps on all agents together.
    cgroup: Cgroup,
    /// Why the caps can't apply, when they can't.
    caps_unavailable: Option<String>,
    /// When low memory last released an idle agent, in wall-clock
    /// milliseconds.
    released_at: Option<u64>,
}

impl Memory {
    /// Whether `item` is one of `agent`'s messages waiting for memory.
    pub(super) fn waits(&self, agent: AgentId, item: &ItemId) -> bool {
        self.line
            .iter()
            .any(|(waiting, message)| waiting == agent && message.item == *item)
    }

    /// What `agent` uses, as clients were last sent it.
    pub(super) fn shown(&self, agent: AgentId) -> Option<&AgentUsage> {
        self.shown.get(&agent)
    }
}

impl Manager {
    /// Whether a CLI for `leads` starts at a lower priority: unless one of
    /// them has Full speed on.
    pub(super) fn low_priority(&self, leads: &[AgentId]) -> bool {
        !leads.iter().any(|lead| self.hub.inbox(*lead).full_speed)
    }

    /// Takes in a reading of what agents use: decides what low memory
    /// asks for and does it, moves the line, applies the caps and shows
    /// the usage.
    pub(super) async fn usage(&mut self, mut reading: Reading) {
        reading
            .agents
            .retain(|agent, _| self.held.contains_key(agent));
        reading
            .owned
            .retain(|agent, _| self.held.contains_key(agent));
        let limits = self.device_settings().agent_limits;
        let device = decide::Device {
            mode: limits.memory_mode,
            cap: limits.memory_cap(),
            pressure: reading.device.pressure,
            agents: reading.device.agents,
        };
        let agents: Vec<decide::Agent> = reading
            .agents
            .iter()
            .filter_map(|(lead, usage)| self.as_decided(*lead, usage))
            .collect();
        let decision = decide::decide(&device, &agents, reading.at_ms);
        if self.winding.is_none() {
            self.relieve(&decision, reading.at_ms).await;
        }
        self.memory.decision = decision;
        let mut pids: Vec<(u32, u64)> = reading
            .owned
            .values()
            .flatten()
            .map(|owned| (owned.pid, owned.start))
            .collect();
        pids.sort_unstable();
        pids.dedup();
        self.memory.caps_unavailable = self
            .memory
            .cgroup
            .apply(limits.cores, limits.memory_cap(), &pids)
            .err();
        let live: HashSet<(u32, u64)> = pids.into_iter().collect();
        self.memory.silenced.retain(|key| live.contains(key));
        let open: HashSet<Cleared> = reading
            .agents
            .iter()
            .flat_map(|(lead, usage)| {
                usage.runaways.iter().map(|runaway| {
                    let process = &runaway.process;
                    (*lead, runaway.kind, process.pid, process.start)
                })
            })
            .collect();
        self.memory.cleared.retain(|key| open.contains(key));
        let hub = &self.hub;
        self.memory
            .own
            .retain(|agent, _| hub.reported(*agent).is_some());
        self.memory.reading = Some(reading);
        self.move_line();
        self.show_usage();
    }

    /// One held agent as the decision sees it. Agents in containers aren't
    /// measured here.
    fn as_decided(&self, lead: AgentId, usage: &AgentUsage) -> Option<decide::Agent> {
        let held = self.held.get(&lead)?;
        if held.guest.is_some() {
            return None;
        }
        let inbox = self.hub.inbox(lead);
        let session = self
            .running_hold(lead)
            .filter(|session| !self.in_use(lead, *session));
        Some(decide::Agent {
            agent: lead,
            memory: usage.memory,
            cli: usage.cli,
            limit: inbox.memory_limit,
            keep_loaded: inbox.keep_loaded,
            idle: session.is_some(),
            idle_since: session.and_then(|session| self.idle_since(lead, session)),
        })
    }

    /// Releases the idle CLIs the decision names, closes idle test leases
    /// when it says so, and restarts idle CLIs whose Full speed changed.
    async fn relieve(&mut self, decision: &Decision, now_ms: u64) {
        let settling = decision.frees.is_none()
            && self
                .memory
                .released_at
                .is_some_and(|at| at.saturating_add(SETTLE_MS) > now_ms);
        let mut released = false;
        for (lead, why) in &decision.release {
            if *why == Why::Idle && settling {
                continue;
            }
            let Some(session) = self.running_hold(*lead) else {
                continue;
            };
            if self.in_use(*lead, session) {
                continue;
            }
            info!(%lead, ?why, "memory is short, so an idle agent's CLI stops");
            if *why == Why::Idle {
                self.memory.released_at = Some(now_ms);
            }
            self.release(*lead, session).await;
            released = true;
        }
        if released {
            self.stop_unused_servers(None);
        }
        if decision.close_leases {
            crate::leases::close_idle(Duration::from_millis(decide::SOONER_MS));
        }
        self.restart_for_priority().await;
    }

    /// Restarts each idle CLI that started at another priority than its
    /// agent's Full speed switch asks for now, so the switch applies. A
    /// normal user can't raise a priority back, so only a new CLI can.
    async fn restart_for_priority(&mut self) {
        let leads: Vec<AgentId> = self
            .held
            .iter()
            .filter(|(_, held)| held.guest.is_none() && held.own_process())
            .map(|(lead, _)| *lead)
            .collect();
        for lead in leads {
            let Some(session) = self.running_hold(lead) else {
                continue;
            };
            let started_low = self
                .holds
                .get(&session)
                .and_then(|hold| hold.record.low_priority);
            let Some(started_low) = started_low else {
                continue;
            };
            if started_low == self.low_priority(&[lead]) || self.in_use(lead, session) {
                continue;
            }
            info!(%lead, "restarting an idle CLI so its Full speed switch applies");
            self.release(lead, session).await;
        }
    }

    /// Whether a message to `lead` in `mode` waits in line: one that starts
    /// a new turn, while every new turn waits, the agent is past its own
    /// limit, or it already waits. Agents in containers and the dispatcher
    /// never wait.
    pub(super) fn waits_for_memory(&self, lead: AgentId, mode: SendMode) -> bool {
        let Some(held) = self.held.get(&lead) else {
            return false;
        };
        if held.guest.is_some() || self.is_dispatcher(lead) {
            return false;
        }
        let new_turn = mode == SendMode::Queue || !self.mid_turn(lead);
        let memory = &self.memory;
        new_turn
            && (memory.line.has(lead)
                || memory.decision.line
                || memory.decision.hold.contains(&lead))
    }

    /// Puts your message to `lead` in line for memory, shown as a queued
    /// message until it starts. `key` is the request it came under.
    pub(super) fn line_up(&mut self, key: IdempotencyKey, lead: AgentId, message: Message) {
        let item = self.queued_item(lead, &message, FOR_MEMORY);
        let id = item.id.clone();
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
        // Your words reach the agent with the message, under its own key.
        let later = internal_key();
        self.owner_words.rekey(key, later);
        self.memory.line.push(
            lead,
            Waiting {
                item: id,
                key: later,
                message,
            },
        );
        info!(agent = %lead, "a new turn waits for memory");
        self.message_sent(lead);
        self.show_usage();
    }

    /// A message `maxd` keeps until its agent can take it, as the timeline
    /// shows it: queued. `what` starts its ID, which tells clients what it
    /// waits for.
    pub(super) fn queued_item(&self, lead: AgentId, message: &Message, what: &str) -> TimelineItem {
        TimelineItem {
            id: ItemId(format!("{what}{}", Uuid::now_v7())),
            agent: lead,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Pending,
            started_at: Some(self.clock.wall()),
            completed_at: None,
            body: ItemBody::UserMessage {
                text: message.text.clone(),
                attachments: message
                    .attachments
                    .iter()
                    .map(|staged| staged.attachment.clone())
                    .collect(),
                refs: message.refs.clone(),
                delivery: Delivery::Queued,
            },
        }
    }

    /// Takes a message out of the line, as a cancel does.
    pub(super) fn cancel_waiting(&mut self, lead: AgentId, item: &ItemId) -> ActionOutcome {
        if let Some(waiting) = self
            .memory
            .line
            .take_one(lead, |waiting| waiting.item == *item)
        {
            self.owner_words.done(waiting.key);
        }
        let outcome = self.cancel_parked(lead, item);
        self.show_usage();
        outcome
    }

    /// Starts an agent's waiting turn now, ahead of the line, or ahead of
    /// its worktree's setup command.
    pub(super) fn start_now(&mut self, agent: AgentId) -> ActionOutcome {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return ActionOutcome::UnknownAgent;
        }
        if self.skip_setup(lead) {
            info!(%lead, "an agent starts before its setup command ended, as you asked");
            return ActionOutcome::Done;
        }
        let Some(waiting) = self.memory.line.take(lead) else {
            return refused(NOT_WAITING);
        };
        info!(%lead, "a turn that waited for memory starts now, as you asked");
        self.start_waiting(lead, waiting);
        ActionOutcome::Done
    }

    /// Lets the next agent in line start, once memory is no longer short
    /// for it. One a reading, so what it uses shows before the next goes.
    /// An agent that's gone leaves the line, and one you stopped leaves it
    /// with its messages queued, as a stopped agent's are.
    fn move_line(&mut self) {
        let gone: Vec<(AgentId, IdempotencyKey)> = self
            .memory
            .line
            .iter()
            .filter(|(lead, _)| {
                self.held
                    .get(lead)
                    .is_none_or(|held| held.paused == Some(PauseReason::ByYou))
            })
            .map(|(lead, waiting)| (lead, waiting.key))
            .collect();
        for (_, key) in &gone {
            self.owner_words.done(*key);
        }
        if !gone.is_empty() {
            let gone: HashSet<AgentId> = gone.into_iter().map(|(lead, _)| lead).collect();
            self.memory.line.retain(|lead| !gone.contains(&lead));
        }
        if self.memory.decision.line || self.winding.is_some() {
            return;
        }
        let hold = &self.memory.decision.hold;
        let Some((lead, waiting)) = self.memory.line.next(|lead| hold.contains(&lead)) else {
            return;
        };
        info!(%lead, "memory freed up, so a turn that waited starts");
        self.start_waiting(lead, waiting);
    }

    /// Sends an agent's messages that waited for memory, in the order
    /// you sent them.
    fn start_waiting(&mut self, lead: AgentId, waiting: Vec<Waiting>) {
        let removed = waiting
            .iter()
            .map(|waiting| {
                let id = waiting.item.clone();
                (lead, TimelineEvent::Remove { id })
            })
            .collect();
        self.timeline_events(removed);
        for waiting in waiting {
            self.internal.insert(waiting.key, Internal::Plain);
            self.owner_words.reached(waiting.key, lead);
            self.send_now(waiting.key, lead, waiting.message, SendMode::Queue);
        }
        self.show_usage();
    }

    /// Stops a process an agent started, when you ask: it's asked to end,
    /// then ended 5 seconds later if it's still there. Only a process the
    /// last reading put down to the agent, named by its ID and start, and
    /// never the agent's CLI.
    pub(super) fn stop_process(&mut self, agent: AgentId, pid: u32, start: u64) -> ActionOutcome {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return ActionOutcome::UnknownAgent;
        }
        let owned = self
            .memory
            .reading
            .as_ref()
            .and_then(|reading| reading.owned(lead, pid, start));
        let Some(owned) = owned else {
            return refused(NOT_ITS);
        };
        if owned.cli {
            return refused(ITS_CLI);
        }
        info!(%lead, pid, "stopping a process of the agent's, as you asked");
        match stop::stop(pid, start, stop::GRACE) {
            Ok(()) => ActionOutcome::Done,
            Err(reason) => refused(reason),
        }
    }

    /// Lets a runaway process run: it raises no runaway again for the rest
    /// of its life.
    pub(super) fn let_process_run(
        &mut self,
        agent: AgentId,
        pid: u32,
        start: u64,
    ) -> ActionOutcome {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return ActionOutcome::UnknownAgent;
        }
        let owned = self
            .memory
            .reading
            .as_ref()
            .and_then(|reading| reading.owned(lead, pid, start));
        if owned.is_none() {
            return refused(NOT_ITS);
        }
        self.memory.silenced.insert((pid, start));
        self.show_usage();
        ActionOutcome::Done
    }

    /// Clears a runaway from the bell on every device, while it lasts. One
    /// that's already over needs no clear, so that's done too.
    pub(super) fn clear_runaway(
        &mut self,
        agent: AgentId,
        kind: RunawayKind,
        pid: u32,
        start: u64,
    ) -> ActionOutcome {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return ActionOutcome::UnknownAgent;
        }
        if self.memory.cleared.insert((lead, kind, pid, start)) {
            self.show_usage();
        }
        ActionOutcome::Done
    }

    /// Whether a dispatcher's change lets agents use more memory or CPU
    /// than you last set, so it asks you first. On another device, where
    /// this one can't see what you set, each change that may loosen a
    /// limit asks.
    pub(super) fn loosens(&self, step: &PlanStep) -> bool {
        let PlanStep::Admin { device, action } = step else {
            return false;
        };
        let here = *device == self.device;
        match action {
            AdminAction::SetInbox { agent, change } if here => {
                let now = self.hub.inbox(*agent);
                let next = inbox::apply(&now, change, self.clock.wall());
                let own = self
                    .memory
                    .own
                    .get(agent)
                    .copied()
                    .unwrap_or_else(|| AgentRoom::of(&now));
                AgentRoom::of(&next).looser_than(&own)
            }
            AdminAction::SetInbox { change, .. } => matches!(
                change,
                InboxChange::MemoryLimit { .. }
                    | InboxChange::KeepLoaded { on: true }
                    | InboxChange::FullSpeed { on: true }
                    | InboxChange::Restore { .. }
            ),
            AdminAction::ChangeSettings { changes } => changes.iter().any(|change| match change {
                DeviceSettingChange::AgentLimits { value } if here => {
                    let own = self
                        .memory
                        .own_device
                        .clone()
                        .unwrap_or_else(|| self.device_settings().agent_limits);
                    admin::looser_limits(value, &own)
                }
                DeviceSettingChange::AgentLimits { .. } => true,
                _ => false,
            }),
            _ => false,
        }
    }

    /// Notes who last changed `agent`'s limits, from what they were
    /// `before` the request under `key`. One the dispatcher made at once
    /// keeps what you set, and one you made or confirmed becomes it.
    pub(super) fn note_room(&mut self, key: IdempotencyKey, agent: AgentId, before: AgentRoom) {
        let now = AgentRoom::of(&self.hub.inbox(agent));
        if now == before {
            return;
        }
        if self.dispatcher_made(key) {
            let own = *self.memory.own.entry(agent).or_insert(before);
            if own == now {
                self.memory.own.remove(&agent);
            }
        } else {
            self.memory.own.remove(&agent);
        }
    }

    /// Notes who last changed the device's agent limits, as
    /// [`Self::note_room`] does for an agent's.
    pub(super) fn note_device_limits(&mut self, key: IdempotencyKey, before: AgentLimits) {
        let now = self.device_settings().agent_limits;
        if now == before {
            return;
        }
        if self.dispatcher_made(key) {
            let own = self.memory.own_device.get_or_insert(before);
            if *own == now {
                self.memory.own_device = None;
            }
        } else {
            self.memory.own_device = None;
        }
    }

    /// Sends each agent's usage, and the device's memory, that moved far
    /// enough since clients last had it.
    fn show_usage(&mut self) {
        let Some(reading) = &self.memory.reading else {
            return;
        };
        let memory = &self.memory;
        let mut next: HashMap<AgentId, AgentUsage> = reading
            .agents
            .iter()
            .filter(|(lead, _)| self.held.contains_key(lead))
            .map(|(lead, usage)| {
                let mut usage = usage.clone();
                usage.runaways.retain(|runaway| {
                    let process = &runaway.process;
                    !memory.silenced.contains(&(process.pid, process.start))
                });
                for runaway in &mut usage.runaways {
                    let process = &runaway.process;
                    let key = (*lead, runaway.kind, process.pid, process.start);
                    runaway.cleared = memory.cleared.contains(&key);
                }
                (*lead, usage)
            })
            .collect();
        for (lead, _) in memory.line.iter() {
            next.entry(lead).or_default();
        }
        for (lead, usage) in &mut next {
            usage.waiting = memory.line.place(*lead).map(|place| MemoryWait {
                place,
                frees: memory.decision.frees,
            });
        }
        let mut device = reading.device.clone();
        device.waiting = u32::try_from(memory.line.len()).unwrap_or(u32::MAX);
        device.caps_unavailable.clone_from(&memory.caps_unavailable);
        device.cores = cores();
        let leads: HashSet<AgentId> = next.keys().chain(memory.shown.keys()).copied().collect();
        for lead in leads {
            let usage = next.remove(&lead);
            if !measure::moved(self.memory.shown.get(&lead), usage.as_ref()) {
                continue;
            }
            match usage {
                Some(usage) => self.memory.shown.insert(lead, usage),
                None => self.memory.shown.remove(&lead),
            };
            self.publish(lead);
        }
        self.show_device(device);
    }

    /// Puts the device's memory on this device's record, when it moved far
    /// enough from what the record has.
    fn show_device(&self, limits: DeviceLimits) {
        let mut device = match self.hub.get(&EntityKey::Device(self.device)) {
            Some(Entity::Device(device)) => device,
            _ => self.hub.device().clone(),
        };
        if !measure::device_moved(device.limits.as_ref(), &limits) {
            return;
        }
        device.limits = Some(limits);
        self.hub.apply([Change::Upsert {
            value: Entity::Device(device),
        }]);
    }
}

/// How many cores the device gives `maxd`, read once.
fn cores() -> u32 {
    static CORES: OnceLock<u32> = OnceLock::new();
    *CORES.get_or_init(|| {
        std::thread::available_parallelism()
            .map_or(0, |n| u32::try_from(n.get()).unwrap_or(u32::MAX))
    })
}
