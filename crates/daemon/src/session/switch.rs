// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Moving a held agent to another vendor. The agent keeps its ID, timeline
//! and folder. Its old session stops, a new one starts under the account
//! you picked, and the
//! conversation so far goes in front of the next message the new session
//! gets. Moving back takes the old session up again, with only what
//! happened since it last saw the conversation.

use std::borrow::Cow;
use std::path::PathBuf;

use maxhq_core::handoff::{self, Strategy, Usage};
use maxhq_protocol::ids::{AccountId, AgentId, SessionId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Account, AgentPermission, LoginKind, PermissionMode, Vendor};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::{ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem};
use tracing::warn;
use uuid::Uuid;

use super::held::{
    held_already, internal_key, Handoff, Internal, Native, Server, ServerKey, Target, Written,
};
use super::requests::{guest_folder, STOPPING, UNREACHABLE};
use super::vendors::one_process_per_agent;
use super::{is_queued, refused, Manager};
use crate::drive::{Action, ActionKey, Effects, Login};
use crate::skills::deliver;

/// Why an agent that's gone can't move.
const NOT_HELD: &str = "MaxHQ no longer runs this agent";

impl Manager {
    /// Whether a model picked under `account` moves the agent off the
    /// account it runs under.
    pub(super) fn moves(&self, agent: AgentId, account: AccountId) -> bool {
        self.held
            .get(&self.lead_of(agent))
            .is_some_and(|held| held.account != account)
    }

    /// Moves a held agent to `account`'s vendor, running `model`, or the
    /// account's default when it's empty. The new session starts now if
    /// the old one was running, or with the next message.
    pub(super) fn switch_vendor(
        &mut self,
        agent: AgentId,
        account: AccountId,
        model: String,
    ) -> ActionOutcome {
        let lead = self.lead_of(agent);
        if lead != agent {
            return refused("a sub-agent runs on its lead's vendor");
        }
        if !self.held.contains_key(&lead) {
            return ActionOutcome::UnknownAgent;
        }
        match self.move_vendor(lead, account, model) {
            Ok(running) => {
                if running {
                    self.revive(lead);
                }
                ActionOutcome::Done
            }
            Err(reason) => refused(reason),
        }
    }

    /// The account a held agent may move to, with its config folder and the
    /// login the agent gets there, or why it can't move.
    pub(super) fn account_to(
        &self,
        lead: AgentId,
        account: AccountId,
    ) -> Result<(Account, PathBuf, Login), String> {
        const ELSEWHERE: &str = "that account isn't on the agent's device";
        let Some(Entity::Account(to)) = self.hub.get(&EntityKey::Account(account)) else {
            return Err(ELSEWHERE.to_owned());
        };
        if to.device != self.device {
            return Err(ELSEWHERE.to_owned());
        }
        if self.is_dispatcher(lead) && !matches!(to.vendor, Vendor::Claude | Vendor::Codex) {
            return Err(super::dispatcher::NO_DISPATCHER_ACCOUNT.to_owned());
        }
        let guest = self.held.get(&lead).and_then(|held| held.guest);
        let config_dir = match guest {
            Some(_) => guest_folder(to.vendor, to.id),
            None => PathBuf::from(&to.config_dir),
        };
        let login = self.login_for(
            to.vendor,
            to.id,
            config_dir.clone(),
            to.login,
            guest.is_some(),
        )?;
        self.check_sign_in(&login, guest.is_some())?;
        Ok((to, config_dir, login))
    }

    /// Moves a held agent to `account` between turns, and says whether its
    /// session ran, or why it can't move. [`Self::revive`] starts the new
    /// one.
    pub(super) fn move_vendor(
        &mut self,
        lead: AgentId,
        account: AccountId,
        model: String,
    ) -> Result<bool, String> {
        let (to, config_dir, login) = self.account_to(lead, account)?;
        let Some(held) = self.held.get(&lead) else {
            return Err(NOT_HELD.to_owned());
        };
        if held.guest.is_some_and(|guest| !self.link_up(guest)) {
            return Err(UNREACHABLE.to_owned());
        }
        if self.is_stopping(lead) {
            return Err(STOPPING.to_owned());
        }
        if self.cut(lead).busy {
            let to_name = if to.login == LoginKind::ModelServer {
                "Local"
            } else {
                to.vendor.name()
            };
            return Err(format!(
                "wait for the turn to end before moving the agent to {to_name}"
            ));
        }
        let guest = held.guest;
        // A Codex agent runs while its thread is loaded, the others while
        // their CLI does.
        let running = held.paused.is_none() && !held.adopt && self.session_of(held).is_some();
        // A container links the skills into each vendor's home as an agent
        // of that vendor starts there.
        if let (Some(guest), Some(cwd)) = (guest, held.cwd.to_str()) {
            let homes = deliver::guest_homes(to.vendor, &config_dir);
            let cwd = cwd.to_owned();
            tokio::spawn(async move {
                if let Err(err) = deliver::ensure_guest(guest, cwd, homes).await {
                    warn!(%err, "couldn't link the worktree's skills");
                }
            });
        }
        self.leave(lead);
        if to.vendor == Vendor::Codex {
            let server = ServerKey {
                account: to.id,
                workspace: guest,
            };
            self.servers
                .entry(server)
                .or_insert_with(|| Server::new(login));
        }
        self.arrive(lead, &to, config_dir, model);
        Ok(running)
    }

    /// Stops the agent's session the way a provider switch does,
    /// keeping where it was so a move back takes it up again.
    fn leave(&mut self, lead: AgentId) {
        // A message that didn't reach the session may go to the next one
        // under another ID, so it isn't what this one saw last. One that
        // heard nothing isn't worth going back to.
        let last = (self.timelines.get(&lead))
            .filter(|timeline| !handoff::starts_clean(timeline.items()))
            .and_then(|timeline| {
                timeline
                    .items()
                    .rev()
                    .find(|item| !handoff::is_unsent(item))
            })
            .map(|item| item.id.clone());
        let codex_session = self
            .held
            .get(&lead)
            .filter(|held| !held.own_process() && !held.adopt)
            .and_then(|held| self.session_of(held).map(|_| held.server_key()));
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        // A session that never got its handoff saw only what it had before.
        let pending = held.handoff.take();
        let seen = match &pending {
            Some(pending) => pending.since.clone(),
            None => last,
        };
        if let Some(seen) = seen.filter(|_| !held.vendor_session.is_empty()) {
            held.natives.retain(|native| native.account != held.account);
            held.natives.push(Native {
                account: held.account,
                vendor_session: held.vendor_session.clone(),
                seen,
                context: held.agent.context,
            });
        }
        held.unstarted = false;
        if let Some(session) = held.session.take() {
            self.leave_holder(session);
        }
        self.trust_fresh.remove(&lead);
        if let Some(server) = codex_session {
            let key = internal_key();
            self.internal.insert(key, Internal::Plain);
            self.work
                .push_back((Target::Codex(server), Action::Stop { key, agent: lead }));
        }
        self.idle_ends.remove(&lead);
        self.limit_waits.remove(&lead);
        if let Some(pending) = pending {
            self.settle_marker(lead, &pending.marker, ItemStatus::Canceled);
        }
    }

    /// Stops a holder whose agent goes on without it, in another session.
    /// It no longer runs the agent, so nothing it says from here on reaches
    /// it.
    pub(super) fn leave_holder(&mut self, session: SessionId) {
        let Some(hold) = self.holds.get_mut(&session) else {
            return;
        };
        hold.record.agent = None;
        let record = hold.record.clone();
        self.store_holder(session, &record);
        self.stop_hold(session);
    }

    /// Drops what a holder still says of the agent that went on without it,
    /// but for how what the agent shows of it ended.
    pub(super) fn mute_left(&self, session: SessionId, fx: &mut Effects) {
        let left = self.holds.get(&session).is_some_and(|hold| {
            hold.record.agent.is_none() && one_process_per_agent(hold.record.vendor)
        });
        if !left {
            return;
        }
        fx.agents.clear();
        fx.gone.retain(|agent| self.parents.contains_key(agent));
        fx.timeline.retain(|(agent, event)| {
            let TimelineEvent::Upsert { item } = event else {
                return true;
            };
            (self.timelines.get(agent)).is_some_and(|timeline| timeline.contains(&item.id))
        });
    }

    /// Makes the agent `to`'s, with the marker where it moved and the
    /// handoff its next message carries.
    fn arrive(&mut self, lead: AgentId, to: &Account, config_dir: PathBuf, model: String) {
        // What moved it along its priority list stands before the marker.
        if let Some(line) = self.moving_line(lead) {
            self.route_line(lead, line);
        }
        let now = self.clock.wall();
        // What you took it back from stays with the vendor it leaves.
        self.past_undo(lead);
        // A move starts a new run, which asks again before it uses notes
        // from a container.
        self.agent_tools.notes.remove(&lead);
        let full = self.left_full(lead, to.id);
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        let model = Some(model).filter(|model| !model.is_empty());
        let from_vendor = held.vendor();
        let from_local = held.login == LoginKind::ModelServer;
        let from_model = held.agent.model.clone().or_else(|| held.model.clone());
        let native = held
            .natives
            .iter()
            .position(|native| native.account == to.id)
            .map(|at| held.natives.remove(at))
            .filter(|_| !full);
        let (vendor_session, since, context) = match native {
            Some(native) => (native.vendor_session, Some(native.seen), native.context),
            // A Claude session is named before it starts.
            None if to.vendor == Vendor::Claude => (Uuid::now_v7().to_string(), None, None),
            None => (String::new(), None, None),
        };
        // Codex has no plan mode.
        if to.vendor == Vendor::Codex && held.mode == PermissionMode::Plan {
            held.mode = PermissionMode::Ask;
        }
        held.start_anew();
        held.agent.vendor = to.vendor;
        held.agent.model.clone_from(&model);
        held.agent.permission = Some(AgentPermission {
            requested: held.mode,
            effective: None,
        });
        held.account = to.id;
        held.config_dir = config_dir;
        held.login = to.login;
        held.model = model.clone();
        held.vendor_session = vendor_session;
        held.adopt = to.vendor == Vendor::Codex;

        let marker = ItemId(format!("maxhq-handoff-{}", Uuid::now_v7()));
        let item = TimelineItem {
            id: marker.clone(),
            agent: lead,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Pending,
            started_at: Some(now),
            completed_at: None,
            body: ItemBody::Handoff {
                from_vendor,
                from_model,
                to_vendor: to.vendor,
                to_model: model,
                from_local,
                to_local: to.login == LoginKind::ModelServer,
            },
        };
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
        self.timeline_mut(lead).freeze();
        let earlier = self.timeline_mut(lead).earlier();
        let (items, _) = carried(before(&earlier, &marker), since.as_ref());
        if handoff::carries(items) {
            if let Some(held) = self.held.get_mut(&lead) {
                held.handoff = Some(Handoff {
                    marker,
                    since,
                    context,
                    brief: None,
                });
            }
            self.keep_earlier(lead);
        } else {
            // With nothing to carry the new session starts as it is when
            // the agent has no turns yet.
            if let Some(held) = self.held.get_mut(&lead) {
                held.unstarted = to.vendor == Vendor::Claude && since.is_none();
            }
            self.settle_marker(lead, &marker, ItemStatus::Completed);
        }
        self.save(lead);
        self.publish(lead);
        self.show_route(lead);
    }

    /// Whether the session `lead` left on `account` has too little room for
    /// what happened since, in front of a message that waits. It then
    /// starts a fresh one there, which gets the conversation as any other
    /// account's does.
    fn left_full(&self, lead: AgentId, account: AccountId) -> bool {
        let native = self.held.get(&lead).and_then(|held| {
            let there = |native: &&Native| native.account == account;
            held.natives.iter().find(there)
        });
        let (Some(native), Some(timeline)) = (native, self.timelines.get(&lead)) else {
            return false;
        };
        let items: Vec<TimelineItem> = timeline.items().map(Cow::into_owned).collect();
        if !handoff::carries(carried(&items, Some(&native.seen)).0) {
            return false;
        }
        let too_long = |item: &TimelineItem| match &item.body {
            ItemBody::UserMessage {
                text, attachments, ..
            } => {
                let kinds: Vec<_> = attachments.iter().map(|one| one.kind).collect();
                !native.has_room(text, &kinds)
            }
            _ => false,
        };
        !native.has_room("", &[]) || timeline.kept().filter(|item| is_queued(item)).any(too_long)
    }

    /// `action` with the conversation in front of its message, when it's
    /// the first the agent's new session gets, or none when it can't
    /// carry it, which fails the action.
    pub(super) fn handed(&mut self, lead: AgentId, mut action: Action) -> Option<Action> {
        match self.hand_off(lead, &mut action) {
            Ok(()) => Some(action),
            Err(reason) => {
                self.result(action.key(), refused(reason), Written::default());
                None
            }
        }
    }

    /// Puts the handoff in front of the message after a
    /// provider switch: as much of the conversation as fits
    /// what the new session's window leaves.
    fn hand_off(&mut self, lead: AgentId, action: &mut Action) -> Result<(), String> {
        let Action::Send {
            agent,
            text,
            attachments,
            ..
        } = action
        else {
            return Ok(());
        };
        if *agent != lead {
            return Ok(());
        }
        self.past_undo(lead);
        let Some(pending) = self.held.get(&lead).and_then(|held| held.handoff.clone()) else {
            if let Some(note) = self.take_rewind_note(lead) {
                *text = handoff::add(&note, text);
            }
            return Ok(());
        };
        let kinds: Vec<_> = attachments
            .iter()
            .map(|staged| staged.attachment.kind)
            .collect();
        let history = if let Some(brief) = pending.brief {
            // An agent that moved here starts from the summary the device
            // it left made, since its conversation stayed there.
            Some(brief).filter(|brief| {
                handoff::fits(brief, handoff::budget(text, &kinds, Usage::default()))
            })
        } else {
            let earlier = self
                .timelines
                .get(&lead)
                .map(|timeline| timeline.earlier())
                .unwrap_or_default();
            let (items, strategy) =
                carried(before(&earlier, &pending.marker), pending.since.as_ref());
            let budget = handoff::budget(text, &kinds, held_already(pending.context));
            handoff::deliver(lead, items, strategy, budget)
        };
        let history = history.ok_or_else(|| handoff::TOO_LITTLE.to_owned())?;
        *text = handoff::add(&history, text);
        if let Some(note) = self.take_rewind_note(lead) {
            *text = handoff::add(&note, text);
        }
        if let Some(held) = self.held.get_mut(&lead) {
            let handed = held.handoff.take();
            held.route.handing(handed);
        }
        self.settle_marker(lead, &pending.marker, ItemStatus::Completed);
        self.save(lead);
        Ok(())
    }

    /// Has the next message to `lead` take the conversation along again,
    /// after the one that did came back. Once the new session heard one of
    /// yours it has the conversation.
    pub(super) fn hand_again(&mut self, lead: AgentId) {
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        let Some(handed) = held.route.take_handed().filter(|_| held.handoff.is_none()) else {
            return;
        };
        let went = |item: &TimelineItem| {
            let user = matches!(item.body, ItemBody::UserMessage { .. });
            user && !matches!(item.status, ItemStatus::Pending | ItemStatus::Failed)
        };
        let heard = self.timelines.get(&lead).is_some_and(|timeline| {
            (timeline.items().rev())
                .take_while(|item| item.id != handed.marker)
                .any(|item| went(&item))
        });
        if heard {
            return;
        }
        // Its session may have a file by now, and the CLI starts none under
        // an ID that does.
        if handed.since.is_none() && held.vendor() == Vendor::Claude {
            held.vendor_session = Uuid::now_v7().to_string();
            held.agent.vendor_session_id = None;
        }
        let marker = handed.marker.clone();
        held.handoff = Some(handed);
        self.settle_marker(lead, &marker, ItemStatus::Pending);
        self.save(lead);
    }

    /// Ends the marker of a move with `status`.
    pub(super) fn settle_marker(&mut self, lead: AgentId, marker: &ItemId, status: ItemStatus) {
        let item = self
            .timelines
            .get(&lead)
            .and_then(|timeline| timeline.get(marker))
            .map(Cow::into_owned);
        if let Some(mut item) = item {
            item.status = status;
            item.completed_at = (status != ItemStatus::Pending).then(|| self.clock.wall());
            self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
        }
        self.keep_earlier(lead);
    }

    /// Stores the items from before the agent's moves, which no vendor's
    /// history has.
    pub(super) fn keep_earlier(&self, lead: AgentId) {
        let Some(timeline) = self.timelines.get(&lead) else {
            return;
        };
        if let Err(err) = self.db.put_earlier(lead, &timeline.earlier()) {
            warn!(%err, agent = %lead, "couldn't store the agent's earlier items");
        }
    }
}

/// The items of `earlier` before the marker of a move.
fn before<'a>(earlier: &'a [TimelineItem], marker: &ItemId) -> &'a [TimelineItem] {
    let at = earlier
        .iter()
        .position(|item| item.id == *marker)
        .unwrap_or(earlier.len());
    &earlier[..at]
}

/// What of `items` goes to a session that last saw `since`: what came
/// after it, or all of it to a session that saw none of it.
fn carried<'a>(
    items: &'a [TimelineItem],
    since: Option<&ItemId>,
) -> (&'a [TimelineItem], Strategy) {
    let after = since.and_then(|since| items.iter().position(|item| item.id == *since));
    match after {
        Some(at) => (&items[at + 1..], Strategy::Delta),
        None => (items, Strategy::Full),
    }
}
