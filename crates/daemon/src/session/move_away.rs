// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A move an agent on another device asks for itself, on the device that
//! runs the MaxHQ app. The agent's device passes the ask on with
//! [`OwnMove`], and everything that decides happens here: this device asks
//! the one the agent goes to what it's like there, opens the card, keeps
//! your yes and runs the steps.
//!
//! The agent's device may have been broken into, so what it says is only
//! that device's word:
//!
//! - It can't say that you approved, that a check went well or that you let
//!   the agent go before. The wire has no place for it.
//! - Its agents' names, modes and unsaved work are its word, and the card
//!   says so. A name is cut to one short line, the device shows by the name
//!   you gave it, and the new agent never starts above the default of the
//!   device it goes to.
//! - The work that goes along is whatever it sends. `move_work` says what
//!   that's held to: your limit, what the card said, and a place of its own
//!   where nothing in it runs by itself.
//! - It can ask only so often, and never for an agent this device runs. An
//!   app shows a card only with an agent the asking device reports.
//! - The summary the new agent starts from is text that device writes, as it
//!   is when you move an agent by hand. What's new is that the device picks
//!   the moment and the new agent starts on it by itself, so the card names
//!   that risk. The summary goes in as data from that device, as ever.
//! - It can say its agent stopped while it goes on. The new agent carries on
//!   only once that device said the old one is settled, and what you gave
//!   the old one goes to the new one only then. So an honest device never
//!   has two at work, and one that lies keeps only what it runs itself.
//!
//! When its project isn't where it goes, a place can be made there, and then
//! only what this device and that one know of the project counts: its name,
//! its remote and its size. The asking device picks which of your projects,
//! and never sends its code, as `move_make` says.
//!
//! One yes starts one agent. It names the ask, is gone once used, and ends
//! by itself after [`YES_LASTS`]. It's kept in the database, so a restart of
//! `maxd` carries on from where the move was. A standing yes is kept here
//! too, as `move_rights` says, and never lets an agent come to this device.

use std::collections::HashMap;
use std::time::Instant;

use maxhq_core::agents::narrower;
use maxhq_core::moving::{self, Asks, Keeps, ASKS_OPEN};
use maxhq_core::tools::agents::{Destination, DeviceRef};
use maxhq_core::{handoff, notify};
use maxhq_protocol::agents::{
    AgentAt, AgentMoveStep, Departure, MoveBounds, MoveRight, MoveTo, OwnMove, OwnMoveAsk,
};
use maxhq_protocol::attention::AttentionEvent;
use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey, PermissionId, ProjectId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::NoticeLevel;
use maxhq_protocol::work::MoveWork;
use serde::{Deserialize, Serialize};
use tokio::sync::oneshot;
use tracing::{info, warn};

use super::agent_tools::failure;
use super::move_agent::{sentence, Along, Carrying, Done, Later, Mover, ALREADY_THERE, NOT_HOME};
use super::move_make::{There, Whose, FORGOTTEN};
use super::move_self::{
    carry_wait, not_started, still_fine, Plan, Went, CALLED_OFF, ONE_AT_A_TIME, TAKEN_BACK,
};
use super::move_work::Looked;
use super::{refused, stopping, Input, Manager, Sessions};
use crate::agents::Unreachable;
use crate::drive::codex::requests::visible;
use crate::notices::{self, Raised};

/// How long a yes waits for its agent's turn to end, in milliseconds.
const YES_LASTS: u64 = 24 * 60 * 60 * 1000;

/// What an ask reads for an agent this device runs itself.
const NOT_THERE: &str = "That agent doesn't run on the device that asks.";
/// What an ask reads from or for a device you didn't add.
const NO_DEVICE: &str = "The user has no such device in MaxHQ.";
/// What an ask reads while too many from its device wait.
const TOO_MANY_OPEN: &str = "Other agents on your device already wait for the user to say whether \
                             they may move. Ask again once the user answered one.";
/// What an ask reads where you turned asking off.
const ASKING_OFF: &str = "The user set the device that runs MaxHQ to refuse what agents have no \
                          access for, so you can't ask to move. They can move you with Move to in \
                          your More menu in MaxHQ.";
/// What an ask reads when the device it names can't say its own default
/// mode.
const OLD_THERE: &str = "MaxHQ is older on that device and can't say which mode agents start in \
                         there, so you can't move there by yourself. Ask the user to update it, or \
                         to move you with Move to in your More menu in MaxHQ.";
/// Why an agent stays when the yes it goes by isn't there, or isn't any
/// more.
const NO_YES: &str = "The user's yes to this move doesn't stand any more. Ask again.";
/// Why a move that a standing yes let go stops once there's work in the
/// agent's folder.
const LEAVES_WORK: &str = "Your folder has work that isn't committed or pushed, and a move \
                           without asking takes none along. Commit and push it, or ask again, and \
                           the user decides.";
/// Why a move stops when the agent's container isn't the one on the card.
const OTHER_CONTAINER: &str = "The agent runs in another container than the user saw.";
/// Why a move stops over a summary no device makes.
const OVERSIZED: &str = "The summary of its conversation is longer than any MaxHQ makes.";
/// Why an agent stays after its device went quiet halfway.
const WENT_QUIET: &str = "Your device lost touch with the one that runs MaxHQ in the middle of \
                          the move. Look where you were going before doing the work twice.";

/// A move you let an agent on another device make, kept until it ended.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct AwayMove {
    /// The agent, where it was when it asked.
    at: AgentAt,
    /// The key its device names the ask by.
    ask: IdempotencyKey,
    /// Where it goes and what you saw.
    plan: Plan,
    /// The same as a standing yes is held to it.
    goes: MoveBounds,
    /// Its name, as the card showed it.
    title: String,
    /// The container it leaves, as the card showed it.
    leaves: Option<String>,
    /// The project its device said it works in.
    project: Option<ProjectId>,
    /// When the yes ends, if it isn't used by then.
    until: Timestamp,
    /// How far it is.
    stage: Stage,
}

/// How far a move you let an agent on another device make is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
enum Stage {
    /// It waits until the agent's device says its turn is over.
    Waits,
    /// It runs, and the agent may have stopped already.
    Goes,
    /// The new agent started. It's told to carry on once the old one is
    /// settled.
    There {
        /// The new agent.
        agent: AgentId,
        /// Whether its device can tell it to carry on.
        carries: bool,
        /// Whether the old agent's device said it's settled.
        settled: bool,
        /// The task permissions the old agent's device gives back.
        revoke: Vec<PermissionId>,
    },
}

impl AwayMove {
    /// What its device says it takes along, held to what you saw: the name
    /// on the card and a mode no higher than the one you let it start in.
    /// `from` is the name you gave its device.
    fn held_to(&self, said: Departure, from: String) -> Result<Departure, String> {
        if said.container.as_deref().map(moving::unproven_title) != self.leaves {
            return Err(OTHER_CONTAINER.to_owned());
        }
        if said.brief.as_deref().is_some_and(handoff::oversized) {
            return Err(OVERSIZED.to_owned());
        }
        let level =
            |level: &String| level.len() <= 16 && level.chars().all(|c| c.is_ascii_lowercase());
        Ok(Departure {
            device: from,
            title: self.title.clone(),
            mode: narrower(self.goes.mode, said.mode),
            effort: said.effort.filter(level),
            brief: said.brief,
            container: self.leaves.clone(),
            unsaved: None,
            // Only its device says so, which is too little to turn it down.
            notify: None,
        })
    }
}

/// The moves of agents on other devices, on the one that runs the MaxHQ app.
#[derive(Default)]
pub(super) struct Away {
    /// When each device's agents asked lately.
    asks: HashMap<DeviceId, Asks>,
    /// The asks being looked into, before any card.
    looking: HashMap<AgentAt, IdempotencyKey>,
    /// The moves you let go, by where the agent was.
    kept: HashMap<AgentAt, AwayMove>,
    /// The ones that run now.
    running: HashMap<AgentAt, Running>,
    /// The ones whose new agent is there, and when to go on with each.
    finishing: HashMap<AgentAt, Finish>,
    /// How each agent's last move ended, for its device to hear.
    over: HashMap<AgentAt, (IdempotencyKey, ActionOutcome)>,
}

/// A move that runs.
struct Running {
    /// The task permissions the agent's device gives back.
    revoke: Vec<PermissionId>,
    /// Goes with it, and stops what's still on its way.
    _stands: oneshot::Sender<()>,
}

/// A move whose new agent has yet to be told to carry on.
struct Finish {
    /// When to try next, or none while trying.
    due: Option<Instant>,
    tries: u32,
}

/// What a card keeps of an ask from another device.
pub(super) struct AwayAsked {
    ask: IdempotencyKey,
    title: String,
    leaves: Option<String>,
    project: Option<ProjectId>,
    /// Where it goes and as what, which a standing yes is held to.
    pub(super) goes: MoveBounds,
}

/// What looking for where an agent elsewhere goes came to.
pub(super) struct AwayLooked {
    at: AgentAt,
    ask: OwnMoveAsk,
    found: Result<There, String>,
    done: Done,
}

/// What one try at finishing a move came to.
pub(super) enum Finished {
    /// The old agent's device said it's settled.
    Settled,
    /// The new agent was told to carry on.
    Over,
    /// A device couldn't be reached, so it's tried again.
    Again,
    /// The old agent's device says its agent went on there.
    WentOn,
}

impl Sessions {
    /// Takes what `from` says about a move its `agent` asks for itself.
    /// Device links call it.
    pub async fn peer_own_move(
        &self,
        from: DeviceId,
        agent: AgentId,
        ask: OwnMove,
    ) -> ActionOutcome {
        let (done, answer) = oneshot::channel();
        let at = AgentAt {
            device: from,
            agent,
        };
        let later = Later::Away { at, ask, done };
        if self.tx.send(Input::Move(Box::new(later))).is_err() {
            return refused(stopping().text);
        }
        answer.await.unwrap_or_else(|_| refused(stopping().text))
    }
}

impl Manager {
    /// Takes the moves you let agents on other devices make back after a
    /// restart. One that ran goes on once the agent's device asks how it
    /// stands, and a new agent that's there is told to carry on.
    pub(super) fn restore_away_moves(&mut self) {
        let kept: Vec<AwayMove> = match self.db.away_moves() {
            Ok(kept) => kept,
            Err(err) => return warn!(%err, "couldn't read the moves of agents on other devices"),
        };
        let now = self.clock.wall();
        for one in kept {
            let at = one.at;
            if one.stage == Stage::Waits && one.until <= now {
                self.drop_away_row(at);
                continue;
            }
            if matches!(one.stage, Stage::There { .. }) {
                self.finish_soon(at);
            }
            self.moves.away.kept.insert(at, one);
        }
    }

    /// Takes what another device says about a move its agent asks for
    /// itself.
    pub(super) fn away_move(&mut self, at: AgentAt, ask: OwnMove, done: Done) {
        match ask {
            OwnMove::Ask { ask } => self.away_asks(at, *ask, done),
            OwnMove::Ready { key, unsaved } => {
                let _ = done.send(self.away_ready(at, key, unsaved));
            }
            OwnMove::Off { key } => {
                self.call_off_away(at, Some(key), CALLED_OFF);
                let _ = done.send(ActionOutcome::Done);
            }
        }
    }

    /// Looks into an agent's ask, then asks you, unless a standing yes
    /// covers the move. `done` hears once it's let go, or why not.
    fn away_asks(&mut self, at: AgentAt, ask: OwnMoveAsk, done: Done) {
        if let Err(reason) = self.may_ask_from_away(at, &ask) {
            let _ = done.send(refused(reason));
            return;
        }
        // A yes nobody used gives way to what it asks now.
        self.forget_yes(at);
        self.moves.away.looking.insert(at, ask.key);
        let mover = self.mover();
        let tx = self.tx.clone();
        let name = self.booked_name(ask.to);
        // Its project is one this device or the other knows, and they say
        // what it is.
        let ours = self.our_project(ask.project);
        tokio::spawn(async move {
            let asked = Destination {
                device: DeviceRef::Id(ask.to),
                account: ask.account,
                model: ask.model.clone(),
                place: ask.place.clone(),
            };
            let project = ask
                .project
                .map(|id| (id, moving::unproven_title(&ask.project_name)));
            let keeps = Keeps {
                vendor: ask.vendor,
                label: ask.label.clone(),
                project,
            };
            // It reads why not, but never what else is on that device.
            let whose = Whose::Ours(ours.await);
            let found = mover
                .look_or_make(at, ask.to, &name, asked, (&keeps, false), whose)
                .await;
            let looked = AwayLooked {
                at,
                ask,
                found,
                done,
            };
            let _ = tx.send(Input::Move(Box::new(Later::AwayLooked(Box::new(looked)))));
        });
    }

    /// Why an agent on another device can't ask to move now.
    fn may_ask_from_away(&mut self, at: AgentAt, ask: &OwnMoveAsk) -> Result<(), String> {
        let peers = &self.agent_tools.peers;
        if peers.home().unwrap_or(self.device) != self.device {
            return Err(NOT_HOME.into());
        }
        let booked = |device| device == self.device || peers.name_of(device).is_some();
        if !booked(at.device) || !booked(ask.to) {
            return Err(NO_DEVICE.into());
        }
        if at.device == self.device || self.hub.reported(at.agent).is_some() {
            return Err(NOT_THERE.into());
        }
        if ask.to == at.device {
            return Err(ALREADY_THERE.into());
        }
        let away = &self.moves.away;
        let goes = away
            .kept
            .get(&at)
            .is_some_and(|kept| kept.stage != Stage::Waits);
        if goes
            || away.looking.contains_key(&at)
            || self.moves.asks_for(at)
            || self.made_by_hand(at)
        {
            return Err(ONE_AT_A_TIME.into());
        }
        let looking = away.looking.keys().filter(|by| by.device == at.device);
        if looking.count() + self.moves.cards_from(at.device) >= ASKS_OPEN {
            return Err(TOO_MANY_OPEN.into());
        }
        let yes = |right: &MoveRight| (right.agent, right.to) == (at, ask.to);
        let stands = self.moves.rights.iter().any(yes);
        if !stands && !self.device_settings().missing_access.is_ask() {
            return Err(ASKING_OFF.into());
        }
        let now = self.clock.now();
        let asks = self.moves.away.asks.entry(at.device).or_default();
        asks.take(at.agent, now).map_err(|wait| {
            let minutes = wait.as_secs().div_ceil(60).max(1);
            let unit = if minutes == 1 { "minute" } else { "minutes" };
            format!(
                "Agents on your device asked to move too often. Ask again in {minutes} {unit}, \
                 or ask the user to move you with Move to in your More menu in MaxHQ."
            )
        })
    }

    /// Lets the move go or asks you, now that the device the agent goes to
    /// said what it's like there.
    pub(super) fn away_looked(&mut self, looked: AwayLooked) {
        let AwayLooked {
            at,
            ask,
            found,
            done,
        } = looked;
        // Its device called it off meanwhile.
        if self.moves.away.looking.get(&at) != Some(&ask.key) {
            let _ = done.send(refused(CALLED_OFF));
            return;
        }
        self.moves.away.looking.remove(&at);
        let found = match found {
            Ok(found) => found,
            Err(reason) => {
                let _ = done.send(refused(reason));
                return;
            }
        };
        let There { to, looked, makes } = found.or_said(ask.departure.unsaved);
        let Looked {
            check,
            unsaved,
            work,
            ..
        } = looked;
        // Its device said so twice by now, and a standing yes takes both.
        let clean = unsaved.filter(|_| ask.departure.unsaved == Some(false));
        let Some(mode) = moving::unproven_mode(ask.departure.mode, &check) else {
            let _ = done.send(refused(OLD_THERE));
            return;
        };
        let departure = Departure {
            title: moving::unproven_title(&ask.departure.title),
            container: ask
                .departure
                .container
                .as_deref()
                .map(moving::unproven_title),
            unsaved,
            ..ask.departure
        };
        let goes = MoveBounds {
            on: at.device,
            account: to.account,
            workspace: check.workspace,
            mode,
        };
        let to = MoveTo {
            mode: Some(mode),
            ..to
        };
        let covered = self.may_move_from(at, to.device, &goes)
            && moving::Standing {
                check: &check,
                project: ask.project.is_some(),
                boxed: departure.container.is_some(),
                ran: departure.mode,
                mode,
                // What would go along is only that device's word, so you see
                // it each time.
                unsaved: clean,
                work: None,
                makes: makes.is_some(),
            }
            .covered();
        let asked = AwayAsked {
            ask: ask.key,
            title: departure.title.clone(),
            leaves: departure.container.clone(),
            project: ask.project,
            goes,
        };
        if !covered {
            let seen = (*check, work, makes);
            return self.ask_about_away(at, to, seen, departure, asked, done);
        }
        info!(agent = %at.agent, from = %at.device, to = %to.device, "an agent elsewhere moves by a standing yes");
        let plan = Plan {
            key: IdempotencyKey::generate(),
            to,
            seen: *check,
            work: MoveWork::default(),
            standing: true,
            makes: false,
        };
        self.let_go_away(at, asked, plan);
        let _ = done.send(ActionOutcome::Done);
    }

    /// Keeps that an agent on another device may move once its device says
    /// its turn is over.
    pub(super) fn let_go_away(&mut self, at: AgentAt, asked: AwayAsked, plan: Plan) {
        let until = Timestamp(self.clock.wall().0.saturating_add(YES_LASTS));
        self.moves.away.over.remove(&at);
        self.moves.away.kept.insert(
            at,
            AwayMove {
                at,
                ask: asked.ask,
                plan,
                goes: asked.goes,
                title: asked.title,
                leaves: asked.leaves,
                project: asked.project,
                until,
                stage: Stage::Waits,
            },
        );
        self.save_away(at);
    }

    /// Runs the move of an agent whose device says its turn is over, if you
    /// let it go, and says how it stands. That device asks until it ended.
    fn away_ready(
        &mut self,
        at: AgentAt,
        key: IdempotencyKey,
        unsaved: Option<bool>,
    ) -> ActionOutcome {
        let away = &self.moves.away;
        if let Some((ask, outcome)) = away.over.get(&at)
            && *ask == key
        {
            return outcome.clone();
        }
        let Some(kept) = away.kept.get(&at).filter(|kept| kept.ask == key) else {
            return refused(NO_YES);
        };
        if let Stage::There { agent, .. } = kept.stage {
            return ActionOutcome::Started { agent };
        }
        if away.running.contains_key(&at) {
            return ActionOutcome::Done;
        }
        // Its device asks again until the place it goes to is there.
        if kept.plan.makes {
            match self.waits_for_place(kept.plan.key) {
                Some(true) => return ActionOutcome::Done,
                Some(false) => {}
                None => {
                    self.end_away(at, refused(FORGOTTEN));
                    return refused(FORGOTTEN);
                }
            }
        }
        let again = kept.stage == Stage::Goes;
        if !again && let Some(reason) = self.no_longer(kept, unsaved) {
            self.forget_yes(at);
            return refused(reason);
        }
        self.go_away(at, unsaved, again);
        ActionOutcome::Done
    }

    /// Why a move you let go before its agent's turn ended may not run any
    /// more.
    fn no_longer(&self, kept: &AwayMove, unsaved: Option<bool>) -> Option<&'static str> {
        if kept.until <= self.clock.wall() {
            return Some(NO_YES);
        }
        if !kept.plan.standing {
            return None;
        }
        if !self.may_move_from(kept.at, kept.plan.to.device, &kept.goes) {
            return Some(TAKEN_BACK);
        }
        // Its turn may have left work since.
        (unsaved != Some(false)).then_some(LEAVES_WORK)
    }

    /// Runs a move you let an agent on another device make, whose device
    /// just said whether its folder has `unsaved` work. `again` is set when
    /// `maxd` restarted while it ran.
    fn go_away(&mut self, at: AgentAt, unsaved: Option<bool>, again: bool) {
        let Some(kept) = self.moves.away.kept.get_mut(&at) else {
            return;
        };
        // Its device may stop it from here on, which a restart has to know.
        kept.stage = Stage::Goes;
        let kept = kept.clone();
        self.save_away(at);
        self.making_goes(kept.plan.key, true);
        let along = self.takes_along(at.agent, at.device, &kept.plan.to);
        let (stands, called_off) = oneshot::channel();
        let running = Running {
            revoke: along.revoke.clone(),
            _stands: stands,
        };
        self.moves.away.running.insert(at, running);
        let from = self.booked_name(at.device);
        let name = self.booked_name(kept.plan.to.device);
        let mover = self.mover();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let (key, to) = (kept.plan.key, kept.plan.to.device);
            let run = AwayRun {
                kept,
                from,
                name,
                along,
                unsaved,
                again,
            };
            tokio::select! {
                went = mover.run_away(run) => {
                    let _ = tx.send(Input::Move(Box::new(Later::AwayRan { at, went })));
                }
                // You took its device off your list, so nothing more of it
                // lands.
                _ = called_off => mover.drop_work(key, to).await,
            }
        });
    }

    /// Takes in how the move of an agent on another device went.
    pub(super) fn away_ran(&mut self, at: AgentAt, went: Went) {
        let revoke = self.moves.away.running.remove(&at);
        let revoke = revoke.map(|running| running.revoke).unwrap_or_default();
        let Some(kept) = self.moves.away.kept.get_mut(&at) else {
            return;
        };
        match went {
            // It goes once its device says it's ready again.
            Went::NotYet => {
                kept.stage = Stage::Waits;
                let key = kept.plan.key;
                self.save_away(at);
                self.making_goes(key, false);
            }
            Went::Stays(reason) => self.end_away(at, refused(reason)),
            Went::There { agent, carries } => {
                info!(agent = %at.agent, from = %at.device, became = %agent, to = %kept.plan.to.device, "an agent elsewhere moved itself");
                kept.stage = Stage::There {
                    agent,
                    carries,
                    settled: false,
                    revoke,
                };
                let key = kept.plan.key;
                self.save_away(at);
                self.making_done(key);
                self.finish_soon(at);
            }
        }
    }

    /// Has the move of `at`, whose new agent is there, finished next.
    fn finish_soon(&mut self, at: AgentAt) {
        let finish = Finish {
            due: Some(self.clock.now()),
            tries: 0,
        };
        self.moves.away.finishing.insert(at, finish);
    }

    /// Goes on with each move whose new agent has yet to carry on.
    pub(super) fn away_moves_due(&mut self) {
        let now = self.clock.now();
        let finishing = self.moves.away.finishing.iter();
        let due: Vec<AgentAt> = finishing
            .filter(|(_, finish)| finish.due.is_some_and(|due| due <= now))
            .map(|(at, _)| *at)
            .collect();
        for at in due {
            self.try_to_finish(at);
        }
    }

    /// Asks the old agent's device to settle it, or the new one's to have it
    /// carry on once that's done.
    fn try_to_finish(&mut self, at: AgentAt) {
        let Some(finish) = self.moves.away.finishing.get_mut(&at) else {
            return;
        };
        finish.due = None;
        let Some(kept) = self.moves.away.kept.get(&at) else {
            return;
        };
        let Stage::There {
            agent,
            settled,
            revoke,
            ..
        } = &kept.stage
        else {
            return;
        };
        let is = AgentAt {
            device: kept.plan.to.device,
            agent: *agent,
        };
        let revoke = (!settled).then(|| revoke.clone());
        let from = self.booked_name(at.device);
        let mover = self.mover();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let said = match revoke {
                Some(revoke) => mover.settle_away(at, is, revoke).await,
                None => mover.carry_on_away(is, from).await,
            };
            let _ = tx.send(Input::Move(Box::new(Later::AwayFinished { at, said })));
        });
    }

    /// Hears how finishing a move went. The tasks and the standing yeses
    /// follow the agent only once its old device said it's settled.
    pub(super) fn away_finished(&mut self, at: AgentAt, said: Finished) {
        let Some(kept) = self.moves.away.kept.get_mut(&at) else {
            return;
        };
        let to = kept.plan.to.device;
        let Stage::There {
            agent,
            carries,
            settled,
            ..
        } = &mut kept.stage
        else {
            return;
        };
        let (agent, carries) = (*agent, *carries);
        let is = AgentAt { device: to, agent };
        let moved = ActionOutcome::Started { agent };
        match said {
            Finished::Settled => {
                *settled = true;
                self.save_away(at);
                self.retarget(at, is);
                self.rights_follow(at, is);
                if carries {
                    self.finish_soon(at);
                } else {
                    self.end_away(at, moved);
                }
            }
            Finished::Over => self.end_away(at, moved),
            Finished::Again => {
                let settled = *settled;
                let now = self.clock.now();
                let Some(finish) = self.moves.away.finishing.get_mut(&at) else {
                    return;
                };
                finish.tries += 1;
                if let Some(wait) = carry_wait(finish.tries) {
                    finish.due = Some(now + wait);
                    return;
                }
                warn!(%agent, device = %to, settled, "couldn't finish the move of an agent elsewhere");
                let outcome = if settled { moved } else { refused(WENT_QUIET) };
                self.end_away(at, outcome);
            }
            Finished::WentOn => {
                warn!(%agent, device = %to, "the agent's old device says it went on there");
                let from = self.booked_name(at.device);
                if to == self.device {
                    self.notice_at(
                        agent,
                        NoticeLevel::Warning,
                        &format!(
                            "This agent moved here from {from}, but the one there went on \
                             working, so this one waits. Send it a message to have it carry on."
                        ),
                    );
                }
                self.end_away(at, refused(WENT_QUIET));
            }
        }
    }

    /// Ends the move of an agent on another device, and keeps how it went
    /// for that device to hear. The yes is gone with it.
    fn end_away(&mut self, at: AgentAt, outcome: ActionOutcome) {
        self.moves.away.finishing.remove(&at);
        if let Some(kept) = self.moves.away.kept.remove(&at) {
            self.drop_away_row(at);
            self.moves.away.over.insert(at, (kept.ask, outcome));
            // Nothing is left to take away once its agent is there.
            self.unmake(kept.plan.key);
        }
    }

    /// Ends the move of an agent on another device whose place couldn't be
    /// made or that you called off. Its device hears why when it asks.
    pub(super) fn away_stays(&mut self, at: AgentAt, reason: &str) {
        self.end_away(at, refused(sentence(reason)));
    }

    /// The key of the move you let `at` make.
    pub(super) fn away_plan_key(&self, at: AgentAt) -> Option<IdempotencyKey> {
        self.moves.away.kept.get(&at).map(|kept| kept.plan.key)
    }

    /// Calls the move an agent on another device asked for off: one that's
    /// looked into, on a card or let go and not running. `key` names the
    /// ask, or none means any of its.
    pub(super) fn call_off_away(&mut self, at: AgentAt, key: Option<IdempotencyKey>, why: &str) {
        let same = |ask: IdempotencyKey| key.is_none_or(|key| key == ask);
        let away = &mut self.moves.away;
        if away.looking.get(&at).is_some_and(|ask| same(*ask)) {
            away.looking.remove(&at);
        }
        if away.kept.get(&at).is_some_and(|kept| same(kept.ask)) {
            self.forget_yes(at);
        }
        self.close_away_cards(|by, asked| by == at && same(asked.ask), why);
    }

    /// Forgets a yes whose move hasn't begun.
    fn forget_yes(&mut self, at: AgentAt) {
        let waits = |kept: &AwayMove| kept.stage == Stage::Waits;
        if self.moves.away.kept.get(&at).is_some_and(waits)
            && let Some(kept) = self.moves.away.kept.remove(&at)
        {
            self.drop_away_row(at);
            self.unmake(kept.plan.key);
        }
    }

    /// Forgets everything the agents on `device` asked for, and where you
    /// let them move without asking, now that this device no longer links
    /// to it.
    pub(super) fn cut_off_moves(&mut self, device: DeviceId) {
        self.close_away_cards(|by, _| by.device == device, CALLED_OFF);
        let away = &mut self.moves.away;
        away.asks.remove(&device);
        away.looking.retain(|at, _| at.device != device);
        away.running.retain(|at, _| at.device != device);
        away.finishing.retain(|at, _| at.device != device);
        away.over.retain(|at, _| at.device != device);
        let kept: Vec<AgentAt> = away.kept.keys().copied().collect();
        for at in kept.into_iter().filter(|at| at.device == device) {
            self.moves.away.kept.remove(&at);
            self.drop_away_row(at);
            self.unmake_for(at);
        }
        let rights = self.moves.rights.iter().map(|right| right.agent);
        let rights: Vec<AgentAt> = rights.filter(|at| at.device == device).collect();
        for at in rights {
            if let Err(reason) = self.drop_rights(at, None) {
                warn!(%reason, agent = %at.agent, "couldn't forget where the agent may move");
            }
        }
    }

    /// Whether the move `at` asked for runs now.
    pub(super) fn away_runs(&self, at: AgentAt) -> bool {
        let goes = |kept: &AwayMove| kept.stage != Stage::Waits;
        self.moves.away.kept.get(&at).is_some_and(goes)
    }

    /// Stores how a move stands.
    fn save_away(&self, at: AgentAt) {
        if let Some(kept) = self.moves.away.kept.get(&at)
            && let Err(err) = self.db.put_away_move(at, kept)
        {
            warn!(%err, agent = %at.agent, "couldn't keep the move of an agent elsewhere");
        }
    }

    fn drop_away_row(&self, at: AgentAt) {
        if let Err(err) = self.db.remove_away_move(at) {
            warn!(%err, agent = %at.agent, "couldn't forget the move of an agent elsewhere");
        }
    }

    /// Pushes a card about an agent elsewhere to the phones and logs it. The
    /// alerts for this device's own agents come from their state, which an
    /// agent elsewhere has none of here.
    pub(super) fn tell_of_away(&self, event: &AttentionEvent, title: &str, from: &str) {
        let notification = notify::away_notice(event, title, from);
        let raised = Raised::away(event.agent, title, &event.summary, event.created_at);
        if let Err(err) = notices::record(&self.db.lock(), &raised) {
            warn!(%err, "couldn't log that an agent elsewhere asks to move");
        }
        crate::push::announce_urgent(
            &notification,
            event.agent.to_string(),
            PushKind::NeedsInput,
            "question",
        );
    }
}

impl Away {
    /// When a move is gone on with next.
    pub(super) fn deadline(&self) -> Option<Instant> {
        let due = self.finishing.values().filter_map(|finish| finish.due);
        due.min()
    }
}

/// The move of an agent on another device, about to run.
struct AwayRun {
    kept: AwayMove,
    /// The name you gave the device it leaves.
    from: String,
    /// The name you gave the one it goes to.
    name: String,
    along: Along,
    /// Whether the folder has work that isn't pushed, as its device said
    /// when it was ready.
    unsaved: Option<bool>,
    /// Whether it ran before `maxd` restarted.
    again: bool,
}

impl Mover {
    /// Runs the move of an agent on another device: checks both devices
    /// again, has its own stop it if it's still ready, and starts the new
    /// one, with the work you saw.
    async fn run_away(&self, run: AwayRun) -> Went {
        let AwayRun {
            kept,
            from,
            name,
            along,
            unsaved,
            again,
        } = run;
        let Plan {
            key,
            to,
            seen,
            work: saw,
            ..
        } = &kept.plan;
        // It may have arrived before `maxd` restarted.
        if again && let Some(agent) = self.has_come(to, *key).await {
            let carries = true;
            return Went::There { agent, carries };
        }
        let looked = match self.look(kept.at, to, kept.project, true).await {
            Ok(looked) => looked.or_said(unsaved),
            Err(reason) => return Went::Stays(reason),
        };
        let carries = match still_fine(seen, &looked.check, &name, again) {
            Ok(carries) => carries,
            Err(reason) => return Went::Stays(reason),
        };
        let work = match self.takes_unproven(saw, &looked, kept.at.device, to.device) {
            Ok(work) => work,
            Err(reason) => return Went::Stays(reason),
        };
        let leave = AgentMoveStep::Leave {
            agent: kept.at.agent,
            stop: false,
            own: Some(kept.ask),
        };
        let said = match self.step(kept.at.device, leave).await {
            ActionOutcome::Departed { departure } => *departure,
            ActionOutcome::Done => return Went::NotYet,
            other => return Went::Stays(failure(&other)),
        };
        let departure = match kept.held_to(said, from) {
            Ok(departure) => departure,
            Err(reason) => return Went::Stays(reason),
        };
        let carrying = Carrying {
            agent: kept.at,
            to: MoveTo {
                mode: Some(departure.mode),
                ..to.clone()
            },
            departure,
            along,
            key: Some(*key),
            work,
        };
        match self.carry(carrying).await {
            Ok(agent) => Went::There { agent, carries },
            Err(reason) => Went::Stays(not_started(&reason)),
        }
    }

    /// Asks the old agent's device to settle it, and takes only its own word
    /// that it did: the new agent waits until then, so the two never both
    /// work. One that's gone there can't.
    async fn settle_away(&self, was: AgentAt, is: AgentAt, revoke: Vec<PermissionId>) -> Finished {
        let settle = AgentMoveStep::Settle {
            agent: was.agent,
            to: is,
            revoke,
        };
        match self.try_step(was.device, settle).await {
            Ok(ActionOutcome::Done | ActionOutcome::UnknownAgent) => Finished::Settled,
            Ok(_) => Finished::WentOn,
            Err(Unreachable(_)) => Finished::Again,
        }
    }

    /// Has the new agent carry on, told that it came from `from`.
    async fn carry_on_away(&self, is: AgentAt, from: String) -> Finished {
        let step = AgentMoveStep::CarryOn {
            agent: is.agent,
            from: visible(&from),
        };
        match self.step(is.device, step).await {
            ActionOutcome::Done => Finished::Over,
            _ => Finished::Again,
        }
    }
}
