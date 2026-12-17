// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent's move of itself, on a device that doesn't run the MaxHQ app.
//! This device passes the ask on to the one that does, which asks you, and
//! the call waits for that answer as it waits for one on this device. Then
//! it says when the agent's turn is over and has it leave when asked to.
//! `move_away` is the other side of it.
//!
//! The device that runs the app may be asleep or out of reach at any step.
//! Before the agent left, it stays, hears why and works on. Once it left,
//! this device asks how the move stands until it hears. When it hears
//! nothing for [`GIVE_UP`] the agent works on here, and a late word that it
//! moved is refused, so the new agent isn't told to carry on beside it.

use std::time::{Duration, Instant};

use maxhq_core::moving::Keeps;
use maxhq_core::tools::agents::Destination;
use maxhq_protocol::agents::{AgentAt, Departure, OwnMove, OwnMoveAsk};
use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::timeline::NoticeLevel;
use serde::{Deserialize, Serialize};
use tracing::debug;

use super::agent_tools::failure;
use super::idem::Outcome;
use super::move_agent::{Done, Later};
use super::move_self::{Leaving, CALLED_OFF};
use super::{refused, Input, Manager};
use crate::agents::{Unreachable, TOO_OLD};

/// How long the device that runs the app has to say it's awake, before an
/// agent waits on it for your answer. A test of a silent one waits less.
const AWAKE_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 5 } else { 15 });
/// How long it has to say how a move stands.
const SAY_WITHIN: Duration = Duration::from_secs(20);
/// How often it's asked, from when the agent's turn is over.
const ASK_EVERY: Duration = Duration::from_secs(5);
/// How long it may say nothing before the agent works on here.
const GIVE_UP: Duration = Duration::from_secs(3 * 60);

/// What the device that runs the app reads when it has an agent leave that
/// doesn't wait to.
const NOT_LEAVING: &str = "The agent stays there after all.";

/// A move of an agent here that the device that runs the MaxHQ app let go,
/// kept with the agent so a restart of `maxd` finds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ViaHome {
    /// Names the ask.
    pub key: IdempotencyKey,
    /// The device that runs the MaxHQ app.
    home: DeviceId,
    /// Where the agent goes.
    pub to: DeviceId,
    /// That device's name.
    name: String,
    /// Whether the agent stopped to leave. Nothing else runs it until the
    /// move ended one way or the other.
    pub left: bool,
}

/// When the device that runs the app is asked how a move stands.
pub(super) struct Poll {
    /// When to ask next, or none while asking.
    due: Option<Instant>,
    /// Since when it says nothing.
    lost: Option<Instant>,
}

/// What the device that runs the app said to an agent's ask.
pub(super) struct HomeLet {
    key: IdempotencyKey,
    lead: AgentId,
    way: ViaHome,
    said: Result<(), String>,
}

/// What an answer from the device that runs the app, called `home`, comes
/// to, or why there's none.
fn heard(answer: Result<ActionOutcome, Unreachable>, home: &str) -> Result<ActionOutcome, String> {
    match answer {
        Ok(ActionOutcome::Refused { reason }) if reason == TOO_OLD => Err(format!(
            "MaxHQ is older on {home}, which runs the app and decides about moves, so you can't \
             ask to move yet. The user can update it there, or move you with Move to in your More \
             menu in MaxHQ."
        )),
        Ok(outcome) => Ok(outcome),
        Err(Unreachable(reason)) => Err(format!(
            "{reason} It runs the MaxHQ app and decides about moves, so it has to be awake and \
             linked to this device."
        )),
    }
}

impl Manager {
    /// The device that runs the MaxHQ app, when it's another one.
    pub(super) fn home_elsewhere(&self) -> Option<DeviceId> {
        let home = self.agent_tools.peers.home();
        home.filter(|home| *home != self.device)
    }

    /// Passes an agent's ask to move to `to` on to `home`, which answers
    /// once you did. Says only what this device knows of the agent: that
    /// you approved is for `home` to find out.
    pub(super) fn ask_home(
        &mut self,
        home: DeviceId,
        key: IdempotencyKey,
        lead: AgentId,
        (to, name): (DeviceId, String),
        asked: Destination,
        keeps: Keeps,
    ) {
        let Some(departure) = self.departure(lead) else {
            self.moves.looking.remove(&lead);
            return self.finish(key, Outcome::Action(ActionOutcome::UnknownAgent));
        };
        let left = self.left_behind(lead);
        let peers = self.agent_tools.peers.clone();
        let tx = self.tx.clone();
        let called = self.booked_name(home);
        let way = ViaHome {
            key,
            home,
            to,
            name,
            left: false,
        };
        tokio::spawn(async move {
            let said = async {
                // Calling off an ask it never had changes nothing there, so
                // this only tells whether it's awake. A link can look up for
                // hours after the far side went to sleep.
                let off = peers.own_move(home, lead, OwnMove::Off { key });
                let awake = tokio::time::timeout(AWAKE_WITHIN, off).await;
                let awake = awake.unwrap_or_else(|_| Err(silent(&called)));
                heard(awake, &called)?;
                let unsaved = left.await;
                let (project, project_name) = keeps.project.unzip();
                let ask = OwnMoveAsk {
                    key,
                    to,
                    account: asked.account,
                    model: asked.model,
                    place: asked.place,
                    departure: Departure {
                        unsaved,
                        ..departure
                    },
                    vendor: keeps.vendor,
                    label: keeps.label,
                    project,
                    project_name: project_name.unwrap_or_default(),
                };
                let ask = OwnMove::Ask { ask: Box::new(ask) };
                match heard(peers.own_move(home, lead, ask).await, &called)? {
                    ActionOutcome::Done => Ok(()),
                    other => Err(failure(&other)),
                }
            }
            .await;
            let heard = HomeLet {
                key,
                lead,
                way,
                said,
            };
            let _ = tx.send(Input::Move(Box::new(Later::HomeLet(Box::new(heard)))));
        });
    }

    /// Hears whether the device that runs the app let an agent go.
    pub(super) fn home_let(&mut self, heard: HomeLet) {
        let HomeLet {
            key,
            lead,
            way,
            said,
        } = heard;
        // You stopped the agent meanwhile. A yes that crossed with that is
        // called off too.
        if self.moves.looking.get(&lead) != Some(&key) {
            if said.is_ok() {
                self.tell_home_its_off(lead, key);
            }
            return self.finish(key, Outcome::Action(refused(CALLED_OFF)));
        }
        self.moves.looking.remove(&lead);
        if let Err(reason) = said {
            return self.finish(key, Outcome::Action(refused(reason)));
        }
        let Some(held) = self.held.get_mut(&lead) else {
            return self.finish(key, Outcome::Action(ActionOutcome::UnknownAgent));
        };
        let line = format!(
            "You let this agent move to {}. It goes when its turn ends.",
            way.name
        );
        held.leaving = Some(Leaving::ViaHome { way: Box::new(way) });
        self.save(lead);
        self.poll_soon(lead);
        self.notice_at(lead, NoticeLevel::Info, &line);
        self.finish(key, Outcome::Action(ActionOutcome::Done));
    }

    /// Tells the device that runs the app that `lead` stays after all, so
    /// its card closes and a yes nobody used is gone. A lost word does no
    /// harm: this device never says the agent is ready for that ask again.
    pub(super) fn tell_home_its_off(&self, lead: AgentId, key: IdempotencyKey) {
        let Some(home) = self.home_elsewhere() else {
            return;
        };
        let peers = self.agent_tools.peers.clone();
        tokio::spawn(async move {
            if let Err(err) = peers.own_move(home, lead, OwnMove::Off { key }).await {
                debug!(agent = %lead, %err, "couldn't say that the agent stays");
            }
        });
    }

    /// The move of `lead` that the device that runs the app let go.
    fn way_of(&self, lead: AgentId) -> Option<&ViaHome> {
        match &self.held.get(&lead)?.leaving {
            Some(Leaving::ViaHome { way }) => Some(way),
            _ => None,
        }
    }

    /// Has the device that runs the app asked about `lead`'s move as soon as
    /// the agent is done here.
    pub(super) fn poll_soon(&mut self, lead: AgentId) {
        let poll = Poll {
            due: Some(self.clock.now()),
            lost: None,
        };
        self.moves.polls.insert(lead, poll);
    }

    /// The agents whose moves to ask about, with when: those that left, and
    /// those that are done here.
    fn polls(&self) -> impl Iterator<Item = (AgentId, Instant)> + '_ {
        self.moves.polls.iter().filter_map(|(lead, poll)| {
            let due = poll.due?;
            let asks = self.way_of(*lead)?.left || self.done_here(*lead);
            asks.then_some((*lead, due))
        })
    }

    /// When the device that runs the app is asked about a move next.
    pub(super) fn poll_deadline(&self) -> Option<Instant> {
        self.polls().map(|(_, due)| due).min()
    }

    /// Asks the device that runs the app how each move that's due stands.
    pub(super) fn polls_due(&mut self) {
        let now = self.clock.now();
        let due: Vec<AgentId> = self
            .polls()
            .filter(|(_, due)| *due <= now)
            .map(|(lead, _)| lead)
            .collect();
        for lead in due {
            self.ask_how_it_stands(lead);
        }
    }

    /// Tells the device that runs the app that `lead` is ready to leave, and
    /// hears how its move stands.
    fn ask_how_it_stands(&mut self, lead: AgentId) {
        let Some(way) = self.way_of(lead).cloned() else {
            return;
        };
        if let Some(poll) = self.moves.polls.get_mut(&lead) {
            poll.due = None;
        }
        // Once it left, it makes no more work.
        let left = (!way.left).then(|| self.left_behind(lead));
        let peers = self.agent_tools.peers.clone();
        let tx = self.tx.clone();
        let called = self.booked_name(way.home);
        tokio::spawn(async move {
            let unsaved = match left {
                Some(left) => left.await,
                None => None,
            };
            let key = way.key;
            let ready = peers.own_move(way.home, lead, OwnMove::Ready { key, unsaved });
            let said = tokio::time::timeout(SAY_WITHIN, ready).await;
            let said = heard(said.unwrap_or_else(|_| Err(silent(&called))), &called);
            let _ = tx.send(Input::Move(Box::new(Later::HomeSaid { lead, key, said })));
        });
    }

    /// Hears how the move of `lead` stands.
    pub(super) fn home_said(
        &mut self,
        lead: AgentId,
        key: IdempotencyKey,
        said: Result<ActionOutcome, String>,
    ) {
        let Some(way) = self.way_of(lead).filter(|way| way.key == key).cloned() else {
            return;
        };
        let now = self.clock.now();
        let Some(poll) = self.moves.polls.get_mut(&lead) else {
            return;
        };
        let reason = match said {
            Ok(ActionOutcome::Done) => {
                poll.lost = None;
                poll.due = Some(now + ASK_EVERY);
                return;
            }
            Ok(ActionOutcome::Started { agent }) if way.left => {
                let to = AgentAt {
                    device: way.to,
                    agent,
                };
                self.settle_moved(way.home, lead, to, &[]);
                return;
            }
            Ok(other) => failure(&other),
            Err(reason) => {
                let lost = *poll.lost.get_or_insert(now);
                if now.saturating_duration_since(lost) < GIVE_UP {
                    poll.due = Some(now + ASK_EVERY);
                    return;
                }
                reason
            }
        };
        if let Some(held) = self.held.get_mut(&lead) {
            held.went_on = way.left;
        }
        self.stays(lead, &way.name, &reason);
    }

    /// Has an agent here leave because the device that runs the app asks,
    /// for the move `key` names. One that got to work again goes later, and
    /// one that stays after all isn't stopped.
    pub(super) fn leave_via_home(&mut self, lead: AgentId, key: IdempotencyKey, done: Done) {
        let Some(way) = self.way_of(lead).filter(|way| way.key == key) else {
            let _ = done.send(refused(NOT_LEAVING));
            return;
        };
        if !way.left {
            if !self.done_here(lead) {
                let _ = done.send(ActionOutcome::Done);
                return;
            }
            if let Some(held) = self.held.get_mut(&lead)
                && let Some(Leaving::ViaHome { way }) = &mut held.leaving
            {
                way.left = true;
            }
            self.save(lead);
        }
        self.leave_device(lead, false, done);
    }
}

/// What a device that answers nothing in time counts as.
fn silent(name: &str) -> Unreachable {
    Unreachable(format!("{name} doesn't answer."))
}
