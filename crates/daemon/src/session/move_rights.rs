// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The standing yes: the devices you let an agent move itself to without
//! asking. You give one with Always on the card of a move the agent asks
//! for, which no tool, task, key or other agent can answer, and a phone
//! only while its switch is on. Anyone in your own app can take one back.
//!
//! It isn't part of a grant, for three reasons. The agents a grant's holder
//! starts act under that grant too, and they mustn't get this. A grant is
//! copied to each device it names, and only this one, which runs the
//! MaxHQ app and every move, decides about a move. And a grant belongs to
//! one agent ID, which a move changes.
//!
//! So it's kept here by where the agent is now, and follows it only when
//! this device itself moved it, to the ID that move ended in. That's safe:
//! the device the agent goes to never holds, sees or changes it, it names
//! the same devices as before, and each use is checked afresh, so it never
//! raises a mode or crosses a container's wall.
//!
//! One counts only on the device the agent ran on when you gave it. One you
//! gave while it ran here says nothing once it's on another device, whose
//! word for what the agent asks can't be checked. One you gave for an agent
//! elsewhere also covers only the account, the folder and the mode you saw,
//! so a device that was broken into gets one start out of it, of what you
//! said yes to. None is given for a move to this device, which always asks.

use maxhq_core::moving;
use maxhq_protocol::agents::{AgentAt, MoveBounds, MoveRight};
use maxhq_protocol::ids::{AgentId, DeviceId};
use maxhq_protocol::message::ActionOutcome;
use tracing::warn;

use super::{refused, Manager};

/// What a take back reads from anything but your own app.
const ONLY_YOU: &str = "Only you can change where an agent may move, from MaxHQ itself.";

impl Manager {
    /// Takes the standing yeses this device keeps back, after a restart.
    pub(super) fn load_move_rights(&mut self) {
        match self.db.move_rights() {
            Ok(rights) => self.moves.rights = rights,
            Err(err) => warn!(%err, "couldn't read where agents may move without asking"),
        }
    }

    /// Whether you let `agent` here move to `to` without asking. Whether a
    /// move may use it is [`maxhq_core::moving::Standing::covered`]'s to say.
    pub(super) fn may_move_freely(&self, agent: AgentId, to: DeviceId) -> bool {
        let here = self.at_home(agent);
        let given = |right: &MoveRight| right.bounds.is_none();
        self.rights_to(here, to).any(given)
    }

    /// Whether you let `agent` on another device move to `to` without
    /// asking, as `goes` says it goes. Never to this device.
    pub(super) fn may_move_from(&self, agent: AgentAt, to: DeviceId, goes: &MoveBounds) -> bool {
        let given = |right: &MoveRight| {
            right
                .bounds
                .is_some_and(|bounds| moving::within(&bounds, goes))
        };
        to != self.device && self.rights_to(agent, to).any(given)
    }

    /// The standing yeses that `agent` may move to `to`.
    fn rights_to(&self, agent: AgentAt, to: DeviceId) -> impl Iterator<Item = &MoveRight> {
        let rights = self.moves.rights.iter();
        rights.filter(move |right| (right.agent, right.to) == (agent, to))
    }

    /// Lets `agent` move to `to` without asking from now on, held to
    /// `bounds` when it runs on another device.
    pub(super) fn allow_moves(&mut self, agent: AgentAt, to: DeviceId, bounds: Option<MoveBounds>) {
        let right = MoveRight {
            agent,
            to,
            at: self.clock.wall(),
            bounds,
        };
        if let Err(err) = self.db.put_move_right(&right) {
            warn!(%err, agent = %agent.agent, "couldn't keep where the agent may move");
            return;
        }
        let same = |kept: &MoveRight| (kept.agent, kept.to) == (right.agent, right.to);
        self.moves.rights.retain(|kept| !same(kept));
        self.moves.rights.push(right);
        self.publish_controls();
    }

    /// Takes back that `agent` may move to `to` without asking. A move it
    /// let go and that hasn't started stops too, as it finds no yes.
    pub(super) fn take_back_move(
        &mut self,
        conn: u64,
        agent: AgentAt,
        to: DeviceId,
    ) -> ActionOutcome {
        if !self.person_app(conn) {
            return refused(ONLY_YOU);
        }
        match self.drop_rights(agent, Some(to)) {
            Ok(()) => ActionOutcome::Done,
            Err(reason) => refused(reason),
        }
    }

    /// Has the standing yeses of `from` follow it to `to`, which a move
    /// this device ran made of it.
    pub(super) fn rights_follow(&mut self, from: AgentAt, to: AgentAt) {
        if !self.moves.rights.iter().any(|right| right.agent == from) {
            return;
        }
        if let Err(err) = self.db.follow_move_rights(from, to) {
            warn!(%err, agent = %to.agent, "couldn't keep where the moved agent may move");
            return;
        }
        for right in &mut self.moves.rights {
            if right.agent == from {
                right.agent = to;
            }
        }
        self.publish_controls();
    }

    /// Forgets the standing yeses of `agent` for `to`, or all of them. They
    /// stop counting at once, also when the store can't forget them.
    pub(super) fn drop_rights(
        &mut self,
        agent: AgentAt,
        to: Option<DeviceId>,
    ) -> Result<(), String> {
        let before = self.moves.rights.len();
        self.moves
            .rights
            .retain(|right| right.agent != agent || to.is_some_and(|to| right.to != to));
        if self.moves.rights.len() == before {
            return Ok(());
        }
        self.publish_controls();
        self.db
            .remove_move_rights(agent, to)
            .map_err(|err| format!("couldn't forget where the agent may move: {err}"))
    }

    /// `agent` on this device.
    pub(super) fn at_home(&self, agent: AgentId) -> AgentAt {
        AgentAt {
            device: self.device,
            agent,
        }
    }
}
