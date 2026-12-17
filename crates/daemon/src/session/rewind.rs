// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Taking an agent back to just before one of your messages. This takes
//! back the conversation, and [`super::rewind_files`] the files you pick.
//! Commits and whatever else the agent did stay, and the answer to
//! `ReadRewind` names them first.
//!
//! The vendor's CLI copies its session up to there, the step a fork is
//! made with too. The first message of a session leaves nothing to copy,
//! so a new session starts, and one that can't be copied gets what fits of
//! the conversation in front of your next message, as a move to another
//! vendor does.
//!
//! The copy takes the old session's place under the same agent. The old one
//! stops and is kept as long as the agent, with every item that left the
//! timeline. Nothing changes until the copy is made and checked. Then one
//! write to the database puts all of it in place, so a stop of `maxd`
//! halfway leaves the old conversation or the new one. Until it's over,
//! what else needs the agent waits.
//!
//! Undo puts the old session and timeline back the same way, with the files
//! that went back before them, as long as no message went to the agent
//! since. After one, what it left opens as a new agent instead, so nothing
//! said since is lost. That leaves the files alone.

use std::borrow::Cow;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

use maxhq_core::rewind::{self, Edited, FilesNote, Point};
use maxhq_core::{fs_ext, skills};
use maxhq_protocol::guest::{ForkEnd, SessionFork};
use maxhq_protocol::ids::{AccountId, AgentId, IdempotencyKey, SessionId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Activity, ContextUsage, LoginKind, PermissionMode, Vendor};
use maxhq_protocol::processes::AgentWait;
use maxhq_protocol::rewind::{RewindPick, RewindPlan, RewindSession};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem, TurnId};
use serde::{Deserialize, Serialize};
use tracing::warn;
use uuid::Uuid;

use super::fork::{blocking, load, Items};
use super::held::{Handoff, Held, HoldRecord, Native, Target};
use super::idem::Outcome;
use super::rewind_files::{FilesGoing, Listed, Undone, Wrote};
use super::timeline::{Stored, Timeline};
use super::{refused, Input, Manager};
use crate::db::Db;
use crate::drive::{Action, Effects, Forked, Place, PlaceHost};
use crate::posix_path;
use crate::saves::FilesRow;

/// How many of the requests that took an agent back it remembers.
const KEEP_DONE: usize = 16;

/// The refusal for a sub-agent.
const SUB_AGENT: &str = "A sub-agent can't go back. Take back the agent that started it.";

/// The refusal for the dispatcher, whose plans ran already.
const DISPATCHER: &str = "The dispatcher can't go back to a message.";

/// The refusal for an agent MaxHQ only sees running in a terminal.
const OUTSIDE: &str = "This agent runs in a terminal, so MaxHQ can't take it back. Continue it in \
                       MaxHQ first.";

/// The refusal for an agent that leaves for another device.
const MOVING: &str = "This agent is moving to another device.";

/// The refusal for an agent with messages that still wait for it.
const QUEUED: &str = "A message still waits for this agent. Take it back or let it go first.";

/// The refusal for an agent in a turn.
const WORKING: &str = "This agent is working. Wait for its turn to end or stop it first.";

/// The refusal for an agent whose CLI hasn't ended since you stopped it.
const STOPPING: &str = "This agent is still stopping. Try again once it has.";

/// The refusal for an agent whose CLI is starting.
const STARTING: &str = "This agent is starting. Try again in a moment.";

/// The refusal for an agent something happened to while its conversation was
/// copied.
const CHANGED: &str = "Something new came in while MaxHQ took this agent back, so it left \
                       everything as it was. Try again.";

/// What a refusal adds once the files are back and the conversation isn't.
const FILES_BACK: &str = "The files are as they were before you went back, but the conversation \
                          isn't yet. Undo it again.";

/// The refusal for a line where the agent left no conversation.
const NOT_LEFT: &str = "This agent left no conversation there.";

/// The refusal when what an agent left can't be read.
const LOST: &str = "MaxHQ couldn't read what was here before. Its log says why.";

/// The refusal for an agent whose sub-agents work.
const SUBS_WORKING: &str = "A sub-agent of this agent is working. Wait for it or stop the agent \
                            first.";

/// The refusal for an agent that asked you something.
const ASKS: &str = "This agent waits for your answer. Answer it or stop the turn first.";

/// The refusal for an agent that waits for its usage limit.
const LIMITED: &str = "This agent carries on once its usage limit resets. Stop it first.";

/// The refusal for an agent whose worktree went, or is being set up.
const NO_TREE: &str = "This agent's worktree isn't there right now. Send the agent a message, \
                       which makes it again, then go back.";

/// What an agent keeps of the times you took it back to a message.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Rewinds {
    /// The conversations it left, oldest first. Each is kept as long as the
    /// agent, with its items in the database under its marker's ID.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub left: Vec<Left>,
    /// The newest requests that took it back, so a resend after a restart
    /// of `maxd` doesn't do it twice.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub done: Vec<IdempotencyKey>,
    /// What the agent still has to hear about the last time, which goes in
    /// front of its next message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

impl Rewinds {
    /// Whether you never took the agent back, so nothing is stored.
    pub fn is_empty(&self) -> bool {
        self.left.is_empty() && self.done.is_empty() && self.note.is_none()
    }

    /// The line where files went back with the conversation last, while you
    /// can still do something about them.
    pub(super) fn waiting(&self) -> Option<&ItemId> {
        let left = self.left.last().filter(|left| left.files && left.undo)?;
        Some(&left.marker)
    }

    /// When you last took the agent back, if you did.
    pub fn at(&self) -> Option<Timestamp> {
        self.left.last().map(|left| left.at)
    }

    /// Remembers a request that's done.
    pub(super) fn remember(&mut self, key: IdempotencyKey) {
        if self.done.contains(&key) {
            return;
        }
        if self.done.len() >= KEEP_DONE {
            self.done.remove(0);
        }
        self.done.push(key);
    }
}

/// A conversation an agent left when you took it back: the session that
/// holds it, and what the agent was then.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Left {
    /// The marker in the timeline where it went back, which names it.
    pub marker: ItemId,
    /// When it did.
    pub at: Timestamp,
    /// The vendor it ran on.
    pub vendor: Vendor,
    /// The account it ran under.
    pub account: AccountId,
    /// The account's config folder.
    pub config_dir: PathBuf,
    /// How the account signs in.
    pub login: LoginKind,
    /// The model it ran.
    pub model: Option<String>,
    /// The effort level it ran at.
    pub effort: Option<String>,
    /// Its Claude session UUID, Codex thread ID or ACP session ID.
    pub vendor_session: String,
    /// [`Held::epoch`] then.
    pub epoch: u32,
    /// [`Held::unstarted`] then.
    pub unstarted: bool,
    /// How full its context was.
    pub context: Option<ContextUsage>,
    /// The sessions it had left by moving to another vendor.
    pub natives: Vec<Native>,
    /// The conversation its next message would have carried.
    pub handoff: Option<Handoff>,
    /// Whether undoing still brings it back: no message went since.
    pub undo: bool,
    /// Whether files went back with it. The saves' table has which, under
    /// the marker.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub files: bool,
    /// The holder that ran it, while that stops.
    #[serde(skip)]
    pub holder: Option<SessionId>,
}

impl Left {
    /// The conversation `held` has now, which it leaves at `marker`.
    fn of(held: &Held, marker: ItemId, at: Timestamp) -> Self {
        Self {
            marker,
            at,
            vendor: held.vendor(),
            account: held.account,
            config_dir: held.config_dir.clone(),
            login: held.login,
            model: held.model.clone(),
            effort: held.effort.clone(),
            vendor_session: held.vendor_session.clone(),
            epoch: held.epoch,
            unstarted: held.unstarted,
            context: held.agent.context,
            natives: held.natives.clone(),
            handoff: held.handoff.clone(),
            undo: true,
            files: false,
            holder: held.session,
        }
    }
}

/// An agent on its way back to a message, with nothing changed yet.
pub(super) struct Going {
    agent: AgentId,
    /// The session it ran when you asked.
    from: String,
    /// The newest item on its timeline then.
    newest: Option<ItemId>,
    /// What it keeps of its session.
    session: RewindSession,
    /// The last turn it keeps, for Codex to copy up to.
    last: Option<TurnId>,
    /// The Claude session that's the copy, once it's made.
    copy: Option<String>,
    /// Its timeline from now on, the marker last.
    kept: Vec<TimelineItem>,
    /// The items that go.
    gone: Vec<TimelineItem>,
    /// How many commits it made in those.
    commits: u32,
    /// The files that go back with it, if you picked any.
    files: Option<FilesGoing>,
}

/// An agent whose last rewind is being undone, with nothing changed yet.
pub(super) struct Undoing {
    agent: AgentId,
    /// The session it ran when you asked.
    from: String,
    /// The newest item on its timeline then.
    newest: Option<ItemId>,
    /// The marker that goes.
    marker: ItemId,
    /// Its old timeline, with what came after the marker at the end.
    items: Vec<TimelineItem>,
    /// What came of its files, when those came back first.
    files: Option<Undone>,
}

/// What came back for a rewind from off the loop.
pub(super) enum Later {
    /// What going back would do was read, or why the agent can't.
    Read {
        key: IdempotencyKey,
        agent: AgentId,
        result: Result<(Box<RewindPlan>, Option<Listed>), String>,
    },
    /// The agent can go back now, and a Claude session was copied, or why
    /// it can't.
    Ready {
        key: IdempotencyKey,
        agent: AgentId,
        result: Result<Box<Going>, String>,
    },
    /// The files of an agent came back, or none can.
    FilesUndone {
        key: IdempotencyKey,
        agent: AgentId,
        result: Result<Undone, String>,
    },
    /// What an agent left was read, or why it can't have it back. `files`
    /// says whether its files are back already.
    Undo {
        key: IdempotencyKey,
        agent: AgentId,
        files: bool,
        result: Result<Box<Undoing>, String>,
    },
    /// The files went back, or a run of them broke off.
    Wrote {
        key: IdempotencyKey,
        agent: AgentId,
        marker: ItemId,
        result: Result<Wrote, String>,
    },
    /// The files that were left halfway can't go on, and why.
    Stayed {
        key: IdempotencyKey,
        agent: AgentId,
        reason: String,
    },
    /// How far files got that a stop of `maxd` left halfway.
    Stands {
        agent: AgentId,
        marker: ItemId,
        wrote: Wrote,
    },
}

impl Manager {
    /// Takes in what came back for a rewind.
    pub(super) fn rewind_later(&mut self, later: Later) {
        match later {
            Later::Read { key, agent, result } => {
                let outcome = match result {
                    Ok((plan, list)) => {
                        if let Some(list) = list {
                            self.keep_list(agent, list);
                        }
                        ActionOutcome::Rewind { plan }
                    }
                    Err(reason) => refused(reason),
                };
                self.finish(key, Outcome::Action(outcome));
            }
            Later::Ready { key, agent, result } => match result {
                Ok(going) if going.session == RewindSession::Copy && going.copy.is_none() => {
                    self.copy_thread(key, *going);
                }
                Ok(going) => {
                    let copy = going.copy.clone();
                    if let Some(outcome) = self.go_back(key, *going, copy) {
                        self.went_back(key, agent, outcome);
                    }
                }
                Err(reason) => self.went_back(key, agent, refused(reason)),
            },
            Later::FilesUndone { key, agent, result } => match result {
                Ok(files) => self.undo_conversation(key, agent, Some(files)),
                Err(reason) => {
                    self.went_back(key, agent, refused(reason));
                    // It may have broken off halfway.
                    self.look_at_files(agent);
                }
            },
            Later::Undo {
                key,
                agent,
                files,
                result,
            } => {
                let mut outcome = match result {
                    Ok(undoing) => self.take_up_again(key, *undoing),
                    Err(reason) => refused(reason),
                };
                if files && let ActionOutcome::Refused { reason } = &mut outcome {
                    *reason = format!("{reason} {FILES_BACK}");
                }
                let stays = matches!(outcome, ActionOutcome::Refused { .. });
                self.went_back(key, agent, outcome);
                if files && stays {
                    self.look_at_files(agent);
                }
            }
            Later::Wrote {
                key,
                agent,
                marker,
                result,
            } => self.files_wrote(key, agent, &marker, result),
            Later::Stayed { key, agent, reason } => {
                self.went_back(key, agent, refused(reason));
            }
            Later::Stands {
                agent,
                marker,
                wrote,
            } => self.files_stand(agent, &marker, wrote),
        }
    }

    /// Reads what taking `agent` back to just before the message that
    /// started `turn` would do, off the loop.
    pub(super) fn read_rewind(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        turn: TurnId,
    ) -> Option<ActionOutcome> {
        let held = match self.can_go_back(agent) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        let vendor = held.vendor();
        let guest = held.guest;
        let place = self.place(held);
        let look = SessionFork {
            look: true,
            ..session_before(held, &turn, Uuid::nil())
        };
        // Only a copy needs the folder and the container.
        let copies = self.check_copy(agent, held);
        let items = self.stored_items(agent);
        // A CLI that isn't running remembers no answer it would lose.
        let asks_again = self.session_of(held).is_some();
        let running = self.view(agent).and_then(|agent| agent.running);
        let running = running.filter(|running| running.count > 0);
        let own = held.own_process();
        let files = self.files_ask(agent, held, &turn);
        let landed = self.files_saved.landed(agent);
        let (vendors, places) = (self.vendors.clone(), self.places.clone());
        let bytes = self.limits.disk;
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = async {
                let reading = (vendors.clone(), places.clone());
                let (mut plan, gone, place) = blocking(move || {
                    let (vendors, places) = reading;
                    let mut items = load(Items::Held(items), &*vendors, &*places, agent, bytes)?;
                    let point = rewind::point(&items, &turn, can_copy(vendor))?;
                    let plan = plan(&items, &point, &place);
                    Ok((plan, items.split_off(point.at), place))
                })
                .await?;
                if plan.session == RewindSession::Copy {
                    copies?;
                    if vendor == Vendor::Claude {
                        match guest {
                            Some(workspace) => places.fork_session(workspace, look).await?,
                            None => blocking(move || vendors.claude_fork(&look)).await?,
                        }
                    }
                }
                plan.asks_again = asks_again && plan.session == RewindSession::Copy;
                plan.stays.running_stops = own && running.is_some();
                plan.stays.running = running;
                let mut files = files.read(landed, gone, place).await;
                files.narrow(&mut plan.stays);
                plan.files = Some(files.files);
                Ok((Box::new(plan), files.listed))
            }
            .await;
            let _ = tx.send(Input::Rewind(Box::new(Later::Read { key, agent, result })));
        });
        None
    }

    /// Takes `agent` back to just before the message that started `turn`.
    /// Reading its timeline and copying a Claude session take a while, so
    /// they run off the loop, and what else needs the agent waits. The files
    /// you picked are saved and looked at there too, so a refusal comes
    /// before anything changed.
    pub(super) fn rewind_agent(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        turn: TurnId,
        files: Option<RewindPick>,
    ) -> Option<ActionOutcome> {
        // A resend after a restart finds that it went back already.
        if let Some(done) = self.went_back_already(key, agent) {
            return Some(done);
        }
        // Nothing is taken for an agent that can't go anywhere.
        if let Err(outcome) = self.can_go_back(agent) {
            return Some(*outcome);
        }
        let files = match files.map(|pick| self.files_picked(agent, &turn, &pick)) {
            None => None,
            Some(Ok(picked)) => Some(picked),
            Some(Err(reason)) => return Some(refused(reason)),
        };
        let held = match self.can_go_back(agent) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        let vendor = held.vendor();
        let guest = held.guest;
        let from = held.vendor_session.clone();
        let place = self.place(held);
        let copies = self.check_copy(agent, held);
        let fork = session_before(held, &turn, Uuid::now_v7());
        let newest = self.timelines.get(&agent).and_then(Timeline::last_id);
        let items = self.stored_items(agent);
        let at = self.clock.wall();
        let (vendors, places) = (self.vendors.clone(), self.places.clone());
        let bytes = self.limits.disk;
        let tx = self.tx.clone();
        self.loading.hold(agent);
        tokio::spawn(async move {
            let result = async {
                let reading = (vendors.clone(), places.clone());
                let mut going = blocking(move || {
                    let (vendors, places) = reading;
                    let items = load(Items::Held(items), &*vendors, &*places, agent, bytes)?;
                    let point = rewind::point(&items, &turn, can_copy(vendor))?;
                    let plan = plan(&items, &point, &place);
                    let (mut kept, gone) = rewind::split(items, &point);
                    kept.push(marker(agent, &plan, at));
                    Ok(Going {
                        agent,
                        from,
                        newest,
                        session: point.session,
                        last: point.last,
                        copy: None,
                        kept,
                        gone,
                        commits: plan.stays.commits.count,
                        files: None,
                    })
                })
                .await?;
                if let Some(files) = files {
                    let at = going.kept.last().map(|item| item.id.clone());
                    let commits = going.commits;
                    let ready = move || files.ready(&at.ok_or(CHANGED)?, commits);
                    going.files = Some(blocking(ready).await?);
                }
                if going.session == RewindSession::Copy {
                    copies?;
                    if vendor == Vendor::Claude {
                        going.copy = Some(fork.copy.clone());
                        match guest {
                            Some(workspace) => places.fork_session(workspace, fork).await?,
                            None => blocking(move || vendors.claude_fork(&fork)).await?,
                        }
                    }
                }
                Ok(Box::new(going))
            }
            .await;
            let _ = tx.send(Input::Rewind(Box::new(Later::Ready { key, agent, result })));
        });
        None
    }

    /// Asks the account's app-server to copy the thread of an agent that
    /// goes back. Its driver moves the agent to the copy once that's made
    /// and checked.
    fn copy_thread(&mut self, key: IdempotencyKey, going: Going) {
        let agent = going.agent;
        let (Some(held), Some(shown)) = (self.held.get(&agent), self.view(agent)) else {
            return self.went_back(key, agent, ActionOutcome::UnknownAgent);
        };
        let fork = Forked {
            thread: held.vendor_session.clone(),
            turn: going.last.clone().unwrap_or(TurnId(String::new())).0,
            mode: held.mode,
            model: held.model.clone(),
            effort: held.effort.clone(),
            title: shown.title,
            agent: Some(agent),
        };
        let action = Action::Fork {
            key,
            place: self.place(held),
            fork: Box::new(fork),
        };
        let server = held.server_key();
        self.rewinding.insert(key, going);
        self.work.push_back((Target::Codex(server), action));
    }

    /// Has each agent whose thread Codex copied go back, before the rest of
    /// what its driver says refers to it.
    pub(super) fn rewinds_copied(&mut self, fx: &mut Effects) {
        if self.rewinding.is_empty() {
            return;
        }
        let mut copied = Vec::new();
        fx.results.retain(|(key, outcome)| {
            let ours = matches!(outcome, ActionOutcome::Started { .. });
            let Some(going) = ours.then(|| self.rewinding.remove(key)).flatten() else {
                return true;
            };
            copied.push((*key, outcome.clone(), going));
            false
        });
        for (key, started, going) in copied {
            let agent = going.agent;
            let thread = (fx.agents.iter())
                .find(|found| found.id == agent)
                .and_then(|found| found.vendor_session_id.clone());
            let outcome = match &thread {
                Some(_) => self.go_back(key, going, thread.clone()),
                None => Some(refused("Codex copied the conversation without an ID.")),
            };
            let back = matches!(outcome, None | Some(ActionOutcome::Done));
            if !back && let Some(held) = self.held.get_mut(&agent) {
                // The driver moved on to the copy, so the next action loads
                // the agent's own thread again.
                held.adopt = true;
                held.left = thread;
                self.save(agent);
            }
            self.codex_loaded(key, &started, back);
            self.routed.remove(&key);
            if let Some(outcome) = outcome {
                self.went_back(key, agent, outcome);
            }
        }
    }

    /// Lets an agent go on as it was when Codex couldn't copy its thread.
    pub(super) fn rewind_failed(&mut self, key: IdempotencyKey) {
        if let Some(going) = self.rewinding.remove(&key) {
            self.files_over(going.agent);
            self.let_go_on(going.agent);
        }
    }

    /// The answer to a request that's done already, as when it's sent again
    /// after a restart.
    pub(super) fn went_back_already(
        &self,
        key: IdempotencyKey,
        agent: AgentId,
    ) -> Option<ActionOutcome> {
        let rewinds = &self.held.get(&agent)?.rewinds;
        if !rewinds.done.contains(&key) {
            return None;
        }
        let files = (rewinds.left.last())
            .filter(|_| rewinds.done.last() == Some(&key))
            .and_then(|left| self.rewound_files(agent, &left.marker));
        Some(
            files.map_or(ActionOutcome::Done, |files| ActionOutcome::WentBack {
                files: Box::new(files),
            }),
        )
    }

    /// Answers the request that took an agent back, or couldn't, and
    /// carries on with what waited for it.
    pub(super) fn went_back(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        outcome: ActionOutcome,
    ) {
        self.files_over(agent);
        self.let_go_on(agent);
        self.finish(key, Outcome::Action(outcome));
    }

    /// Puts the conversation up to the message in place of the one the agent
    /// has, with `copy` as its session when its CLI made one. The database
    /// takes all of it at once, before anything here changes. With files to
    /// change there's no outcome yet: that comes once they have.
    fn go_back(
        &mut self,
        key: IdempotencyKey,
        mut going: Going,
        copy: Option<String>,
    ) -> Option<ActionOutcome> {
        let lead = going.agent;
        let held = match self.can_go_back(lead) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        let newest = self.timelines.get(&lead).and_then(Timeline::last_id);
        let Some(marker) = going.kept.last().map(|item| item.id.clone()) else {
            return Some(refused(CHANGED));
        };
        if held.vendor_session != going.from || newest != going.newest {
            return Some(refused(CHANGED));
        }
        let now = self.clock.wall();
        let files = going.files.take();
        let shown = going.kept.last_mut().and_then(|item| match &mut item.body {
            ItemBody::Rewind {
                files: at, stays, ..
            } => {
                let shown = files.as_ref()?.show(stays);
                *at = Some(Box::new(shown.clone()));
                Some(shown)
            }
            _ => None,
        });
        let mut next = held.clone();
        let left = Left {
            files: files.as_ref().is_some_and(FilesGoing::runs),
            ..Left::of(held, marker.clone(), now)
        };
        next.rewinds.left.push(left);
        next.rewinds.remember(key);
        let note = files.as_ref().map_or(&FilesNote::Stay, FilesGoing::note);
        next.rewinds.note = Some(rewind::note(going.commits, note));
        go_on_from(&mut next, &going, &marker, copy);
        let row = match files.as_ref().and_then(|files| files.back.as_ref()) {
            Some(back) => FilesRow::New(now, back),
            None => FilesRow::Stays,
        };
        let left = (&marker, Some(&going.gone[..]), row);
        let outcome = self.swap_conversation(lead, next, going.kept, left);
        match (outcome, files, shown) {
            (ActionOutcome::Done, Some(files), _) if files.runs() => {
                self.write_files(key, lead, marker, files);
                None
            }
            (ActionOutcome::Done, Some(_), Some(shown)) => Some(ActionOutcome::WentBack {
                files: Box::new(shown),
            }),
            (outcome, ..) => Some(outcome),
        }
    }

    /// Undoes the last time you took `agent` back, while no message went to
    /// it since: it has its old session and timeline again. With `files`,
    /// those that went back come along, and first.
    pub(super) fn undo_rewind(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        files: bool,
    ) -> Option<ActionOutcome> {
        if (self.held.get(&agent)).is_some_and(|held| held.rewinds.done.contains(&key)) {
            return Some(ActionOutcome::Done);
        }
        let held = match self.can_go_back(agent) {
            Ok(held) => held,
            Err(outcome) => return Some(*outcome),
        };
        match held.rewinds.left.last() {
            Some(left) if left.undo => {}
            Some(_) => return Some(refused(rewind::WROTE_SINCE)),
            None => return Some(refused(rewind::NOTHING_TO_UNDO)),
        }
        let undo = match files.then(|| self.files_to_undo(agent)) {
            Some(Err(reason)) => return Some(refused(reason)),
            Some(Ok(undo)) => undo,
            None => None,
        };
        self.loading.hold(agent);
        let Some(undo) = undo else {
            self.undo_conversation(key, agent, None);
            return None;
        };
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = blocking(move || undo.run()).await;
            let undone = Later::FilesUndone { key, agent, result };
            let _ = tx.send(Input::Rewind(Box::new(undone)));
        });
        None
    }

    /// Reads the conversation that `agent` left, off the loop, to give it
    /// back. `files` came back before it.
    fn undo_conversation(&mut self, key: IdempotencyKey, agent: AgentId, files: Option<Undone>) {
        let left = self.held.get(&agent).and_then(|held| {
            let left = held.rewinds.left.last()?;
            Some((left.marker.clone(), held.vendor_session.clone()))
        });
        let Some((marker, from)) = left else {
            return self.went_back(key, agent, refused(rewind::NOTHING_TO_UNDO));
        };
        let newest = self.timelines.get(&agent).and_then(Timeline::last_id);
        let items = self.stored_items(agent);
        let db = self.db.clone();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let came = files.is_some();
            let result = blocking(move || {
                let now = load_held(items)?;
                let after = rewind::since(&now, &marker)?;
                let mut items = joined(&db, agent, now, &marker)?;
                items.extend(after);
                Ok(Box::new(Undoing {
                    agent,
                    from,
                    newest,
                    marker,
                    items,
                    files,
                }))
            })
            .await;
            let undo = Later::Undo {
                key,
                agent,
                files: came,
                result,
            };
            let _ = tx.send(Input::Rewind(Box::new(undo)));
        });
    }

    /// Gives an agent the conversation it left back, in one step as
    /// [`Manager::go_back`] takes it away.
    fn take_up_again(&mut self, key: IdempotencyKey, undoing: Undoing) -> ActionOutcome {
        let lead = undoing.agent;
        let held = match self.can_go_back(lead) {
            Ok(held) => held,
            Err(outcome) => return *outcome,
        };
        let newest = self.timelines.get(&lead).and_then(Timeline::last_id);
        let mut next = held.clone();
        let left = (next.rewinds.left.pop()).filter(|left| left.marker == undoing.marker);
        let Some(left) = left else {
            return refused(CHANGED);
        };
        if held.vendor_session != undoing.from || newest != undoing.newest {
            return refused(CHANGED);
        }
        next.rewinds.remember(key);
        let files = undoing.files;
        next.rewinds.note = files.as_ref().and_then(|undone| undone.note.clone());
        // While the old CLI still stops it counts as one let go for being
        // idle, and starts again once it has for what comes meanwhile.
        let stopping = left.holder.filter(|session| {
            (self.holds.get(session))
                .is_some_and(|hold| hold.record.agent.is_none() && hold.stranded.is_none())
        });
        take_back(&mut next, left, stopping);
        let row = match files {
            Some(_) => FilesRow::Goes,
            None => FilesRow::Stays,
        };
        let left = (&undoing.marker, None, row);
        match (
            self.swap_conversation(lead, next, undoing.items, left),
            files,
        ) {
            (ActionOutcome::Done, Some(undone)) => ActionOutcome::WentBack {
                files: Box::new(undone.files),
            },
            (outcome, _) => outcome,
        }
    }

    /// Opens what `agent` left at `marker` when you took it back, as a new
    /// agent, as a fork makes one.
    pub(super) fn open_rewound(
        &mut self,
        key: IdempotencyKey,
        agent: AgentId,
        marker: &ItemId,
    ) -> Option<ActionOutcome> {
        if let Some(made) = self.forked_by(key) {
            return Some(made);
        }
        let Some(held) = self.held.get(&agent) else {
            return Some(ActionOutcome::UnknownAgent);
        };
        let left = &held.rewinds.left;
        let Some(at) = left.iter().position(|left| left.marker == *marker) else {
            return Some(refused(NOT_LEFT));
        };
        // Each later one went from the timeline this one was cut from.
        let markers: Vec<ItemId> = (left[at..].iter().rev())
            .map(|left| left.marker.clone())
            .collect();
        let mut from = held.clone();
        let left = left[at].clone();
        if left.account != held.account {
            // It moved to another vendor since, whose models aren't these.
            from.model.clone_from(&left.model);
            from.effort.clone_from(&left.effort);
            from.agent.model.clone_from(&left.model);
            if left.vendor == Vendor::Codex && from.mode == PermissionMode::Plan {
                from.mode = PermissionMode::Ask;
            }
        }
        take_back(&mut from, left, None);
        let items = Items::Left {
            now: self.stored_items(agent),
            markers,
            db: self.db.clone(),
        };
        self.fork_from(key, agent, from, items, None)
    }

    /// Ends the undo of the last time you took an agent back, as a message
    /// goes to it or its session is left behind. What it left can be opened
    /// as a new agent from then on, when its CLI copies sessions.
    pub(super) fn past_undo(&mut self, lead: AgentId) {
        let Some(left) = (self.held.get_mut(&lead))
            .and_then(|held| held.rewinds.left.last_mut())
            .filter(|left| left.undo)
        else {
            return;
        };
        left.undo = false;
        let (marker, opens) = (left.marker.clone(), can_copy(left.vendor));
        self.save(lead);
        let item = (self.timelines.get(&lead))
            .and_then(|timeline| timeline.get(&marker))
            .map(Cow::into_owned);
        if let Some(mut item) = item {
            if let ItemBody::Rewind { undo, open, .. } = &mut item.body {
                *undo = false;
                *open = opens;
            }
            self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
            self.keep_earlier(lead);
        }
    }

    /// Has an agent go on as `next`, with `items` as its timeline. `left`
    /// are the items of the conversation it leaves at a line of its
    /// timeline, or none for one it takes up again, with what becomes of the
    /// row of files there. The database takes all of it at once, before
    /// anything here changes. Its old CLI stops and no longer speaks for it.
    fn swap_conversation(
        &mut self,
        lead: AgentId,
        next: Held,
        items: Vec<TimelineItem>,
        (marker, left, files): (&ItemId, Option<&[TimelineItem]>, FilesRow<'_>),
    ) -> ActionOutcome {
        let named = |session: Option<SessionId>, agent: Option<AgentId>| {
            let mut record = self.holds.get(&session?)?.record.clone();
            record.agent = agent;
            Some((session?, record))
        };
        let leaves = self.held.get(&lead).and_then(|held| held.session);
        let holders: Vec<(SessionId, HoldRecord)> = named(leaves, None)
            .into_iter()
            .chain(named(next.session, Some(lead)))
            .collect();
        let left = (&marker.0[..], left, &files);
        let stored = (self.db).swap_conversation(lead, &next, &items, left, &holders);
        if let Err(err) = stored {
            warn!(%err, agent = %lead, "couldn't store the agent's other conversation");
            return refused(format!(
                "MaxHQ couldn't store the change, so it left everything as it was: {err}"
            ));
        }
        if let Some(hold) = next
            .session
            .and_then(|session| self.holds.get_mut(&session))
        {
            hold.record.agent = Some(lead);
        }
        let Some(old) = self.held.insert(lead, next) else {
            return ActionOutcome::UnknownAgent;
        };
        if let Some(session) = old.session {
            if let Some(hold) = self.holds.get_mut(&session) {
                // It ends as an idle one does, not as a crash.
                hold.release = true;
            }
            self.leave_holder(session);
        }
        // Its sub-agents were the old session's.
        for sub in self.subs_of(lead) {
            self.gone(sub);
        }
        if let Some(notice) = old.notice {
            self.close_attention(notice);
        }
        self.limit_waits.remove(&lead);
        self.idle_ends.remove(&lead);
        self.trust_restarts.remove(&lead);
        self.trust_fresh.remove(&lead);
        self.skill_restarts.remove(&lead);
        // A new run asks again before it uses notes from a container.
        self.agent_tools.notes.remove(&lead);
        self.drop_flag(lead);
        let said = crate::search::lines(&items);
        self.timeline_mut(lead).recast(items);
        self.index_history(lead, said);
        self.reset_viewers(lead);
        self.seal_gone_cards(lead);
        self.save(lead);
        self.publish(lead);
        ActionOutcome::Done
    }

    /// What an agent still has to hear since you took it back, for its next
    /// message.
    pub(super) fn take_rewind_note(&mut self, lead: AgentId) -> Option<String> {
        let note = self.held.get_mut(&lead)?.rewinds.note.take()?;
        self.save(lead);
        Some(note)
    }

    /// The agent to take back, or why it can't go anywhere now.
    pub(super) fn can_go_back(&self, agent: AgentId) -> Result<&Held, Box<ActionOutcome>> {
        let refused = |reason: &str| Box::new(refused(reason));
        if self.lead_of(agent) != agent {
            return Err(refused(SUB_AGENT));
        }
        let Some(held) = self.held.get(&agent) else {
            return Err(match self.hub.get(&EntityKey::Agent(agent)) {
                Some(Entity::Agent(found)) if found.parent.is_some() => refused(SUB_AGENT),
                Some(_) => refused(OUTSIDE),
                None => Box::new(ActionOutcome::UnknownAgent),
            });
        };
        if self.is_dispatcher(agent) {
            return Err(refused(DISPATCHER));
        }
        if self.has_left(agent) {
            return Err(refused(MOVING));
        }
        if self.has_queued(agent) {
            return Err(refused(QUEUED));
        }
        let doing = self.view(agent).map(|agent| agent.activity);
        let reason = match doing {
            Some(Activity::BusyInSubagents) => Some(SUBS_WORKING.to_owned()),
            Some(Activity::NeedsInput { .. }) => Some(ASKS.to_owned()),
            Some(Activity::WaitingForLimitReset { .. }) => Some(LIMITED.to_owned()),
            Some(Activity::Waiting { on }) => Some(waits(&on)),
            Some(Activity::Starting) => Some(STARTING.to_owned()),
            // What its CLI last said it did ended when you stopped it.
            Some(Activity::Paused { .. }) => self.is_stopping(agent).then(|| STOPPING.to_owned()),
            // A message on its way counts too.
            _ => self.turn_runs(agent).then(|| WORKING.to_owned()),
        };
        match reason {
            Some(reason) => Err(refused(&reason)),
            None => Ok(held),
        }
    }

    /// Whether the agent's CLI can copy its session now: from its folder,
    /// and in its container when it runs in one.
    fn check_copy(&self, agent: AgentId, held: &Held) -> Result<(), String> {
        if self.awaits_worktree(agent) || self.worktree_went(agent) {
            return Err(NO_TREE.to_owned());
        }
        match held.guest {
            Some(guest) => self.check_container(guest),
            None => Ok(()),
        }
    }

    /// Every item of an agent's timeline, to read off the loop.
    pub(super) fn stored_items(&self, agent: AgentId) -> Vec<Stored<'static>> {
        (self.timelines.get(&agent).into_iter())
            .flat_map(|timeline| timeline.stored())
            .map(Stored::into_owned)
            .collect()
    }
}

/// Whether the vendor's CLI copies a session up to a turn.
fn can_copy(vendor: Vendor) -> bool {
    matches!(vendor, Vendor::Claude | Vendor::Codex)
}

/// Why an agent that waits on `on` can't go back.
fn waits(on: &AgentWait) -> String {
    match on {
        AgentWait::Agents { .. } => "This agent waits on agents it started. Wait for them or stop \
                                     it first."
            .to_owned(),
        AgentWait::Task { name } => {
            format!("This agent waits on {name}, which wakes it. Stop that first.")
        }
        AgentWait::Wakeup { .. } => {
            "This agent wakes by itself in a while. Stop it first.".to_owned()
        }
    }
}

/// The copy of a Claude agent's session up to just before `turn`.
fn session_before(held: &Held, turn: &TurnId, copy: Uuid) -> SessionFork {
    SessionFork {
        config_dir: held.config_dir.to_string_lossy().into_owned(),
        cwd: held.cwd.to_string_lossy().into_owned(),
        session: held.vendor_session.clone(),
        turn: turn.0.strip_prefix("claude:").unwrap_or(&turn.0).to_owned(),
        copy: copy.to_string(),
        busy: false,
        end: ForkEnd::Before,
        look: false,
    }
}

/// Readies what MaxHQ holds for the agent to go on from before the message,
/// with `copy` as its session, or a new one that its next message starts.
fn go_on_from(held: &mut Held, going: &Going, marker: &ItemId, copy: Option<String>) {
    let old = std::mem::take(&mut held.vendor_session);
    held.left = Some(old).filter(|old| !old.is_empty());
    held.start_anew();
    held.session = None;
    held.paused = None;
    held.notice = None;
    held.released = true;
    held.cut_at_limit = false;
    held.limit_resets_at = None;
    held.unstarted = false;
    held.queued = Vec::new();
    // A session from before a move that saw more than the agent now has
    // can't be taken up again.
    let kept: HashSet<&ItemId> = going.kept.iter().map(|item| &item.id).collect();
    held.natives.retain(|native| kept.contains(&native.seen));
    held.handoff = (going.session == RewindSession::Summary).then(|| Handoff {
        marker: marker.clone(),
        since: None,
        context: None,
        brief: None,
    });
    match (held.vendor(), copy) {
        (vendor, Some(copy)) => {
            held.vendor_session = copy;
            if vendor == Vendor::Codex {
                // The app-server that made the copy has it loaded.
                held.adopt = false;
                held.released = false;
            }
        }
        // A Claude session is named before it starts.
        (Vendor::Claude, None) => {
            held.vendor_session = Uuid::now_v7().to_string();
            held.unstarted = true;
        }
        // A thread is started for the agent once its next message goes.
        (Vendor::Codex, None) => held.adopt = true,
        // An ACP CLI names the session it makes.
        (_, None) => held.epoch += 1,
    }
}

/// The line in the timeline where the agent went back, which carries on
/// from what's above it.
fn marker(agent: AgentId, plan: &RewindPlan, at: Timestamp) -> TimelineItem {
    // A new session waits for your next message to bring it the rest.
    let waits = plan.session == RewindSession::Summary;
    TimelineItem {
        id: ItemId(format!("{}{}", rewind::MARKER, Uuid::now_v7())),
        agent,
        turn: None,
        parent: None,
        ordinal: 0,
        status: if waits {
            ItemStatus::Pending
        } else {
            ItemStatus::Completed
        },
        started_at: Some(at),
        completed_at: (!waits).then_some(at),
        body: ItemBody::Rewind {
            replies: plan.replies,
            messages: plan.messages.saturating_add(1),
            session: plan.session,
            stays: plan.stays.counts(),
            files: None,
            undo: true,
            open: false,
        },
    }
}

/// Has what MaxHQ holds for an agent take up the conversation it `left`.
/// `stopping` is the holder that ran it, while that stops.
fn take_back(held: &mut Held, left: Left, stopping: Option<SessionId>) {
    let copy = std::mem::take(&mut held.vendor_session);
    held.left = Some(copy).filter(|copy| !copy.is_empty());
    held.start_anew();
    held.paused = None;
    held.notice = None;
    held.released = stopping.is_none();
    held.session = stopping;
    held.agent.vendor = left.vendor;
    held.agent.context = left.context;
    held.account = left.account;
    held.config_dir = left.config_dir;
    held.login = left.login;
    held.vendor_session = left.vendor_session;
    held.epoch = left.epoch;
    held.unstarted = left.unstarted;
    held.natives = left.natives;
    held.handoff = left.handoff;
    // Its thread is loaded again for its next message.
    held.adopt = left.vendor == Vendor::Codex;
}

/// The conversation an agent left at `marker`, whole, from `now`, its
/// timeline since. Your own commands in it show as they ended.
pub(super) fn joined(
    db: &Db,
    agent: AgentId,
    now: Vec<TimelineItem>,
    marker: &ItemId,
) -> Result<Vec<TimelineItem>, String> {
    let mut gone: Vec<TimelineItem> = db.left_conversation(agent, &marker.0).ok_or(LOST)?;
    for item in &mut gone {
        if matches!(
            item.body,
            ItemBody::UserRun { .. } | ItemBody::UserSession { .. }
        ) && let Some(row) = db.user_run::<TimelineItem>(agent, &item.id.0)
        {
            *item = row.record;
        }
    }
    Ok(rewind::joined(now, marker, gone))
}

/// Every item of a held agent's timeline, read back from disk.
pub(super) fn load_held(items: Vec<Stored<'static>>) -> Result<Vec<TimelineItem>, String> {
    (items.into_iter().map(Stored::load))
        .collect::<Result<_, _>>()
        .map_err(|err| format!("couldn't read this agent's conversation: {err}"))
}

/// What going back to `point` does, but for what still runs.
fn plan(items: &[TimelineItem], point: &Point, place: &Place) -> RewindPlan {
    let gone = &items[point.at..];
    let (replies, messages) = rewind::counts(gone);
    let edited = edited(place);
    let (text, refs, attachments) = match &items[point.message].body {
        ItemBody::UserMessage {
            text,
            refs,
            attachments,
            ..
        } => (text.clone(), refs.clone(), attachments.clone()),
        _ => Default::default(),
    };
    RewindPlan {
        text,
        refs,
        attachments,
        replies,
        // The message itself goes back to the composer.
        messages: messages.saturating_sub(1),
        session: point.session,
        asks_again: false,
        stays: rewind::stays(gone, edited),
        files: None,
    }
}

/// Tells where a file is by the path an edit names, without looking at the
/// disk for the file: in the folder of the agent that runs at `place`, or
/// elsewhere. A container's paths are its own.
pub(super) fn edited(place: &Place) -> impl Fn(&str) -> Edited {
    let cwd = place.cwd.clone();
    let guest = matches!(place.host, PlaceHost::Guest { .. });
    // A CLI can name the folder by its real path, as macOS's /tmp has.
    let real = (!guest).then(|| fs_ext::canonicalize(&cwd).ok()).flatten();
    move |path| {
        if guest {
            return edited_in_guest(&cwd, path);
        }
        let full = skills::normalize(&cwd.join(path));
        let below = [Some(&cwd), real.as_ref()]
            .into_iter()
            .flatten()
            .find_map(|root| full.strip_prefix(root).ok());
        match below {
            Some(below) => Edited::Inside(below.display().to_string()),
            None => Edited::Outside(full.display().to_string()),
        }
    }
}

/// [`edited`] for a path in a container.
fn edited_in_guest(cwd: &Path, path: &str) -> Edited {
    let cwd = cwd.to_string_lossy();
    let full = posix_path::join(&cwd, path);
    match posix_path::below(&full, &cwd) {
        Some(below) if !posix_path::climbs(&full) => Edited::Inside(below.join("/")),
        _ => Edited::Outside(full),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_containers_files_are_judged_by_its_own_paths() {
        let cwd = PathBuf::from("/home/agent/work");
        let place = |path: &str| edited_in_guest(&cwd, path);
        assert_eq!(place("src/a.rs"), Edited::Inside("src/a.rs".into()));
        assert_eq!(
            place("/home/agent/work/./src/a.rs"),
            Edited::Inside("src/a.rs".into())
        );
        for path in [
            "/etc/hosts",
            "/home/agent/workshop/a",
            "/home/agent/work/../a",
        ] {
            assert_eq!(place(path), Edited::Outside(path.into()));
        }
    }
}
