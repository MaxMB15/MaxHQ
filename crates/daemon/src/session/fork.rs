// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! "Fork from here": a new agent that has another's conversation up to the
//! end of one of its turns. The vendor's CLI copies the conversation and
//! the copy is checked, so an agent never comes up with another one than
//! you asked for. The agent it came from isn't touched, and may be working,
//! asleep or running in a terminal.
//!
//! The new agent shows a copy of the other's timeline up to there, then a
//! line that says what it is. Those items are kept as the ones from before
//! a vendor move are, since no history has the line. It takes the account,
//! model, effort, mode and folder along, and nothing else: sub-agents,
//! queued messages, prompts, grants and tasks all belong to the agent they
//! were made for.

use maxhq_core::{names, rewind};
use maxhq_protocol::guest::{ForkEnd, SessionFork};
use maxhq_protocol::ids::{AgentId, IdempotencyKey};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Activity, Vendor};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::{Delivery, ItemBody, ItemId, ItemStatus, TimelineItem, TurnId};
use uuid::Uuid;

use super::held::{is_busy, Held, Pending, Server, StartInfo, Target};
use super::holders::HolderPlaces;
use super::idem::Outcome;
use super::places::source;
use super::reads::{read_history, Source};
use super::requests::clip_title;
use super::rewind::load_held;
use super::timeline::Stored;
use super::vendors::Vendors;
use super::worktrees::HeldWorktree;
use super::{refused, Input, Manager};
use crate::db::Db;
use crate::drive::{Action, Forked, FORK_RUNNING};

/// The refusal for a sub-agent.
const SUB_AGENT: &str = "A sub-agent can't be forked. Fork the agent that started it.";

/// The refusal for the dispatcher, which there's one of.
const DISPATCHER: &str = "The dispatcher can't be forked.";

/// The refusal for a turn the timeline doesn't have.
const NO_TURN: &str = "MaxHQ doesn't have that turn any more. Fork from a newer reply.";

/// The refusal for a Codex agent that hasn't run a turn there yet.
const NO_THREAD: &str = "This agent hasn't said anything on Codex yet, so there's nothing to \
                         fork.";

/// The refusal for an agent whose worktree went, or is being set up.
const NO_TREE: &str = "This agent's worktree isn't there right now. Send the agent a message, \
                       which makes it again, then fork.";

/// What a forked agent shows of the one it came from.
pub(super) struct Forking {
    from: AgentId,
    /// That agent's title.
    title: String,
    /// The worktree they share, when `maxd` made the one it runs in.
    worktree: Option<HeldWorktree>,
    /// Its items up to the turn.
    items: Vec<TimelineItem>,
}

/// A conversation that's ready to become a new agent.
pub(super) struct Ready {
    key: IdempotencyKey,
    vendor: Vendor,
    info: StartInfo,
    /// The Claude session of the copy, which is made by now. A Codex
    /// thread is copied by its app-server next.
    copy: Option<Uuid>,
    /// The thread to copy, for Codex.
    thread: String,
    turn: TurnId,
    forking: Forking,
}

/// Where the items of an agent come from.
pub(super) enum Items {
    /// The timeline of an agent MaxHQ holds.
    Held(Vec<Stored<'static>>),
    /// The history of a session in a terminal.
    Outside(Source),
    /// What a held agent left when you took it back: its timeline now, and
    /// the lines to go back through to get there, newest first.
    Left {
        now: Vec<Stored<'static>>,
        markers: Vec<ItemId>,
        db: Db,
    },
}

impl Manager {
    /// Forks `agent` after `turn`. Reading the timeline and copying a
    /// Claude session take a while, so they run off the loop.
    pub(super) fn fork_agent(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        turn: TurnId,
    ) -> Option<ActionOutcome> {
        if let Some(made) = self.forked_by(key) {
            return Some(made);
        }
        let (from, items) = match self.to_fork(agent) {
            Ok(found) => found,
            Err(outcome) => return Some(*outcome),
        };
        self.fork_from(key, agent, from, items, Some(turn))
    }

    /// The agent an earlier request under `key` made, for a resend after a
    /// restart.
    pub(super) fn forked_by(&self, key: IdempotencyKey) -> Option<ActionOutcome> {
        let made = self.held.values().find(|held| held.fork == Some(key))?;
        Some(ActionOutcome::Started {
            agent: made.agent.id,
        })
    }

    /// Makes a new agent from `from`, which holds a conversation of `agent`
    /// whose items are `items`: up to the end of `turn`, or all of it.
    pub(super) fn fork_from(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        from: Held,
        items: Items,
        turn: Option<TurnId>,
    ) -> Option<ActionOutcome> {
        if let Err(reason) = self.check_fork(agent, &from) {
            return Some(refused(reason));
        }
        crate::own_projects::note_used(&self.hub, &self.db, from.agent.workspace, None);
        let title = from.title.clone().unwrap_or(from.agent.title.clone());
        let model = from.model.clone().or_else(|| from.agent.model.clone());
        let effort = from
            .effort
            .clone()
            .or_else(|| self.model_effort(from.vendor(), from.account, model.as_deref()));
        let new_title = clip_title(&format!("Fork of {title}"));
        let info = StartInfo {
            account: from.account,
            config_dir: from.config_dir.clone(),
            cwd: from.cwd.clone(),
            workspace: from.agent.workspace,
            guest: from.guest,
            login: from.login,
            branch: from.branch.clone(),
            mode: from.mode,
            model,
            effort,
            title: new_title.clone(),
            asked_title: Some(new_title),
            origin: None,
            route: from.route.of_fork(),
        };
        // One whose sub-agents work on after its turn ended isn't: it waits
        // on them.
        let busy = is_busy(&from.agent.activity);
        let vendor = from.vendor();
        let copy = (vendor == Vendor::Claude).then(Uuid::now_v7);
        let session = copy.map(|copy| SessionFork {
            config_dir: from.config_dir.to_string_lossy().into_owned(),
            cwd: from.cwd.to_string_lossy().into_owned(),
            session: from.vendor_session.clone(),
            turn: turn.as_ref().map_or_else(String::new, |turn| {
                turn.0.strip_prefix("claude:").unwrap_or(&turn.0).to_owned()
            }),
            copy: copy.to_string(),
            busy,
            end: match turn {
                Some(_) => ForkEnd::After,
                None => ForkEnd::Whole,
            },
            look: false,
        });
        let mut ready = Ready {
            key,
            vendor,
            info,
            copy,
            thread: from.vendor_session,
            turn: turn.clone().unwrap_or_else(|| TurnId(String::new())),
            forking: Forking {
                from: agent,
                title,
                worktree: self.shared_worktree(agent),
                items: Vec::new(),
            },
        };
        let (vendors, places) = (self.vendors.clone(), self.places.clone());
        let bytes = self.limits.disk;
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = async {
                let reading = (vendors.clone(), places.clone());
                (ready.forking.items, ready.turn) = blocking(move || {
                    let (vendors, places) = reading;
                    let items = load(items, &*vendors, &*places, agent, bytes)?;
                    let Some(turn) = turn else {
                        let last = items.iter().rev().find_map(|item| item.turn.clone());
                        let items = items.into_iter().filter_map(ended).collect();
                        return Ok((items, last.ok_or(NO_TURN)?));
                    };
                    Ok((up_to(items, &turn, busy)?, turn))
                })
                .await?;
                if let Some(session) = session {
                    match ready.info.guest {
                        Some(workspace) => places.fork_session(workspace, session).await?,
                        None => blocking(move || vendors.claude_fork(&session)).await?,
                    }
                }
                Ok(ready)
            }
            .await
            .map(Box::new);
            let _ = tx.send(Input::Forked { key, result });
        });
        None
    }

    /// What MaxHQ holds, or would hold, for the agent to fork, and where
    /// its items are.
    fn to_fork(&self, agent: AgentId) -> Result<(Held, Items), Box<ActionOutcome>> {
        let refused = |reason: String| Box::new(refused(reason));
        if self.lead_of(agent) != agent {
            return Err(refused(SUB_AGENT.to_owned()));
        }
        if let Some(held) = self.held.get(&agent) {
            return Ok((held.clone(), Items::Held(self.stored_items(agent))));
        }
        let Some(Entity::Agent(found)) = self.hub.get(&EntityKey::Agent(agent)) else {
            return Err(Box::new(ActionOutcome::UnknownAgent));
        };
        if found.parent.is_some() {
            return Err(refused(SUB_AGENT.to_owned()));
        }
        let held = self.outside_start(found).map_err(refused)?;
        let source = source(&held);
        Ok((held, Items::Outside(source)))
    }

    /// Why the conversation `from` holds, one of `agent`'s, can't be copied
    /// now, if it can't.
    fn check_fork(&self, agent: AgentId, from: &Held) -> Result<(), String> {
        if !matches!(from.vendor(), Vendor::Claude | Vendor::Codex) {
            let name = match from.vendor() {
                Vendor::Acp => self.acp_agent(from.account).map(|agent| agent.name),
                _ => None,
            };
            let name = name.unwrap_or_else(|| from.vendor().name().to_owned());
            return Err(format!(
                "{name} can't copy a conversation, so its agents can't be forked yet."
            ));
        }
        if self.is_dispatcher(agent) {
            return Err(DISPATCHER.to_owned());
        }
        if from.vendor() == Vendor::Codex && from.vendor_session.is_empty() {
            return Err(NO_THREAD.to_owned());
        }
        if let Some(guest) = from.guest {
            self.check_container(guest)?;
        }
        // The vendor copies the conversation from that folder.
        if self.awaits_worktree(agent) || self.worktree_went(agent) {
            return Err(NO_TREE.to_owned());
        }
        // One whose sign-in is gone couldn't answer you.
        self.login_of(from)
            .and_then(|login| self.check_sign_in(&login, from.guest.is_some()))
    }

    /// Goes on with a fork once its items are read. A Claude agent exists
    /// now, asleep until you write to it. A Codex agent exists once its
    /// app-server has made and checked the copy.
    pub(super) fn forked(&mut self, key: IdempotencyKey, result: Result<Box<Ready>, String>) {
        let ready = match result {
            Ok(ready) => *ready,
            Err(reason) => {
                self.finish(key, Outcome::Action(refused(reason)));
                return;
            }
        };
        let Some(copy) = ready.copy else {
            self.fork_thread(ready);
            return;
        };
        let session = copy.to_string();
        let id = names::agent(ready.vendor, &session);
        let agent = self.placeholder(
            id,
            ready.vendor,
            &ready.info,
            Some(session.clone()),
            Activity::Idle,
        );
        let title = ready.info.asked_title.clone();
        let mut held = Held::new(agent, ready.info, session);
        held.title = title;
        held.released = true;
        self.held.insert(id, held);
        self.take_fork(id, key, ready.forking);
        self.save(id);
        self.publish(id);
        self.finish(key, Outcome::Action(ActionOutcome::Started { agent: id }));
    }

    /// Asks the account's app-server to copy a thread.
    fn fork_thread(&mut self, ready: Ready) {
        let Ready {
            key,
            info,
            thread,
            turn,
            forking,
            ..
        } = ready;
        let name = format!("start-{key}");
        let compact_at = self.device_settings().compact_at(Vendor::Codex);
        let place = self.place_in(
            info.workspace,
            info.guest,
            info.cwd.clone(),
            &name,
            false,
            compact_at,
        );
        let login = self.codex_login(info.account, info.config_dir.clone(), info.login);
        let server_key = super::held::ServerKey {
            account: info.account,
            workspace: info.guest,
        };
        self.servers
            .entry(server_key)
            .or_insert_with(|| Server::new(login));
        let action = Action::Fork {
            key,
            place,
            fork: Box::new(Forked {
                thread,
                turn: turn.0,
                mode: info.mode,
                model: info.model.clone(),
                effort: info.effort.clone(),
                title: info.title.clone(),
                agent: None,
            }),
        };
        self.forks.insert(key, forking);
        self.pending.insert(key, Pending::Start(Box::new(info)));
        self.work.push_back((Target::Codex(server_key), action));
    }

    /// Gives a new agent the items it was forked with and the line that
    /// says so, and keeps them.
    pub(super) fn take_fork(&mut self, id: AgentId, key: IdempotencyKey, fork: Forking) {
        let now = self.clock.wall();
        if let Some(held) = self.held.get_mut(&id) {
            held.fork = Some(key);
            held.worktree = fork.worktree;
        }
        self.keep_notify(id, self.notify_taken_along(fork.from));
        let mut items = fork.items;
        for item in &mut items {
            item.agent = id;
        }
        items.push(TimelineItem {
            id: ItemId(format!("maxhq-fork-{}", Uuid::now_v7())),
            agent: id,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: Some(now),
            completed_at: Some(now),
            body: ItemBody::Fork {
                from: fork.from,
                title: fork.title,
            },
        });
        let said = crate::search::lines(&items);
        self.timeline_mut(id).thaw(items);
        self.index_history(id, said);
        self.keep_earlier(id);
        self.reset_viewers(id);
    }
}

/// Runs `work` off the async threads.
pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|err| Err(format!("the copy stopped: {err}")))
}

/// Every item of an agent, oldest first.
pub(super) fn load(
    items: Items,
    vendors: &dyn Vendors,
    places: &dyn HolderPlaces,
    agent: AgentId,
    bytes: Option<u64>,
) -> Result<Vec<TimelineItem>, String> {
    match items {
        Items::Held(stored) => load_held(stored),
        Items::Outside(source) => read_history(vendors, places, &source, agent, bytes)
            .ok_or("MaxHQ can't find this agent's conversation")?
            .map_err(|err| format!("couldn't read this agent's conversation: {err}")),
        Items::Left { now, markers, db } => (markers.iter())
            .try_fold(load_held(now)?, |now, marker| {
                super::rewind::joined(&db, agent, now, marker)
            }),
    }
}

/// `items` up to the end of `turn`, as a fork shows them, or why there's no
/// fork after it. The agent is in the middle of its newest turn when it's
/// `busy`.
fn up_to(
    items: Vec<TimelineItem>,
    turn: &TurnId,
    busy: bool,
) -> Result<Vec<TimelineItem>, &'static str> {
    let of_turn = |item: &TimelineItem| item.turn.as_ref() == Some(turn);
    let start = items.iter().position(of_turn).ok_or(NO_TURN)?;
    let next = items[start..]
        .iter()
        .position(|item| !of_turn(item) && starts_turn(item))
        .map(|next| start + next);
    if next.is_none() && busy {
        return Err(FORK_RUNNING);
    }
    // A message queued during the turn stands before what the turn said
    // after it.
    Ok(items
        .into_iter()
        .enumerate()
        .filter(|(at, item)| next.is_none_or(|next| *at < next) || of_turn(item))
        .filter_map(|(_, item)| ended(item))
        .collect())
}

/// Whether an item is a message of yours that started a turn or is about
/// to.
fn starts_turn(item: &TimelineItem) -> bool {
    item.parent.is_none()
        && matches!(
            item.body,
            ItemBody::UserMessage {
                delivery: Delivery::Sent,
                ..
            }
        )
}

/// `item` as a fork shows it: nothing in it runs or waits, since what does
/// belongs to the other agent. None for what the fork leaves out.
fn ended(mut item: TimelineItem) -> Option<TimelineItem> {
    let open = rewind::is_open(&item);
    match &mut item.body {
        ItemBody::UserMessage { delivery, .. } if open || *delivery == Delivery::Queued => {
            return None
        }
        // Your own terminals stay with the other agent.
        ItemBody::UserRun { .. } | ItemBody::UserSession { .. } if open => return None,
        ItemBody::Subagent { subagent, .. } => *subagent = None,
        // What an agent left when you took it back stays its own.
        ItemBody::Rewind { undo, open, .. } => {
            *undo = false;
            *open = false;
        }
        _ => {}
    }
    Some(rewind::closed(item))
}
