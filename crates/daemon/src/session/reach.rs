// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How far an agent reaches other agents, and the control you give one
//! with a pill. A call that names agents passes when each is in the
//! caller's own tree (the agents it started, and theirs), when the
//! caller's grant reaches it, or when a pill you sent gives the caller
//! control of it. Read covers reading, listing and waiting; control covers
//! messages, interrupts, stops and moves.
//!
//! The holder of a grant whose call misses asks you on a card in its feed:
//! Allow once lets the call go, a time limit lets it reach the agent until
//! the time you pick, Always adds the agent to the grant's picks at the
//! level the call needs, and Deny refuses it. While the device asks, an
//! agent without a grant asks too, and a time limit or Always gives it a
//! grant that reaches only what you allowed. A card about an agent you
//! never named in a message to the holder warns more, puts Deny first and
//! offers nothing past this call. An agent the holder started reaches only
//! its own tree and gets a plain refusal, as does a key or a task's run.
//! Cards live in memory, as the container cards do.
//!
//! Control you give with a pill comes only from your own app, never from a
//! tool, the dispatcher, a task, a webhook or a key. It's kept as a pick
//! on the holder's grant, or on a grant of its own that reaches nothing
//! else, until you take it back, the reply to your message ends, or either
//! agent is deleted.

use std::time::Duration;

use jiff::tz::TimeZone;
use maxhq_core::agents::{self as rules, holds_only_pills, mode_title, Ask, Refusal, Target};
use maxhq_core::tools::agents::WAIT;
use maxhq_core::tools::Call;
use maxhq_protocol::agents::{
    AccessLevel, Actor, AgentControls, ControlGrant, ControlUntil, Permission, Pick, PickTarget,
    PillGrant, Reach, Timed, TimedRight,
};
use maxhq_protocol::attention::{AnswerOutcome, AttentionAnswer, AttentionKind, AttentionOption};
use maxhq_protocol::context::InlineRef;
use maxhq_protocol::ids::{AgentId, AttentionId, ClientId, DeviceId, PermissionId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Agent, PermissionMode};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::tasks::Maker;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{
    Consent, ConsentFact, Delivery, ItemBody, Question, QuestionOption, ReachAct, ReachAsk,
    ReachNamed, TimelineItem,
};
use tracing::warn;

use super::access::{answer_label, card_answer, timed_options, until_after, Answer, MAX_MINUTES};
use super::agent_tools::{Calling, ONLY_THE_USER};
use super::consent::Pending;
use super::{refused, Manager};
use crate::drive::codex::requests::visible;

/// The card's question, which clients know it by.
pub const QUESTION: &str = "agent-reach";
/// Lets the one call go.
pub const ALLOW_ONCE: &str = "Allow once";
/// Refuses the one call.
pub const DENY: &str = "Deny";
/// The notification's button that lets the one call go.
pub const ALLOW_ONCE_ID: &str = "allow_once";
/// The notification's button that refuses it.
pub const DENY_ID: &str = "deny";

/// What a call reads when you say no.
const DENIED: &str = "The user didn't let you reach that agent.";
/// What a call reads when nobody answered in time.
const UNANSWERED: &str = "The user didn't answer in time, so this call to another agent didn't go.";
/// What a call reads while a card of its caller's waits.
const ONE_AT_A_TIME: &str =
    "You already asked the user to reach another agent. Wait for that answer first.";
/// What a grant of control reads from anything but your own app.
const ONLY_YOU: &str = "Only you can let one agent control another, from MaxHQ itself.";
/// What a grant of control on the target's device reads before the
/// holder's has it.
const HOLDER_FIRST: &str = "Send this to the holder's device first.";
/// What a grant of control reads on a device that runs neither agent.
const NEITHER_HERE: &str = "Neither agent runs on this device.";
/// What a grant of an agent's control to itself reads.
const ITSELF: &str = "An agent already controls itself.";
/// What a grant of control the dispatcher would hold reads.
const NOT_THE_DISPATCHER: &str = "MaxHQ's dispatcher doesn't take control of agents this way.";
/// What a grant on the target's device reads when the permission is
/// another agent's.
const NOT_THEIRS: &str = "That permission belongs to another agent.";

/// How long before a grant a message that names the target may have gone
/// and still end it with its reply, for clocks a little apart.
const SENT_SLACK_MS: u64 = 10_000;
/// The most of a message a card quotes.
const QUOTE_CHARS: usize = 600;
/// The most a card's line in the inbox and its notification say.
const SUMMARY_CHARS: usize = 200;

/// Reads every pill in `refs` at read, for a message or start that isn't
/// your own.
pub(super) fn read_only(refs: &mut [InlineRef]) {
    for inline in refs {
        inline.to_read();
    }
}

/// What a call needs of the agents it names.
#[derive(Clone, Debug)]
pub(super) struct Need {
    /// The device the agents run on.
    pub(super) device: DeviceId,
    /// Read or control.
    pub(super) level: AccessLevel,
    /// What the call does, for a card.
    pub(super) act: ReachAct,
    /// The agents, as the check sees them.
    pub(super) targets: Vec<Target>,
}

impl Need {
    /// The call, as the check asks it.
    pub(super) fn ask(&self) -> Ask<'_> {
        Ask::Act {
            device: self.device,
            level: self.level,
            targets: &self.targets,
        }
    }
}

/// A card waiting for your answer, and the call it holds.
pub(super) struct ReachAsking {
    event: AttentionId,
    item: TimelineItem,
    pending: Pending,
    /// The caller's lead.
    pub(super) lead: AgentId,
    /// The agent it asks to reach.
    target: AgentId,
    /// Where that agent runs.
    device: DeviceId,
    /// What the call needs.
    level: AccessLevel,
    /// The Always option's label, when the card offers it.
    always: Option<String>,
    /// The grant Always adds the agent to: the caller's own, or the one
    /// an agent without a grant gets.
    permission: PermissionId,
    pub(super) until: std::time::Instant,
}

impl Manager {
    /// What `call` needs of the agents it names, on `device`.
    pub(super) fn reach_need(&self, caller: Calling, call: &Call, device: DeviceId) -> Need {
        let target = |agent| self.reach_target(caller, agent, device, false);
        let (level, act, mut targets) = match call {
            Call::SendAgent(message) => (
                AccessLevel::Control,
                ReachAct::Message,
                vec![target(message.agent)],
            ),
            Call::InterruptAgent(stop) => (
                AccessLevel::Control,
                if stop.stop {
                    ReachAct::Stop
                } else {
                    ReachAct::Interrupt
                },
                vec![target(stop.agent)],
            ),
            Call::WaitAgent(wait) => (
                AccessLevel::Read,
                ReachAct::Read,
                wait.agents.iter().map(|agent| target(*agent)).collect(),
            ),
            Call::ReadAgent(read) => (
                AccessLevel::Read,
                ReachAct::Read,
                self.read_by_id(caller.agent, read)
                    .map(target)
                    .into_iter()
                    .collect(),
            ),
            Call::StartAgent(start) => (
                AccessLevel::Read,
                ReachAct::Read,
                start.context_from.map(target).into_iter().collect(),
            ),
            // A move runs here, on the caller's home, whatever device the
            // agent leaves, so that device's copy never checks it.
            Call::MoveAgent(asked) => {
                let from = asked.device.unwrap_or(self.device);
                let agent = asked.agent.into_iter();
                return Need {
                    device: from,
                    level: AccessLevel::Control,
                    act: ReachAct::Move,
                    targets: agent
                        .map(|agent| self.reach_target(caller, agent, from, true))
                        .collect(),
                };
            }
            _ => (AccessLevel::Read, ReachAct::Read, Vec::new()),
        };
        // An agent you pinned in a message to the caller, it may read.
        if level == AccessLevel::Read
            && let Some(lead) = caller.agent
        {
            for target in &mut targets {
                target.own |= self.pinned(lead, target.agent).is_some();
            }
        }
        Need {
            device,
            level,
            act,
            targets,
        }
    }

    /// `agent` on `device`, as the reach check sees it from `caller`. An
    /// agent on another device is that device's to check, which it does
    /// with its own copy of the permission, unless `strict`: a move runs
    /// here, so this device checks it with what it knows.
    pub(super) fn reach_target(
        &self,
        caller: Calling,
        agent: AgentId,
        device: DeviceId,
        strict: bool,
    ) -> Target {
        let pass = |agent| {
            caller
                .agent
                .is_some_and(|lead| self.agent_tools.passes.contains(&(lead, agent)))
        };
        if device != self.device {
            return Target {
                agent,
                project: None,
                own: pass(agent) || !strict || self.in_own_tree(caller, agent),
            };
        }
        let agent = self.lead_of(agent);
        let project = self
            .agent_now(agent)
            .and_then(|found| self.project_in(found.workspace));
        Target {
            agent,
            project,
            own: pass(agent) || self.in_own_tree(caller, agent),
        }
    }

    /// Whether `agent` is the caller, or one it started, or one those
    /// started. A task's run counts the agent that made the task as well.
    pub(super) fn in_own_tree(&self, caller: Calling, agent: AgentId) -> bool {
        let lead = |actor: Actor| match actor {
            Actor::Agent { agent } => Actor::Agent {
                agent: self.lead_of(agent),
            },
            other => other,
        };
        let mut roots = vec![lead(caller.actor)];
        if let Actor::Task { task } = caller.actor
            && let Some(Maker::Tools { origin }) = self.task_maker(task)
        {
            roots.push(lead(origin.by));
        }
        let mut at = lead(Actor::Agent { agent });
        // Deep enough for any tree; a loop can't hold the call up.
        for _ in 0..256 {
            if roots.contains(&at) {
                return true;
            }
            let by = match at {
                Actor::Agent { agent } => self
                    .agent_now(agent)
                    .and_then(|found| found.origin)
                    .map(|origin| origin.by),
                Actor::Task { task } => match self.task_maker(task) {
                    Some(Maker::Tools { origin }) => Some(origin.by),
                    _ => None,
                },
                Actor::Key { .. } => None,
            };
            let Some(by) = by else {
                return false;
            };
            at = lead(by);
        }
        false
    }

    /// When you last pinned `target` in a message to `lead` that went, and
    /// at what level, or none.
    pub(super) fn pinned(&self, lead: AgentId, target: AgentId) -> Option<ReachNamed> {
        let timeline = self.timelines.get(&lead)?;
        // Messages with pills stay in memory. What a fork copied you said
        // to another agent.
        let yours =
            (timeline.kept().rev()).take_while(|item| !matches!(item.body, ItemBody::Fork { .. }));
        yours.into_iter().find_map(|item| {
            let ItemBody::UserMessage { refs, delivery, .. } = &item.body else {
                return None;
            };
            if !matches!(delivery, Delivery::Sent | Delivery::Steer) {
                return None;
            }
            let level = refs
                .iter()
                .filter_map(|inline| match inline {
                    InlineRef::Agent { agent, level, .. }
                        if *agent == target || self.lead_of(*agent) == target =>
                    {
                        Some(*level)
                    }
                    _ => None,
                })
                .max()?;
            Some(ReachNamed {
                at: item.started_at.unwrap_or(Timestamp(0)),
                level,
            })
        })
    }

    /// The grant that carries only the pills you gave an agent caller,
    /// apart from the one it calls under, and the caller as its holder.
    pub(super) fn pill_permission(&self, caller: Calling) -> Option<(Permission, Calling)> {
        let Actor::Agent { .. } = caller.actor else {
            return None;
        };
        let pills = self.agent_tools.permissions.values().find(|permission| {
            permission.holder == caller.actor
                && holds_only_pills(permission)
                && Some(permission.id) != caller.permission
        })?;
        let lifted = Calling {
            permission: Some(pills.id),
            level: 0,
            ..caller
        };
        Some((pills.clone(), lifted))
    }

    /// Keeps that the caller's lead read `target`'s output last.
    pub(super) fn note_read(&mut self, caller: Option<AgentId>, target: Option<AgentId>) {
        let (Some(caller), Some(target)) = (caller, target) else {
            return;
        };
        let lead = self.lead_of(caller);
        let target = self.lead_of(target);
        if lead != target {
            self.agent_tools.last_read.insert(lead, target);
        }
    }

    /// Forgets the calls you let past `lead`'s reach once.
    pub(super) fn drop_passes(&mut self, lead: Option<AgentId>) {
        if let Some(lead) = lead {
            self.agent_tools
                .passes
                .retain(|(caller, _)| *caller != lead);
        }
    }

    /// The mode an agent runs in, as far as this device knows.
    fn mode_of(&self, agent: AgentId) -> Option<PermissionMode> {
        if let Some(held) = self.held.get(&agent) {
            return Some(held.mode);
        }
        let permission = self.agent_now(agent)?.permission?;
        Some(permission.effective.unwrap_or(permission.requested))
    }

    /// Refuses a call past its caller's reach, or holds it for your answer
    /// when the caller holds the grant and the agent runs here. Only one
    /// card of a caller's waits at a time.
    pub(super) fn refuse_reach(
        &mut self,
        refusal: Refusal,
        pending: Pending,
        permission: &Permission,
        need: &Need,
    ) {
        let Refusal::OutOfReach { agent, has, .. } = refusal else {
            return self.reply_now(pending.reply, Err(refusal.to_string()));
        };
        let here = need.device == self.device;
        if here && self.agent_now(agent).is_none() {
            let reason = format!("There's no agent here with id {agent}.");
            return self.reply_now(pending.reply, Err(reason));
        }
        let caller = pending.caller;
        let stored = self.agent_tools.permissions.contains_key(&permission.id);
        let asked = !stored && self.access_asker(caller, permission).is_some();
        let asks = refusal.asks()
            && permission.holder == caller.actor
            && !holds_only_pills(permission)
            && permission.id != rules::read_right_id()
            && (stored || asked)
            && (here || need.act == ReachAct::Move);
        let feed = caller
            .agent
            .filter(|_| asks)
            .and_then(|_| self.feed_of_actor(caller.actor));
        let Some(lead) = feed else {
            return self.reply_now(pending.reply, Err(refusal.to_string()));
        };
        if self.asks_already(lead) {
            return self.reply_now(pending.reply, Err(ONE_AT_A_TIME.into()));
        }
        let message = match &pending.call {
            Call::SendAgent(message) => Some(quote(&visible(&message.text))),
            _ => None,
        };
        let named = self.pinned(lead, agent);
        let ask = ReachAsk {
            caller: self.agent_title(lead),
            agent,
            target: self
                .agent_now(agent)
                .map_or_else(|| "an agent".to_owned(), |found| visible(&found.title)),
            act: need.act,
            level: need.level,
            mode: self.mode_of(agent),
            device: self.booked_name(need.device),
            elsewhere: !here,
            named,
            read_last: (self.agent_tools.last_read.get(&lead))
                .filter(|read| **read != agent)
                .map(|read| self.agent_title(*read)),
            message,
            picked: permission.reach() == Reach::Picked,
            has,
            timed: named.is_some(),
            granted: stored,
        };
        let always = ask.named.is_some().then(|| always_label(&ask));
        let question = reach_question(&ask, always.as_deref(), &TimeZone::system());
        let options = card_options(ask.named.is_some());
        let summary = reach_summary(&ask);
        let (event, item) = self.open_card(
            lead,
            QUESTION,
            summary,
            question,
            AttentionKind::Permission,
            options,
        );
        self.agent_tools.reach_asks.push(ReachAsking {
            event,
            item,
            pending,
            lead,
            target: agent,
            device: need.device,
            level: need.level,
            always,
            permission: permission.id,
            until: self.clock.now() + Duration::from_secs(WAIT),
        });
    }

    /// Whether an event is a card about an agent's reach.
    pub(super) fn is_reach_card(&self, event: AttentionId) -> bool {
        self.agent_tools.reach_asks.iter().any(|a| a.event == event)
    }

    /// Answers a card about an agent's reach. Only a person can, so an
    /// agent's tool route hears there's no such event, and an answer the
    /// card doesn't offer leaves it open. A notification's buttons send
    /// Allow once, For 1 hour or Deny. Always widens the grant for good, so
    /// a phone whose switch is off can't pick it, as it can't give control;
    /// a time limit ends by itself, so it can.
    pub(super) fn answer_reach_card(
        &mut self,
        conn: u64,
        key: maxhq_protocol::ids::IdempotencyKey,
        event: AttentionId,
        answer: &AttentionAnswer,
        by: ClientId,
    ) -> AnswerOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let Some(index) = (self.agent_tools.reach_asks.iter())
            .position(|asking| asking.event == event)
            .filter(|_| person)
        else {
            return AnswerOutcome::UnknownEvent;
        };
        let always = self.agent_tools.reach_asks[index].always.clone();
        let Some(pick) = card_answer(answer, QUESTION, always.as_deref()) else {
            return AnswerOutcome::UnknownEvent;
        };
        if pick == Answer::Always && self.held_back(conn) {
            return AnswerOutcome::UnknownEvent;
        }
        let asking = self.agent_tools.reach_asks.swap_remove(index);
        self.record_answer(event, key, by);
        let label = answer_label(pick, always.as_deref().unwrap_or_default());
        self.close_timed_card(asking.event, asking.item, QUESTION, Some(vec![label]));
        let (permission, target, device, level) = (
            asking.permission,
            asking.target,
            asking.device,
            asking.level,
        );
        match pick {
            Answer::Deny => {
                self.drop_passes(Some(asking.lead));
                self.reply_now(asking.pending.reply, Err(DENIED.into()));
                return AnswerOutcome::Accepted;
            }
            Answer::Once => {}
            Answer::For(minutes) => {
                let mut kept = self.kept_grant(Some(permission), asking.lead);
                let until = until_after(self.clock.wall(), minutes.min(MAX_MINUTES));
                let right = Timed::Agent {
                    agent: target,
                    device,
                    level,
                };
                rules::add_timed(&mut kept, right, until);
                if let ActionOutcome::Refused { reason } = self.grant(kept) {
                    warn!(%reason, %permission, "couldn't let the agent reach another for a time");
                }
            }
            Answer::Always => self.keep_pick(permission, asking.lead, target, device, level),
        }
        self.agent_tools.passes.insert((asking.lead, asking.target));
        let Pending {
            reply,
            caller,
            call,
            raw,
        } = asking.pending;
        self.run_agent_call(reply, caller, call, raw, false);
        AnswerOutcome::Accepted
    }

    /// Takes back `lead`'s cards, as [`Manager::withdraw_cards`] does.
    pub(super) fn withdraw_reach_cards(&mut self, lead: AgentId) {
        let ended: Vec<ReachAsking> = (self.agent_tools.reach_asks)
            .extract_if(.., |asking| asking.lead == lead)
            .collect();
        for asking in ended {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.drop_passes(Some(asking.lead));
            self.reply_now(asking.pending.reply, Err(super::consent::STOPPED.into()));
        }
    }

    /// Refuses the calls whose cards nobody answered in time.
    pub(super) fn expire_reach_cards(&mut self) {
        let now = self.clock.now();
        let ended: Vec<ReachAsking> = self
            .agent_tools
            .reach_asks
            .extract_if(.., |asking| asking.until <= now)
            .collect();
        for asking in ended {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.drop_passes(Some(asking.lead));
            self.reply_now(asking.pending.reply, Err(UNANSWERED.into()));
        }
    }

    /// Adds `agent` on `device` to a grant's picks at `level`, as Always
    /// does: the caller's own, or for `lead` without one, the one it gets.
    /// A grant that reaches only its own agents now reaches the ones you
    /// picked too, so the picks it kept while they didn't count go, and only
    /// the one you allowed counts.
    fn keep_pick(
        &mut self,
        permission: PermissionId,
        lead: AgentId,
        agent: AgentId,
        device: DeviceId,
        level: AccessLevel,
    ) {
        let mut kept = self.kept_grant(Some(permission), lead);
        match kept.reach() {
            Reach::All => return,
            Reach::Own => {
                kept.reach = Some(Reach::Picked);
                kept.picks.retain(|pick| pick.pill.is_some());
            }
            Reach::Picked => {}
        }
        let target = PickTarget::Agent { agent, device };
        match (kept.picks.iter_mut()).find(|pick| pick.pill.is_none() && pick.target == target) {
            Some(pick) => pick.level = pick.level.max(level),
            None => kept.picks.push(Pick {
                target,
                level,
                pill: None,
            }),
        }
        if let ActionOutcome::Refused { reason } = self.grant(kept) {
            warn!(%reason, %permission, "couldn't keep the agent on the permission");
        }
    }

    /// Whether a connection is your own app, signed in as a person rather
    /// than as an agent or a key.
    pub(super) fn person_app(&self, conn: u64) -> bool {
        self.clients.get(&conn).is_some_and(|viewer| viewer.person)
            && !self.agent_tools.signed_in(conn)
    }

    /// Gives `holder` control of `target` with a pill. On the holder's
    /// device, it goes on the holder's grant, or on one of its own that
    /// reaches nothing else; on the target's device, on its copy of that
    /// grant, which `permission` names, so a call the holder's device
    /// forwards finds it.
    pub(super) fn grant_control(
        &mut self,
        conn: u64,
        (holder, holder_device): (AgentId, DeviceId),
        (target, target_device): (AgentId, DeviceId),
        (until, message): (ControlUntil, Option<maxhq_protocol::ids::IdempotencyKey>),
        permission: Option<PermissionId>,
    ) -> ActionOutcome {
        if !self.person_app(conn) {
            return refused(ONLY_YOU);
        }
        let here = |device| device == self.device;
        let holder = if here(holder_device) {
            self.lead_of(holder)
        } else {
            holder
        };
        let target = if here(target_device) {
            self.lead_of(target)
        } else {
            target
        };
        if holder == target {
            return refused(ITSELF);
        }
        if here(target_device) {
            if self.agent_now(target).is_none() {
                return refused(format!("There's no agent here with id {target}."));
            }
            if self.is_dispatcher(target) {
                return refused(ONLY_THE_USER);
            }
        }
        let actor = Actor::Agent { agent: holder };
        let mut kept = if here(holder_device) {
            if !self.held.contains_key(&holder) {
                return refused(format!("There's no agent here with id {holder}."));
            }
            if self.is_dispatcher(holder) {
                return refused(NOT_THE_DISPATCHER);
            }
            (self.agent_tools.permissions.values())
                .filter(|permission| permission.holder == actor)
                .min_by_key(|permission| holds_only_pills(permission))
                .cloned()
                .unwrap_or_else(|| rules::pill_right(holder, self.device))
        } else if here(target_device) {
            let Some(id) = permission else {
                return refused(HOLDER_FIRST);
            };
            match self.agent_tools.permissions.get(&id) {
                Some(copy) if copy.holder == actor => copy.clone(),
                Some(_) => return refused(NOT_THEIRS),
                None => Permission {
                    id,
                    ..rules::pill_right(holder, holder_device)
                },
            }
        } else {
            return refused(NEITHER_HERE);
        };
        let pill = PillGrant {
            until,
            message,
            at: self.clock.wall(),
        };
        add_pill(&mut kept, target, target_device, pill);
        let id = kept.id;
        match self.grant(kept) {
            ActionOutcome::Done => ActionOutcome::Permissions {
                permissions: self
                    .agent_tools
                    .permissions
                    .get(&id)
                    .cloned()
                    .into_iter()
                    .collect(),
            },
            other => other,
        }
    }

    /// Takes back the control you gave `holder` of `target` with pills.
    pub(super) fn take_back_control(
        &mut self,
        conn: u64,
        holder: AgentId,
        target: AgentId,
    ) -> ActionOutcome {
        if !self.person_app(conn) {
            return refused(ONLY_YOU);
        }
        let actor = Actor::Agent {
            agent: self.lead_of(holder),
        };
        let target = self.lead_of(target);
        let pilled = |pick: &Pick| pick.pill.is_some() && pick.names_agent(target);
        let changed: Vec<Permission> = (self.agent_tools.permissions.values())
            .filter(|permission| permission.holder == actor && permission.picks.iter().any(pilled))
            .cloned()
            .collect();
        for mut permission in changed {
            permission.picks.retain(|pick| !pilled(pick));
            self.keep_picks(permission);
        }
        ActionOutcome::Done
    }

    /// Keeps a grant whose picks changed, or forgets it once it held only
    /// pills and has none left: the holder's own pill grant, or a copy kept
    /// for a target here.
    fn keep_picks(&mut self, permission: Permission) {
        let id = permission.id;
        let empty = match permission.holder {
            Actor::Agent { agent } => {
                holds_only_pills(&permission)
                    && permission.picks.is_empty()
                    && (id == rules::pill_right_id(agent)
                        || !permission.devices.contains(&self.device))
            }
            _ => false,
        };
        let outcome = if empty {
            self.revoke(id)
        } else {
            self.grant(permission)
        };
        if let ActionOutcome::Refused { reason } = outcome {
            warn!(%reason, permission = %id, "couldn't change the permission's picks");
        }
    }

    /// Stores a permission the app sent. Pills come only with
    /// [`Self::grant_control`], so the copy keeps its own and takes none
    /// from the app. Rights given for a time come only from cards, so the
    /// copy keeps its own and drops only those in `removed` that still
    /// match exactly: one a card gave or extended while the sheet was open
    /// stays. An app from before reach sends none, so the copy keeps the
    /// reach, picks and start switch it can't show; one from before test
    /// devices had a mode keeps the mode while its kinds stay as they were.
    pub(super) fn granted(
        &mut self,
        mut permission: Permission,
        removed: &[TimedRight],
    ) -> ActionOutcome {
        permission.picks.retain(|pick| pick.pill.is_none());
        permission.timed.clear();
        if let Some(old) = self.agent_tools.permissions.get(&permission.id) {
            if permission.tests.is_none() && permission.test_kinds == old.test_kinds {
                permission.tests = old.tests;
            }
            permission.timed = old
                .timed
                .iter()
                .filter(|kept| !removed.contains(kept))
                .cloned()
                .collect();
        }
        if let Some(old) = self.agent_tools.permissions.get(&permission.id) {
            if !permission.uses_reach() && old.uses_reach() {
                permission.reach = old.reach;
                permission.starts = old.starts;
                permission.picks.clone_from(&old.picks);
            } else {
                let pills = old.picks.iter().filter(|pick| pick.pill.is_some());
                permission.picks.extend(pills.cloned());
            }
        }
        self.grant(permission)
    }

    /// Ends the control that lasted until `agent`'s reply: once a turn of
    /// its ends after the message that gave it went. Control given with no
    /// message ends at the first turn's end.
    pub(super) fn reply_ended(&mut self, agent: AgentId) {
        if self.lead_of(agent) != agent || !self.held.contains_key(&agent) {
            return;
        }
        let actor = Actor::Agent { agent };
        let mut sent: Vec<(AgentId, Timestamp)> = Vec::new();
        if let Some(timeline) = self.timelines.get(&agent) {
            for item in timeline.kept() {
                let ItemBody::UserMessage { refs, delivery, .. } = &item.body else {
                    continue;
                };
                if !matches!(delivery, Delivery::Sent | Delivery::Steer) {
                    continue;
                }
                let at = item.started_at.unwrap_or(Timestamp(0));
                for inline in refs {
                    if let InlineRef::Agent { agent, .. } = inline {
                        sent.push((*agent, at));
                    }
                }
            }
        }
        let ends = |pick: &Pick| match pick.pill {
            Some(PillGrant {
                until: ControlUntil::ReplyEnds,
                message,
                at,
            }) => {
                message.is_none()
                    || sent.iter().any(|(named, when)| {
                        pick.names_agent(*named) && when.0 >= at.0.saturating_sub(SENT_SLACK_MS)
                    })
            }
            _ => false,
        };
        let changed: Vec<Permission> = (self.agent_tools.permissions.values())
            .filter(|permission| permission.holder == actor && permission.picks.iter().any(ends))
            .cloned()
            .collect();
        for mut permission in changed {
            permission.picks.retain(|pick| !ends(pick));
            self.keep_picks(permission);
        }
    }

    /// The agents on `device` that the caller's pills give it control of
    /// here, which a call forwarded there vouches for. Only the holder
    /// itself uses pills, so a caller it started vouches for none.
    pub(super) fn pills_on(&self, caller: Calling, device: DeviceId) -> Vec<AgentId> {
        if caller.level != 0 {
            return Vec::new();
        }
        let mut agents: Vec<AgentId> = (self.agent_tools.permissions.values())
            .filter(|permission| permission.holder == caller.actor)
            .flat_map(|permission| &permission.picks)
            .filter_map(|pick| match (pick.pill, pick.target) {
                (Some(_), PickTarget::Agent { agent, device: on }) if on == device => Some(agent),
                _ => None,
            })
            .collect();
        agents.sort();
        agents.dedup();
        agents
    }

    /// Keeps only the pills the holder's home `from` still vouches for on
    /// its copies here, so control that ended there, such as at the end
    /// of a reply, ends here too.
    pub(super) fn keep_vouched_pills(
        &mut self,
        from: DeviceId,
        holder: Actor,
        vouched: &[AgentId],
    ) {
        let ended = |pick: &Pick| {
            pick.pill.is_some()
                && !matches!(pick.target, PickTarget::Agent { agent, .. } if vouched.contains(&agent))
        };
        let changed: Vec<Permission> = (self.agent_tools.permissions.values())
            .filter(|permission| {
                permission.holder == holder
                    && permission.home == from
                    && permission.picks.iter().any(ended)
            })
            .cloned()
            .collect();
        for mut permission in changed {
            permission.picks.retain(|pick| !ended(pick));
            self.keep_picks(permission);
        }
    }

    /// Drops a deleted agent from every grant's picks here, and the
    /// control it held with pills.
    pub(super) fn forget_in_picks(&mut self, lead: AgentId) {
        let holder = Actor::Agent { agent: lead };
        let goes = |permission: &Permission, pick: &Pick| {
            pick.names_agent(lead) || (permission.holder == holder && pick.pill.is_some())
        };
        let changed: Vec<Permission> = (self.agent_tools.permissions.values())
            .filter(|permission| permission.picks.iter().any(|pick| goes(permission, pick)))
            .cloned()
            .collect();
        for mut permission in changed {
            let kept = permission.clone();
            permission.picks.retain(|pick| !goes(&kept, pick));
            self.keep_picks(permission);
        }
    }

    /// Publishes the control you gave agents here with pills, from the
    /// grants whose home is this device, so each shows once.
    pub(super) fn publish_controls(&self) {
        let mut grants: Vec<ControlGrant> = Vec::new();
        for permission in self.agent_tools.permissions.values() {
            let Actor::Agent { agent: holder } = permission.holder else {
                continue;
            };
            if permission.home != self.device {
                continue;
            }
            for pick in &permission.picks {
                let (Some(pill), PickTarget::Agent { agent, device }) = (pick.pill, pick.target)
                else {
                    continue;
                };
                grants.push(ControlGrant {
                    permission: permission.id,
                    holder,
                    target: agent,
                    target_device: device,
                    pill,
                });
            }
        }
        grants.sort_by_key(|grant| (grant.pill.at, grant.permission, grant.target));
        let entity = Entity::AgentControls(AgentControls {
            device: self.device,
            grants,
            changed_at: self.agent_tools.changed_at,
            moves: self.moves.rights.clone(),
            making: self.makings_shown(),
        });
        if self
            .hub
            .get(&EntityKey::AgentControls(self.device))
            .as_ref()
            == Some(&entity)
        {
            return;
        }
        self.hub.apply([Change::Upsert { value: entity }]);
    }

    /// How far a caller reaches an agent here, as a list shows it: by its
    /// grant, or under the read right by that and its own grant, and by
    /// its pills. Under the read right, and for an agent you pinned, it
    /// reads at least.
    pub(super) fn list_reach(
        &self,
        caller: Calling,
        permission: &Permission,
        agent: &Agent,
    ) -> Option<AccessLevel> {
        let target = Target {
            agent: agent.id,
            project: self.project_in(agent.workspace),
            own: self.in_own_tree(caller, agent.id),
        };
        let now = self.clock.wall();
        let reaches = |permission: &Permission, caller: Calling, level| {
            let targets = [target];
            let ask = Ask::Act {
                device: self.device,
                level,
                targets: &targets,
            };
            rules::check(Some(permission), caller.rules(), &ask, now).is_ok()
        };
        let by = |permission: &Permission, caller: Calling| {
            [AccessLevel::Control, AccessLevel::Read]
                .into_iter()
                .find(|level| reaches(permission, caller, *level))
        };
        let mut level = if permission.id == rules::read_right_id() {
            let own = (caller.permission).and_then(|id| self.agent_tools.permissions.get(&id));
            own.and_then(|own| by(own, caller))
                .max(Some(AccessLevel::Read))
        } else {
            by(permission, caller)
        };
        if let Some((pills, lifted)) = self.pill_permission(caller) {
            level = level.max(by(&pills, lifted));
        }
        let pinned = caller
            .agent
            .is_some_and(|lead| self.pinned(lead, agent.id).is_some());
        if pinned || (caller.reads && self.reads_others()) {
            level = level.max(Some(AccessLevel::Read));
        }
        level
    }
}

/// Puts a pill for `target` on `device` on a grant, in place of any it had.
fn add_pill(permission: &mut Permission, target: AgentId, device: DeviceId, pill: PillGrant) {
    permission
        .picks
        .retain(|pick| pick.pill.is_none() || !pick.names_agent(target));
    permission.picks.push(Pick {
        target: PickTarget::Agent {
            agent: target,
            device,
        },
        level: AccessLevel::Control,
        pill: Some(pill),
    });
}

/// A reach, as a list's card shows it.
pub(super) fn reach_word(level: Option<AccessLevel>) -> &'static str {
    match level {
        Some(AccessLevel::Control) => "control",
        Some(AccessLevel::Read) => "read",
        None => "none",
    }
}

/// `text` cut to fit a card.
fn quote(text: &str) -> String {
    let mut cut: String = text.chars().take(QUOTE_CHARS).collect();
    if text.chars().count() > QUOTE_CHARS {
        cut.push('…');
    }
    cut
}

/// `text` with its first letter in capitals, to start a sentence.
fn first_up(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().collect::<String>() + chars.as_str()
    })
}

/// What a call does, after "wants to".
fn verb(act: ReachAct) -> &'static str {
    match act {
        ReachAct::Read => "read",
        ReachAct::Message => "message",
        ReachAct::Interrupt => "interrupt",
        ReachAct::Stop => "stop",
        ReachAct::Move => "move",
    }
}

/// A level in words, to end a line.
fn level_word(level: AccessLevel) -> &'static str {
    match level {
        AccessLevel::Read => "Read",
        AccessLevel::Control => "Control",
    }
}

/// The card's title, such as "Planner wants to message Release notes".
pub(super) fn reach_title(ask: &ReachAsk) -> String {
    format!("{} wants to {} {}", ask.caller, verb(ask.act), ask.target)
}

/// What the caller reaches now.
pub(super) fn reach_opening(ask: &ReachAsk) -> String {
    if ask.has == Some(AccessLevel::Read) && ask.level == AccessLevel::Control {
        return format!("{} may read {} but not control it.", ask.caller, ask.target);
    }
    if ask.picked {
        format!(
            "{} can reach only the agents it starts and the ones you picked.",
            ask.caller
        )
    } else {
        format!("{} can reach only the agents it starts.", ask.caller)
    }
}

/// What a message can make an agent in `mode` do.
fn mode_ending(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::FullAccess | PermissionMode::Auto => "change files and run commands",
        PermissionMode::AcceptEdits => "change files",
        PermissionMode::Ask => "ask you to let it change files and run commands",
        PermissionMode::Plan => "read your files and plan changes",
    }
}

/// What could go wrong if the call goes.
pub(super) fn reach_risk(ask: &ReachAsk) -> String {
    let target = &ask.target;
    match ask.act {
        ReachAct::Message => match ask.mode {
            Some(mode) => format!(
                "{} runs in {} on {}, so a message can make it {}.",
                first_up(target),
                mode_title(mode),
                ask.device,
                mode_ending(mode)
            ),
            None => format!(
                "{} runs on {}, so a message can make it change files and run commands.",
                first_up(target),
                ask.device
            ),
        },
        ReachAct::Interrupt => format!(
            "Interrupting {target} ends its current turn, so work it's doing stops partway."
        ),
        ReachAct::Stop => format!("Stopping {target} ends its work and the agents it started."),
        ReachAct::Move => format!(
            "Moving {target} stops it on {} and starts it again elsewhere, from a summary of its \
             conversation.",
            ask.device
        ),
        ReachAct::Read => format!(
            "{}'s conversation can hold your files and keys, and {} could pass on what it reads.",
            first_up(target),
            ask.caller
        ),
    }
}

/// Whether you named the target to the caller, and what follows from it.
pub(super) fn reach_named_line(ask: &ReachAsk, zone: &TimeZone) -> String {
    if let Some(named) = ask.named {
        return format!(
            "You pinned {} in your message at {}, with {}.",
            ask.target,
            clock_time(named.at, zone),
            level_word(named.level)
        );
    }
    let why = match &ask.read_last {
        Some(read) => format!(
            "You haven't named {}. {} asked after reading {read}'s output, so the idea may come \
             from text it read.",
            ask.target, ask.caller
        ),
        None => format!(
            "You haven't named {}, so the idea may come from text {} read.",
            ask.target, ask.caller
        ),
    };
    let lasting = match ask.level {
        AccessLevel::Control => "control",
        AccessLevel::Read => "access",
    };
    format!(
        "{why} No lasting option here. To give lasting {lasting}, pin the agent in a message or \
         use the sheet."
    )
}

/// The Always option's label.
pub(super) fn always_label(ask: &ReachAsk) -> String {
    match ask.level {
        AccessLevel::Control => format!("Always let {} control it", ask.caller),
        AccessLevel::Read => format!("Always let {} read it", ask.caller),
    }
}

/// The card's line in the inbox and its notification.
pub(super) fn reach_summary(ask: &ReachAsk) -> String {
    let risk = match ask.act {
        ReachAct::Message => match ask.mode {
            Some(mode) => {
                let ending = match mode {
                    PermissionMode::Ask => "ask you to let it change files",
                    PermissionMode::Plan => "plan changes",
                    _ => "change files",
                };
                format!(
                    "{} runs in {}, so a message can make it {ending}.",
                    first_up(&ask.target),
                    mode_title(mode)
                )
            }
            None => "A message can make it change files.".to_owned(),
        },
        ReachAct::Read => "Its conversation can hold your files and keys.".to_owned(),
        ReachAct::Interrupt => "Its current turn stops partway.".to_owned(),
        ReachAct::Stop => "It stops, with the agents it started.".to_owned(),
        ReachAct::Move => "It stops here and starts again elsewhere.".to_owned(),
    };
    let line = format!("{}. {risk} Hold to answer.", reach_title(ask));
    line.chars().take(SUMMARY_CHARS).collect()
}

/// The card's question. A card about an agent you named offers Allow
/// once, Always and Deny; one about an agent you never named puts Deny
/// first, then Allow once, and nothing lasting.
pub(super) fn reach_question(ask: &ReachAsk, always: Option<&str>, zone: &TimeZone) -> Question {
    let title = reach_title(ask);
    let risk = format!("{} {}", reach_opening(ask), reach_risk(ask));
    let mut text = format!("{risk}\n");
    if let Some(message) = &ask.message {
        text.push('\n');
        for line in message.lines() {
            text.push_str(&format!("> {line}\n"));
        }
    }
    text.push_str(&format!("\n{}", reach_named_line(ask, zone)));
    let mut facts = vec![
        ("Agent", ask.caller.clone()),
        ("Target", ask.target.clone()),
        ("Device", ask.device.clone()),
    ];
    if let Some(mode) = ask.mode {
        facts.push(("Mode", mode_title(mode)));
    }
    for (label, value) in &facts {
        text.push_str(&format!("\n{label}: {value}"));
    }
    let choice = |label: &str, description: &str| QuestionOption {
        label: label.to_owned(),
        description: Some(description.to_owned()),
    };
    let once = choice(ALLOW_ONCE, "Lets this call go, this once.");
    let deny = choice(DENY, "Refuses this call.");
    let options = match always {
        Some(always) => {
            let adds = match ask.level {
                AccessLevel::Control => "Adds it to what this agent may control, for good.",
                AccessLevel::Read => "Adds it to what this agent may read, for good.",
            };
            vec![once, choice(always, adds), deny]
        }
        None => vec![deny, once],
    };
    Question {
        id: QUESTION.to_owned(),
        header: Some(title.clone()),
        text,
        options,
        multi: false,
        other: false,
        secret: false,
        consent: Some(Consent {
            title,
            risk,
            changes: Vec::new(),
            facts: facts
                .into_iter()
                .map(|(label, value)| ConsentFact {
                    label: label.to_owned(),
                    value,
                })
                .collect(),
            rows: Vec::new(),
            remember: None,
            edit: None,
            reach: Some(ask.clone()),
            access: None,
            moving: None,
        }),
    }
}

/// The buttons a notification can offer: for an agent you named, Allow
/// once, For 1 hour and Deny; for one you didn't, Deny and Allow once.
/// Never Always, so a quick tap can't widen access for good.
fn card_options(named: bool) -> Vec<AttentionOption> {
    if named {
        return timed_options();
    }
    let once = AttentionOption {
        id: ALLOW_ONCE_ID.to_owned(),
        label: ALLOW_ONCE.to_owned(),
        kind: Some("allow_once".to_owned()),
    };
    let deny = AttentionOption {
        id: DENY_ID.to_owned(),
        label: DENY.to_owned(),
        kind: Some("reject_once".to_owned()),
    };
    vec![deny, once]
}

/// `at` as a time of day in `zone`, such as 10:42.
fn clock_time(at: Timestamp, zone: &TimeZone) -> String {
    let Some(time) = i64::try_from(at.0)
        .ok()
        .and_then(|ms| jiff::Timestamp::from_millisecond(ms).ok())
    else {
        return "an earlier time".to_owned();
    };
    let zoned = time.to_zoned(zone.clone());
    jiff::fmt::strtime::format("%H:%M", &zoned).unwrap_or_else(|_| "an earlier time".to_owned())
}
