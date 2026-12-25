// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The projects that are yours, which the sidebar lists. Every folder an
//! agent runs in has a workspace here, and most are no project of yours: a
//! session a script started, a test's fixture, a scratch folder. So `maxd`
//! keeps the ones that are, and clients gather the rest under Other places.
//!
//! A project becomes yours when an agent starts, forks or goes on in it
//! through MaxHQ, when you add it, and when an agent adds it for you with
//! `add_project` or makes its repository in a turn, as the session manager
//! notices. A session `maxd` only sees running adds nothing. One you took out stays
//! out until you, or an agent you asked, add it again.
//!
//! The first run that keeps the list fills it from what's there, so an
//! update empties nobody's sidebar.
//!
//! The list goes out with the hidden projects, whose keeper every client
//! already knows.

use std::path::{Path, PathBuf};

use maxhq_protocol::agents::Actor;
use maxhq_protocol::ids::{DeviceId, ProjectId, WorkspaceId};
use maxhq_protocol::message::{ActionOutcome, ProjectToAdd};
use maxhq_protocol::model::{HiddenProjects, OwnProject, WorkspaceLocation};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use tracing::warn;

use crate::db::{Db, RecordError};
use crate::hub::Hub;

/// Why a scratch folder can't be a project.
const TEMPORARY: &str = "That's a temporary folder with no remote, so it can't be a project";

/// A project's row: that it's yours, or that you took it out.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Row {
    /// The project, who added it and when.
    #[serde(flatten)]
    pub own: OwnProject,
    /// Whether you took it out since, which keeps it out until you add it.
    #[serde(default)]
    pub removed: bool,
}

/// What says a project is yours, which decides whether it beats your taking
/// it out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Because {
    /// You added it or started an agent in it, or an agent added it when
    /// you asked. It counts whatever was there.
    Asked,
    /// An agent, a task or a restart found it in use. It never brings back
    /// one you took out.
    Used,
}

/// Publishes this device's lists. `known` is false until the first run has
/// filled the list, and clients then list every project, as before.
pub fn show(hub: &Hub, db: &Db, known: bool) -> rusqlite::Result<()> {
    let device = hub.device().id;
    let every = matches!(
        hub.get(&EntityKey::DeviceSettings(device)),
        Some(Entity::DeviceSettings(settings)) if settings.every_project
    );
    let own = if every || !known {
        None
    } else {
        let rows = db.own_projects()?;
        Some(
            rows.iter()
                .filter(|row| !row.removed)
                .map(|row| row.own)
                .collect(),
        )
    };
    let projects = db.hidden_projects()?;
    hub.apply([Change::Upsert {
        value: Entity::HiddenProjects(HiddenProjects {
            device,
            projects,
            own,
        }),
    }]);
    Ok(())
}

/// Makes `project` yours, added by `by`, or by you when none. Gives whether
/// that changed the list. A project that already is yours keeps who added it
/// until you do so yourself.
pub fn keep(
    db: &Db,
    project: ProjectId,
    by: Option<Actor>,
    because: Because,
) -> Result<bool, RecordError> {
    let before = db.own_project(project)?;
    let own = match before {
        Some(row) if row.removed && because == Because::Used => return Ok(false),
        Some(row) if !row.removed && (row.own.by.is_none() || by.is_some()) => return Ok(false),
        // It was yours through an agent, and now by your own hand.
        Some(row) if !row.removed => OwnProject {
            by: None,
            ..row.own
        },
        _ => OwnProject {
            project,
            by,
            at: Timestamp::now(),
        },
    };
    db.put_own_project(&Row {
        own,
        removed: false,
    })?;
    Ok(true)
}

/// [`keep`], then shows the list when it changed.
pub fn keep_and_show(
    hub: &Hub,
    db: &Db,
    project: ProjectId,
    by: Option<Actor>,
    because: Because,
) -> Result<(), String> {
    let changed =
        keep(db, project, by, because).map_err(|err| format!("couldn't store it: {err}"))?;
    if changed {
        show(hub, db, true).map_err(|err| format!("couldn't read your projects: {err}"))?;
    }
    Ok(())
}

/// The first run's list: every project MaxHQ has a mark of yours on, which
/// is an agent it holds, a clone it made, a note or settings of its own.
/// `held` are the workspaces of the agents it holds. Who started those isn't
/// told, as they're no news to you.
pub fn fill(hub: &Hub, db: &Db, held: &[WorkspaceId]) -> Result<(), RecordError> {
    let cloned = db.folders()?;
    let cloned = cloned.iter().filter(|folder| folder.is_dir());
    let places = held
        .iter()
        .copied()
        .chain(cloned.map(|folder| hub.locate_folder(folder)));
    let mut found: Vec<ProjectId> = places.filter_map(|place| hub.project_of(place)).collect();
    found.extend(db.marked_projects()?);
    for project in found {
        keep(db, project, None, Because::Used)?;
    }
    Ok(())
}

/// The folders on this device whose content is thrown away: the system's
/// temp folders and the caches in `home`.
pub fn scratch_folders(home: Option<&Path>) -> Vec<PathBuf> {
    // macOS opens its own under /private too, and gives each user a temp
    // folder in /var/folders.
    let system: &[&str] = if cfg!(target_os = "macos") {
        &[
            "/tmp",
            "/private/tmp",
            "/var/tmp",
            "/private/var/tmp",
            "/var/folders",
            "/private/var/folders",
        ]
    } else if cfg!(unix) {
        &["/tmp", "/var/tmp", "/dev/shm"]
    } else {
        &[]
    };
    let caches: &[&str] = if cfg!(target_os = "macos") {
        &[".cache", "Library/Caches"]
    } else if cfg!(unix) {
        &[".cache"]
    } else {
        &["AppData/Local/Temp"]
    };
    let own = home
        .iter()
        .flat_map(|home| caches.iter().map(move |cache| home.join(cache)));
    // `TMPDIR` may name another, but never a folder that holds your home.
    let named = std::env::temp_dir();
    let named = home
        .is_none_or(|home| !home.starts_with(&named))
        .then_some(named);
    system
        .iter()
        .map(PathBuf::from)
        .chain(own)
        .chain(named)
        .collect()
}

/// The main folders of `wanted` projects on this device.
pub fn main_folders(hub: &Hub, wanted: impl Fn(ProjectId) -> bool) -> Vec<PathBuf> {
    let device = hub.device().id;
    hub.pick(|entity| match entity {
        Entity::Workspace(workspace)
            if workspace.device == device
                && workspace.main.is_none()
                && workspace.project.is_some_and(&wanted) =>
        {
            match &workspace.location {
                WorkspaceLocation::Folder { path } => Some(PathBuf::from(path)),
                WorkspaceLocation::Container { .. } => None,
            }
        }
        _ => None,
    })
}

/// Adds the project `path` is in, or `path` itself outside any checkout.
/// It reads the disk. Gives the folder's workspace and the project's name.
pub fn add_folder(
    hub: &Hub,
    db: &Db,
    path: &Path,
    by: Option<Actor>,
) -> Result<(WorkspaceId, String), String> {
    crate::session::usable_folder(hub, path)?;
    let workspace = hub.locate_folder(path);
    let project = hub
        .project_of(workspace)
        .ok_or_else(|| TEMPORARY.to_owned())?;
    let name = match hub.get(&EntityKey::Project(project)) {
        Some(Entity::Project(project)) => project.name,
        _ => String::new(),
    };
    add(hub, db, project, by)?;
    Ok((workspace, name))
}

/// Makes `project` yours because you asked, shows it again if it was hidden
/// and keeps its main folder here, so it's still there after a restart with
/// no agent in it.
fn add(hub: &Hub, db: &Db, project: ProjectId, by: Option<Actor>) -> Result<(), String> {
    let store = |err: rusqlite::Error| format!("couldn't store it: {err}");
    for folder in main_folders(hub, |one| one == project) {
        db.add_folder(&folder.to_string_lossy(), Timestamp::now())
            .map_err(store)?;
    }
    db.set_project_hidden(project, false).map_err(store)?;
    keep(db, project, by, Because::Asked).map_err(|err| format!("couldn't store it: {err}"))?;
    show(hub, db, true).map_err(|err| format!("couldn't read your projects: {err}"))
}

/// Answers `AddProject`, off the loop.
pub async fn answer_add(hub: Hub, db: Db, device: DeviceId, what: ProjectToAdd) -> ActionOutcome {
    if device != hub.device().id {
        return refused("that folder is on another device");
    }
    let added = tokio::task::spawn_blocking(move || match what {
        ProjectToAdd::Known { project } => {
            add(&hub, &db, project, None).map(|()| ActionOutcome::Done)
        }
        ProjectToAdd::Folder { path } => add_folder(&hub, &db, Path::new(&path), None)
            .map(|(workspace, _)| ActionOutcome::Created { workspace }),
    });
    match added.await {
        Ok(Ok(outcome)) => outcome,
        Ok(Err(reason)) => refused(reason),
        Err(err) => refused(format!("couldn't add it: {err}")),
    }
}

/// Answers `RemoveProject`: keeps the project out until someone adds it.
pub fn answer_remove(hub: &Hub, db: &Db, device: DeviceId, project: ProjectId) -> ActionOutcome {
    if device != hub.device().id {
        return refused("that list is on another device");
    }
    let row = Row {
        own: OwnProject {
            project,
            by: None,
            at: Timestamp::now(),
        },
        removed: true,
    };
    if let Err(err) = db.put_own_project(&row) {
        return refused(format!("couldn't store it: {err}"));
    }
    match show(hub, db, true) {
        Ok(()) => ActionOutcome::Done,
        Err(err) => refused(format!("couldn't read your projects: {err}")),
    }
}

fn refused(reason: impl Into<String>) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: reason.into(),
    }
}

/// Logs what went wrong when a project MaxHQ saw in use wasn't kept. The
/// agent runs either way.
pub fn note_used(hub: &Hub, db: &Db, workspace: WorkspaceId, by: Option<Actor>) {
    let Some(project) = hub.project_of(workspace) else {
        return;
    };
    let because = if by.is_none() {
        Because::Asked
    } else {
        Because::Used
    };
    if let Err(err) = keep_and_show(hub, db, project, by, because) {
        warn!(%project, "a project wasn't added to the sidebar: {err}");
    }
}
