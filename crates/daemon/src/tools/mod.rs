// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The agent CLIs on the device and in its container workspaces: where
//! they are, what version they run, what the latest is, and updating them.
//! [`Tools`] publishes all of it as one [`DeviceTools`] entity.
//!
//! Each CLI has a mode in the device's settings, and [`updates`] installs
//! new versions by it. On the device the CLIs are yours, so MaxHQ updates
//! one only when it can without root, the way it was installed. In the
//! workspaces MaxHQ made, it installed them, so Claude updates itself there
//! as the agent user and the installer updates Codex. A new workspace
//! starts on the release the recipe pins, and keeps it when a newer one
//! can't be installed.
//!
//! Tools you ask MaxHQ to install go through [`install`]'s installer, in
//! its own folders, so they never touch yours.

use std::cmp::Ordering::Less;
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::future::BoxFuture;
use futures::FutureExt;
use maxhq_core::cli_versions;
use maxhq_os::which;
use maxhq_protocol::clis::{CliUpdateMode, CliUpdates, ToolCopy};
use maxhq_protocol::ids::WorkspaceId;
use maxhq_protocol::message::{ActionOutcome, ToolTarget};
use maxhq_protocol::model::{Tool, Vendor, Workspace, WorkspaceLocation, WorkspaceState};
use maxhq_protocol::state::{
    Change, DeviceTools, Entity, EntityKey, ToolInfo, ToolKind, ToolOwner, ToolPlace, ToolState,
    ToolUpdate,
};
use maxhq_protocol::time::Timestamp;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::Notify;
use tokio::time::MissedTickBehavior;
use tracing::{info, warn};

use crate::db::Db;
use crate::hub::{Command as HubCommand, Hub};
use crate::incus::{Incus, InstanceName};
use crate::recipe::{Exec, ExecError, ExecOutput, ExecUser};

pub mod android;
pub mod defs;
pub mod install;
pub mod resolve;
pub mod run;
pub mod starts;
mod updates;

use defs::Def;
use resolve::{Action, Probe};
use run::Locks;
use updates::Kept;

/// How often the latest versions are checked, and installed where a CLI's
/// mode is Automatic.
const LATEST_EVERY: Duration = Duration::from_secs(60 * 60);
/// How often an update that waits for agents to end their turn is looked at
/// again.
const WAITING_EVERY: Duration = Duration::from_secs(60);
/// How long a registry lookup may take.
const LATEST_WAIT: Duration = Duration::from_secs(4);
/// The most of a file read to spot a mise wrapper.
const WRAPPER_MAX_BYTES: u64 = 16 * 1024;

/// Where the latest release of a package comes from. Tests use a fake.
pub trait Registry: Send + Sync {
    /// The latest version of `package`, if it could be read.
    fn latest<'a>(&'a self, package: &'a str) -> BoxFuture<'a, Option<String>>;
}

/// The npm registry.
pub struct Npm(reqwest::Client);

impl Npm {
    /// A registry client.
    pub fn new() -> Self {
        // reqwest is built without a TLS crypto provider of its own.
        let _ = rustls::crypto::ring::default_provider().install_default();
        Self(
            reqwest::Client::builder()
                .timeout(LATEST_WAIT)
                .build()
                .unwrap_or_default(),
        )
    }
}

impl Registry for Npm {
    fn latest<'a>(&'a self, package: &'a str) -> BoxFuture<'a, Option<String>> {
        async move {
            #[derive(serde::Deserialize)]
            struct Latest {
                version: String,
            }
            let url = format!("https://registry.npmjs.org/{package}/latest");
            let response = self.0.get(url).send().await.ok()?.error_for_status().ok()?;
            let body = response.text().await.ok()?;
            Some(serde_json::from_str::<Latest>(&body).ok()?.version)
        }
        .boxed()
    }
}

/// Runs commands on the device as the user maxd runs as. It refuses
/// [`ExecUser::Root`] and any program that switches user, so nothing it
/// runs uses sudo.
pub struct HostExec;

/// Programs that run something as another user.
const SWITCHES_USER: &[&str] = &["sudo", "doas", "su", "pkexec", "run0"];

impl HostExec {
    /// A command for `program`, or a refusal when it would switch user.
    pub fn command(&self, program: &str) -> Result<tokio::process::Command, ExecError> {
        let name = Path::new(program)
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        if SWITCHES_USER.contains(&name.as_str()) {
            return Err(ExecError::Conflict(format!(
                "MaxHQ doesn't run {name} on the device"
            )));
        }
        Ok(crate::drive::programs::command(program))
    }
}

pub use maxhq_os::proc::retry_busy;

impl Exec for HostExec {
    fn run<'a>(
        &'a self,
        cmd: &'a [&'a str],
        user: ExecUser,
        stdin: Option<&'a [u8]>,
    ) -> BoxFuture<'a, Result<ExecOutput, ExecError>> {
        async move {
            if user == ExecUser::Root {
                return Err(ExecError::Conflict(
                    "MaxHQ doesn't run commands as root on the device".to_owned(),
                ));
            }
            let (program, args) = cmd
                .split_first()
                .ok_or_else(|| ExecError::Transport("no command".to_owned()))?;
            let mut command = self.command(program)?;
            command
                .args(args)
                .stdin(if stdin.is_some() {
                    std::process::Stdio::piped()
                } else {
                    std::process::Stdio::null()
                })
                .kill_on_drop(true);
            let mut child = command
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .map_err(|err| ExecError::Transport(err.to_string()))?;
            if let (Some(bytes), Some(mut pipe)) = (stdin, child.stdin.take()) {
                use tokio::io::AsyncWriteExt;
                pipe.write_all(bytes)
                    .await
                    .map_err(|err| ExecError::Transport(err.to_string()))?;
            }
            let output = child
                .wait_with_output()
                .await
                .map_err(|err| ExecError::Transport(err.to_string()))?;
            Ok(ExecOutput {
                status: output.status.code().unwrap_or(-1),
                stdout: output.stdout,
                stderr: output.stderr,
            })
        }
        .boxed()
    }

    fn read<'a>(&'a self, path: &'a str) -> BoxFuture<'a, Result<Option<Vec<u8>>, ExecError>> {
        async move {
            match tokio::fs::read(path).await {
                Ok(bytes) => Ok(Some(bytes)),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(err) => Err(ExecError::Transport(err.to_string())),
            }
        }
        .boxed()
    }

    fn write<'a>(
        &'a self,
        path: &'a str,
        bytes: &'a [u8],
        mode: u32,
        owner: ExecUser,
    ) -> BoxFuture<'a, Result<(), ExecError>> {
        async move {
            if owner == ExecUser::Root {
                return Err(ExecError::Conflict(
                    "MaxHQ doesn't write files as root on the device".to_owned(),
                ));
            }
            tokio::fs::write(path, bytes)
                .await
                .and_then(|()| maxhq_os::fsmode::set_mode(Path::new(path), mode))
                .map_err(|err| ExecError::Transport(err.to_string()))
        }
        .boxed()
    }
}

/// The real file system.
struct SystemProbe;

impl Probe for SystemProbe {
    fn exists(&self, path: &str) -> bool {
        Path::new(path).exists()
    }

    fn writable(&self, path: &str) -> bool {
        folder_writable(Path::new(path))
    }

    fn small_file(&self, path: &str) -> Option<String> {
        let file = std::fs::File::open(path).ok()?;
        if file.metadata().ok()?.len() > WRAPPER_MAX_BYTES {
            return None;
        }
        let mut text = String::new();
        file.take(WRAPPER_MAX_BYTES)
            .read_to_string(&mut text)
            .ok()?;
        Some(text)
    }

    fn output(&self, program: &str, args: &[&str]) -> Option<String> {
        let output = crate::drive::programs::std_command(program)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        output
            .status
            .success()
            .then(|| String::from_utf8_lossy(&output.stdout).trim().to_owned())
    }
}

/// Whether this user can write in the folder `path`. A folder root owns
/// isn't one to update in, unless `maxd` runs as root.
fn folder_writable(path: &Path) -> bool {
    let root = maxhq_os::proc::own_ids().is_some_and(|(uid, _)| uid == 0);
    maxhq_os::fsmode::writable_dir(path)
        && std::fs::metadata(path)
            .is_ok_and(|meta| maxhq_os::fsmode::owner_of(&meta) != Some(0) || root)
}

/// What follows this device's CLIs as they change, which is the session
/// manager.
pub trait Follower: Send + Sync {
    /// Another version of one is installed, on the device or in a workspace.
    fn installed(&self);
    /// You rolled `tool` back from `version`, so automatic updates leave
    /// that one out. The device's settings keep it.
    fn skip(&self, tool: Tool, version: String);
}

/// One CLI on the device, as last found.
#[derive(Clone)]
struct HostTool {
    path: PathBuf,
    action: Action,
}

#[derive(Default)]
struct Known {
    /// The latest version of each package.
    latest: HashMap<Tool, String>,
    /// When those were last looked up.
    checked_at: Option<Timestamp>,
    /// What's kept of each CLI's updates across restarts.
    kept: HashMap<ToolTarget, Kept>,
    /// The device's CLIs.
    host: HashMap<Tool, HostTool>,
    /// What each CLI in each place is doing.
    states: HashMap<ToolTarget, ToolState>,
    /// Every entry, as last scanned.
    tools: Vec<ToolInfo>,
    /// Whether a scan found them yet.
    scanned: bool,
    /// How they update, as it was when they were last published.
    modes: CliUpdates,
    /// What each install or removal you asked for is doing.
    installs: HashMap<(ToolKind, ToolPlace), ToolState>,
}

/// The device's agent CLIs.
pub struct Tools {
    hub: Hub,
    db: Db,
    incus: Option<Incus>,
    registry: Arc<dyn Registry>,
    /// Where to look for CLIs, or PATH and the usual folders when none.
    search: Option<OsString>,
    locks: Locks,
    known: Mutex<Known>,
    /// Told as the installed versions change.
    follower: std::sync::OnceLock<Arc<dyn Follower>>,
    /// Held while automatic updates install, or a roll back does, so
    /// neither undoes the other.
    turn: tokio::sync::Mutex<()>,
    /// Has the task that keeps them current look now.
    look: Notify,
    /// Installs and removes tools, once [`Tools::start`] set it.
    installer: std::sync::OnceLock<Arc<dyn install::Installer>>,
    /// The home folder tools install into on this device, if it has one.
    home: Option<String>,
    /// How the Android SDK installs here.
    android: android::Sdk,
}

impl Tools {
    /// Tells `follower` what's installed, from now on.
    pub fn follow_with(&self, follower: Arc<dyn Follower>) {
        let _ = self.follower.set(Arc::clone(&follower));
        // A scan may have ended before this.
        follower.installed();
    }

    /// Finds the CLIs now, and keeps them current as their modes say.
    pub fn start(hub: Hub, db: Db, incus: Option<Incus>, registry: Arc<dyn Registry>) -> Arc<Self> {
        let tools = Arc::new(Self::new(hub, db, incus, registry, None));
        tools.set_installer(Arc::new(install::Setup::new(
            Arc::new(DevicePlaces(Arc::downgrade(&tools))),
            Arc::new(install::Publishers::default()),
            tools.listener(),
        )));
        tools.follow();
        let task = Arc::clone(&tools);
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(LATEST_EVERY);
            tick.set_missed_tick_behavior(MissedTickBehavior::Delay);
            let mut waits = false;
            loop {
                tokio::select! {
                    _ = tick.tick() => task.check_latest().await,
                    () = task.look.notified() => {}
                    () = tokio::time::sleep(WAITING_EVERY), if waits => {
                        waits = task.update_due().await;
                        continue;
                    }
                }
                task.scan().await;
                waits = task.update_due().await;
            }
        });
        tools
    }

    fn new(
        hub: Hub,
        db: Db,
        incus: Option<Incus>,
        registry: Arc<dyn Registry>,
        search: Option<OsString>,
    ) -> Self {
        let home =
            maxhq_os::home::home_dir().and_then(|home| home.into_os_string().into_string().ok());
        let known = Known {
            kept: updates::kept(&db),
            ..Known::default()
        };
        Self {
            hub,
            db,
            incus,
            registry,
            search,
            locks: Locks::default(),
            known: Mutex::new(known),
            follower: std::sync::OnceLock::new(),
            turn: tokio::sync::Mutex::new(()),
            look: Notify::new(),
            installer: std::sync::OnceLock::new(),
            android: android::Sdk::for_host(home.as_deref()),
            home,
        }
    }

    /// This device's install layout, for the user maxd runs as.
    fn host_layout(&self) -> Option<install::Layout> {
        self.home.as_deref().map(install::Layout::host)
    }

    /// Makes `installer` the one installs go through.
    fn set_installer(&self, installer: Arc<dyn install::Installer>) {
        let _ = self.installer.set(installer);
    }

    /// Hears each install's progress and publishes it.
    fn listener(self: &Arc<Self>) -> install::Listener {
        let tools = Arc::downgrade(self);
        Arc::new(
            move |kind: &ToolKind, place: &ToolPlace, state: ToolState| {
                if let Some(tools) = tools.upgrade() {
                    lock(&tools.known)
                        .installs
                        .insert((kind.clone(), *place), state);
                    tools.publish();
                }
            },
        )
    }

    /// Reads the latest version of each CLI.
    async fn check_latest(&self) {
        for def in defs::ALL {
            let Some(package) = def.package else {
                continue;
            };
            // A version goes into commands, addresses and folder names.
            let latest = self.registry.latest(package).await;
            if let Some(version) = latest.filter(|it| crate::acp_registry::bounded_version(it)) {
                lock(&self.known).latest.insert(def.tool, version);
            }
        }
        lock(&self.known).checked_at = Some(Timestamp::now());
    }

    /// Finds every CLI and publishes what it found.
    pub async fn scan(&self) {
        let mut tools = Vec::new();
        for def in defs::ALL {
            if let Some(info) = self.scan_host(def).await {
                tools.push(info);
            }
        }
        if let Some(layout) = self.host_layout() {
            tools.extend(host_helpers(&layout));
        }
        if let Some(incus) = &self.incus {
            for (workspace, instance) in self.container_workspaces() {
                for def in defs::ALL {
                    let place = ToolPlace::Workspace { workspace };
                    let version = container_version(incus, &instance, def).await;
                    tools.push(ToolInfo {
                        kind: ToolKind::Agent { tool: def.tool },
                        place,
                        path: Some(def.container_path.to_owned()),
                        version,
                        latest: None,
                        owner: ToolOwner::MaxHq,
                        method: def.container_method.to_owned(),
                        update: if def.updates() {
                            ToolUpdate::Auto
                        } else {
                            ToolUpdate::Never
                        },
                        state: ToolState::Idle,
                        previous: None,
                        others: Vec::new(),
                        checked_at: None,
                    });
                }
            }
        }
        self.found(tools);
    }

    /// Takes in what a scan found, and passes on what changed.
    fn found(&self, tools: Vec<ToolInfo>) {
        let versions = |tools: &[ToolInfo]| -> HashMap<ToolTarget, Option<String>> {
            tools
                .iter()
                .filter_map(|info| Some((target_of(info)?, info.version.clone())))
                .collect()
        };
        let now = versions(&tools);
        let (before, scanned) = {
            let mut known = lock(&self.known);
            let before = versions(&known.tools);
            // One that's the newest now has nothing left that failed.
            let latest = known.latest.clone();
            let over = |target: ToolTarget, state: &ToolState| {
                let version = now.get(&target).and_then(Option::as_ref);
                matches!(state, ToolState::Failed { .. })
                    && version.is_some()
                    && version == latest.get(&target.tool)
            };
            known.states.retain(|target, state| !over(*target, state));
            known.installs.retain(|(kind, place), state| match kind {
                ToolKind::Agent { tool } => {
                    let (tool, place) = (*tool, *place);
                    !over(ToolTarget { tool, place }, state)
                }
                _ => true,
            });
            known.tools = tools;
            (before, std::mem::replace(&mut known.scanned, true))
        };
        self.publish();
        if before == now {
            return;
        }
        for (target, version) in &now {
            let old = before.get(target).and_then(Option::as_ref);
            // The usage checks ask the CLI for its models when they start,
            // so the first scan has nothing to tell them.
            let changed = scanned && version.is_some() && version.as_ref() != old;
            if target.place != ToolPlace::Host || !changed {
                continue;
            }
            let back = (version.as_ref().zip(old))
                .is_some_and(|(version, old)| cli_versions::compare(version, old) == Some(Less));
            if back {
                self.hub.take_older_models(vendor_of(target.tool));
            }
            self.hub.send(HubCommand::CliChanged(target.tool));
        }
        if let Some(follower) = self.follower.get() {
            follower.installed();
        }
    }

    async fn scan_host(&self, def: &'static Def) -> Option<ToolInfo> {
        let path = self.find(def)?;
        let real = std::fs::canonicalize(&path)
            .map(maxhq_os::path::plain)
            .unwrap_or_else(|_| path.clone());
        let resolved = {
            let path = path.to_string_lossy().into_owned();
            let real = real.to_string_lossy().into_owned();
            tokio::task::spawn_blocking(move || resolve::resolve(def, &path, &real, &SystemProbe))
                .await
                .ok()?
        };
        let version = run::read_version(def, &path).await;
        let others = self.other_copies(def, &real).await;
        let kind = ToolKind::Agent { tool: def.tool };
        let layout = self.host_layout();
        let owner = if (layout.as_ref()).is_some_and(|layout| ours(layout, &kind, &real)) {
            ToolOwner::MaxHq
        } else {
            ToolOwner::User
        };
        let action = match resolved.action {
            // Nothing else knows how a release MaxHQ unpacked itself got
            // there.
            Action::Manual { .. }
                if (layout.as_ref()).is_some_and(|layout| unpacked(layout, &kind, &real)) =>
            {
                Action::Install
            }
            action => action,
        };
        let update = match &action {
            // Publishing makes it allowed unless its mode is Off.
            Action::Run(_) => ToolUpdate::NeedsTick,
            Action::Install => ToolUpdate::Auto,
            Action::Manual { command } => ToolUpdate::Manual {
                command: command.clone(),
            },
            Action::Never => ToolUpdate::Never,
        };
        let host = HostTool {
            path: path.clone(),
            action,
        };
        lock(&self.known).host.insert(def.tool, host);
        Some(ToolInfo {
            kind,
            place: ToolPlace::Host,
            path: Some(path.to_string_lossy().into_owned()),
            version,
            latest: None,
            owner,
            method: resolved.method.to_owned(),
            update,
            state: ToolState::Idle,
            previous: None,
            others,
            checked_at: None,
        })
    }

    /// The copies of `def`'s command on `PATH` besides the one at `real`,
    /// which comes first there. A link to a copy already named isn't
    /// another.
    async fn other_copies(&self, def: &Def, real: &Path) -> Vec<ToolCopy> {
        let search = self.search.clone().or_else(|| std::env::var_os("PATH"));
        let dirs: Vec<PathBuf> = std::env::split_paths(&search.unwrap_or_default()).collect();
        let mut seen = vec![real.to_owned()];
        let mut others = Vec::new();
        for dir in dirs {
            let env = which::Env::with_path(Some(dir.as_os_str()));
            let Some(path) =
                which::find_in(which::Rules::HOST, def.binary, &[], &env, &which::Host)
            else {
                continue;
            };
            let real = std::fs::canonicalize(&path)
                .map(maxhq_os::path::plain)
                .unwrap_or_else(|_| path.clone());
            if seen.contains(&real) {
                continue;
            }
            seen.push(real);
            others.push(ToolCopy {
                version: run::read_version(def, &path).await,
                path: path.to_string_lossy().into_owned(),
            });
        }
        others
    }

    /// Where `def`'s command is, as agents here find it.
    fn find(&self, def: &Def) -> Option<PathBuf> {
        let name = def.binary;
        match &self.search {
            Some(search) => which::find_in(
                which::Rules::HOST,
                name,
                &[],
                &which::Env::with_path(Some(search)),
                &which::Host,
            ),
            None => find_here(def),
        }
    }

    /// How this device updates its CLIs. The store has the settings before
    /// the hub does at start, and none updates while they can't be read.
    fn modes(&self) -> CliUpdates {
        match self.db.device_settings(self.hub.device().id) {
            Ok(settings) => settings.map(|it| it.cli_updates).unwrap_or_default(),
            Err(err) => {
                warn!(%err, "couldn't read how this device updates its CLIs");
                CliUpdates {
                    claude: CliUpdateMode::Off,
                    codex: CliUpdateMode::Off,
                    ..CliUpdates::default()
                }
            }
        }
    }

    /// Publishes again whenever a mode changes, so what may update follows
    /// without a scan, and looks what to install then. It looks when a
    /// container workspace starts too, and forgets one that's gone.
    fn follow(self: &Arc<Self>) {
        let mut deltas = self.hub.subscribe(None).deltas;
        let tools = Arc::clone(self);
        tokio::spawn(async move {
            let mut running = HashSet::new();
            loop {
                let changes = match deltas.recv().await {
                    Ok(delta) => delta.changes,
                    Err(RecvError::Lagged(_)) => {
                        tools.modes_changed();
                        tools.look.notify_one();
                        continue;
                    }
                    Err(RecvError::Closed) => return,
                };
                for change in changes {
                    match change {
                        Change::Upsert {
                            value: Entity::DeviceSettings(settings),
                        } if settings.device == tools.hub.device().id => tools.modes_changed(),
                        Change::Upsert {
                            value: Entity::Workspace(workspace),
                        } => {
                            if !container_runs(&workspace) {
                                running.remove(&workspace.id);
                            } else if running.insert(workspace.id) {
                                tools.look.notify_one();
                            }
                        }
                        Change::Remove {
                            key: EntityKey::Workspace(workspace),
                        } => {
                            running.remove(&workspace);
                            tools.forget_workspace(workspace);
                        }
                        _ => {}
                    }
                }
            }
        });
    }

    /// Shows and acts on the modes when they changed.
    fn modes_changed(&self) {
        let modes = self.modes();
        if modes != lock(&self.known).modes {
            self.publish();
            self.look.notify_one();
        }
    }

    /// Each container workspace MaxHQ made on this device, with its instance.
    fn container_workspaces(&self) -> Vec<(WorkspaceId, String)> {
        self.hub
            .snapshot()
            .entities
            .into_iter()
            .filter_map(|entity| match entity {
                Entity::Workspace(workspace) if workspace.managed.is_some() => {
                    match workspace.location {
                        WorkspaceLocation::Container { instance, .. } => {
                            Some((workspace.id, instance))
                        }
                        WorkspaceLocation::Folder { .. } => None,
                    }
                }
                _ => None,
            })
            .collect()
    }

    /// Publishes every entry with its latest version and state.
    fn publish(&self) {
        let modes = self.modes();
        let ticked = modes.ticked();
        let entity = {
            let mut known = lock(&self.known);
            let mut tools: Vec<ToolInfo> = known
                .tools
                .iter()
                .cloned()
                .map(|mut info| {
                    if let Some(state) = known.installs.get(&(info.kind.clone(), info.place)) {
                        info.state = state.clone();
                    }
                    let Some(tool) = info.tool() else {
                        return info;
                    };
                    info.latest = known.latest.get(&tool).cloned();
                    info.checked_at = known.checked_at.filter(|_| defs::def(tool).updates());
                    let target = ToolTarget {
                        tool,
                        place: info.place,
                    };
                    let previous = known.kept.get(&target).and_then(Kept::previous);
                    info.previous = previous
                        .filter(|it| info.version.as_ref() != Some(*it))
                        .cloned();
                    if let Some(state) = known.states.get(&target) {
                        info.state = state.clone();
                    }
                    if info.place == ToolPlace::Host
                        && matches!(info.update, ToolUpdate::Allowed | ToolUpdate::NeedsTick)
                    {
                        info.update = if ticked.contains(&tool) {
                            ToolUpdate::Allowed
                        } else {
                            ToolUpdate::NeedsTick
                        };
                    }
                    info
                })
                .collect();
            // A tool being installed shows before a scan finds it.
            for ((kind, place), state) in &known.installs {
                if !tools
                    .iter()
                    .any(|info| info.kind == *kind && info.place == *place)
                {
                    tools.push(ToolInfo {
                        kind: kind.clone(),
                        place: *place,
                        path: None,
                        version: None,
                        latest: None,
                        owner: ToolOwner::MaxHq,
                        method: MAXHQ_METHOD.to_owned(),
                        update: ToolUpdate::Never,
                        state: state.clone(),
                        previous: None,
                        others: Vec::new(),
                        checked_at: None,
                    });
                }
            }
            known.modes = modes;
            Entity::DeviceTools(DeviceTools {
                device: self.hub.device().id,
                tools,
            })
        };
        self.hub.apply([Change::Upsert { value: entity }]);
    }

    fn set_state(&self, target: ToolTarget, state: ToolState) {
        lock(&self.known).states.insert(target, state);
        self.publish();
    }

    /// Starts installing `kind` in `place`, at `version` or the latest. A
    /// workspace's CLIs follow the recipe's pins unless you name one.
    pub fn install(
        self: &Arc<Self>,
        kind: ToolKind,
        place: ToolPlace,
        version: Option<String>,
    ) -> ActionOutcome {
        // A version becomes a folder name, a package spec and wrapper text.
        if version
            .as_deref()
            .is_some_and(|named| !crate::acp_registry::bounded_version(named))
        {
            return refused("That isn't a version MaxHQ can install.".to_owned());
        }
        let workspace = matches!(place, ToolPlace::Workspace { .. });
        if let Some(reason) = android::refusal(&kind, workspace, &self.android.target) {
            return refused(reason);
        }
        if kind == android::SDK {
            return self.install_android();
        }
        let Some(def) = defs::plan_at(&kind, workspace, version.as_deref()) else {
            return refused("MaxHQ can't install that yet.".to_owned());
        };
        let version = version.or_else(|| defs::pin(&kind, workspace).map(str::to_owned));
        let name = install::name(&kind);
        self.start_install(kind, place, format!("Getting ready to install {name}"), {
            move |installer: Arc<dyn install::Installer>, place: ToolPlace| {
                Box::pin(async move {
                    installer
                        .ensure(&def, version.as_deref(), &place)
                        .await
                        .map(|installed| {
                            info!(tool = %name, version = %installed.version, "installed");
                            None
                        })
                })
            }
        })
    }

    /// Starts installing the Android SDK on this device, which waits when
    /// it meets a license you haven't accepted.
    fn install_android(self: &Arc<Self>) -> ActionOutcome {
        let Some(home) = self.home.clone() else {
            return refused("maxd has no home folder to install into.".to_owned());
        };
        let tools = Arc::downgrade(self);
        let sdk = self.android.clone();
        let message = "Getting ready to install the Android SDK".to_owned();
        self.start_install(android::SDK, ToolPlace::Host, message, {
            move |installer: Arc<dyn install::Installer>, _place: ToolPlace| {
                Box::pin(async move {
                    let layout = install::Layout::host(&home);
                    let say = |message: String| {
                        if let Some(tools) = tools.upgrade() {
                            tools.show(android::SDK, ToolState::running(message));
                        }
                    };
                    let result = android::install(&sdk, &*installer, &layout, &say).await;
                    // The JDK's own progress ends with the SDK's.
                    if let Some(tools) = tools.upgrade() {
                        let mut known = lock(&tools.known);
                        let key = (android::JDK, ToolPlace::Host);
                        if matches!(known.installs.get(&key), Some(ToolState::Running { .. })) {
                            known.installs.remove(&key);
                        }
                    }
                    let pending = result?;
                    if pending.is_none() {
                        info!("installed the Android SDK");
                    }
                    Ok(pending.map(|pending| ToolState::Licenses { pending }))
                })
            }
        })
    }

    /// Shows `state` for the host's `kind` while it installs.
    fn show(&self, kind: ToolKind, state: ToolState) {
        lock(&self.known)
            .installs
            .insert((kind, ToolPlace::Host), state);
        self.publish();
    }

    /// Accepts the license `license` with the text whose SHA-256 is
    /// `text_sha256`, which an install here waits on. The install goes on
    /// once you've accepted every license it waits on.
    pub fn accept_license(self: &Arc<Self>, license: &str, text_sha256: &str) -> ActionOutcome {
        let record = match self.android.record() {
            Ok(record) => record,
            Err(reason) => return refused(reason),
        };
        let resume = {
            let mut known = lock(&self.known);
            let Some((key, pending)) =
                known
                    .installs
                    .iter_mut()
                    .find_map(|(key, state)| match state {
                        ToolState::Licenses { pending }
                            if pending.iter().any(|shown| shown.id == license) =>
                        {
                            Some((key.clone(), pending))
                        }
                        _ => None,
                    })
            else {
                return refused("No install is waiting on that license.".to_owned());
            };
            if !pending
                .iter()
                .any(|shown| shown.id == license && shown.text_sha256 == text_sha256)
            {
                return refused(
                    "That license's text changed since you read it. Read it again.".to_owned(),
                );
            }
            if let Err(err) = record.accept(license, text_sha256) {
                warn!(%err, "couldn't record an accepted license");
                return refused("MaxHQ couldn't record that you accepted it.".to_owned());
            }
            info!(%license, "a license was accepted");
            pending.retain(|shown| shown.id != license);
            pending.is_empty().then_some(key)
        };
        self.publish();
        match resume {
            Some((kind, place)) => self.install(kind, place, None),
            None => ActionOutcome::Done,
        }
    }

    /// Starts removing a tool MaxHQ installed in `place`.
    pub fn remove(self: &Arc<Self>, kind: ToolKind, place: ToolPlace) -> ActionOutcome {
        let name = install::name(&kind);
        let job_kind = kind.clone();
        // The SDK's packages go with its command-line tools.
        let sdk_root = (kind == android::SDK && place == ToolPlace::Host)
            .then(|| self.host_layout().map(|layout| android::sdk_root(&layout)))
            .flatten();
        self.start_install(kind, place, format!("Removing {name}"), {
            move |installer: Arc<dyn install::Installer>, place: ToolPlace| {
                Box::pin(async move {
                    if let Some(root) = sdk_root {
                        match tokio::fs::remove_dir_all(&root).await {
                            Ok(()) => {}
                            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                            Err(err) => {
                                return Err(install::InstallError::Failed(format!(
                                    "MaxHQ couldn't remove the Android SDK's folder: {err}"
                                )));
                            }
                        }
                    }
                    installer.remove(&job_kind, &place).await.map(|()| None)
                })
            }
        })
    }

    /// Checks the place, marks the tool running there and runs `job` on
    /// its own task, then scans again or keeps why it failed. A job that
    /// gives a state, such as licenses to accept, leaves the tool in it.
    fn start_install(
        self: &Arc<Self>,
        kind: ToolKind,
        place: ToolPlace,
        message: String,
        job: impl FnOnce(
                Arc<dyn install::Installer>,
                ToolPlace,
            )
                -> BoxFuture<'static, Result<Option<ToolState>, install::InstallError>>
            + Send
            + 'static,
    ) -> ActionOutcome {
        let installer = match self.begin(&kind, place, message) {
            Ok(installer) => installer,
            Err(reason) => return refused(reason),
        };
        let tools = Arc::clone(self);
        tokio::spawn(async move {
            let result = job(installer, place).await;
            tools.finish(kind, place, result.as_ref().cloned()).await;
        });
        ActionOutcome::Done
    }

    /// An installer whose installs and removals show in this device's
    /// tools as they go, for the ones that start elsewhere.
    pub fn installer(self: &Arc<Self>) -> Arc<dyn install::Installer> {
        Arc::new(Tracked(Arc::downgrade(self)))
    }

    /// Checks the place and marks `kind` running there, with the installer
    /// to run it through, or says why it can't start.
    fn begin(
        self: &Arc<Self>,
        kind: &ToolKind,
        place: ToolPlace,
        message: String,
    ) -> Result<Arc<dyn install::Installer>, String> {
        let Some(installer) = self.installer.get().cloned() else {
            return Err("This maxd can't install tools.".to_owned());
        };
        if let ToolPlace::Workspace { workspace } = place {
            if self.incus.is_none() {
                return Err("This device runs no container workspaces.".to_owned());
            }
            if !self
                .container_workspaces()
                .iter()
                .any(|(id, _)| *id == workspace)
            {
                return Err("That workspace isn't one MaxHQ made here.".to_owned());
            }
        }
        {
            let mut known = lock(&self.known);
            let key = (kind.clone(), place);
            if matches!(known.installs.get(&key), Some(ToolState::Running { .. })) {
                return Err("That tool is already installing there.".to_owned());
            }
            known.installs.insert(key, ToolState::running(message));
        }
        self.publish();
        Ok(installer)
    }

    /// Scans again after `kind` installed in `place`, leaves it in the
    /// state its install gave, or keeps why it failed.
    async fn finish(
        &self,
        kind: ToolKind,
        place: ToolPlace,
        result: Result<Option<ToolState>, &install::InstallError>,
    ) {
        let key = (kind, place);
        match result {
            Ok(None) => {
                lock(&self.known).installs.remove(&key);
                self.scan().await;
            }
            Ok(Some(state)) => {
                lock(&self.known).installs.insert(key, state);
                self.publish();
            }
            Err(err) => {
                let reason = crate::fleet::sentence(&err.to_string());
                warn!(tool = %install::name(&key.0), %reason, "an install failed");
                lock(&self.known)
                    .installs
                    .insert(key, ToolState::Failed { reason });
                self.publish();
            }
        }
    }
}

/// Where `def`'s command is on this device: on `PATH`, in the usual install
/// folders, or on Windows in the folders its own installer uses.
fn find_here(def: &Def) -> Option<PathBuf> {
    if def.tool == Tool::Claude {
        return crate::drive::claude::claude_here();
    }
    crate::service::find_program(def.binary).or_else(|| {
        let path = std::env::var_os("PATH");
        crate::drive::programs::find(def.binary, path.as_deref(), &[], def.cli)
    })
}

/// The CLI and the place an entry is for, when it's an agent CLI's.
fn target_of(info: &ToolInfo) -> Option<ToolTarget> {
    let tool = info.tool()?;
    let place = info.place;
    Some(ToolTarget { tool, place })
}

/// The vendor whose accounts a CLI lists models for.
fn vendor_of(tool: Tool) -> Vendor {
    match tool {
        Tool::Claude => Vendor::Claude,
        Tool::Codex => Vendor::Codex,
        Tool::Cursor => Vendor::Cursor,
    }
}

/// Whether `workspace` is a container MaxHQ made that runs now.
fn container_runs(workspace: &Workspace) -> bool {
    matches!(workspace.location, WorkspaceLocation::Container { .. })
        && (workspace.managed.as_ref())
            .is_some_and(|managed| managed.state == WorkspaceState::Running)
}

/// The version a container workspace's CLI reports.
async fn container_version(incus: &Incus, instance: &str, def: &Def) -> Option<String> {
    let name = InstanceName::new(instance).ok()?;
    let exec = crate::workspace::IncusExec::new(incus.clone(), name);
    let mut cmd = vec!["env", def.container_path];
    cmd.extend(def.version_args);
    let output = exec.run(&cmd, def.container_user, None).await.ok()?;
    output
        .success()
        .then(|| defs::version_text(&String::from_utf8_lossy(&output.stdout)))
        .flatten()
}

/// How a tool MaxHQ installed reads as installed.
const MAXHQ_METHOD: &str = "maxhq";

/// True when `real` is the tool MaxHQ installed in `layout`: inside its
/// folder, or made by the tool's own script or the package manager MaxHQ
/// ran, as its `script` or `vendor` record says.
fn ours(layout: &install::Layout, kind: &ToolKind, real: &Path) -> bool {
    let dir = layout.dir(kind);
    unpacked(layout, kind, real)
        || ["script", "vendor"]
            .iter()
            .any(|record| Path::new(&dir).join(record).is_file())
}

/// True when `real` is a release MaxHQ unpacked into the tool's folder in
/// `layout`.
fn unpacked(layout: &install::Layout, kind: &ToolKind, real: &Path) -> bool {
    resolve::normalize(&real.to_string_lossy())
        .starts_with(&format!("{}/", resolve::normalize(&layout.dir(kind))))
}

/// The helpers MaxHQ installed in `layout`, as their records say, and on
/// Windows the Git Bash you installed yourself.
fn host_helpers(layout: &install::Layout) -> Vec<ToolInfo> {
    use maxhq_protocol::state::HelperTool;
    let archived = [
        HelperTool::Node,
        HelperTool::Uv,
        HelperTool::Gh,
        HelperTool::Jdk,
        HelperTool::AndroidSdk,
    ]
    .into_iter()
    .filter_map(|tool| archived_helper(layout, tool));
    // On Windows winget installs them, and MaxHQ keeps only its record.
    let vendored = [
        HelperTool::Node,
        HelperTool::Uv,
        HelperTool::Gh,
        HelperTool::GitBash,
    ]
    .into_iter()
    .filter_map(|tool| {
        let dir = layout.dir(&ToolKind::Helper { tool });
        let record = std::fs::read_to_string(format!("{dir}/vendor")).ok()?;
        let record = install::flow::Vendored::read(&record)?;
        let mut info = helper(tool, Some(record.path), ToolOwner::MaxHq);
        info.version = Some(record.version);
        info.method = record.source;
        Some(info)
    });
    let mut helpers: Vec<ToolInfo> = vendored.chain(archived).collect();
    let git_bash = ToolKind::Helper {
        tool: HelperTool::GitBash,
    };
    if !helpers.iter().any(|info| info.kind == git_bash)
        && let Some(bash) = maxhq_os::git_bash::find()
    {
        let path = Some(bash.to_string_lossy().into_owned());
        let mut info = helper(HelperTool::GitBash, path, ToolOwner::User);
        info.method = "Git for Windows".to_owned();
        helpers.push(info);
    }
    helpers
}

/// A helper on the device, as MaxHQ lists it.
fn helper(
    tool: maxhq_protocol::state::HelperTool,
    path: Option<String>,
    owner: ToolOwner,
) -> ToolInfo {
    ToolInfo {
        kind: ToolKind::Helper { tool },
        place: ToolPlace::Host,
        path,
        version: None,
        latest: None,
        owner,
        method: MAXHQ_METHOD.to_owned(),
        update: ToolUpdate::Never,
        state: ToolState::Idle,
        previous: None,
        others: Vec::new(),
        checked_at: None,
    }
}

/// `tool`, when MaxHQ unpacked it into its own folder in `layout`.
fn archived_helper(
    layout: &install::Layout,
    tool: maxhq_protocol::state::HelperTool,
) -> Option<ToolInfo> {
    use maxhq_protocol::state::HelperTool;
    let kind = ToolKind::Helper { tool };
    let dir = layout.dir(&kind);
    let record = std::fs::read_to_string(format!("{dir}/current/.install-complete")).ok()?;
    let line = |key: &str| {
        record.lines().find_map(|line| {
            line.strip_prefix(key)
                .and_then(|rest| rest.strip_prefix(' '))
                .map(str::to_owned)
        })
    };
    let path = match tool {
        HelperTool::Jdk => Some(format!(
            "{}/bin/{}",
            android::jdk_home(layout),
            android::program_file("java")
        )),
        HelperTool::AndroidSdk => Some(android::sdk_root(layout)),
        _ => line("link")
            .and_then(|link| link.split(' ').next().map(str::to_owned))
            .map(|link| format!("{}/{link}", layout.bin()))
            .or_else(|| line("entry").map(|entry| format!("{dir}/current/{entry}"))),
    };
    let mut info = helper(tool, path, ToolOwner::MaxHq);
    info.version = line("version");
    Some(info)
}

/// The places [`Tools`] installs into: this device, and the container
/// workspaces MaxHQ made on it.
/// The installer [`Tools::installer`] hands out: each call shows in the
/// device's tools while it runs.
struct Tracked(std::sync::Weak<Tools>);

impl install::Installer for Tracked {
    fn ensure<'a>(
        &'a self,
        def: &'a install::InstallDef,
        version: Option<&'a str>,
        place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<install::Installed, install::InstallError>> {
        Box::pin(async move {
            let tools = self.0.upgrade().ok_or(install::InstallError::NotBuilt)?;
            let message = format!("Getting ready to install {}", install::name(&def.kind));
            let installer = tools
                .begin(&def.kind, *place, message)
                .map_err(install::InstallError::Failed)?;
            let result = installer.ensure(def, version, place).await;
            tools
                .finish(def.kind.clone(), *place, result.as_ref().map(|_| None))
                .await;
            result
        })
    }

    fn remove<'a>(
        &'a self,
        kind: &'a ToolKind,
        place: &'a ToolPlace,
    ) -> BoxFuture<'a, Result<(), install::InstallError>> {
        Box::pin(async move {
            let tools = self.0.upgrade().ok_or(install::InstallError::NotBuilt)?;
            let message = format!("Removing {}", install::name(kind));
            let installer = tools
                .begin(kind, *place, message)
                .map_err(install::InstallError::Failed)?;
            let result = installer.remove(kind, place).await;
            tools
                .finish(kind.clone(), *place, result.as_ref().map(|()| None))
                .await;
            result
        })
    }
}

struct DevicePlaces(std::sync::Weak<Tools>);

impl install::Places for DevicePlaces {
    fn open<'a>(
        &'a self,
        place: &'a ToolPlace,
        kind: &'a ToolKind,
    ) -> BoxFuture<'a, Result<install::Opened, install::InstallError>> {
        use install::InstallError::Failed;
        Box::pin(async move {
            let tools = self
                .0
                .upgrade()
                .ok_or_else(|| Failed("maxd is stopping.".to_owned()))?;
            match place {
                ToolPlace::Host => {
                    let layout = tools.host_layout().ok_or_else(|| {
                        Failed("maxd has no home folder to install into.".to_owned())
                    })?;
                    Ok((Arc::new(HostExec) as Arc<dyn Exec>, layout))
                }
                ToolPlace::Workspace { workspace } => {
                    let incus = tools.incus.clone().ok_or_else(|| {
                        Failed("This device runs no container workspaces.".to_owned())
                    })?;
                    let (_, instance) = tools
                        .container_workspaces()
                        .into_iter()
                        .find(|(id, _)| id == workspace)
                        .ok_or_else(|| {
                            Failed("That workspace isn't one MaxHQ made here.".to_owned())
                        })?;
                    let name =
                        InstanceName::new(&instance).map_err(|err| Failed(err.to_string()))?;
                    let exec = crate::workspace::IncusExec::new(incus, name);
                    let output = exec
                        .run(&["uname", "-m"], ExecUser::Root, None)
                        .await
                        .map_err(|err| Failed(err.to_string()))?;
                    let machine = String::from_utf8_lossy(&output.stdout).into_owned();
                    // Codex lives in /usr/local as root, as the recipe puts it.
                    let user = match kind {
                        ToolKind::Agent { tool: Tool::Codex } => ExecUser::Root,
                        _ => ExecUser::Agent,
                    };
                    let layout =
                        install::Layout::container(&format!("incus {instance}"), user, &machine);
                    Ok((Arc::new(exec) as Arc<dyn Exec>, layout))
                }
            }
        })
    }
}

fn refused(reason: String) -> ActionOutcome {
    ActionOutcome::Refused { reason }
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

// The fake CLIs are sh scripts, and host installs run in sh.
#[cfg(all(test, unix))]
mod tests;
