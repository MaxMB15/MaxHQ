// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A switch that waits for an agent's turn to end: another model, one of
//! another account's, another effort level, or a restart of its CLI. It's
//! kept with the agent, so a restart of `maxd` doesn't lose it.
//!
//! Every message that would start a turn waits behind it, so none runs on
//! what the agent leaves. Those the CLI already had in its own queue are
//! taken back first. Once the turn is over the switch is made, on a new CLI
//! when the one that runs is too old for the model, and then the messages
//! go. One that fails says so on the timeline and keeps them waiting, until
//! you try again, pick something else or take the switch back.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use maxhq_core::handoff;
use maxhq_protocol::ids::{AccountId, AgentId, IdempotencyKey, SessionId};
use maxhq_protocol::message::{ActionOutcome, SendMode};
use maxhq_protocol::model::{Activity, ModelChoice};
use maxhq_protocol::routing::RouteStep;
use maxhq_protocol::state::{Entity, EntityKey, Seq};
use maxhq_protocol::switching::{QueuedSwitch, SwitchAsk, SwitchChange, SwitchStage};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{
    Delivery, ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem,
};
use serde::{Deserialize, Serialize};
use tracing::{info, warn};
use uuid::Uuid;

use super::held::{internal_key, is_busy, After, Going, Hold, Internal, Target, Written};
use super::recovery::switched_message;
use super::requests::{Ask, MOVING, OUTSIDE};
use super::routing::{Line, Routed};
use super::vendors::{takes_effort, takes_model_mid_turn};
use super::{is_queued, refused, Manager};
use crate::drive::{message_name, Action, ActionKey, Message};

/// What the ID of a message starts with that waits for a switch.
const FOR_SWITCH: &str = "maxhq-switch-";

/// How long after a restart an idle CLI has to show a message it may have,
/// before that counts as never having got there.
const SETTLE_AFTER: Duration = Duration::from_secs(5);

/// The refusal for a sub-agent, which has no switch of its own.
const SUB_AGENT: &str = "A sub-agent runs on what the agent that started it does.";
/// The refusal for making a switch now when none is queued.
const NONE_QUEUED: &str = "No switch is queued for that agent.";

/// A switch queued for an agent, as `maxd` keeps it. Each part goes once
/// it's made.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Switch {
    /// The model it runs next.
    model: Option<Pick>,
    /// The effort level it runs at next.
    effort: Option<String>,
    /// Whether you asked for a new CLI.
    restart: bool,
    /// Whether you asked for it now, so nothing the CLI left running holds
    /// it up.
    now: bool,
    /// What tells the agent to go on, after a switch that cut its turn off.
    go_on: Option<String>,
    /// Why it failed, until you do something about it.
    failed: Option<String>,
    /// Set when the agent's priority list asked for it rather than you.
    #[serde(skip_serializing_if = "Option::is_none")]
    route: Option<Routed>,
}

/// A model picked for later.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Pick {
    /// Its ID in its account's list.
    id: String,
    /// What the list called it then. The same ID can name an older model on
    /// an older CLI.
    label: Option<String>,
    /// Its account, when that isn't the agent's.
    account: Option<AccountId>,
}

impl Switch {
    /// Whether there's nothing left to make.
    fn is_empty(&self) -> bool {
        self.model.is_none() && self.effort.is_none() && !self.restart
    }

    /// Whether it's still to be made, and didn't fail.
    pub(super) fn is_pending(&self) -> bool {
        self.failed.is_none()
    }

    /// The account it moves the agent to, if it does.
    fn account(&self) -> Option<AccountId> {
        self.model.as_ref()?.account
    }

    /// What it's for, in a line about it.
    fn name(&self) -> String {
        match (&self.model, &self.effort) {
            (Some(pick), _) => match &pick.label {
                Some(label) => format!("switch to {label}"),
                None if pick.id.is_empty() => "switch accounts".to_owned(),
                None => format!("switch to {}", pick.id),
            },
            (None, Some(effort)) => format!("change the effort level to {effort}"),
            (None, None) => "restart the CLI".to_owned(),
        }
    }
}

/// A message being taken back from an agent's CLI.
struct Pull {
    lead: AgentId,
    /// The holder whose CLI has it.
    session: SessionId,
    /// The message, as it was queued.
    item: TimelineItem,
    /// The action that takes it back, until the CLI answers it. One the CLI
    /// kept stays here without it, since the CLI still runs it.
    key: Option<IdempotencyKey>,
}

/// What the manager keeps of queued switches beside the agents themselves.
#[derive(Default)]
pub(super) struct Switches {
    /// The agents with one, and where each stood when clients last saw it.
    leads: HashMap<AgentId, Option<SwitchStage>>,
    /// The changes sent to a CLI that it hasn't answered.
    making: HashMap<IdempotencyKey, (AgentId, After)>,
    /// The messages being taken back.
    pulls: Vec<Pull>,
    /// The messages that left an agent's queue and are on their way to its
    /// CLI. You were told they're done, so one that doesn't go is back in
    /// the queue.
    sent: HashMap<IdempotencyKey, Sent>,
    /// The messages that were on their way when the previous run of `maxd`
    /// stopped. They're in the queue, and wait there until it shows whether
    /// their CLI has them.
    unsettled: HashMap<AgentId, Unsettled>,
}

/// A message on its way from an agent's queue to its CLI.
struct Sent {
    lead: AgentId,
    item: TimelineItem,
    /// When it left the queue.
    at: Timestamp,
}

/// An agent's messages that may be with its CLI already.
#[derive(Default)]
struct Unsettled {
    marks: Vec<Going>,
    /// What the timeline shows of the ones that got there. Each stands for
    /// one message, so the same words sent twice are two.
    shown: HashSet<ItemId>,
    /// The timeline as it was last looked through.
    looked: Option<Seq>,
    /// When a message the CLI doesn't show counts as one it never got.
    until: Option<Instant>,
}

impl Switches {
    /// Forgets an agent that's gone.
    pub(super) fn forget(&mut self, lead: AgentId) {
        self.leads.remove(&lead);
        self.making.retain(|_, (agent, _)| *agent != lead);
        self.pulls.retain(|pull| pull.lead != lead);
        self.sent.retain(|_, sent| sent.lead != lead);
        self.unsettled.remove(&lead);
    }

    /// Keeps a message that leaves its agent's queue at `at`, until it
    /// went. It's MaxHQ's own from here on, whatever CLI had it before.
    pub(super) fn sending(
        &mut self,
        key: IdempotencyKey,
        lead: AgentId,
        item: &TimelineItem,
        at: Timestamp,
    ) {
        let item = TimelineItem {
            id: ItemId(format!("{FOR_SWITCH}{}", Uuid::now_v7())),
            ..item.clone()
        };
        self.sent.insert(key, Sent { lead, item, at });
    }

    /// The messages of `lead` that left its queue and didn't go yet, oldest
    /// first, with the marks of every one its CLI may have.
    pub(super) fn on_their_way(&self, lead: AgentId) -> (Vec<TimelineItem>, Vec<Going>) {
        let mut sent: Vec<(&IdempotencyKey, &Sent)> = (self.sent.iter())
            .filter(|(_, sent)| sent.lead == lead)
            .collect();
        sent.sort_by_key(|(_, sent)| (sent.item.started_at, sent.item.ordinal));
        let mark = |(key, sent): &(&IdempotencyKey, &Sent)| Going {
            item: sent.item.id.clone(),
            key: **key,
            at: sent.at,
        };
        let mut marks: Vec<Going> = sent.iter().map(mark).collect();
        if let Some(unsettled) = self.unsettled.get(&lead) {
            marks.extend_from_slice(&unsettled.marks);
        }
        let items = sent.into_iter().map(|(_, sent)| sent.item.clone());
        (items.collect(), marks)
    }

    /// Takes up what was on its way when the previous run stopped.
    pub(super) fn restore_going(&mut self, lead: AgentId, marks: Vec<Going>) {
        let unsettled = Unsettled {
            marks,
            ..Unsettled::default()
        };
        self.unsettled.insert(lead, unsettled);
    }

    /// Whether a queued message may be with the agent's CLI already, so it
    /// isn't sent yet.
    pub(super) fn may_be_there(&self, lead: AgentId, item: &ItemId) -> bool {
        (self.unsettled.get(&lead))
            .is_some_and(|unsettled| unsettled.marks.iter().any(|mark| mark.item == *item))
    }

    /// When the next message counts as one its CLI never got.
    pub(super) fn going_deadline(&self) -> Option<Instant> {
        self.unsettled.values().filter_map(|one| one.until).min()
    }

    fn is_making(&self, lead: AgentId) -> bool {
        self.making.values().any(|(agent, _)| *agent == lead)
    }

    fn is_pulling(&self, lead: AgentId) -> bool {
        self.pulls
            .iter()
            .any(|pull| pull.lead == lead && pull.key.is_some())
    }
}

impl Going {
    /// Whether `item` is this message as its CLI shows it, `waits` being the
    /// message in the queue. Claude Code and Codex name it after the key it
    /// went with. For one that doesn't, it's the words, sent since.
    fn is_shown_by(&self, item: &TimelineItem, waits: &TimelineItem) -> bool {
        let ItemBody::UserMessage { text, .. } = &item.body else {
            return false;
        };
        if matches!(item.status, ItemStatus::Pending | ItemStatus::Failed) {
            return false;
        }
        for named in ["claude:", "codex:local:"] {
            if let Some(name) = item.id.0.strip_prefix(named) {
                return name == message_name(Some(self.key));
            }
        }
        // History can keep whole seconds.
        let since = Timestamp(self.at.0 / 1000 * 1000);
        matches!(&waits.body, ItemBody::UserMessage { text: said, .. } if said == text)
            && item.started_at.is_some_and(|at| at >= since)
    }
}

/// Whether a message waits for a switch, by its ID.
pub(super) fn waits_for_switch(item: &ItemId) -> bool {
    item.0.starts_with(FOR_SWITCH)
}

impl Manager {
    /// Takes up the switches the held agents had before a restart.
    pub(super) fn restore_switches(&mut self) {
        self.switches.leads = (self.held.iter())
            .filter(|(_, held)| held.switch.is_some())
            .map(|(lead, _)| (*lead, None))
            .collect();
    }

    /// Queues a switch for an agent, takes it back, or makes it now.
    pub(super) fn switch_agent(&mut self, agent: AgentId, ask: SwitchAsk) -> ActionOutcome {
        match ask {
            SwitchAsk::Queue { change } => self.queue_switch(agent, change),
            SwitchAsk::Cancel => match self.switches_of(agent) {
                Ok(lead) => self.cancel_switch(lead),
                Err(outcome) => *outcome,
            },
            SwitchAsk::Now { go_on } => match self.switches_of(agent) {
                Ok(lead) => self.switch_now(lead, go_on),
                Err(outcome) => *outcome,
            },
            SwitchAsk::Stay => match self.switches_of(agent) {
                Ok(lead) => self.route_stay(lead),
                Err(outcome) => *outcome,
            },
            SwitchAsk::Follow { now } => match self.switches_of(agent) {
                Ok(lead) => self.route_follow(lead, now),
                Err(outcome) => *outcome,
            },
        }
    }

    /// Queues an agent's move to `step` of its priority list, at `effort`.
    /// It's made as a switch of yours is, and `go_on` tells the agent to
    /// carry on afterwards.
    pub(super) fn queue_route(
        &mut self,
        lead: AgentId,
        step: &RouteStep,
        effort: Option<String>,
        routed: Routed,
    ) {
        let Some(held) = self.held.get(&lead) else {
            return;
        };
        let account = Some(step.account).filter(|account| *account != held.account);
        // An account's own default is a model by name on the CLI that runs.
        let id = match (&step.model, account) {
            (Some(model), _) => model.clone(),
            (None, Some(_)) => String::new(),
            (None, None) => (self.model_choice(step.account, None))
                .map(|choice| choice.id)
                .unwrap_or_default(),
        };
        let label = self.label_of(step.account, &id);
        let switch = Switch {
            model: Some(Pick { id, label, account }),
            effort,
            route: Some(routed),
            ..Switch::default()
        };
        self.set_switch(lead, switch);
        self.switches.leads.entry(lead).or_default();
        self.pull_back(lead);
        self.publish(lead);
    }

    /// Has a message its CLI never ran wait for the agent's next one, as
    /// those behind a switch do.
    pub(super) fn wait_behind(&mut self, lead: AgentId, mut item: TimelineItem) {
        item.id = ItemId(format!("{FOR_SWITCH}{}", Uuid::now_v7()));
        item.ordinal = 0;
        self.line_behind(lead, item, false);
    }

    /// A message that left an agent's queue went, or couldn't. Then it's in
    /// the queue again. A CLI that runs says why, and one that doesn't gets
    /// it as it starts. `shown` says the driver took it before its CLI
    /// proved out of reach, so it may show it as queued already.
    pub(super) fn queued_sent(
        &mut self,
        key: IdempotencyKey,
        outcome: &ActionOutcome,
        shown: bool,
    ) {
        let Some(Sent { lead, item, .. }) = self.switches.sent.remove(&key) else {
            return;
        };
        let ActionOutcome::Refused { reason } = outcome else {
            // Stored at once, so a restart doesn't take it for one that may
            // not have gone.
            self.save(lead);
            return;
        };
        self.mark_dirty(lead);
        if let Some(there) = self.failed_twin(lead, &item) {
            if shown && is_queued(&there) {
                return;
            }
            let id = there.id;
            self.timeline_events(vec![(lead, TimelineEvent::Remove { id })]);
        }
        warn!(%lead, %reason, "a queued message didn't go, so it waits again");
        self.wait_behind(lead, item);
        self.hand_again(lead);
        let runs = (self.held.get(&lead))
            .filter(|held| !held.adopt)
            .and_then(|held| self.session_of(held))
            .and_then(|session| self.holds.get(&session))
            .is_some_and(|hold| hold.writer.is_some() && !hold.stopping);
        if runs {
            let reason = reason.trim_end_matches('.');
            let said = format!(
                "MaxHQ couldn't send a message you queued: {reason}. It's back in the queue and \
                 goes after your next message."
            );
            self.notice(lead, &said);
        }
    }

    /// The item a CLI's driver shows for a message that left an agent's
    /// queue and didn't go: the newest with its words.
    fn failed_twin(&self, lead: AgentId, sent: &TimelineItem) -> Option<TimelineItem> {
        let words = |item: &TimelineItem| match &item.body {
            ItemBody::UserMessage { text, .. } => Some(text.clone()),
            _ => None,
        };
        let text = words(sent)?;
        (self.timelines.get(&lead)?.kept().rev())
            .filter(|item| matches!(item.status, ItemStatus::Pending | ItemStatus::Failed))
            .filter(|item| item.started_at >= sent.started_at && !waits_for_switch(&item.id))
            .find(|item| words(item).as_ref() == Some(&text))
            .cloned()
    }

    /// Settles what was on its way when the previous run of `maxd` stopped.
    /// A message the timeline shows is with its CLI, and leaves the queue.
    /// One it still doesn't show once the CLI said all it had, and sat idle
    /// for [`SETTLE_AFTER`], never got there, and goes again.
    pub(super) fn settle_going(&mut self) {
        let leads: Vec<AgentId> = self.switches.unsettled.keys().copied().collect();
        for lead in leads {
            if self.loading.waits(lead) {
                continue;
            }
            let Some(mut unsettled) = self.switches.unsettled.remove(&lead) else {
                continue;
            };
            let waited = unsettled.marks.len();
            self.drop_arrived(lead, &mut unsettled);
            if unsettled.marks.is_empty() {
                self.save(lead);
                continue;
            }
            let settled = unsettled.marks.len() < waited;
            let now = self.clock.now();
            unsettled.until =
                (self.said_all(lead)).then(|| unsettled.until.unwrap_or(now + SETTLE_AFTER));
            if unsettled.until.is_none_or(|at| at > now) {
                self.switches.unsettled.insert(lead, unsettled);
                if settled {
                    self.save(lead);
                }
                continue;
            }
            info!(%lead, "messages on their way at the restart never got there, so they go again");
            let missing: Vec<ItemId> = unsettled.marks.into_iter().map(|mark| mark.item).collect();
            self.hand_again(lead);
            self.save(lead);
            if (self.held.get(&lead)).is_some_and(|held| held.switch.is_none()) {
                self.send_queued(lead, SendMode::Queue, |item| missing.contains(item));
            }
        }
    }

    /// Takes the messages out of an agent's queue that its timeline shows
    /// as sent, with the marks of those and of any you took back.
    fn drop_arrived(&mut self, lead: AgentId, unsettled: &mut Unsettled) {
        let Some(timeline) = self.timelines.get(&lead) else {
            return;
        };
        if unsettled.looked == Some(timeline.seq()) {
            return;
        }
        let mut arrived = Vec::new();
        let shown = &mut unsettled.shown;
        unsettled.marks.retain(|mark| {
            let Some(waits) = timeline.get(&mark.item).filter(|item| is_queued(item)) else {
                return false;
            };
            let there = (timeline.items().rev())
                .find(|item| !shown.contains(&item.id) && mark.is_shown_by(item, &waits));
            if let Some(there) = there {
                shown.insert(there.id.clone());
                arrived.push(mark.item.clone());
                return false;
            }
            true
        });
        let events = arrived
            .into_iter()
            .map(|id| (lead, TimelineEvent::Remove { id }));
        self.timeline_events(events.collect());
        unsettled.looked = self.timelines.get(&lead).map(|timeline| timeline.seq());
    }

    /// Whether a restarted `maxd` read all an agent's CLI said before, and
    /// no turn runs. A CLI that's gone says nothing more.
    fn said_all(&self, lead: AgentId) -> bool {
        let Some(held) = self.held.get(&lead) else {
            return false;
        };
        if held.paused.is_some() || held.fault.is_some() || self.mid_turn(lead) {
            return false;
        }
        // A Codex thread's history is in once it's adopted.
        if !held.own_process() && (held.adopt || self.adopting.contains_key(&lead)) {
            return false;
        }
        match self.session_of(held) {
            Some(session) => self.holds.get(&session).is_some_and(Hold::caught_up),
            None => held.own_process(),
        }
    }

    /// Puts the messages back in an agent's queue that its CLI took and
    /// never showed a turn for, as one does that doesn't come up.
    pub(super) fn take_back(&mut self, lead: AgentId) {
        let Some(timeline) = self.timelines.get(&lead) else {
            return;
        };
        let items: Vec<TimelineItem> = (timeline.kept())
            .filter(|item| handoff::is_unsent(item) && !is_queued(item))
            .cloned()
            .collect();
        if !items.is_empty() {
            self.hand_again(lead);
        }
        for mut item in items {
            let id = item.id.clone();
            self.timeline_events(vec![(lead, TimelineEvent::Remove { id })]);
            if let ItemBody::UserMessage { delivery, .. } = &mut item.body {
                *delivery = Delivery::Queued;
            }
            self.wait_behind(lead, item);
        }
    }

    /// Sends what's back in an agent's queue, once a message of yours went.
    pub(super) fn resend_queue(&mut self, lead: AgentId) {
        if (self.held.get(&lead)).is_some_and(|held| held.switch.is_none()) {
            self.send_queued(lead, SendMode::Queue, waits_for_switch);
        }
    }

    /// Takes back a move along an agent's priority list that waits.
    pub(super) fn cancel_route(&mut self, lead: AgentId) {
        if self.moving_line(lead).is_some() {
            self.cancel_switch(lead);
        }
    }

    /// The line about the move an agent's switch makes along its priority
    /// list, if that's what it does.
    pub(super) fn moving_line(&self, lead: AgentId) -> Option<Line> {
        let switch = self.held.get(&lead)?.switch.as_ref()?;
        switch.route.as_ref().map(|routed| routed.line.clone())
    }

    /// The lead agent `agent` is, when a switch can be queued for it.
    fn switches_of(&self, agent: AgentId) -> Result<AgentId, Box<ActionOutcome>> {
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) {
            return Err(Box::new(
                if self.hub.get(&EntityKey::Agent(agent)).is_some() {
                    refused(OUTSIDE)
                } else {
                    ActionOutcome::UnknownAgent
                },
            ));
        }
        if lead != agent {
            return Err(Box::new(refused(SUB_AGENT)));
        }
        if self.has_left(lead) {
            return Err(Box::new(refused(MOVING)));
        }
        Ok(lead)
    }

    /// Whether a change of `agent`'s model or effort level goes by way of
    /// its switch: it has one already, or its CLI is too old to know
    /// `model`, and needs a restart first.
    pub(super) fn takes_as_switch(&self, agent: AgentId, model: Option<&str>) -> bool {
        self.held.get(&agent).is_some_and(|held| {
            held.switch.is_some()
                || model.is_some_and(|model| {
                    let label = self.label_of(held.account, model);
                    self.cli_is_old(agent, model, label.as_deref())
                })
        })
    }

    /// Adds a change to an agent's switch. It's made once the agent's turn
    /// ends, or on the next pass when none runs.
    pub(super) fn queue_switch(&mut self, agent: AgentId, change: SwitchChange) -> ActionOutcome {
        let lead = match self.switches_of(agent) {
            Ok(lead) => lead,
            Err(outcome) => return *outcome,
        };
        let Some(held) = self.held.get(&lead) else {
            return ActionOutcome::UnknownAgent;
        };
        let mut switch = held.switch.clone().unwrap_or_default();
        match change {
            SwitchChange::Model { model: None, .. } => switch.model = None,
            SwitchChange::Model {
                model: Some(id),
                account,
            } => {
                let account = account.filter(|account| *account != held.account);
                if let Some(account) = account
                    && let Err(reason) = self.account_to(lead, account)
                {
                    return refused(reason);
                }
                let on = account.unwrap_or(held.account);
                // A level the new model doesn't take comes down to one it does.
                if let (Some(level), Some(choice)) = (&switch.effort, self.listed(on, &id))
                    && !choice.efforts.is_empty()
                {
                    switch.effort = choice.fit_effort(level);
                }
                let label = self.label_of(on, &id);
                switch.model = Some(Pick { id, label, account });
            }
            SwitchChange::Effort { effort } => {
                if effort.is_some() && !takes_effort(held.vendor()) {
                    return refused(format!(
                        "{} agents have no effort level to set.",
                        held.vendor().name()
                    ));
                }
                switch.effort = effort;
            }
            SwitchChange::Restart { on } => switch.restart = on,
        }
        if switch.is_empty() {
            return self.cancel_switch(lead);
        }
        switch.failed = None;
        // What you ask for goes before what the priority list wants.
        switch.route = None;
        info!(%lead, what = %switch.name(), "a switch waits for the agent's turn to end");
        self.set_switch(lead, switch);
        self.switches.leads.entry(lead).or_default();
        self.pull_back(lead);
        self.publish(lead);
        ActionOutcome::Done
    }

    /// Takes an agent's switch back. What waited behind it goes to the agent
    /// as it is.
    fn cancel_switch(&mut self, lead: AgentId) -> ActionOutcome {
        if self
            .held
            .get(&lead)
            .is_some_and(|held| held.switch.is_some())
        {
            info!(%lead, "the agent's queued switch was taken back");
            self.end_switch(lead, false);
            self.send_held(lead);
        }
        ActionOutcome::Done
    }

    /// Makes an agent's switch now. A turn that runs stops first, unless
    /// its CLI takes the change partway through, and with `go_on` the agent
    /// carries on with it afterwards.
    fn switch_now(&mut self, lead: AgentId, go_on: bool) -> ActionOutcome {
        let Some(held) = self.held.get(&lead) else {
            return ActionOutcome::UnknownAgent;
        };
        let Some(mut switch) = held.switch.clone() else {
            return refused(NONE_QUEUED);
        };
        let working = is_busy(&held.agent.activity);
        let waiting = matches!(held.agent.activity, Activity::Waiting { .. });
        switch.failed = None;
        switch.now = true;
        if (working || waiting || self.mid_turn(lead)) && self.stops_turn(lead, &switch) {
            if go_on && (working || waiting) {
                switch.go_on = Some(switched_message(&self.cut(lead).items));
            }
            if let Err(refusal) = self.stop_turn(lead) {
                return *refusal;
            }
        }
        info!(%lead, what = %switch.name(), "switching the agent now, as you asked");
        self.set_switch(lead, switch);
        self.publish(lead);
        ActionOutcome::Done
    }

    /// Stops an agent's turn as Stop does, with all that Stop ends.
    fn stop_turn(&mut self, lead: AgentId) -> Result<(), Box<ActionOutcome>> {
        let key = internal_key();
        self.internal.insert(key, Internal::Plain);
        match self.route(key, lead, Ask::Interrupt) {
            None => Ok(()),
            Some(refusal) => {
                self.internal.remove(&key);
                Err(Box::new(refusal))
            }
        }
    }

    /// Stores what an agent switches to.
    fn set_switch(&mut self, lead: AgentId, switch: Switch) {
        if let Some(held) = self.held.get_mut(&lead) {
            held.switch = Some(switch);
        }
        self.save(lead);
    }

    /// An agent's switch as clients see it.
    pub(super) fn shown_switch(&self, lead: AgentId) -> Option<QueuedSwitch> {
        let switch = self.held.get(&lead)?.switch.as_ref()?;
        let model = switch.model.as_ref();
        Some(QueuedSwitch {
            model: model.map(|pick| pick.id.clone()),
            model_label: model.and_then(|pick| pick.label.clone()),
            account: switch.account(),
            effort: switch.effort.clone(),
            restart: switch.restart,
            stops_turn: self.stops_turn(lead, switch),
            stage: self
                .switch_waits(lead, switch)
                .unwrap_or(SwitchStage::Applying),
        })
    }

    /// Why an agent whose switch failed shows an error: messages wait for
    /// it, and nothing moves until you do something.
    pub(super) fn stuck_on_switch(&self, lead: AgentId) -> Option<String> {
        let switch = self.held.get(&lead)?.switch.as_ref()?;
        let failed = switch.failed.as_ref()?;
        (switch.go_on.is_some() || self.has_queued(lead)).then(|| failed.clone())
    }

    /// Whether making the switch now would stop the turn that runs.
    fn stops_turn(&self, lead: AgentId, switch: &Switch) -> bool {
        let live = switch.effort.is_none()
            && switch.account().is_none()
            && !self.restarts_first(lead, switch)
            && self
                .held
                .get(&lead)
                .is_some_and(|held| takes_model_mid_turn(held.vendor()));
        !live
    }

    /// Whether the switch needs a new CLI before anything else: you asked
    /// for one, or the one that runs is too old to know the model. The new
    /// one goes on with the same session.
    fn restarts_first(&self, lead: AgentId, switch: &Switch) -> bool {
        switch.restart || self.outdated(lead, switch)
    }

    /// Whether the agent's CLI is too old to know the model it switches to.
    fn outdated(&self, lead: AgentId, switch: &Switch) -> bool {
        switch
            .model
            .as_ref()
            .filter(|pick| pick.account.is_none())
            .is_some_and(|pick| self.cli_is_old(lead, &pick.id, pick.label.as_deref()))
    }

    /// Whether the CLI that runs an agent gives way to a new one before it
    /// changes to `model`: it doesn't list the model. One that lists nothing
    /// can't tell, so it does when a newer one is installed.
    fn cli_is_old(&self, lead: AgentId, model: &str, label: Option<&str>) -> bool {
        if self.cli_models(lead).is_empty() {
            return self
                .held
                .get(&lead)
                .and_then(|held| held.agent.cli.as_ref())
                .is_some_and(|cli| cli.newer.is_some());
        }
        self.cli_lacks(lead, model, label)
    }

    /// Whether the CLI that runs an agent lists models, and not one its
    /// account has under the name the account has it. An older CLI may know
    /// the ID for an older model.
    fn cli_lacks(&self, lead: AgentId, model: &str, label: Option<&str>) -> bool {
        let own = self.cli_models(lead);
        let known = |label| {
            own.iter()
                .any(|choice| choice.id == model && choice.label == label)
        };
        !own.is_empty() && label.is_some_and(|label| !known(label))
    }

    /// The models the CLI that runs an agent lists, or none when it doesn't
    /// say or none runs.
    fn cli_models(&self, lead: AgentId) -> &[ModelChoice] {
        self.cli_of(lead)
            .and_then(|session| self.holds.get(&session))
            .map_or(&[], |hold| &hold.models)
    }

    /// The holder of the CLI that runs an agent, if one does. A Codex
    /// agent's thread has to be loaded on its app-server too.
    fn cli_of(&self, lead: AgentId) -> Option<SessionId> {
        let held = self.held.get(&lead)?;
        let runs = held.paused.is_none() && (held.own_process() || !held.adopt);
        self.session_of(held).filter(|_| runs)
    }

    /// The model `id` in `account`'s list.
    fn listed(&self, account: AccountId, id: &str) -> Option<ModelChoice> {
        match self.hub.get(&EntityKey::Account(account)) {
            Some(Entity::Account(account)) => {
                account.models.into_iter().find(|choice| choice.id == id)
            }
            _ => None,
        }
    }

    /// What `account`'s list calls the model `id`.
    pub(super) fn label_of(&self, account: AccountId, id: &str) -> Option<String> {
        self.listed(account, id).map(|choice| choice.label)
    }

    /// Where an agent's switch stands, or none once nothing holds it up.
    fn switch_waits(&self, lead: AgentId, switch: &Switch) -> Option<SwitchStage> {
        if let Some(reason) = &switch.failed {
            let reason = reason.clone();
            return Some(SwitchStage::Failed { reason });
        }
        if self.switches.is_making(lead) {
            return Some(SwitchStage::Applying);
        }
        let held = self.held.get(&lead)?;
        // A message on its way starts a turn, and one being taken back may
        // have started one.
        if self.switches.is_pulling(lead)
            || self.winding.is_some()
            || self.loading.waits(lead)
            || self.adopting.contains_key(&lead)
            || self.files_saved.holds_back(lead)
        {
            return Some(SwitchStage::Turn);
        }
        // With no CLI running, the next one starts on what it switches to.
        let session = self.session_of(held).filter(|_| held.paused.is_none())?;
        // One that starts, stops or is out of reach says little yet.
        let hold = self.holds.get(&session)?;
        let settled = hold.writer.is_some()
            && hold.reaching.is_none()
            && !hold.stopping
            && held.guest.is_none_or(|guest| self.link_up(guest));
        let through = switch.now && !self.stops_turn(lead, switch);
        if !settled || (is_busy(&held.agent.activity) && !through) {
            return Some(SwitchStage::Turn);
        }
        self.cli_of(lead)?;
        let restarts = self.restarts_first(lead, switch);
        if switch.account().is_none() && !restarts {
            return None;
        }
        if self.mid_turn(lead) {
            return Some(SwitchStage::Work);
        }
        if switch.account().is_some() {
            // One you didn't ask for never ends what the agent started.
            let waits = !switch.now
                && (switch.route.as_ref()).is_some_and(|routed| !routed.is_asked())
                && self.works(lead);
            return waits.then_some(SwitchStage::Work);
        }
        if !switch.now && self.holds_work(lead, session) {
            return Some(SwitchStage::Work);
        }
        let shared = !held.own_process() && self.outdated(lead, switch);
        (shared && !self.server_idle(held.server_key(), session)).then_some(SwitchStage::Others)
    }

    /// Makes each switch nothing holds up any more, and shows the others
    /// where they stand.
    pub(super) async fn switches_due(&mut self) {
        let leads: Vec<AgentId> = self.switches.leads.keys().copied().collect();
        for lead in leads {
            let Some(switch) = self.held.get(&lead).and_then(|held| held.switch.clone()) else {
                self.switches.leads.remove(&lead);
                continue;
            };
            let stage = self.switch_waits(lead, &switch);
            let ready = stage.is_none();
            if let Some(shown) = self.switches.leads.get_mut(&lead)
                && *shown != stage
            {
                *shown = stage;
                self.publish(lead);
            }
            if ready {
                self.make_switch(lead, switch).await;
            }
        }
    }

    /// Makes an agent's switch, between its turns. A move to another account
    /// is done at once. The rest goes to the CLI, after its restart when it
    /// needs one, and is done once the CLI took it.
    async fn make_switch(&mut self, lead: AgentId, switch: Switch) {
        info!(%lead, what = %switch.name(), "making the agent's queued switch");
        if let Some(Pick {
            id,
            account: Some(account),
            ..
        }) = switch.model
        {
            match self.move_vendor(lead, account, id) {
                Ok(running) => {
                    if let Some(effort) = switch.effort
                        && let Some(held) = self.held.get_mut(&lead)
                        && takes_effort(held.vendor())
                    {
                        held.effort = Some(effort);
                    }
                    self.end_switch(lead, true);
                    if let Some(routed) = &switch.route {
                        self.route_made(lead, routed);
                    }
                    if running {
                        self.revive(lead);
                    } else {
                        self.send_held(lead);
                    }
                }
                Err(reason) => self.switch_failed(lead, &reason),
            }
            return;
        }
        let mut changes = Vec::new();
        if let Some(pick) = &switch.model {
            changes.push(After::Model(pick.id.clone()));
        }
        if switch.effort.is_some() {
            changes.push(After::Effort(switch.effort.clone()));
        }
        let Some(session) = self.cli_of(lead) else {
            for change in changes {
                self.record_after(lead, change);
            }
            self.switch_made(lead);
            return;
        };
        if self.restarts_first(lead, &switch) {
            self.restart_first(lead, session, self.outdated(lead, &switch))
                .await;
            // What waits goes once the new CLI is up, as after any restart.
            if changes.is_empty() {
                self.end_switch(lead, true);
                if self.held.get(&lead).is_some_and(|held| !held.own_process()) {
                    self.send_held(lead);
                }
                return;
            }
        }
        for change in changes {
            let key = internal_key();
            let action = match change.clone() {
                After::Model(model) => Action::SetModel {
                    key,
                    agent: lead,
                    model,
                },
                After::Effort(effort) => Action::SetEffort {
                    key,
                    agent: lead,
                    effort,
                },
                _ => continue,
            };
            self.internal.insert(key, Internal::Switch);
            self.switches.making.insert(key, (lead, change));
            self.work.push_back((Target::Agent(lead), action));
        }
    }

    /// Starts a new CLI for an agent on the same session. Codex agents share
    /// one, so for a model it's too `old` to know, it restarts whole, and
    /// otherwise only this agent's part of it does.
    async fn restart_first(&mut self, lead: AgentId, session: SessionId, old: bool) {
        info!(%lead, %session, old, "restarting the agent's CLI for its queued switch");
        if let Some(held) = self.held.get_mut(&lead)
            && let Some(switch) = &mut held.switch
        {
            switch.restart = false;
        }
        match self.held.get(&lead) {
            Some(held) if old && !held.own_process() => {
                self.release_server(held.server_key(), session);
            }
            _ => self.restart_in_place(lead, session).await,
        }
    }

    /// A CLI answered a change a switch asked for. The switch is made once
    /// it took them all. A change that lands after the switch was taken back
    /// still counts, since the CLI runs on it.
    pub(super) fn switch_answered(&mut self, key: IdempotencyKey, outcome: &ActionOutcome) {
        let Some((lead, change)) = self.switches.making.remove(&key) else {
            return;
        };
        if let ActionOutcome::Refused { reason } = outcome {
            let reason = reason.clone();
            return self.switch_failed(lead, &reason);
        }
        self.record_after(lead, change.clone());
        let Some(switch) = self.held.get(&lead).and_then(|held| held.switch.clone()) else {
            return;
        };
        let made = |pick: &Pick| After::Model(pick.id.clone()) == change;
        if let Some(pick) = switch.model.as_ref().filter(|pick| made(pick))
            && self.cli_lacks(lead, &pick.id, pick.label.as_deref())
        {
            let label = pick.label.as_deref().unwrap_or(&pick.id);
            let reason = format!(
                "the CLI installed where this agent runs doesn't have {label} yet. Update it, \
                 then try again"
            );
            return self.switch_failed(lead, &reason);
        }
        let Some(left) = self
            .held
            .get_mut(&lead)
            .and_then(|held| held.switch.as_mut())
        else {
            return;
        };
        left.model = left.model.take().filter(|pick| !made(pick));
        if After::Effort(left.effort.clone()) == change {
            left.effort = None;
        }
        // One you added meanwhile is made on the next pass.
        if left.is_empty() && !self.switches.is_making(lead) {
            self.switch_made(lead);
        } else {
            self.save(lead);
        }
    }

    /// The CLI an agent runs took its switch, so what waited behind it goes.
    fn switch_made(&mut self, lead: AgentId) {
        let switch = self.held.get(&lead).and_then(|held| held.switch.as_ref());
        let routed = switch.and_then(|switch| switch.route.clone());
        self.end_switch(lead, true);
        if let Some(routed) = routed {
            self.route_line(lead, routed.line.clone());
            self.route_made(lead, &routed);
        }
        self.send_held(lead);
    }

    /// An agent's switch was `made`, or taken back. An agent whose turn it
    /// cut off is owed the message to go on. The one for a move along its
    /// list is only for where that goes: one that stays carries on at the
    /// reset, as it would have.
    fn end_switch(&mut self, lead: AgentId, made: bool) {
        if let Some(held) = self.held.get_mut(&lead)
            && let Some(switch) = held.switch.take()
        {
            let routed = switch
                .route
                .filter(|_| made)
                .and_then(|routed| routed.go_on);
            held.owed = switch.go_on.or(routed).or(held.owed.take());
        }
        self.save(lead);
        self.publish(lead);
    }

    /// An agent's switch didn't work. It says so, and what waits behind it
    /// goes on waiting.
    fn switch_failed(&mut self, lead: AgentId, reason: &str) {
        let Some(switch) = self
            .held
            .get_mut(&lead)
            .and_then(|held| held.switch.as_mut())
        else {
            return;
        };
        // One nobody asked for doesn't hold your messages up.
        if let Some(routed) = switch.route.take() {
            self.route_failed(lead, &routed, reason);
            self.end_switch(lead, false);
            if routed.go_on.is_some() {
                self.route_cut(lead);
            }
            if (self.held.get(&lead)).is_some_and(|held| held.switch.is_none()) {
                self.send_held(lead);
            }
            self.show_route(lead);
            return;
        }
        let what = switch.name();
        switch.failed = Some(reason.to_owned());
        switch.now = false;
        let reason = reason.trim_end_matches('.');
        let mut said = format!("MaxHQ couldn't {what}: {reason}.");
        if self.has_queued(lead) {
            said.push_str(" The messages you queued wait until you try again or cancel.");
        }
        self.notice(lead, &said);
        self.save(lead);
        self.publish(lead);
    }

    /// Sends an agent what waited behind its switch, starting its CLI for it
    /// when none runs.
    fn send_held(&mut self, lead: AgentId) {
        let waits = self.held.get(&lead).is_some_and(|held| {
            held.paused.is_none() && (held.owed.is_some() || self.has_queued(lead))
        });
        if waits {
            self.revive(lead);
        }
        self.fresh_due(lead);
    }

    /// `action`, unless it's a message that has to wait behind the agent's
    /// switch. It then shows as queued, and goes once the switch is made or
    /// taken back. One that steers a turn joins it as ever, and one you send
    /// now stops the turn, so the switch is made, and goes first.
    pub(super) fn behind_switch(&mut self, lead: AgentId, action: Action) -> Option<Action> {
        let Some(held) = self.held.get(&lead).filter(|held| held.switch.is_some()) else {
            return Some(action);
        };
        let working = is_busy(&held.agent.activity);
        let key = action.key();
        let (text, refs, attachments, mode) = match action {
            Action::Send {
                agent,
                text,
                refs,
                attachments,
                mode,
                ..
            } if agent == lead && !(working && mode == SendMode::Steer) => {
                (text, refs, attachments, mode)
            }
            action => return Some(action),
        };
        // What the agent is still owed goes with the rest, once it can.
        if matches!(self.internal.get(&key), Some(Internal::Owed(_))) {
            self.result(key, refused("it waits for a switch"), Written::default());
            return None;
        }
        let message = Message {
            text,
            refs,
            attachments,
        };
        let item = self.queued_item(lead, &message, FOR_SWITCH);
        let first = working && mode == SendMode::Interrupt;
        self.line_behind(lead, item, first);
        if first && let Err(refusal) = self.stop_turn(lead) {
            warn!(%lead, ?refusal, "couldn't stop the turn for a message");
        }
        self.result(key, ActionOutcome::Done, Written::default());
        None
    }

    /// Puts a message among those that wait behind an agent's switch: ahead
    /// of the ones you sent after it, or `first` of all. They go in the
    /// order the timeline has them, so the ones after it move down.
    fn line_behind(&mut self, lead: AgentId, item: TimelineItem, first: bool) {
        let after: Vec<TimelineItem> = self
            .timelines
            .get(&lead)
            .map(|timeline| {
                timeline
                    .kept()
                    .filter(|other| is_queued(other) && waits_for_switch(&other.id))
                    .skip_while(|other| !first && other.started_at <= item.started_at)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        let gone = after.iter().map(|other| TimelineEvent::Remove {
            id: other.id.clone(),
        });
        let mut events: Vec<TimelineEvent> = gone.collect();
        events.push(TimelineEvent::Upsert { item });
        events.extend(after.into_iter().map(|mut item| {
            item.ordinal = 0;
            TimelineEvent::Upsert { item }
        }));
        self.timeline_events(events.into_iter().map(|event| (lead, event)).collect());
    }

    /// Takes back the messages an agent's CLI has queued, since it would run
    /// the first the moment the turn ends, before the switch.
    fn pull_back(&mut self, lead: AgentId) {
        // Without a CLI they're all here still.
        let Some(session) = self.cli_of(lead) else {
            return;
        };
        let queued: Vec<TimelineItem> = self
            .timelines
            .get(&lead)
            .map(|timeline| timeline.kept().filter(|item| is_queued(item)).cloned())
            .into_iter()
            .flatten()
            .filter(|item| {
                !waits_for_switch(&item.id)
                    && !self.memory.waits(lead, &item.id)
                    && !self.cli_keeps(lead, &item.id)
            })
            .collect();
        for item in queued {
            let key = internal_key();
            self.internal.insert(key, Internal::PullBack);
            let action = Action::CancelQueued {
                key,
                agent: lead,
                item: item.id.clone(),
            };
            self.switches.pulls.push(Pull {
                lead,
                session,
                item,
                key: Some(key),
            });
            self.work.push_back((Target::Agent(lead), action));
        }
    }

    /// A CLI gave a queued message back, or kept it: it already runs it, or
    /// the CLI ended first.
    pub(super) fn pulled_back(&mut self, key: IdempotencyKey, back: bool) {
        let Some(at) = (self.switches.pulls.iter()).position(|pull| pull.key == Some(key)) else {
            return;
        };
        if !back {
            self.switches.pulls[at].key = None;
            return;
        }
        let Pull { lead, item, .. } = self.switches.pulls.remove(at);
        let id = item.id.clone();
        self.timeline_events(vec![(lead, TimelineEvent::Remove { id })]);
        self.wait_behind(lead, item);
        // The switch was made or taken back meanwhile.
        if (self.held.get(&lead)).is_some_and(|held| held.switch.is_none()) {
            self.send_held(lead);
        }
    }

    /// Whether an agent's CLI still has a queued message that was to be
    /// taken back, so it mustn't be sent again.
    pub(super) fn cli_keeps(&self, lead: AgentId, item: &ItemId) -> bool {
        let session = self.held.get(&lead).and_then(|held| self.session_of(held));
        self.switches
            .pulls
            .iter()
            .any(|pull| pull.lead == lead && pull.item.id == *item && session == Some(pull.session))
    }
}
