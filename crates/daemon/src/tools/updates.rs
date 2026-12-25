// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Putting another version of an agent CLI in place: the newest one by
//! itself or when you press Update, and the one before it when you roll
//! back.
//!
//! A package manager takes the old version away before the new one is in
//! place, and an agent can't start or go on without its CLI. So the
//! download goes first where it can, the swap waits until no agent on that
//! CLI is mid-turn, and the ones that start then wait for it. What's being
//! swapped is stored, so a CLI that's missing or doesn't start afterward
//! goes back to the version before, also when `maxd` stopped halfway.
//!
//! A CLI whose mode is Automatic gets each new version once it's out, one
//! CLI at a time. A version that wouldn't install is tried again a day
//! later, and the first failure is a notice. Nothing is tried that needs
//! root or that something else installed: [`resolve`](super::resolve) finds
//! those, and their command is yours to run. A version you rolled back from
//! is left out, and the next one installs as usual.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use maxhq_core::cli_versions;
use maxhq_core::moving::sentence;
use maxhq_protocol::clis::CliUpdateMode;
use maxhq_protocol::ids::WorkspaceId;
use maxhq_protocol::message::{ActionOutcome, ToolTarget};
use maxhq_protocol::model::{Activity, Tool};
use maxhq_protocol::state::{Entity, ToolKind, ToolPlace, ToolState, ToolUpdate};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use tokio::sync::RwLockWriteGuard;
use tracing::{info, warn};

use super::defs::{self, Def};
use super::resolve::{Action, Command};
use super::run::{self, Goal, UpdateError};
use super::{lock, refused, starts, target_of, vendor_of, Tools};
use crate::db::Db;
use crate::incus::InstanceName;
use crate::recipe::Exec as _;

/// How long an automatic update leaves a version that wouldn't install.
const RETRY_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

/// How long an update you pressed waits for agents to end their turn, once
/// it's downloaded. One that runs by itself comes back later instead.
const QUIET_WAIT: Duration = Duration::from_secs(60 * 60);

/// How often it looks whether they have.
const QUIET_EVERY: Duration = Duration::from_secs(5);

/// What's kept of one CLI's updates, in one place.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Kept {
    /// Which CLI, and where.
    target: ToolTarget,
    /// The version it had before MaxHQ last updated it, when Roll back can
    /// put that one back.
    #[serde(default)]
    previous: Option<String>,
    /// The version that wouldn't install by itself.
    #[serde(default)]
    tried: Option<Tried>,
    /// The version MaxHQ last put in place, which one that doesn't start
    /// can't say itself.
    #[serde(default)]
    installed: Option<String>,
    /// The swap under way, or one that was cut short.
    #[serde(default)]
    swap: Option<Swap>,
}

/// A CLI on this device being put on another version, stored until it says
/// its version again.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Swap {
    /// The version to end on when it goes wrong: the one it had, if it said
    /// so, or the one you're rolling back to.
    back_to: Option<String>,
    /// The command that installs its newest version.
    command: Command,
    /// Where the CLI is.
    path: PathBuf,
}

/// An automatic update that left a CLI where it was.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Tried {
    /// The version it was to get.
    version: String,
    /// When it was last tried.
    at: Timestamp,
}

impl Kept {
    /// Nothing kept yet of `target`.
    fn new(target: ToolTarget) -> Self {
        Self {
            target,
            previous: None,
            tried: None,
            installed: None,
            swap: None,
        }
    }

    /// The version Roll back puts back, if there's one.
    pub(super) fn previous(&self) -> Option<&String> {
        self.previous.as_ref()
    }

    /// Whether `version` was tried so lately that it waits.
    fn waits(&self, version: &str, now: Timestamp) -> bool {
        let wait = u64::try_from(RETRY_AFTER.as_millis()).unwrap_or(u64::MAX);
        (self.tried.as_ref()).is_some_and(|tried| {
            tried.version == version && now.0 < tried.at.0.saturating_add(wait)
        })
    }
}

/// What an earlier run kept of each CLI's updates.
pub(super) fn kept(db: &Db) -> HashMap<ToolTarget, Kept> {
    let kept: Vec<Kept> = db.cli_updates().unwrap_or_else(|err| {
        warn!(%err, "couldn't read what's kept of the CLIs' updates");
        Vec::new()
    });
    kept.into_iter().map(|kept| (kept.target, kept)).collect()
}

/// The row that keeps `target`.
fn row(target: ToolTarget) -> String {
    let tool = defs::def(target.tool).binary;
    match target.place {
        ToolPlace::Host => format!("{tool} here"),
        ToolPlace::Workspace { workspace } => format!("{tool} in {workspace}"),
    }
}

/// Who wants a version.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum By {
    /// You pressed a button, so what goes wrong shows on the CLI.
    You,
    /// Its mode is Automatic.
    Itself,
}

/// One CLI to put on another version.
struct Job {
    target: ToolTarget,
    goal: Goal,
    way: Way,
}

/// How a version gets in place.
enum Way {
    /// A command on the device: the CLI's own updater, or the package
    /// manager that installed it. `newest` is the one that installs the
    /// newest version, whichever `command` does.
    Host {
        command: Command,
        newest: Command,
        path: PathBuf,
    },
    /// The CLI's own updater in a container workspace, with what it takes.
    Container { instance: String, args: Vec<String> },
    /// MaxHQ's installer, at this version.
    Installer { version: String },
}

/// The version `goal` names for `def`, for a way that has to be told one.
fn named(def: &Def, goal: &Goal) -> Result<String, String> {
    match goal {
        Goal::Newest(Some(version)) | Goal::Exactly(version) => Ok(version.clone()),
        Goal::Newest(None) => Err(format!(
            "MaxHQ couldn't look up the newest version of {}.",
            def.binary
        )),
    }
}

impl Way {
    /// Whether the CLI is gone for a moment on this way.
    fn takes_away(&self) -> bool {
        matches!(self, Way::Host { command, .. } if !command.own)
    }
}

/// The command that puts `version` of `def` back at `path`, given the one
/// that installs the newest. A CLI's own updater runs as that version, when
/// it's still beside the newer one, since the one to get away from may not
/// start.
fn back_to(def: &Def, newest: &Command, path: &Path, version: &str) -> Option<Command> {
    let mut command = newest.at_version(def, version)?;
    let kept = (path.parent().and_then(Path::parent))
        .map(|root| root.join("share").join(def.binary).join("versions"))
        .map(|versions| versions.join(version))
        .filter(|kept| command.own && kept.is_file());
    if let Some(kept) = kept {
        command.program = kept.to_string_lossy().into_owned();
    }
    Some(command)
}

/// Runs `$0`'s own updater in a container workspace, as the version `$2`
/// when it goes back to one that's still there.
const RUN_UPDATER: &str = "kept=\"${0%/bin/*}/share/${0##*/}/versions/${2:-}\"
if [ -n \"${2:-}\" ] && [ -x \"$kept\" ]; then exec \"$kept\" \"$@\"; fi
exec \"$0\" \"$@\"";

/// What a CLI's own updater takes to reach `goal`.
fn own_updater(def: &Def, goal: &Goal) -> Option<Vec<String>> {
    match goal {
        Goal::Newest(_) => {
            let args = def.self_update?;
            Some(args.iter().map(|arg| (*arg).to_owned()).collect())
        }
        Goal::Exactly(version) => Some(vec![def.self_install?.to_owned(), version.clone()]),
    }
}

impl Tools {
    /// Starts updating `targets`. Refuses them all when one can't be.
    pub async fn update(self: &Arc<Self>, targets: Vec<ToolTarget>) -> ActionOutcome {
        let modes = self.modes();
        let mut jobs = Vec::new();
        for target in targets {
            let latest = lock(&self.known).latest.get(&target.tool).cloned();
            let job = match self.job(target, Goal::Newest(latest)) {
                Ok(job) => job,
                Err(reason) => return refused(reason),
            };
            if modes.mode(target.tool) == Some(CliUpdateMode::Off) {
                return refused(format!(
                    "Updates of {} are off in this device's settings.",
                    defs::def(target.tool).binary
                ));
            }
            jobs.push(job);
        }
        for job in jobs {
            let tools = Arc::clone(self);
            tokio::spawn(async move { tools.run_job(job, By::You).await });
        }
        ActionOutcome::Done
    }

    /// Looks up each CLI's latest version and what's installed, now. What's
    /// due installs after that.
    pub async fn check_now(self: &Arc<Self>) -> ActionOutcome {
        self.check_latest().await;
        self.scan().await;
        let tools = Arc::clone(self);
        tokio::spawn(async move {
            if tools.update_due().await {
                // The task that keeps them current comes back to it.
                tools.look.notify_one();
            }
        });
        ActionOutcome::Done
    }

    /// Starts putting `target` back on the version it had before MaxHQ last
    /// updated it, and has automatic updates leave out the one it's on.
    pub async fn roll_back(self: &Arc<Self>, target: ToolTarget) -> ActionOutcome {
        let previous = lock(&self.known)
            .kept
            .get(&target)
            .and_then(|kept| kept.previous.clone());
        let Some(previous) = previous else {
            return refused(format!(
                "MaxHQ has no earlier version of {} to put back.",
                defs::def(target.tool).binary
            ));
        };
        let job = match self.job(target, Goal::Exactly(previous)) {
            Ok(job) => job,
            Err(reason) => return refused(reason),
        };
        // Before it starts, so no automatic update brings it right back.
        if let (Some(from), Some(follower)) = (self.leaves(target), self.follower.get()) {
            follower.skip(target.tool, from);
        }
        let tools = Arc::clone(self);
        tokio::spawn(async move {
            let _turn = tools.turn.lock().await;
            tools.run_job(job, By::You).await;
        });
        ActionOutcome::Done
    }

    /// Puts right each CLI an update was cut short on, then installs the
    /// newest version of each one that's due it, one at a time. Says
    /// whether one waits for agents to end their turn.
    pub(super) async fn update_due(self: &Arc<Self>) -> bool {
        let _turn = self.turn.lock().await;
        self.put_right().await;
        let mut waits = false;
        let targets: Vec<ToolTarget> = lock(&self.known)
            .tools
            .iter()
            .filter_map(target_of)
            .collect();
        for target in targets {
            // Looked at one by one, since the last one took its time.
            let Some(latest) = self.due(target, Timestamp::now()) else {
                continue;
            };
            match self.job(target, Goal::Newest(Some(latest))) {
                Ok(job) if job.way.takes_away() && self.in_use(target.tool) => waits = true,
                Ok(job) => waits |= !self.run_job(job, By::Itself).await,
                Err(reason) => info!(?target, reason, "a CLI can't update by itself"),
            }
        }
        waits
    }

    /// Whether an agent on this device is starting on `tool`'s CLI or in
    /// the middle of a turn, one in your own terminal included.
    fn in_use(&self, tool: Tool) -> bool {
        let boxed = self.container_workspaces();
        let working = self.hub.pick(|entity| match entity {
            Entity::Agent(agent)
                if agent.vendor == vendor_of(tool)
                    && !boxed.iter().any(|(id, _)| *id == agent.workspace) =>
            {
                matches!(
                    agent.activity,
                    Activity::Starting
                        | Activity::Busy
                        | Activity::BusyInSubagents
                        | Activity::NeedsInput { .. }
                )
                .then_some(())
            }
            _ => None,
        });
        !working.is_empty()
    }

    /// The version `target` is due to get by itself, if it's due one.
    pub(super) fn due(&self, target: ToolTarget, now: Timestamp) -> Option<String> {
        let updates = self.modes();
        if updates.mode(target.tool) != Some(CliUpdateMode::Automatic) {
            return None;
        }
        let known = lock(&self.known);
        let latest = known.latest.get(&target.tool)?;
        let info = (known.tools.iter()).find(|info| target_of(info) == Some(target))?;
        let mine = !matches!(info.update, ToolUpdate::Manual { .. } | ToolUpdate::Never);
        // One that didn't say its version may be in a stopped container.
        let version = info.version.as_deref()?;
        let newer = cli_versions::compare(latest, version) == Some(Ordering::Greater);
        let installing = known.installs.get(&(info.kind.clone(), info.place));
        let busy = [known.states.get(&target), installing]
            .into_iter()
            .flatten()
            .any(|state| matches!(state, ToolState::Running { .. }));
        let waits = (known.kept.get(&target)).is_some_and(|kept| kept.waits(latest, now));
        (mine && newer && !busy && !waits && !updates.skips(target.tool, latest))
            .then(|| latest.clone())
    }

    /// How to put `target` on the version `goal` names, or why MaxHQ can't.
    fn job(&self, target: ToolTarget, goal: Goal) -> Result<Job, String> {
        let def = defs::def(target.tool);
        let way = match target.place {
            ToolPlace::Host => self.way_here(def, &goal)?,
            ToolPlace::Workspace { workspace } => self.way_in(def, workspace, &goal)?,
        };
        Ok(Job { target, goal, way })
    }

    /// How `def` gets on the version `goal` names on the device itself.
    fn way_here(&self, def: &Def, goal: &Goal) -> Result<Way, String> {
        let host = lock(&self.known).host.get(&def.tool).cloned();
        let Some(host) = host else {
            return Err(format!("{} isn't installed on this device.", def.binary));
        };
        let path = host.path;
        let newest = match host.action {
            Action::Install => {
                let version = named(def, goal)?;
                return Ok(Way::Installer { version });
            }
            Action::Run(command) => command,
            Action::Manual { command } => {
                return Err(format!(
                    "MaxHQ can't update {} here. Run `{command}` yourself.",
                    def.binary
                ));
            }
            Action::Never => return Err(format!("MaxHQ doesn't update {}.", def.binary)),
        };
        let command = match goal {
            Goal::Newest(_) => newest.clone(),
            Goal::Exactly(version) => back_to(def, &newest, &path, version).ok_or_else(|| {
                format!(
                    "What installed {} can't put an earlier version back.",
                    def.binary
                )
            })?,
        };
        Ok(Way::Host {
            command,
            newest,
            path,
        })
    }

    /// How `def` gets on the version `goal` names in a container workspace.
    fn way_in(&self, def: &Def, workspace: WorkspaceId, goal: &Goal) -> Result<Way, String> {
        if !def.updates() {
            return Err(format!("MaxHQ doesn't update {}.", def.binary));
        }
        let Some((_, instance)) = self
            .container_workspaces()
            .into_iter()
            .find(|(id, _)| *id == workspace)
        else {
            return Err("That workspace isn't one MaxHQ made here.".to_owned());
        };
        if self.incus.is_none() {
            return Err("This device runs no container workspaces.".to_owned());
        }
        if def.updates_itself_in_container() {
            let args = own_updater(def, goal)
                .ok_or_else(|| format!("{} has no updater of its own.", def.binary))?;
            return Ok(Way::Container { instance, args });
        }
        let version = named(def, goal)?;
        Ok(Way::Installer { version })
    }

    /// The version `target` was on at the last scan.
    fn version_of(&self, target: ToolTarget) -> Option<String> {
        let known = lock(&self.known);
        let info = (known.tools.iter()).find(|info| target_of(info) == Some(target))?;
        info.version.clone()
    }

    /// The version a roll back of `target` leaves. One that doesn't start
    /// can't say, so then it's the one MaxHQ put there, or else the newest.
    fn leaves(&self, target: ToolTarget) -> Option<String> {
        self.version_of(target).or_else(|| {
            let known = lock(&self.known);
            let installed = (known.kept.get(&target)).and_then(|kept| kept.installed.clone());
            installed.or_else(|| known.latest.get(&target.tool).cloned())
        })
    }

    /// Puts a CLI on another version, and keeps how it went. Says false when
    /// agents on it were busy, so it has to come back.
    async fn run_job(self: &Arc<Self>, job: Job, by: By) -> bool {
        let Job { target, goal, way } = job;
        let def = defs::def(target.tool);
        let from = self.version_of(target);
        let result = match self.claim(target, &way, &goal) {
            true => self.take_way(def, target, &goal, way, by).await,
            false => Err(UpdateError::Busy),
        };
        let to = self.version_of(target);
        // A command checks what it left itself. This finds a container's
        // link that leads elsewhere.
        let result = result.and_then(|()| match &to {
            Some(version) => goal.check(def, version),
            None => Ok(()),
        });
        match result {
            Ok(()) => {
                info!(tool = def.binary, place = ?target.place, ?from, ?to, "updated");
                self.keep_version(target, &goal, from, to);
                self.publish();
            }
            // The other one says how it goes.
            Err(UpdateError::Busy) => info!(tool = def.binary, "an update already runs"),
            Err(UpdateError::InUse(_)) if by == By::Itself => return false,
            Err(err) => self.keep_failure(target, &goal, by, err),
        }
        true
    }

    /// Marks `target` as being put on another version, unless something is
    /// at it already. The installer marks its own.
    fn claim(&self, target: ToolTarget, way: &Way, goal: &Goal) -> bool {
        let doing = match goal {
            Goal::Newest(_) => "Updating",
            Goal::Exactly(_) => "Rolling back",
        };
        {
            let mut known = lock(&self.known);
            if matches!(known.states.get(&target), Some(ToolState::Running { .. })) {
                return false;
            }
            if matches!(way, Way::Installer { .. }) {
                known.states.remove(&target);
                return true;
            }
            let message = format!("{doing} {}", defs::def(target.tool).binary);
            known.states.insert(target, ToolState::running(message));
        }
        self.publish();
        true
    }

    /// Runs what puts the version in place, then scans again.
    async fn take_way(
        self: &Arc<Self>,
        def: &'static Def,
        target: ToolTarget,
        goal: &Goal,
        way: Way,
        by: By,
    ) -> Result<(), UpdateError> {
        let result = match way {
            // Scans by itself.
            Way::Installer { version } => return self.install_version(target, &version).await,
            Way::Host {
                command,
                newest,
                path,
            } => {
                let swap = Swap {
                    back_to: match goal {
                        Goal::Newest(_) => self.version_of(target),
                        Goal::Exactly(version) => Some(version.clone()),
                    },
                    command: newest,
                    path,
                };
                self.swap(def, target, goal, command, swap, by).await
            }
            Way::Container { instance, args } => self.run_in(def, &instance, &args).await,
        };
        lock(&self.known).states.remove(&target);
        // A failed one can have changed what's there too.
        match result {
            Err(UpdateError::Busy | UpdateError::InUse(_)) => self.publish(),
            _ => self.scan().await,
        }
        result
    }

    /// Runs `command` on the CLI at `swap.path`, once its download is here
    /// and no agent needs the CLI. One it leaves missing, or that doesn't
    /// start, goes back to the version before.
    async fn swap(
        self: &Arc<Self>,
        def: &'static Def,
        target: ToolTarget,
        goal: &Goal,
        command: Command,
        swap: Swap,
        by: By,
    ) -> Result<(), UpdateError> {
        let progress = {
            let tools = Arc::clone(self);
            move |message: String| tools.set_state(target, ToolState::running(message))
        };
        let Some(_held) = self.locks.take(&command.lock) else {
            return Err(UpdateError::Busy);
        };
        let command = run::download(def, command, goal, &self.downloads(def), &progress).await?;
        let _away = match command.own {
            true => None,
            false => Some(self.take_away(def, by, &progress).await?),
        };
        self.keep(target, |kept| kept.swap = Some(swap.clone()));
        let timeout = run::UPDATE_TIMEOUT;
        let result = run::update(def, &command, &swap.path, goal, timeout, &progress).await;
        let result = match result {
            Err(UpdateError::Failed(reason)) => {
                let back = self.put_back(def, &swap, &progress).await;
                Err(match back {
                    Ok(None) => UpdateError::Failed(reason),
                    Ok(Some(version)) => {
                        let reason = sentence(&reason);
                        UpdateError::Failed(format!("{reason} Version {version} is back."))
                    }
                    // It's tried again, as `put_right` finds it.
                    Err(err) => {
                        return Err(UpdateError::Failed(format!(
                            "{} Putting the version before back failed too: {err}",
                            sentence(&reason)
                        )));
                    }
                })
            }
            result => result.map(drop),
        };
        self.keep(target, |kept| kept.swap = None);
        result
    }

    /// The folder a new version of `def` downloads into.
    fn downloads(&self, def: &Def) -> PathBuf {
        let folder = format!(".download-{}", def.binary);
        match self.host_layout() {
            Some(layout) => PathBuf::from(layout.tools()).join(folder),
            None => std::env::temp_dir().join(format!("{folder}-{}", uuid::Uuid::now_v7())),
        }
    }

    /// Waits until no agent on `def` is mid-turn or starting, and then keeps
    /// new ones from starting until the guard is dropped.
    async fn take_away(
        &self,
        def: &'static Def,
        by: By,
        progress: &(dyn Fn(String) + Send + Sync),
    ) -> Result<RwLockWriteGuard<'static, ()>, UpdateError> {
        let until = Instant::now() + QUIET_WAIT;
        loop {
            let away = starts::take_away(def.tool).await;
            if !self.in_use(def.tool) {
                return Ok(away);
            }
            drop(away);
            if by == By::Itself || Instant::now() >= until {
                return Err(UpdateError::InUse(def.binary));
            }
            progress(format!("Waiting for agents on {} to finish", def.binary));
            tokio::time::sleep(QUIET_EVERY).await;
        }
    }

    /// Puts the version before back when the CLI `swap` was at is missing or
    /// doesn't start, or its newest one when it never said which it was.
    /// Gives that version, or none when the CLI is fine.
    async fn put_back(
        &self,
        def: &Def,
        swap: &Swap,
        progress: &(dyn Fn(String) + Send + Sync),
    ) -> Result<Option<String>, UpdateError> {
        if run::first_version(def, &swap.path).await.is_some() {
            return Ok(None);
        }
        let back = swap.back_to.as_ref().and_then(|version| {
            let command = back_to(def, &swap.command, &swap.path, version)?;
            Some((command, Goal::Exactly(version.clone())))
        });
        let (command, goal) = back.unwrap_or((swap.command.clone(), Goal::Newest(None)));
        warn!(tool = def.binary, back_to = ?swap.back_to, "an update left no working CLI");
        progress(format!("Putting {} back", def.binary));
        let timeout = run::UPDATE_TIMEOUT;
        run::update(def, &command, &swap.path, &goal, timeout, progress)
            .await
            .map(Some)
    }

    /// Puts back each CLI that an update was cut short on, as when `maxd`
    /// stopped halfway, if it's missing or doesn't start.
    async fn put_right(self: &Arc<Self>) {
        let cut_short: Vec<(ToolTarget, Swap)> = lock(&self.known)
            .kept
            .iter()
            .filter_map(|(target, kept)| Some((*target, kept.swap.clone()?)))
            .collect();
        for (target, swap) in cut_short {
            let def = defs::def(target.tool);
            let Some(_held) = self.locks.take(&swap.command.lock) else {
                continue;
            };
            let _away = starts::take_away(target.tool).await;
            // A CLI that's missing has no entry, and an install shows one.
            let kind = ToolKind::Agent { tool: target.tool };
            let progress = |message| self.show(kind.clone(), ToolState::running(message));
            let result = self.put_back(def, &swap, &progress).await;
            let key = (kind.clone(), target.place);
            match result {
                Ok(back) => {
                    if let Some(version) = back {
                        info!(tool = def.binary, %version, "put a CLI back");
                    }
                    self.keep(target, |kept| kept.swap = None);
                    lock(&self.known).installs.remove(&key);
                    self.scan().await;
                }
                Err(err) => {
                    warn!(tool = def.binary, %err, "couldn't put a CLI back");
                    let reason = format!("An update was cut short. {err}");
                    self.show(kind, ToolState::Failed { reason });
                }
            }
        }
    }

    /// Installs `version` of a CLI through MaxHQ's installer.
    async fn install_version(
        self: &Arc<Self>,
        target: ToolTarget,
        version: &str,
    ) -> Result<(), UpdateError> {
        let kind = ToolKind::Agent { tool: target.tool };
        let workspace = matches!(target.place, ToolPlace::Workspace { .. });
        let Some(def) = defs::plan_at(&kind, workspace, Some(version)) else {
            let reason = "MaxHQ can't install that version.";
            return Err(UpdateError::Failed(reason.to_owned()));
        };
        let installer = self.installer();
        match installer.ensure(&def, Some(version), &target.place).await {
            Ok(_) => Ok(()),
            Err(err) => {
                let reason = crate::fleet::sentence(&err.to_string());
                Err(UpdateError::Failed(reason))
            }
        }
    }

    /// Runs the CLI with `args` in a container workspace, which updates it.
    async fn run_in(&self, def: &Def, instance: &str, args: &[String]) -> Result<(), UpdateError> {
        let failed = |reason: String| UpdateError::Failed(reason);
        let incus = self.incus.clone();
        let incus = incus.ok_or_else(|| failed("No Incus here.".to_owned()))?;
        let name = InstanceName::new(instance).map_err(|err| failed(err.to_string()))?;
        let exec = crate::workspace::IncusExec::new(incus, name);
        let mut cmd = vec![
            "env",
            "HOME=/home/agent",
            "PATH=/home/agent/.local/bin:/usr/local/bin:/usr/bin:/bin",
            "sh",
            "-c",
            RUN_UPDATER,
            def.container_path,
        ];
        cmd.extend(args.iter().map(String::as_str));
        let lock_key = format!("{}-{instance}", def.binary);
        let Some(_held) = self.locks.take(&lock_key) else {
            return Err(UpdateError::Busy);
        };
        let run = exec.run(&cmd, def.container_user, None);
        let output = tokio::time::timeout(run::UPDATE_TIMEOUT, run)
            .await
            .map_err(|_| failed("Update timed out.".to_owned()))?
            .map_err(|err| failed(err.to_string()))?;
        if output.success() {
            return Ok(());
        }
        Err(failed(run::failure_message(&run::Ran {
            stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
            code: Some(output.status),
            timed_out: false,
        })))
    }

    /// Keeps the version `target` came from, so Roll back can put it back.
    /// One you just rolled back to has none before it.
    fn keep_version(
        &self,
        target: ToolTarget,
        goal: &Goal,
        from: Option<String>,
        to: Option<String>,
    ) {
        let previous = match goal {
            // It was current already, so what came before stands.
            Goal::Newest(_) if from.is_some() && from == to => {
                return self.keep(target, |kept| kept.tried = None);
            }
            Goal::Newest(_) => {
                from.filter(|from| self.job(target, Goal::Exactly(from.clone())).is_ok())
            }
            Goal::Exactly(_) => None,
        };
        self.keep(target, |kept| {
            kept.previous = previous;
            kept.tried = None;
            kept.installed = to;
        });
    }

    /// Shows why `target` couldn't get its version, and tells you when that
    /// happened by itself, once for each version. A CLI whose own updater
    /// is content with an older one, as on its stable channel, isn't a
    /// failure then.
    fn keep_failure(&self, target: ToolTarget, goal: &Goal, by: By, err: UpdateError) {
        let binary = defs::def(target.tool).binary;
        let reason = err.to_string();
        warn!(tool = binary, place = ?target.place, ?by, %reason, "an update failed");
        let quiet = by == By::Itself && matches!(err, UpdateError::Still { .. });
        if !quiet {
            let state = ToolState::Failed {
                reason: reason.clone(),
            };
            self.set_state(target, state);
        }
        let (By::Itself, Goal::Newest(Some(version))) = (by, goal) else {
            return;
        };
        let first = (lock(&self.known).kept.get(&target))
            .and_then(|kept| kept.tried.as_ref())
            .is_none_or(|tried| tried.version != *version);
        self.keep(target, |kept| {
            kept.tried = Some(Tried {
                version: version.clone(),
                at: Timestamp::now(),
            });
        });
        if first && !quiet {
            crate::cli_notices::failed(&self.hub, &self.db, target.tool, version, &reason);
        }
    }

    /// Changes and stores what's kept of `target`'s updates.
    fn keep(&self, target: ToolTarget, change: impl FnOnce(&mut Kept)) {
        let kept = {
            let mut known = lock(&self.known);
            let kept = known
                .kept
                .entry(target)
                .or_insert_with(|| Kept::new(target));
            change(kept);
            kept.clone()
        };
        if let Err(err) = self.db.put_cli_update(&row(target), &kept) {
            warn!(%err, "couldn't store what's kept of a CLI's updates");
        }
    }

    /// Forgets what's kept of the CLIs in a workspace that's gone.
    pub(super) fn forget_workspace(&self, workspace: WorkspaceId) {
        let place = ToolPlace::Workspace { workspace };
        for def in defs::ALL {
            let target = ToolTarget {
                tool: def.tool,
                place,
            };
            let kept = lock(&self.known).kept.remove(&target).is_some();
            if kept && let Err(err) = self.db.remove_cli_update(&row(target)) {
                warn!(%err, "couldn't forget what's kept of a CLI's updates");
            }
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    use super::*;
    use crate::testing::TempDir;

    #[test]
    fn a_workspaces_updater_runs_as_the_version_it_goes_back_to() {
        let dir = TempDir::new();
        let program = |path: &str, says: &str| {
            let path = dir.path().join(path);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, format!("#!/bin/sh\necho {says} \"$@\"\n")).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            path
        };
        let installed = program(".local/bin/claude", "installed");
        program(".local/share/claude/versions/2.1.0", "kept");
        let run = |args: &[&str]| {
            let out = std::process::Command::new("sh")
                .args(["-c", RUN_UPDATER])
                .arg(&installed)
                .args(args)
                .output()
                .unwrap();
            String::from_utf8(out.stdout).unwrap()
        };
        assert_eq!(run(&["update"]), "installed update\n");
        assert_eq!(run(&["install", "2.1.0"]), "kept install 2.1.0\n");
        assert_eq!(run(&["install", "2.0.9"]), "installed install 2.0.9\n");
    }
}
