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
//! says what follows.

use std::time::{Duration, Instant};

use maxhq_core::agents::{
    self as rules, mode_name, mode_title, runnable, Ask, Target, NOT_ALLOWED,
};
use maxhq_core::moving::{self, work};
use maxhq_core::tools::agents::{Move, WAIT};
use maxhq_protocol::agents::{
    AccessLevel, AgentAt, AgentMoveStep, Departure, MoveCheck, MoveTo, Permission,
};
use maxhq_protocol::attention::{AnswerOutcome, AttentionAnswer};
use maxhq_protocol::ids::{AgentId, AttentionId, ClientId, DeviceId, IdempotencyKey, PermissionId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::PermissionMode;
use maxhq_protocol::timeline::{
    Consent, ConsentFact, MoveAsk, Question, QuestionOption, TimelineItem,
};
use maxhq_protocol::work::MoveWork;

use super::access::ALWAYS_ID;
use super::agent_tools::{failure, request_key, Calling, Reply, Then, NO_CONN};
use super::consent::{goes_inside, runs_outside};
use super::folders::picked;
use super::idem::Outcome;
use super::move_agent::{Later, Moves, ALREADY_THERE, NOT_HOME};
use super::move_self::Plan;
use super::move_work;
use super::{refused, Input, Manager};
use crate::drive::codex::requests::visible;
use crate::moves::vendor_name;

/// The card's question, which clients know it by.
pub const QUESTION: &str = "agent-move";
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

/// A move waiting for your answer.
pub(super) struct Asking {
    event: AttentionId,
    /// The card in the feed that shows it.
    item: TimelineItem,
    /// The call's key, which hears how the move went.
    key: IdempotencyKey,
    agent: AgentId,
    from: DeviceId,
    to: MoveTo,
    modes: Modes,
    /// What the card says the move does with the work in its folder.
    work: MoveWork,
    /// Set when the agent asks to move itself: what the card showed, and
    /// the label of the answer that also lets it move there without asking,
    /// when the card offers it.
    own: Option<(Box<MoveCheck>, Option<String>)>,
    pub(super) until: Instant,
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
}

/// What becomes of the work in an agent's folder, for a card.
fn about_work(ask: &MoveAsk) -> String {
    let work = ask.work.as_deref();
    let mut lines = work::says(work, &ask.from, &ask.to);
    if ask.itself && work.is_none_or(|work| work.stays.is_none()) {
        lines.push("What it still changes before its turn ends goes along too.".to_owned());
    }
    if let Some(work) = work {
        lines.extend(work::warnings(work, &ask.from, &ask.to));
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
    to: MoveTo,
    /// Whether the agent can leave, as its device says.
    look: ActionOutcome,
    /// What it will run as there and what becomes of its work, as both
    /// devices say.
    check: Result<move_work::Looked, String>,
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
        let (agent, to) = match (agent.ok_or_else(|| NO_AGENT.to_owned()), to.full()) {
            (Ok(agent), Ok(to)) => (agent, to),
            (Err(reason), _) | (_, Err(reason)) => return self.reply_now(reply, Err(reason)),
        };
        let from = device.unwrap_or(self.device);
        let target = target.unwrap_or_else(|| Target::agent(agent));
        let key = request_key(caller.actor, &request_id);
        let then = Then::Moved { device: to.device };
        if self.repeat(key) {
            return self.join(key, reply, then);
        }
        let feed = match self.may_ask_move(caller, permission, target, from, &to) {
            Ok(feed) => feed,
            Err(reason) => return self.reply_now(reply, Err(reason)),
        };
        self.keys.begin(key, NO_CONN);
        self.join(key, reply, then);
        let mover = self.mover();
        let tx = self.tx.clone();
        let permission = permission.id;
        let project = (from == self.device)
            .then(|| self.project_of(agent))
            .flatten();
        tokio::spawn(async move {
            let at = AgentAt {
                device: from,
                agent,
            };
            let (look, check) = tokio::join!(
                mover.step(from, AgentMoveStep::Look { agent }),
                mover.look(at, &to, project),
            );
            let looked = Looked {
                key,
                caller,
                permission,
                feed,
                agent,
                target,
                from,
                to,
                look,
                check,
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
        to: &MoveTo,
    ) -> Result<AgentId, String> {
        if self.agent_tools.peers.home().unwrap_or(self.device) != self.device {
            return Err(NOT_HOME.into());
        }
        if from == to.device {
            return Err(ALREADY_THERE.into());
        }
        let now = self.clock.wall();
        // Control of the agent where it runs, and the device it goes to.
        let leaves = Ask::Act {
            device: from,
            level: AccessLevel::Control,
            targets: &[target],
        };
        for ask in [leaves, Ask::on(to.device)] {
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
            to,
            look,
            check,
            words,
        } = looked;
        let departure = match look {
            ActionOutcome::Departed { departure } => departure,
            other => return self.finish(key, Outcome::Action(refused(failure(&other)))),
        };
        let move_work::Looked { check, work, .. } = match check {
            Ok(looked) => looked,
            Err(reason) => return self.finish(key, Outcome::Action(refused(reason))),
        };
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
        };
        let ask = move_ask(&departure, *check, work, shown);
        let work = ask.work.as_deref().cloned().unwrap_or_default();
        self.open_move_card(feed, &ask, |event, item, until| Asking {
            event,
            item,
            key,
            agent,
            from,
            to,
            modes,
            work,
            own: None,
            until,
        });
    }

    /// Opens the card of a move, and keeps what `asking` makes of it.
    fn open_move_card(
        &mut self,
        feed: AgentId,
        ask: &MoveAsk,
        asking: impl FnOnce(AttentionId, TimelineItem, Instant) -> Asking,
    ) {
        let (summary, question) = move_question(ask);
        let (event, item) = self.open_timed_card(feed, QUESTION, summary, question);
        let until = self.clock.now() + Duration::from_secs(WAIT);
        self.moves.asking.push(asking(event, item, until));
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
        (check, work): (MoveCheck, Option<MoveWork>),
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
        };
        let ask = move_ask(&departure, check.clone(), work, shown);
        let work = ask.work.as_deref().cloned().unwrap_or_default();
        let own = Some((Box::new(check), ask.always.clone()));
        let from = self.device;
        self.open_move_card(lead, &ask, |event, item, until| Asking {
            event,
            item,
            key,
            agent: lead,
            from,
            to,
            modes,
            work,
            own,
            until,
        });
    }

    /// Closes the card on which `lead` asks to move itself, if one is open,
    /// and answers its call with `reason`.
    pub(super) fn close_own_card(&mut self, lead: AgentId, reason: &str) {
        let closed: Vec<Asking> = self
            .moves
            .asking
            .extract_if(.., |asking| asking.own.is_some() && asking.agent == lead)
            .collect();
        for asking in closed {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.finish(asking.key, Outcome::Action(refused(reason)));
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
        let modes = self.moves.asking[index].modes;
        let higher = modes
            .higher
            .filter(|mode| !(rules::needs_switch(*mode) && self.held_back(conn)));
        let always = match &self.moves.asking[index].own {
            Some((_, always)) if self.person_app(conn) && !self.held_back(conn) => always.clone(),
            _ => None,
        };
        let picked = match answer {
            AttentionAnswer::Option { id } if id == ALWAYS_ID => always.as_deref(),
            answer => picked(answer, QUESTION),
        };
        let (pick, mode) = match picked {
            Some(pick @ APPROVE) => (pick, Some(modes.approve)),
            Some(pick @ DECLINE) => (pick, None),
            Some(pick) if higher.is_some_and(|mode| pick == approve_in(mode)) => (pick, higher),
            Some(pick) if always.as_deref() == Some(pick) => (pick, Some(modes.approve)),
            _ => return AnswerOutcome::UnknownEvent,
        };
        let stands = always.as_deref() == Some(pick);
        let values = vec![pick.to_owned()];
        let asking = self.moves.asking.swap_remove(index);
        self.record_answer(event, key, by);
        self.close_timed_card(asking.event, asking.item, QUESTION, Some(values));
        if stands {
            self.allow_moves(asking.agent, asking.to.device);
        }
        let outcome = match mode {
            // It's told it moves once its turn ends, and goes then.
            Some(mode) if asking.own.is_some() => {
                let seen = asking.own.map(|(check, _)| *check);
                if let Some(seen) = seen {
                    let plan = Plan {
                        key: IdempotencyKey::generate(),
                        to: MoveTo {
                            mode: Some(mode),
                            ..asking.to
                        },
                        seen,
                        work: asking.work,
                        standing: false,
                    };
                    self.let_go(asking.agent, plan);
                }
                Some(ActionOutcome::Done)
            }
            Some(mode) => {
                let to = MoveTo {
                    mode: Some(mode),
                    ..asking.to
                };
                let saw = Some(asking.work);
                self.move_agent(asking.key, asking.agent, asking.from, to, false, saw)
            }
            None => Some(refused(DECLINED)),
        };
        if let Some(outcome) = outcome {
            self.finish(asking.key, Outcome::Action(outcome));
        }
        AnswerOutcome::Accepted
    }

    /// Refuses the moves whose cards nobody answered in time.
    pub(super) fn expire_move_cards(&mut self) {
        let now = self.clock.now();
        let ended: Vec<Asking> = self
            .moves
            .asking
            .extract_if(.., |asking| asking.until <= now)
            .collect();
        for asking in ended {
            self.close_timed_card(asking.event, asking.item, QUESTION, None);
            self.finish(asking.key, Outcome::Action(refused(UNANSWERED)));
        }
    }
}

impl Moves {
    /// Whether a card on which `lead` asks to move itself is open.
    pub(super) fn asks_for(&self, lead: AgentId) -> bool {
        self.asking
            .iter()
            .any(|asking| asking.own.is_some() && asking.agent == lead)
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
/// to where `check` says, with its `work`, as `shown` adds.
fn move_ask(
    departure: &Departure,
    check: MoveCheck,
    work: Option<MoveWork>,
    shown: Shown,
) -> MoveAsk {
    let walls = shown.leaves.is_some() || shown.enters.is_some();
    let always = (shown.itself && !walls && check.room.is_some()).then(|| always_to(&shown.to));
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
    let mut risk = crossing(ask);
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
            risk.push_str(&moving::short_words(*short, room, to));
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
    let summary: String = format!("Move {title} to {to}?").chars().take(80).collect();
    let question = Question {
        id: QUESTION.to_owned(),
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
    let when = if ask.itself {
        "Moves the agent once its turn ends"
    } else {
        "Stops the agent and starts it again there"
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
            format!(
                "Approves this move, and lets it go to {} without asking when the check there \
                 finds nothing wrong and all the work in its folder goes along. It never raises \
                 its mode or crosses a container's wall. Take it back in its Agent access.",
                ask.to
            ),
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
