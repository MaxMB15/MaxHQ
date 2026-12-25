// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The work of an agent that moves into or out of a container on this
//! device. Every step of `move_work` that would touch the checkout runs in
//! the container, where `crate::work::boxed` does what `crate::work` does
//! for a folder here, and this passes it on.
//!
//! A container's guest is inside the wall, where an agent can do as it
//! likes, and this device is outside it. So what a guest says is only its
//! word, and it's held to what it can say before any other device hears it:
//!
//! - What's in a folder is cut to a card's size, and never reads as this
//!   device's own words. Only this device says that it's in a container.
//! - Where work lands is the folder this device expects for the branch, and
//!   the limit is this device's. The guest only picks the branch.
//! - A pack holds no ignored file the project's setting doesn't send.
//!   `move_work` holds it to the limit and to what the card named.
//! - That work landed whole is the guest's word, and nobody outside can
//!   check it. The old checkout stays as it was, so a guest that lies loses
//!   nothing that was there.
//!
//! Nothing a guest sends is unpacked here.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::moving::{unproven_name, work as rules};
use maxhq_protocol::agents::AgentMoveStep;
use maxhq_protocol::guest::{WorkAnswer, WorkStep};
use maxhq_protocol::ids::{IdempotencyKey, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::work::{WorkLanding, WorkLook, WorkStays};
use maxhq_protocol::worktrees::ProjectWorktrees;

use super::clock::BoxFuture;
use super::holders::{HolderPlaces, Unanswered};
use super::move_work::Landed;
use super::{refused, Manager};
use crate::guest::worktree::{self, check_name};
use crate::recipe;
use crate::work::GONE;
use crate::worktrees::Tree;

/// How long a container may take to come back in the middle of a step, as
/// one whose guest gets an update does, and how often it's looked for.
const BACK_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 3 } else { 5 * 60 });
const LOOK_EVERY: Duration = Duration::from_millis(if cfg!(test) { 20 } else { 500 });

/// How long this device remembers which container a move's work is in.
const KEPT: Duration = Duration::from_secs(2 * 60 * 60);

/// What a guest that answers something else comes to.
const ODD: &str = "The container answered something else than it was asked.";

/// A move whose work is in a container here, on its way out or in.
pub(super) struct Boxed {
    workspace: WorkspaceId,
    /// Its name.
    name: String,
    /// Whether the work that comes is only a device's word.
    unproven: bool,
    at: Instant,
}

/// A worktree in a container that work landed in, for the agent that's
/// about to start in it.
#[derive(Clone, Debug)]
pub(super) struct BoxedTree {
    workspace: WorkspaceId,
    /// The move.
    key: IdempotencyKey,
    /// Its branch, by which the guest finds it.
    pub(super) branch: String,
    /// The agent's folder in it.
    inside: PathBuf,
    /// Whether what landed is only a device's word.
    unproven: bool,
}

/// A step for a guest, with what its answer is held to.
pub(super) struct Passed {
    boxed: (WorkspaceId, String),
    step: WorkStep,
    /// The ignored files a pack may hold, when the project's setting sends
    /// any.
    env: Option<ProjectWorktrees>,
}

impl Manager {
    /// Remembers that the work of the move `key` is in the container
    /// `workspace`.
    pub(super) fn note_boxed(
        &mut self,
        key: IdempotencyKey,
        workspace: WorkspaceId,
        unproven: bool,
    ) {
        let now = self.clock.now();
        let name = self.workspace_name(workspace);
        let boxed = &mut self.moves.boxed;
        boxed.retain(|_, one| now.saturating_duration_since(one.at) < KEPT);
        boxed.insert(
            key,
            Boxed {
                workspace,
                name,
                unproven,
                at: now,
            },
        );
    }

    /// `step` as the guest that has the work runs it, when it's in a
    /// container here.
    pub(super) fn passed(&self, step: &AgentMoveStep) -> Option<Passed> {
        let (key, step) = match step {
            AgentMoveStep::ReadWork { key, offset, len } => {
                let (key, offset, len) = (*key, *offset, *len);
                (key, WorkStep::Read { key, offset, len })
            }
            AgentMoveStep::WriteWork { key, offset, data } => {
                let (key, offset, data) = (*key, *offset, data.clone());
                (key, WorkStep::Write { key, offset, data })
            }
            AgentMoveStep::LandWork { key } => (*key, WorkStep::Land { key: *key }),
            AgentMoveStep::DropWork { key } => (*key, WorkStep::Drop { key: *key }),
            _ => return None,
        };
        self.passed_as(key, step, None)
    }

    /// The same for a step worded for the guest already.
    pub(super) fn passed_as(
        &self,
        key: IdempotencyKey,
        step: WorkStep,
        env: Option<ProjectWorktrees>,
    ) -> Option<Passed> {
        let boxed = self.moves.boxed.get(&key)?;
        Some(Passed {
            boxed: (boxed.workspace, boxed.name.clone()),
            step,
            env,
        })
    }

    /// Fetches the worktree in a container that the work of the move `key`
    /// landed in, when it went into one.
    pub(super) fn claim_boxed(
        &self,
        key: IdempotencyKey,
    ) -> Option<impl Future<Output = Option<Landed>> + Send + 'static> {
        let boxed = self.moves.boxed.get(&key)?;
        let (workspace, unproven) = (boxed.workspace, boxed.unproven);
        let places = self.places.clone();
        Some(async move {
            let claimed = ask(&*places, workspace, WorkStep::Claim { key }).await;
            let Ok(WorkAnswer::Claimed { branch, inside }) = claimed else {
                return None;
            };
            check_name("branch", &branch, false).ok()?;
            Some(Landed::Boxed(BoxedTree {
                workspace,
                key,
                branch,
                inside: within(&inside)?,
                unproven,
            }))
        })
    }

    /// Takes away a worktree in a container that no agent got, off the loop.
    pub(super) fn discard_boxed(&mut self, tree: &BoxedTree) {
        self.moves.boxed.remove(&tree.key);
        let (places, workspace, key) = (self.places.clone(), tree.workspace, tree.key);
        tokio::spawn(async move {
            let _ = ask(&*places, workspace, WorkStep::Drop { key }).await;
        });
    }

    /// Lets go of a worktree in a container that has its agent. Nothing the
    /// device that runs the move says takes it away any more.
    pub(super) fn boxed_started(&mut self, tree: &BoxedTree) {
        self.moves.boxed.remove(&tree.key);
    }

    /// The folder a new agent starts in, when its work landed in the
    /// container it starts in. What it trusts there is its own when that
    /// work may be anyone's.
    pub(super) fn boxed_folder(&mut self, start: IdempotencyKey) -> PathBuf {
        let Some(Landed::Boxed(tree)) = self.moves.landed.get(&start) else {
            return PathBuf::new();
        };
        if tree.unproven {
            let root = worktree::path(Path::new(recipe::WORK), &tree.branch);
            self.moves.apart.insert((tree.workspace, root));
        }
        tree.inside.clone()
    }
}

impl Passed {
    /// Has the guest run it, and holds what it says to what it can.
    pub(super) async fn run(self, places: Arc<dyn HolderPlaces>) -> ActionOutcome {
        let Self {
            boxed: (workspace, name),
            step,
            env,
        } = self;
        let answer = match ask(&*places, workspace, step).await {
            Ok(answer) => answer,
            Err(reason) => return refused(reason),
        };
        match answer {
            WorkAnswer::Packed { mut pack } => {
                let sent = |path: &str| env.as_ref().is_some_and(|kept| kept.copies(path));
                if !pack.state.env_files.iter().all(|file| sent(&file.path)) {
                    return refused(
                        "The container sent a file that git ignores and the project's setting \
                         doesn't send.",
                    );
                }
                pack.boxed = true;
                ActionOutcome::WorkPacked { pack }
            }
            WorkAnswer::Part { data } => ActionOutcome::WorkPart { data },
            WorkAnswer::Taken { next, window_end } => ActionOutcome::WorkTaken { next, window_end },
            WorkAnswer::Landed { state, mut place } => match folder_of(&place.branch) {
                Some(path) => {
                    place.path = path;
                    ActionOutcome::WorkLanded { state, place }
                }
                None => refused(ODD),
            },
            WorkAnswer::Done => ActionOutcome::Done,
            // It started anew, so the work goes there again.
            WorkAnswer::Refused { reason } if reason == GONE => refused(GONE),
            WorkAnswer::Refused { reason } => refused(format!(
                "The container {name} says \"{}\".",
                unproven_name(&reason)
            )),
            _ => refused(ODD),
        }
    }
}

/// Has the guest of `workspace` run `step`, and asks again while it's away.
/// Asking twice does no harm.
async fn ask(
    places: &dyn HolderPlaces,
    workspace: WorkspaceId,
    step: WorkStep,
) -> Result<WorkAnswer, String> {
    back_within(BACK_WITHIN, || places.work(workspace, step.clone())).await
}

/// Runs `step` until a guest answers, giving one that went `limit` to come
/// back.
async fn back_within(
    limit: Duration,
    mut step: impl FnMut() -> BoxFuture<Result<WorkAnswer, Unanswered>>,
) -> Result<WorkAnswer, String> {
    // From when it went: the step alone may take longer than the limit.
    let mut gone: Option<Instant> = None;
    loop {
        match step().await {
            Ok(answer) => return Ok(answer),
            Err(Unanswered::Refused(reason)) => return Err(reason),
            Err(Unanswered::Gone) => {
                if gone.get_or_insert_with(Instant::now).elapsed() >= limit {
                    return Err("The container doesn't answer.".to_owned());
                }
                tokio::time::sleep(LOOK_EVERY).await;
            }
        }
    }
}

/// What's in the folder `cwd` of the container `workspace`, called `name`.
/// `env` has the ignored files that go along, and `others` the folders
/// other agents there work in.
pub(super) async fn look(
    places: &dyn HolderPlaces,
    (workspace, name): (WorkspaceId, &str),
    cwd: String,
    has: Vec<String>,
    env: Option<ProjectWorktrees>,
    others: Vec<String>,
) -> WorkLook {
    let step = WorkStep::Look {
        cwd,
        has,
        env: env.as_ref().map(|kept| kept.copy.clone()),
        others,
    };
    let stays = |why| {
        let work = rules::staying(Default::default(), why);
        WorkLook {
            work,
            ..WorkLook::default()
        }
    };
    let look = match places.work(workspace, step).await {
        Ok(WorkAnswer::Looked { look }) => rules::from_elsewhere(*look, name),
        Ok(WorkAnswer::Refused { reason }) => rules::from_elsewhere(stays(failed(reason)), name),
        Ok(_) => stays(failed(ODD.to_owned())),
        Err(Unanswered::Gone) => stays(WorkStays::Unreachable),
        Err(Unanswered::Refused(reason)) => stays(failed(reason)),
    };
    let mut look = WorkLook {
        boxed: true,
        ..look
    };
    let sent = |path: &String| env.as_ref().is_some_and(|kept| kept.copies(path));
    look.work.env_files.retain(sent);
    look
}

/// Where the work `look` would land in the container `workspace`, called
/// `name`, which takes at most `limit_mb`.
pub(super) async fn landing(
    places: &dyn HolderPlaces,
    (workspace, name): (WorkspaceId, &str),
    look: Box<WorkLook>,
    unproven: bool,
    limit_mb: u32,
) -> WorkLanding {
    let step = WorkStep::Landing {
        look: look.clone(),
        unproven,
    };
    let stays = |why| WorkLanding {
        stays: Some(why),
        ..WorkLanding::default()
    };
    let landing = match places.work(workspace, step).await {
        Ok(WorkAnswer::Landing { landing }) => rules::into_container(*landing, &look, name),
        Ok(WorkAnswer::Refused { reason }) => {
            rules::into_container(stays(failed(reason)), &look, name)
        }
        Ok(_) => stays(failed(ODD.to_owned())),
        Err(Unanswered::Gone) => stays(WorkStays::Unreachable),
        Err(Unanswered::Refused(reason)) => stays(failed(reason)),
    };
    let mut landing = WorkLanding {
        limit_mb: Some(limit_mb),
        boxed: Some(true),
        ..landing
    };
    if let Some(place) = &mut landing.lands {
        match folder_of(&place.branch) {
            Some(path) => place.path = path,
            None => return stays(failed(ODD.to_owned())),
        }
    }
    landing
}

fn failed(reason: String) -> WorkStays {
    WorkStays::Failed { reason }
}

/// The folder in a container that the worktree of `branch` is in, or none
/// when no branch can be called that.
fn folder_of(branch: &str) -> Option<String> {
    check_name("branch", branch, false).ok()?;
    let path = worktree::path(Path::new(recipe::WORK), branch);
    // A container's paths have slashes, whatever this device's have.
    Some(path.to_string_lossy().replace('\\', "/"))
}

/// A folder inside a worktree as a path, or none when it leads out of it.
fn within(inside: &str) -> Option<PathBuf> {
    let path = PathBuf::from(inside);
    let fine = |part: Component<'_>| matches!(part, Component::Normal(_));
    path.components().all(fine).then_some(path)
}

/// What the moves whose work is in a container here are kept by.
pub(super) type InBoxes = HashMap<IdempotencyKey, Boxed>;

impl From<Tree> for Landed {
    fn from(tree: Tree) -> Self {
        Self::Tree(Box::new(tree))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_step_longer_than_the_limit_goes_again_once_its_link_drops() {
        let limit = Duration::from_millis(50);
        let mut asked = 0;
        let answer = back_within(limit, || {
            asked += 1;
            let first = asked == 1;
            Box::pin(async move {
                if first {
                    tokio::time::sleep(limit * 2).await;
                    return Err(Unanswered::Gone);
                }
                Ok(WorkAnswer::Done)
            })
        });
        assert!(matches!(answer.await, Ok(WorkAnswer::Done)));
        assert_eq!(asked, 2);
    }

    #[tokio::test]
    async fn a_container_that_stays_away_isnt_asked_for_ever() {
        let mut asked = 0;
        let answer = back_within(Duration::from_millis(50), || {
            asked += 1;
            Box::pin(async { Err(Unanswered::Gone) })
        });
        let reason = answer.await.err();
        assert_eq!(reason.as_deref(), Some("The container doesn't answer."));
        assert!(asked > 1, "it got a moment to come back");
    }
}
