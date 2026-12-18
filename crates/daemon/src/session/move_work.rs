// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The work in an agent's folder, taken along when the agent moves to
//! another device: its commits that aren't pushed and its changes that
//! aren't committed. `crate::work` packs and lands it, and this says when.
//!
//! Before you answer, the device the agent leaves says what there is, and
//! the one it goes to says where that would land, so the card names both.
//! Right before the agent leaves both are asked again, and a move that would
//! do something you didn't see stops there, with the agent still running.
//!
//! Once the agent stopped, its work is packed and goes over in parts, from
//! one of your devices to the other through the one that runs the move.
//! Nothing is pushed anywhere. The other device unpacks it into a worktree of its own
//! and reads it back. Only when that holds what was packed does the new
//! agent start there, and only then is the old one settled. Whatever goes
//! wrong before that clears what's on the other device. The old folder
//! stays as it was either way: work that's been copied isn't pushed, so a
//! worktree kept for it stays kept.
//!
//! A device that asks for the move of its own agent, as `move_away` says,
//! may have been broken into, and then everything above is only its word. So
//! nothing it says is taken for another device's or longer than a card has
//! room for. The device that runs the move holds the pack to the limit of
//! the one the work goes to, and to the branch and the ignored files on the
//! card. A card that showed no work lets none along, and neither does a
//! standing yes. There it lands on a branch of its own, and none of its
//! files run because you trusted the project's. No work from another device
//! starts the project's setup command, which would run outside the sandbox.
//! Work that comes out of a container into a folder lands the same way,
//! since an agent in there made it. `move_boxed` has the steps that run in
//! a container.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use maxhq_core::moving::work as rules;
use maxhq_protocol::agents::{AgentAt, AgentMoveStep, MoveCheck, MoveLimits, MoveTo};
use maxhq_protocol::guest::WorkStep;
use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey, ProjectId, WorkspaceId};
use maxhq_protocol::message::{ActionOutcome, AgentPlace, ClientMessage};
use maxhq_protocol::work::{
    MoveWork, WorkLanding, WorkLook, WorkPlace, WorkStays, WorkWarning, MAX_WORK_PART,
};
use maxhq_protocol::worktrees::ProjectWorktrees;
use tokio::sync::oneshot;
use tracing::info;

use super::agent_tools::failure;
use super::holders::{Checkout, HolderPlaces};
use super::idem::{Outcome, Seen};
use super::move_agent::{Done, Later, Mover, ALREADY_THERE, NOT_HOME, WENT_ON};
use super::move_boxed::{self, BoxedTree, Passed};
use super::move_self::Leaving;
use super::{refused, Input, Manager};
use crate::agents::Unreachable;
use crate::drive::codex::requests::visible;
use crate::work;
use crate::worktrees::{self, Tree};

/// How long one part of the work may take to come or go, so a link that
/// hangs is tried again.
pub(super) const PART_WITHIN: Duration = Duration::from_secs(60);
/// How long packing or landing may take.
pub(super) const STEP_WITHIN: Duration = Duration::from_secs(25 * 60);
/// How long a device may be out of reach before the move gives up, and how
/// long after a failed try the next one goes.
const GIVE_UP: Duration = if cfg!(test) {
    Duration::from_secs(4)
} else {
    Duration::from_secs(10 * 60)
};
const TRY_AGAIN: Duration = if cfg!(test) {
    Duration::from_millis(50)
} else {
    Duration::from_secs(3)
};
/// How long clearing what's left on a device may take.
const CLEAR_WITHIN: Duration = Duration::from_secs(30);
/// How long an agent whose work is on its way is kept from starting again
/// without a word from the device that runs the move.
const AWAY: Duration = Duration::from_secs(30 * 60);
/// How often the work starts over when a device lost what came so far, as
/// one whose `maxd` restarted does.
pub(super) const STARTS: u32 = 3;

/// What both devices say about a move and the work that's in the agent's
/// folder.
pub(super) struct Looked {
    pub(super) check: Box<MoveCheck>,
    /// Whether the folder has work that isn't pushed.
    pub(super) unsaved: Option<bool>,
    /// What the move does with it, or none when there is none.
    pub(super) work: Option<MoveWork>,
    /// The commits the other device has.
    pub(super) has: Vec<String>,
}

/// What the device an agent is on says about the work in its folder.
pub(super) struct Found {
    /// Whether there is any that isn't pushed, when that can be told.
    pub(super) unsaved: Option<bool>,
    /// What it is. None when there's none, or when that device can't say.
    pub(super) look: Option<Box<WorkLook>>,
}

/// Work that goes along.
pub(super) struct Taking {
    work: MoveWork,
    /// The commits the other device has.
    has: Vec<String>,
    /// Whether the device it leaves asked for the move.
    unproven: bool,
}

/// The work that would come with an agent, for the device it goes to to say
/// where that lands.
pub(super) struct Comes {
    pub(super) work: Option<Box<WorkLook>>,
    /// Whether the device it comes from asked for the move.
    pub(super) unproven: bool,
}

/// An agent whose work is on its way to another device.
pub(super) struct Underway {
    /// The move.
    key: IdempotencyKey,
    /// When it counts as called off, if nobody asks for more of the work.
    until: Instant,
}

/// The worktree that the work of an agent that arrives landed in.
pub(super) enum Landed {
    /// On this device.
    Tree(Box<Tree>),
    /// In a container here.
    Boxed(BoxedTree),
}

/// Where work for an agent that arrives here lands.
enum Lands {
    /// In a folder on this device.
    Here(Box<work::Where>),
    /// In this container.
    In(WorkspaceId),
}

/// What's read of the manager's state to look at the work in an agent's
/// folder, so the look runs off the loop.
struct Spot {
    checkout: Option<Checkout>,
    /// The ignored files that go along, when the project's setting says so.
    env: Option<ProjectWorktrees>,
    /// The folders other agents work in, on the device or in the same
    /// container.
    others: Vec<PathBuf>,
    /// The name of the container it's in, if it's in one.
    name: String,
    places: Arc<dyn HolderPlaces>,
}

impl Manager {
    /// Answers the app's look at what a move would do with the agent's
    /// work.
    pub(super) fn look_at_move(&mut self, conn: u64, message: ClientMessage) {
        let ClientMessage::LookAtMove {
            key,
            agent,
            from,
            to,
        } = message
        else {
            return;
        };
        match self.keys.begin(key, conn) {
            Seen::New => {}
            Seen::Running => return,
            Seen::Done(outcome) => return self.tell(conn, outcome.message(key)),
        }
        let home = self.device;
        let wrong = if self.agent_tools.peers.home().unwrap_or(home) != home {
            Some(NOT_HOME)
        } else {
            (from == to.device).then_some(ALREADY_THERE)
        };
        if let Some(reason) = wrong {
            return self.finish(key, Outcome::Action(refused(reason)));
        }
        let project = (from == home).then(|| self.project_of(agent)).flatten();
        let mover = self.mover();
        tokio::spawn(async move {
            let at = AgentAt {
                device: from,
                agent,
            };
            let outcome = match mover.look(at, &to, project, false).await {
                Ok(looked) => ActionOutcome::MoveLooked {
                    work: looked.work.map(|work| Box::new(shown(work))),
                },
                Err(reason) => refused(reason),
            };
            mover.tell(Later::LookedAt { key, outcome });
        });
    }

    /// Whether an agent's work is on its way to another device.
    pub(super) fn work_is_away(&self, lead: AgentId) -> bool {
        let underway = self.moves.underway.get(&lead);
        underway.is_some_and(|underway| underway.until > self.clock.now())
    }

    /// Runs a step of taking work along, off the loop.
    pub(super) fn work_step(&mut self, step: AgentMoveStep, done: Done) {
        let until = self.clock.now() + AWAY;
        let underway = &mut self.moves.underway;
        match &step {
            AgentMoveStep::PackWork { key, agent, .. } => {
                // The device that runs the move was silent for so long that
                // the agent works here again.
                if self.held.get(agent).is_some_and(|held| held.went_on) {
                    let _ = done.send(refused(WENT_ON));
                    return;
                }
                underway.insert(*agent, Underway { key: *key, until });
            }
            AgentMoveStep::ReadWork { key, .. } => {
                let sent = underway.values_mut().filter(|sent| sent.key == *key);
                sent.for_each(|sent| sent.until = until);
            }
            AgentMoveStep::DropWork { key } => underway.retain(|_, sent| sent.key != *key),
            _ => {}
        }
        if let Some(passed) = self.step_inside(&step) {
            let places = self.places.clone();
            tokio::spawn(async move {
                let outcome = match passed {
                    Ok(passed) => passed.run(places).await,
                    Err(reason) => refused(reason),
                };
                let _ = done.send(outcome);
            });
            return;
        }
        let answer = self.work_answer(step);
        tokio::spawn(async move {
            let _ = done.send(answer.await);
        });
    }

    /// `step` for the guest that runs it, when the work is in a container
    /// here or goes into one, or why it can't.
    fn step_inside(&mut self, step: &AgentMoveStep) -> Option<Result<Passed, String>> {
        match step {
            AgentMoveStep::PackWork {
                key, agent, has, ..
            } => {
                let Spot { checkout, env, .. } = self.spot(*agent);
                let Some(Checkout::Container { workspace, dir }) = checkout else {
                    return None;
                };
                self.note_boxed(*key, workspace, false);
                let pack = WorkStep::Pack {
                    key: *key,
                    cwd: dir,
                    has: has.clone(),
                    env: env.as_ref().map(|kept| kept.copy.clone()),
                };
                self.passed_as(*key, pack, env).map(Ok)
            }
            AgentMoveStep::ExpectWork {
                key,
                to,
                pack,
                branch,
                unproven,
                ..
            } => {
                let workspace = match self.lands_at(to, *unproven) {
                    Ok(Lands::In(workspace)) => workspace,
                    Ok(Lands::Here(_)) => return None,
                    Err(reason) => return Some(Err(reason)),
                };
                self.note_boxed(*key, workspace, *unproven);
                let expect = WorkStep::Expect {
                    key: *key,
                    pack: pack.clone(),
                    branch: branch.clone(),
                    limit_mb: self.work_limit(),
                    unproven: *unproven,
                };
                self.passed_as(*key, expect, None).map(Ok)
            }
            step => {
                let passed = self.passed(step)?;
                if let AgentMoveStep::DropWork { key } = step {
                    self.moves.boxed.remove(key);
                }
                Some(Ok(passed))
            }
        }
    }

    /// What a step of taking work along does, with what it needs of the
    /// manager read already.
    fn work_answer(&self, step: AgentMoveStep) -> BoxFuture<'static, ActionOutcome> {
        let works = self.moves.works.clone();
        let refuse = |reason: String| Box::pin(std::future::ready(refused(reason)));
        match step {
            AgentMoveStep::LookAtWork { agent, has } => {
                if !self.held.contains_key(&agent) {
                    return Box::pin(std::future::ready(ActionOutcome::UnknownAgent));
                }
                let unsaved = self.left_behind(agent);
                let spot = self.spot(agent);
                // A container says only now and then what it has, so it's
                // asked.
                if let Some(Checkout::Container { .. }) = spot.checkout {
                    return Box::pin(async move {
                        let work = Box::new(spot.look(has).await);
                        let nothing = work.work.stays.is_none() && rules::is_nothing(&work.work);
                        ActionOutcome::WorkLooked {
                            unsaved: work.work.stays.is_none().then_some(!nothing),
                            work: Some(work),
                        }
                    });
                }
                Box::pin(async move {
                    let unsaved = unsaved.await;
                    let work = match unsaved {
                        Some(false) => None,
                        _ => Some(Box::new(spot.look(has).await)),
                    };
                    ActionOutcome::WorkLooked { unsaved, work }
                })
            }
            AgentMoveStep::PackWork {
                key,
                agent,
                has,
                trusted,
            } => {
                let Spot { checkout, env, .. } = self.spot(agent);
                let Some(Checkout::Folder(cwd)) = checkout else {
                    return refuse("The agent isn't in a folder on this device.".to_owned());
                };
                Box::pin(async move { works.pack(key, cwd, has, env, trusted, false).await })
            }
            AgentMoveStep::ReadWork { key, offset, len } => {
                Box::pin(async move { works.read(key, offset, len).await })
            }
            AgentMoveStep::ExpectWork {
                key,
                to,
                pack,
                branch,
                trusted,
                unproven,
            } => {
                let at = match self.lands_at(&to, unproven || pack.boxed) {
                    Ok(Lands::Here(at)) => *at,
                    Ok(Lands::In(_)) => return refuse("That goes into a container.".to_owned()),
                    Err(reason) => return refuse(reason),
                };
                let expected = work::Expected {
                    pack: *pack,
                    branch,
                    trusted,
                    at,
                };
                Box::pin(async move { works.expect(key, expected).await })
            }
            AgentMoveStep::WriteWork { key, offset, data } => {
                Box::pin(async move { works.write(key, offset, data).await })
            }
            AgentMoveStep::LandWork { key } => Box::pin(async move { works.land(key).await }),
            AgentMoveStep::DropWork { key } => Box::pin(async move { works.drop_work(key).await }),
            _ => refuse("That isn't a step of taking work along.".to_owned()),
        }
    }

    /// Forgets the work of an agent that stays after all, so it's no longer
    /// kept from starting and what's packed goes.
    pub(super) fn keep_work(&mut self, lead: AgentId) {
        if let Some(sent) = self.moves.underway.remove(&lead) {
            let (done, _) = oneshot::channel();
            self.work_step(AgentMoveStep::DropWork { key: sent.key }, done);
        }
    }

    /// What an agent that's let go hears about the work in its folder.
    pub(super) fn work_leaves(&self, lead: AgentId) -> &'static str {
        match self.held.get(&lead).and_then(|held| held.leaving.as_ref()) {
            Some(Leaving::Waits { plan }) if plan.work.stays.is_some() => {
                "Files and uncommitted changes stay here."
            }
            // Only the device that runs the app knows what you saw.
            Some(Leaving::ViaHome { .. }) => {
                "Commits you haven't pushed and changes in this folder go along only if the user \
                 saw that they do, and new ones can stop the move, so leave the folder as it is \
                 now. Files git ignores stay here."
            }
            _ => {
                "Your commits and changes in this folder go along, also what you still do now, \
                 and files git ignores stay here."
            }
        }
    }

    /// What's needed to look at the work in an agent's folder.
    fn spot(&self, agent: AgentId) -> Spot {
        let kept = self.worktrees_kept(agent);
        let checkout = self
            .agent_now(agent)
            .and_then(|agent| self.checkout(&agent));
        let inside = match &checkout {
            Some(Checkout::Container { workspace, .. }) => Some(*workspace),
            _ => None,
        };
        let others = self
            .hub
            .leads()
            .into_iter()
            .filter(|other| {
                let gone = other.moved.as_ref().is_some_and(|moved| moved.to.is_some());
                other.id != agent && !gone && self.hub.inbox(other.id).settled.is_none()
            })
            .filter_map(|other| match self.checkout(&other)? {
                Checkout::Folder(path) => inside.is_none().then_some(path),
                Checkout::Container { workspace, dir } => {
                    (inside == Some(workspace)).then(|| dir.into())
                }
            })
            .collect();
        Spot {
            checkout,
            env: kept.move_along.then_some(kept),
            others,
            name: inside.map_or_else(String::new, |inside| self.workspace_name(inside)),
            places: self.places.clone(),
        }
    }

    /// Where work for an agent that goes to `to` lands here, or why it
    /// can't.
    fn lands_at(&self, to: &MoveTo, unproven: bool) -> Result<Lands, String> {
        let folder = match &to.place {
            AgentPlace::Folder { path } => Some(PathBuf::from(path)),
            AgentPlace::Workspace { .. } => None,
        };
        let (check, _, folder) = self.move_checked(to, folder)?;
        Ok(match folder {
            Some(folder) => Lands::Here(Box::new(self.lands_in(folder, check.workspace, unproven))),
            None => Lands::In(check.workspace),
        })
    }

    /// The most work that comes here with an agent, in MB.
    fn work_limit(&self) -> u32 {
        match self.device_settings().move_limits.in_range().work_mb {
            0 => MoveLimits::MAX_WORK_MB,
            limit => limit,
        }
    }

    /// Where work for an agent in `folder` of `workspace` lands here.
    pub(super) fn lands_in(
        &self,
        folder: PathBuf,
        workspace: WorkspaceId,
        unproven: bool,
    ) -> work::Where {
        work::Where {
            folder,
            home: work::Home::Device {
                holder: self.device_settings().worktrees.in_range().folder,
                project: self.project_name(workspace),
            },
            kept: self.project_worktrees(workspace),
            limit_mb: self.work_limit(),
            unproven,
            now: self.clock.wall(),
        }
    }

    /// Says where the work that `comes` would land, for a check of a move
    /// into `folder`, or into a container with none.
    pub(super) fn landing_there(
        &self,
        comes: Comes,
        workspace: WorkspaceId,
        folder: Option<PathBuf>,
    ) -> impl Future<Output = Option<Box<WorkLanding>>> + Send + 'static {
        let Comes { work, unproven } = comes;
        // What an agent in a container made may be anyone's outside it.
        let apart = unproven || work.as_ref().is_some_and(|look| look.boxed);
        let at = folder.map(|folder| self.lands_in(folder, workspace, apart));
        let (places, limit_mb) = (self.places.clone(), self.work_limit());
        let name = self.workspace_name(workspace);
        async move {
            let look = work?;
            let Some(at) = at else {
                let inside = (workspace, name.as_str());
                let landing = move_boxed::landing(&*places, inside, look, unproven, limit_mb);
                return Some(Box::new(landing.await));
            };
            let landing = worktrees::blocking(move || work::landing(&look, &at)).await;
            Some(Box::new(landing.unwrap_or_else(|reason| WorkLanding {
                stays: Some(WorkStays::Failed { reason }),
                ..WorkLanding::default()
            })))
        }
    }

    /// Fetches the worktree a moved agent's work landed in, off the loop,
    /// for the start that waits for it.
    pub(super) fn claim_landed(
        &mut self,
        from: DeviceId,
        arrival: Box<maxhq_protocol::agents::Arrival>,
        key: IdempotencyKey,
        done: Done,
    ) {
        // `maxd` may have restarted since the work landed in a container.
        // It kept nothing then, and takes the files for anyone's.
        if let AgentPlace::Workspace { workspace } = arrival.to.place
            && !self.moves.boxed.contains_key(&key)
            && self.workspaces.container(workspace).is_some()
        {
            self.note_boxed(key, workspace, true);
        }
        let works = self.moves.works.clone();
        let inside = self.claim_boxed(key);
        let mover = self.mover();
        tokio::spawn(async move {
            let tree = match inside {
                Some(inside) => inside.await,
                None => works.claim(key).await.map(Landed::from),
            };
            mover.tell(Later::Claimed {
                from,
                arrival,
                tree,
                done,
            });
        });
    }

    /// Takes away a worktree that work landed in and no agent got, off the
    /// loop.
    pub(super) fn discard_landed(&mut self, landed: Landed) {
        match landed {
            Landed::Tree(tree) => {
                let db = self.db.clone();
                tokio::spawn(async move {
                    worktrees::discard(&db, &tree.path, &tree.record).await;
                });
            }
            Landed::Boxed(tree) => self.discard_boxed(&tree),
        }
    }
}

impl Looked {
    /// The same for a device that `said` earlier whether the folder has
    /// work, in case it's too old to say more now.
    pub(super) fn or_said(self, said: Option<bool>) -> Self {
        let unsaved = self.unsaved.or(said);
        Self {
            unsaved,
            work: self.work.filter(|_| unsaved != Some(false)),
            ..self
        }
    }
}

impl Spot {
    /// Looks at the work, given the commits the other device `has`.
    async fn look(self, has: Vec<String>) -> WorkLook {
        let stays = |why| WorkLook {
            work: rules::staying(MoveWork::default(), why),
            ..WorkLook::default()
        };
        let Self {
            checkout,
            env,
            others,
            name,
            places,
        } = self;
        let cwd = match checkout {
            Some(Checkout::Folder(cwd)) => cwd,
            Some(Checkout::Container { workspace, dir }) => {
                let others = others
                    .iter()
                    .map(|path| path.to_string_lossy().into_owned());
                let (inside, others) = ((workspace, name.as_str()), others.collect());
                return move_boxed::look(&*places, inside, dir, has, env, others).await;
            }
            None => return stays(WorkStays::NoRepo),
        };
        let looked = worktrees::blocking(move || {
            work::look(&work::Look {
                cwd: &cwd,
                has: &has,
                env: env.as_ref(),
                others: work::boxed::beside(&cwd, &others),
                boxed: false,
            })
        });
        match looked.await {
            Ok(look) => look,
            Err(reason) => stays(WorkStays::Failed { reason }),
        }
    }
}

impl Mover {
    /// Asks both devices about a move of the agent `at` to `to`, and about
    /// the work in its folder. `project` is the one the agent works in, and
    /// `unproven` says whether the device it's on asks for the move. Nothing
    /// changes on either.
    pub(super) async fn look(
        &self,
        at: AgentAt,
        to: &MoveTo,
        project: Option<ProjectId>,
        unproven: bool,
    ) -> Result<Looked, String> {
        let found = self.look_at_work(at, Vec::new()).await?;
        let check = AgentMoveStep::Check {
            to: to.clone(),
            project,
            work: found.look.clone(),
            unproven,
        };
        let check = match self.step(to.device, check).await {
            ActionOutcome::Checked { check } => check,
            other => return Err(failure(&other)),
        };
        let (work, has) = self.becomes(at, &found, check.work.as_deref()).await?;
        Ok(Looked {
            check,
            unsaved: found.unsaved,
            work,
            has,
        })
    }

    /// What a move does with the work `found` in the folder of the agent
    /// `at`, given where the other device says it lands. None when there is
    /// none. With the commits that device has.
    pub(super) async fn becomes(
        &self,
        at: AgentAt,
        found: &Found,
        landing: Option<&WorkLanding>,
    ) -> Result<(Option<MoveWork>, Vec<String>), String> {
        if found.unsaved == Some(false) {
            return Ok((None, Vec::new()));
        }
        let has = landing.map(|landing| landing.has.clone());
        let has = has.unwrap_or_default();
        // Now that the other device said what it has, what goes is known.
        let work = if has.is_empty() {
            rules::plan(found.look.as_deref(), landing)
        } else {
            let again = self.look_at_work(at, has.clone()).await?;
            rules::plan(again.look.as_deref(), landing)
        };
        Ok((Some(work), has))
    }

    /// What the device an agent is on says about the work in its folder,
    /// held to what it can say when it's another device. An older `maxd`
    /// there says nothing of it.
    pub(super) async fn look_at_work(
        &self,
        at: AgentAt,
        has: Vec<String>,
    ) -> Result<Found, String> {
        let step = AgentMoveStep::LookAtWork {
            agent: at.agent,
            has,
        };
        match self.try_step(at.device, step).await {
            Ok(ActionOutcome::WorkLooked { unsaved, work }) => {
                let held = |look| Box::new(rules::from_elsewhere(look, &self.name_of(at.device)));
                let work = if at.device == self.here() {
                    work
                } else {
                    work.map(|look| held(*look))
                };
                Ok(Found {
                    unsaved,
                    look: work,
                })
            }
            Ok(outcome @ ActionOutcome::UnknownAgent) => Err(failure(&outcome)),
            Ok(_) => Ok(Found {
                unsaved: None,
                look: None,
            }),
            Err(Unreachable(reason)) => Err(reason),
        }
    }

    /// The work a move that's about to run takes along, given what you `saw`
    /// it do when you let it go, or why it no longer may.
    pub(super) fn takes(
        &self,
        saw: &MoveWork,
        now: &Looked,
        from: DeviceId,
        to: DeviceId,
    ) -> Result<Option<Taking>, String> {
        let (from, to) = (self.name_of(from), self.name_of(to));
        if let Some(why) = rules::changed_since(Some(saw), now.work.as_ref(), &from, &to) {
            return Err(why);
        }
        // You saw it stay, so it does.
        let goes = |work: &&MoveWork| saw.stays.is_none() && rules::goes(work);
        Ok(now.work.as_ref().filter(goes).map(|work| Taking {
            work: work.clone(),
            has: now.has.clone(),
            unproven: false,
        }))
    }

    /// The same for a move that the device the agent leaves asks for. It
    /// takes along no more than you saw, to the branch you saw.
    pub(super) fn takes_unproven(
        &self,
        saw: &MoveWork,
        now: &Looked,
        from: DeviceId,
        to: DeviceId,
    ) -> Result<Option<Taking>, String> {
        if let Some(why) = rules::unseen(saw, now.work.as_ref()) {
            return Err(format!("{why} Ask again, and the user decides."));
        }
        let taking = self.takes(saw, now, from, to)?;
        Ok(taking.map(|taking| Taking {
            work: MoveWork {
                lands: saw.lands.clone(),
                ..taking.work
            },
            unproven: true,
            ..taking
        }))
    }

    /// Takes an agent's work to the device it goes to, for the move `key`.
    /// Gives what came along and where it is, once that device read back the
    /// same from its own disk as was packed.
    pub(super) async fn bring(
        &self,
        was: AgentAt,
        to: &MoveTo,
        key: IdempotencyKey,
        taking: Taking,
    ) -> Result<MoveWork, String> {
        let mut starts = 0;
        loop {
            starts += 1;
            match self.send_work(was, to, key, &taking).await {
                Ok(place) => {
                    let saw = taking.work.lands.and_then(|place| place.renamed);
                    let renamed = place.renamed.or(saw);
                    return Ok(MoveWork {
                        lands: Some(WorkPlace { renamed, ..place }),
                        ..taking.work
                    });
                }
                Err(Broke::Over(reason)) => return Err(reason),
                Err(Broke::Again(reason)) if starts == STARTS => return Err(reason),
                Err(Broke::Again(reason)) => {
                    let reason = visible(&reason);
                    info!(agent = %was.agent, reason, "sending the agent's work again");
                }
            }
        }
    }

    async fn send_work(
        &self,
        was: AgentAt,
        to: &MoveTo,
        key: IdempotencyKey,
        taking: &Taking,
    ) -> Result<WorkPlace, Broke> {
        let trusted = |there: bool| {
            let programs = taking.work.programs.iter();
            let found = programs
                .into_iter()
                .find(|programs| programs.there == there);
            found.map(|programs| programs.token.clone())
        };
        let pack = AgentMoveStep::PackWork {
            key,
            agent: was.agent,
            has: taking.has.clone(),
            trusted: trusted(false),
        };
        let mut pack = match self.patient(was.device, pack, STEP_WITHIN).await? {
            ActionOutcome::WorkPacked { pack } => pack,
            other => return Err(Broke::Over(failure(&other))),
        };
        // You saw it come out of a container, whatever is said now.
        pack.boxed |= taking.work.warnings.contains(&WorkWarning::LeavesContainer);
        let total = work::total(&pack);
        let state = pack.state.clone();
        // Only that device says how much it is until now, and the limit is
        // yours.
        let name = self.name_of(to.device);
        if let Some(why) = rules::breaks(&taking.work, total, &state.env_files, &name) {
            return Err(Broke::Over(why));
        }
        let branch = taking.work.lands.as_ref().map(|place| place.branch.clone());
        let expect = AgentMoveStep::ExpectWork {
            key,
            to: to.clone(),
            pack,
            branch: branch.unwrap_or_default(),
            trusted: trusted(true),
            unproven: taking.unproven,
        };
        let expect = self.patient(to.device, expect, PART_WITHIN).await?;
        let at = match expect {
            ActionOutcome::WorkTaken { next, window_end } => (next, window_end),
            other => return Err(Broke::Over(failure(&other))),
        };
        info!(agent = %was.agent, bytes = total, "sending an agent's work to another device");
        let step = |part| match part {
            Part::Read { offset, len } => AgentMoveStep::ReadWork { key, offset, len },
            Part::Write { offset, data } => AgentMoveStep::WriteWork { key, offset, data },
        };
        self.hand_over((was.device, to.device), total, at, step, |_| ())
            .await?;
        let land = AgentMoveStep::LandWork { key };
        match self.patient(to.device, land, STEP_WITHIN).await? {
            ActionOutcome::WorkLanded {
                state: there,
                place,
            } if there == state => Ok(place),
            ActionOutcome::WorkLanded { .. } => Err(Broke::Over(
                "What arrived there isn't what was sent.".to_owned(),
            )),
            // Its `maxd` restarted once all of it was there.
            ActionOutcome::Refused { reason } if reason == work::GONE => Err(Broke::Again(reason)),
            other => Err(Broke::Over(failure(&other))),
        }
    }

    /// Takes `total` bytes from one device to the other in parts, each with
    /// the step that `step` makes of it. The part that starts at `at.0` comes
    /// first, and may go as far as `at.1`. `told` hears how far it is.
    pub(super) async fn hand_over(
        &self,
        (from, to): (DeviceId, DeviceId),
        total: u64,
        mut at: (u64, u64),
        step: impl Fn(Part) -> AgentMoveStep,
        mut told: impl FnMut(u64),
    ) -> Result<(), Broke> {
        // What a part of that size comes to in base64.
        let most = MAX_WORK_PART.div_ceil(3) * 4;
        // Files may come out wrong and go again, and parts can be half as
        // big on a slow link. More than that gets nowhere.
        let mut left = total.saturating_mul(8).div_ceil(MAX_WORK_PART as u64) + 64;
        while at.0 < total {
            let (offset, window_end) = at;
            left = left.checked_sub(1).ok_or_else(|| {
                Broke::Over("The other device asked for the same over and over.".to_owned())
            })?;
            told(offset);
            let room = window_end.saturating_sub(offset).min(MAX_WORK_PART as u64);
            let len = u32::try_from(room).unwrap_or(u32::MAX);
            // A device that lost what it had says so, and then all of it
            // goes again.
            let read = step(Part::Read { offset, len });
            let data = match self.patient(from, read, PART_WITHIN).await? {
                ActionOutcome::WorkPart { data } if !data.is_empty() && data.len() <= most => data,
                ActionOutcome::WorkPart { .. } => {
                    return Err(Broke::Over("A part of it came out wrong.".to_owned()))
                }
                other => return Err(Broke::Again(failure(&other))),
            };
            let write = step(Part::Write { offset, data });
            at = match self.patient(to, write, PART_WITHIN).await? {
                // It goes back to a file's start when that came out wrong,
                // and gives up itself after a few.
                ActionOutcome::WorkTaken { next, window_end } if next != offset => {
                    (next, window_end)
                }
                ActionOutcome::WorkTaken { .. } => {
                    let reason = "The other device didn't take a part of it.";
                    return Err(Broke::Again(reason.to_owned()));
                }
                other => return Err(Broke::Again(failure(&other))),
            };
        }
        Ok(())
    }

    /// Asks `device` for a step that can be asked for again, until it
    /// answers or stays out of reach for [`GIVE_UP`]. Each try gets
    /// `within`.
    pub(super) async fn patient(
        &self,
        device: DeviceId,
        step: AgentMoveStep,
        within: Duration,
    ) -> Result<ActionOutcome, Broke> {
        let since = Instant::now();
        loop {
            let tried = tokio::time::timeout(within, self.try_step(device, step.clone())).await;
            let why = match tried {
                Ok(Ok(outcome)) => return Ok(outcome),
                Ok(Err(Unreachable(reason))) => reason,
                Err(_) => format!("{} stopped answering", self.name_of(device)),
            };
            if since.elapsed() >= GIVE_UP {
                return Err(Broke::Over(why));
            }
            tokio::time::sleep(TRY_AGAIN).await;
        }
    }

    /// Clears what's left of the work for the move `key` on `device`. One
    /// that's out of reach clears its own after a while.
    pub(super) async fn drop_work(&self, key: IdempotencyKey, device: DeviceId) {
        let step = AgentMoveStep::DropWork { key };
        let _ = tokio::time::timeout(CLEAR_WITHIN, self.try_step(device, step)).await;
    }

    /// The same, in the background.
    pub(super) fn drop_later(&self, key: IdempotencyKey, device: DeviceId) {
        let mover = self.clone();
        tokio::spawn(async move { mover.drop_work(key, device).await });
    }

    /// Hands the manager something that came back for a move.
    pub(super) fn tell(&self, later: Later) {
        let _ = self.tx.send(Input::Move(Box::new(later)));
    }
}

/// `work` with every name in it made fit to show, since they come from
/// folders an agent can write in.
pub(super) fn shown(mut work: MoveWork) -> MoveWork {
    let mut texts: Vec<&mut String> = Vec::new();
    texts.extend(&mut work.ignored_names);
    texts.extend(&mut work.env_files);
    texts.extend(&mut work.env_there);
    texts.extend(work.biggest.iter_mut().map(|big| &mut big.path));
    if let Some(place) = &mut work.lands {
        texts.extend([&mut place.path, &mut place.branch]);
    }
    for programs in &mut work.programs {
        texts.extend(&mut programs.settings);
    }
    for warning in &mut work.warnings {
        match warning {
            WorkWarning::InnerRepos { names, .. }
            | WorkWarning::OutsideLinks { names, .. }
            | WorkWarning::Overlooked { names, .. } => texts.extend(names),
            WorkWarning::SharedFolder { .. }
            | WorkWarning::NoNewFiles
            | WorkWarning::LeavesContainer => {}
        }
    }
    match &mut work.stays {
        Some(WorkStays::Failed { reason }) => texts.push(reason),
        Some(WorkStays::OddName { path }) => texts.push(path),
        Some(WorkStays::TwinNames { first, second }) => texts.extend([first, second]),
        _ => {}
    }
    for text in texts {
        *text = visible(text);
    }
    work
}

/// One step of taking files over.
pub(super) enum Part {
    /// Reads the next part, of at most `len` bytes.
    Read {
        /// Where it starts.
        offset: u64,
        len: u32,
    },
    /// Hands it to the other device, in base64.
    Write {
        /// Where it starts.
        offset: u64,
        data: String,
    },
}

/// Why sending files stopped.
pub(super) enum Broke {
    /// It can't go.
    Over(String),
    /// One of the devices lost what it had, so all of it goes again.
    Again(String),
}

impl From<Broke> for String {
    fn from(broke: Broke) -> Self {
        match broke {
            Broke::Over(reason) | Broke::Again(reason) => reason,
        }
    }
}
