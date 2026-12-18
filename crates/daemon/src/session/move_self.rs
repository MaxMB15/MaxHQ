// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent that moves itself to another device. It asks with `move_agent`
//! while it works, and needs no grant for it: the device it goes to is
//! checked, and you answer on a card, unless you let it move there without
//! asking and the check found nothing wrong. The call then answers that it
//! moves when its turn ends, so it can finish its sentence.
//!
//! The move runs once the agent is idle for good: its turn is over, no
//! message of yours waits for it, and neither a sub-agent, a task's run nor
//! anything it said it waits on still works. A message you send before
//! then goes first, so you can still change its mind. The device is
//! checked again, then the steps every move runs follow, and the new agent
//! is told to carry on only once the old one is settled, so the two never
//! work at once.
//!
//! Stopping the agent before that calls the move off, and the agent hears
//! so with your next message. A move that fails leaves the agent where it
//! is, tells it why, and it works on. What's approved is kept with the
//! agent, so a restart of `maxd` carries on from where the move was.
//!
//! Only the device that runs the MaxHQ app runs moves and takes your yes,
//! so an agent on another one has its device pass the ask on there:
//! `move_via_home` says how, and `move_away` what that device makes of it.

use std::time::{Duration, Instant};

use maxhq_core::agents::{self as rules, narrower, Turn};
use maxhq_core::moving::{self, work, Keeps, Offers};
use maxhq_core::tools::agents::{Destination, DeviceRef, Move};
use maxhq_protocol::agents::{
    AgentAt, AgentMoveStep, Departure, LeaveContainer, MoveCheck, MoveTo, Permission,
};
use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey, PermissionId, ProjectId};
use maxhq_protocol::message::{ActionOutcome, ClientMessage, SendMode, UserInput};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::NoticeLevel;
use maxhq_protocol::work::{MoveWork, WorkStays};
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use tracing::{info, warn};

use super::agent_tools::{failure, request_key, Calling, Reply, Then, NO_CONN};
use super::held::internal_key;
use super::idem::Outcome;
use super::move_agent::{sentence, Along, Carrying, Later, Mover, ALREADY_THERE};
use super::move_make::{There, Whose};
use super::move_via_home::ViaHome;
use super::move_work::Looked;
use super::{refused, Input, Manager};
use crate::drive::codex::requests::visible;

/// What an agent that moved already reads.
const MOVED: &str = "You moved to another device already.";
/// What an agent reads while a move of its own is asked for or waits.
pub(super) const ONE_AT_A_TIME: &str =
    "You already asked to move. To go elsewhere, first name the device \
                             you're on, to stay.";
/// What an agent reads where you turned asking off.
const NO_ASKING: &str = "The user set this device to refuse what you have no access for, so you \
                         can't ask to move. They can move you with Move to in your More menu in \
                         MaxHQ.";
/// What a call reads that you called off while it was asked for.
pub(super) const CALLED_OFF: &str = "The user stopped you, so you stay on this device.";
/// Why an agent stays after `maxd` stopped in the middle of its move to a
/// device too old to say whether it arrived.
const UNSURE: &str = "MaxHQ restarted in the middle of the move, and the other device can't say \
                      whether an agent started there. Look there before doing the work twice.";
/// Why a move you let go without asking stops once you took that back.
pub(super) const TAKEN_BACK: &str = "The user took back that you may move there without asking.";
/// What's added to why such a move stops once the work in its folder no
/// longer goes along by itself.
const LEAVES_WORK: &str = "Your folder has work that isn't committed or pushed, and a move \
                           without asking takes all of it along or doesn't go. Ask again, and \
                           the user decides.";

/// How often an agent that arrived is told to carry on, while its device
/// can't be reached.
const CARRY_EVERY: Duration = Duration::from_secs(60);
/// How long after the first failed try the second one goes.
const CARRY_SOON: Duration = Duration::from_secs(5);
/// How many times it's tried before MaxHQ leaves it to you.
const CARRY_TRIES: u32 = 60;
/// The most of another device's reason the agent reads.
const REASON_CHARS: usize = 600;

/// An agent's own move, kept with the agent so a restart of `maxd` finds
/// it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum Leaving {
    /// It's let go, and waits for the agent's turn to end.
    Waits {
        /// The move.
        plan: Box<Plan>,
    },
    /// The agent stopped to leave. Nothing else runs it until the move
    /// ended one way or the other.
    Goes {
        /// The move.
        plan: Box<Plan>,
    },
    /// The device that runs the MaxHQ app let it go, and runs the move.
    ViaHome {
        /// The move.
        way: Box<ViaHome>,
    },
    /// It arrived, and the new agent has yet to hear that it carries on.
    Arrived {
        /// The new agent.
        at: AgentAt,
    },
    /// It stays after all, which the agent hears with your next message.
    Stays {
        /// What it hears.
        note: String,
    },
}

/// A move you let go, or a standing yes did.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Plan {
    /// Names the move, so the other device starts one agent for it however
    /// often it's asked.
    pub key: IdempotencyKey,
    /// Where it goes, with the mode it starts in there.
    pub to: MoveTo,
    /// What the device it goes to said then, which the move is held to.
    pub seen: MoveCheck,
    /// What the move was to do with the work in its folder then, which it's
    /// held to as well. One kept before work went along left it behind.
    #[serde(default = "stays_behind")]
    pub work: MoveWork,
    /// Whether a standing yes let it go rather than a card.
    pub standing: bool,
    /// Whether its place is made first, under the same key. A move kept
    /// before that was possible has one.
    #[serde(default)]
    pub makes: bool,
}

fn stays_behind() -> MoveWork {
    work::staying(MoveWork::default(), WorkStays::OlderFrom)
}

/// An agent that arrived and has yet to be told to carry on.
pub(super) struct Carry {
    at: AgentAt,
    /// When to ask again, or none while asking.
    due: Option<Instant>,
    tries: u32,
}

/// What looking for where an agent goes came to.
pub(super) struct OwnLooked {
    pub(super) key: IdempotencyKey,
    pub(super) lead: AgentId,
    /// The user's words the agent quotes for the mode it runs in there.
    pub(super) words: Option<String>,
    found: Result<There, String>,
}

/// How long to wait after the `tries`th failed try to have an agent that
/// arrived carry on, or none when MaxHQ leaves it to you.
pub(super) fn carry_wait(tries: u32) -> Option<Duration> {
    match tries {
        0 | 1 => Some(CARRY_SOON),
        CARRY_TRIES.. => None,
        _ => Some(CARRY_EVERY),
    }
}

/// Why an agent stays when the new one didn't start for `reason`.
pub(super) fn not_started(reason: &str) -> String {
    format!("The new agent didn't start there: {}", sentence(reason))
}

/// How an agent's own move went.
pub(super) enum Went {
    /// It became `agent`, which carries on once it's told, if its device's
    /// `maxd` can.
    There { agent: AgentId, carries: bool },
    /// Something came up before it left, so it still waits.
    NotYet,
    /// It stays where it is, and why.
    Stays(String),
}

impl Manager {
    /// Whether a `move_agent` call asks to move its own caller: an agent
    /// this device runs, that names itself or nobody.
    pub(super) fn moves_itself(&self, caller: Calling, asked: &Move) -> bool {
        let here = asked.device.is_none_or(|device| device == self.device);
        caller.device.is_none()
            && here
            && caller
                .agent
                .is_some_and(|lead| asked.agent.is_none_or(|agent| self.lead_of(agent) == lead))
    }

    /// Runs an agent's call to move itself: checks the device it goes to,
    /// then asks you, unless a standing yes covers the move. The call
    /// answers once it's let go, or why not.
    pub(super) fn move_self(&mut self, reply: Reply, caller: Calling, asked: Move) {
        let Some(lead) = caller.agent else {
            return self.reply_now(reply, Err(super::move_tool::NO_AGENT.into()));
        };
        let tells = caller.container.is_none() && self.reads_others();
        let to = match self.device_meant(&asked.to.device, tells) {
            Ok(to) => to,
            Err(reason) => return self.reply_now(reply, Err(reason)),
        };
        if to == self.device {
            return self.stay(reply, lead);
        }
        let name = self.booked_name(to);
        let then = Then::Leaving {
            to: name.clone(),
            lead,
        };
        let key = request_key(caller.actor, &asked.request_id);
        if self.repeat(key) {
            return self.join(key, reply, then);
        }
        if let Err(reason) = self.may_ask_to_leave(caller, lead, to) {
            return self.reply_now(reply, Err(reason));
        }
        let Some(keeps) = self.what_it_keeps(lead) else {
            return self.reply_now(reply, Err(super::move_tool::NO_AGENT.into()));
        };
        self.keys.begin(key, NO_CONN);
        self.join(key, reply, then);
        self.moves.looking.insert(lead, key);
        if let Some(home) = self.home_elsewhere() {
            return self.ask_home(home, key, lead, (to, name), asked.to, keeps);
        }
        let mover = self.mover();
        let tx = self.tx.clone();
        let words = asked.user_words;
        let at = self.at_home(lead);
        tokio::spawn(async move {
            let found = mover
                .look_or_make(at, to, &name, asked.to, (&keeps, tells), Whose::Agent)
                .await;
            let looked = OwnLooked {
                key,
                lead,
                words,
                found,
            };
            let _ = tx.send(Input::Move(Box::new(Later::OwnLooked(Box::new(looked)))));
        });
    }

    /// The device a call names: by its id, or by the name you gave it.
    fn device_meant(&self, named: &DeviceRef, tells: bool) -> Result<DeviceId, String> {
        let name = match named {
            DeviceRef::Id(device) => return Ok(*device),
            DeviceRef::Name(name) => name,
        };
        let mut devices = self.linked_devices();
        devices.push((self.device, self.hub.device().name.clone()));
        moving::device_named(name, &devices, tells)
    }

    /// Why an agent can't ask to leave for `to` now.
    fn may_ask_to_leave(&self, caller: Calling, lead: AgentId, to: DeviceId) -> Result<(), String> {
        let Some(held) = self.held.get(&lead) else {
            return Err(super::move_tool::NO_AGENT.into());
        };
        if held.moved.as_ref().is_some_and(|moved| moved.to.is_some()) {
            return Err(MOVED.into());
        }
        let waits = matches!(
            held.leaving,
            Some(Leaving::Waits { .. } | Leaving::Goes { .. } | Leaving::ViaHome { .. })
        );
        let at = self.at_home(lead);
        let asks =
            self.moves.looking.contains_key(&lead) || self.moves.asks_for(at) || self.makes_for(at);
        if waits || asks {
            return Err(ONE_AT_A_TIME.into());
        }
        let grant = caller
            .permission
            .and_then(|id| self.agent_tools.permissions.get(&id));
        // A move out of its container reaches outside it, card or not.
        if caller.container.is_some()
            && grant.is_some_and(|grant| grant.leave_container == LeaveContainer::Never)
        {
            return Err(rules::Refusal::LeavesContainer.to_string());
        }
        let reaches = grant.is_some_and(|grant| grant.devices.contains(&to));
        if !self.device_settings().missing_access.is_ask()
            && !reaches
            && !self.may_move_freely(lead, to)
        {
            return Err(NO_ASKING.into());
        }
        Ok(())
    }

    /// What an agent that names only a device keeps where it goes.
    pub(super) fn what_it_keeps(&self, lead: AgentId) -> Option<Keeps> {
        let held = self.held.get(&lead)?;
        let label = match self.hub.get(&EntityKey::Account(held.account)) {
            Some(Entity::Account(account)) => account.label,
            _ => String::new(),
        };
        let project = self.project_of(lead).map(|id| {
            let name = match self.hub.get(&EntityKey::Project(id)) {
                Some(Entity::Project(project)) => project.name,
                _ => String::new(),
            };
            (id, visible(&name))
        });
        Some(Keeps {
            vendor: held.vendor(),
            label,
            project,
        })
    }

    /// Lets the move go or asks you, now that the device it goes to said
    /// what it is like there.
    pub(super) fn own_looked(&mut self, looked: OwnLooked) {
        let OwnLooked {
            key,
            lead,
            words,
            found,
        } = looked;
        // You stopped the agent meanwhile.
        if self.moves.looking.get(&lead) != Some(&key) {
            return self.finish(key, Outcome::Action(refused(CALLED_OFF)));
        }
        self.moves.looking.remove(&lead);
        let There { to, looked, makes } = match found {
            Ok(found) => found,
            Err(reason) => return self.finish(key, Outcome::Action(refused(reason))),
        };
        let Looked {
            check,
            unsaved,
            work,
            ..
        } = looked;
        let Some(departure) = self.departure(lead) else {
            return self.finish(key, Outcome::Action(ActionOutcome::UnknownAgent));
        };
        let departure = Departure {
            unsaved,
            ..departure
        };
        let caller = self.agent_caller(lead);
        // It never ends up in a higher mode than the one it runs in.
        let cap = caller.mode;
        let Some(modes) = self.card_modes(caller, words.as_deref(), &departure, &check, cap) else {
            return self.finish(
                key,
                Outcome::Action(refused(super::move_tool::ABOVE_CALLER)),
            );
        };
        let covered = self.may_move_freely(lead, to.device)
            && moving::Standing {
                check: &check,
                project: self.project_of(lead).is_some(),
                boxed: caller.container.is_some(),
                ran: departure.mode,
                mode: modes.approve,
                unsaved,
                work: work.as_ref(),
                makes: makes.is_some(),
            }
            .covered();
        if !covered {
            let seen = (*check, work, makes);
            return self.ask_to_leave(key, lead, to, seen, departure, modes);
        }
        let name = self.booked_name(to.device);
        let along = work
            .as_ref()
            .filter(|work| work::goes(work))
            .map(|work| work::says(Some(work), &self.booked_name(self.device), &name).join(" "))
            .unwrap_or_default();
        let plan = Plan {
            key: IdempotencyKey::generate(),
            to: MoveTo {
                mode: Some(modes.approve),
                ..to
            },
            seen: *check,
            work: work.unwrap_or_default(),
            standing: true,
            makes: false,
        };
        let line = format!(
            "This agent moves to {name} when its turn ends. You let it move there without \
             asking. {along}"
        );
        self.notice_at(lead, NoticeLevel::Info, line.trim_end());
        self.let_go(lead, plan);
        self.finish(key, Outcome::Action(ActionOutcome::Done));
    }

    /// Keeps that an agent moves once its turn ends.
    pub(super) fn let_go(&mut self, lead: AgentId, plan: Plan) {
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        held.leaving = Some(Leaving::Waits {
            plan: Box::new(plan),
        });
        self.moves.leaving.insert(lead);
        self.save(lead);
    }

    /// Answers a call that names the device the agent is on: it stays, if
    /// it was about to move.
    fn stay(&mut self, reply: Reply, lead: AgentId) {
        let answer = match self.forget_plan(lead) {
            Some(to) => {
                let name = self.booked_name(to);
                let here = self.booked_name(self.device);
                self.notice_at(
                    lead,
                    NoticeLevel::Info,
                    &format!("This agent stays on {here} instead of moving to {name}."),
                );
                Ok(format!("You stay on {here}."))
            }
            None => Err(ALREADY_THERE.into()),
        };
        self.reply_now(reply, answer);
    }

    /// Forgets a move of its own an agent waits to make, and gives where it
    /// went. One that left already goes on.
    pub(super) fn forget_plan(&mut self, lead: AgentId) -> Option<DeviceId> {
        let held = self.held.get_mut(&lead)?;
        let (to, asked, plan) = match &held.leaving {
            Some(Leaving::Waits { plan }) => (plan.to.device, None, Some(plan.key)),
            Some(Leaving::ViaHome { way }) if !way.left => (way.to, Some(way.key), None),
            _ => return None,
        };
        held.leaving = None;
        self.moves.leaving.remove(&lead);
        self.moves.polls.remove(&lead);
        self.save(lead);
        if let Some(key) = asked {
            self.tell_home_its_off(lead, key);
        }
        if let Some(key) = plan {
            self.unmake(key);
        }
        Some(to)
    }

    /// Calls an agent's own move off, since you stopped it: one that's
    /// still asked for, and one that waits for its turn to end. The agent
    /// hears so with your next message.
    pub(super) fn call_off_move(&mut self, lead: AgentId) {
        if let Some(key) = self.moves.looking.remove(&lead)
            && self.home_elsewhere().is_some()
        {
            self.tell_home_its_off(lead, key);
            self.finish(key, Outcome::Action(refused(CALLED_OFF)));
        }
        self.close_own_card(lead, CALLED_OFF);
        let Some(to) = self.forget_plan(lead) else {
            return;
        };
        let (name, here) = (self.booked_name(to), self.booked_name(self.device));
        self.notice_at(
            lead,
            NoticeLevel::Info,
            &format!("This agent was stopped, so it stays on {here} instead of moving to {name}."),
        );
        if let Some(held) = self.held.get_mut(&lead) {
            held.leaving = Some(Leaving::Stays {
                note: format!(
                    "[MaxHQ] You didn't move to {name}, since you were stopped before your turn \
                     ended. You're still on {here}."
                ),
            });
        }
        self.save(lead);
    }

    /// What an agent still has to hear about a move of its own you called
    /// off, which goes in front of your next message.
    pub(super) fn take_stay_note(&mut self, lead: AgentId) -> Option<String> {
        let held = self.held.get_mut(&lead)?;
        let Some(Leaving::Stays { note }) = held
            .leaving
            .take_if(|leaving| matches!(leaving, Leaving::Stays { .. }))
        else {
            return None;
        };
        self.save(lead);
        Some(note)
    }

    /// Whether an agent left for another device and the move hasn't ended.
    pub(super) fn has_left(&self, lead: AgentId) -> bool {
        let Some(held) = self.held.get(&lead) else {
            return false;
        };
        let left = match &held.leaving {
            Some(Leaving::Goes { .. }) => true,
            Some(Leaving::ViaHome { way }) => way.left,
            _ => false,
        };
        left || self.work_is_away(lead)
    }

    /// Runs each agent's own move that its agent is ready for, and asks
    /// again for an agent that arrived and hasn't heard to carry on.
    pub(super) fn own_moves_due(&mut self) {
        let ready: Vec<AgentId> = self
            .moves
            .leaving
            .iter()
            .copied()
            .filter(|lead| !self.moves.moving.contains(lead) && self.ready_to_leave(*lead))
            .collect();
        for lead in ready {
            self.leave_now(lead);
        }
        let now = self.clock.now();
        let due: Vec<AgentId> = self
            .moves
            .carry
            .iter()
            .filter(|(_, carry)| carry.due.is_some_and(|due| due <= now))
            .map(|(lead, _)| *lead)
            .collect();
        for lead in due {
            self.ask_to_carry_on(lead);
        }
        self.polls_due();
    }

    /// When an agent that arrived is asked about next.
    pub(super) fn carry_deadline(&self) -> Option<Instant> {
        self.moves
            .carry
            .values()
            .filter_map(|carry| carry.due)
            .min()
    }

    /// Whether an agent you let move is ready to: it waits to, the place it
    /// goes to is there, and it's done here.
    fn ready_to_leave(&self, lead: AgentId) -> bool {
        let waits = |held: &super::held::Held| match &held.leaving {
            Some(Leaving::Waits { plan }) => {
                !plan.makes || self.waits_for_place(plan.key) == Some(false)
            }
            _ => false,
        };
        self.held.get(&lead).is_some_and(waits) && self.done_here(lead)
    }

    /// Whether an agent that moves itself is done here: its turn ended, and
    /// no message, task's run, sub-agent or anything it waits on is left.
    pub(super) fn done_here(&self, lead: AgentId) -> bool {
        let Some(held) = self.held.get(&lead) else {
            return false;
        };
        held.paused.is_none()
            && held.owed.is_none()
            && !self.loading.waits(lead)
            && !self.renewing.contains_key(&lead)
            && held.fresh.is_empty()
            && !self.turn_runs(lead)
            && self.turn_of(lead) == Turn::Done
    }

    /// Runs an agent's own move.
    fn leave_now(&mut self, lead: AgentId) {
        let Some(held) = self.held.get(&lead) else {
            return;
        };
        let (plan, again) = match &held.leaving {
            Some(Leaving::Waits { plan }) => ((**plan).clone(), false),
            Some(Leaving::Goes { plan }) => ((**plan).clone(), true),
            _ => return,
        };
        let name = self.booked_name(plan.to.device);
        if plan.standing && !self.may_move_freely(lead, plan.to.device) {
            return self.stays(lead, &name, TAKEN_BACK);
        }
        // The agent's mode may have come down since you saw the card.
        let mode = plan.to.mode.map(|mode| narrower(mode, held.mode));
        let to = MoveTo {
            mode,
            ..plan.to.clone()
        };
        let Along { grants, revoke } = self.takes_along(lead, self.device, &to);
        let own = OwnRun {
            lead,
            to,
            plan,
            name,
            project: self.project_of(lead),
            grants,
            revoke,
            again,
        };
        self.moves.moving.insert(lead);
        self.making_goes(own.plan.key, true);
        let mover = self.mover();
        let tx = self.tx.clone();
        let device = own.to.device;
        tokio::spawn(async move {
            let went = mover.run_own(own).await;
            let later = Later::OwnRan {
                lead,
                to: device,
                went,
            };
            let _ = tx.send(Input::Move(Box::new(later)));
        });
    }

    /// Stops an agent that moves itself so it leaves, if it's still let go
    /// and idle. Gives the step's answer, or none when it isn't ready.
    /// `again` is set when it left before `maxd` restarted.
    pub(super) fn own_leave(
        &mut self,
        lead: AgentId,
        again: bool,
    ) -> Option<oneshot::Receiver<ActionOutcome>> {
        if !again {
            if !self.ready_to_leave(lead) {
                return None;
            }
            let held = self.held.get_mut(&lead)?;
            let Some(Leaving::Waits { plan }) = held.leaving.take() else {
                return None;
            };
            held.leaving = Some(Leaving::Goes { plan });
            self.save(lead);
        }
        let (done, answer) = oneshot::channel();
        self.leave_device(lead, false, done);
        Some(answer)
    }

    /// Takes in how an agent's own move went.
    pub(super) fn own_ran(&mut self, lead: AgentId, to: DeviceId, went: Went) {
        self.moves.moving.remove(&lead);
        match went {
            // It stays let go, and goes once it's ready again.
            Went::NotYet => {
                if let Some(Leaving::Waits { plan }) =
                    self.held.get(&lead).and_then(|held| held.leaving.as_ref())
                {
                    self.making_goes(plan.key, false);
                }
            }
            Went::There { agent, carries } => {
                let at = AgentAt { device: to, agent };
                info!(agent = %lead, became = %agent, device = %to, "an agent moved itself");
                self.arrived_there(lead, at, carries);
            }
            Went::Stays(reason) => {
                let name = self.booked_name(to);
                self.stays(lead, &name, &reason);
            }
        }
    }

    /// Points what follows the agent at the one it became, and has that
    /// one carry on if its device's `maxd` can.
    fn arrived_there(&mut self, lead: AgentId, at: AgentAt, carries: bool) {
        let from = self.at_home(lead);
        self.retarget(from, at);
        self.rights_follow(from, at);
        self.moves.leaving.remove(&lead);
        if let Some(Leaving::Waits { plan } | Leaving::Goes { plan }) =
            self.held.get(&lead).and_then(|held| held.leaving.as_ref())
        {
            self.making_done(plan.key);
        }
        if let Some(held) = self.held.get_mut(&lead) {
            held.leaving = carries.then_some(Leaving::Arrived { at });
            self.save(lead);
        }
        if carries {
            let carry = Carry {
                at,
                due: Some(self.clock.now()),
                tries: 0,
            };
            self.moves.carry.insert(lead, carry);
        }
    }

    /// Asks the device an agent went to to have it carry on.
    fn ask_to_carry_on(&mut self, lead: AgentId) {
        let from = self.booked_name(self.device);
        let Some(carry) = self.moves.carry.get_mut(&lead) else {
            return;
        };
        carry.due = None;
        let at = carry.at;
        let mover = self.mover();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let step = AgentMoveStep::CarryOn {
                agent: at.agent,
                from,
            };
            let outcome = mover.step(at.device, step).await;
            let _ = tx.send(Input::Move(Box::new(Later::Carried { lead, outcome })));
        });
    }

    /// Hears whether an agent that arrived carries on. Until it does, it's
    /// asked again for a while.
    pub(super) fn carried(&mut self, lead: AgentId, outcome: &ActionOutcome) {
        let now = self.clock.now();
        let done = *outcome == ActionOutcome::Done;
        let Some(carry) = self.moves.carry.get_mut(&lead) else {
            return;
        };
        carry.tries += 1;
        if !done && let Some(wait) = carry_wait(carry.tries) {
            carry.due = Some(now + wait);
            return;
        }
        let at = carry.at;
        self.moves.carry.remove(&lead);
        if let Some(held) = self.held.get_mut(&lead) {
            held.leaving = None;
            self.save(lead);
        }
        if !done {
            let name = self.booked_name(at.device);
            warn!(agent = %at.agent, reason = failure(outcome), "couldn't have the moved agent carry on");
            self.notice_at(
                lead,
                NoticeLevel::Warning,
                &format!(
                    "This agent moved to {name}, but MaxHQ couldn't have it carry on there. Send \
                     it a message."
                ),
            );
        }
    }

    /// Keeps an agent whose own move failed where it is: says so in its
    /// timeline, tells it why, and has it work on.
    pub(super) fn stays(&mut self, lead: AgentId, name: &str, reason: &str) {
        self.moves.leaving.remove(&lead);
        self.moves.polls.remove(&lead);
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        // You stopped it meanwhile, so it hears that instead.
        let moves = |leaving: &mut Leaving| {
            matches!(
                leaving,
                Leaving::Waits { .. } | Leaving::Goes { .. } | Leaving::ViaHome { .. }
            )
        };
        let Some(moved) = held.leaving.take_if(moves) else {
            return;
        };
        self.save(lead);
        self.keep_work(lead);
        if let Leaving::Waits { plan } | Leaving::Goes { plan } = moved {
            self.unmake(plan.key);
        }
        let reason: String = visible(reason).chars().take(REASON_CHARS).collect();
        let reason = sentence(&reason);
        let here = self.booked_name(self.device);
        self.notice_at(
            lead,
            NoticeLevel::Warning,
            &format!("This agent didn't move to {name}. {reason}"),
        );
        let text = format!(
            "[MaxHQ] You didn't move to {name}, so you're still on {here}, with your files as \
             they were. {reason} Tell the user, and carry on here."
        );
        self.tell_agent(internal_key(), lead, text);
    }

    /// Sends an agent here a message of MaxHQ's own, which brings one that
    /// stopped back.
    fn tell_agent(&mut self, key: IdempotencyKey, agent: AgentId, text: String) {
        let input = UserInput {
            text,
            attachments: Vec::new(),
            refs: Vec::new(),
        };
        self.message(
            NO_CONN,
            ClientMessage::SendInput {
                key,
                agent,
                input,
                mode: SendMode::Queue,
            },
        );
    }

    /// Has an agent that moved here carry on with its task, unless you
    /// wrote to it first.
    pub(super) fn carry_on_here(&mut self, agent: AgentId, from: &str) -> ActionOutcome {
        let Some(held) = self.held.get(&agent) else {
            return ActionOutcome::UnknownAgent;
        };
        if held.moved.as_ref().is_none_or(|moved| moved.from.is_none()) {
            return refused("That agent didn't move here.");
        }
        // Its first message takes the summary along, so one without it was
        // written to.
        if held.handoff.is_none() || self.has_queued(agent) {
            return ActionOutcome::Done;
        }
        let from = visible(from);
        let here = visible(&self.hub.device().name);
        let text = format!(
            "[MaxHQ] You moved here from {from}, as the user allowed. You run on {here} now, in \
             {}. Carry on with your task.",
            visible(&held.cwd.display().to_string())
        );
        // The same key each time, so asking twice sends it once.
        let key = IdempotencyKey::derive(&format!("move-carry-on:{agent}"));
        self.tell_agent(key, agent, text);
        ActionOutcome::Done
    }

    /// Takes the moves agents asked for themselves back after a restart of
    /// `maxd`: one that waits goes on waiting, one that had left runs
    /// again, and an agent that arrived is told to carry on.
    pub(super) fn restore_own_moves(&mut self) {
        let mut left = Vec::new();
        let mut arrived = Vec::new();
        let mut asked = Vec::new();
        for (lead, held) in &self.held {
            match &held.leaving {
                Some(Leaving::Waits { .. }) => {
                    self.moves.leaving.insert(*lead);
                }
                Some(Leaving::ViaHome { .. }) => asked.push(*lead),
                Some(Leaving::Goes { plan }) => {
                    match held.moved.as_ref().and_then(|moved| moved.to) {
                        Some(at) => arrived.push((*lead, at, plan.seen.room.is_some())),
                        None => left.push(*lead),
                    }
                }
                Some(Leaving::Arrived { at }) => arrived.push((*lead, *at, true)),
                Some(Leaving::Stays { .. }) | None => {}
            }
        }
        for (lead, at, carries) in arrived {
            self.arrived_there(lead, at, carries);
        }
        for lead in left {
            self.leave_now(lead);
        }
        for lead in asked {
            self.poll_soon(lead);
        }
    }

    /// Forgets what's kept of the own moves of an agent that's gone.
    pub(super) fn forget_own_move(&mut self, lead: AgentId) {
        self.call_off_move(lead);
        self.unmake_for(self.at_home(lead));
        if let Err(reason) = self.drop_rights(self.at_home(lead), None) {
            warn!(%reason, agent = %lead, "couldn't forget the deleted agent's moves");
        }
    }
}

/// An agent's own move, about to run.
pub(super) struct OwnRun {
    lead: AgentId,
    to: MoveTo,
    plan: Plan,
    /// The name of the device it goes to.
    name: String,
    project: Option<ProjectId>,
    grants: Vec<Permission>,
    revoke: Vec<PermissionId>,
    /// Whether it left before `maxd` restarted.
    again: bool,
}

impl Mover {
    /// Where an agent that moves itself goes, with the account and place it
    /// left out filled in from what's there, and what its device says.
    /// `unproven` says whether the device the agent `at` is on asks for it.
    pub(super) async fn look_there(
        &self,
        at: AgentAt,
        device: DeviceId,
        name: &str,
        asked: Destination,
        (keeps, tells): (&Keeps, bool),
        unproven: bool,
    ) -> Result<(MoveTo, Looked), String> {
        let (account, place) = match (asked.account, asked.place) {
            (Some(account), Some(place)) => (account, place),
            (account, place) => {
                let offers = self.offers(device).await?;
                let account = account.map_or_else(|| offers.account(keeps, name, tells), Ok)?;
                let place = place.map_or_else(|| offers.place(keeps, name, tells), Ok)?;
                (account, place)
            }
        };
        let to = MoveTo {
            device,
            account,
            model: asked.model,
            place,
            mode: None,
        };
        let project = keeps.project.as_ref().map(|(id, _)| *id);
        let looked = self.look(at, &to, project, unproven).await?;
        Ok((to, looked))
    }

    /// What `device` lists for an agent that moves there.
    pub(super) async fn offers(&self, device: DeviceId) -> Result<Offers, String> {
        match self.step(device, AgentMoveStep::Targets).await {
            ActionOutcome::Tool { answer } if !answer.failed => serde_json::from_str(&answer.text)
                .map_err(|_| "That device's answer couldn't be read.".to_owned()),
            ActionOutcome::Tool { answer } => Err(answer.text),
            other => Err(failure(&other)),
        }
    }

    /// Runs an agent's own move: checks the device and its work again, has
    /// the agent leave if it's still ready, and starts the new one.
    async fn run_own(self, own: OwnRun) -> Went {
        let OwnRun {
            lead,
            to,
            plan,
            name,
            project,
            grants,
            revoke,
            again,
        } = own;
        let was = AgentAt {
            device: self.here(),
            agent: lead,
        };
        // It may have arrived before `maxd` restarted.
        if again && let Some(agent) = self.has_come(&to, plan.key).await {
            let device = to.device;
            self.settle(was, AgentAt { device, agent }, revoke).await;
            self.drop_later(plan.key, was.device);
            let carries = true;
            return Went::There { agent, carries };
        }
        let looked = match self.look(was, &to, project, false).await {
            Ok(looked) => looked,
            Err(reason) => return Went::Stays(reason),
        };
        let carries = match still_fine(&plan.seen, &looked.check, &name, again) {
            Ok(carries) => carries,
            Err(reason) => return Went::Stays(reason),
        };
        let work = match self.takes(&plan.work, &looked, was.device, to.device) {
            Ok(work) => work,
            // The turn may have left work since a standing yes let it go.
            Err(reason) if plan.standing => {
                return Went::Stays(format!("{} {LEAVES_WORK}", sentence(&reason)))
            }
            Err(reason) => return Went::Stays(reason),
        };
        let departure = match self.own_leave(lead, again).await {
            Some(ActionOutcome::Departed { departure }) => departure,
            Some(other) => return Went::Stays(failure(&other)),
            None => return Went::NotYet,
        };
        let carrying = Carrying {
            agent: was,
            to,
            departure: *departure,
            along: Along { grants, revoke },
            key: Some(plan.key),
            work,
        };
        match self.carry(carrying).await {
            Ok(agent) => Went::There { agent, carries },
            Err(reason) => Went::Stays(not_started(&reason)),
        }
    }

    /// The agent that the move `key` to where `to` says brought there
    /// already, if it did. An older device doesn't say, and finds out when
    /// the agent comes again.
    pub(super) async fn has_come(&self, to: &MoveTo, key: IdempotencyKey) -> Option<AgentId> {
        match self.step(to.device, AgentMoveStep::HasCome { key }).await {
            ActionOutcome::Started { agent } => Some(agent),
            _ => None,
        }
    }

    /// Asks the loop to have an agent that moves itself leave. None when it
    /// isn't ready any more.
    async fn own_leave(&self, lead: AgentId, again: bool) -> Option<ActionOutcome> {
        let (done, ready) = oneshot::channel();
        self.tell(Later::OwnLeave { lead, again, done });
        let answer = ready.await.ok().flatten()?;
        Some(
            answer
                .await
                .unwrap_or_else(|_| refused(super::stopping().text)),
        )
    }
}

/// Whether the new agent can be told to carry on at the device called
/// `name`, as it's found `now`, right before the agent leaves, or why the
/// move no longer may run. `seen` is how you saw it, and `again` is set when
/// the agent may have left before `maxd` restarted.
pub(super) fn still_fine(
    seen: &MoveCheck,
    now: &MoveCheck,
    name: &str,
    again: bool,
) -> Result<bool, String> {
    if let Some(reason) = moving::changed_since(seen, now, name) {
        return Err(reason);
    }
    // An older device can't tell that it's the same move, so it might start
    // a second agent.
    let carries = now.room.is_some();
    if again && !carries {
        return Err(UNSURE.to_owned());
    }
    Ok(carries)
}
