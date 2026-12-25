// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Putting another version of an agent CLI in place: the newest one by
//! itself or when you press Update, and the one before it when you roll
//! back.
//!
//! A CLI whose mode is Automatic gets each new version once it's out, one
//! CLI at a time. A version that wouldn't install is tried again a day
//! later, and the first failure is a notice. Nothing is tried that needs
//! root or that something else installed: [`resolve`](super::resolve) finds
//! those, and their command is yours to run. A version you rolled back from
//! is left out, and the next one installs as usual.

use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use maxhq_core::cli_versions;
use maxhq_protocol::clis::CliUpdateMode;
use maxhq_protocol::ids::WorkspaceId;
use maxhq_protocol::message::{ActionOutcome, ToolTarget};
use maxhq_protocol::state::{ToolKind, ToolPlace, ToolState, ToolUpdate};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use tracing::{info, warn};

use super::defs::{self, Def};
use super::resolve::{Action, Command};
use super::run::{self, Goal, UpdateError};
use super::{lock, refused, target_of, Tools};
use crate::db::Db;
use crate::incus::InstanceName;
use crate::recipe::Exec as _;

/// How long an automatic update leaves a version that wouldn't install.
const RETRY_AFTER: Duration = Duration::from_secs(24 * 60 * 60);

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
    /// manager that installed it.
    Host { command: Command, path: PathBuf },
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
        tokio::spawn(async move { tools.update_due().await });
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
        if let (Some(from), Some(follower)) = (self.version_of(target), self.follower.get()) {
            follower.skip(target.tool, from);
        }
        let tools = Arc::clone(self);
        tokio::spawn(async move {
            let _turn = tools.turn.lock().await;
            tools.run_job(job, By::You).await;
        });
        ActionOutcome::Done
    }

    /// Installs the newest version of each CLI that's due one, one at a
    /// time.
    pub(super) async fn update_due(self: &Arc<Self>) {
        let _turn = self.turn.lock().await;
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
                Ok(job) => self.run_job(job, By::Itself).await,
                Err(reason) => info!(?target, reason, "a CLI can't update by itself"),
            }
        }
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
        let command = match (host.action, goal) {
            (Action::Install, _) => {
                let version = named(def, goal)?;
                return Ok(Way::Installer { version });
            }
            (Action::Run(command), Goal::Newest(_)) => command,
            (Action::Run(command), Goal::Exactly(version)) => {
                command.at_version(def, version).ok_or_else(|| {
                    format!(
                        "What installed {} can't put an earlier version back.",
                        def.binary
                    )
                })?
            }
            (Action::Manual { command }, _) => {
                return Err(format!(
                    "MaxHQ can't update {} here. Run `{command}` yourself.",
                    def.binary
                ));
            }
            (Action::Never, _) => return Err(format!("MaxHQ doesn't update {}.", def.binary)),
        };
        let path = host.path;
        Ok(Way::Host { command, path })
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

    /// Puts a CLI on another version, and keeps how it went.
    async fn run_job(self: &Arc<Self>, job: Job, by: By) {
        let Job { target, goal, way } = job;
        let def = defs::def(target.tool);
        let from = self.version_of(target);
        let result = match self.claim(target, &way, &goal) {
            true => self.take_way(def, target, &goal, way).await,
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
            Err(err) => self.keep_failure(target, &goal, by, err),
        }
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
    ) -> Result<(), UpdateError> {
        let result = match way {
            // Scans by itself.
            Way::Installer { version } => return self.install_version(target, &version).await,
            Way::Host { command, path } => {
                let progress = {
                    let tools = Arc::clone(self);
                    move |message: String| tools.set_state(target, ToolState::running(message))
                };
                let timeout = run::UPDATE_TIMEOUT;
                run::update(def, &command, &path, goal, &self.locks, timeout, &progress)
                    .await
                    .map(drop)
            }
            Way::Container { instance, args } => self.run_in(def, &instance, &args).await,
        };
        lock(&self.known).states.remove(&target);
        match result {
            Ok(()) => self.scan().await,
            Err(_) => self.publish(),
        }
        result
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
            Goal::Newest(_) if from == to => return self.keep(target, |kept| kept.tried = None),
            Goal::Newest(_) => {
                from.filter(|from| self.job(target, Goal::Exactly(from.clone())).is_ok())
            }
            Goal::Exactly(_) => None,
        };
        self.keep(target, |kept| {
            kept.previous = previous;
            kept.tried = None;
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
