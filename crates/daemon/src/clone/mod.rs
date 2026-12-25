// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Folder workspaces that MaxHQ clones: `CloneFolder`, `CloneUrl` and the
//! requests that cancel, retry and remove a clone. The [`tracker`] runs git,
//! and this shows each clone as its folder's workspace in the hub and saves
//! the folder once it's cloned, so it's shown again after a restart. The
//! project of one from an address becomes yours then.

pub(crate) mod made;
mod tracker;

pub(crate) use tracker::{redact, For, Left, Tracker};

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use maxhq_core::fs::{write_atomic, Atomic};
use maxhq_core::{clone_url, names};
use maxhq_protocol::ids::{DeviceId, ProjectId, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::CloneProgress;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use tracing::warn;

use self::tracker::{Sink, Spec};
use crate::db::Db;
use crate::hub::Hub;
use crate::own_projects;
use crate::server::not_yet;

/// The clones the request functions answer through.
static CLONES: OnceLock<Clones> = OnceLock::new();

struct Clones {
    tracker: Arc<Tracker>,
    hub: Hub,
}

/// Makes the clones on this device answer requests, with the `git` on
/// PATH. Only the first call counts. Gives them, for the checkouts moves
/// make. `file` holds the ones that run.
pub fn install(hub: Hub, db: Db, file: PathBuf) -> Arc<Tracker> {
    let device = hub.device().id;
    let sink = Shown {
        hub: hub.clone(),
        db,
        running: Running::kept_in(file),
    };
    let tracker = Tracker::new(device, "git", Arc::new(sink));
    let _ = CLONES.set(Clones {
        tracker: tracker.clone(),
        hub,
    });
    tracker
}

/// Clones with the program `git` that show in `hub` and are kept in `db`.
#[cfg(test)]
pub(crate) fn shown_by(hub: Hub, db: Db, git: impl Into<std::ffi::OsString>) -> Arc<Tracker> {
    let device = hub.device().id;
    let running = Running::default();
    Tracker::new(device, git, Arc::new(Shown { hub, db, running }))
}

/// The clones the last `maxd` stopped in the middle of, which `file` holds.
/// Read them before [`install`] writes it again.
pub fn left_in(file: &Path) -> Vec<Left> {
    match fs::read(file) {
        Ok(text) => serde_json::from_slice(&text).unwrap_or_else(|err| {
            warn!("couldn't read which clones were running: {err}");
            Vec::new()
        }),
        Err(err) => {
            if err.kind() != io::ErrorKind::NotFound {
                warn!("couldn't read which clones were running: {err}");
            }
            Vec::new()
        }
    }
}

/// Shows the folders MaxHQ cloned before, those still there, and takes away
/// what the clones in `left` made so far.
pub async fn restore(hub: Hub, db: Db, clones: Arc<Tracker>, left: Vec<Left>) {
    for clone in left {
        clones.cut_off(clone).await;
    }
    let shown = tokio::task::spawn_blocking(move || {
        let folders = match db.folders() {
            Ok(folders) => folders,
            Err(err) => {
                warn!("couldn't read the cloned folders: {err}");
                return;
            }
        };
        for folder in folders.iter().filter(|folder| folder.is_dir()) {
            hub.locate_folder(folder);
        }
    });
    let _ = shown.await;
}

/// Answers `CloneFolder`: starts cloning `project`'s repo into `name` in
/// `parent`. The answer is the new folder's workspace, which shows the
/// clone from the start.
pub async fn start(
    project: ProjectId,
    device: DeviceId,
    parent: String,
    name: String,
) -> ActionOutcome {
    let Some(clones) = CLONES.get() else {
        return not_yet();
    };
    if device != clones.hub.device().id {
        return refused("That folder is for another device.".to_owned());
    }
    let Some(url) = repo_url(&clones.hub, project) else {
        return refused("maxd doesn't know that project's repository on this device.".to_owned());
    };
    let started = clones
        .tracker
        .start(project, url, parent, name, For::Project);
    created(started.await)
}

/// Answers `CloneUrl`: starts cloning the repository at `url`, which nobody
/// here may have seen, into `name` in `parent`. Nothing is made for an
/// address that `maxhq_core::clone_url` doesn't take.
pub async fn from_address(
    device: DeviceId,
    url: String,
    parent: String,
    name: String,
) -> ActionOutcome {
    let Some(clones) = CLONES.get() else {
        return not_yet();
    };
    let here = clones.hub.device().id;
    if device != here {
        return refused("That folder is for another device.".to_owned());
    }
    let home = maxhq_os::home::home_dir();
    created(at_address(&clones.tracker, here, home.as_deref(), url, &parent, name).await)
}

async fn at_address(
    tracker: &Arc<Tracker>,
    device: DeviceId,
    home: Option<&Path>,
    url: String,
    parent: &str,
    name: String,
) -> Result<WorkspaceId, String> {
    clone_url::check(&url)?;
    let parent = crate::folders::expand(parent.trim(), home)?;
    let parent = parent
        .into_os_string()
        .into_string()
        .map_err(|_| "The folder to clone into has a path that isn't UTF-8.".to_owned())?;
    let project = names::project(device, "", Some(&url)).id;
    tracker
        .start(project, url, parent, name, For::Address)
        .await
}

/// Answers `CloneCancel`.
pub async fn cancel(workspace: WorkspaceId) -> ActionOutcome {
    match CLONES.get() {
        Some(clones) => done(clones.tracker.cancel(workspace).await),
        None => not_yet(),
    }
}

/// Answers `CloneRetry`.
pub async fn retry(workspace: WorkspaceId) -> ActionOutcome {
    match CLONES.get() {
        Some(clones) => done(clones.tracker.retry(workspace).await),
        None => not_yet(),
    }
}

/// Answers `CloneRemove`.
pub async fn remove(workspace: WorkspaceId) -> ActionOutcome {
    match CLONES.get() {
        Some(clones) => done(clones.tracker.remove(workspace).await),
        None => not_yet(),
    }
}

/// What to clone for `project`: the remote of its checkouts here, or the
/// repo this device's GitHub App reaches.
fn repo_url(hub: &Hub, project: ProjectId) -> Option<String> {
    match hub.get(&EntityKey::Project(project)) {
        Some(Entity::Project(found)) if found.repo.is_some() => found.repo,
        _ => crate::workspace::app_repo_url(project),
    }
}

fn created(result: Result<WorkspaceId, String>) -> ActionOutcome {
    match result {
        Ok(workspace) => ActionOutcome::Created { workspace },
        Err(reason) => refused(reason),
    }
}

fn done(result: Result<(), String>) -> ActionOutcome {
    match result {
        Ok(()) => ActionOutcome::Done,
        Err(reason) => refused(reason),
    }
}

fn refused(reason: String) -> ActionOutcome {
    ActionOutcome::Refused { reason }
}

/// Shows clones in the hub, and saves the folders that finish.
struct Shown {
    hub: Hub,
    db: Db,
    running: Running,
}

/// The clones git runs for now, kept in a file so the next `maxd` can take
/// away what's left of them. In memory alone when there's no file, as in a
/// test.
#[derive(Default)]
struct Running {
    file: Option<PathBuf>,
    now: Mutex<Vec<Left>>,
}

impl Running {
    fn kept_in(file: PathBuf) -> Self {
        Self {
            file: Some(file),
            ..Self::default()
        }
    }

    fn change(&self, clone: Left, runs: bool) {
        let mut now = self.now.lock().unwrap_or_else(PoisonError::into_inner);
        now.retain(|other| *other != clone);
        if runs {
            now.push(clone);
        }
        let Some(file) = &self.file else {
            return;
        };
        let kept = serde_json::to_vec(&*now)
            .map_err(io::Error::from)
            .and_then(|text| write_atomic(file, &text, Atomic::PRIVATE));
        if let Err(err) = kept {
            warn!("couldn't keep which clones run: {err}");
        }
    }
}

impl Sink for Shown {
    fn show(&self, clone: &Spec, progress: CloneProgress) {
        let address = clone.address();
        self.hub
            .show_clone(&clone.folder, clone.project, address, progress);
    }

    fn done(&self, clone: &Spec) {
        let (hub, db, folder) = (self.hub.clone(), self.db.clone(), clone.folder.clone());
        let asked = clone.address().is_some();
        // Reading the new checkout and saving it touch the disk.
        tokio::task::spawn_blocking(move || {
            save(&db, &folder);
            hub.cloned(&folder);
            if asked && let Err(err) = own_projects::add_folder(&hub, &db, &folder, None) {
                warn!(folder = %folder.display(), "a cloned project wasn't added: {err}");
            }
        });
    }

    fn removed(&self, clone: &Spec) {
        self.hub.forget_clone(&clone.folder);
    }

    fn runs(&self, left: Left, now: bool) {
        self.running.change(left, now);
    }
}

fn save(db: &Db, folder: &Path) {
    let Some(path) = folder.to_str() else {
        return;
    };
    if let Err(err) = db.add_folder(path, Timestamp::now()) {
        warn!(folder = %folder.display(), "couldn't save a cloned folder: {err}");
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use maxhq_protocol::ids::BootId;
    use maxhq_protocol::model::{CloneStage, CloneState, Device, WorkspaceLocation};

    use super::*;
    use crate::testing::TempDir;

    fn hub() -> Hub {
        Hub::new(
            Device {
                id: DeviceId::derive("test"),
                name: "mac".into(),
                os: "macos".into(),
                boot_id: BootId("b".into()),
                maxd_version: "0.1.0".into(),
                winding_down_until: None,
                restart: None,
                workspace_host: None,
                build: None,
                target: None,
                wsl: None,
                mac_service: None,
                low_disks: Vec::new(),
                limits: None,
            },
            HashMap::new(),
        )
    }

    fn shown(hub: &Hub, folder: &Path) -> Option<maxhq_protocol::model::Workspace> {
        let location = WorkspaceLocation::Folder {
            path: folder.to_str().unwrap().to_owned(),
        };
        let id = names::workspace(hub.device().id, &location);
        match hub.get(&EntityKey::Workspace(id)) {
            Some(Entity::Workspace(found)) => Some(found),
            _ => None,
        }
    }

    /// Waits until `check` holds.
    #[cfg(unix)]
    async fn until(what: &str, check: impl Fn() -> bool) {
        use std::time::{Duration, Instant};

        let start = Instant::now();
        while !check() {
            assert!(
                start.elapsed() < Duration::from_secs(10),
                "never saw {what}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    // The fake git is a shell script, which Windows can't start by itself.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_clone_shows_in_the_hub_and_its_folder_survives_a_restart() {
        let dir = TempDir::new();
        let parent = dir.path().canonicalize().unwrap();
        let db = Db::open(&dir.path().join(crate::db::FILE)).unwrap();
        let hub = hub();
        let git = parent.join("git");
        let body = "for into in \"$@\"; do :; done\nmkdir -p \"$into/.git\"";
        fs::write(&git, format!("#!/bin/sh\n{body}\n")).unwrap();
        maxhq_os::fsmode::set_mode(&git, 0o755).unwrap();
        let tracker = shown_by(hub.clone(), db.clone(), git.into_os_string());

        let project = ProjectId::derive("project");
        let parent_text = parent.to_str().unwrap().to_owned();
        let url = "https://example.com/owner/name.git".to_owned();
        let workspace = tracker
            .start(project, url, parent_text, "name".to_owned(), For::Project)
            .await
            .unwrap();
        let folder = parent.join("name");
        until("the clone finish", || {
            shown(&hub, &folder).is_some_and(|found| found.clone.is_none())
        })
        .await;
        let found = shown(&hub, &folder).unwrap();
        assert_eq!(found.id, workspace);
        assert!(!hub.in_clone(&folder.join("src")));
        assert_eq!(db.folders().unwrap(), std::slice::from_ref(&folder));

        // A new run of maxd shows it again, but not a folder that's gone.
        db.add_folder("/nowhere/gone", Timestamp::now()).unwrap();
        let again = self::hub();
        let clones = shown_by(again.clone(), db.clone(), "git");
        restore(again.clone(), db.clone(), clones, Vec::new()).await;
        assert_eq!(shown(&again, &folder).unwrap().id, workspace);
        assert!(shown(&again, Path::new("/nowhere/gone")).is_none());
        // A copy of a project makes it no more yours than it was.
        assert_eq!(db.own_projects().unwrap(), []);
    }

    const ADDRESS: &str = "https://github.com/Owner/Comet.git";

    #[cfg(unix)]
    fn project_of(hub: &Hub) -> Option<maxhq_protocol::model::Project> {
        let id = names::project(hub.device().id, "", Some(ADDRESS)).id;
        match hub.get(&EntityKey::Project(id)) {
            Some(Entity::Project(found)) => Some(found),
            _ => None,
        }
    }

    /// A tracker over a `git` that runs `body`, and what it needs around it.
    #[cfg(unix)]
    fn at_an_address(dir: &TempDir, body: &str) -> (Hub, Db, Arc<Tracker>) {
        let db = Db::open(&dir.path().join(crate::db::FILE)).unwrap();
        let hub = hub();
        let git = dir.path().join("git");
        fs::write(&git, format!("#!/bin/sh\n{body}\n")).unwrap();
        maxhq_os::fsmode::set_mode(&git, 0o755).unwrap();
        let tracker = shown_by(hub.clone(), db.clone(), git.into_os_string());
        (hub, db, tracker)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_repository_from_its_address_becomes_a_project_of_yours() {
        let dir = TempDir::new();
        let home = dir.path().canonicalize().unwrap();
        // It makes the repository git would have cloned, with no commits.
        let body = format!(
            "for into in \"$@\"; do :; done\n\
             unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE\n\
             git init -q \"$into\" && git -C \"$into\" remote add origin {ADDRESS}"
        );
        let (hub, db, tracker) = at_an_address(&dir, &body);
        let me = hub.device().id;
        let (url, name) = (ADDRESS.to_owned(), "comet".to_owned());
        let workspace = at_address(&tracker, me, Some(&home), url, "~/code", name)
            .await
            .unwrap();
        // The project shows from the start, and is only yours once it's here.
        let project = project_of(&hub).unwrap();
        assert_eq!(project.name, "comet");
        assert_eq!(project.repo.as_deref(), Some(ADDRESS));
        let folder = home.join("code/comet");
        until("the project in the list", || {
            !db.own_projects().unwrap().is_empty()
        })
        .await;
        let own = db.own_projects().unwrap();
        assert_eq!((own[0].own.project, own[0].own.by), (project.id, None));
        let found = shown(&hub, &folder).unwrap();
        assert_eq!((found.id, found.clone), (workspace, None));
        assert_eq!(found.project, Some(project.id));
        assert_eq!(db.folders().unwrap(), [folder]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_removed_clone_takes_its_project_along_unless_it_was_there() {
        let dir = TempDir::new();
        let (hub, db, tracker) = at_an_address(&dir, "exit 1");
        let me = hub.device().id;
        let parent = dir.path().canonicalize().unwrap();
        let clone = async |name: &str| {
            let parent = parent.to_str().unwrap();
            let started = at_address(&tracker, me, None, ADDRESS.into(), parent, name.into());
            started.await.unwrap()
        };
        let (one, two) = (clone("one").await, clone("two").await);
        tracker.remove(one).await.unwrap();
        assert!(project_of(&hub).is_some(), "the other clone still has it");
        tracker.remove(two).await.unwrap();
        assert!(project_of(&hub).is_none());
        assert_eq!(db.own_projects().unwrap(), []);

        // One that a checkout here has stays.
        let checkout = parent.join("mine");
        fs::create_dir_all(checkout.join(".git")).unwrap();
        let config = format!("[remote \"origin\"]\n\turl = {ADDRESS}\n");
        fs::write(checkout.join(".git/config"), config).unwrap();
        fs::write(checkout.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        hub.locate_folder(&checkout);
        let again = clone("again").await;
        tracker.remove(again).await.unwrap();
        assert!(project_of(&hub).is_some());
    }

    #[tokio::test]
    async fn an_address_maxd_doesnt_take_makes_nothing() {
        let dir = TempDir::new();
        let db = Db::open(&dir.path().join(crate::db::FILE)).unwrap();
        let hub = hub();
        let tracker = shown_by(hub.clone(), db, "no-such-git");
        let parent = dir.path().join("new");
        for url in [
            "file:///etc",
            "ext::sh -c touch% /tmp/ran",
            "--upload-pack=touch",
            "https://user:hunter2@github.com/owner/name.git",
        ] {
            let parent = parent.to_str().unwrap();
            let refused = at_address(
                &tracker,
                hub.device().id,
                None,
                url.to_owned(),
                parent,
                "name".to_owned(),
            )
            .await
            .unwrap_err();
            assert!(!refused.contains("hunter2"), "{refused}");
        }
        assert!(!parent.exists());
        let made = |entity: &Entity| {
            matches!(entity, Entity::Project(_) | Entity::Workspace(_)).then_some(())
        };
        assert!(hub.pick(made).is_empty());
    }

    #[test]
    fn the_clones_that_run_are_kept_for_the_next_maxd() {
        let dir = TempDir::new();
        let file = dir.path().join("clones.json");
        assert_eq!(left_in(&file), []);
        let running = Running::kept_in(file.clone());
        let left: Vec<Left> = ["one", "two"]
            .map(|name| {
                serde_json::json!({
                    "project": ProjectId::derive("project"),
                    "folder": format!("/code/{name}"),
                    "address": ADDRESS,
                    "above": [],
                })
            })
            .into_iter()
            .map(|left| serde_json::from_value(left).unwrap())
            .collect();
        for clone in &left {
            running.change(clone.clone(), true);
        }
        assert_eq!(left_in(&file), left);
        running.change(left[0].clone(), false);
        assert_eq!(left_in(&file), left[1..]);
        fs::write(&file, "nonsense").unwrap();
        assert_eq!(left_in(&file), []);
    }

    #[test]
    fn a_clone_in_progress_holds_its_folder_until_it_is_removed() {
        let dir = TempDir::new();
        let hub = hub();
        let shown_by = Shown {
            hub: hub.clone(),
            db: Db::open(&dir.path().join(crate::db::FILE)).unwrap(),
            running: Running::default(),
        };
        let folder = dir.path().join("name");
        let location = WorkspaceLocation::Folder {
            path: folder.to_str().unwrap().to_owned(),
        };
        let workspace = names::workspace(hub.device().id, &location);
        let spec = Spec::testing(workspace, ProjectId::derive("project"), folder.clone());
        let cloning = CloneProgress {
            state: CloneState::Cloning {
                stage: CloneStage::Receiving,
                percent: Some(42),
                stalled: false,
            },
        };
        shown_by.show(&spec, cloning.clone());
        assert_eq!(shown(&hub, &folder).unwrap().clone, Some(cloning));
        assert!(hub.in_clone(&folder.join("src")));
        // An agent seen in the folder meanwhile doesn't make it a checkout.
        hub.locate_folder(&folder);
        assert!(hub.in_clone(&folder));
        shown_by.removed(&spec);
        assert!(shown(&hub, &folder).is_none());
    }
}
