// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Asking you before an agent in a container reaches outside it. Its
//! permission's Containers setting decides: on Ask, the default, the call
//! waits while a card in the agent's feed says what it wants and what could
//! go wrong. Allow runs the call and Deny refuses it, and with the card's
//! box ticked either is kept on the permission. A card nobody answers in
//! time refuses its call, the way a wait times out. Cards live in memory, so
//! restarting `maxd` drops them with the calls they hold. The notes tools
//! ask on the same card, once per agent: see [`super::note_tools`].

use std::time::{Duration, Instant};

use maxhq_core::agents::Refusal;
use maxhq_core::leases::LeaseCall;
use maxhq_core::tools::agents::WAIT;
use maxhq_core::tools::Call;
use maxhq_protocol::agents::{Actor, LeaveContainer, Permission, ToolCall};
use maxhq_protocol::attention::{
    AnswerOutcome, AttentionAnswer, AttentionEvent, AttentionKind, AttentionOption,
};
use maxhq_protocol::ids::{
    AgentId, AttentionId, ClientId, DeviceId, IdempotencyKey, PermissionId, WorkspaceId,
};
use maxhq_protocol::message::{ActionOutcome, AgentPlace};
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::tasks::Maker;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{
    Consent, ConsentFact, ConsentRemember, ItemBody, ItemId, ItemStatus, Question, QuestionOption,
    TimelineEvent, TimelineItem,
};
use tracing::warn;

use super::agent_tools::{Calling, Reply};
use super::folders::{answered, picked, ticked};
use super::note_tools::{device_name, NOTES_DENIED, NOTES_UNANSWERED};
use super::Manager;
use crate::drive::codex::requests::visible;
use crate::folder_trust::Card;
use crate::leases::kind_label;

/// The card's question, which clients know it by.
pub const QUESTION: &str = "container-reach";
/// Lets the one call go.
pub const ALLOW: &str = "Allow";
/// Refuses the one call.
pub const DENY: &str = "Deny";
/// The box that keeps the answer on the permission, sent back as its own
/// answer.
pub const REMEMBER: &str = "container-reach-remember";
/// The box's words. The permission keeps one answer for every call that
/// leaves, so they say so rather than seem to cover only this call's target.
pub const REMEMBER_LABEL: &str = "Remember for every call outside the container";
/// What the card asks for.
const TITLE: &str = "Reach outside the container";

/// What a call reads when you say no.
const DENIED: &str = "The user didn't allow this call to reach outside your container.";
/// What a call reads when nobody answered in time.
const UNANSWERED: &str =
    "The user didn't answer in time, so this call that reaches outside your container didn't go.";
/// What a task's run reads when nobody answered in time.
const RUN_UNANSWERED: &str = "This run waited for the owner to let it reach outside the \
                              container its task was made in. Nobody answered in time, so it \
                              didn't go.";
/// What a call reads when you stopped the turn that made it while its
/// card waited.
pub(super) const STOPPED: &str =
    "The user stopped the turn that made this call before answering its card, so it didn't go.";
/// What a call reads when there's no feed to ask in.
const NO_FEED: &str = "This call reaches outside the container it was made in, so it waits for \
                       the owner to allow it, but the agent whose feed would ask is gone.";

/// How each risk starts, after what runs outside the container.
pub(super) const MISLED: &str =
    "If the agent in the container was misled by a repository, a web page or a prompt injection,";

/// The risk of `subject` running outside the container an agent asked
/// from.
pub(super) fn runs_outside(subject: &str) -> String {
    format!(
        "{subject} runs outside the container, without its network limits or file walls. \
         {MISLED} whatever it asks for runs outside the container with your files and keys."
    )
}

/// The risk of a conversation going into a container.
pub(super) fn goes_inside() -> String {
    format!(
        "The summary of its conversation goes into the container, and can hold your files and \
         keys. {MISLED} it could pass on what it reads."
    )
}

/// A call held for your answer.
pub(super) struct Pending {
    pub(super) reply: Reply,
    pub(super) caller: Calling,
    pub(super) call: Call,
    pub(super) raw: ToolCall,
}

/// A card waiting for your answer, and the call it holds.
pub(super) struct Asking {
    event: AttentionId,
    /// The card in the feed that shows it.
    item: TimelineItem,
    pending: Pending,
    /// The agent's other notes calls made while a notes card waits, which
    /// its answer settles too.
    also: Vec<Pending>,
    /// The permission an answer can be kept on, when the card offers that.
    keep: Option<PermissionId>,
    pub(super) until: Instant,
}

impl Asking {
    /// Whether the card asks about the project's notes.
    fn is_notes(&self) -> bool {
        matches!(self.pending.call, Call::Note(_))
    }

    /// Every call the card holds, the first one first.
    fn calls(self) -> impl Iterator<Item = Pending> {
        std::iter::once(self.pending).chain(self.also)
    }
}

/// What a call reaches, for the card.
struct Reach {
    /// What it asks to do, after "asks to".
    wants: String,
    /// What could go wrong.
    risk: String,
    /// The details to judge it by.
    details: Vec<(&'static str, String)>,
}

impl Manager {
    /// Refuses a call that reaches outside its caller's container, or holds
    /// it for your answer when its permission says to ask.
    pub(super) fn refuse_or_ask(
        &mut self,
        refusal: Refusal,
        pending: Pending,
        permission: &Permission,
        device: DeviceId,
    ) {
        if refusal != Refusal::NeedsConsent {
            return self.reply_now(pending.reply, Err(refusal.to_string()));
        }
        let Some(feed) = self.feed_of(pending.caller) else {
            return self.reply_now(pending.reply, Err(NO_FEED.into()));
        };
        let card = self.consent_question(feed, &pending, permission, device);
        let keep = self.keeps(permission).then_some(permission.id);
        self.hold_call(feed, "container-reach", card, pending, keep);
    }

    /// Holds a notes call from an agent in a container for your answer, on
    /// the card `card` words for the agent's feed. A notes card the agent
    /// has open already holds it too, so calls it makes together ask once.
    pub(super) fn ask_for_notes(
        &mut self,
        pending: Pending,
        card: impl FnOnce(&Self, AgentId, Option<&Permission>) -> (String, Question),
    ) {
        let lead = pending.caller.agent;
        if let Some(open) = (self.agent_tools.asking.iter_mut())
            .find(|asking| asking.is_notes() && asking.pending.caller.agent == lead)
        {
            open.also.push(pending);
            return;
        }
        let Some(feed) = self.feed_of(pending.caller) else {
            return self.reply_now(pending.reply, Err(NO_FEED.into()));
        };
        let permission = (pending.caller.permission)
            .and_then(|id| self.agent_tools.permissions.get(&id))
            .cloned();
        let keep = (permission.as_ref())
            .filter(|permission| self.keeps(permission))
            .map(|permission| permission.id);
        let card = card(self, feed, permission.as_ref());
        self.hold_call(feed, "notes-reach", card, pending, keep);
    }

    /// Opens a card in `feed`'s timeline, with `name` in its item's id, that
    /// holds `pending` until you answer or the wait runs out. A ticked box
    /// keeps the answer on `keep`.
    fn hold_call(
        &mut self,
        feed: AgentId,
        name: &str,
        (summary, question): (String, Question),
        pending: Pending,
        keep: Option<PermissionId>,
    ) {
        let (event, item) = self.open_timed_card(feed, name, summary, question);
        self.agent_tools.asking.push(Asking {
            event,
            item,
            pending,
            also: Vec::new(),
            keep,
            until: self.clock.now() + Duration::from_secs(WAIT),
        });
    }

    /// Opens a card in `feed`'s timeline that waits [`WAIT`] seconds for
    /// your answer, with `name` in its item's id. Answers with its event and
    /// item.
    pub(super) fn open_timed_card(
        &mut self,
        feed: AgentId,
        name: &str,
        summary: String,
        question: Question,
    ) -> (AttentionId, TimelineItem) {
        // No buttons: the phone answers in the app, never from the lock
        // screen, and the inbox sends you to the feed.
        self.open_card(
            feed,
            name,
            summary,
            question,
            AttentionKind::Question,
            Vec::new(),
        )
    }

    /// Opens a timed card as [`Self::open_timed_card`] does, as an event of
    /// `kind` with the buttons `options`, which a notification can offer.
    pub(super) fn open_card(
        &mut self,
        feed: AgentId,
        name: &str,
        summary: String,
        question: Question,
        kind: AttentionKind,
        options: Vec<AttentionOption>,
    ) -> (AttentionId, TimelineItem) {
        let now = self.clock.wall();
        let event = AttentionId::generate();
        let item = TimelineItem {
            id: ItemId(format!("maxhq-{name}-{event}")),
            agent: feed,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Waiting,
            started_at: Some(now),
            completed_at: None,
            body: ItemBody::Question {
                attention: event,
                questions: vec![question],
                answers: None,
            },
        };
        let attention = AttentionEvent {
            id: event,
            agent: feed,
            kind,
            summary,
            options,
            accepts_text: false,
            created_at: now,
            expires_at: Some(Timestamp(now.0.saturating_add(WAIT * 1000))),
            action: None,
            away: None,
        };
        self.open_folder_card(Card {
            event: attention,
            item: item.clone(),
        });
        // The call waits on you, so its agent needs you as it does for its
        // CLI's own prompt: the Needs you row, the bell, the badge and the
        // alerts follow from that.
        if let Some(open) = self.attention.get_mut(&event) {
            open.holds = true;
        }
        self.publish(feed);
        (event, item)
    }

    /// The oldest card of the manager's own that holds a call of `lead`'s
    /// until you answer, which the agent shows it waits on.
    pub(super) fn held_card(&self, lead: AgentId) -> Option<AttentionId> {
        (self.attention.iter())
            .filter(|(_, open)| open.holds && open.agent == lead)
            .min_by_key(|(id, open)| (open.expires_at, **id))
            .map(|(id, _)| *id)
    }

    /// Whether `event` is a card of the manager's own that holds a call.
    pub(super) fn holds_call(&self, event: AttentionId) -> bool {
        self.attention.get(&event).is_some_and(|open| open.holds)
    }

    /// Takes back the cards that hold `lead`'s own calls, because you
    /// stopped the turn that made them: each closes unanswered and its call
    /// is refused. A card about a task's run stays, since the run goes on.
    pub(super) fn withdraw_cards(&mut self, lead: AgentId) {
        let ended: Vec<Asking> = (self.agent_tools.asking)
            .extract_if(.., |asking| {
                asking.item.agent == lead
                    && !matches!(asking.pending.caller.actor, Actor::Task { .. })
            })
            .collect();
        for asking in ended {
            self.close_consent(&asking, None);
            for pending in asking.calls() {
                self.drop_passes(pending.caller.agent);
                self.reply_now(pending.reply, Err(STOPPED.into()));
            }
        }
        self.withdraw_reach_cards(lead);
        self.withdraw_access_cards(lead);
        self.withdraw_move_cards(lead);
    }

    /// Closes a timed card, showing what you picked on its `question`, or
    /// that it closed unanswered.
    pub(super) fn close_timed_card(
        &mut self,
        event: AttentionId,
        mut item: TimelineItem,
        question: &str,
        picked: Option<Vec<String>>,
    ) {
        self.close_attention(event);
        let now = self.clock.wall();
        match picked {
            Some(values) => answered(&mut item, question, values, now),
            None => {
                item.status = ItemStatus::Canceled;
                item.completed_at = Some(now);
            }
        }
        let feed = item.agent;
        self.timeline_events(vec![(feed, TimelineEvent::Upsert { item })]);
    }

    /// Whether an event is a card holding a call.
    pub(super) fn is_consent_card(&self, event: AttentionId) -> bool {
        self.agent_tools.asking.iter().any(|a| a.event == event)
    }

    /// Answers a card. Only a person can, so an agent's tool route hears
    /// there's no such event, and an answer it doesn't offer leaves it open.
    pub(super) fn answer_consent(
        &mut self,
        conn: u64,
        key: IdempotencyKey,
        event: AttentionId,
        answer: &AttentionAnswer,
        by: ClientId,
    ) -> AnswerOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let Some(index) = self
            .agent_tools
            .asking
            .iter()
            .position(|a| a.event == event)
            .filter(|_| person)
        else {
            return AnswerOutcome::UnknownEvent;
        };
        let Some(pick) = picked(answer, QUESTION).filter(|pick| [ALLOW, DENY].contains(pick))
        else {
            return AnswerOutcome::UnknownEvent;
        };
        let allow = pick == ALLOW;
        // A ticked box keeps the answer only where the card offered it.
        let keep = self.agent_tools.asking[index]
            .keep
            .filter(|_| ticked(answer, REMEMBER));
        let mut values = vec![pick.to_owned()];
        if keep.is_some() {
            values.push(REMEMBER_LABEL.to_owned());
        }
        let asking = self.agent_tools.asking.swap_remove(index);
        self.record_answer(event, key, by);
        self.close_consent(&asking, Some(values));
        if let Some(permission) = keep {
            let leave = if allow {
                LeaveContainer::Allow
            } else {
                LeaveContainer::Never
            };
            self.keep_reach(permission, leave);
        }
        let notes = asking.is_notes();
        if allow && notes {
            // Allowed once, the agent uses the notes for the rest of its
            // run, and each call the card held runs through that.
            let lead = (asking.pending.caller.agent).filter(|lead| self.held.contains_key(lead));
            self.agent_tools.notes.extend(lead);
            for pending in asking.calls() {
                let Pending {
                    reply,
                    caller,
                    call,
                    raw,
                } = pending;
                self.run_agent_call(reply, caller, call, raw, false);
            }
        } else if allow {
            for pending in asking.calls() {
                let Pending {
                    reply,
                    caller,
                    call,
                    raw,
                } = pending;
                // You allowed this call, so it runs as if from outside.
                let caller = Calling {
                    container: None,
                    ..caller
                };
                self.run_agent_call(reply, caller, call, raw, false);
            }
        } else {
            let reason = if notes { NOTES_DENIED } else { DENIED };
            for pending in asking.calls() {
                self.drop_passes(pending.caller.agent);
                self.reply_now(pending.reply, Err(reason.into()));
            }
        }
        AnswerOutcome::Accepted
    }

    /// Refuses the calls whose cards nobody answered in time.
    pub(super) fn expire_consents(&mut self) {
        let now = self.clock.now();
        let ended: Vec<Asking> = self
            .agent_tools
            .asking
            .extract_if(.., |asking| asking.until <= now)
            .collect();
        for asking in ended {
            self.close_consent(&asking, None);
            let reason = match asking.pending.caller.actor {
                _ if asking.is_notes() => NOTES_UNANSWERED,
                Actor::Task { .. } => RUN_UNANSWERED,
                _ => UNANSWERED,
            };
            for pending in asking.calls() {
                self.drop_passes(pending.caller.agent);
                self.reply_now(pending.reply, Err(reason.into()));
            }
        }
    }

    /// Closes a card, showing what you picked, or that it closed unanswered.
    fn close_consent(&mut self, asking: &Asking, picked: Option<Vec<String>>) {
        self.close_timed_card(asking.event, asking.item.clone(), QUESTION, picked);
    }

    /// Keeps an answer on the permission, for every later call under it.
    fn keep_reach(&mut self, permission: PermissionId, leave: LeaveContainer) {
        let Some(mut kept) = self.agent_tools.permissions.get(&permission).cloned() else {
            return;
        };
        kept.leave_container = leave;
        if let ActionOutcome::Refused { reason } = self.grant(kept) {
            warn!(%reason, %permission, "couldn't keep the answer on the permission");
        }
    }

    /// Whether a card offers to keep its answer on the permission: only one
    /// an agent holds, whose header menu changes it. The read right every
    /// agent gets isn't kept anywhere, so its cards don't offer it.
    fn keeps(&self, permission: &Permission) -> bool {
        matches!(permission.holder, Actor::Agent { .. })
            && self.agent_tools.permissions.contains_key(&permission.id)
    }

    /// The agent whose feed asks about a call: the caller, or for a task's
    /// run, the agent that made the task.
    fn feed_of(&self, caller: Calling) -> Option<AgentId> {
        self.feed_of_actor(caller.actor)
    }

    /// The lead agent whose feed asks about what `actor` does: the agent
    /// itself, or for a task's run, the agent that made the task. None for
    /// an access key, or an agent that's gone.
    pub(super) fn feed_of_actor(&self, actor: Actor) -> Option<AgentId> {
        let agent = match actor {
            Actor::Agent { agent } => agent,
            Actor::Task { task } => match self.task_maker(task)? {
                Maker::Tools { origin } => match origin.by {
                    Actor::Agent { agent } => agent,
                    _ => return None,
                },
                Maker::User => return None,
            },
            Actor::Key { .. } => return None,
        };
        let lead = self.lead_of(agent);
        self.held.contains_key(&lead).then_some(lead)
    }

    /// The card's inbox line and its question.
    fn consent_question(
        &self,
        feed: AgentId,
        pending: &Pending,
        permission: &Permission,
        device: DeviceId,
    ) -> (String, Question) {
        let title = self.agent_title(feed);
        let container = self.container_named(pending.caller.container);
        let reach = self.call_reach(&pending.call, device, pending.caller.container);
        let tool = pending.call.tool().name();
        let (who, opening, mut details) = match pending.caller.actor {
            Actor::Task { task } => {
                let name = visible(&self.task_name(task).unwrap_or_default());
                (
                    format!("the task {name}"),
                    format!(
                        "A run of the task {name}, which {title} made in the container \
                         {container}, asks to {}.",
                        reach.wants
                    ),
                    vec![("Task", name), ("Made by", title)],
                )
            }
            _ => (
                title.clone(),
                format!(
                    "{title} runs in the container {container} and asks to {}.",
                    reach.wants
                ),
                vec![("Agent", title)],
            ),
        };
        details.push(("Container", container));
        details.push(("Call", tool.to_owned()));
        details.extend(reach.details);
        let question = consent_card(
            TITLE,
            &opening,
            &reach.risk,
            details,
            ["Lets this call go, this once.", "Refuses this call."],
            self.remember_box(feed, permission),
        );
        (
            inbox_line(&format!("Let {who} reach outside its container?")),
            question,
        )
    }

    /// The box that keeps a card's answer on `permission`, when the card
    /// offers it.
    pub(super) fn remember_box(
        &self,
        feed: AgentId,
        permission: &Permission,
    ) -> Option<ConsentRemember> {
        self.keeps(permission).then(|| ConsentRemember {
            id: REMEMBER.to_owned(),
            label: REMEMBER_LABEL.to_owned(),
            settings: format!(
                "Kept on the permission, so it answers every later call that reaches outside \
                 the container, to any agent, device, test machine or the project's notes. To \
                 change it later, open the menu in {}, pick Change what it can run, and set \
                 Containers.",
                self.holder_header(feed, permission.holder)
            ),
        })
    }

    /// The container a caller runs in, by name, for a card.
    pub(super) fn container_named(&self, container: Option<(DeviceId, WorkspaceId)>) -> String {
        container.map_or_else(
            || "a container".to_owned(),
            |(_, workspace)| self.workspace_name(workspace),
        )
    }

    /// What a call reaches, said for the card, from a caller in `container`.
    fn call_reach(
        &self,
        call: &Call,
        device: DeviceId,
        container: Option<(DeviceId, WorkspaceId)>,
    ) -> Reach {
        let on = format!("on {}", visible(&device_name(&self.hub, device)));
        let mut details = vec![("Device", visible(&device_name(&self.hub, device)))];
        let reads = format!(
            "That agent runs outside the container, and its conversation can hold your files \
             and keys. {MISLED} it could pass on what it reads."
        );
        let (wants, risk) = match call {
            Call::StartAgent(start) => {
                let place = start.place.as_ref().map_or_else(String::new, |place| {
                    let (label, name) = self.place_fact(place);
                    details.push((label, name.clone()));
                    format!(" in the {} {name}", label.to_lowercase())
                });
                let vendor = start.vendor.name();
                details.push(("Vendor", vendor.to_owned()));
                // A start into the caller's own container reaches out only
                // for the agent whose conversation it takes as context.
                let leaves = match &start.place {
                    Some(AgentPlace::Folder { .. }) => true,
                    Some(AgentPlace::Workspace { workspace }) => {
                        container != Some((device, *workspace))
                    }
                    None => false,
                };
                let context = start.context_from.map_or_else(String::new, |from| {
                    let named = self.agents_reached(device, &[from], &mut details);
                    format!(" with the conversation of {named} as its context")
                });
                (
                    format!("start a {vendor} agent{place} {on}{context}"),
                    if leaves || context.is_empty() {
                        runs_outside("The new agent")
                    } else {
                        reads
                    },
                )
            }
            Call::SendAgent(message) => (
                format!(
                    "send a message to {}",
                    self.agents_reached(device, &[message.agent], &mut details)
                ),
                runs_outside("That agent"),
            ),
            Call::ReadAgent(read) => {
                let named = match read.agent.trim().parse::<AgentId>() {
                    Ok(agent) => self.agents_reached(device, &[agent], &mut details),
                    Err(_) => visible(&read.agent),
                };
                (format!("read the conversation of {named}"), reads)
            }
            Call::ListAgents(_) => (
                format!("list the agents {on} with their last replies"),
                format!(
                    "Those agents run outside the container, and their replies can hold your \
                     files and keys. {MISLED} it could pass on what it reads."
                ),
            ),
            Call::WaitAgent(wait) => (
                format!(
                    "wait on {} and read where they got to",
                    self.agents_reached(device, &wait.agents, &mut details)
                ),
                reads,
            ),
            Call::InterruptAgent(stop) => {
                let named = self.agents_reached(device, &[stop.agent], &mut details);
                (
                    if stop.stop {
                        format!("stop {named}, with the agents it started")
                    } else {
                        format!("interrupt {named}")
                    },
                    format!(
                        "That agent runs outside the container, where an agent in it can't \
                         otherwise reach. {MISLED} it could stop work you have running there."
                    ),
                )
            }
            Call::Lease(LeaseCall::Open { kind, .. }) => {
                let kind = kind_label(*kind);
                details.push(("Kind", kind.to_owned()));
                (
                    format!("lease a {kind} test machine {on}"),
                    format!(
                        "The test machine runs outside the container, without its network \
                         limits or file walls. {MISLED} whatever it runs there runs outside \
                         the container."
                    ),
                )
            }
            other => (
                format!("use {} {on}", other.tool().name()),
                runs_outside("What it reaches"),
            ),
        };
        Reach {
            wants,
            risk,
            details,
        }
    }

    /// Agents a call reaches and where, such as `Build on the host`, with
    /// each named in the details.
    fn agents_reached(
        &self,
        device: DeviceId,
        agents: &[AgentId],
        details: &mut Vec<(&'static str, String)>,
    ) -> String {
        let names: Vec<String> = agents
            .iter()
            .map(|agent| {
                let name = match self.agent_now(*agent).filter(|_| device == self.device) {
                    Some(found) => visible(&found.title),
                    None => agent.to_string(),
                };
                details.push(("Reaches", name.clone()));
                name
            })
            .collect();
        let place = if device != self.device {
            format!("on {}", visible(&device_name(&self.hub, device)))
        } else {
            match self.common_container(device, agents) {
                Some(workspace) => format!("in the container {}", self.workspace_name(workspace)),
                None => "on the host".to_owned(),
            }
        };
        format!("{} {place}", names.join(", "))
    }

    /// The container every agent runs in, if they all run in the same one
    /// on this device.
    pub(super) fn common_container(
        &self,
        device: DeviceId,
        agents: &[AgentId],
    ) -> Option<WorkspaceId> {
        let mut found = agents.iter().map(|agent| self.container_of(device, *agent));
        let first = found.next().flatten()?;
        found.all(|other| other == Some(first)).then_some(first)
    }

    /// Where the menu that changes a permission is: in its holder's header.
    fn holder_header(&self, feed: AgentId, holder: Actor) -> String {
        match holder {
            Actor::Agent { agent } if agent == feed => "this agent's header".to_owned(),
            Actor::Agent { agent } => match self.agent_now(agent) {
                Some(found) => format!("the header of {}", visible(&found.title)),
                None => "the header of the agent that holds it".to_owned(),
            },
            _ => "the header of the agent that holds it".to_owned(),
        }
    }

    /// An agent's title, for the card.
    pub(super) fn agent_title(&self, agent: AgentId) -> String {
        self.agent_now(agent)
            .map_or_else(|| "An agent".to_owned(), |found| visible(&found.title))
    }

    /// Where a new agent runs, as a card's fact: its folder, or its
    /// workspace by name.
    pub(super) fn place_fact(&self, place: &AgentPlace) -> (&'static str, String) {
        match place {
            AgentPlace::Folder { path } => ("Folder", visible(path)),
            AgentPlace::Workspace { workspace } => ("Workspace", self.workspace_name(*workspace)),
        }
    }

    /// A workspace's name: its container, or its folder's.
    pub(super) fn workspace_name(&self, workspace: WorkspaceId) -> String {
        let name = match self.hub.get(&EntityKey::Workspace(workspace)) {
            Some(Entity::Workspace(found)) => match found.location {
                WorkspaceLocation::Container { instance, .. } => instance,
                WorkspaceLocation::Folder { path } => path
                    .trim_end_matches('/')
                    .rsplit('/')
                    .next()
                    .unwrap_or(&path)
                    .to_owned(),
            },
            _ => workspace.to_string(),
        };
        visible(&name)
    }
}

/// A card's question: what it asks for, what the agent wants to do and
/// what could go wrong, the details to judge it by, what Allow and Deny
/// each do, and the box that keeps the answer when the card offers it.
pub(super) fn consent_card(
    title: &str,
    opening: &str,
    risk: &str,
    details: Vec<(&'static str, String)>,
    [allows, denies]: [&str; 2],
    remember: Option<ConsentRemember>,
) -> Question {
    let mut text = format!("{opening}\n\n{risk}\n");
    for (label, value) in &details {
        text.push_str(&format!("\n{label}: {value}"));
    }
    let consent = Consent {
        title: title.to_owned(),
        risk: format!("{opening} {risk}"),
        changes: Vec::new(),
        facts: details
            .into_iter()
            .map(|(label, value)| ConsentFact {
                label: label.to_owned(),
                value,
            })
            .collect(),
        rows: Vec::new(),
        remember,
        edit: None,
        reach: None,
        access: None,
        moving: None,
    };
    let choice = |label: &str, description: &str| QuestionOption {
        label: label.to_owned(),
        description: Some(description.to_owned()),
    };
    Question {
        id: QUESTION.to_owned(),
        header: Some(title.to_owned()),
        text,
        options: vec![choice(ALLOW, allows), choice(DENY, denies)],
        multi: false,
        other: false,
        secret: false,
        consent: Some(consent),
    }
}

/// A card's line in the inbox, cut to fit.
pub(super) fn inbox_line(summary: &str) -> String {
    summary.chars().take(80).collect()
}
