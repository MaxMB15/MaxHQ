// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Moving an agent to another device. The device that runs the MaxHQ app
//! runs each move, since it keeps the tasks and every other device takes
//! its requests: it checks the device the agent goes to, has the device
//! the agent leaves stop it and sum up its conversation, has the other
//! start a new agent from that summary, then has the first mark the old
//! agent moved and points the tasks at the new one. A move that fails
//! after the stop leaves the old agent stopped, so a message resumes it,
//! and unmarked. An agent's move of itself runs the same steps, as
//! `move_self` says. The work in its folder goes along before the new agent
//! starts, as `move_work` says.

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use maxhq_core::agents::{arrival_mode, runnable, task_permission};
use maxhq_core::handoff::{self, Usage};
use maxhq_core::tools::agents::MAX_LIST;
use maxhq_core::{inbox, moving, names};
use maxhq_protocol::agents::{
    Actor, AgentAt, AgentMoveStep, Arrival, Departure, MoveCheck, MoveRight, MoveTo, Moved,
    OwnMove, Permission, ToolAnswer,
};
use maxhq_protocol::ids::{
    AgentId, DeviceId, IdempotencyKey, PermissionId, ProjectId, WorkspaceId,
};
use maxhq_protocol::message::{ActionOutcome, AgentPlace, AgentSpec, ClientMessage};
use maxhq_protocol::model::{Account, InboxChange, WorkspaceLocation};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::tasks::{Maker, Task, TaskTarget};
use maxhq_protocol::timeline::ItemId;
use maxhq_protocol::work::MoveWork;
use serde_json::Value;
use tokio::sync::{mpsc, oneshot};
use tracing::warn;
use uuid::Uuid;

use super::agent_tools::{failure, Later as Answered, Reply, NO_CONN};
use super::held::{internal_key, Handoff};
use super::idem::{Outcome, Seen};
use super::inbox::Busy;
use super::lookups::Take;
use super::move_away::{Away, AwayLooked, Finished};
use super::move_boxed::InBoxes;
use super::move_make::{Heard, Makings};
use super::move_room::Tools;
use super::move_self::{Carry, Leaving, OwnLooked, Went};
use super::move_tool::{Asking, Looked};
use super::move_via_home::{HomeLet, Poll};
use super::move_work::{Comes, Landed, Taking, Underway, STEP_WITHIN};
use super::requests::usable_folder;
use super::{refused, stopping, Input, Manager, Sessions};
use crate::agents::{PeerCalls, Unreachable};
use crate::drive::codex::requests::visible;
use crate::drive::ToolResult;
use crate::moves::vendor_name;
use crate::work::Works;

pub(super) use maxhq_core::moving::sentence;

/// Where a step's outcome goes.
pub(super) type Done = oneshot::Sender<ActionOutcome>;

/// What a device other than the one that runs the MaxHQ app answers a
/// move with.
pub(super) const NOT_HOME: &str = "Only the device that runs the MaxHQ app moves agents.";

/// What a move of an agent that's moving answers.
pub(super) const MOVING_ALREADY: &str = "That agent is moving already.";

/// What an agent that asked to move reads when you move it yourself.
const MOVED_BY_HAND: &str = "The user moves you themselves, so this ask is off.";

/// What a move to the device the agent is on answers.
pub(super) const ALREADY_THERE: &str = "The agent is on that device already.";

/// The note on what a device lists for a move to it.
const TARGETS_THERE: &str = "An agent that moves to this device runs under one of these \
                             accounts, in one of these workspaces or in a folder here. The \
                             agents listed run here, newest first, and can move elsewhere.";

/// The moves in flight.
pub(super) struct Moves {
    /// The agents this device moves now.
    pub(super) moving: HashSet<AgentId>,
    /// The steps here that wait for a stop or a start to finish.
    waiting: HashMap<IdempotencyKey, Waiting>,
    /// The moves tools asked for that wait for your answer.
    pub(super) asking: Vec<Asking>,
    /// The agents whose own move is being looked into, before any card, by
    /// the call that asked.
    pub(super) looking: HashMap<AgentId, IdempotencyKey>,
    /// The agents that move themselves once their turn ends.
    pub(super) leaving: HashSet<AgentId>,
    /// The agents that moved themselves and have yet to be told to carry
    /// on, by who they were here.
    pub(super) carry: HashMap<AgentId, Carry>,
    /// Where you let agents move without asking, as this device keeps it.
    pub(super) rights: Vec<MoveRight>,
    /// The moves of agents here that the device that runs the MaxHQ app let
    /// go, and when to ask it how each stands.
    pub(super) polls: HashMap<AgentId, Poll>,
    /// The moves agents on other devices ask for themselves, when this
    /// device runs the MaxHQ app.
    pub(super) away: Away,
    /// The work that goes along, on its way out of this device or in.
    pub(super) works: Works,
    /// The agents here whose work is on its way to another device. Nothing
    /// starts one again until it's there or the move is off.
    pub(super) underway: HashMap<AgentId, Underway>,
    /// The worktrees such work landed in, by the start of the agent that
    /// gets each.
    pub(super) landed: HashMap<IdempotencyKey, Landed>,
    /// The moves whose work is in a container here.
    pub(super) boxed: InBoxes,
    /// The worktrees in containers here whose files may be anyone's, until
    /// the agent that starts in each has that noted.
    pub(super) apart: HashSet<(WorkspaceId, PathBuf)>,
    /// The places being made for moves you let go, when this device runs the
    /// MaxHQ app.
    pub(super) making: Makings,
}

impl Moves {
    /// Whether the start `key` asks for is an agent that moves here.
    pub(super) fn arrives(&self, key: IdempotencyKey) -> bool {
        matches!(self.waiting.get(&key), Some(Waiting::Arrive { .. }))
    }

    /// No moves yet, with the work of those to come kept in `works`.
    pub(super) fn new(works: Works) -> Self {
        Self {
            moving: HashSet::new(),
            waiting: HashMap::new(),
            asking: Vec::new(),
            looking: HashMap::new(),
            leaving: HashSet::new(),
            carry: HashMap::new(),
            rights: Vec::new(),
            polls: HashMap::new(),
            away: Away::default(),
            works,
            underway: HashMap::new(),
            landed: HashMap::new(),
            boxed: InBoxes::new(),
            apart: HashSet::new(),
            making: Makings::new(),
        }
    }

    /// When the next card nobody answers runs out, or a move of an agent
    /// elsewhere is gone on with.
    pub(super) fn deadline(&self) -> Option<Instant> {
        let cards = self.asking.iter().map(|asking| asking.until);
        let making = self.making.values().filter_map(|making| making.due());
        cards.chain(self.away.deadline()).chain(making).min()
    }
}

/// What goes along with an agent besides its conversation: the tasks that
/// follow it, as the permissions the device it goes to gets and the ones
/// the device it leaves gives back.
pub(super) struct Along {
    pub(super) grants: Vec<Permission>,
    pub(super) revoke: Vec<PermissionId>,
}

/// An agent that left and starts again elsewhere.
pub(super) struct Carrying {
    /// The agent it was.
    pub(super) agent: AgentAt,
    pub(super) to: MoveTo,
    pub(super) departure: Departure,
    pub(super) along: Along,
    /// Names the move when it may be asked for again.
    pub(super) key: Option<IdempotencyKey>,
    /// The work in its folder, when that goes along.
    pub(super) work: Option<Taking>,
}

/// A step that waits for a stop or a start.
enum Waiting {
    /// The agent stops before it leaves.
    Leave { agent: AgentId, done: Done },
    /// The new agent starts. `from` asked for it.
    Arrive {
        arrival: Box<Arrival>,
        from: DeviceId,
        done: Done,
    },
}

/// What comes back to the manager for a move.
pub(super) enum Later {
    /// `from` asked this device for a step.
    Step {
        from: DeviceId,
        step: AgentMoveStep,
        done: Done,
    },
    /// A check looked for the folder an agent goes to, off the loop.
    Located {
        to: MoveTo,
        project: Option<ProjectId>,
        comes: Comes,
        folder: Result<PathBuf, String>,
        done: Done,
    },
    /// The worktree that the work of an agent that arrives landed in, or
    /// none when it isn't here any more.
    Claimed {
        from: DeviceId,
        arrival: Box<Arrival>,
        tree: Option<Landed>,
        done: Done,
    },
    /// Both devices said what a move would do with an agent's work.
    LookedAt {
        key: IdempotencyKey,
        outcome: ActionOutcome,
    },
    /// Both devices said what they could about a move a tool asked for.
    Looked(Box<Looked>),
    /// The device an agent asked to move itself to said what it could.
    OwnLooked(Box<OwnLooked>),
    /// An agent that moves itself should leave now, if it's still ready.
    /// `done` gets the step's answer, or none when it isn't.
    OwnLeave {
        lead: AgentId,
        again: bool,
        done: oneshot::Sender<Option<oneshot::Receiver<ActionOutcome>>>,
    },
    /// An agent's move of itself ended.
    OwnRan {
        lead: AgentId,
        to: DeviceId,
        went: Went,
    },
    /// The device `lead` moved itself to answered whether it carries on.
    Carried {
        lead: AgentId,
        outcome: ActionOutcome,
    },
    /// The device that runs the MaxHQ app said whether an agent here may
    /// move itself.
    HomeLet(Box<HomeLet>),
    /// It said how the move of `lead` that `key` names stands, or why it
    /// said nothing.
    HomeSaid {
        lead: AgentId,
        key: IdempotencyKey,
        said: Result<ActionOutcome, String>,
    },
    /// An agent on another device asks to move itself, or its device says
    /// something about that.
    Away {
        at: AgentAt,
        ask: OwnMove,
        done: Done,
    },
    /// The device such an agent goes to said what it could.
    AwayLooked(Box<AwayLooked>),
    /// The move of such an agent ended, or the new one is there.
    AwayRan { at: AgentAt, went: Went },
    /// One try at having the new one carry on ended.
    AwayFinished { at: AgentAt, said: Finished },
    /// Something about a place that's made for a move.
    Make(Box<Heard>),
    /// A move this device ran ended, with the new agent or why not.
    Ran {
        key: IdempotencyKey,
        agent: AgentId,
        from: DeviceId,
        to: DeviceId,
        outcome: ActionOutcome,
    },
}

impl Sessions {
    /// Runs a step of a move that `from`, the device that runs the MaxHQ
    /// app, asked for. Device links call it.
    pub async fn peer_move(&self, from: DeviceId, step: AgentMoveStep) -> ActionOutcome {
        let (done, answer) = oneshot::channel();
        let later = Later::Step { from, step, done };
        if self.tx.send(Input::Move(Box::new(later))).is_err() {
            return refused(stopping().text);
        }
        answer.await.unwrap_or_else(|_| refused(stopping().text))
    }
}

impl Manager {
    /// Handles a client's move.
    pub(super) fn move_message(&mut self, conn: u64, message: ClientMessage) {
        let ClientMessage::MoveAgent {
            key,
            agent,
            from,
            to,
            stop,
            work,
            make,
        } = message
        else {
            return match message {
                ClientMessage::LookAtMove { .. } => self.look_at_move(conn, message),
                message => self.make_message(conn, message),
            };
        };
        match self.keys.begin(key, conn) {
            Seen::New => {}
            Seen::Running => return,
            Seen::Done(outcome) => {
                self.tell(conn, outcome.message(key));
                return;
            }
        }
        let at = AgentAt {
            device: from,
            agent,
        };
        let refused = match make {
            Some(place) => self.order_by_hand(key, at, to, stop, (*place, work)),
            None => self.move_agent(key, at, to, stop, work.map(|work| *work), None),
        };
        if let Some(outcome) = refused {
            self.finish(key, Outcome::Action(outcome));
        }
    }

    /// Whether the agent `at` moves now, or a place is made for its move.
    /// One of its own whose place is being made gives way to you instead.
    pub(super) fn moves_now(&self, at: AgentAt) -> bool {
        self.away_runs(at) || self.moves.moving.contains(&at.agent) || self.made_by_hand(at)
    }

    /// Calls off what the agent `at` asked for itself, since you moved it.
    pub(super) fn give_way(&mut self, at: AgentAt) {
        if at.device == self.device {
            self.forget_plan(at.agent);
        } else {
            self.call_off_away(at, None, MOVED_BY_HAND);
        }
    }

    /// Moves the agent `at` to `to`, and answers `key` with the new agent
    /// once it runs, or with why it doesn't. `stop` stops a turn that runs or
    /// a prompt that waits; without it, such an agent stays. `saw` is what
    /// you saw the move do with the work in its folder. With none, as from an
    /// older app, that work stays. `made` names the move when a place was
    /// made for it first.
    pub(super) fn move_agent(
        &mut self,
        key: IdempotencyKey,
        at: AgentAt,
        to: MoveTo,
        stop: bool,
        saw: Option<MoveWork>,
        made: Option<IdempotencyKey>,
    ) -> Option<ActionOutcome> {
        let AgentAt {
            device: from,
            agent,
        } = at;
        let home = self.device;
        if self.agent_tools.peers.home().unwrap_or(home) != home {
            return Some(refused(NOT_HOME));
        }
        if from == to.device {
            return Some(refused(ALREADY_THERE));
        }
        if self.moves_now(at) {
            return Some(refused(MOVING_ALREADY));
        }
        self.moves.moving.insert(agent);
        // You chose where it goes, so a move of its own gives way.
        self.give_way(at);
        let project = (from == home).then(|| self.project_of(agent)).flatten();
        let along = self.takes_along(agent, from, &to);
        let mover = self.mover();
        let tx = self.tx.clone();
        let device = to.device;
        tokio::spawn(async move {
            let hand = ByHand {
                was: at,
                to,
                project,
                stop,
                along,
                saw,
                made,
            };
            let outcome = mover.run(hand).await;
            let later = Later::Ran {
                key,
                agent,
                from,
                to: device,
                outcome,
            };
            let _ = tx.send(Input::Move(Box::new(later)));
        });
        None
    }

    /// What goes along with `agent` from `from` to `to` besides its
    /// conversation.
    pub(super) fn takes_along(&self, agent: AgentId, from: DeviceId, to: &MoveTo) -> Along {
        let home = self.device;
        // The tasks that follow it keep their permissions here. The device
        // it goes to gets a copy, and the one it leaves gives its copy back.
        let follow: Vec<Task> = self
            .following(from, agent)
            .into_iter()
            .filter(|task| task.made_by == Maker::User)
            .collect();
        let grants = if to.device == home {
            Vec::new()
        } else {
            // A task's permission names only its target's device, so the
            // old agent stands in for the new one, whose id isn't known yet.
            let target = TaskTarget::Agent {
                device: to.device,
                agent,
                fresh: false,
            };
            follow
                .iter()
                .map(|task| {
                    let moved = Task {
                        target: target.clone(),
                        ..task.clone()
                    };
                    task_permission(&moved, home)
                })
                .collect()
        };
        let revoke = if from == home {
            Vec::new()
        } else {
            follow.iter().map(|task| task.permission).collect()
        };
        Along { grants, revoke }
    }

    /// The tasks kept here that target `agent` on `from`, which follow it
    /// when it moves.
    pub(super) fn following(&self, from: DeviceId, agent: AgentId) -> Vec<Task> {
        self.tasks_targeting(from, agent)
    }

    /// Runs the steps of a move from this device.
    pub(super) fn mover(&self) -> Mover {
        Mover {
            here: self.device,
            name: self.booked_name(self.device),
            tx: self.tx.clone(),
            peers: self.agent_tools.peers.clone(),
        }
    }

    /// Answers a call with what `device` lists for a move to it: its
    /// accounts, workspaces and agents. Asked off the loop.
    pub(super) fn targets_there(&self, reply: Reply, device: DeviceId) {
        let mover = self.mover();
        let tx = self.tx.clone();
        tokio::spawn(async move {
            let result = match mover.step(device, AgentMoveStep::Targets).await {
                ActionOutcome::Tool { answer } if !answer.failed => {
                    Ok(ToolResult::Text(answer.text))
                }
                ActionOutcome::Tool { answer } => Err(answer.text),
                other => Err(failure(&other)),
            };
            let later = Answered::Answer {
                reply,
                result,
                release: None,
            };
            let _ = tx.send(Input::Agents(Box::new(later)));
        });
    }

    /// Handles what came back for a move.
    pub(super) fn move_later(&mut self, later: Later) {
        match later {
            Later::Step { from, step, done } => self.move_step(from, step, done),
            Later::Looked(looked) => self.move_looked(*looked),
            Later::OwnLooked(looked) => self.own_looked(*looked),
            Later::OwnLeave { lead, again, done } => {
                let _ = done.send(self.own_leave(lead, again));
            }
            Later::OwnRan { lead, to, went } => self.own_ran(lead, to, went),
            Later::Carried { lead, outcome } => self.carried(lead, &outcome),
            Later::HomeLet(heard) => self.home_let(*heard),
            Later::HomeSaid { lead, key, said } => self.home_said(lead, key, said),
            Later::Away { at, ask, done } => self.away_move(at, ask, done),
            Later::AwayLooked(looked) => self.away_looked(*looked),
            Later::AwayRan { at, went } => self.away_ran(at, went),
            Later::AwayFinished { at, said } => self.away_finished(at, said),
            Later::Make(heard) => self.make_heard(*heard),
            Later::Located {
                to,
                project,
                comes,
                folder,
                done,
            } => match folder {
                Ok(path) => self.answer_check(&to, project, comes, Some(path), done),
                Err(reason) => {
                    let _ = done.send(refused(reason));
                }
            },
            Later::Claimed {
                from,
                arrival,
                tree,
                done,
            } => self.arrive_here(from, arrival, tree, done),
            Later::LookedAt { key, outcome } => self.finish(key, Outcome::Action(outcome)),
            Later::Ran {
                key,
                agent,
                from,
                to,
                outcome,
            } => {
                self.moves.moving.remove(&agent);
                let was = AgentAt {
                    device: from,
                    agent,
                };
                self.move_ran(was, &outcome);
                if let ActionOutcome::Started { agent: new } = outcome {
                    let is = AgentAt {
                        device: to,
                        agent: new,
                    };
                    self.retarget(was, is);
                    self.rights_follow(was, is);
                }
                self.finish(key, Outcome::Action(outcome));
            }
        }
    }

    /// Takes a stop or a start a step waited for.
    pub(super) fn move_done(&mut self, key: IdempotencyKey, outcome: &Outcome) {
        let Some(waiting) = self.moves.waiting.remove(&key) else {
            return;
        };
        // A start that was refused never took its worktree. One in a
        // container is there for it until now.
        match (self.moves.landed.remove(&key), outcome) {
            (Some(Landed::Boxed(tree)), Outcome::Action(ActionOutcome::Started { .. })) => {
                self.boxed_started(&tree);
            }
            (Some(landed), _) => self.discard_landed(landed),
            (None, _) => {}
        }
        let outcome = match outcome {
            Outcome::Action(outcome) => outcome.clone(),
            Outcome::Answer(_) => refused("MaxHQ couldn't do that."),
        };
        match (waiting, outcome) {
            (Waiting::Leave { agent, done }, ActionOutcome::Done) => {
                self.depart_device(agent, done)
            }
            (
                Waiting::Arrive {
                    arrival,
                    from,
                    done,
                },
                ActionOutcome::Started { agent },
            ) => {
                self.arrived_here(agent, &arrival, from);
                let _ = done.send(ActionOutcome::Started { agent });
            }
            (Waiting::Leave { done, .. } | Waiting::Arrive { done, .. }, outcome) => {
                let _ = done.send(outcome);
            }
        }
    }

    /// Runs a step `from` asked for here.
    fn move_step(&mut self, from: DeviceId, step: AgentMoveStep, done: Done) {
        match step {
            AgentMoveStep::Targets => {
                let mut targets = self.device_targets(TARGETS_THERE);
                // An agent that moved away already can't move again.
                let agents: Vec<Value> = self
                    .newest_leads(|agent| {
                        !self.is_dispatcher(agent.id)
                            && agent.moved.as_ref().is_none_or(|moved| moved.to.is_none())
                    })
                    .iter()
                    .take(MAX_LIST)
                    .map(|agent| self.card(agent))
                    .collect();
                targets["agents"] = Value::Array(agents);
                let answer = ToolAnswer {
                    text: targets.to_string(),
                    failed: false,
                    images: Vec::new(),
                };
                let _ = done.send(ActionOutcome::Tool { answer });
            }
            AgentMoveStep::Check {
                to,
                project,
                work,
                unproven,
            } => self.check_move(to, project, Comes { work, unproven }, done),
            AgentMoveStep::Look { agent } => {
                let refusal = self.kept_from_leaving(agent, false);
                let (Some(mut departure), None) = (self.departure(agent), &refusal) else {
                    let _ = done.send(refusal.unwrap_or(ActionOutcome::UnknownAgent));
                    return;
                };
                let left = self.left_behind(agent);
                tokio::spawn(async move {
                    departure.unsaved = left.await;
                    let _ = done.send(ActionOutcome::Departed {
                        departure: Box::new(departure),
                    });
                });
            }
            AgentMoveStep::Leave {
                agent,
                own: Some(key),
                ..
            } => self.leave_via_home(agent, key, done),
            AgentMoveStep::Leave {
                agent,
                stop,
                own: None,
            } => {
                // You chose where it goes, so a move of its own gives way.
                self.forget_plan(agent);
                self.leave_device(agent, stop, done);
            }
            AgentMoveStep::Arrive { arrival } => match (&arrival.work, arrival.key) {
                // The worktree it starts in is fetched first, unless it
                // came already.
                (Some(_), Some(key)) => {
                    if let Some(done) = self.came(key, done) {
                        self.claim_landed(from, arrival, key, done);
                    }
                }
                _ => self.arrive_here(from, arrival, None, done),
            },
            AgentMoveStep::HasCome { key } => {
                if let Some(done) = self.came(key, done) {
                    let _ = done.send(ActionOutcome::Done);
                }
            }
            AgentMoveStep::Settle { agent, to, revoke } => {
                let _ = done.send(self.settle_moved(from, agent, to, &revoke));
            }
            AgentMoveStep::CarryOn { agent, from } => {
                let _ = done.send(self.carry_on_here(agent, &from));
            }
            step @ (AgentMoveStep::LookAtWork { .. }
            | AgentMoveStep::PackWork { .. }
            | AgentMoveStep::ReadWork { .. }
            | AgentMoveStep::ExpectWork { .. }
            | AgentMoveStep::WriteWork { .. }
            | AgentMoveStep::LandWork { .. }
            | AgentMoveStep::DropWork { .. }) => self.work_step(step, done),
            step @ (AgentMoveStep::LookAtProject { .. }
            | AgentMoveStep::CouldMake { .. }
            | AgentMoveStep::Make { .. }
            | AgentMoveStep::Unmake { .. }
            | AgentMoveStep::PackCode { .. }
            | AgentMoveStep::ReadCode { .. }
            | AgentMoveStep::ExpectCode { .. }
            | AgentMoveStep::WriteCode { .. }
            | AgentMoveStep::DropCode { .. }) => self.make_step(step, done),
        }
    }

    /// Checks that an agent can start here as `to` says, without starting
    /// it, and where the work that `comes` with it would land. A folder is
    /// looked for off the loop.
    fn check_move(&mut self, to: MoveTo, project: Option<ProjectId>, comes: Comes, done: Done) {
        let path = match &to.place {
            AgentPlace::Folder { path } => PathBuf::from(path),
            AgentPlace::Workspace { .. } => {
                return self.answer_check(&to, project, comes, None, done)
            }
        };
        let hub = self.hub.clone();
        let tx = self.tx.clone();
        tokio::task::spawn_blocking(move || {
            let folder = usable_folder(&hub, &path).map(|()| path);
            let later = Later::Located {
                to,
                project,
                comes,
                folder,
                done,
            };
            let _ = tx.send(Input::Move(Box::new(later)));
        });
    }

    /// Answers a check of `to`, with how much room this device has once
    /// it's read, or why the agent can't run here.
    fn answer_check(
        &self,
        to: &MoveTo,
        project: Option<ProjectId>,
        comes: Comes,
        folder: Option<PathBuf>,
        done: Done,
    ) {
        match self.move_checked(to, folder) {
            Ok((check, tools, folder)) => {
                let landing = self.landing_there(comes, check.workspace, folder.clone());
                self.add_room(check, &tools, folder, project, landing, done);
            }
            Err(reason) => {
                let _ = done.send(refused(reason));
            }
        }
    }

    /// What the agent will run as here, with the tools it finds and the
    /// folder on this device it runs in, or why it can't. `folder` is the
    /// folder place, once found.
    pub(super) fn move_checked(
        &self,
        to: &MoveTo,
        folder: Option<PathBuf>,
    ) -> Result<(MoveCheck, Tools, Option<PathBuf>), String> {
        let spec = self.spec_here(to)?;
        let folder = folder.map(|path| {
            let location = WorkspaceLocation::Folder {
                path: path.to_string_lossy().into_owned(),
            };
            (path, names::workspace(self.device, &location))
        });
        let (info, _) = self.prepare(&spec, folder)?;
        if Some(info.workspace) == self.dispatcher.home() {
            return Err(super::dispatcher::OWN_FOLDER.to_owned());
        }
        let account = match self.hub.get(&EntityKey::Account(to.account)) {
            Some(Entity::Account(account)) => account,
            _ => return Err(NO_ACCOUNT.to_owned()),
        };
        let tools = self.tools_here(&account, info.guest)?;
        let model = model_name(to.model.as_deref(), &account);
        let place = match info.guest {
            Some(_) => "a new worktree in its container".to_owned(),
            None => info.cwd.display().to_string(),
        };
        let check = MoveCheck {
            device: self.hub.device().name.clone(),
            vendor: spec.vendor,
            account: account.label,
            model,
            place,
            workspace: info.workspace,
            mode: Some(runnable(spec.vendor, self.default_mode())),
            container: info.guest.map(|guest| self.workspace_name(guest)),
            room: None,
            work: None,
        };
        let folder = info.guest.is_none().then_some(info.cwd);
        Ok((check, tools, folder))
    }

    /// The start of an agent that moves here as `to` says, with no name,
    /// mode or effort yet.
    pub(super) fn spec_here(&self, to: &MoveTo) -> Result<AgentSpec, String> {
        if to.device != self.device {
            return Err("That move is for another device.".to_owned());
        }
        let account = match self.hub.get(&EntityKey::Account(to.account)) {
            Some(Entity::Account(account)) if account.device == self.device => account,
            _ => return Err(NO_ACCOUNT.to_owned()),
        };
        if let Some(model) = &to.model
            && !account.models.is_empty()
            && !account.models.iter().any(|choice| choice.id == *model)
        {
            return Err(format!(
                "{} doesn't offer {model} under that account.",
                vendor_name(account.vendor)
            ));
        }
        Ok(AgentSpec {
            worktree: None,
            vendor: account.vendor,
            account: to.account,
            place: to.place.clone(),
            model: to.model.clone(),
            permission: None,
            title: None,
            first: None,
            branch: None,
            origin: None,
            effort: None,
        })
    }

    /// Stops an agent that leaves, unless it's busy and `stop` isn't set,
    /// then sums its conversation up.
    pub(super) fn leave_device(&mut self, agent: AgentId, stop: bool, done: Done) {
        if let Some(outcome) = self.kept_from_leaving(agent, stop) {
            let _ = done.send(outcome);
            return;
        }
        if let Some(held) = self.held.get_mut(&agent) {
            held.went_on = false;
        }
        let key = internal_key();
        // The stop may finish at once, so the step waits for it first.
        self.moves
            .waiting
            .insert(key, Waiting::Leave { agent, done });
        self.message(NO_CONN, ClientMessage::StopAgent { key, agent });
    }

    /// Why an agent can't leave now, if it can't.
    fn kept_from_leaving(&self, agent: AgentId, stop: bool) -> Option<ActionOutcome> {
        let Some(found) = self.hub.reported(agent) else {
            return Some(ActionOutcome::UnknownAgent);
        };
        let reason = match self.held.get(&agent) {
            None => "Only an agent MaxHQ runs moves, and a sub-agent moves with its lead.",
            Some(_) if self.is_dispatcher(agent) => "MaxHQ's dispatcher stays on its device.",
            Some(held) if held.moved.as_ref().is_some_and(|moved| moved.to.is_some()) => {
                "That agent moved already."
            }
            Some(_) if stop => return None,
            Some(_) => match self.busy(&found)? {
                Busy::NeedsInput => {
                    "The agent waits for your answer. Answer it, or stop it and move it."
                }
                Busy::Works => {
                    "The agent is working. Wait for its turn to end, or stop it and move it."
                }
                Busy::Queued => {
                    "A message waits for the agent. Take it back or let it go, or stop the \
                     agent and move it."
                }
            },
        };
        Some(refused(reason))
    }

    /// Whether an agent here has work in its folder that a move leaves
    /// behind: changes that aren't committed, or commits that aren't
    /// pushed. None when that can't be told.
    pub(super) fn left_behind(
        &self,
        agent: AgentId,
    ) -> impl Future<Output = Option<bool>> + Send + 'static {
        let checkout = self
            .agent_now(agent)
            .and_then(|agent| self.checkout(&agent));
        let unsaved = self.unsaved.clone();
        async move { unsaved.unsaved(checkout?).await }
    }

    /// What an agent would take along if it left, less the summary and what
    /// it would leave behind.
    pub(super) fn departure(&self, agent: AgentId) -> Option<Departure> {
        let held = self.held.get(&agent)?;
        Some(Departure {
            device: self.hub.device().name.clone(),
            title: held
                .title
                .clone()
                .unwrap_or_else(|| held.agent.title.clone()),
            mode: held.mode,
            effort: held.effort.clone(),
            brief: None,
            container: held.guest.map(|guest| self.workspace_name(guest)),
            unsaved: None,
            notify: self.notify_taken_along(agent),
        })
    }

    /// Sums up the conversation of an agent that stopped to leave, off the
    /// loop, and answers with what it takes along.
    fn depart_device(&mut self, agent: AgentId, done: Done) {
        let Some(departure) = self.departure(agent) else {
            let _ = done.send(ActionOutcome::UnknownAgent);
            return;
        };
        let read = self.reading(agent, &Take::All).map(|(_, from)| from);
        let here = self.device;
        tokio::spawn(async move {
            let items = match read {
                Ok(from) => from.items(agent).await,
                Err(reason) => Err(reason),
            };
            let outcome = match items {
                Ok(items) => {
                    let budget = handoff::budget("", &[], Usage::default());
                    let brief = handoff::deliver_moved(agent, here, &items, budget);
                    ActionOutcome::Departed {
                        departure: Box::new(Departure { brief, ..departure }),
                    }
                }
                Err(reason) => refused(format!(
                    "The agent stopped, but its conversation couldn't be read to carry over: {} \
                     It stays here, and a message resumes it.",
                    sentence(&reason)
                )),
            };
            let _ = done.send(outcome);
        });
    }

    /// Answers `done` with the agent the move `key` brought here, once it
    /// started, or gives `done` back when none came.
    fn came(&mut self, key: IdempotencyKey, done: Done) -> Option<Done> {
        let came = |held: &&super::held::Held| held.arrived == Some(key);
        if let Some(held) = self.held.values().find(came) {
            let agent = held.agent.id;
            let _ = done.send(ActionOutcome::Started { agent });
            return None;
        }
        let starting = self
            .moves
            .waiting
            .values_mut()
            .find_map(|waiting| match waiting {
                Waiting::Arrive { arrival, done, .. } if arrival.key == Some(key) => Some(done),
                _ => None,
            });
        match starting {
            Some(asked) => {
                *asked = done;
                None
            }
            None => Some(done),
        }
    }

    /// Starts the agent that moves here, from what it took along, in the
    /// worktree its work landed in when that came too. One that came already
    /// under the same key isn't started twice: the device that runs the move
    /// asks again after a restart.
    fn arrive_here(
        &mut self,
        from: DeviceId,
        arrival: Box<Arrival>,
        tree: Option<Landed>,
        done: Done,
    ) {
        let done = match arrival.key {
            Some(key) => match self.came(key, done) {
                Some(done) => done,
                None => return,
            },
            None => done,
        };
        if arrival.work.is_some() && tree.is_none() {
            let _ = done.send(refused("The work that came for it isn't here any more."));
            return;
        }
        let mut spec = match self.spec_here(&arrival.to) {
            Ok(spec) => spec,
            Err(reason) => {
                if let Some(tree) = tree {
                    self.discard_landed(tree);
                }
                let _ = done.send(refused(reason));
                return;
            }
        };
        let departure = &arrival.departure;
        // This device's default decides, so the mode the device it left
        // reports can't raise the agent above it unless you chose that.
        spec.permission = Some(arrival_mode(
            departure.mode,
            runnable(spec.vendor, self.default_mode()),
            arrival.to.mode,
            spec.vendor,
        ));
        spec.effort.clone_from(&departure.effort);
        spec.title = Some(departure.title.clone());
        let key = internal_key();
        if let Some(landed) = tree {
            match &landed {
                Landed::Tree(_) => spec.worktree = Some(Box::default()),
                // The guest finds it by its branch.
                Landed::Boxed(tree) => spec.branch = Some(tree.branch.clone()),
            }
            self.moves.landed.insert(key, landed);
        }
        // The start may finish at once, so the step waits for it first.
        self.moves.waiting.insert(
            key,
            Waiting::Arrive {
                arrival,
                from,
                done,
            },
        );
        self.message(NO_CONN, ClientMessage::StartAgent { key, spec });
    }

    /// Marks an agent that started here as moved from where it was, has
    /// its first message start from the summary, and keeps the copies of
    /// the permissions of the tasks that follow it.
    fn arrived_here(&mut self, agent: AgentId, arrival: &Arrival, from: DeviceId) {
        // With its work it's in a worktree beside the place made for it.
        if let AgentPlace::Workspace { workspace } = &arrival.to.place {
            self.makes.arrived(*workspace);
        }
        let work = arrival.work.as_deref();
        // One in a container never gets the project's setup command.
        let boxed = self
            .held
            .get(&agent)
            .is_some_and(|held| held.guest.is_some());
        let setup = self.worktrees_kept(agent).setup.filter(|_| !boxed);
        let came =
            moving::work::arrived(work, &visible(&arrival.departure.device), setup.as_deref());
        let apart = self.held.get(&agent).is_some_and(|held| {
            let mut apart = self.moves.apart.iter();
            apart.any(|(guest, root)| held.guest == Some(*guest) && held.cwd.starts_with(root))
        });
        if let Some(held) = self.held.get_mut(&agent) {
            held.apart = apart;
            held.moved = Some(Box::new(Moved {
                to: None,
                from: Some(arrival.from),
                work: work.is_some(),
            }));
            held.arrived = arrival.key;
            let brief = arrival.departure.brief.as_deref();
            // The lines around the summary are written here, so the device
            // it left only fills in what goes between them.
            held.handoff = (brief.is_some() || work.is_some()).then(|| Handoff {
                marker: ItemId(format!("maxhq-moved-{}", Uuid::now_v7())),
                since: None,
                context: None,
                brief: Some(handoff::moved(
                    arrival.from.agent,
                    arrival.from.device,
                    brief,
                    &visible(&came),
                )),
            });
        }
        self.save(agent);
        self.keep_notify(agent, arrival.departure.notify);
        self.publish(agent);
        for permission in &arrival.grants {
            if !is_task_copy(permission, from) {
                continue;
            }
            if let ActionOutcome::Refused { reason } = self.grant(permission.clone()) {
                warn!(%reason, permission = %permission.id, "couldn't keep a moved task's permission");
            }
        }
    }

    /// Marks an agent that left moved to `to`, settles it, and takes back
    /// the permissions of the tasks that left with it. It may hear so more
    /// than once, and one that went on here after all isn't marked.
    pub(super) fn settle_moved(
        &mut self,
        from: DeviceId,
        agent: AgentId,
        to: AgentAt,
        revoke: &[PermissionId],
    ) -> ActionOutcome {
        let Some(held) = self.held.get_mut(&agent) else {
            return ActionOutcome::UnknownAgent;
        };
        if held.moved.as_ref().is_none_or(|moved| moved.to != Some(to)) {
            if held.went_on {
                return refused(WENT_ON);
            }
            held.moved.get_or_insert_with(Box::default).to = Some(to);
            if matches!(held.leaving, Some(Leaving::ViaHome { .. })) {
                held.leaving = None;
                self.moves.polls.remove(&agent);
            }
            self.moves.underway.remove(&agent);
            self.agent_tools.notes.remove(&agent);
            self.save(agent);
            self.publish(agent);
            // It stopped when it left, so nothing it does keeps it from
            // settling.
            let settled = inbox::apply(
                &self.hub.inbox(agent),
                &InboxChange::Settle,
                self.clock.wall(),
            );
            self.write_inbox(agent, settled);
            self.stop_settled(agent);
        }
        for id in revoke {
            let ours = self
                .agent_tools
                .permissions
                .get(id)
                .is_some_and(|permission| is_task_copy(permission, from));
            if ours && let ActionOutcome::Refused { reason } = self.revoke(*id) {
                warn!(%reason, permission = %id, "couldn't take back a moved task's permission");
            }
        }
        ActionOutcome::Done
    }

    /// Points the tasks kept here that target `from` at `to`.
    pub(super) fn retarget(&mut self, from: AgentAt, to: AgentAt) {
        for task in self.tasks_targeting(from.device, from.agent) {
            let id = task.id;
            let fresh = matches!(task.target, TaskTarget::Agent { fresh: true, .. });
            let moved = Task {
                target: TaskTarget::Agent {
                    device: to.device,
                    agent: to.agent,
                    fresh,
                },
                ..task
            };
            if let Err(reason) = self.keep_task(moved, None) {
                warn!(%reason, task = %id, "couldn't point a task at the moved agent");
            }
        }
    }
}

/// The model an agent runs as, as a card shows it: the one that's picked,
/// or the account's default.
pub(super) fn model_name(picked: Option<&str>, account: &Account) -> String {
    let default = || account.models.iter().find(|choice| choice.default);
    picked
        .map(str::to_owned)
        .or_else(|| default().map(|choice| choice.label.clone()))
        .unwrap_or_else(|| "its default model".to_owned())
}

/// What a device answers when an agent that left went on there after all.
pub(super) const WENT_ON: &str =
    "The agent went on working there, since nothing was heard of its move.";

/// What a device answers when the account a move names isn't there.
pub(super) const NO_ACCOUNT: &str = "That account isn't on that device.";

/// Whether `permission` is a copy of a task's permission that `home`
/// keeps, the only kind a move hands over.
fn is_task_copy(permission: &Permission, home: DeviceId) -> bool {
    matches!(permission.holder, Actor::Task { .. }) && permission.home == home
}

/// A move you or a tool made, about to run.
struct ByHand {
    /// The agent, where it is.
    was: AgentAt,
    to: MoveTo,
    /// The project it works in, for one on this device.
    project: Option<ProjectId>,
    /// Whether a turn that runs is stopped.
    stop: bool,
    along: Along,
    /// What you saw become of the work in its folder.
    saw: Option<MoveWork>,
    /// Names the move when a place was made for it, so the other device knows
    /// whose the work that lands is.
    made: Option<IdempotencyKey>,
}

/// Runs a move's steps in order, off the loop, asking each device for its
/// step: this one through the manager, others over their links.
#[derive(Clone)]
pub(super) struct Mover {
    here: DeviceId,
    /// This device's name.
    name: String,
    pub(super) tx: mpsc::UnboundedSender<Input>,
    peers: Arc<dyn PeerCalls>,
}

impl Mover {
    /// What `device` answers a step with. One that can't be reached counts
    /// as refusing it.
    pub(super) async fn step(&self, device: DeviceId, step: AgentMoveStep) -> ActionOutcome {
        self.try_step(device, step)
            .await
            .unwrap_or_else(|Unreachable(reason)| refused(reason))
    }

    /// What `device` answers a step with, telling one that refuses from one
    /// that's out of reach.
    pub(super) async fn try_step(
        &self,
        device: DeviceId,
        step: AgentMoveStep,
    ) -> Result<ActionOutcome, Unreachable> {
        if device != self.here {
            return self.peers.move_step(device, step).await;
        }
        let (done, answer) = oneshot::channel();
        self.tell(Later::Step {
            from: self.here,
            step,
            done,
        });
        Ok(answer.await.unwrap_or_else(|_| refused(stopping().text)))
    }

    /// This device.
    pub(super) fn here(&self) -> DeviceId {
        self.here
    }

    /// The name you gave a device.
    pub(super) fn name_of(&self, device: DeviceId) -> String {
        if device == self.here {
            return self.name.clone();
        }
        let name = self.peers.name_of(device);
        visible(&name.unwrap_or_else(|| device.to_string()))
    }

    /// Asks the device an agent goes to what it will run as there, and how
    /// much room it has. `project` is the one the agent works in.
    async fn check(&self, to: &MoveTo, project: Option<ProjectId>) -> ActionOutcome {
        let check = AgentMoveStep::Check {
            to: to.clone(),
            project,
            work: None,
            unproven: false,
        };
        self.step(to.device, check).await
    }

    /// Checks the device the agent goes to, and what you `saw` of its work,
    /// stops it where it is, starts the new one, and marks the old one
    /// moved. Answers with the new agent.
    async fn run(self, hand: ByHand) -> ActionOutcome {
        let ByHand {
            was,
            to,
            project,
            stop,
            along,
            saw,
            made,
        } = hand;
        let AgentAt {
            device: from,
            agent,
        } = was;
        let work = match saw {
            None => match self.check(&to, project).await {
                ActionOutcome::Checked { .. } => None,
                other => return refused(failure(&other)),
            },
            Some(saw) => match self.look(was, &to, project, false).await {
                Ok(looked) => match self.takes(&saw, &looked, from, to.device) {
                    Ok(work) => work,
                    Err(reason) => return refused(format!("The agent didn't move. {reason}")),
                },
                Err(reason) => return refused(reason),
            },
        };
        let leave = AgentMoveStep::Leave {
            agent,
            stop,
            own: None,
        };
        let departure = match self.step(from, leave).await {
            ActionOutcome::Departed { departure } => departure,
            other => return refused(failure(&other)),
        };
        let carrying = Carrying {
            agent: was,
            to,
            departure: *departure,
            along,
            key: made,
            work,
        };
        match self.carry(carrying).await {
            Ok(agent) => ActionOutcome::Started { agent },
            Err(reason) => refused(format!(
                "The agent stopped, but the new one didn't start there: {} It stays where it \
                 was, and a message resumes it.",
                sentence(&reason)
            )),
        }
    }

    /// Starts an agent that left again where it goes, once its work is there
    /// when that goes along, and marks the old one moved. Gives the new
    /// agent, or why it didn't start.
    pub(super) async fn carry(&self, carrying: Carrying) -> Result<AgentId, String> {
        let Carrying {
            agent: was,
            to,
            departure,
            along,
            key,
            work,
        } = carrying;
        let device = to.device;
        let mut arrival = Arrival {
            to,
            from: was,
            departure,
            grants: along.grants,
            key,
            work: None,
        };
        let mut sent = None;
        let started = match work {
            None => {
                let arrival = Box::new(arrival);
                self.step(device, AgentMoveStep::Arrive { arrival }).await
            }
            Some(work) => {
                let key = key.unwrap_or_else(IdempotencyKey::generate);
                arrival.key = Some(key);
                sent = Some(key);
                let brought = async {
                    let work = self.bring(was, &arrival.to, key, work).await?;
                    arrival.work = Some(Box::new(work));
                    let arrival = Box::new(arrival);
                    // Asking twice starts one agent, so a link that drops
                    // now costs nothing.
                    let arrive = AgentMoveStep::Arrive { arrival };
                    Ok::<_, String>(self.patient(device, arrive, STEP_WITHIN).await?)
                };
                let started = brought.await.unwrap_or_else(refused);
                if !matches!(started, ActionOutcome::Started { .. }) {
                    self.drop_later(key, device);
                    // The old agent works on once its device let go of it.
                    self.drop_work(key, was.device).await;
                }
                started
            }
        };
        let new = match started {
            ActionOutcome::Started { agent } => agent,
            other => return Err(failure(&other)),
        };
        self.settle(was, AgentAt { device, agent: new }, along.revoke)
            .await;
        if let Some(key) = sent {
            self.drop_later(key, was.device);
        }
        Ok(new)
    }

    /// Has the device the agent `was` on mark it moved to `is`, and give
    /// back the permissions in `revoke`.
    pub(super) async fn settle(&self, was: AgentAt, is: AgentAt, revoke: Vec<PermissionId>) {
        let settle = AgentMoveStep::Settle {
            agent: was.agent,
            to: is,
            revoke,
        };
        let settled = self.step(was.device, settle).await;
        if !matches!(settled, ActionOutcome::Done) {
            warn!(agent = %was.agent, reason = failure(&settled), "the moved agent couldn't be marked moved");
        }
    }
}
