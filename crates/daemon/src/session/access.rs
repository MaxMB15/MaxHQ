// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Access an agent asks you for that its grant doesn't give: a test device,
//! or starting an agent. While the device's setting is Ask me, the lead
//! agent at the top of its tree asks on a card in its feed, as it does to
//! reach an agent past its grant: Allow once lets the one call go, a time
//! limit lets calls like it go until the time you pick, Always keeps it in
//! the grant, and Deny refuses it. An agent without a grant asks too, and
//! a time limit or Always gives it a grant that holds only what you
//! allowed. An agent another agent started asks in its own feed, naming
//! the agent that started it, and a time limit or Always changes the grant
//! it was started under, when that grant is kept on this device. Under
//! Refuse, the call is refused as before. An agent a task or a key
//! started, a task, a key, a call from another device and the dispatcher
//! never ask. Cards live in memory, as the reach cards do; the rights you
//! gave for a time are kept on the grant with their end, and go once it
//! passes.

use std::time::{Duration, Instant};

use maxhq_core::agents::{self as rules, holds_only_pills, Refusal};
use maxhq_core::leases::LeaseCall;
use maxhq_core::tools::agents::WAIT;
use maxhq_core::tools::Call;
use maxhq_protocol::agents::{Actor, Permission, TestDevices, Timed};
use maxhq_protocol::attention::{AnswerOutcome, AttentionAnswer, AttentionKind, AttentionOption};
use maxhq_protocol::ids::{
    AccountId, AgentId, AttentionId, ClientId, DeviceId, IdempotencyKey, PermissionId, WorkspaceId,
};
use maxhq_protocol::leases::TestKind;
use maxhq_protocol::message::{ActionOutcome, AgentPlace};
use maxhq_protocol::model::Vendor;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{
    AccessAsk, AccessWant, Consent, ConsentFact, Question, QuestionOption, TimelineItem,
};
use tracing::warn;

use super::agent_tools::Calling;
use super::consent::Pending;
use super::folders::picked;
use super::reach::{ALLOW_ONCE, ALLOW_ONCE_ID, DENY, DENY_ID};
use super::Manager;
use crate::leases::kind_label;

/// The card's question, which clients know it by.
pub const QUESTION: &str = "agent-access";
/// The answer that keeps what the agent asked for in its grant.
pub const ALWAYS: &str = "Always";
/// The app's id for Always.
pub const ALWAYS_ID: &str = "always";
/// How the id of a time limit starts, before its minutes.
pub const FOR_PREFIX: &str = "allow_for:";
/// The notification's button that allows it for an hour.
pub const FOR_HOUR_ID: &str = "allow_for:60";
/// The shortest time limit, in minutes.
pub const MIN_MINUTES: u32 = 1;
/// The longest time limit, in minutes: 30 days.
pub const MAX_MINUTES: u32 = 30 * 24 * 60;

/// What a lease reads when you say no.
const LEASE_DENIED: &str = "The user didn't let you lease that test device.";
/// What a start reads when you say no.
const START_DENIED: &str = "The user didn't let you start that agent.";
/// What a call reads when nobody answered in time.
const UNANSWERED: &str = "The user didn't answer in time, so this call didn't go.";
/// What a call reads while a card of its caller's waits.
const ONE_AT_A_TIME: &str = "You already asked the user for access. Wait for that answer first.";
/// The most a card's line in the inbox and its notification say.
const SUMMARY_CHARS: usize = 200;
/// How long before a timed right ends the loop looks again at most, so a
/// wall clock that jumps can't keep a right open long.
const RIGHT_TICK: Duration = Duration::from_secs(60);

/// What a call asks for that its grant doesn't give.
#[derive(Clone, Debug)]
pub(super) enum Wanted {
    /// A lease of a test device of this kind, here.
    Lease { kind: TestKind },
    /// Starting an agent here.
    Start {
        vendor: Vendor,
        account: AccountId,
        place: AgentPlace,
        workspace: Option<WorkspaceId>,
        /// The start's request, which Allow once lets go.
        request: IdempotencyKey,
    },
}

impl Wanted {
    /// Whether you may allow what `refusal` turns down on a card. Limits,
    /// modes, devices and containers aren't asked about.
    pub(super) fn asks(&self, refusal: &Refusal) -> bool {
        match self {
            Wanted::Lease { .. } => matches!(refusal, Refusal::TestKind(_)),
            Wanted::Start { .. } => matches!(
                refusal,
                Refusal::NoStarts
                    | Refusal::Vendor(_)
                    | Refusal::Account
                    | Refusal::Place
                    | Refusal::Depth
            ),
        }
    }
}

/// A card waiting for your answer, and the call it holds.
pub(super) struct AccessAsking {
    event: AttentionId,
    item: TimelineItem,
    pending: Pending,
    /// The caller's lead, whose feed shows the card.
    lead: AgentId,
    want: Wanted,
    /// The caller's grant, or none for an agent without one.
    permission: Option<PermissionId>,
    pub(super) until: Instant,
}

/// An answer to an access or reach card.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Answer {
    Once,
    /// For this many minutes.
    For(u32),
    Always,
    Deny,
}

/// The minutes a time limit's id names, within the bounds, or none.
pub(super) fn minutes(id: &str) -> Option<u32> {
    let minutes: u32 = id.strip_prefix(FOR_PREFIX)?.parse().ok()?;
    (MIN_MINUTES..=MAX_MINUTES)
        .contains(&minutes)
        .then_some(minutes)
}

/// What an answer to a card on `question` picks: a button by its id, or an
/// option by its label from an app that only knows those. `always` is the
/// Always option's label, when the card offers it, and only then a time
/// limit. None for an answer the card doesn't offer.
pub(super) fn card_answer(
    answer: &AttentionAnswer,
    question: &str,
    always: Option<&str>,
) -> Option<Answer> {
    match answer {
        AttentionAnswer::Option { id } if id == ALLOW_ONCE_ID => Some(Answer::Once),
        AttentionAnswer::Option { id } if id == DENY_ID => Some(Answer::Deny),
        AttentionAnswer::Option { id } if id == ALWAYS_ID => always.map(|_| Answer::Always),
        AttentionAnswer::Option { id } => always.and(minutes(id)).map(Answer::For),
        AttentionAnswer::Dismiss => Some(Answer::Deny),
        _ => match picked(answer, question)? {
            ALLOW_ONCE => Some(Answer::Once),
            DENY => Some(Answer::Deny),
            pick if always == Some(pick) => Some(Answer::Always),
            _ => None,
        },
    }
}

/// A time limit in words, such as "15 min", "1 h" or "1 day 2 h".
pub(super) fn duration_words(minutes: u32) -> String {
    let (days, hours, rest) = (minutes / 1440, minutes % 1440 / 60, minutes % 60);
    let mut parts = Vec::new();
    match days {
        0 => {}
        1 => parts.push("1 day".to_owned()),
        days => parts.push(format!("{days} days")),
    }
    if hours > 0 {
        parts.push(format!("{hours} h"));
    }
    if rest > 0 || parts.is_empty() {
        parts.push(format!("{rest} min"));
    }
    parts.join(" ")
}

/// The answer a closed card shows.
pub(super) fn answer_label(answer: Answer, always: &str) -> String {
    match answer {
        Answer::Once => ALLOW_ONCE.to_owned(),
        Answer::For(minutes) => format!("Allow for {}", duration_words(minutes)),
        Answer::Always => always.to_owned(),
        Answer::Deny => DENY.to_owned(),
    }
}

/// The buttons a notification can offer: Allow once, For 1 hour and Deny,
/// never Always, so a quick tap can't widen access for good.
pub(super) fn timed_options() -> Vec<AttentionOption> {
    vec![
        AttentionOption {
            id: ALLOW_ONCE_ID.to_owned(),
            label: ALLOW_ONCE.to_owned(),
            kind: Some("allow_once".to_owned()),
        },
        AttentionOption {
            id: FOR_HOUR_ID.to_owned(),
            label: "For 1 hour".to_owned(),
            kind: Some("allow_always".to_owned()),
        },
        AttentionOption {
            id: DENY_ID.to_owned(),
            label: DENY.to_owned(),
            kind: Some("reject_once".to_owned()),
        },
    ]
}

impl Manager {
    /// The lead agent that may ask you for access on a card: an agent here
    /// at the top of its tree, or one another agent started, not the
    /// dispatcher, calling from this device, while the device asks.
    fn asking_lead(&self, caller: Calling) -> Option<AgentId> {
        if caller.device.is_some()
            || !matches!(caller.actor, Actor::Agent { .. })
            || !self.device_settings().missing_access.is_ask()
        {
            return None;
        }
        let lead = self.feed_of_actor(caller.actor)?;
        let top = caller.level == 0 || self.starter(lead).is_some();
        (top && !self.is_dispatcher(lead)).then_some(lead)
    }

    /// The agent that started `agent` with the agent tools, when an agent
    /// did rather than a task or a key.
    fn starter(&self, agent: AgentId) -> Option<AgentId> {
        match self.held.get(&agent)?.origin?.by {
            Actor::Agent { agent } => Some(agent),
            _ => None,
        }
    }

    /// The lead agent a call on `device` from a caller without a grant of
    /// its own asks you through, or none when it's refused as before: a
    /// lease, a start, or a message, read, wait or stop of an agent here.
    /// Only an agent at the top of its tree calls without a grant; one
    /// another agent started acts under the grant it was started under.
    pub(super) fn access_lead(
        &self,
        caller: Calling,
        call: &Call,
        device: DeviceId,
    ) -> Option<AgentId> {
        let asks = matches!(
            call,
            Call::StartAgent(_)
                | Call::Lease(_)
                | Call::SendAgent(_)
                | Call::InterruptAgent(_)
                | Call::WaitAgent(_)
                | Call::ReadAgent(_)
        );
        if !asks || device != self.device || caller.level != 0 {
            return None;
        }
        self.asking_lead(caller)
    }

    /// The lead agent a caller asks you through when `permission` doesn't
    /// give what it calls for: its own grant, or the one it would get, or
    /// for an agent another agent started, the grant it acts under when
    /// that's kept here, where the card's answer changes it.
    pub(super) fn access_asker(&self, caller: Calling, permission: &Permission) -> Option<AgentId> {
        let lead = self.asking_lead(caller)?;
        let under = if caller.level == 0 {
            permission.holder == caller.actor
        } else {
            caller.permission == Some(permission.id) && permission.home == self.device
        };
        let usable = !holds_only_pills(permission) && permission.id != rules::read_right_id();
        let kept = self.agent_tools.permissions.contains_key(&permission.id)
            || permission.id == rules::asked_right_id(lead);
        (under && usable && kept).then_some(lead)
    }

    /// Whether `actor` holds the lease a call acts on.
    pub(super) fn holds_lease(&self, actor: Actor, call: &LeaseCall) -> bool {
        call.lease().is_some_and(|lease| {
            matches!(self.hub.get(&EntityKey::TestLease(lease)),
                Some(Entity::TestLease(found)) if found.holder == actor)
        })
    }

    /// Whether a card of `lead`'s waits, of either kind.
    pub(super) fn asks_already(&self, lead: AgentId) -> bool {
        self.agent_tools.access_asks.iter().any(|a| a.lead == lead)
            || self.agent_tools.reach_asks.iter().any(|a| a.lead == lead)
    }

    /// Holds a call for your answer on a card in `lead`'s feed. Only one
    /// card of a lead's waits at a time.
    pub(super) fn ask_access(
        &mut self,
        lead: AgentId,
        want: Wanted,
        pending: Pending,
        permission: &Permission,
    ) {
        if self.asks_already(lead) {
            return self.reply_now(pending.reply, Err(ONE_AT_A_TIME.into()));
        }
        let granted = self.agent_tools.permissions.contains_key(&permission.id);
        let (wants, outside) = match &want {
            Wanted::Lease { kind } => (
                AccessWant::Lease { kind: *kind },
                granted && permission.test_devices() == TestDevices::Allowed,
            ),
            Wanted::Start { vendor, place, .. } => (
                AccessWant::Start {
                    vendor: *vendor,
                    place: Some(self.place_fact(place).1),
                },
                granted && permission.starts,
            ),
        };
        let started_by = (pending.caller.level > 0)
            .then(|| self.starter(lead))
            .flatten()
            .map(|starter| self.agent_title(starter));
        let ask = AccessAsk {
            caller: self.agent_title(lead),
            want: wants,
            device: self.booked_name(self.device),
            granted,
            outside,
            started_by,
        };
        let question = access_question(&ask);
        let summary = access_summary(&ask);
        let (event, item) = self.open_card(
            lead,
            QUESTION,
            summary,
            question,
            AttentionKind::Permission,
            timed_options(),
        );
        self.agent_tools.access_asks.push(AccessAsking {
            event,
            item,
            pending,
            lead,
            want,
            permission: granted.then_some(permission.id),
            until: self.clock.now() + Duration::from_secs(WAIT),
        });
    }

    /// Whether an event is a card about access an agent asked for.
    pub(super) fn is_access_card(&self, event: AttentionId) -> bool {
        self.agent_tools
            .access_asks
            .iter()
            .any(|a| a.event == event)
    }

    /// Answers a card about access an agent asked for. Only a person can,
    /// so an agent's tool route hears there's no such event, and an answer
    /// the card doesn't offer leaves it open. Always widens the grant for
    /// good, so a phone whose switch is off can't pick it; a time limit
    /// ends by itself, so it can.
    pub(super) fn answer_access_card(
        &mut self,
        conn: u64,
        key: IdempotencyKey,
        event: AttentionId,
        answer: &AttentionAnswer,
        by: ClientId,
    ) -> AnswerOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let Some(index) = (self.agent_tools.access_asks.iter())
            .position(|asking| asking.event == event)
            .filter(|_| person)
        else {
            return AnswerOutcome::UnknownEvent;
        };
        let Some(pick) = card_answer(answer, QUESTION, Some(ALWAYS)) else {
            return AnswerOutcome::UnknownEvent;
        };
        if pick == Answer::Always && self.held_back(conn) {
            return AnswerOutcome::UnknownEvent;
        }
        let asking = self.agent_tools.access_asks.swap_remove(index);
        self.record_answer(event, key, by);
        let label = answer_label(pick, ALWAYS);
        self.close_timed_card(asking.event, asking.item, QUESTION, Some(vec![label]));
        let Pending {
            reply,
            caller,
            call,
            raw,
        } = asking.pending;
        let now = self.clock.wall();
        match pick {
            Answer::Deny => {
                let reason = match asking.want {
                    Wanted::Lease { .. } => LEASE_DENIED,
                    Wanted::Start { .. } => START_DENIED,
                };
                self.reply_now(reply, Err(reason.into()));
                return AnswerOutcome::Accepted;
            }
            Answer::Once => match &asking.want {
                Wanted::Lease { kind } => {
                    self.agent_tools.lease_once.insert((asking.lead, *kind));
                }
                Wanted::Start { request, .. } => {
                    self.agent_tools.start_once.insert(*request);
                }
            },
            Answer::For(minutes) => {
                let mut kept = self.kept_grant(asking.permission, asking.lead);
                let right = match asking.want {
                    Wanted::Lease { kind } => Timed::Lease {
                        kind,
                        device: self.device,
                    },
                    Wanted::Start { .. } => Timed::Start {
                        device: self.device,
                    },
                };
                rules::add_timed(&mut kept, right, until_after(now, minutes));
                if let ActionOutcome::Refused { reason } = self.grant(kept) {
                    self.reply_now(reply, Err(reason));
                    return AnswerOutcome::Accepted;
                }
            }
            Answer::Always => {
                let mut kept = self.kept_grant(asking.permission, asking.lead);
                match &asking.want {
                    Wanted::Lease { kind } => rules::allow_lease(&mut kept, *kind),
                    Wanted::Start {
                        vendor,
                        account,
                        place,
                        workspace,
                        ..
                    } => rules::allow_start(
                        &mut kept,
                        &rules::Start {
                            device: self.device,
                            vendor: *vendor,
                            account: *account,
                            place,
                            workspace: *workspace,
                            mode: None,
                            counts: None,
                        },
                    ),
                }
                if let ActionOutcome::Refused { reason } = self.grant(kept) {
                    self.reply_now(reply, Err(reason));
                    return AnswerOutcome::Accepted;
                }
            }
        }
        self.run_agent_call(reply, caller, call, raw, false);
        AnswerOutcome::Accepted
    }

    /// The grant a card's answer keeps what you allowed on: the caller's
    /// own, or for an agent without one, the one it gets.
    pub(super) fn kept_grant(&self, permission: Option<PermissionId>, lead: AgentId) -> Permission {
        let asked = rules::asked_right_id(lead);
        permission
            .into_iter()
            .chain([asked])
            .find_map(|id| self.agent_tools.permissions.get(&id).cloned())
            .unwrap_or_else(|| rules::asked_right(lead, self.device))
    }

    /// Takes back `lead`'s cards, as [`Manager::withdraw_cards`] does.
    pub(super) fn withdraw_access_cards(&mut self, lead: AgentId) {
        let ended: Vec<AccessAsking> = (self.agent_tools.access_asks)
            .extract_if(.., |asking| asking.lead == lead)
            .collect();
        for asking in ended {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.reply_now(asking.pending.reply, Err(super::consent::STOPPED.into()));
        }
    }

    /// Refuses the calls whose cards nobody answered in time.
    pub(super) fn expire_access_cards(&mut self) {
        let now = self.clock.now();
        let ended: Vec<AccessAsking> = self
            .agent_tools
            .access_asks
            .extract_if(.., |asking| asking.until <= now)
            .collect();
        for asking in ended {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.reply_now(asking.pending.reply, Err(UNANSWERED.into()));
        }
    }

    /// Drops the rights you gave for a time that have ended, and the grant
    /// a card gave an agent without one once it holds nothing more.
    pub(super) fn drop_ended_rights(&mut self) {
        let now = self.clock.wall();
        let ended: Vec<Permission> = (self.agent_tools.permissions.values())
            .filter(|permission| permission.timed.iter().any(|kept| kept.until.0 <= now.0))
            .cloned()
            .collect();
        for mut permission in ended {
            rules::drop_ended(&mut permission, now);
            let id = permission.id;
            let empty = match permission.holder {
                Actor::Agent { agent } => {
                    id == rules::asked_right_id(agent)
                        && permission == rules::asked_right(agent, permission.home)
                }
                _ => false,
            };
            let outcome = if empty {
                self.revoke(id)
            } else {
                self.grant(permission)
            };
            if let ActionOutcome::Refused { reason } = outcome {
                warn!(%reason, permission = %id, "couldn't drop the rights that ended");
            }
        }
    }

    /// When the first right you gave for a time ends.
    pub(super) fn right_deadline(&self) -> Option<Instant> {
        let until = self.agent_tools.next_right_end()?;
        let wall = self.clock.wall();
        let wait = Duration::from_millis(until.0.saturating_sub(wall.0)).min(RIGHT_TICK);
        Some(self.clock.now() + wait)
    }
}

/// `minutes` after `now`.
pub(super) fn until_after(now: Timestamp, minutes: u32) -> Timestamp {
    Timestamp(now.0.saturating_add(u64::from(minutes) * 60_000))
}

/// What the agent wants, in a few words, such as "an iOS Simulator on
/// Studio" or "a Codex agent in app on Studio".
fn wanted_words(ask: &AccessAsk) -> String {
    match &ask.want {
        AccessWant::Lease { kind } => format!("{} on {}", kind_label(*kind), ask.device),
        AccessWant::Start { vendor, place } => match place {
            Some(place) => format!("{} in {place} on {}", vendor.name(), ask.device),
            None => format!("{} on {}", vendor.name(), ask.device),
        },
    }
}

/// The card's title, such as "Planner wants a test device".
pub(super) fn access_title(ask: &AccessAsk) -> String {
    match ask.want {
        AccessWant::Lease { .. } => format!("{} wants a test device", ask.caller),
        AccessWant::Start { .. } => format!("{} wants to start an agent", ask.caller),
    }
}

/// What could go wrong if you allow it.
pub(super) fn access_risk(ask: &AccessAsk) -> String {
    match &ask.want {
        AccessWant::Lease { kind } => format!(
            "{} would lease the {} on {}. It runs what the agent sends it: apps it installs and \
             commands it runs.",
            ask.caller,
            kind_label(*kind),
            ask.device
        ),
        AccessWant::Start { vendor, .. } => format!(
            "A new {} agent would work on its own with your account and use its usage. {} can \
             control it and the agents it starts.",
            vendor.name(),
            ask.caller
        ),
    }
}

/// Why the agent asks.
pub(super) fn access_why(ask: &AccessAsk) -> String {
    if !ask.granted {
        return format!(
            "{} has no Agent access, so it asks you each time.",
            ask.caller
        );
    }
    if ask.started_by.is_some() {
        let under = "It runs under the Agent access it was started with";
        return match (&ask.want, ask.outside) {
            (AccessWant::Lease { kind }, true) => {
                format!("{under}, which doesn't list the {}.", kind_label(*kind))
            }
            (AccessWant::Lease { .. }, false) => {
                format!("{under}, which asks you before each lease.")
            }
            (AccessWant::Start { .. }, true) => {
                format!("{under}, which lets it start agents, but not this one.")
            }
            (AccessWant::Start { .. }, false) => {
                format!("{under}, which doesn't let it start agents.")
            }
        };
    }
    match (&ask.want, ask.outside) {
        (AccessWant::Lease { kind }, true) => {
            format!("Its Agent access doesn't list the {}.", kind_label(*kind))
        }
        (AccessWant::Lease { .. }, false) => {
            "Its Agent access asks you before each lease.".to_owned()
        }
        (AccessWant::Start { .. }, true) => {
            "Its Agent access lets it start agents, but not this one.".to_owned()
        }
        (AccessWant::Start { .. }, false) => {
            "Its Agent access doesn't let it start agents.".to_owned()
        }
    }
}

/// The card's line in the inbox and its notification.
pub(super) fn access_summary(ask: &AccessAsk) -> String {
    let line = format!(
        "{}: {}. Hold to answer.",
        access_title(ask),
        wanted_words(ask)
    );
    line.chars().take(SUMMARY_CHARS).collect()
}

/// The card's question. An app that knows these cards draws its own from
/// the ask, with a time limit and Always; an older one shows this text
/// with Allow once and Deny.
pub(super) fn access_question(ask: &AccessAsk) -> Question {
    let title = access_title(ask);
    let risk = access_risk(ask);
    let mut text = format!("{risk}\n\n{}\n", access_why(ask));
    let mut facts = vec![("Agent", ask.caller.clone())];
    if let Some(starter) = &ask.started_by {
        facts.push(("Started by", starter.clone()));
    }
    match &ask.want {
        AccessWant::Lease { kind } => facts.push(("Test device", kind_label(*kind).to_owned())),
        AccessWant::Start { vendor, place } => {
            facts.push(("Vendor", vendor.name().to_owned()));
            if let Some(place) = place {
                facts.push(("Place", place.clone()));
            }
        }
    }
    facts.push(("Device", ask.device.clone()));
    for (label, value) in &facts {
        text.push_str(&format!("\n{label}: {value}"));
    }
    let choice = |label: &str, description: &str| QuestionOption {
        label: label.to_owned(),
        description: Some(description.to_owned()),
    };
    let once = match ask.want {
        AccessWant::Lease { .. } => "This one lease, until it closes or its time runs out.",
        AccessWant::Start { .. } => "This one agent.",
    };
    Question {
        id: QUESTION.to_owned(),
        header: Some(title.clone()),
        text,
        options: vec![
            choice(ALLOW_ONCE, once),
            choice(DENY, "The call fails and the agent reads that you said no."),
        ],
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
            reach: None,
            access: Some(ask.clone()),
            moving: None,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_limits_stay_in_bounds() {
        assert_eq!(minutes("allow_for:60"), Some(60));
        assert_eq!(minutes("allow_for:1"), Some(1));
        assert_eq!(minutes("allow_for:43200"), Some(43_200));
        assert_eq!(minutes("allow_for:0"), None);
        assert_eq!(minutes("allow_for:43201"), None);
        assert_eq!(minutes("allow_for:-5"), None);
        assert_eq!(minutes("allow_for:"), None);
        assert_eq!(minutes("allow_once"), None);
    }

    #[test]
    fn durations_read_as_words() {
        assert_eq!(duration_words(15), "15 min");
        assert_eq!(duration_words(60), "1 h");
        assert_eq!(duration_words(90), "1 h 30 min");
        assert_eq!(duration_words(1440), "1 day");
        assert_eq!(duration_words(1500), "1 day 1 h");
        assert_eq!(duration_words(43_200), "30 days");
        assert_eq!(answer_label(Answer::For(240), ALWAYS), "Allow for 4 h");
    }

    #[test]
    fn a_time_limit_needs_the_card_to_offer_one() {
        let timed = AttentionAnswer::Option {
            id: FOR_HOUR_ID.to_owned(),
        };
        assert_eq!(
            card_answer(&timed, QUESTION, Some(ALWAYS)),
            Some(Answer::For(60))
        );
        assert_eq!(card_answer(&timed, QUESTION, None), None);
        let always = AttentionAnswer::Option {
            id: ALWAYS_ID.to_owned(),
        };
        assert_eq!(card_answer(&always, QUESTION, None), None);
        assert_eq!(
            card_answer(&AttentionAnswer::Dismiss, QUESTION, None),
            Some(Answer::Deny)
        );
    }
}
