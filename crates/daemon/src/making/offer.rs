// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What this device could make for an agent whose project it lacks. This
//! only looks: it asks Incus what's there, git whether the remote can be
//! read, and the disk whether the name is free.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use maxhq_core::bounded::{self, RunError};
use maxhq_core::git::{checkout_at, normalize_remote};
use maxhq_core::moving::making::{container_bytes, folder_name, reach_of, Reach};
use maxhq_core::names;
use maxhq_protocol::making::{CodeFrom, NewPlace, PlaceKind, ProjectLook};
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::state::{Entity, EntityKey};

use super::Makes;
use crate::clone::made::taken;
use crate::clone::redact;
use crate::guest::worktree;
use crate::worktrees::blocking;

/// How long a remote has to answer whether this device reads it. The app
/// waits half a minute for all of a look.
const REACH_WITHIN: Duration = Duration::from_secs(12);

/// A place this device could make.
#[derive(Clone)]
pub(crate) struct Could {
    /// The place.
    pub(crate) place: NewPlace,
    /// The folder whose disk it goes on, for a checkout.
    pub(crate) parent: Option<PathBuf>,
    /// The bytes free where a container goes, when Incus says.
    pub(crate) free: Option<u64>,
    /// The branch a checkout starts on, when that's known.
    pub(crate) starts: Option<String>,
}

/// What a remote says when git asks it from here.
struct Said {
    reach: Reach,
    /// The branch it starts on, or none when there's nothing on it to clone.
    starts: Option<String>,
}

/// Both places, each with why it can't be made when it can't.
pub(crate) struct Offered {
    /// A container, or none when there's no Incus here.
    pub(crate) container: Option<Result<Could, String>>,
    /// A checkout in a folder.
    pub(crate) checkout: Result<Could, String>,
    /// Whether container workspaces are here.
    pub(crate) has_containers: bool,
    /// Whether checkouts in folders are.
    pub(crate) has_folders: bool,
}

impl Makes {
    /// What this device could make for `project`.
    pub(crate) async fn offer(&self, project: &ProjectLook) -> Offered {
        let project = self.known(project);
        let has_containers = !self.containers_here().is_empty();
        let folders = self.parents().await;
        let (container, checkout) =
            tokio::join!(self.container(&project), self.checkout(&project, &folders));
        Offered {
            container,
            checkout,
            has_containers,
            has_folders: !folders.is_empty(),
        }
    }

    /// The place of `kind` as it would be made now, for a yes that names it.
    pub(super) async fn again(
        &self,
        project: &ProjectLook,
        kind: &PlaceKind,
    ) -> Result<NewPlace, String> {
        let project = self.known(project);
        let could = match kind {
            PlaceKind::Container { .. } => {
                let found = self.container(&project).await;
                found.unwrap_or_else(|| Err(NO_INCUS.to_owned()))?
            }
            PlaceKind::Checkout { .. } => {
                let folders = self.parents().await;
                self.checkout(&project, &folders).await?
            }
        };
        Ok(could.place)
    }

    /// What's asked about `project`, with what this device knows itself in
    /// place of what it was told.
    fn known(&self, asked: &ProjectLook) -> ProjectLook {
        let mut project = asked.clone();
        match self.0.hub.get(&EntityKey::Project(asked.project)) {
            Some(Entity::Project(here)) => {
                project.name = here.name;
                project.remote = here.repo.or(project.remote);
            }
            _ => {
                // A remote that isn't the project's own is nobody's.
                let device = self.0.device;
                let same =
                    |remote: &String| names::project(device, "", Some(remote)).id == asked.project;
                let named = |remote: &String| normalize_remote(remote).is_none() || same(remote);
                project.remote = project.remote.filter(named);
            }
        }
        project
    }

    /// The remote git clones `project` from here.
    pub(super) fn remote(&self, asked: &ProjectLook) -> Option<String> {
        self.known(asked).remote
    }

    async fn container(&self, project: &ProjectLook) -> Option<Result<Could, String>> {
        let containers = self.0.containers.as_ref()?;
        if !containers.capable() {
            return None;
        }
        let remote = project.remote.as_deref();
        if let Some(remote) = remote.filter(|_| project.unpushed && project.sends) {
            return Some(Err(format!(
                "A container gets the project from {}, and nothing the agent works on was pushed \
                 there yet.",
                redact(remote)
            )));
        }
        let would = containers.would_make(project.project, remote).await;
        Some(would.map(|would| Could {
            place: NewPlace {
                workspace: would.workspace,
                kind: PlaceKind::Container {
                    name: would.name,
                    image: would.image.to_owned(),
                    image_there: would.image_there,
                    pool: would.pool,
                    memory: would.memory,
                    starts_with_device: would.starts_with_device,
                },
                code: CodeFrom::Remote {
                    url: redact(&would.url),
                },
                bytes: container_bytes(would.image_there, project.bytes),
                sized: project.bytes.is_some(),
            },
            parent: None,
            free: would.free,
            starts: None,
        }))
    }

    async fn checkout(&self, project: &ProjectLook, folders: &[PathBuf]) -> Result<Could, String> {
        let device = self.0.hub.device().name.clone();
        let (parent, folder) = self.folder_for(project, folders, &device).await?;
        let (code, starts) = self.code_for(project, &device).await?;
        let path = folder.to_string_lossy().into_owned();
        let location = WorkspaceLocation::Folder { path: path.clone() };
        Ok(Could {
            place: NewPlace {
                workspace: names::workspace(self.0.device, &location),
                kind: PlaceKind::Checkout { folder: path },
                code,
                bytes: project.bytes.unwrap_or_default(),
                sized: project.bytes.is_some(),
            },
            parent: Some(parent),
            free: None,
            starts,
        })
    }

    /// The folder a checkout goes in and the one it gets: in the folder your
    /// settings name, else where most checkouts here are, else in your home.
    async fn folder_for(
        &self,
        project: &ProjectLook,
        folders: &[PathBuf],
        device: &str,
    ) -> Result<(PathBuf, PathBuf), String> {
        let set = match self.0.hub.get(&EntityKey::DeviceSettings(self.0.device)) {
            Some(Entity::DeviceSettings(settings)) => settings.clamped().checkout_folder,
            _ => None,
        };
        let chosen = set.is_some();
        let home = self.0.home.as_deref();
        let parent = set
            .map(|folder| crate::folders::expand(&folder, home))
            .transpose()?
            .or_else(|| folders.first().cloned())
            .or_else(|| self.0.home.clone())
            .ok_or_else(|| {
                format!(
                    "{device} has no folder to put it in. The user can set one for new checkouts \
                     in MaxHQ's Settings, on that device's page."
                )
            })?;
        let remote = project.remote.as_deref().and_then(normalize_remote);
        let name = remote.as_deref().map_or(&*project.name, names::last_name);
        // The remote's own spelling of the name, which is only compared in
        // lower case.
        let spelled = project.remote.as_deref().and_then(|remote| {
            let last = names::last_name(remote.trim_end_matches(".git"));
            last.eq_ignore_ascii_case(name).then_some(last)
        });
        let name = folder_name(spelled.unwrap_or(name))
            .ok_or_else(|| format!("MaxHQ can't name a folder on {device} after the project."))?;
        let (id, here) = (project.project, self.0.device);
        let device = device.to_owned();
        blocking(move || {
            let parent = match maxhq_core::fs_ext::canonicalize(&parent) {
                Ok(parent) if parent.is_dir() && parent.is_absolute() => parent,
                _ => {
                    let fix = if chosen {
                        "The user can make it, or set another for new checkouts in MaxHQ's \
                         Settings, on that device's page."
                    } else {
                        "The user can set a folder for new checkouts in MaxHQ's Settings, on that \
                         device's page."
                    };
                    return Err(format!(
                        "{device} has no folder {} to put it in. {fix}",
                        parent.display()
                    ));
                }
            };
            let folder = parent.join(&name);
            if !taken(&folder) {
                return Ok((parent, folder));
            }
            let same = checkout_at(&folder).is_some_and(|checkout| {
                let root = folder.to_string_lossy();
                names::project(here, &root, checkout.remote.as_deref()).id == id
            });
            let shown = folder.display();
            Err(if same {
                format!("{device} has the project in {shown} already. Give that as `folder`.")
            } else {
                format!(
                    "{device} has something else called {shown}, so the project can't go there. \
                     The user can move or rename that, or set another folder for new checkouts in \
                     MaxHQ's Settings, on that device's page. If it is the project, give it as \
                     `folder`."
                )
            })
        })
        .await?
    }

    /// Where the code of `project` comes from, with the branch a checkout of
    /// it starts on: its remote when this device reads it and what the agent
    /// works on is there, else the device the agent leaves.
    async fn code_for(
        &self,
        project: &ProjectLook,
        device: &str,
    ) -> Result<(CodeFrom, Option<String>), String> {
        let sent = || (CodeFrom::Device, project.starts.clone());
        // One with no host is a folder on the device that says it.
        let remote = project
            .remote
            .clone()
            .filter(|remote| normalize_remote(remote).is_some());
        let Some(remote) = remote else {
            return if project.sends {
                Ok(sent())
            } else {
                Err(format!(
                    "The project has no remote that MaxHQ could clone on {device}, and it can't \
                     come from the agent's device. The user can put it on {device} first."
                ))
            };
        };
        if project.unpushed && project.sends {
            return Ok(sent());
        }
        let url = redact(&remote);
        let Said { reach, starts } = self.reach(remote).await?;
        match reach {
            Reach::Reads if starts.is_some() => Ok((CodeFrom::Remote { url }, starts)),
            Reach::Reads if project.sends => Ok(sent()),
            Reach::Reads => Err(format!(
                "{url} has nothing in it that MaxHQ could clone on {device}. The user can push \
                 the project there first."
            )),
            Reach::NoSignIn => Err(format!(
                "{device} has no sign-in that can read {url}. The user can sign in to it there \
                 first, such as with gh auth login in a terminal on {device} for GitHub."
            )),
            Reach::Out if project.sends => Ok(sent()),
            Reach::Out => Err(format!(
                "{device} can't reach {url}, and the project can't come from the agent's device. \
                 The user can clone it on {device} first."
            )),
        }
    }

    /// Whether git on this device reads `remote`, as a clone would, and the
    /// branch a clone of it starts on.
    async fn reach(&self, remote: String) -> Result<Said, String> {
        let program = self.0.git.clone();
        let dir = self.0.dir.clone();
        blocking(move || {
            let mut command = worktree::git(None);
            // The program is the one clones run, with the environment of
            // any git here that asks nobody anything.
            if program != "git" {
                let mut other = std::process::Command::new(&program);
                for (name, value) in command.get_envs() {
                    match value {
                        Some(value) => other.env(name, value),
                        None => other.env_remove(name),
                    };
                }
                command = other;
            }
            // Outside any repository, so no checkout's config counts.
            let _ = std::fs::create_dir_all(&dir);
            command
                .current_dir(&dir)
                .args(["ls-remote", "--quiet", "--symref", "--", &remote, "HEAD"])
                .env("GIT_ALLOW_PROTOCOL", "http:https:ssh:git")
                // As the clone does, so one that reads here reads there.
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CEILING_DIRECTORIES", &dir)
                .env("LC_ALL", "C");
            let no = |reach| Said {
                reach,
                starts: None,
            };
            match bounded::run(command, None, 64 * 1024, Instant::now() + REACH_WITHIN) {
                Ok(ran) if ran.ok => Ok(Said {
                    reach: Reach::Reads,
                    starts: starts_on(&String::from_utf8_lossy(&ran.stdout)),
                }),
                Ok(ran) => Ok(no(reach_of(&ran.stderr))),
                // Nothing answers, as behind a firewall that drops it.
                Err(RunError::TooLong) => Ok(no(Reach::Out)),
                Err(RunError::Start(err)) => Err(format!(
                    "That device can't clone the project, since git doesn't run there: {err}"
                )),
            }
        })
        .await?
    }

    /// The container workspaces here.
    fn containers_here(&self) -> Vec<()> {
        let device = self.0.device;
        self.0.hub.pick(|entity| match entity {
            Entity::Workspace(workspace)
                if workspace.device == device && workspace.managed.is_some() =>
            {
                Some(())
            }
            _ => None,
        })
    }

    /// The folders the checkouts here are in, the one with the most first. A
    /// worktree MaxHQ made for an agent doesn't count, nor does a folder
    /// inside a checkout.
    async fn parents(&self) -> Vec<PathBuf> {
        let device = self.0.device;
        let folders = self.0.hub.pick(|entity| match entity {
            Entity::Workspace(workspace) if workspace.device == device => {
                match &workspace.location {
                    WorkspaceLocation::Folder { path } if workspace.clone.is_none() => {
                        Some(PathBuf::from(path))
                    }
                    _ => None,
                }
            }
            _ => None,
        });
        let trees = self.0.db.worktrees().unwrap_or_default();
        let found = blocking(move || {
            let mut count: BTreeMap<PathBuf, usize> = BTreeMap::new();
            let made = |folder: &Path| trees.iter().any(|(tree, _)| folder.starts_with(tree));
            for folder in folders {
                // A linked worktree has a file there, not a folder.
                if made(&folder) || !folder.join(".git").is_dir() {
                    continue;
                }
                if let Some(parent) = folder.parent() {
                    *count.entry(parent.to_owned()).or_default() += 1;
                }
            }
            let mut parents: Vec<(PathBuf, usize)> = count.into_iter().collect();
            parents.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
            parents.into_iter().map(|(parent, _)| parent).collect()
        });
        found.await.unwrap_or_default()
    }
}

/// The branch a remote's own HEAD is on, from what `git ls-remote --symref`
/// printed, or a name for a commit on none. None when it has no HEAD.
fn starts_on(printed: &str) -> Option<String> {
    let mut lines = printed.lines();
    let first = lines.next()?;
    let branch = first
        .strip_prefix("ref: refs/heads/")
        .and_then(|rest| rest.strip_suffix("\tHEAD"));
    Some(branch.unwrap_or("HEAD").to_owned())
}

/// Why there's no container to make.
const NO_INCUS: &str = "That device doesn't run containers any more.";
