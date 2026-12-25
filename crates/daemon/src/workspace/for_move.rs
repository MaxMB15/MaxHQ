// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A container made for an agent that moves here, whose project isn't on
//! this device. It's made as any workspace is, with the device's own
//! settings, and carries the move's key in its instance config. When the
//! move doesn't happen, only a container with that key goes, and only while
//! nobody uses it.

use std::sync::atomic::{AtomicBool, Ordering};

use maxhq_protocol::ids::{IdempotencyKey, ProjectId, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{WorkspaceSpec, WorkspaceState};
use maxhq_protocol::state::{Entity, EntityKey};
use tracing::{info, warn};

use super::create::IMAGE;
use super::keys::{key, Keys};
use super::manager::Manager;
use super::repo::Repo;
use crate::incus::{Instance, InstanceName};

/// What a container for a project would be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WouldMake {
    /// Its name.
    pub(crate) name: String,
    /// The workspace it becomes.
    pub(crate) workspace: WorkspaceId,
    /// The image it starts from.
    pub(crate) image: &'static str,
    /// Whether that's here already.
    pub(crate) image_there: bool,
    /// The pool it goes on, with the bytes free there when Incus says.
    pub(crate) pool: String,
    pub(crate) free: Option<u64>,
    /// Its soft memory limit in bytes.
    pub(crate) memory: Option<u64>,
    /// Whether it starts when the device does.
    pub(crate) starts_with_device: bool,
    /// What it clones.
    pub(crate) url: String,
}

/// The instance key that holds a volatile note of the image it came from.
const BASE_IMAGE: &str = "volatile.base_image";

impl Manager {
    /// A workspace for `project`, as a copy of a project to another device
    /// makes it: named for the project, and started with the device.
    fn spec_for(&self, project: ProjectId) -> WorkspaceSpec {
        WorkspaceSpec {
            project,
            device: self.inner.device,
            name: None,
            start_at_boot: true,
        }
    }

    /// What a container for `project` would be, or why there can't be one.
    /// Makes nothing. `remote` is the project's, for one that isn't here.
    pub(crate) async fn would_make(
        &self,
        project: ProjectId,
        remote: Option<&str>,
    ) -> Result<WouldMake, String> {
        let spec = self.spec_for(project);
        let known = self.known(project, remote)?;
        let plan = self.prepare(&spec, known, true).await.map_err(reason)?;
        let image_there = match self.incus().images().await {
            Ok(images) => images.iter().any(|image| image.is(IMAGE)),
            Err(error) => {
                warn!(%error, "couldn't read which images are here");
                false
            }
        };
        let room = self.incus().pool_room(plan.pool()).await.ok().flatten();
        let free = room.map(|room| room.free);
        Ok(WouldMake {
            name: plan.name().to_string(),
            workspace: plan.workspace(),
            image: IMAGE,
            image_there,
            pool: plan.pool().to_owned(),
            free,
            memory: self.memory_soft(project),
            starts_with_device: spec.start_at_boot,
            url: plan.repo().clone_url(),
        })
    }

    /// The repository at `remote`, when it really is `project`'s. None for a
    /// project that's here, whose own remote counts, and for one without any.
    fn known(&self, project: ProjectId, remote: Option<&str>) -> Result<Option<Repo>, String> {
        let here = self.config().hub.get(&EntityKey::Project(project));
        let Some(remote) = remote.filter(|_| here.is_none()) else {
            return Ok(None);
        };
        let repo = self.repo_at(Some(remote), "The project")?;
        Ok(Some(repo).filter(|repo| repo.project(self.inner.device) == project))
    }

    /// Makes a container for `project` and the move `key`. It's being made
    /// once this answers with its workspace.
    pub(crate) async fn make_for(
        &self,
        project: ProjectId,
        remote: Option<&str>,
        made_for: IdempotencyKey,
    ) -> Result<WorkspaceId, String> {
        let spec = self.spec_for(project);
        let known = self.known(project, remote)?;
        let mut plan = self.prepare(&spec, known, false).await.map_err(reason)?;
        plan.mark(key::MOVE, made_for.to_string());
        match self.make(plan, &spec) {
            ActionOutcome::Created { workspace } => Ok(workspace),
            other => Err(reason(other)),
        }
    }

    /// Where a workspace here stands, or none for one that isn't here.
    pub(crate) fn state_of(&self, workspace: WorkspaceId) -> Option<WorkspaceState> {
        self.record(workspace).map(|record| record.state)
    }

    /// Whether a container called `name` is here that was made for the move
    /// `made_for`, or why that can't be told.
    async fn made_by(
        &self,
        name: &InstanceName,
        made_for: IdempotencyKey,
    ) -> Result<Option<Instance>, String> {
        let found = self.incus().instance(name).await.map_err(|error| {
            format!("Incus doesn't answer, so {name} may still be there: {error}")
        })?;
        let ours = |found: &Instance| found.key(key::MOVE) == Some(made_for.to_string().as_str());
        Ok(found.filter(ours))
    }

    /// Whether the move `made_for` made the container called `name`, and
    /// whether that's finished. None when it didn't.
    pub(crate) async fn has_made(
        &self,
        name: &str,
        made_for: IdempotencyKey,
    ) -> Result<Option<bool>, String> {
        let name = InstanceName::new(name).map_err(|error| error.to_string())?;
        let found = self.made_by(&name, made_for).await?;
        Ok(found.map(|found| finished(&found)))
    }

    /// Takes away the container the move `made_for` made, calling it off
    /// first while it's being made. One that somebody uses by now stays, and
    /// so does any other of that name. The image goes too when `fetched`
    /// says it came for this and nothing else uses it. Gives why something
    /// stays.
    pub(crate) async fn unmake(
        &self,
        workspace: WorkspaceId,
        name: &str,
        made_for: IdempotencyKey,
        fetched: bool,
    ) -> Result<(), String> {
        let name = InstanceName::new(name).map_err(|error| error.to_string())?;
        if matches!(
            self.state_of(workspace),
            Some(WorkspaceState::Creating { .. })
        ) {
            self.shared().called_off.insert(workspace);
            self.inner.called.notify_waiters();
        }
        drop(self.begin_after(workspace).await);
        match self.made_by(&name, made_for).await? {
            Some(found) => {
                if finished(&found)
                    && let Some(why) = self.in_use(workspace, &found, &name).await
                {
                    return Err(why);
                }
                info!(instance = %name, "taking away a container made for a move that's off");
                if let ActionOutcome::Refused { reason } = self.delete(workspace, true).await {
                    return Err(format!("{name} stays there. {reason}"));
                }
                // It's deleted once nothing changes it any more.
                drop(self.begin_after(workspace).await);
                if let Some(WorkspaceState::Failed { reason }) = self.state_of(workspace) {
                    return Err(format!("{name} stays there. {reason}"));
                }
            }
            // It never got as far as Incus, so at most its record is here.
            // A container by that name that came meanwhile isn't the move's.
            None => {
                if matches!(
                    self.state_of(workspace),
                    Some(WorkspaceState::Failed { .. })
                ) {
                    self.forget(workspace);
                }
                return Ok(());
            }
        }
        if fetched {
            self.drop_image().await;
        }
        Ok(())
    }

    /// Why a finished container that was made for a move stays, or none when
    /// nobody uses it.
    async fn in_use(
        &self,
        workspace: WorkspaceId,
        found: &Instance,
        name: &InstanceName,
    ) -> Option<String> {
        let record = self.record(workspace)?;
        let here = self.config().hub.pick(|entity| match entity {
            Entity::Agent(agent) if agent.workspace == workspace => Some(()),
            _ => None,
        });
        if !here.is_empty() || !record.keys.agents.is_empty() {
            return Some(format!("{name} stays there, since an agent runs in it."));
        }
        let unsaved = self.unpushed(&record, found, name).await?;
        Some(format!("{name} stays there. {unsaved}"))
    }

    /// Deletes the image containers start from, if Incus fetched it and no
    /// instance comes from it. Failing to leaves it, and Incus lets it go
    /// itself when nothing uses it for a while.
    async fn drop_image(&self) {
        let creating = |state: &WorkspaceState| matches!(state, WorkspaceState::Creating { .. });
        if (self.shared().records.values()).any(|record| creating(&record.state)) {
            return;
        }
        let (Ok(images), Ok(instances)) =
            (self.incus().images().await, self.incus().instances().await)
        else {
            return;
        };
        for image in images
            .iter()
            .filter(|image| image.cached && image.is(IMAGE))
        {
            let from = |at: &Instance| at.key(BASE_IMAGE) == Some(image.fingerprint.as_str());
            if instances.iter().any(from) {
                continue;
            }
            if let Err(error) = self.incus().delete_fetched(image).await {
                warn!(%error, "couldn't delete the image fetched for a move");
            }
        }
    }

    /// Waits until the create of `workspace` is called off and Incus made
    /// the container, which `there` says. Before that there's nothing to
    /// delete yet, and Incus would go on making it.
    pub(super) async fn called_off(&self, workspace: WorkspaceId, there: &AtomicBool) {
        loop {
            let called = self.inner.called.notified();
            tokio::pin!(called);
            // Listening from here, so a call that comes now still wakes it.
            called.as_mut().enable();
            if there.load(Ordering::Relaxed) && self.shared().called_off.contains(&workspace) {
                return;
            }
            called.await;
        }
    }
}

/// Whether a container's create got to its end.
fn finished(found: &Instance) -> bool {
    Keys::decode(&found.config).is_ok_and(|keys| keys.recipe > 0)
}

/// Why a request was refused.
fn reason(outcome: ActionOutcome) -> String {
    match outcome {
        ActionOutcome::Refused { reason } => reason,
        // A create by that name that's underway answers as if it were made.
        ActionOutcome::Created { .. } => {
            "A container by that name is already being made there.".to_owned()
        }
        other => format!("maxd answered {other:?}"),
    }
}
