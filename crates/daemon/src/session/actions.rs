// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Actions agents ask you to do with `request_action`: plug a phone in,
//! type an address, sign in somewhere. Each is an attention event of kind
//! Action while it's open, a card in its agent's feed that stays once it
//! ends, and a row in `maxd.db`, so a restart keeps it with the same ID.
//!
//! The call answers at once, or holds a little while for a quick answer
//! when it asks for a value. A required action then has its agent end its
//! turn: the agent shows as needing you while it's idle, costs nothing
//! while it waits, and its CLI can be let go after the idle hour. When you
//! act, MaxHQ wakes it with a queued note, as a start's wake does. A
//! required action never times out into the agent guessing: after a few
//! days it closes quietly, and the agent hears with your next message. An
//! optional action names a fallback, and at its time MaxHQ wakes the agent
//! to take it.
//!
//! `maxd` keeps every clock, so the Mac and the phones alert at the same
//! moments: once when it's asked, at each reminder the device's settings
//! name, once when a Later ends, and once before an optional action's
//! fallback. A reminder that fell due while `maxd` was down is dropped, not
//! sent late, and a restart alerts for nothing.

mod check;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::handoff;
use maxhq_core::inbox::{self, is_cleared};
use maxhq_core::tools::actions::{self as words, ActionCall, Ask, CheckAsk};
use maxhq_protocol::actions::{
    ActionAsk, ActionChange, ActionCheck, ActionCheckState, ActionClock, ActionEnd, ActionMark,
    ActionNeed, ActionResponse, ActionSettings, ActionState, ValueKind,
};
use maxhq_protocol::attention::{AnswerOutcome, AttentionAnswer, AttentionEvent, AttentionKind};
use maxhq_protocol::ids::{AgentId, AttentionId, ClientId, DeviceId, IdempotencyKey};
use maxhq_protocol::leases::{TestHostState, TestKind};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Activity, InboxChange};
use maxhq_protocol::notices::NoticeKind;
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem};
use serde::{Deserialize, Serialize};
use tracing::warn;

pub use check::{Checker, SystemChecker};

use super::agent_tools::{framed_title, Reply};
use super::idem::{Outcome, Seen as KeySeen};
use super::loading::Later as Waiting;
use super::{refused, Input, Manager};
use crate::drive::Message;

/// What each action card's item ID starts with.
const ITEM: &str = "maxhq-action-";

/// A minute, an hour and a day, in milliseconds.
const MINUTE: u64 = 60 * 1000;
const HOUR: u64 = 60 * MINUTE;

/// How long after an optional action took its fallback you can still say
/// you did it, which goes to the agent as Done anyway.
const LATE_DONE: u64 = 24 * HOUR;

/// How far past its fallback an optional action may be when `maxd` starts
/// and still wake its agent once. Past it the agent sat idle a long time,
/// so it closes as expired, quietly.
const OVERDUE_WAKES: u64 = HOUR;

/// How long a check before the card may take. One that takes longer
/// opens the card and goes on checking.
const PRECHECK: Duration = Duration::from_secs(5);

/// What an agent that isn't one MaxHQ runs reads.
const NOT_HELD: &str = "Only an agent MaxHQ runs can ask the user for an action.";

/// What a withdraw of an action the agent doesn't have open reads.
const NOT_OPEN: &str = "You have no open action with that id.";

/// What an answer to an action that went reads.
const WENT: &str = "This action was withdrawn.";

/// What a secret asked of an agent in a container reads.
const NO_SECRET_IN_CONTAINER: &str = "A secret can't reach an agent in a container yet. Ask \
     the user to put it in a file in your folder, or ask without `secret` if it may show in \
     the chat.";

/// One action, as `maxd` keeps it and stores it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Kept {
    id: AttentionId,
    /// The agent whose feed shows it.
    lead: AgentId,
    /// The tool call that asked, so the same call run again finds it.
    call: String,
    ask: ActionAsk,
    clock: ActionClock,
    asked_at: Timestamp,
    /// How many of the device's reminders went.
    #[serde(default)]
    reminded: u8,
    /// Whether the reminder before an optional action's fallback went.
    #[serde(default)]
    warned: bool,
    item: ItemId,
    #[serde(default)]
    checking: Option<ActionCheckState>,
    #[serde(default)]
    end: Option<ActionEnd>,
    /// What the agent still has to hear about it.
    #[serde(default)]
    owed: Option<Owed>,
    /// Where its secret is, while the file lasts.
    #[serde(default)]
    secret: Option<SecretFile>,
    /// Whether it has a card, which an ask done before it opened hasn't.
    #[serde(default = "yes")]
    shown: bool,
}

fn yes() -> bool {
    true
}

/// A note an agent still has to hear.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
enum Owed {
    /// It wakes the agent once none of its required actions is open.
    Wake(String),
    /// It goes with your next message, or the next note that wakes the
    /// agent, since the action closed without waking it.
    Quiet(String),
}

/// A secret's file and when it goes.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct SecretFile {
    path: PathBuf,
    until: Timestamp,
}

impl Kept {
    fn is_open(&self) -> bool {
        self.end.is_none()
    }

    fn snoozed(&self, now: Timestamp) -> bool {
        self.clock.later_until.is_some_and(|until| until > now)
    }

    /// The event clients answer while it's open.
    fn event(&self) -> AttentionEvent {
        AttentionEvent {
            id: self.id,
            agent: self.lead,
            kind: AttentionKind::Action,
            summary: self.ask.title.clone(),
            options: Vec::new(),
            accepts_text: self.ask.value.is_some(),
            created_at: self.asked_at,
            expires_at: self.clock.expires_at.or(self.clock.fallback_at),
            action: Some(Box::new(ActionMark {
                ask: self.ask.clone(),
                clock: self.clock.clone(),
                item: self.item.clone(),
                checking: self.checking.clone(),
            })),
            away: None,
        }
    }

    /// Its card.
    fn card(&self) -> TimelineItem {
        let status = match self.end.as_ref().map(|end| end.state) {
            None => ItemStatus::Waiting,
            Some(ActionState::Done) => ItemStatus::Completed,
            Some(ActionState::Cant | ActionState::Dismissed) => ItemStatus::Declined,
            Some(ActionState::FellBack | ActionState::Expired | ActionState::Withdrawn) => {
                ItemStatus::Canceled
            }
        };
        TimelineItem {
            id: self.item.clone(),
            agent: self.lead,
            turn: None,
            parent: None,
            ordinal: 0,
            status,
            started_at: Some(self.asked_at),
            completed_at: self.end.as_ref().map(|end| end.at),
            body: ItemBody::Action {
                attention: self.id,
                ask: Box::new(self.ask.clone()),
                clock: self.clock.clone(),
                checking: self.checking.clone().filter(|_| self.is_open()),
                end: self.end.clone().map(Box::new),
            },
        }
    }

    /// The title as the agent reads it in a note, framed since an agent
    /// picked it.
    fn framed(&self) -> String {
        framed_title(&self.ask.title)
    }

    /// What its call reads now: done with what you gave, can't, or waiting.
    fn answer_text(&self, fallback_at: Option<String>) -> Result<String, String> {
        let id = self.id.to_string();
        Ok(match &self.end {
            None => words::waiting_text(&id, self.ask.need, fallback_at.as_deref()),
            Some(end) => match end.state {
                ActionState::Done => words::done_text(
                    &id,
                    end.note.as_deref(),
                    end.value.as_deref(),
                    self.secret_path().as_deref(),
                    end.saw.as_deref(),
                ),
                ActionState::Cant => words::cant_text(&id, end.note.as_deref().unwrap_or("")),
                ActionState::FellBack => {
                    return Err(format!(
                        "The user didn't get to it in time. Take your fallback: {}.",
                        self.ask.fallback.as_deref().unwrap_or("go on without it")
                    ))
                }
                ActionState::Withdrawn => words::withdrawn_text(&id),
                ActionState::Expired | ActionState::Dismissed => {
                    return Err("The user closed this action without doing it.".into())
                }
            },
        })
    }

    fn secret_path(&self) -> Option<String> {
        (self.secret.as_ref()).map(|secret| secret.path.display().to_string())
    }
}

/// A call that holds for a quick answer.
struct Hold {
    id: AttentionId,
    reply: Reply,
    until: Instant,
}

/// What the manager keeps for actions.
pub(super) struct Actions {
    kept: HashMap<AttentionId, Kept>,
    holds: Vec<Hold>,
    checker: Arc<dyn Checker>,
    /// When the open actions' checks run next, while any has one.
    next_check: Option<Instant>,
    /// Whether a run of checks is out.
    checking: bool,
    /// When each lead's turn now started, for an interrupt, which takes the
    /// actions asked in it.
    turns: HashMap<AgentId, Timestamp>,
    /// Where secrets' files go: outside every repository, 0600 in a 0700
    /// folder.
    dir: PathBuf,
}

impl Actions {
    pub(super) fn new(checker: Arc<dyn Checker>, dir: PathBuf) -> Self {
        Self {
            kept: HashMap::new(),
            holds: Vec::new(),
            checker,
            next_check: None,
            checking: false,
            turns: HashMap::new(),
            dir,
        }
    }

    fn open_of(&self, lead: AgentId) -> impl Iterator<Item = &Kept> {
        self.kept
            .values()
            .filter(move |kept| kept.lead == lead && kept.is_open())
    }
}

/// What reaches the loop for actions.
pub(super) enum Later {
    /// The check of an action about to open ran, so its call answers done
    /// or its card opens.
    Prechecked {
        reply: Reply,
        opening: Box<Opening>,
        seen: Option<String>,
    },
    /// The open actions' checks ran.
    Checked(Vec<(AttentionId, Seen)>),
}

/// What a check found.
pub(super) enum Seen {
    /// It's done, in these words.
    Yes(String),
    /// Not yet.
    No,
    /// It can't tell, and why.
    Cannot(String),
}

/// An action about to open, once its check ran.
pub(super) struct Opening {
    lead: AgentId,
    call: String,
    ask: ActionAsk,
    wait: Option<u16>,
    fallback_after: Option<u16>,
}

/// How an action ends, with what the agent hears.
enum Then {
    /// Wake the agent with this note, or answer its holding call.
    Wake(String),
    /// Tell the agent with the next message.
    Quiet(String),
    /// Tell it nothing.
    Nothing,
}

impl Manager {
    /// Takes the actions `maxd.db` keeps back, after a restart. An open one
    /// shows again with the same ID and alerts for nothing: a reminder that
    /// fell due meanwhile is dropped, a Later that ended ends quietly, a
    /// required action past its life closes, and an optional one past its
    /// fallback wakes its agent once, unless it's long past.
    pub(super) fn load_actions(&mut self) {
        let rows = self.db.actions::<Kept>().unwrap_or_else(|err| {
            warn!(%err, "couldn't read the actions");
            Vec::new()
        });
        let now = self.clock.wall();
        let settings = self.action_settings();
        for mut kept in rows {
            if !self.held.contains_key(&kept.lead) {
                continue;
            }
            if kept.is_open() {
                kept.reminded = passed(&settings, &kept, now);
                if kept.clock.later_until.is_some_and(|until| until <= now) {
                    kept.clock.later_until = None;
                    self.show_again(kept.lead, kept.asked_at);
                }
                if kept.ask.need == ActionNeed::Optional
                    && kept.clock.fallback_at.is_some_and(|at| at <= now)
                {
                    kept.warned = true;
                }
            }
            self.actions.kept.insert(kept.id, kept);
        }
        let open: Vec<AttentionId> = (self.actions.kept.values())
            .filter(|kept| kept.is_open())
            .map(|kept| kept.id)
            .collect();
        for id in open {
            let Some(kept) = self.actions.kept.get(&id).cloned() else {
                continue;
            };
            let overdue = |at: Option<Timestamp>| {
                at.filter(|at| *at <= now)
                    .map(|at| now.0.saturating_sub(at.0))
            };
            match (
                kept.ask.need,
                overdue(kept.clock.fallback_at),
                overdue(kept.clock.expires_at),
            ) {
                (ActionNeed::Optional, Some(late), _) if late <= OVERDUE_WAKES => {
                    self.fall_back(id, false);
                }
                (ActionNeed::Optional, Some(_), _) | (ActionNeed::Required, _, Some(_)) => {
                    self.expire(id);
                }
                _ => {
                    self.hub.apply_held([Change::Upsert {
                        value: Entity::Attention(kept.event()),
                    }]);
                }
            }
            self.store_action(id);
        }
        // An idle agent that waits on one shows so again.
        let leads: HashSet<AgentId> = (self.actions.kept.values())
            .filter(|kept| kept.is_open())
            .map(|kept| kept.lead)
            .collect();
        for lead in leads {
            self.publish(lead);
        }
        self.schedule_checks();
    }

    /// The device's settings for actions.
    fn action_settings(&self) -> ActionSettings {
        self.device_settings().actions.in_range()
    }

    /// Runs a call to `request_action` from `agent`, or its lead. `call` is
    /// the vendor's ID for the call, so one run again after a reconnect
    /// finds the action it opened.
    pub(super) fn request_action(
        &mut self,
        reply: Reply,
        agent: Option<AgentId>,
        call: String,
        asked: ActionCall,
    ) {
        let Some(agent) = agent else {
            return self.reply_now(reply, Err(NOT_HELD.into()));
        };
        let lead = self.lead_of(agent);
        if !self.held.contains_key(&lead) || self.is_dispatcher(lead) {
            return self.reply_now(reply, Err(NOT_HELD.into()));
        }
        let ask = match asked {
            ActionCall::Withdraw(id) => {
                let result = self.withdraw_one(lead, &id);
                return self.reply_now(reply, result);
            }
            ActionCall::Ask(ask) => *ask,
        };
        // The same call run again after a reconnect, or the same ask by
        // key or title, gets the earlier answer, with no new card.
        if let Some(earlier) = self.earlier(lead, &call, &ask) {
            let at = self.fallback_words(&earlier);
            let text = earlier.answer_text(at);
            return self.reply_now(reply, text);
        }
        let settings = self.action_settings();
        if self.actions.open_of(lead).count() >= usize::from(settings.max_open) {
            return self.reply_now(reply, Err(words::too_many(settings.max_open)));
        }
        let secret = ask
            .value
            .as_ref()
            .is_some_and(|value| value.kind == ValueKind::Secret);
        if secret
            && self
                .held
                .get(&lead)
                .is_some_and(|held| held.guest.is_some())
        {
            return self.reply_now(reply, Err(NO_SECRET_IN_CONTAINER.into()));
        }
        let (device, device_name) = match self.action_device(ask.place.as_deref()) {
            Ok(found) => found,
            Err(reason) => return self.reply_now(reply, Err(reason)),
        };
        let check = match ask.check.clone().map(|check| self.action_check(check)) {
            Some(Ok(check)) => Some(check),
            Some(Err(reason)) => return self.reply_now(reply, Err(reason)),
            None => None,
        };
        let Ask {
            title,
            why,
            steps,
            value,
            need,
            fallback,
            fallback_after,
            wait,
            key,
            ..
        } = ask;
        let opening = Opening {
            lead,
            call,
            ask: ActionAsk {
                title,
                why,
                steps,
                need,
                fallback,
                device,
                device_name,
                value,
                check,
                asked_by: (agent != lead).then_some(agent),
                key,
            },
            wait,
            fallback_after,
        };
        // An ask MaxHQ can already see done answers done, with no card.
        if let Some(check) = opening.ask.check.clone() {
            let looking = self.look(&opening.ask, check);
            let tx = self.tx.clone();
            tokio::spawn(async move {
                let seen = match tokio::time::timeout(PRECHECK, looking).await {
                    Ok(Seen::Yes(what)) => Some(what),
                    _ => None,
                };
                let later = Later::Prechecked {
                    reply,
                    opening: Box::new(opening),
                    seen,
                };
                let _ = tx.send(Input::Actions(Box::new(later)));
            });
            return;
        }
        self.open_action(reply, opening);
    }

    /// The action `lead` asked earlier that answers this ask: one from the
    /// same call, an open one with the same key or title, or one done or
    /// refused with them within the device's memory.
    fn earlier(&self, lead: AgentId, call: &str, ask: &Ask) -> Option<Kept> {
        let remember = u64::from(self.action_settings().remember_hours) * HOUR;
        let now = self.clock.wall();
        let same = |kept: &&Kept| match (&ask.key, &kept.ask.key) {
            (Some(key), Some(theirs)) => key == theirs,
            (None, _) => kept.ask.title.trim().eq_ignore_ascii_case(ask.title.trim()),
            (Some(_), None) => false,
        };
        let mine = (self.actions.kept.values()).filter(|kept| kept.lead == lead);
        let mut found: Vec<&Kept> = mine
            .filter(|kept| {
                kept.call == call
                    || (same(kept)
                        && match &kept.end {
                            None => true,
                            Some(end) => {
                                matches!(end.state, ActionState::Done | ActionState::Cant)
                                    && now.0.saturating_sub(end.at.0) <= remember
                            }
                        })
            })
            .collect();
        found.sort_by_key(|kept| std::cmp::Reverse(kept.asked_at));
        found.first().map(|kept| (*kept).clone())
    }

    /// The device an action names, with its name: this one when it names
    /// none, or one named by its ID or this device's name.
    fn action_device(&self, place: Option<&str>) -> Result<(DeviceId, String), String> {
        let here = self.hub.device();
        let Some(place) = place.map(str::trim) else {
            return Ok((self.device, here.name.clone()));
        };
        if place.eq_ignore_ascii_case(&here.name) {
            return Ok((self.device, here.name.clone()));
        }
        match place.parse::<DeviceId>() {
            Ok(device) if device == self.device => Ok((device, here.name.clone())),
            Ok(device) => {
                let name =
                    (self.agent_tools.peers.name_of(device)).unwrap_or_else(|| device.to_string());
                Ok((device, name))
            }
            Err(_) => Err(format!(
                "There's no device named {place:?} here. Name it by the id list_targets \
                 gives, or leave `where` out for the one you run on."
            )),
        }
    }

    /// The check an action names, with its device looked up.
    fn action_check(&self, check: CheckAsk) -> Result<ActionCheck, String> {
        Ok(match check {
            CheckAsk::UsbDevice(platform) => ActionCheck::UsbDevice { platform },
            CheckAsk::DeviceOnline(name) => ActionCheck::DeviceOnline {
                device: self.action_device(Some(&name))?.0,
            },
            CheckAsk::TestHost(kind) => ActionCheck::TestHost { kind },
            CheckAsk::PortOpen { host, port } => ActionCheck::PortOpen { host, port },
            CheckAsk::PathExists(path) => ActionCheck::PathExists { path },
        })
    }

    /// Opens an action: its row, its event, its card, and a hold for a
    /// quick answer when it asks for a value.
    fn open_action(&mut self, reply: Reply, opening: Opening) {
        let Opening {
            lead,
            call,
            ask,
            wait,
            fallback_after,
        } = opening;
        if !self.held.contains_key(&lead) {
            return self.reply_now(reply, Err(NOT_HELD.into()));
        }
        let settings = self.action_settings();
        let now = self.clock.wall();
        let id = AttentionId::generate();
        let after = |minutes: u64| Timestamp(now.0.saturating_add(minutes * MINUTE));
        let clock = match ask.need {
            ActionNeed::Optional => ActionClock {
                fallback_at: Some(after(u64::from(
                    fallback_after.unwrap_or(settings.fallback_minutes),
                ))),
                expires_at: None,
                later_until: None,
                alerted_at: now,
                reminded_at: None,
            },
            ActionNeed::Required => ActionClock {
                fallback_at: None,
                expires_at: (settings.expiry_hours > 0)
                    .then(|| after(u64::from(settings.expiry_hours) * 60)),
                later_until: None,
                alerted_at: now,
                reminded_at: None,
            },
        };
        let wait = wait.unwrap_or(if ask.value.is_some() {
            settings.hold_seconds
        } else {
            0
        });
        let kept = Kept {
            id,
            lead,
            call,
            checking: ask.check.as_ref().map(|_| ActionCheckState::Watching),
            ask,
            clock,
            asked_at: now,
            reminded: 0,
            warned: false,
            item: ItemId(format!("{ITEM}{id}")),
            end: None,
            owed: None,
            secret: None,
            shown: true,
        };
        let card = kept.card();
        self.actions.kept.insert(id, kept);
        // The card goes after the newest item, and stays there through a
        // history read.
        self.add_kept(card, now);
        self.store_action(id);
        self.show_action(id);
        self.schedule_checks();
        if wait > 0 {
            let until = self.clock.now() + Duration::from_secs(u64::from(wait));
            self.actions.holds.push(Hold { id, reply, until });
        } else {
            self.reply_action(reply, id);
        }
        self.publish(lead);
    }

    /// Answers a call with how its action stands.
    fn reply_action(&mut self, reply: Reply, id: AttentionId) {
        let Some(kept) = self.actions.kept.get(&id) else {
            return self.reply_now(reply, Err(WENT.into()));
        };
        let at = self.fallback_words(kept);
        let text = kept.answer_text(at);
        self.reply_now(reply, text);
    }

    /// When an optional action's fallback starts, in the words its agent
    /// reads, such as `16:40 UTC`.
    fn fallback_words(&self, kept: &Kept) -> Option<String> {
        let at = kept.clock.fallback_at?;
        let seconds = i64::try_from(at.0 / 1000).ok()?;
        let time = jiff::Timestamp::from_second(seconds).ok()?;
        Some(time.strftime("%H:%M UTC").to_string())
    }

    /// Withdraws an open action `lead` asked, by the ID it gave.
    fn withdraw_one(&mut self, lead: AgentId, id: &str) -> Result<String, String> {
        let id = id.trim().parse::<AttentionId>().map_err(|_| NOT_OPEN)?;
        match self.actions.kept.get(&id) {
            Some(kept) if kept.lead == lead && kept.is_open() => {}
            _ => return Err(NOT_OPEN.into()),
        }
        let end = self.end_of(ActionState::Withdrawn, None);
        let end = ActionEnd {
            reason: Some("the agent found another way".into()),
            ..end
        };
        self.close_action(id, end, Then::Nothing);
        Ok(words::withdrawn_text(&id.to_string()))
    }

    /// An end of `state` now, by `by`, named by what it runs on.
    fn end_of(&self, state: ActionState, by: Option<ClientId>) -> ActionEnd {
        ActionEnd {
            state,
            at: self.clock.wall(),
            by,
            on: by.and_then(|by| self.client_names.get(&by).cloned()),
            note: None,
            value: None,
            secret: false,
            saw: None,
            reason: None,
        }
    }

    /// Shows an open action as its event, so every client has it.
    fn show_action(&mut self, id: AttentionId) {
        let Some(kept) = self.actions.kept.get(&id) else {
            return;
        };
        if kept.is_open() {
            let event = kept.event();
            self.hub.apply_held([Change::Upsert {
                value: Entity::Attention(event),
            }]);
        }
    }

    /// Stores an action, and its card where a history read finds it.
    fn store_action(&mut self, id: AttentionId) {
        let Some(kept) = self.actions.kept.get(&id) else {
            return;
        };
        if let Err(err) = self
            .db
            .put_action(id, kept.lead, kept.is_open(), kept.asked_at, kept)
        {
            warn!(%err, %id, "couldn't store an action");
        }
        if !kept.shown {
            return;
        }
        let card = kept.card();
        let lead = kept.lead;
        if let Err(err) = self
            .db
            .put_user_run(lead, &card.item_id(), None, kept.asked_at, &card)
        {
            warn!(%err, %id, "couldn't store an action's card");
        }
    }

    /// Shows an action's card as it stands now, once it's stored. One whose
    /// timeline is still read after a restart takes it from the store.
    fn update_card(&mut self, id: AttentionId) {
        let Some(kept) = self.actions.kept.get(&id).filter(|kept| kept.shown) else {
            return;
        };
        let (lead, card) = (kept.lead, kept.card());
        if self.loading.waits(lead) {
            self.wait_for(lead, Waiting::Run(card.id.clone()));
            return;
        }
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item: card })]);
    }

    /// Stores an action and shows it as it stands.
    fn changed(&mut self, id: AttentionId) {
        self.store_action(id);
        self.show_action(id);
        self.update_card(id);
    }

    /// Closes an action as `end` says, and tells its agent as `then`
    /// says. A call still holding for a quick answer gets the answer
    /// instead of a note.
    fn close_action(&mut self, id: AttentionId, end: ActionEnd, then: Then) {
        let Some(kept) = self.actions.kept.get_mut(&id) else {
            return;
        };
        let was_open = kept.is_open();
        kept.end = Some(end);
        kept.checking = None;
        let lead = kept.lead;
        if was_open {
            self.hub.apply_held([Change::Remove {
                key: EntityKey::Attention(id),
            }]);
        }
        let held = self
            .actions
            .holds
            .iter()
            .position(|hold| hold.id == id)
            .map(|at| self.actions.holds.remove(at));
        if let Some(hold) = held {
            self.reply_action(hold.reply, id);
        } else {
            match then {
                Then::Wake(note) => self.owe(id, Owed::Wake(note)),
                Then::Quiet(note) => self.owe(id, Owed::Quiet(note)),
                Then::Nothing => {}
            }
        }
        self.store_action(id);
        self.update_card(id);
        // An optional action's agent may be working or waiting on it, so
        // its note goes now; a required one's waits for the rest.
        let optional =
            (self.actions.kept.get(&id)).is_some_and(|kept| kept.ask.need == ActionNeed::Optional);
        self.deliver_owed(lead, optional);
        self.publish(lead);
    }

    /// Notes what an action's agent still has to hear.
    fn owe(&mut self, id: AttentionId, owed: Owed) {
        if let Some(kept) = self.actions.kept.get_mut(&id) {
            kept.owed = Some(owed);
        }
    }

    /// Sends `lead` the notes it's owed once none of its required actions
    /// is open, or at once when `now` says: the ones that wake it, with
    /// the quiet ones before them. Quiet notes alone wait for the next
    /// message.
    fn deliver_owed(&mut self, lead: AgentId, now: bool) {
        let waiting =
            (self.actions.open_of(lead)).any(|kept| kept.ask.need == ActionNeed::Required);
        let wakes = (self.actions.kept.values())
            .any(|kept| kept.lead == lead && matches!(kept.owed, Some(Owed::Wake(_))));
        if !wakes || (waiting && !now) {
            return;
        }
        let notes = self.take_owed(lead, true);
        if !notes.is_empty() {
            self.send_own(
                lead,
                Message {
                    text: notes.join("\n\n"),
                    refs: Vec::new(),
                    attachments: Vec::new(),
                },
            );
        }
    }

    /// Takes the notes `lead` is owed, oldest first: every one when
    /// `wakes`, else only the quiet ones.
    fn take_owed(&mut self, lead: AgentId, wakes: bool) -> Vec<String> {
        let mut owed: Vec<(Timestamp, AttentionId, Owed)> = (self.actions.kept.values())
            .filter(|kept| kept.lead == lead)
            .filter_map(|kept| {
                let owed = kept.owed.clone()?;
                (wakes || matches!(owed, Owed::Quiet(_))).then_some((
                    kept.end.as_ref().map_or(kept.asked_at, |end| end.at),
                    kept.id,
                    owed,
                ))
            })
            .collect();
        owed.sort_by_key(|(at, id, _)| (*at, *id));
        let mut notes = Vec::new();
        for (_, id, note) in owed {
            if let Some(kept) = self.actions.kept.get_mut(&id) {
                kept.owed = None;
            }
            self.store_action(id);
            notes.push(match note {
                Owed::Wake(text) | Owed::Quiet(text) => text,
            });
        }
        notes
    }

    /// Puts what `lead` is owed about actions that closed quietly, and a
    /// move of its own you called off, in front of a message you send it,
    /// where its timeline doesn't show it.
    pub(super) fn tell_with_message(&mut self, lead: AgentId, text: &mut String) {
        if handoff::is_wrapped(text) {
            return;
        }
        let mut notes = self.take_owed(lead, false);
        notes.extend(self.take_stay_note(lead));
        if !notes.is_empty() {
            *text = handoff::wrap(&notes.join("\n\n"), text);
        }
    }

    /// Whether `event` is an action this device keeps, open or closed.
    pub(super) fn is_action(&self, event: AttentionId) -> bool {
        self.actions.kept.contains_key(&event)
    }

    /// Answers an action. Only a person may, and the first answer wins, as
    /// for every event. Use the fallback isn't kept as an answer, so Done
    /// anyway still goes to the agent afterward.
    pub(super) fn answer_action(
        &mut self,
        conn: u64,
        key: IdempotencyKey,
        event: AttentionId,
        answer: AttentionAnswer,
        by: ClientId,
    ) -> AnswerOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let Some(kept) = self.actions.kept.get(&event).filter(|_| person).cloned() else {
            return AnswerOutcome::UnknownEvent;
        };
        if let Some(row) = self.answers.get(&event) {
            return if row.key == key {
                AnswerOutcome::Accepted
            } else {
                self.answered_first(row)
            };
        }
        let reply = match answer {
            AttentionAnswer::Action { reply } => reply,
            AttentionAnswer::Dismiss => {
                if !kept.is_open() {
                    return closed_outcome(&kept);
                }
                self.record_answer(event, key, by);
                let note = words::quiet_note(&kept.framed(), &event.to_string(), false);
                let end = self.end_of(ActionState::Dismissed, Some(by));
                self.close_action(event, end, Then::Quiet(note));
                return AnswerOutcome::Accepted;
            }
            // An app from before actions types its answer: the value when
            // the action asks for one, else a note.
            AttentionAnswer::Text { text } => match kept.ask.value {
                Some(_) => ActionResponse::Done {
                    note: None,
                    value: Some(maxhq_protocol::Secret::new(text)),
                },
                None => ActionResponse::Done {
                    note: Some(text).filter(|text| !text.trim().is_empty()),
                    value: None,
                },
            },
            AttentionAnswer::Option { .. } | AttentionAnswer::Questions { .. } => {
                return AnswerOutcome::Refused {
                    reason: "Answer an action with Done, Can't do this or Later.".into(),
                };
            }
        };
        let now = self.clock.wall();
        let late_done = matches!(
            (&kept.end, &reply),
            (Some(end), ActionResponse::Done { .. })
                if end.state == ActionState::FellBack && now.0.saturating_sub(end.at.0) <= LATE_DONE
        );
        if !kept.is_open() && !late_done {
            return closed_outcome(&kept);
        }
        match reply {
            ActionResponse::Done { note, value } => {
                self.action_done(key, &kept, note, value, by, late_done)
            }
            ActionResponse::Cant { reason } => {
                let reason = clip(reason.trim(), maxhq_protocol::actions::MAX_NOTE);
                if reason.is_empty() {
                    return AnswerOutcome::Refused {
                        reason: "Say why you can't, so the agent can find another way.".into(),
                    };
                }
                self.record_answer(event, key, by);
                let note = words::cant_note(&kept.framed(), &event.to_string(), &reason);
                let end = ActionEnd {
                    note: Some(reason),
                    ..self.end_of(ActionState::Cant, Some(by))
                };
                self.close_action(event, end, Then::Wake(note));
                // Can't do this wakes the agent at once, whatever else is open.
                self.deliver_owed(kept.lead, true);
                AnswerOutcome::Accepted
            }
            ActionResponse::Fallback => {
                if kept.ask.need != ActionNeed::Optional {
                    return AnswerOutcome::Refused {
                        reason: "This action has no fallback: the agent needs it.".into(),
                    };
                }
                self.fall_back(event, true);
                AnswerOutcome::Accepted
            }
        }
    }

    /// Takes your Done, with the value it asks for checked by its kind. A
    /// secret goes to a file only your user can read, and the agent gets
    /// the file's path.
    fn action_done(
        &mut self,
        key: IdempotencyKey,
        kept: &Kept,
        note: Option<String>,
        value: Option<maxhq_protocol::Secret>,
        by: ClientId,
        late: bool,
    ) -> AnswerOutcome {
        let event = kept.id;
        let note = note
            .map(|note| clip(note.trim(), maxhq_protocol::actions::MAX_NOTE))
            .filter(|note| !note.is_empty());
        let typed = match (&kept.ask.value, value) {
            (Some(asked), Some(value)) => match words::check_value(asked.kind, value.expose()) {
                Ok(value) => Some((asked.kind, value)),
                Err(reason) => return AnswerOutcome::Refused { reason },
            },
            (Some(asked), None) => {
                return AnswerOutcome::Refused {
                    reason: format!("Type the {} first.", asked.label.trim()),
                };
            }
            (None, _) => None,
        };
        let secret = match &typed {
            Some((ValueKind::Secret, value)) => match self.write_secret(kept, value) {
                Ok(file) => Some(file),
                Err(reason) => return AnswerOutcome::Refused { reason },
            },
            _ => None,
        };
        self.record_answer(event, key, by);
        let shown = typed
            .as_ref()
            .filter(|(kind, _)| *kind != ValueKind::Secret)
            .map(|(_, value)| value.clone());
        // Done before MaxHQ's check saw it: the agent hears so, and MaxHQ
        // trusts you.
        let unseen = match (&kept.ask.check, &kept.checking) {
            (Some(check), Some(ActionCheckState::Watching)) => {
                Some(words::unseen(&check_words(check)))
            }
            _ => None,
        };
        if let Some(found) = self.actions.kept.get_mut(&event) {
            found.secret = secret.clone();
        }
        let file = secret
            .as_ref()
            .map(|secret| secret.path.display().to_string());
        let id = event.to_string();
        let with_unseen = match (&note, &unseen) {
            (Some(note), Some(unseen)) => Some(format!("{note} ({unseen}.)")),
            (None, Some(unseen)) => Some(format!("{unseen}.")),
            (note, None) => note.clone(),
        };
        let text = words::done_note(
            &kept.framed(),
            &id,
            with_unseen.as_deref(),
            shown.as_deref(),
            file.as_deref(),
            None,
            false,
        );
        let end = ActionEnd {
            note,
            value: shown,
            secret: secret.is_some(),
            ..self.end_of(ActionState::Done, Some(by))
        };
        if late {
            if let Some(found) = self.actions.kept.get_mut(&event) {
                found.end = Some(end);
            }
            self.store_action(event);
            self.update_card(event);
            self.owe(event, Owed::Wake(words::late_done_note(&text)));
            self.deliver_owed(kept.lead, true);
            return AnswerOutcome::Accepted;
        }
        self.close_action(event, end, Then::Wake(text));
        AnswerOutcome::Accepted
    }

    /// Writes a secret you typed to a file of its own that only your user
    /// can read, outside every repository, until the device's settings say
    /// it goes or its agent stops.
    fn write_secret(&self, kept: &Kept, value: &str) -> Result<SecretFile, String> {
        let dir = self.actions.dir.join(kept.lead.to_string());
        let name = format!("{}.secret", kept.id);
        crate::secrets::files::Folder::open(dir.clone())
            .and_then(|folder| folder.write(&name, value.as_bytes()))
            .map_err(|err| {
                warn!(%err, id = %kept.id, "couldn't write an action's secret");
                "MaxHQ couldn't keep the secret in a file. Try again.".to_owned()
            })?;
        let hours = u64::from(self.action_settings().secret_hours);
        Ok(SecretFile {
            path: dir.join(name),
            until: Timestamp(self.clock.wall().0.saturating_add(hours * HOUR)),
        })
    }

    /// Deletes an action's secret file, if it has one.
    fn drop_secret(&mut self, id: AttentionId) {
        let Some(secret) = self
            .actions
            .kept
            .get_mut(&id)
            .and_then(|kept| kept.secret.take())
        else {
            return;
        };
        match std::fs::remove_file(&secret.path) {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => warn!(%err, %id, "couldn't delete an action's secret"),
        }
        self.store_action(id);
    }

    /// Ends an optional action: its agent takes its fallback, woken if it's
    /// idle and queued if it's busy. `asked` when you pressed Use the
    /// fallback now.
    fn fall_back(&mut self, id: AttentionId, asked: bool) {
        let Some(kept) = self.actions.kept.get(&id).cloned() else {
            return;
        };
        let fallback = kept.ask.fallback.clone().unwrap_or_default();
        let note = words::fallback_note(&kept.framed(), &id.to_string(), &fallback, asked);
        let end = self.end_of(ActionState::FellBack, None);
        self.close_action(id, end, Then::Wake(note));
        self.deliver_owed(kept.lead, true);
        if !asked {
            self.log_action(&kept, NoticeKind::ActionFellBack);
        }
    }

    /// Closes a required action nobody did, quietly: no alert and no wake.
    /// Its agent hears with your next message.
    fn expire(&mut self, id: AttentionId) {
        let Some(kept) = self.actions.kept.get(&id).cloned() else {
            return;
        };
        let note = words::quiet_note(&kept.framed(), &id.to_string(), true);
        let end = self.end_of(ActionState::Expired, None);
        self.close_action(id, end, Then::Quiet(note));
        self.log_action(&kept, NoticeKind::ActionExpired);
    }

    /// Keeps a notice about an action that closed by itself in the log,
    /// which the bell's Earlier lists.
    fn log_action(&self, kept: &Kept, kind: NoticeKind) {
        let Some(agent) = self.agent_now(kept.lead) else {
            return;
        };
        let project = self.project_of(kept.lead).and_then(|project| {
            match self.hub.get(&EntityKey::Project(project)) {
                Some(Entity::Project(found)) => Some(found.name),
                _ => None,
            }
        });
        let raised = crate::notices::Raised::about(
            &agent,
            project,
            kind,
            Some(kept.ask.title.clone()),
            self.clock.wall(),
        );
        let conn = self.db.lock();
        if let Err(err) = crate::notices::record(&conn, &raised) {
            warn!(%err, "couldn't keep an action's notice in the log");
        }
    }

    /// Puts an open action off, brings it back, or makes an optional one
    /// required.
    pub(super) fn action_later(
        &mut self,
        conn: u64,
        key: IdempotencyKey,
        event: AttentionId,
        change: ActionChange,
    ) {
        match self.keys.begin(key, conn) {
            KeySeen::New => {}
            KeySeen::Running => return,
            KeySeen::Done(outcome) => {
                self.tell(conn, outcome.message(key));
                return;
            }
        }
        let outcome = self.change_action(conn, event, change);
        self.finish(key, Outcome::Action(outcome));
    }

    fn change_action(
        &mut self,
        conn: u64,
        event: AttentionId,
        change: ActionChange,
    ) -> ActionOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let expiry_hours = u64::from(self.action_settings().expiry_hours);
        let Some(kept) = self.actions.kept.get_mut(&event).filter(|_| person) else {
            return refused("This device has no such action.");
        };
        if !kept.is_open() {
            return refused("This action is closed.");
        }
        let now = self.clock.wall();
        let mut back = false;
        match change {
            ActionChange::Later { until } if until <= now => {
                return refused("Pick a time in the future.");
            }
            ActionChange::Later { until } => kept.clock.later_until = Some(until),
            ActionChange::Back => {
                kept.clock.later_until = None;
                back = true;
            }
            ActionChange::WaitForMe => {
                if kept.ask.need == ActionNeed::Required {
                    return ActionOutcome::Done;
                }
                kept.ask.need = ActionNeed::Required;
                kept.clock.fallback_at = None;
                kept.clock.expires_at = (expiry_hours > 0)
                    .then(|| Timestamp(now.0.saturating_add(expiry_hours * HOUR)));
            }
        }
        let (lead, asked_at) = (kept.lead, kept.asked_at);
        if back {
            self.show_again(lead, asked_at);
        }
        self.changed(event);
        self.publish(lead);
        ActionOutcome::Done
    }

    /// Counts what `lead` asked at `asked_at` again, though you dismissed
    /// something newer of its meanwhile: you put it off to hear of it later.
    fn show_again(&mut self, lead: AgentId, asked_at: Timestamp) {
        let inbox = self.hub.inbox(lead);
        if is_cleared(&inbox, asked_at) {
            let cleared = Some(Timestamp(asked_at.0.saturating_sub(1)));
            let now = self.clock.wall();
            let next = inbox::apply(&inbox, &InboxChange::PutBack { cleared }, now);
            self.write_inbox(lead, next);
        }
    }

    /// Withdraws every open action `lead` asked, as when it stops or
    /// settles, and deletes its secrets' files. Nothing wakes it.
    pub(super) fn withdraw_actions(&mut self, lead: AgentId, why: &str) {
        let open: Vec<AttentionId> = self.actions.open_of(lead).map(|kept| kept.id).collect();
        for id in open {
            let end = ActionEnd {
                reason: Some(why.to_owned()),
                ..self.end_of(ActionState::Withdrawn, None)
            };
            self.close_action(id, end, Then::Nothing);
        }
        let secrets: Vec<AttentionId> = (self.actions.kept.values())
            .filter(|kept| kept.lead == lead && kept.secret.is_some())
            .map(|kept| kept.id)
            .collect();
        for id in secrets {
            self.drop_secret(id);
        }
    }

    /// Withdraws the actions `lead` asked in the turn you interrupted.
    /// Older ones it waited on stay, since nothing waits in a turn.
    pub(super) fn interrupt_actions(&mut self, lead: AgentId) {
        let Some(since) = self.actions.turns.get(&lead).copied() else {
            return;
        };
        let asked: Vec<AttentionId> = (self.actions.open_of(lead))
            .filter(|kept| kept.asked_at >= since)
            .map(|kept| kept.id)
            .collect();
        for id in asked {
            let end = ActionEnd {
                reason: Some("you stopped the turn that asked".into()),
                ..self.end_of(ActionState::Withdrawn, None)
            };
            self.close_action(id, end, Then::Nothing);
        }
    }

    /// Forgets every action of an agent that's gone for good.
    pub(super) fn forget_actions(&mut self, lead: AgentId) {
        self.withdraw_actions(lead, "the agent is gone");
        self.actions.kept.retain(|_, kept| kept.lead != lead);
        self.actions.turns.remove(&lead);
        if let Err(err) = self.db.remove_actions_of(lead) {
            warn!(%err, agent = %lead, "couldn't forget the agent's actions");
        }
        let dir = self.actions.dir.join(lead.to_string());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Notes when a lead's turn starts, for an interrupt.
    pub(super) fn actions_moved(&mut self, agent: AgentId, from: Option<&Activity>, to: &Activity) {
        if !self.held.contains_key(&agent) {
            return;
        }
        let working =
            |activity: &Activity| matches!(activity, Activity::Busy | Activity::BusyInSubagents);
        if working(to) && !from.is_some_and(working) {
            self.actions.turns.insert(agent, self.clock.wall());
        }
    }

    /// The open action an idle lead shows it waits on: its oldest required
    /// one, else its oldest optional one. One you put off doesn't count.
    pub(super) fn action_overlay(&self, lead: AgentId) -> Option<AttentionId> {
        let now = self.clock.wall();
        (self.actions.open_of(lead))
            .filter(|kept| !kept.snoozed(now))
            .min_by_key(|kept| {
                (
                    kept.ask.need == ActionNeed::Optional,
                    kept.asked_at,
                    kept.id,
                )
            })
            .map(|kept| kept.id)
    }

    /// The titles of the actions `agent` waits on, oldest first, for the
    /// agent tools' cards.
    pub(super) fn waiting_on_user(&self, agent: AgentId) -> Vec<String> {
        let mut open: Vec<&Kept> = self.actions.open_of(agent).collect();
        open.sort_by_key(|kept| kept.asked_at);
        open.into_iter()
            .map(|kept| kept.ask.title.clone())
            .collect()
    }

    /// When the next action timer is due.
    pub(super) fn actions_deadline(&self) -> Option<Instant> {
        let wall = self.clock.wall();
        let now = self.clock.now();
        let at = |stamp: Timestamp| now + Duration::from_millis(stamp.0.saturating_sub(wall.0));
        let settings = self.action_settings();
        let clocks = (self.actions.kept.values()).flat_map(|kept| {
            let mut due = Vec::new();
            if kept.is_open() {
                due.extend(kept.clock.later_until);
                due.extend(kept.clock.fallback_at);
                due.extend(kept.clock.expires_at);
                if !kept.snoozed(wall) {
                    due.extend(next_reminder(&settings, kept));
                    due.extend(fallback_warning(&settings, kept).filter(|_| !kept.warned));
                }
            }
            due.extend(kept.secret.as_ref().map(|secret| secret.until));
            due
        });
        let holds = self.actions.holds.iter().map(|hold| hold.until);
        clocks
            .map(at)
            .chain(holds)
            .chain(self.actions.next_check)
            .min()
    }

    /// Runs every action timer that's due.
    pub(super) fn actions_due(&mut self) {
        let now = self.clock.now();
        let wall = self.clock.wall();
        let (due, holds): (Vec<Hold>, Vec<Hold>) = std::mem::take(&mut self.actions.holds)
            .into_iter()
            .partition(|hold| hold.until <= now);
        self.actions.holds = holds;
        for hold in due {
            self.reply_action(hold.reply, hold.id);
        }
        let settings = self.action_settings();
        let open: Vec<AttentionId> = (self.actions.kept.values())
            .filter(|kept| kept.is_open())
            .map(|kept| kept.id)
            .collect();
        for id in open {
            let Some(kept) = self.actions.kept.get_mut(&id) else {
                continue;
            };
            let mut alert = false;
            let mut back = false;
            if kept.clock.later_until.is_some_and(|until| until <= wall) {
                // A Later that ends brings it back with one reminder.
                kept.clock.later_until = None;
                (alert, back) = (true, true);
            } else if !kept.snoozed(wall) {
                // Reminders that fell due together, as after a sleep, go
                // as one.
                while next_reminder(&settings, kept).is_some_and(|at| at <= wall) {
                    kept.reminded = kept.reminded.saturating_add(1);
                    alert = true;
                }
                if !kept.warned && fallback_warning(&settings, kept).is_some_and(|at| at <= wall) {
                    kept.warned = true;
                    alert = true;
                }
            }
            let fell = kept.clock.fallback_at.is_some_and(|at| at <= wall);
            let expired = kept.clock.expires_at.is_some_and(|at| at <= wall);
            if alert && !fell && !expired {
                kept.clock.alerted_at = wall;
                kept.clock.reminded_at = Some(wall);
            }
            let (lead, asked_at) = (kept.lead, kept.asked_at);
            if back {
                self.show_again(lead, asked_at);
            }
            if fell {
                self.fall_back(id, false);
            } else if expired {
                self.expire(id);
            } else if alert {
                self.changed(id);
                self.publish(lead);
            }
        }
        let gone: Vec<AttentionId> = (self.actions.kept.values())
            .filter(|kept| {
                kept.secret
                    .as_ref()
                    .is_some_and(|secret| secret.until <= wall)
            })
            .map(|kept| kept.id)
            .collect();
        for id in gone {
            self.drop_secret(id);
        }
        if self.actions.next_check.is_some_and(|at| at <= now) {
            self.actions.next_check = None;
            self.run_checks();
        }
        self.forget_old_actions(&settings);
    }

    /// Forgets closed actions past every use: their key's memory, Done
    /// anyway, a secret's file and anything owed.
    fn forget_old_actions(&mut self, settings: &ActionSettings) {
        let wall = self.clock.wall();
        let keep_for = (u64::from(settings.remember_hours) * HOUR).max(LATE_DONE);
        let old: Vec<AttentionId> = (self.actions.kept.values())
            .filter(|kept| {
                kept.owed.is_none()
                    && kept.secret.is_none()
                    && kept
                        .end
                        .as_ref()
                        .is_some_and(|end| wall.0.saturating_sub(end.at.0) > keep_for)
            })
            .map(|kept| kept.id)
            .collect();
        for id in old {
            self.actions.kept.remove(&id);
            if let Err(err) = self.db.remove_action(id) {
                warn!(%err, %id, "couldn't forget an old action");
            }
        }
    }

    /// Runs the checks again after the device's interval while an open
    /// action has one.
    fn schedule_checks(&mut self) {
        let any =
            (self.actions.kept.values()).any(|kept| kept.is_open() && kept.ask.check.is_some());
        if !any {
            self.actions.next_check = None;
            return;
        }
        if self.actions.checking || self.actions.next_check.is_some() {
            return;
        }
        let every = u64::from(self.action_settings().check_seconds);
        self.actions.next_check = Some(self.clock.now() + Duration::from_secs(every));
    }

    /// Looks at every open action's check, off the loop.
    fn run_checks(&mut self) {
        let looks: Vec<(AttentionId, crate::session::clock::BoxFuture<Seen>)> =
            (self.actions.kept.values())
                .filter(|kept| kept.is_open())
                .filter_map(|kept| {
                    let check = kept.ask.check.clone()?;
                    Some((kept.id, self.look(&kept.ask, check)))
                })
                .collect();
        if looks.is_empty() {
            return;
        }
        self.actions.checking = true;
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let mut seen = Vec::with_capacity(looks.len());
            for (id, look) in looks {
                seen.push((id, look.await));
            }
            let _ = tx.send(Input::Actions(Box::new(Later::Checked(seen))));
        });
    }

    /// One look at whether `check` passes for an action asked as `ask`.
    fn look(&self, ask: &ActionAsk, check: ActionCheck) -> crate::session::clock::BoxFuture<Seen> {
        let here = ask.device == self.device;
        let elsewhere = || {
            Seen::Cannot(format!(
                "Can't check {} from here; press Done when it's done",
                ask.device_name
            ))
        };
        let checker = self.actions.checker.clone();
        match check {
            ActionCheck::UsbDevice { platform } if here => Box::pin(async move {
                match checker.usb(platform).await {
                    Ok(Some(what)) => Seen::Yes(what),
                    Ok(None) => Seen::No,
                    Err(why) => Seen::Cannot(why),
                }
            }),
            ActionCheck::TestHost { kind } if here => {
                let ready = self
                    .hub
                    .pick(|entity| match entity {
                        Entity::TestHost(host) if host.kind == kind => Some(host.state),
                        _ => None,
                    })
                    .into_iter()
                    .any(|state| matches!(state, TestHostState::Warm | TestHostState::Leased));
                let seen = if ready {
                    Seen::Yes(format!("the {} test host ready", kind_words(kind)))
                } else {
                    Seen::No
                };
                Box::pin(async move { seen })
            }
            ActionCheck::PathExists { path } if here => Box::pin(async move {
                if checker.path(path.clone()).await {
                    Seen::Yes(format!("{path} there"))
                } else {
                    Seen::No
                }
            }),
            ActionCheck::PortOpen { host, port } => Box::pin(async move {
                if checker.port(host.clone(), port).await {
                    Seen::Yes(format!("something listening at {host}:{port}"))
                } else {
                    Seen::No
                }
            }),
            ActionCheck::DeviceOnline { device } => {
                let peers = self.agent_tools.peers.clone();
                let name = (peers.name_of(device)).unwrap_or_else(|| device.to_string());
                Box::pin(async move {
                    match peers.reach(device).await {
                        Ok(()) => Seen::Yes(format!("{name} online")),
                        Err(_) => Seen::No,
                    }
                })
            }
            ActionCheck::UsbDevice { .. }
            | ActionCheck::TestHost { .. }
            | ActionCheck::PathExists { .. } => {
                let seen = elsewhere();
                Box::pin(async move { seen })
            }
        }
    }

    /// Takes in what came back for actions.
    pub(super) fn actions_later(&mut self, later: Later) {
        match later {
            Later::Prechecked {
                reply,
                opening,
                seen: Some(what),
            } => self.done_before_asking(reply, *opening, what),
            Later::Prechecked { reply, opening, .. } => self.open_action(reply, *opening),
            Later::Checked(seen) => {
                self.actions.checking = false;
                for (id, seen) in seen {
                    self.action_checked(id, seen);
                }
                self.schedule_checks();
            }
        }
    }

    /// An ask MaxHQ saw done before its card opened: its call answers
    /// done, and it's kept so asking again by key finds it.
    fn done_before_asking(&mut self, reply: Reply, opening: Opening, saw: String) {
        let now = self.clock.wall();
        let id = AttentionId::generate();
        let kept = Kept {
            id,
            lead: opening.lead,
            call: opening.call,
            ask: opening.ask,
            clock: ActionClock {
                fallback_at: None,
                expires_at: None,
                later_until: None,
                alerted_at: now,
                reminded_at: None,
            },
            asked_at: now,
            reminded: 0,
            warned: false,
            item: ItemId(format!("{ITEM}{id}")),
            checking: None,
            end: Some(ActionEnd {
                saw: Some(saw),
                ..self.end_of(ActionState::Done, None)
            }),
            owed: None,
            secret: None,
            shown: false,
        };
        self.actions.kept.insert(id, kept);
        self.store_action(id);
        self.reply_action(reply, id);
    }

    /// Takes in what one action's check found.
    fn action_checked(&mut self, id: AttentionId, seen: Seen) {
        let Some(kept) = self
            .actions
            .kept
            .get(&id)
            .filter(|kept| kept.is_open())
            .cloned()
        else {
            return;
        };
        let checking = match seen {
            Seen::Yes(what) => {
                let note = words::done_note(
                    &kept.framed(),
                    &id.to_string(),
                    None,
                    None,
                    None,
                    Some(&what),
                    true,
                );
                let end = ActionEnd {
                    saw: Some(what),
                    ..self.end_of(ActionState::Done, None)
                };
                self.close_action(id, end, Then::Wake(note));
                return;
            }
            Seen::No => ActionCheckState::Watching,
            Seen::Cannot(why) => ActionCheckState::Unavailable { why },
        };
        if kept.checking.as_ref() == Some(&checking) {
            return;
        }
        if let Some(found) = self.actions.kept.get_mut(&id) {
            found.checking = Some(checking);
        }
        self.changed(id);
    }
}

/// What an answer to a closed action hears.
fn closed_outcome(kept: &Kept) -> AnswerOutcome {
    match kept.end.as_ref().map(|end| end.state) {
        Some(ActionState::Withdrawn) => AnswerOutcome::Refused {
            reason: WENT.into(),
        },
        _ => AnswerOutcome::Expired,
    }
}

/// When the next of the device's reminders is due for `kept`, if one is
/// left.
fn next_reminder(settings: &ActionSettings, kept: &Kept) -> Option<Timestamp> {
    let minutes = settings.reminders.get(usize::from(kept.reminded))?;
    Some(Timestamp(
        kept.asked_at.0.saturating_add(u64::from(*minutes) * MINUTE),
    ))
}

/// How many of the device's reminders were due for `kept` by `now`, which
/// a restart counts as sent.
fn passed(settings: &ActionSettings, kept: &Kept, now: Timestamp) -> u8 {
    let due = (settings.reminders.iter())
        .filter(|minutes| {
            kept.asked_at
                .0
                .saturating_add(u64::from(**minutes) * MINUTE)
                <= now.0
        })
        .count();
    u8::try_from(due).unwrap_or(u8::MAX).max(kept.reminded)
}

/// When an optional action reminds you before its fallback, if its wait
/// is long enough for one.
fn fallback_warning(settings: &ActionSettings, kept: &Kept) -> Option<Timestamp> {
    let before = u64::from(settings.fallback_reminder_minutes) * MINUTE;
    let at = kept.clock.fallback_at?;
    let window = at.0.saturating_sub(kept.asked_at.0);
    (before > 0 && window >= before * 3).then(|| Timestamp(at.0 - before))
}

/// What a check looks for, in the words a note uses.
fn check_words(check: &ActionCheck) -> String {
    match check {
        ActionCheck::UsbDevice { platform } => match platform {
            maxhq_protocol::actions::UsbPlatform::Ios => "an iPhone on USB".into(),
            maxhq_protocol::actions::UsbPlatform::Android => "an Android phone on USB".into(),
        },
        ActionCheck::DeviceOnline { .. } => "the device online".into(),
        ActionCheck::TestHost { kind } => format!("the {} test host ready", kind_words(*kind)),
        ActionCheck::PortOpen { host, port } => format!("anything listening at {host}:{port}"),
        ActionCheck::PathExists { path } => path.clone(),
    }
}

/// A test host's kind in words.
fn kind_words(kind: TestKind) -> &'static str {
    match kind {
        TestKind::IosSimulator => "iOS Simulator",
        TestKind::AndroidEmulator => "Android emulator",
        TestKind::Linux => "Linux",
        TestKind::Macos => "macOS",
    }
}

/// `text` cut to `most` characters.
fn clip(text: &str, most: usize) -> String {
    text.chars().take(most).collect()
}

/// The ID a card's item has, as the store keys it.
trait ItemIdOf {
    fn item_id(&self) -> String;
}

impl ItemIdOf for TimelineItem {
    fn item_id(&self) -> String {
        self.id.0.clone()
    }
}
