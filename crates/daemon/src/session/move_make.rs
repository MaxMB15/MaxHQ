// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A move whose place has to be made first, since the agent's project isn't
//! on the device it goes to. The move's card offers what that device could
//! make, and only your yes there has it made: no standing yes, grant, mode
//! or words an agent quotes covers it. `crate::making` makes the place, and
//! this has it made, from the device that runs the MaxHQ app.
//!
//! The order is always the same: your yes, then the place, then the move.
//! The agent works on until the place is there, and then moves as it would
//! have, once its turn ends. What's asked for is kept from before the first
//! of it is made until the agent is there or what was made is gone. So a
//! restart goes on with it, and whatever ends the move also takes away what
//! it made: a failure, Stop, the agent being stopped, or you moving it
//! elsewhere. A device that's out of reach then hears so later, and lets go
//! of it by itself after a day.
//!
//! For an agent on another device that asks for itself, that device's word
//! decides nothing of what's made. The project has to be one this device or
//! the one the agent goes to knows, they say where its code is, and the
//! asking device doesn't get to send it.
//!
//! The card also says what becomes of the work in the agent's folder, which
//! `move_work` takes along once the place is there. Where it lands is only
//! foreseen before that, so it's looked at again then, and held to the card.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use maxhq_core::moving::making as rules;
use maxhq_core::moving::{Keeps, Offers};
use maxhq_core::names;
use maxhq_core::tools::agents::Destination;
use maxhq_protocol::agents::{AgentAt, AgentMoveStep, MoveCheck, MoveRoom, MoveTo};
use maxhq_protocol::ids::{AccountId, AgentId, DeviceId, IdempotencyKey, ProjectId, WorkspaceId};
use maxhq_protocol::making::{
    CodeFrom, MakeAsk, MakeOffer, MakeOption, MakeOrder, MakeStands, MoveMaking, NewPlace,
    PlaceKind, ProjectLook,
};
use maxhq_protocol::message::{ActionOutcome, AgentPlace, ClientMessage};
use maxhq_protocol::model::{Vendor, WorkspaceLocation};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::timeline::NoticeLevel;
use maxhq_protocol::work::{MoveWork, WorkLanding, WorkStays};
use serde::{Deserialize, Serialize};
use tokio::task::AbortHandle;
use tracing::{info, warn};

use super::agent_tools::failure;
use super::holders::Checkout;
use super::idem::{Outcome, Seen};
use super::move_agent::{sentence, Done, Later, Mover, ALREADY_THERE, MOVING_ALREADY, NOT_HOME};
use super::move_room::{percent, Tools};
use super::move_self::Leaving;
use super::move_work::{self, Broke, Comes, Looked, Part, PART_WITHIN, STARTS};
use super::requests::guest_folder;
use super::{refused, Manager};
use crate::agents::{Unreachable, TOO_OLD};
use crate::drive::codex::requests::visible;
use crate::making::Could;
use crate::work::{landing_in_new, Home, NewCheckout, Where};
use crate::worktrees;

/// How often a device is asked how the place it makes stands.
const ASK_EVERY: Duration = Duration::from_secs(2);
/// How often it hears that a finished one is still wanted.
const KEEP_EVERY: Duration = Duration::from_secs(30 * 60);
/// How long after a try that didn't get through the next one goes.
const TRY_AGAIN: Duration = Duration::from_secs(10);
/// How long a device that makes a place may be out of reach before the move
/// is off.
const GIVE_UP: Duration = Duration::from_secs(15 * 60);
/// How often a device that was out of reach is told that a move is off.
const UNDO_EVERY: Duration = Duration::from_secs(60);
/// How often it's told before it's left to let go by itself.
const UNDO_TRIES: u32 = 24 * 60;
/// How long packing the code may take.
const PACK_WITHIN: Duration = Duration::from_secs(25 * 60);

/// What a move that Stop called off reads.
pub(super) const STOPPED: &str = "The user called the move off while MaxHQ made a place for you \
                                  there.";
/// Why a move whose place isn't kept any more stops.
pub(super) const FORGOTTEN: &str = "MaxHQ lost track of what it was making there. Ask again.";
/// How a move by hand that ran when `maxd` stopped ends.
const UNSURE: &str = "MaxHQ restarted in the middle of the move. Look whether the agent started \
                      there, and move it again if it didn't.";
/// What a request about a place nobody makes answers.
const NOT_MAKING: &str = "Nothing is being made for that move any more.";
/// What a yes that names no place there answers.
const NO_PLACE: &str = "That isn't a place MaxHQ can make there.";

/// What a move's device could make, and what it was asked.
#[derive(Clone, Debug)]
pub(super) struct Makes {
    pub(super) ask: MakeAsk,
    pub(super) offer: MakeOffer,
}

/// What was found where an agent goes.
pub(super) struct There {
    /// Where it goes. For a place that has to be made, the workspace the
    /// first one offered becomes.
    pub(super) to: MoveTo,
    /// What both devices say of that. For a place that has to be made, it's
    /// about the first one offered.
    pub(super) looked: Looked,
    /// Set when the place has to be made first.
    pub(super) makes: Option<Makes>,
}

/// Who says what the agent's project is.
pub(super) enum Whose {
    /// The device the agent is on.
    Agent,
    /// This device, whatever the agent's own says.
    Ours(Option<ProjectLook>),
}

/// A place this device has another one make, or make itself, as it's kept.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Kept {
    /// The move's key.
    key: IdempotencyKey,
    /// The agent, where it is.
    at: AgentAt,
    /// The device that makes it.
    to: DeviceId,
    order: MakeOrder,
    by: By,
    stage: Stage,
}

/// Which move a place is made for, and so what goes on once it's there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub(super) enum By {
    /// The agent's own, kept with the agent.
    Own,
    /// That of an agent on another device, kept in `away_moves`.
    Away,
    /// One you made by hand, which no call waits for.
    Hand {
        /// Where it goes.
        to: MoveTo,
        /// Whether a turn that runs then is stopped.
        stop: bool,
        /// What you saw become of the work in its folder.
        #[serde(default)]
        work: Option<Box<MoveWork>>,
    },
    /// One a tool asked for, whose call waits for the new agent.
    Call {
        /// Where it goes.
        to: MoveTo,
        /// What its card said becomes of the work in its folder.
        #[serde(default)]
        work: Option<Box<MoveWork>>,
    },
}

/// How far a place is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    /// It's being made.
    Makes,
    /// It's there, and waits for the agent.
    Made,
    /// The agent moves there.
    Goes,
    /// The move is off, and the device has yet to say that what it made is
    /// gone.
    Undoes,
}

/// A place as this device goes on with it.
pub(super) struct Making {
    kept: Kept,
    stands: MakeStands,
    /// When to go on, or none while a step runs or there's nothing to do.
    due: Option<Instant>,
    /// Since when its device is out of reach.
    lost: Option<Instant>,
    /// How often undoing it was tried.
    tries: u32,
    /// How often the code went again after a device lost it.
    sends: u32,
    /// The step that runs.
    step: Option<AbortHandle>,
    /// Set once nothing of it is left but how it ended, which you dismiss.
    over: bool,
}

impl Making {
    /// When to go on with it.
    pub(super) fn due(&self) -> Option<Instant> {
        self.due
    }
}

/// What came back for a place.
pub(super) enum Heard {
    /// Its device said how it stands, or couldn't be reached.
    Stands(IdempotencyKey, Result<ActionOutcome, String>),
    /// How much of the code went over.
    Sent(IdempotencyKey, u8),
    /// A device lost the code on its way, and why.
    Lost(IdempotencyKey, String),
    /// The agent's device said whether it can leave.
    Ready(IdempotencyKey, ActionOutcome),
    /// Its device said what stays of it, or couldn't be reached.
    Gone(IdempotencyKey, Result<ActionOutcome, String>),
    /// A container this device made for a move runs. It counts as there once
    /// an agent can start in it.
    There(WorkspaceId, Done),
    /// What the app asked about has been looked at.
    Looked(IdempotencyKey, ActionOutcome),
    /// The place in a move you made by hand has been looked at again.
    Ordered(Box<Ordered>),
}

/// A move you made by hand, whose place is about to be made.
pub(super) struct Ordered {
    key: IdempotencyKey,
    at: AgentAt,
    to: MoveTo,
    stop: bool,
    work: Option<Box<MoveWork>>,
    order: Result<MakeOrder, String>,
}

impl Manager {
    // What this device answers about its own agents and places.

    /// Runs a step of making a place, off the loop.
    pub(super) fn make_step(&self, step: AgentMoveStep, done: Done) {
        let makes = self.makes.clone();
        match step {
            AgentMoveStep::LookAtProject { agent } => {
                let look = self.look_at_project(agent);
                tokio::spawn(async move {
                    let project = look.await.map(Box::new);
                    let _ = done.send(ActionOutcome::ProjectLooked { project });
                });
            }
            AgentMoveStep::CouldMake {
                ask,
                work,
                unproven,
            } => self.could_make(*ask, Comes { work, unproven }, done),
            AgentMoveStep::PackCode { key, agent } => {
                let cwd = self.project_folder(agent);
                tokio::spawn(async move {
                    let outcome = match cwd {
                        Some(cwd) => makes.pack(key, cwd).await,
                        None => refused("The agent isn't in a folder on this device."),
                    };
                    let _ = done.send(outcome);
                });
            }
            AgentMoveStep::Make { key, order } => {
                let place = order.place.clone();
                let mover = self.mover();
                tokio::spawn(async move {
                    let outcome = makes.make(key, *order).await;
                    let made = ActionOutcome::MakeStands {
                        stands: MakeStands::Made,
                    };
                    if outcome == made && place.is_container() {
                        let there = Heard::There(place.workspace, done);
                        mover.tell(Later::Make(Box::new(there)));
                    } else {
                        let _ = done.send(outcome);
                    }
                });
            }
            AgentMoveStep::Unmake { key } => {
                let works = self.moves.works.clone();
                tokio::spawn(async move {
                    // A worktree this move's work landed in isn't a use of
                    // the checkout.
                    works.drop_work(key).await;
                    let _ = done.send(makes.unmake(key).await);
                });
            }
            step => {
                tokio::spawn(async move {
                    let outcome = match step {
                        AgentMoveStep::ReadCode { key, offset, len } => {
                            makes.read(key, offset, len).await
                        }
                        AgentMoveStep::ExpectCode { key, entries } => {
                            makes.expect(key, entries).await
                        }
                        AgentMoveStep::WriteCode { key, offset, data } => {
                            makes.write(key, offset, data).await
                        }
                        AgentMoveStep::DropCode { key } => makes.drop_code(key),
                        _ => refused("That isn't a step of making a place."),
                    };
                    let _ = done.send(outcome);
                });
            }
        }
    }

    /// The folder on this device itself that an agent works in.
    fn project_folder(&self, agent: AgentId) -> Option<PathBuf> {
        match self.checkout(&self.agent_now(agent)?)? {
            Checkout::Folder(cwd) => Some(cwd),
            Checkout::Container { .. } => None,
        }
    }

    /// What this device knows of `project`, less what only a look at its
    /// files tells.
    fn project_known(&self, project: ProjectId) -> Option<ProjectLook> {
        match self.hub.get(&EntityKey::Project(project)) {
            Some(Entity::Project(found)) => Some(ProjectLook {
                project,
                name: found.name,
                remote: found.repo,
                bytes: None,
                files: None,
                sends: false,
                unpushed: false,
                starts: None,
            }),
            _ => None,
        }
    }

    /// What this device knows of the project an agent here works in.
    fn look_at_project(
        &self,
        agent: AgentId,
    ) -> impl Future<Output = Option<ProjectLook>> + Send + 'static {
        let known = self.project_of(agent).and_then(|id| self.project_known(id));
        let cwd = self.project_folder(agent);
        let makes = self.makes.clone();
        async move { Some(makes.look(cwd, known?).await) }
    }

    /// What this device knows of `project` by itself, for an agent on
    /// another one, whose word for it doesn't count. That one never sends
    /// the code.
    pub(super) fn our_project(
        &self,
        project: Option<ProjectId>,
    ) -> impl Future<Output = Option<ProjectLook>> + Send + 'static {
        let named = project.map(|project| {
            self.project_known(project).unwrap_or(ProjectLook {
                project,
                name: String::new(),
                remote: None,
                bytes: None,
                files: None,
                sends: false,
                unpushed: false,
                starts: None,
            })
        });
        let cwd = project.and_then(|project| {
            let here = self.hub.pick(|entity| match entity {
                Entity::Workspace(at)
                    if at.project == Some(project)
                        && at.device == self.device
                        && at.clone.is_none() =>
                {
                    match &at.location {
                        WorkspaceLocation::Folder { path } => Some(PathBuf::from(path)),
                        WorkspaceLocation::Container { .. } => None,
                    }
                }
                _ => None,
            });
            here.into_iter().min()
        });
        let makes = self.makes.clone();
        async move {
            let look = makes.look(cwd, named?).await;
            Some(ProjectLook {
                sends: false,
                ..look
            })
        }
    }

    /// Says what this device could make for an agent whose project isn't
    /// here, once it's clear that the agent could run in it, and where the
    /// work that `comes` with it would land.
    fn could_make(&self, ask: MakeAsk, comes: Comes, done: Done) {
        let to = MoveTo {
            device: self.device,
            account: ask.account,
            model: ask.model.clone(),
            // Only the account and the model are looked at.
            place: AgentPlace::Workspace {
                workspace: WorkspaceId::derive("not made yet"),
            },
            mode: None,
        };
        let spec = match self.spec_here(&to) {
            Ok(spec) => spec,
            Err(reason) => {
                let _ = done.send(refused(reason));
                return;
            }
        };
        let account = match self.hub.get(&EntityKey::Account(ask.account)) {
            Some(Entity::Account(account)) => account,
            _ => {
                let _ = done.send(refused(super::move_agent::NO_ACCOUNT));
                return;
            }
        };
        let in_container = self
            .signs_in(&account, true)
            .and_then(|()| self.tools_in_new(&account));
        let in_folder = self
            .signs_in(&account, false)
            .and_then(|()| self.tools_here(&account, None));
        let check = MoveCheck {
            device: self.hub.device().name.clone(),
            vendor: spec.vendor,
            account: account.label.clone(),
            model: super::move_agent::model_name(ask.model.as_deref(), &account),
            place: String::new(),
            workspace: WorkspaceId::derive("not made yet"),
            mode: Some(maxhq_core::agents::runnable(
                spec.vendor,
                self.default_mode(),
            )),
            container: None,
            room: None,
            work: None,
        };
        let lands = self.lands_in(PathBuf::new(), check.workspace, comes.unproven);
        let device = self.device;
        let limits = self.device_settings().move_limits.in_range();
        let gauge = self.gauge.clone();
        let makes = self.makes.clone();
        tokio::spawn(async move {
            let (offered, load) = tokio::join!(makes.offer(&ask.project), gauge.load());
            let has = rules::Could {
                has_containers: offered.has_containers,
                has_folders: offered.has_folders,
                ..rules::Could::default()
            };
            let option = |could: Could, tools: &Tools, free: Option<u64>| {
                let mut room = MoveRoom {
                    mem_available: load.mem_available,
                    mem_total: load.mem_total,
                    cpu_percent: load.cpu_util.map(percent),
                    cpu_count: load.cpu_count,
                    disk_free: free,
                    os: std::env::consts::OS.to_owned(),
                    arch: std::env::consts::ARCH.to_owned(),
                    cli: tools.cli,
                    signed_in: tools.signed_in,
                    // It's made with the project in it.
                    project: Some(true),
                    short: Vec::new(),
                    limits,
                };
                room.short = rules::shorts_with(&room, &could.place);
                let boxed = could.place.is_container();
                let name = could.place.name().to_owned();
                MakeOption {
                    check: MoveCheck {
                        place: if boxed {
                            "a new worktree in its container".to_owned()
                        } else {
                            name.clone()
                        },
                        workspace: could.place.workspace,
                        container: boxed.then(|| visible(&name)),
                        room: Some(room),
                        ..check.clone()
                    },
                    place: could.place,
                    work: None,
                }
            };
            let container = match offered.container {
                Some(Ok(could)) => Some(match in_container {
                    Ok(tools) => {
                        let landing = lands_in_new(device, &ask.project, &could, &comes, &lands);
                        let landing = landing.await;
                        let mut option = option(could.clone(), &tools, could.free);
                        option.check.work = landing;
                        Ok(option)
                    }
                    Err(reason) => Err(reason),
                }),
                Some(Err(reason)) => Some(Err(reason)),
                None => None,
            };
            let checkout = match (offered.checkout, in_folder) {
                (Ok(could), Ok(tools)) => {
                    let free = match could.parent.clone() {
                        Some(parent) => gauge.disk_free(parent).await,
                        None => None,
                    };
                    let landing = lands_in_new(device, &ask.project, &could, &comes, &lands);
                    let landing = landing.await;
                    let mut option = option(could, &tools, free);
                    option.check.work = landing;
                    Ok(option)
                }
                (Err(reason), _) | (_, Err(reason)) => Err(reason),
            };
            let _ = done.send(offer_of(has, container, checkout));
        });
    }

    /// Whether `account` signs in on this device, or in a container here
    /// when `guest` is set, or why not.
    fn signs_in(
        &self,
        account: &maxhq_protocol::model::Account,
        guest: bool,
    ) -> Result<(), String> {
        let folder = if guest {
            guest_folder(account.vendor, account.id)
        } else {
            PathBuf::from(&account.config_dir)
        };
        let login = self.login_for(account.vendor, account.id, folder, account.login, guest)?;
        if account.vendor == Vendor::Codex {
            self.check_sign_in(&login, guest)?;
        }
        Ok(())
    }

    // What the app asks of the device that runs it.

    /// Answers the app: what a device could make for an agent, or that a
    /// move whose place is being made is off.
    pub(super) fn make_message(&mut self, conn: u64, message: ClientMessage) {
        let key = match &message {
            ClientMessage::LookAtMake { key, .. } | ClientMessage::StopMaking { key, .. } => *key,
            _ => return,
        };
        match self.keys.begin(key, conn) {
            Seen::New => {}
            Seen::Running => return,
            Seen::Done(outcome) => return self.tell(conn, outcome.message(key)),
        }
        let home = self.device;
        if self.agent_tools.peers.home().unwrap_or(home) != home {
            return self.finish(key, Outcome::Action(refused(NOT_HOME)));
        }
        match message {
            ClientMessage::LookAtMake {
                agent,
                from,
                to,
                account,
                model,
                ..
            } => {
                if from == to {
                    return self.finish(key, Outcome::Action(refused(ALREADY_THERE)));
                }
                let at = AgentAt {
                    device: from,
                    agent,
                };
                let mover = self.mover();
                tokio::spawn(async move {
                    let outcome = match mover.look_at_make(at, to, account, model).await {
                        Ok(makes) => ActionOutcome::CouldMake {
                            offer: Box::new(makes.offer),
                        },
                        Err(reason) => refused(reason),
                    };
                    mover.tell(Later::Make(Box::new(Heard::Looked(key, outcome))));
                });
            }
            ClientMessage::StopMaking { making, .. } => {
                let outcome = self.stop_making(making);
                self.finish(key, Outcome::Action(outcome));
            }
            _ => {}
        }
    }

    /// Has the `place` you picked for a move by hand made, once its device
    /// said it still would. `work` is what you saw become of the work in the
    /// agent's folder. Answers why not.
    pub(super) fn order_by_hand(
        &mut self,
        key: IdempotencyKey,
        at: AgentAt,
        to: MoveTo,
        stop: bool,
        (place, work): (NewPlace, Option<Box<MoveWork>>),
    ) -> Option<ActionOutcome> {
        let home = self.device;
        if self.agent_tools.peers.home().unwrap_or(home) != home {
            return Some(refused(NOT_HOME));
        }
        if at.device == to.device {
            return Some(refused(ALREADY_THERE));
        }
        if self.moves_now(at) {
            return Some(refused(MOVING_ALREADY));
        }
        let to = to_place(&to, &place);
        let mover = self.mover();
        tokio::spawn(async move {
            let order = mover.order_for(&to, &place, at).await;
            let ordered = Ordered {
                key,
                at,
                to,
                stop,
                work,
                order,
            };
            mover.tell(Later::Make(Box::new(Heard::Ordered(Box::new(ordered)))));
        });
        None
    }

    fn ordered(&mut self, ordered: Ordered) {
        let Ordered {
            key,
            at,
            to,
            stop,
            work,
            order,
        } = ordered;
        let began = order.and_then(|order| {
            if self.moves_now(at) {
                return Err(MOVING_ALREADY.to_owned());
            }
            // You chose where it goes, so a move of its own gives way.
            self.give_way(at);
            let device = to.device;
            self.begin_making(key, at, device, order, By::Hand { to, stop, work })
        });
        let outcome = began.map_or_else(refused, |()| ActionOutcome::Done);
        self.finish(key, Outcome::Action(outcome));
    }

    /// Calls off a move whose place is being made, or stops showing how one
    /// ended.
    fn stop_making(&mut self, key: IdempotencyKey) -> ActionOutcome {
        let Some(making) = self.moves.making.get(&key) else {
            return refused(NOT_MAKING);
        };
        if making.over {
            self.moves.making.remove(&key);
            self.publish_controls();
            return ActionOutcome::Done;
        }
        if matches!(making.kept.stage, Stage::Goes) {
            return refused("The agent is moving there now.");
        }
        self.making_failed(key, STOPPED);
        // You know that you stopped it.
        if self
            .moves
            .making
            .get(&key)
            .is_some_and(|making| making.over)
        {
            self.moves.making.remove(&key);
        }
        self.publish_controls();
        ActionOutcome::Done
    }

    // Having a place made.

    /// Has the place you said yes to made for the agent `at`. The move goes
    /// on by `by` once it's there.
    pub(super) fn begin_making(
        &mut self,
        key: IdempotencyKey,
        at: AgentAt,
        to: DeviceId,
        order: MakeOrder,
        by: By,
    ) -> Result<(), String> {
        let kept = Kept {
            key,
            at,
            to,
            order,
            by,
            stage: Stage::Makes,
        };
        self.db
            .put_making(key, &kept)
            .map_err(|err| format!("MaxHQ couldn't keep what to make: {err}"))?;
        // How an earlier move of this agent ended is old news now.
        self.moves
            .making
            .retain(|_, making| !(making.over && making.kept.at == at));
        let name = self.booked_name(to);
        info!(%key, agent = %at.agent, device = name, "having a place made for a move");
        self.moves.making.insert(key, self.going_on(kept));
        self.publish_controls();
        Ok(())
    }

    fn going_on(&self, kept: Kept) -> Making {
        Making {
            stands: match kept.stage {
                Stage::Makes | Stage::Undoes => MakeStands::Making {
                    step: "Starting".to_owned(),
                    done: 0,
                    of: 0,
                    percent: None,
                },
                Stage::Made | Stage::Goes => MakeStands::Made,
            },
            kept,
            due: Some(self.clock.now()),
            lost: None,
            tries: 0,
            sends: 0,
            step: None,
            over: false,
        }
    }

    /// Whether a place is being made for a move of the agent `at`.
    pub(super) fn makes_for(&self, at: AgentAt) -> bool {
        let on = |making: &&Making| !making.over && making.kept.stage != Stage::Undoes;
        let mut all = self.moves.making.values().filter(on);
        all.any(|making| making.kept.at == at)
    }

    /// Whether a place is made for a move of `at` that you or a tool made,
    /// which another one doesn't replace.
    pub(super) fn made_by_hand(&self, at: AgentAt) -> bool {
        self.moves.making.values().any(|making| {
            let kept = &making.kept;
            let by_hand = matches!(kept.by, By::Hand { .. } | By::Call { .. });
            // One that goes has the mover's own word for it.
            let on = !making.over && matches!(kept.stage, Stage::Makes | Stage::Made);
            by_hand && on && kept.at == at
        })
    }

    /// Whether the move `key` still waits for its place, or none when no
    /// place is made for it.
    pub(super) fn waits_for_place(&self, key: IdempotencyKey) -> Option<bool> {
        let making = self.moves.making.get(&key)?;
        (!making.over).then_some(!matches!(making.kept.stage, Stage::Made | Stage::Goes))
    }

    /// What's made first for a move of `lead` here that you let go, in a few
    /// words, or none when nothing is.
    pub(super) fn making_first(&self, lead: AgentId) -> Option<String> {
        let making = self.moves.making.get(&self.own_plan_key(lead)?)?;
        Some(visible(&rules::what(&making.kept.order.place)))
    }

    /// What's being made and how it stands, as the apps show it.
    pub(super) fn makings_shown(&self) -> Vec<MoveMaking> {
        let shown = self.moves.making.iter().filter(|(_, making)| {
            making.over || matches!(making.kept.stage, Stage::Makes | Stage::Made)
        });
        shown
            .map(|(key, making)| MoveMaking {
                key: *key,
                agent: making.kept.at,
                to: making.kept.to,
                place: making.kept.order.place.clone(),
                stands: making.stands.clone(),
            })
            .collect()
    }

    fn set_stage(&mut self, key: IdempotencyKey, stage: Stage) {
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.kept.stage = stage;
        if let Err(err) = self.db.put_making(key, &making.kept) {
            warn!(%err, %key, "couldn't keep how a move's place stands");
        }
    }

    /// Goes on with each place that's due.
    pub(super) fn makings_due(&mut self) {
        let now = self.clock.now();
        let due = |making: &Making| making.due.is_some_and(|due| due <= now);
        let keys: Vec<IdempotencyKey> = (self.moves.making.iter())
            .filter(|(_, making)| due(making))
            .map(|(key, _)| *key)
            .collect();
        for key in keys {
            self.go_on_making(key);
        }
    }

    fn go_on_making(&mut self, key: IdempotencyKey) {
        let mover = self.mover();
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.due = None;
        let Kept {
            at,
            to,
            order,
            by,
            stage,
            ..
        } = making.kept.clone();
        let sends = order.place.code == CodeFrom::Device;
        let relay = making.stands == MakeStands::WantsCode && sends;
        let probes = matches!(by, By::Hand { stop: false, .. } | By::Call { .. });
        let task = match stage {
            Stage::Goes => return,
            Stage::Made if matches!(by, By::Hand { stop: true, .. }) => {
                return self.go_by_hand(key);
            }
            Stage::Made if probes => tokio::spawn(async move {
                let look = AgentMoveStep::Look { agent: at.agent };
                let said = match mover.try_step(at.device, look).await {
                    Ok(outcome) => outcome,
                    Err(Unreachable(reason)) => refused(reason),
                };
                mover.tell(Later::Make(Box::new(Heard::Ready(key, said))));
            }),
            Stage::Makes | Stage::Made => tokio::spawn(async move {
                let sent = if relay {
                    mover.send_code(key, at, to).await
                } else {
                    Ok(())
                };
                let heard = match sent {
                    Err(Broke::Again(reason)) => Heard::Lost(key, reason),
                    Err(Broke::Over(reason)) => Heard::Stands(key, Ok(refused(reason))),
                    Ok(()) => {
                        let order = Box::new(order);
                        let make = AgentMoveStep::Make { key, order };
                        let said = mover.try_step(to, make).await;
                        Heard::Stands(key, said.map_err(|Unreachable(reason)| reason))
                    }
                };
                mover.tell(Later::Make(Box::new(heard)));
            }),
            Stage::Undoes => tokio::spawn(async move {
                if sends {
                    let _ = mover
                        .try_step(at.device, AgentMoveStep::DropCode { key })
                        .await;
                }
                let said = mover.try_step(to, AgentMoveStep::Unmake { key }).await;
                let said = said.map_err(|Unreachable(reason)| reason);
                mover.tell(Later::Make(Box::new(Heard::Gone(key, said))));
            }),
        };
        if let Some(making) = self.moves.making.get_mut(&key) {
            making.step = Some(task.abort_handle());
        }
    }

    /// Takes in what came back for a place.
    pub(super) fn make_heard(&mut self, heard: Heard) {
        match heard {
            Heard::Looked(key, outcome) => self.finish(key, Outcome::Action(outcome)),
            Heard::Ordered(ordered) => self.ordered(*ordered),
            Heard::There(workspace, done) => {
                // The link to its guest shows here a moment after it's up,
                // and a move that came before that would be refused.
                let stands = if self.link_up(workspace) {
                    MakeStands::Made
                } else {
                    MakeStands::Making {
                        step: "Waiting for the guest".to_owned(),
                        done: 0,
                        of: 0,
                        percent: None,
                    }
                };
                let _ = done.send(ActionOutcome::MakeStands { stands });
            }
            Heard::Sent(key, percent) => {
                if let Some(making) = self.moves.making.get_mut(&key)
                    && making.kept.stage == Stage::Makes
                {
                    making.stands = MakeStands::Making {
                        step: "Sending the project".to_owned(),
                        done: 0,
                        of: 0,
                        percent: Some(percent),
                    };
                    self.publish_controls();
                }
            }
            Heard::Lost(key, reason) => self.code_lost(key, &reason),
            Heard::Stands(key, said) => self.place_stands(key, said),
            Heard::Ready(key, said) => self.agent_ready(key, &said),
            Heard::Gone(key, said) => self.place_gone(key, said),
        }
    }

    /// Has the code go again when a device lost it on its way, as one whose
    /// `maxd` restarted does, but not for ever.
    fn code_lost(&mut self, key: IdempotencyKey, reason: &str) {
        let again = self.clock.now() + ASK_EVERY;
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.step = None;
        if making.kept.stage != Stage::Makes {
            return;
        }
        making.sends += 1;
        if making.sends >= STARTS {
            return self.making_failed(key, reason);
        }
        // Its device says what it wants first, and goes on with it then.
        making.stands = MakeStands::Making {
            step: "Sending the project".to_owned(),
            done: 0,
            of: 0,
            percent: None,
        };
        making.due = Some(again);
    }

    /// Hears how a place stands from the device that makes it.
    fn place_stands(&mut self, key: IdempotencyKey, said: Result<ActionOutcome, String>) {
        let now = self.clock.now();
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.step = None;
        if !matches!(making.kept.stage, Stage::Makes | Stage::Made) {
            return;
        }
        let made = making.kept.stage == Stage::Made;
        let stands = match said {
            Ok(ActionOutcome::MakeStands { stands }) => stands,
            Ok(other) => {
                let reason = failure(&other);
                return self.making_failed(key, &reason);
            }
            Err(reason) => {
                let lost = *making.lost.get_or_insert(now);
                // Once it's there, the move itself finds out.
                if !made && now.saturating_duration_since(lost) >= GIVE_UP {
                    return self.making_failed(key, &reason);
                }
                making.due = Some(now + TRY_AGAIN);
                return;
            }
        };
        making.lost = None;
        match stands {
            MakeStands::Ended { reason } => self.making_failed(key, &reason),
            // It was there before, and only hears that it's still wanted.
            _ if made => making.due = Some(now + KEEP_EVERY),
            MakeStands::Made => {
                making.stands = MakeStands::Made;
                // An agent that moves itself goes when its turn ends, and the
                // others as soon as they can.
                let own = matches!(making.kept.by, By::Own | By::Away);
                making.due = Some(if own { now + KEEP_EVERY } else { now });
                self.set_stage(key, Stage::Made);
                info!(%key, "the place for a move is there");
                self.publish_controls();
            }
            stands => {
                let wants = stands == MakeStands::WantsCode;
                making.due = Some(if wants { now } else { now + ASK_EVERY });
                if making.stands != stands {
                    making.stands = stands;
                    self.publish_controls();
                }
            }
        }
    }

    /// Hears whether an agent whose place is there can leave. One that works
    /// goes when it's done.
    fn agent_ready(&mut self, key: IdempotencyKey, said: &ActionOutcome) {
        let now = self.clock.now();
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.step = None;
        if making.kept.stage != Stage::Made {
            return;
        }
        match said {
            ActionOutcome::Departed { .. } => self.go_by_hand(key),
            ActionOutcome::UnknownAgent => {
                self.making_failed(key, "The agent isn't there any more.")
            }
            _ => making.due = Some(now + ASK_EVERY),
        }
    }

    /// Runs the move you made by hand or a tool asked for, whose place is
    /// there now.
    fn go_by_hand(&mut self, key: IdempotencyKey) {
        let Some(making) = self.moves.making.get(&key) else {
            return;
        };
        let at = making.kept.at;
        let (to, stop, saw, call) = match making.kept.by.clone() {
            By::Hand { to, stop, work } => (to, stop, work, false),
            By::Call { to, work } => (to, false, work, true),
            By::Own | By::Away => return,
        };
        let saw = saw.map(|work| *work);
        self.set_stage(key, Stage::Goes);
        self.publish_controls();
        let answers = if call {
            key
        } else {
            super::held::internal_key()
        };
        if let Some(outcome) = self.move_agent(answers, at, to, stop, saw, Some(key)) {
            self.move_ran(at, &outcome);
            if call {
                self.finish(key, Outcome::Action(outcome));
            }
        }
    }

    /// Hears how a move by hand or by a tool went, when its place was made
    /// for it.
    pub(super) fn move_ran(&mut self, at: AgentAt, outcome: &ActionOutcome) {
        let goes = |making: &&Making| {
            let by_hand = matches!(making.kept.by, By::Hand { .. } | By::Call { .. });
            by_hand && making.kept.at == at && making.kept.stage == Stage::Goes
        };
        let Some(key) = self
            .moves
            .making
            .values()
            .find(goes)
            .map(|one| one.kept.key)
        else {
            return;
        };
        match outcome {
            ActionOutcome::Started { .. } => self.making_done(key),
            other => {
                let reason = failure(other);
                self.making_failed(key, &reason);
            }
        }
    }

    /// Notes that the move `key` now runs to the place made for it, or that
    /// it waits again.
    pub(super) fn making_goes(&mut self, key: IdempotencyKey, goes: bool) {
        if self.waits_for_place(key) == Some(false) {
            self.set_stage(key, if goes { Stage::Goes } else { Stage::Made });
            if let Some(making) = self.moves.making.get_mut(&key) {
                making.due = (!goes).then(|| self.clock.now() + KEEP_EVERY);
            }
            self.publish_controls();
        }
    }

    /// Forgets a place whose agent is there. It's an ordinary workspace now.
    pub(super) fn making_done(&mut self, key: IdempotencyKey) {
        if self.moves.making.remove(&key).is_some() {
            self.drop_making_row(key);
            self.publish_controls();
        }
    }

    fn drop_making_row(&self, key: IdempotencyKey) {
        if let Err(err) = self.db.remove_making(key) {
            warn!(%err, %key, "couldn't forget a move's place");
        }
    }

    /// Ends the move a place was for, since `reason` came up, and has what
    /// was made taken away. Whoever asked for the move hears why.
    fn making_failed(&mut self, key: IdempotencyKey, reason: &str) {
        let Some(making) = self.moves.making.get(&key) else {
            return;
        };
        let (at, to) = (making.kept.at, making.kept.to);
        let by = making.kept.by.clone();
        let name = self.booked_name(to);
        info!(%key, reason, "a move's place is off");
        match by {
            By::Own => self.stays(at.agent, &name, reason),
            By::Away => self.away_stays(at, reason),
            By::Call { .. } => self.finish(key, Outcome::Action(refused(reason))),
            By::Hand { .. } => {
                let why = sentence(&visible(reason));
                if let Some(making) = self.moves.making.get_mut(&key) {
                    making.stands = MakeStands::Ended {
                        reason: why.clone(),
                    };
                }
                if at.device == self.device {
                    self.notice_at(
                        at.agent,
                        NoticeLevel::Warning,
                        &format!("This agent didn't move to {name}. {why}"),
                    );
                }
            }
        }
        self.unmake(key);
    }

    /// Has what was made for the move `key` taken away, if anything was. The
    /// move itself is off already.
    pub(super) fn unmake(&mut self, key: IdempotencyKey) {
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        if making.over || making.kept.stage == Stage::Undoes {
            return;
        }
        if let Some(step) = making.step.take() {
            step.abort();
        }
        making.due = Some(self.clock.now());
        making.over = matches!(making.stands, MakeStands::Ended { .. });
        self.set_stage(key, Stage::Undoes);
        self.publish_controls();
    }

    /// The same for every move of the agent `at`, which is gone or which you
    /// move elsewhere.
    pub(super) fn unmake_for(&mut self, at: AgentAt) {
        let keys: Vec<IdempotencyKey> = (self.moves.making.values())
            .filter(|making| making.kept.at == at && making.kept.stage != Stage::Undoes)
            .map(|making| making.kept.key)
            .collect();
        for key in keys {
            self.unmake(key);
        }
    }

    /// Hears whether what was made is gone, and says what stays.
    fn place_gone(&mut self, key: IdempotencyKey, said: Result<ActionOutcome, String>) {
        let now = self.clock.now();
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        making.step = None;
        let left = match said {
            Ok(ActionOutcome::Unmade { left }) => left,
            // A device that has no word for it made nothing.
            Ok(_) => None,
            Err(reason) => {
                making.tries += 1;
                if making.tries < UNDO_TRIES {
                    making.due = Some(now + UNDO_EVERY);
                    return;
                }
                warn!(%key, reason, "couldn't have a move's place taken away");
                None
            }
        };
        self.drop_making_row(key);
        let Some(making) = self.moves.making.get_mut(&key) else {
            return;
        };
        let (at, to, over) = (making.kept.at, making.kept.to, making.over);
        if let Some(left) = left.map(|left| visible(&left)) {
            let name = self.booked_name(to);
            let said = |reason: &str| reason.contains(&left);
            match self
                .moves
                .making
                .get_mut(&key)
                .map(|making| &mut making.stands)
            {
                Some(MakeStands::Ended { reason }) if !said(reason) => {
                    *reason = format!("{reason} {left}");
                }
                _ => {}
            }
            if at.device == self.device {
                self.notice_at(
                    at.agent,
                    NoticeLevel::Warning,
                    &format!("Something MaxHQ made on {name} for a move is still there. {left}"),
                );
            }
        }
        if !over {
            self.moves.making.remove(&key);
        }
        self.publish_controls();
    }

    /// Takes the places that were being made back after a restart of `maxd`.
    /// One whose move isn't kept any more is taken away. The moves of agents
    /// here and elsewhere are read first.
    pub(super) fn restore_makings(&mut self) {
        let rows: Vec<Kept> = match self.db.makings() {
            Ok(rows) => rows,
            Err(err) => return warn!(%err, "couldn't read the places that moves make"),
        };
        for kept in rows {
            let key = kept.key;
            let lives = match &kept.by {
                By::Own => self.own_plan_key(kept.at.agent) == Some(key),
                By::Away => self.away_plan_key(kept.at) == Some(key),
                // Nothing says how far one that ran got, so it isn't run
                // again. If its agent is there, that device keeps the place.
                By::Hand { .. } | By::Call { .. } => kept.stage != Stage::Goes,
            };
            let undoes = kept.stage == Stage::Undoes;
            let by_hand = matches!(kept.by, By::Hand { .. });
            let mut making = self.going_on(kept);
            if !lives && !undoes && by_hand {
                making.stands = MakeStands::Ended {
                    reason: UNSURE.to_owned(),
                };
            }
            self.moves.making.insert(key, making);
            if !lives && !undoes {
                self.unmake(key);
            }
        }
        // And a move whose place nobody makes can't go on.
        let lost: Vec<(AgentId, DeviceId)> = (self.held.iter())
            .filter_map(|(lead, held)| match &held.leaving {
                Some(Leaving::Waits { plan })
                    if plan.makes && !self.moves.making.contains_key(&plan.key) =>
                {
                    Some((*lead, plan.to.device))
                }
                _ => None,
            })
            .collect();
        for (lead, to) in lost {
            let name = self.booked_name(to);
            self.stays(lead, &name, FORGOTTEN);
        }
        self.publish_controls();
    }

    /// The key of the move that an agent here waits to make or makes.
    fn own_plan_key(&self, lead: AgentId) -> Option<IdempotencyKey> {
        match &self.held.get(&lead)?.leaving {
            Some(Leaving::Waits { plan } | Leaving::Goes { plan }) => Some(plan.key),
            _ => None,
        }
    }
}

/// What a device offers, the one it recommends first, or why there's
/// nothing it could make.
fn offer_of(
    has: rules::Could,
    container: Option<Result<MakeOption, String>>,
    checkout: Result<MakeOption, String>,
) -> ActionOutcome {
    let could = rules::Could {
        container: matches!(container, Some(Ok(_))),
        checkout: checkout.is_ok(),
        ..has
    };
    let (container_first, why) = rules::recommend(could);
    let (container, no_container) = match container {
        Some(Ok(option)) => (Some(option), None),
        Some(Err(reason)) => (None, Some(reason)),
        None => (None, None),
    };
    let (checkout, no_checkout) = match checkout {
        Ok(option) => (Some(option), None),
        Err(reason) => (None, Some(reason)),
    };
    let mut options: Vec<MakeOption> = container.into_iter().chain(checkout).collect();
    if !container_first {
        options.reverse();
    }
    if !options.is_empty() {
        let offer = Box::new(MakeOffer { options, why });
        return ActionOutcome::CouldMake { offer };
    }
    let checkout = sentence(&no_checkout.unwrap_or_default());
    refused(match no_container {
        Some(reason) if !checkout.contains(reason.trim_end_matches('.')) => {
            format!(
                "{checkout} A container there doesn't work either: {}",
                sentence(&reason)
            )
        }
        _ => checkout,
    })
}

impl Makes {
    /// The place of the kind you picked, or the recommended one.
    pub(super) fn pick(&self, container: Option<bool>) -> Option<&MakeOption> {
        let wanted = |option: &&MakeOption| {
            container.is_none_or(|container| option.place.is_container() == container)
        };
        self.offer.options.iter().find(wanted)
    }

    /// What's made for `place`.
    pub(super) fn order(&self, place: &NewPlace) -> MakeOrder {
        MakeOrder {
            ask: self.ask.clone(),
            place: place.clone(),
        }
    }
}

/// Where a move to the workspace `place` becomes goes.
pub(super) fn to_place(to: &MoveTo, place: &NewPlace) -> MoveTo {
    MoveTo {
        place: AgentPlace::Workspace {
            workspace: place.workspace,
        },
        ..to.clone()
    }
}

/// Every name in an offer made fit to show, since a project's and a
/// folder's come from places an agent can write in.
pub(super) fn shown(mut offer: MakeOffer) -> MakeOffer {
    for option in &mut offer.options {
        match &mut option.place.kind {
            PlaceKind::Container {
                name, image, pool, ..
            } => {
                for text in [name, image, pool] {
                    *text = visible(text);
                }
            }
            PlaceKind::Checkout { folder } => *folder = visible(folder),
        }
        if let CodeFrom::Remote { url } = &mut option.place.code {
            *url = visible(url);
        }
        option.check.place = visible(&option.check.place);
        let work = option.work.take();
        option.work = work.map(|work| Box::new(move_work::shown(*work)));
    }
    offer
}

/// Where the work that `comes` with an agent would land once the place this
/// device `could` make of `project` is there: in a worktree beside a new
/// checkout, or in the work folder of a new container, where its guest
/// makes one for the agent. `lands` is where work lands in any checkout
/// here.
fn lands_in_new(
    device: DeviceId,
    project: &ProjectLook,
    could: &Could,
    comes: &Comes,
    lands: &Where,
) -> impl Future<Output = Option<Box<WorkLanding>>> + Send + 'static {
    let look = comes.work.clone();
    let (folder, home) = match &could.place.kind {
        PlaceKind::Container { .. } => {
            let work = PathBuf::from(crate::recipe::WORK);
            (work.clone(), Home::Container(work))
        }
        PlaceKind::Checkout { folder } => {
            let holder = match &lands.home {
                Home::Device { holder, .. } => holder.clone(),
                Home::Container(_) => String::new(),
            };
            // What the project goes by once the checkout is there.
            let project = names::project(device, folder, project.remote.as_deref()).name;
            (PathBuf::from(folder), Home::Device { holder, project })
        }
    };
    let at = Where {
        folder,
        home,
        ..lands.clone()
    };
    let new = NewCheckout {
        bytes: project.bytes.unwrap_or_default(),
        files: project.files.unwrap_or_default(),
        // A clone of the remote starts where its own does.
        starts: could.starts.clone().or_else(|| project.starts.clone()),
        whole: could.place.code == CodeFrom::Device && project.unpushed,
    };
    async move {
        let look = look?;
        let landing = worktrees::blocking(move || landing_in_new(&look, &at, &new)).await;
        Some(Box::new(landing.unwrap_or_else(|reason| WorkLanding {
            stays: Some(WorkStays::Failed { reason }),
            ..WorkLanding::default()
        })))
    }
}

impl There {
    /// The same for a device that `said` earlier whether the agent's folder
    /// has work, in case it's too old to say more now.
    pub(super) fn or_said(mut self, said: Option<bool>) -> Self {
        self.looked = self.looked.or_said(said);
        let Some(makes) = &mut self.makes else {
            return self;
        };
        if self.looked.unsaved == Some(false) {
            for option in &mut makes.offer.options {
                option.work = None;
            }
        }
        let first = makes.offer.options.first();
        self.looked.work = first.and_then(|option| option.work.as_deref().cloned());
        self
    }
}

impl Mover {
    /// What `device` is like for the agent `at`, which goes there: the place
    /// it named, its project's, or one that could be made when its project
    /// isn't there at all. `whose` says who knows the project.
    pub(super) async fn look_or_make(
        &self,
        at: AgentAt,
        device: DeviceId,
        name: &str,
        mut asked: Destination,
        (keeps, tells): (&Keeps, bool),
        whose: Whose,
    ) -> Result<There, String> {
        // What an agent elsewhere asks for, its device asks for.
        let unproven = matches!(whose, Whose::Ours(_));
        if asked.place.is_none() && keeps.project.is_some() {
            let offers: Offers = self.offers(device).await?;
            let account = asked.account;
            let account = account.map_or_else(|| offers.account(keeps, name, tells), Ok)?;
            let place = offers.place(keeps, name, tells);
            match (place, offers.lacks(keeps)) {
                (Err(none), Some(_)) => {
                    let made = self.could_make(at, device, account, asked.model, whose);
                    let (makes, unsaved) = made.await.map_err(|reason| match reason {
                        Some(reason) => format!("{none} MaxHQ can't make one either. {reason}"),
                        None => none,
                    })?;
                    return makes.found(device, unsaved);
                }
                (place, _) => {
                    asked.account = Some(account);
                    asked.place = Some(place?);
                }
            }
        }
        let there = self.look_there(at, device, name, asked, (keeps, tells), unproven);
        let (to, looked) = there.await?;
        Ok(There {
            to,
            looked,
            makes: None,
        })
    }

    /// Where a tool moves the agent `at` to, with its project's place when
    /// it named none. `keeps` is what this device knows of an agent here.
    pub(super) async fn where_to(
        &self,
        at: AgentAt,
        device: DeviceId,
        name: &str,
        asked: Destination,
        keeps: Option<Keeps>,
    ) -> Result<There, String> {
        let keeps = match (keeps, &asked.place) {
            (Some(keeps), _) => keeps,
            (None, Some(_)) => Keeps {
                vendor: Vendor::Claude,
                label: String::new(),
                project: None,
            },
            // Its own device says which project it works in.
            (None, None) => {
                let project = self.project_at(at).await;
                let project = project.ok_or("Give a `workspace` or a `folder` there.")?;
                Keeps {
                    vendor: Vendor::Claude,
                    label: String::new(),
                    project: Some((project.project, visible(&project.name))),
                }
            }
        };
        self.look_or_make(at, device, name, asked, (&keeps, true), Whose::Agent)
            .await
    }

    /// What the device the agent `at` is on knows of its project, or none
    /// when it's in none or that device is too old to say.
    async fn project_at(&self, at: AgentAt) -> Option<Box<ProjectLook>> {
        let look = AgentMoveStep::LookAtProject { agent: at.agent };
        match self.step(at.device, look).await {
            ActionOutcome::ProjectLooked { project } => project,
            _ => None,
        }
    }

    /// What `device` could make for the agent `at`, with what becomes of the
    /// work in its folder in each place and whether there is any, or why
    /// nothing. The reason is none when it's too old to say, or the agent is
    /// in no project.
    async fn could_make(
        &self,
        at: AgentAt,
        device: DeviceId,
        account: AccountId,
        model: Option<String>,
        whose: Whose,
    ) -> Result<(Makes, Option<bool>), Option<String>> {
        let unproven = matches!(whose, Whose::Ours(_));
        let (project, found) = match whose {
            Whose::Ours(project) => (project, self.look_at_work(at, Vec::new()).await),
            Whose::Agent => {
                let found = self.look_at_work(at, Vec::new());
                let (project, found) = tokio::join!(self.project_at(at), found);
                (project.map(|project| *project), found)
            }
        };
        let ask = MakeAsk {
            project: project.ok_or(None)?,
            account,
            model,
        };
        let found = found.map_err(Some)?;
        let step = AgentMoveStep::CouldMake {
            ask: Box::new(ask.clone()),
            work: found.look.clone(),
            unproven,
        };
        let mut offer = match self.step(device, step).await {
            ActionOutcome::CouldMake { offer } if !offer.options.is_empty() => *offer,
            ActionOutcome::Refused { reason } if reason == TOO_OLD => return Err(None),
            ActionOutcome::CouldMake { .. } => return Err(None),
            other => return Err(Some(failure(&other))),
        };
        for option in &mut offer.options {
            let landing = option.check.work.take();
            let becomes = self.becomes(at, &found, landing.as_deref()).await;
            option.work = becomes.map_err(Some)?.0.map(Box::new);
        }
        let offer = shown(offer);
        Ok((Makes { ask, offer }, found.unsaved))
    }

    /// What the app's Move to dialog asks: what `device` could make for the
    /// agent `at`.
    async fn look_at_make(
        &self,
        at: AgentAt,
        device: DeviceId,
        account: AccountId,
        model: Option<String>,
    ) -> Result<Makes, String> {
        let made = self.could_make(at, device, account, model, Whose::Agent);
        let made = made.await.map_err(|reason| {
            reason.unwrap_or_else(|| {
                "MaxHQ is older there and can't make a place for the agent, or the agent is in no \
                 project. Pick a folder there instead."
                    .to_owned()
            })
        });
        made.map(|(makes, _)| makes)
    }

    /// Has the place in your yes looked at again for the app, which sends
    /// only the place itself, so what's asked is the same as before.
    pub(super) async fn order_for(
        &self,
        to: &MoveTo,
        place: &NewPlace,
        at: AgentAt,
    ) -> Result<MakeOrder, String> {
        let makes = self
            .look_at_make(at, to.device, to.account, to.model.clone())
            .await?;
        let same = |option: &&MakeOption| place.same_as(&option.place);
        let found = makes.offer.options.iter().find(same);
        let found = found.ok_or("That device would make something else by now. Look again.")?;
        Ok(makes.order(&found.place))
    }

    /// Takes the project's code to the device that makes its place, from the
    /// one the agent is on.
    async fn send_code(
        &self,
        key: IdempotencyKey,
        was: AgentAt,
        to: DeviceId,
    ) -> Result<(), Broke> {
        let pack = AgentMoveStep::PackCode {
            key,
            agent: was.agent,
        };
        let entries = match self.patient(was.device, pack, PACK_WITHIN).await? {
            ActionOutcome::CodePacked { entries } => entries,
            other => return Err(Broke::Over(failure(&other))),
        };
        let total = entries
            .iter()
            .fold(0u64, |sum, entry| sum.saturating_add(entry.size));
        let expect = AgentMoveStep::ExpectCode { key, entries };
        let at = match self.patient(to, expect, PART_WITHIN).await? {
            ActionOutcome::WorkTaken { next, window_end } => (next, window_end),
            // One whose `maxd` restarted waits for it only once it's asked
            // to go on.
            other => return Err(Broke::Again(failure(&other))),
        };
        info!(%key, bytes = total, "sending a project to the device an agent moves to");
        let step = |part| match part {
            Part::Read { offset, len } => AgentMoveStep::ReadCode { key, offset, len },
            Part::Write { offset, data } => AgentMoveStep::WriteCode { key, offset, data },
        };
        let mut told = None;
        let tell = |at: u64| {
            let percent = u8::try_from(at.saturating_mul(100) / total.max(1)).unwrap_or(100);
            if told != Some(percent) {
                told = Some(percent);
                self.tell(Later::Make(Box::new(Heard::Sent(key, percent))));
            }
        };
        self.hand_over((was.device, to), total, at, step, tell)
            .await?;
        let _ = self
            .try_step(was.device, AgentMoveStep::DropCode { key })
            .await;
        Ok(())
    }
}

impl Makes {
    /// The move to the first place it offers. `unsaved` says whether the
    /// agent's folder has work that isn't pushed.
    fn found(self, device: DeviceId, unsaved: Option<bool>) -> Result<There, String> {
        let first = self.offer.options.first().ok_or(NO_PLACE)?;
        let to = MoveTo {
            device,
            account: self.ask.account,
            model: self.ask.model.clone(),
            place: AgentPlace::Workspace {
                workspace: first.place.workspace,
            },
            mode: None,
        };
        Ok(There {
            to,
            looked: Looked {
                check: Box::new(rules::seen(&first.check)),
                unsaved,
                work: first.work.as_deref().cloned(),
                has: Vec::new(),
            },
            makes: Some(self),
        })
    }
}

/// The places being made, by their moves' keys.
pub(super) type Makings = BTreeMap<IdempotencyKey, Making>;
