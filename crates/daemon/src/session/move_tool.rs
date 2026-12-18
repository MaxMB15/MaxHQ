// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The `move_agent` tool. A move stops an agent you may have started, so
//! one a tool asks for waits for your answer on a card in the caller's
//! feed, as a task an agent makes does. Before the card opens, the device
//! the agent leaves says it can go and the device it goes to says what it
//! will run as there, so the card names both. The agent starts there in
//! the lower of the mode it ran in and that device's default, and a second
//! Approve starts it in the higher one. Approve runs the move as the app's
//! Move does. Decline refuses it, and so does a card nobody answers in
//! time. A move that crosses a container's wall says so, with the risk the
//! container's own card names. Cards live in memory, so restarting `maxd`
//! drops them with the calls they hold.
//!
//! The card shows what the device the agent goes to found out about
//! itself, with a warning for each thing it's short of, which you may
//! pass. An agent that asks to move itself gets the same card, which can
//! also offer to let it move there without asking from then on; `move_self`
//! says what follows. The card for an agent on another device that asks for
//! itself has no feed here to go in, so it goes to the apps as an event that
//! holds its question, and they show it with that agent.

use std::time::{Duration, Instant};

use maxhq_core::agents::{
    self as rules, mode_name, mode_title, runnable, Ask, Target, NOT_ALLOWED,
};
use maxhq_core::moving::{self, work};
use maxhq_core::tools::agents::{Move, WAIT};
use maxhq_protocol::agents::{
    AccessLevel, AgentAt, AgentMoveStep, Departure, MoveCheck, MoveTo, Permission,
};
use maxhq_protocol::attention::{
    AnswerOutcome, AttentionAnswer, AttentionEvent, AttentionKind, AwayAsk,
};
use maxhq_protocol::ids::{AgentId, AttentionId, ClientId, DeviceId, IdempotencyKey, PermissionId};
use maxhq_protocol::making::{CodeFrom, MakeOrder};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::PermissionMode;
use maxhq_protocol::state::{Change, Entity};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{
    Consent, ConsentFact, MoveAsk, Question, QuestionOption, TimelineItem,
};
use maxhq_protocol::work::MoveWork;

use super::access::ALWAYS_ID;
use super::agent_tools::{failure, request_key, Calling, Reply, Then, NO_CONN};
use super::consent::{goes_inside, runs_outside};
use super::folders::picked;
use super::held::Open;
use super::idem::Outcome;
use super::move_agent::{Done, Later, Moves, ALREADY_THERE, NOT_HOME};
use super::move_away::AwayAsked;
use super::move_make::{to_place, By as MadeBy, Makes, There};
use super::move_self::Plan;
use super::move_work;
use super::{refused, Input, Manager};
use crate::drive::codex::requests::visible;
use crate::moves::vendor_name;

/// The card's question, which clients know it by.
pub const QUESTION: &str = "agent-move";
/// The same of a move that makes its place first. A client from before that
/// was possible doesn't know it, and shows the question's own words, which
/// say what gets made, instead of a card of its own that doesn't.
pub const MAKES: &str = "agent-move-makes";
/// Which place you picked on it, sent as its own answer. Without one it's
/// the first, which the question's words describe.
pub const PICKED: &str = "agent-move-place";
/// The two it can name.
pub const CONTAINER: &str = "container";
pub const CHECKOUT: &str = "checkout";
/// Runs the move.
pub const APPROVE: &str = "Approve";
/// Refuses it.
pub const DECLINE: &str = "Decline";
/// What the card asks for.
const TITLE: &str = "Move an agent to another device";
/// What the card asks for when an agent asks to move itself.
const OWN_TITLE: &str = "An agent asks to move to another device";

/// What a call reads when you say no.
pub(super) const DECLINED: &str = "The user didn't approve this move.";
/// What a call reads when nobody answered in time.
pub(super) const UNANSWERED: &str = "The user didn't answer in time, so the agent didn't move.";
/// What a call reads when there's no feed to ask in.
const NO_FEED: &str = "A move waits for the user's approval in MaxHQ, and this call has no \
                       agent's feed to ask in.";
/// What a call reads when the device it goes to would start the agent in
/// a broader mode than the caller's.
pub(super) const ABOVE_CALLER: &str =
    "That device's maxd is older and would start the agent in the mode it \
                            ran in, which is broader than yours. Update maxd there, or ask the \
                            user to move it.";
/// What a call that names no agent reads when its caller isn't one that
/// can move itself.
pub(super) const NO_AGENT: &str = "Give an `agent`.";

/// What a card of an agent that moves itself is held to later: what the
/// device it goes to said, what becomes of the work in its folder, and what
/// gets made there first.
pub(super) type Seen = (MoveCheck, Option<MoveWork>, Option<Makes>);

/// A move waiting for your answer.
pub(super) struct Asking {
    event: AttentionId,
    /// The agent that moves, where it is.
    agent: AgentAt,
    to: MoveTo,
    modes: Modes,
    /// What the card says the move does with the work in its folder. Each
    /// place it offers to make says so itself.
    work: MoveWork,
    /// Who asks.
    by: By,
    pub(super) until: Instant,
}

/// Who asks for a move on a card, and so what hears how you answered.
enum By {
    /// A call to move another agent, by its key, with the card in its
    /// caller's feed and what it offered to make.
    Call(IdempotencyKey, Box<TimelineItem>, Option<Makes>),
    /// An agent here that asks to move itself.
    Own(IdempotencyKey, Box<TimelineItem>, Own),
    /// An agent on another device that does, for its device to hear.
    Away(Done, AwayAsked, Own),
}

/// The place you picked on a card that makes one.
struct ToMake {
    order: MakeOrder,
    /// What the card said of it.
    seen: MoveCheck,
    /// What it said becomes of the work in the agent's folder, if any.
    work: Option<Box<MoveWork>>,
}

/// What the card of an agent that asks to move itself showed.
struct Own {
    seen: Box<MoveCheck>,
    /// The label of the answer that also lets it move there without asking,
    /// when the card offers it.
    always: Option<String>,
    /// What it offered to make, when the place isn't there.
    makes: Option<Makes>,
}

impl By {
    /// What the card of an agent that asks to move itself showed.
    fn own(&self) -> Option<&Own> {
        match self {
            Self::Call(..) => None,
            Self::Own(_, _, own) | Self::Away(_, _, own) => Some(own),
        }
    }

    /// What its card offered to make, if the place isn't there.
    fn makes(&self) -> Option<&Makes> {
        match self {
            Self::Call(_, _, makes) => makes.as_ref(),
            Self::Own(_, _, own) | Self::Away(_, _, own) => own.makes.as_ref(),
        }
    }

    /// The question its card asks.
    fn question(&self) -> &'static str {
        if self.makes().is_some() {
            MAKES
        } else {
            QUESTION
        }
    }
}

/// The modes a move's card offers: Approve's, and the higher one a second
/// Approve offers when it differs.
#[derive(Clone, Copy)]
pub(super) struct Modes {
    pub(super) approve: PermissionMode,
    higher: Option<PermissionMode>,
}

/// What a move's card says besides what both devices answered.
struct Shown {
    /// The names you gave the devices the agent leaves and goes to.
    from: String,
    to: String,
    /// How many automations follow it.
    follow: usize,
    modes: Modes,
    /// The containers it crosses: the caller's, the one the agent leaves
    /// and the one it goes into.
    asked_from: Option<String>,
    leaves: Option<String>,
    enters: Option<String>,
    /// Whether the agent asks to move itself.
    itself: bool,
    /// Whether it does so from another device.
    unproven: bool,
    /// Whether it goes to this device, from another one.
    comes_home: bool,
}

/// What becomes of the work in an agent's folder, for a card.
fn about_work(ask: &MoveAsk) -> String {
    let work = ask.work.as_deref();
    let first = ask.makes.as_deref().and_then(|offer| offer.options.first());
    let mut lines = match first {
        Some(option) => moving::making::says(&option.place, work, &ask.from, &ask.to),
        None => work::says(work, &ask.from, &ask.to),
    };
    // Nothing follows on the word of another device once you saw that there
    // was nothing.
    let more = if ask.unproven {
        work.is_some_and(work::goes)
    } else {
        work.is_none_or(|work| work.stays.is_none())
    };
    if ask.itself && more {
        lines.push("What it still changes before its turn ends goes along too.".to_owned());
    }
    if let Some(work) = work {
        lines.extend(work::warnings(work, &ask.from, &ask.to));
    }
    if ask.unproven {
        lines.push(work::unproven_work(work, &ask.from, &ask.to));
    }
    lines.join(" ")
}

/// What both devices said about a move a tool asked for, before the card.
pub(super) struct Looked {
    key: IdempotencyKey,
    caller: Calling,
    permission: PermissionId,
    feed: AgentId,
    agent: AgentId,
    /// The agent as the reach check sees it.
    target: Target,
    from: DeviceId,
    /// Whether the agent can leave, as its device says.
    look: ActionOutcome,
    /// Where it goes, what it will run as there and what becomes of its
    /// work, as both devices say.
    found: Result<There, String>,
    /// The user's words the caller quotes for the mode it runs in there.
    words: Option<String>,
}

impl Manager {
    /// Runs a tool's move: asks both devices, then asks you on a card.
    /// The call answers with the new agent once the move ran, or why not.
    /// `target` is the agent as the reach check saw it, or none for one
    /// outside the caller's tree.
    pub(super) fn move_tool(
        &mut self,
        reply: Reply,
        caller: Calling,
        permission: &Permission,
        asked: Move,
        target: Option<Target>,
    ) {
        let Move {
            request_id,
            device,
            agent,
            to,
            user_words: words,
        } = asked;
        let device_there = to.named();
        let (agent, there) = match (agent.ok_or_else(|| NO_AGENT.to_owned()), device_there) {
            (Ok(agent), Ok(there)) => (agent, there),
            (Err(reason), _) | (_, Err(reason)) => return self.reply_now(reply, Err(reason)),
        };
        let from = device.unwrap_or(self.device);
        let target = target.unwrap_or_else(|| Target::agent(agent));
        let key = request_key(caller.actor, &request_id);
        let then = Then::Moved { device: there };
        if self.repeat(key) {
            return self.join(key, reply, then);
        }
        let feed = match self.may_ask_move(caller, permission, target, from, there) {
            Ok(feed) => feed,
            Err(reason) => return self.reply_now(reply, Err(reason)),
        };
        self.keys.begin(key, NO_CONN);
        self.join(key, reply, then);
        let mover = self.mover();
        let tx = self.tx.clone();
        let permission = permission.id;
        let keeps = (from == self.device)
            .then(|| self.what_it_keeps(agent))
            .flatten();
        let name = self.booked_name(there);
        let at = AgentAt {
            device: from,
            agent,
        };
        tokio::spawn(async move {
            let (look, found) = tokio::join!(
                mover.step(from, AgentMoveStep::Look { agent }),
                mover.where_to(at, there, &name, to, keeps),
            );
            let looked = Looked {
                key,
                caller,
                permission,
                feed,
                agent,
                target,
                from,
                look,
                found,
                words,
            };
            let _ = tx.send(Input::Move(Box::new(Later::Looked(Box::new(looked)))));
        });
    }

    /// Why a caller can't ask for this move, or the feed that asks you.
    fn may_ask_move(
        &self,
        caller: Calling,
        permission: &Permission,
        target: Target,
        from: DeviceId,
        to: DeviceId,
    ) -> Result<AgentId, String> {
        if self.agent_tools.peers.home().unwrap_or(self.device) != self.device {
            return Err(NOT_HOME.into());
        }
        if from == to {
            return Err(ALREADY_THERE.into());
        }
        let now = self.clock.wall();
        // Control of the agent where it runs, and the device it goes to.
        let leaves = Ask::Act {
            device: from,
            level: AccessLevel::Control,
            targets: &[target],
        };
        for ask in [leaves, Ask::on(to)] {
            rules::check(Some(permission), caller.rules(), &ask, now)
                .map_err(|refusal| refusal.to_string())?;
        }
        self.feed_of_actor(caller.actor)
            .ok_or_else(|| NO_FEED.into())
    }

    /// Opens the card for a move both devices allow, under the caller's
    /// permission as it is now, or refuses the call.
    pub(super) fn move_looked(&mut self, looked: Looked) {
        let Looked {
            key,
            caller,
            permission,
            feed,
            agent,
            target,
            from,
            look,
            found,
            words,
        } = looked;
        let departure = match look {
            ActionOutcome::Departed { departure } => departure,
            other => return self.finish(key, Outcome::Action(refused(failure(&other)))),
        };
        let There { to, looked, makes } = match found {
            Ok(found) => found,
            Err(reason) => return self.finish(key, Outcome::Action(refused(reason))),
        };
        let move_work::Looked { check, work, .. } = looked;
        let Some(permission) = self.agent_tools.permissions.get(&permission).cloned() else {
            return self.finish(key, Outcome::Action(refused(NOT_ALLOWED)));
        };
        let start = rules::Start {
            device: to.device,
            vendor: check.vendor,
            account: to.account,
            place: &to.place,
            workspace: Some(check.workspace),
            mode: None,
            counts: None,
        };
        let now = self.clock.wall();
        let cap = match rules::check_move(&permission, caller.rules(), from, target, start, now) {
            Ok(cap) => cap,
            Err(refusal) => return self.finish(key, Outcome::Action(refused(refusal.to_string()))),
        };
        let Some(modes) = self.card_modes(caller, words.as_deref(), &departure, &check, cap) else {
            return self.finish(key, Outcome::Action(refused(ABOVE_CALLER)));
        };
        let shown = Shown {
            from: self.booked_name(from),
            to: self.booked_name(to.device),
            follow: self.following(from, agent).len(),
            modes,
            asked_from: caller
                .container
                .map(|(_, workspace)| self.workspace_name(workspace)),
            leaves: self
                .container_of(from, agent)
                .map(|workspace| self.workspace_name(workspace))
                .or_else(|| departure.container.as_deref().map(visible)),
            enters: check.container.as_deref().map(visible),
            itself: false,
            unproven: false,
            comes_home: false,
        };
        let ask = move_ask(&departure, *check, (work, makes.as_ref()), shown);
        let work = ask.work.as_deref().cloned().unwrap_or_default();
        let (event, item, until) = self.open_move_card(feed, &ask);
        self.moves.asking.push(Asking {
            event,
            agent: AgentAt {
                device: from,
                agent,
            },
            to,
            modes,
            work,
            by: By::Call(key, Box::new(item), makes),
            until,
        });
    }

    /// Opens the card of a move in `feed`. Gives its event, its item and when
    /// it runs out.
    fn open_move_card(
        &mut self,
        feed: AgentId,
        ask: &MoveAsk,
    ) -> (AttentionId, TimelineItem, Instant) {
        let (summary, question) = move_question(ask);
        let name = question.id.clone();
        let (event, item) = self.open_timed_card(feed, &name, summary, question);
        (event, item, self.card_ends())
    }

    /// When a card opened now runs out.
    fn card_ends(&self) -> Instant {
        self.clock.now() + Duration::from_secs(WAIT)
    }

    /// Asks you whether an agent may move itself, on a card in its own
    /// feed. The card offers to let it move there without asking from then
    /// on, unless a container's wall or an older `maxd` there means that
    /// would never count.
    pub(super) fn ask_to_leave(
        &mut self,
        key: IdempotencyKey,
        lead: AgentId,
        to: MoveTo,
        (check, work, makes): Seen,
        departure: Departure,
        modes: Modes,
    ) {
        let shown = Shown {
            from: self.booked_name(self.device),
            to: self.booked_name(to.device),
            follow: self.following(self.device, lead).len(),
            modes,
            asked_from: None,
            leaves: departure.container.as_deref().map(visible),
            enters: check.container.as_deref().map(visible),
            itself: true,
            unproven: false,
            comes_home: false,
        };
        let ask = move_ask(&departure, check.clone(), (work, makes.as_ref()), shown);
        let work = ask.work.as_deref().cloned().unwrap_or_default();
        let own = Own {
            seen: Box::new(check),
            always: ask.always.clone(),
            makes,
        };
        let (event, item, until) = self.open_move_card(lead, &ask);
        self.moves.asking.push(Asking {
            event,
            agent: self.at_home(lead),
            to,
            modes,
            work,
            by: By::Own(key, Box::new(item), own),
            until,
        });
    }

    /// Asks you whether an agent on another device may move itself, as its
    /// device says it asks. Its feed isn't here, so the event holds the
    /// question. It has no mode to pick: what that device claims the agent
    /// ran in is no reason to offer a higher one.
    pub(super) fn ask_about_away(
        &mut self,
        at: AgentAt,
        to: MoveTo,
        (check, work, makes): Seen,
        departure: Departure,
        asked: AwayAsked,
        done: Done,
    ) {
        let modes = Modes {
            approve: asked.goes.mode,
            higher: None,
        };
        let from = self.booked_name(at.device);
        let shown = Shown {
            from: from.clone(),
            to: self.booked_name(to.device),
            follow: self.following(at.device, at.agent).len(),
            modes,
            asked_from: None,
            leaves: departure.container.clone(),
            enters: check.container.as_deref().map(visible),
            itself: true,
            unproven: true,
            comes_home: to.device == self.device,
        };
        let ask = move_ask(&departure, check.clone(), (work, makes.as_ref()), shown);
        let work = ask.work.as_deref().cloned().unwrap_or_default();
        let own = Own {
            seen: Box::new(check),
            always: ask.always.clone(),
            makes,
        };
        let (summary, question) = move_question(&ask);
        let now = self.clock.wall();
        let expires_at = Some(Timestamp(now.0.saturating_add(WAIT * 1000)));
        let event = AttentionEvent {
            id: AttentionId::generate(),
            agent: at.agent,
            kind: AttentionKind::Question,
            summary,
            options: Vec::new(),
            accepts_text: false,
            created_at: now,
            expires_at,
            action: None,
            away: Some(Box::new(AwayAsk {
                home: self.device,
                device: at.device,
                question,
            })),
        };
        let open = Open {
            agent: at.agent,
            ours: true,
            expires_at,
            // The agent isn't here, so nothing here waits on you for it.
            holds: false,
        };
        self.attention.insert(event.id, open);
        self.tell_of_away(&event, &ask.agent, &from);
        self.moves.asking.push(Asking {
            event: event.id,
            agent: at,
            to,
            modes,
            work,
            by: By::Away(done, asked, own),
            until: self.card_ends(),
        });
        self.hub.apply_held([Change::Upsert {
            value: Entity::Attention(event),
        }]);
    }

    /// Closes the card on which `lead` asks to move itself, if one is open,
    /// and answers its call with `reason`.
    pub(super) fn close_own_card(&mut self, lead: AgentId, reason: &str) {
        let here = self.at_home(lead);
        self.close_cards(
            |asking| matches!(asking.by, By::Own(..)) && asking.agent == here,
            reason,
        );
    }

    /// The same for the cards of agents on other devices that `gone` picks.
    pub(super) fn close_away_cards(
        &mut self,
        gone: impl Fn(AgentAt, &AwayAsked) -> bool,
        reason: &str,
    ) {
        self.close_cards(
            |asking| matches!(&asking.by, By::Away(_, asked, _) if gone(asking.agent, asked)),
            reason,
        );
    }

    /// Closes the cards `gone` picks unanswered, and has who asked hear
    /// `reason`.
    fn close_cards(&mut self, gone: impl Fn(&Asking) -> bool, reason: &str) {
        let closed: Vec<Asking> = self
            .moves
            .asking
            .extract_if(.., |asking| gone(asking))
            .collect();
        for asking in closed {
            self.close_move_card(asking.event, &asking.by, None);
            self.tell_asker(asking.by, refused(reason));
        }
    }

    /// Takes a move's card away, showing `picked` on it where it's in a
    /// feed, or that it closed unanswered.
    fn close_move_card(&mut self, event: AttentionId, by: &By, picked: Option<Vec<String>>) {
        match by {
            By::Call(_, item, _) | By::Own(_, item, _) => {
                self.close_timed_card(event, (**item).clone(), by.question(), picked);
            }
            By::Away(..) => self.close_attention(event),
        }
    }

    /// Has who asked for a move hear what came of it.
    fn tell_asker(&mut self, by: By, outcome: ActionOutcome) {
        match by {
            By::Call(key, ..) | By::Own(key, ..) => self.finish(key, Outcome::Action(outcome)),
            By::Away(done, ..) => {
                let _ = done.send(outcome);
            }
        }
    }

    /// The modes a move's card offers. The device it goes to starts it in
    /// the lower of the mode it ran in and its own default unless you pick
    /// the higher, and neither goes past `cap`, the caller's own mode. A
    /// device from before that choice starts it in the mode it ran in, so
    /// that's the one shown, and none when it's broader than `cap`. When
    /// `words` the caller quotes are yours and name the higher mode,
    /// Approve takes it with no second choice.
    pub(super) fn card_modes(
        &self,
        caller: Calling,
        words: Option<&str>,
        departure: &Departure,
        check: &MoveCheck,
        cap: Option<PermissionMode>,
    ) -> Option<Modes> {
        let capped = |mode| {
            runnable(
                check.vendor,
                cap.map_or(mode, |cap| rules::narrower(mode, cap)),
            )
        };
        let Some(default) = check.mode else {
            let ran = runnable(check.vendor, departure.mode);
            return (capped(ran) == ran).then_some(Modes {
                approve: ran,
                higher: None,
            });
        };
        let (lower, higher) = rules::move_modes(departure.mode, default);
        let (lower, higher) = (capped(lower), capped(higher));
        let asked = caller
            .agent
            .zip(words)
            .is_some_and(|(agent, words)| self.owner_asked_for(agent, words, higher));
        if asked {
            return Some(Modes {
                approve: higher,
                higher: None,
            });
        }
        Some(Modes {
            approve: lower,
            higher: (higher != lower).then_some(higher),
        })
    }

    /// The name you gave a device in the link book, or this device's own,
    /// rather than the one a device reports for itself.
    pub(super) fn booked_name(&self, device: DeviceId) -> String {
        let name = if device == self.device {
            self.hub.device().name.clone()
        } else {
            self.agent_tools
                .peers
                .name_of(device)
                .unwrap_or_else(|| device.to_string())
        };
        visible(&name)
    }

    /// Whether an event is a move's card that waits.
    pub(super) fn is_move_card(&self, event: AttentionId) -> bool {
        self.moves.asking.iter().any(|asking| asking.event == event)
    }

    /// Answers a move's card. Only a person can, so an agent's tool route
    /// hears there's no such event, and an answer it doesn't offer leaves
    /// it open. A phone whose switch is off can't pick the higher mode when
    /// that's Auto or Full access, nor let an agent move without asking from
    /// then on, so the Mac still can.
    pub(super) fn answer_move_card(
        &mut self,
        conn: u64,
        key: IdempotencyKey,
        event: AttentionId,
        answer: &AttentionAnswer,
        by: ClientId,
    ) -> AnswerOutcome {
        let person = self.clients.get(&conn).is_some_and(|viewer| viewer.person);
        let Some(index) = self
            .moves
            .asking
            .iter()
            .position(|asking| asking.event == event)
            .filter(|_| person)
        else {
            return AnswerOutcome::UnknownEvent;
        };
        let asking = &self.moves.asking[index];
        let modes = asking.modes;
        let held_back = self.held_back(conn);
        let away = matches!(asking.by, By::Away(..));
        let higher = modes
            .higher
            .filter(|mode| !(rules::needs_switch(*mode) && held_back));
        let always = match asking.by.own() {
            Some(own) if self.person_app(conn) && !held_back => own.always.clone(),
            _ => None,
        };
        let question = asking.by.question();
        let picked = match answer {
            AttentionAnswer::Option { id } if id == ALWAYS_ID => always.as_deref(),
            answer => picked(answer, question),
        };
        let (pick, mode) = match picked {
            // Making something on a device takes the switch, as making it by
            // hand does.
            Some(pick) if pick != DECLINE && held_back && asking.by.makes().is_some() => {
                return AnswerOutcome::UnknownEvent;
            }
            // Only the other device says the agent runs in this mode already,
            // so for a phone it's one that takes the switch.
            Some(APPROVE) if away && held_back && rules::needs_switch(modes.approve) => {
                return AnswerOutcome::UnknownEvent;
            }
            Some(pick @ APPROVE) => (pick, Some(modes.approve)),
            Some(pick @ DECLINE) => (pick, None),
            Some(pick) if higher.is_some_and(|mode| pick == approve_in(mode)) => (pick, higher),
            Some(pick) if always.as_deref() == Some(pick) => (pick, Some(modes.approve)),
            _ => return AnswerOutcome::UnknownEvent,
        };
        // Only what its card offered can be made.
        let make = match (asking.by.makes(), mode) {
            (Some(makes), Some(_)) => {
                let kind = match self::picked(answer, PICKED) {
                    Some(CONTAINER) => Some(true),
                    Some(CHECKOUT) => Some(false),
                    Some(_) => return AnswerOutcome::UnknownEvent,
                    None => None,
                };
                let Some(option) = makes.pick(kind) else {
                    return AnswerOutcome::UnknownEvent;
                };
                Some(ToMake {
                    order: makes.order(&option.place),
                    seen: moving::making::seen(&option.check),
                    work: option.work.clone(),
                })
            }
            _ => None,
        };
        let stands = always.as_deref() == Some(pick);
        let values = vec![pick.to_owned()];
        let asking = self.moves.asking.swap_remove(index);
        self.record_answer(event, key, by);
        self.close_move_card(event, &asking.by, Some(values));
        let Some(mode) = mode else {
            self.tell_asker(asking.by, refused(DECLINED));
            return AnswerOutcome::Accepted;
        };
        let at = asking.agent;
        let to = MoveTo {
            mode: Some(mode),
            ..asking.to
        };
        if let Some(make) = make {
            self.make_first(asking.by, at, to, make);
            return AnswerOutcome::Accepted;
        }
        // An agent that asked for itself is told it moves once its turn
        // ends, and goes then.
        match asking.by {
            By::Call(call, ..) => {
                let saw = Some(asking.work);
                if let Some(outcome) = self.move_agent(call, at, to, false, saw, None) {
                    self.finish(call, Outcome::Action(outcome));
                }
            }
            By::Own(call, _, own) => {
                if stands {
                    self.allow_moves(at, to.device, None);
                }
                let plan = Plan {
                    key: IdempotencyKey::generate(),
                    to,
                    seen: *own.seen,
                    work: asking.work,
                    standing: false,
                    makes: false,
                };
                self.let_go(at.agent, plan);
                self.finish(call, Outcome::Action(ActionOutcome::Done));
            }
            By::Away(done, asked, own) => {
                if stands {
                    self.allow_moves(at, to.device, Some(asked.goes));
                }
                let plan = Plan {
                    key: IdempotencyKey::generate(),
                    to,
                    seen: *own.seen,
                    work: asking.work,
                    standing: false,
                    makes: false,
                };
                self.let_go_away(at, asked, plan);
                let _ = done.send(ActionOutcome::Done);
            }
        }
        AnswerOutcome::Accepted
    }

    /// Has the place you picked made for the move `by` asks for, which goes
    /// on once it's there. Whoever asked hears so now, but a call to move
    /// another agent hears once that moved.
    fn make_first(&mut self, by: By, at: AgentAt, to: MoveTo, make: ToMake) {
        let ToMake { order, seen, work } = make;
        let to = to_place(&to, &order.place);
        let device = to.device;
        let plan = |key, to, work: Option<Box<MoveWork>>| Plan {
            key,
            to,
            seen,
            work: work.map(|work| *work).unwrap_or_default(),
            standing: false,
            makes: true,
        };
        let began = match by {
            By::Call(call, ..) => {
                let work = Some(work.unwrap_or_default());
                let made_by = MadeBy::Call { to, work };
                let began = self.begin_making(call, at, device, order, made_by);
                return if let Err(reason) = began {
                    self.finish(call, Outcome::Action(refused(reason)));
                };
            }
            By::Own(..) | By::Away(..) => {
                let key = IdempotencyKey::generate();
                let made_by = match &by {
                    By::Away(..) => MadeBy::Away,
                    _ => MadeBy::Own,
                };
                let began = self.begin_making(key, at, device, order, made_by);
                began.map(|()| plan(key, to, work))
            }
        };
        match (began, by) {
            (Err(reason), by) => self.tell_asker(by, refused(reason)),
            (Ok(plan), By::Away(done, asked, _)) => {
                self.let_go_away(at, asked, plan);
                let _ = done.send(ActionOutcome::Done);
            }
            (Ok(plan), by) => {
                self.let_go(at.agent, plan);
                self.tell_asker(by, ActionOutcome::Done);
            }
        }
    }

    /// Takes back the move cards in `lead`'s feed, as
    /// [`Manager::withdraw_cards`] does. The card of an agent on another
    /// device is in no feed here, and that device takes it back itself.
    pub(super) fn withdraw_move_cards(&mut self, lead: AgentId) {
        self.close_cards(
            |asking| match &asking.by {
                By::Call(_, item, _) | By::Own(_, item, _) => item.agent == lead,
                By::Away(..) => false,
            },
            super::consent::STOPPED,
        );
    }

    /// Refuses the moves whose cards nobody answered in time.
    pub(super) fn expire_move_cards(&mut self) {
        let now = self.clock.now();
        self.close_cards(|asking| asking.until <= now, UNANSWERED);
    }
}

impl Moves {
    /// Whether a card on which `agent` asks to move itself is open.
    pub(super) fn asks_for(&self, agent: AgentAt) -> bool {
        self.asking
            .iter()
            .any(|asking| asking.by.own().is_some() && asking.agent == agent)
    }

    /// How many cards wait on which agents on `device` ask to move
    /// themselves.
    pub(super) fn cards_from(&self, device: DeviceId) -> usize {
        let away =
            |asking: &&Asking| matches!(asking.by, By::Away(..)) && asking.agent.device == device;
        self.asking.iter().filter(away).count()
    }
}

/// The label of the Approve that starts the agent in `mode`, the higher
/// of the two.
fn approve_in(mode: PermissionMode) -> String {
    format!("{APPROVE} in {}", mode_title(mode))
}

/// The label of the answer that approves the move and lets the agent move
/// to `to` without asking from then on.
fn always_to(to: &str) -> String {
    format!("Always allow this agent to move to {to}")
}

/// What a move's card shows: the move of the agent `departure` describes
/// to where `check` says, with its `work` and what it `makes` there first,
/// as `shown` adds.
fn move_ask(
    departure: &Departure,
    check: MoveCheck,
    (work, makes): (Option<MoveWork>, Option<&Makes>),
    shown: Shown,
) -> MoveAsk {
    let walls = shown.leaves.is_some() || shown.enters.is_some();
    // A yes for good would never count across a wall, where the check can't
    // look, for a move from another device to this one, or for making
    // something.
    let counts = !walls && makes.is_none() && check.room.is_some() && !shown.comes_home;
    let always = (shown.itself && counts).then(|| always_to(&shown.to));
    MoveAsk {
        agent: visible(&departure.title),
        itself: shown.itself,
        from: shown.from,
        to: shown.to,
        vendor: check.vendor,
        account: visible(&check.account),
        model: visible(&check.model),
        place: visible(&check.place),
        mode: shown.modes.approve,
        higher: shown.modes.higher,
        follow: u32::try_from(shown.follow).unwrap_or(u32::MAX),
        unsaved: departure.unsaved,
        work: work.map(|work| Box::new(move_work::shown(work))),
        asked_from: shown.asked_from,
        leaves: shown.leaves,
        enters: shown.enters,
        room: check.room,
        always,
        unproven: shown.unproven,
        comes_home: shown.comes_home,
        makes: makes.map(|makes| Box::new(makes.offer.clone())),
    }
}

/// The card's inbox line and its question. An app that knows these cards
/// draws its own from `ask`; an older one shows this text.
fn move_question(ask: &MoveAsk) -> (String, Question) {
    let MoveAsk {
        agent: title,
        from,
        to,
        ..
    } = ask;
    let mut risk = if ask.unproven {
        let mode = mode_name(ask.mode);
        let mut words = moving::unproven_words(from, to, mode, ask.comes_home);
        words.push(' ');
        words
    } else {
        String::new()
    };
    risk.push_str(&crossing(ask));
    // The place the question's own words describe is the first one.
    let makes = ask.makes.as_deref();
    let first = makes.and_then(|offer| offer.options.first());
    if let (Some(offer), Some(option)) = (makes, first) {
        risk.push_str(&moving::making::words(offer, &option.place, to));
        if option.place.code == CodeFrom::Device {
            risk.push_str(&format!(
                "{to} can't reach a remote that has the project, so {from} sends it over MaxHQ's \
                 own link, and nothing is pushed anywhere. "
            ));
        }
    }
    if ask.itself {
        risk.push_str(&format!(
            "{title} asks to move itself. Once its turn ends it stops on {from} and settles, and \
             a new agent carries on with the task on {to} under the same name, from a summary of \
             the conversation. {} Commands it left running stop.",
            about_work(ask)
        ));
        if ask.room.is_none() {
            risk.push_str(&format!(
                " MaxHQ is older on {to}, so the new agent waits there for your message."
            ));
        }
    } else {
        risk.push_str(&format!(
            "{title} stops on {from} and settles. A new agent starts on {to} under the same \
             name, from a summary of the conversation. {}",
            about_work(ask)
        ));
    }
    if let Some(room) = &ask.room {
        for short in &room.short {
            risk.push(' ');
            risk.push_str(&match first {
                Some(option) => moving::making::short_words(*short, room, &option.place, to),
                None => moving::short_words(*short, room, to),
            });
        }
    }
    if let Some(higher) = ask.higher {
        risk.push_str(&format!(
            " It runs in {} there, the lower of the mode it ran in and {to}'s default, unless \
             you pick {}.",
            mode_name(ask.mode),
            approve_in(higher)
        ));
    }
    match ask.follow {
        0 => {}
        1 => risk.push_str(" 1 automation will follow it."),
        n => risk.push_str(&format!(" {n} automations will follow it.")),
    }
    let lands = ask.work.as_ref().and_then(|work| work.lands.as_ref());
    let mut facts = vec![
        ("Agent", title.clone()),
        ("From", from.clone()),
        ("To", to.clone()),
        (
            "Runs as",
            format!("{}, {}", vendor_name(ask.vendor), ask.account),
        ),
        ("Runs in", mode_title(ask.mode)),
        ("Model", ask.model.clone()),
        (
            "Folder",
            lands.map_or(&ask.place, |place| &place.path).clone(),
        ),
    ];
    if let Some(option) = first {
        facts.extend(moving::making::facts(&option.place, from));
    }
    facts.extend(moving::room_facts(
        ask.room.as_ref(),
        vendor_name(ask.vendor),
    ));
    let carries = match lands {
        Some(_) => "A summary of the conversation, and the work in its folder",
        None => "Only a summary of the conversation",
    };
    facts.push(("Carries over", carries.to_owned()));
    facts.push(("Automations", ask.follow.to_string()));
    let containers = [
        ("Asked from container", &ask.asked_from),
        ("Leaves container", &ask.leaves),
        ("Goes into container", &ask.enters),
    ];
    for (label, name) in containers {
        if let Some(name) = name {
            facts.push((label, name.clone()));
        }
    }
    let mut text = risk.clone();
    text.push('\n');
    for (label, value) in &facts {
        text.push_str(&format!("\n{label}: {value}"));
    }
    let asks_for = if ask.itself { OWN_TITLE } else { TITLE };
    let consent = Consent {
        title: asks_for.to_owned(),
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
        access: None,
        moving: Some(Box::new(ask.clone())),
    };
    // The name another device gives its agent is quoted, so it can't read as
    // MaxHQ's own words.
    let summary = if ask.unproven {
        format!("Move \"{title}\" from {from} to {to}?")
    } else {
        format!("Move {title} to {to}?").chars().take(80).collect()
    };
    let id = if makes.is_some() { MAKES } else { QUESTION };
    let question = Question {
        id: id.to_owned(),
        header: Some(asks_for.to_owned()),
        text,
        options: move_options(ask),
        multi: false,
        other: false,
        secret: false,
        consent: Some(consent),
    };
    (summary, question)
}

/// The card's answers, each with what it does.
fn move_options(ask: &MoveAsk) -> Vec<QuestionOption> {
    let choice = |label: String, description: String| QuestionOption {
        label,
        description: Some(description),
    };
    let when = match (&ask.makes, ask.itself) {
        (Some(_), _) => "Makes it, then moves the agent once its turn ended",
        (None, true) => "Moves the agent once its turn ends",
        (None, false) => "Stops the agent and starts it again there",
    };
    let mut options = vec![choice(
        APPROVE.to_owned(),
        format!("{when}, in {}.", mode_name(ask.mode)),
    )];
    if let Some(higher) = ask.higher {
        options.push(choice(
            approve_in(higher),
            format!("Starts it there in {} instead.", mode_name(higher)),
        ));
    }
    if let Some(always) = &ask.always {
        options.push(choice(
            always.clone(),
            if ask.unproven {
                format!(
                    "Approves this move, and lets it go from {} to {} without asking when there's \
                     no work to take along and the check there finds nothing wrong: in this \
                     folder, under this account, in no higher mode than now. Take it back in its \
                     Agent access.",
                    ask.from, ask.to
                )
            } else {
                format!(
                    "Approves this move, and lets it go to {} without asking when the check there \
                     finds nothing wrong and all the work in its folder goes along. It never \
                     raises its mode or crosses a container's wall. Take it back in its Agent \
                     access.",
                    ask.to
                )
            },
        ));
    }
    options.push(choice(
        DECLINE.to_owned(),
        "Leaves the agent where it is.".to_owned(),
    ));
    options
}

/// What the card says first when the move crosses a container's wall, or
/// nothing when it doesn't.
fn crossing(ask: &MoveAsk) -> String {
    let risk = if ask.enters.is_some() {
        goes_inside()
    } else if ask.leaves.is_some() || ask.asked_from.is_some() {
        runs_outside("The new agent")
    } else {
        return String::new();
    };
    format!("This move crosses a container's wall. {risk} ")
}
