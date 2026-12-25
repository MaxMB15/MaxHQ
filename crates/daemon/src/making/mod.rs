// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The place an agent's move makes on this device, when the agent's project
//! isn't here: a container workspace, or a checkout in a folder. The device
//! that runs the MaxHQ app asks what could be made ([`Makes::offer`]), and
//! once you said yes to one, asks for it over and over until it's there
//! ([`Makes::make`]). Nothing here starts by itself.
//!
//! What's made for a move is kept in the database under the move's key from
//! before the first of it is made. So asking again, also after a restart of
//! either `maxd`, goes on with the same one, and calling it off
//! ([`Makes::unmake`]) knows what's the move's: a container whose own config
//! names the move, or a checkout whose `.git` does. Anything else by that
//! name was there before or came meanwhile, and stays. So does one that
//! somebody uses by then, and the answer says why.
//!
//! Once the agent is there the place is kept, and from then on it's a
//! workspace like any other. One nobody asks about for a day, such as when
//! the other device went away for good, goes by itself.

mod code;
mod offer;
// The tests run against the fake Incus and make checkouts with a shell.
#[cfg(all(test, unix))]
pub(crate) mod tests;

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use maxhq_protocol::ids::{DeviceId, IdempotencyKey, ProjectId, WorkspaceId};
use maxhq_protocol::making::{CodeFrom, MakeOrder, MakeStands, PlaceKind, ProjectLook};
use maxhq_protocol::message::{ActionOutcome, ManifestEntry};
use maxhq_protocol::model::{CloneStage, CloneState, WorkspaceState};
use maxhq_protocol::state::Entity;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::work::MAX_WORK_PART;
use maxhq_transfer::{Receiver, Room, Source, GIB};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tracing::{info, warn};

use crate::clone::made::{self, ForMove, Sent};
use crate::clone::{For, Tracker};
use crate::db::Db;
use crate::hub::Hub;
use crate::work::{next, take_part};
use crate::workspace;
use crate::worktrees::blocking;

pub(crate) use offer::Could;

/// How long a place nobody asks about is kept, in milliseconds.
const LAPSES: u64 = 24 * 60 * 60 * 1000;
/// How often places nobody asks about are looked for. The first look waits as
/// long, since Incus may take a while to answer after a start of the device.
const SWEEP_EVERY: Duration = Duration::from_secs(60 * 60);
/// How often being asked about is written down, in milliseconds.
const NOTE_EVERY: u64 = 10 * 60 * 1000;
/// How often a job looks how far its container or clone is.
const LOOK_EVERY: Duration = Duration::from_millis(if cfg!(test) { 10 } else { 300 });
/// How many times a place is started on, so one that takes `maxd` down
/// isn't tried for ever.
const STARTS: u32 = 3;
/// How long Incus gets to answer after a restart.
const INCUS_WITHIN: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 90 });
/// How long packed code waits to be read.
const CODE_KEPT: Duration = Duration::from_secs(60 * 60);
/// How much of this disk stays free as code comes in. The card warns well
/// before that.
const ROOM: Room = Room {
    keep_bytes: if cfg!(test) { 0 } else { GIB },
    keep_percent: 0,
    keep_at_most: GIB,
};

/// What calling a move off leaves as the reason.
const CALLED_OFF: &str = "The move was called off.";
/// Why a place that was made is gone when the agent is to go there.
const GONE: &str = "What MaxHQ made there for the move is gone.";
/// Why a part of the code finds nothing to go with.
const NO_CODE: &str = "The project's code isn't underway there any more.";

/// The places moves make here, and the code that leaves here for one
/// elsewhere. Clones share them.
#[derive(Clone)]
pub struct Makes(Arc<Inner>);

struct Inner {
    hub: Hub,
    db: Db,
    device: DeviceId,
    /// Where code comes in and goes out, a folder for each move.
    dir: PathBuf,
    /// The container workspaces, when this device can have any.
    containers: Option<workspace::Manager>,
    clones: Arc<Tracker>,
    /// The program that looks whether a remote can be read.
    git: OsString,
    /// Your home folder.
    home: Option<PathBuf>,
    /// Takes the starts and the ends one at a time.
    turn: tokio::sync::Mutex<()>,
    jobs: Mutex<HashMap<IdempotencyKey, Job>>,
    coming: Mutex<HashMap<IdempotencyKey, Arc<Mutex<Coming>>>>,
    leaving: Mutex<HashMap<IdempotencyKey, Arc<Leaving>>>,
}

/// What the places need of the rest of this device.
pub struct Parts {
    /// Where workspaces show.
    pub hub: Hub,
    /// Where what's made is kept.
    pub db: Db,
    /// A folder that holds nothing else.
    pub dir: PathBuf,
    /// The container workspaces, if this device can have any.
    pub containers: Option<workspace::Manager>,
    /// The clones into folders.
    pub clones: Arc<Tracker>,
    /// The `git` that looks whether a remote can be read.
    pub git: OsString,
    /// Your home folder.
    pub home: Option<PathBuf>,
}

/// What this device made, or makes, for a move.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Made {
    key: IdempotencyKey,
    /// What you said yes to. None for a move called off before it got here.
    order: Option<Box<MakeOrder>>,
    /// When the device that runs the MaxHQ app last asked about it.
    asked: Timestamp,
    /// Whether the container's image wasn't here before.
    fetched: bool,
    /// How many times it was started on.
    starts: u32,
    stage: Stage,
}

/// How far a place is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "stage", rename_all = "snake_case")]
enum Stage {
    /// It's being made, or was when `maxd` stopped.
    Making,
    /// It's there, and no agent came yet.
    Made,
    /// The agent is there, so it's yours.
    Kept,
    /// It failed or was called off. Nothing starts under its key again.
    Over {
        /// Why.
        why: String,
        /// Why something of it stays, if anything does.
        left: Option<String>,
    },
}

/// A place that's being made now.
struct Job {
    stands: Arc<Mutex<MakeStands>>,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
}

/// Code that comes in.
struct Coming {
    entries: Vec<ManifestEntry>,
    receiver: Receiver,
    /// How often a file came out wrong.
    wrong: u32,
}

/// Code that's packed for another device to read.
struct Leaving {
    source: Mutex<Source>,
    used: Mutex<Instant>,
    /// Goes with it.
    _files: Files,
}

/// A folder that goes when it's dropped.
struct Files(PathBuf);

impl Drop for Files {
    fn drop(&mut self) {
        clear(&self.0);
    }
}

/// Removes a folder of this module's own.
fn clear(dir: &Path) {
    if let Err(err) = maxhq_transfer::remove_tree(dir)
        && err.kind() != std::io::ErrorKind::NotFound
    {
        warn!(%err, path = %dir.display(), "couldn't clear a project's packed code");
    }
}

impl Makes {
    /// The places moves make here. What a `maxd` that stopped left of code on
    /// its way goes.
    pub fn new(parts: Parts) -> Self {
        let Parts {
            hub,
            db,
            dir,
            containers,
            clones,
            git,
            home,
        } = parts;
        clear(&dir);
        Self(Arc::new(Inner {
            device: hub.device().id,
            hub,
            db,
            dir,
            containers,
            clones,
            git,
            home,
            turn: tokio::sync::Mutex::new(()),
            jobs: Mutex::default(),
            coming: Mutex::default(),
            leaving: Mutex::default(),
        }))
    }

    /// Lets the places go that nobody asks about any more, now and then.
    pub async fn run(self) {
        loop {
            tokio::time::sleep(SWEEP_EVERY).await;
            self.sweep(Timestamp::now()).await;
        }
    }

    /// What's kept for a move. A row that doesn't read counts as none.
    fn kept(&self, key: IdempotencyKey) -> Option<Made> {
        match self.0.db.made_place(key) {
            Ok(made) => made,
            Err(err) => {
                warn!(%err, "couldn't read what a move made");
                None
            }
        }
    }

    fn all(&self) -> Vec<Made> {
        self.0.db.made_places().unwrap_or_else(|err| {
            warn!(%err, "couldn't read what moves made");
            Vec::new()
        })
    }

    fn keep(&self, made: &Made) -> Result<(), String> {
        let kept = self.0.db.put_made_place(made.key, made);
        kept.map_err(|err| format!("maxd couldn't write down what it makes: {err}"))
    }

    /// Notes how a move's place ended or came out.
    fn set(&self, made: &Made, stage: Stage) {
        let made = Made {
            stage,
            ..made.clone()
        };
        if let Err(reason) = self.keep(&made) {
            warn!(%reason, "couldn't keep how a move's place stands");
        }
    }

    /// Makes the place you said yes to, or says how that stands.
    pub(crate) async fn make(&self, key: IdempotencyKey, order: MakeOrder) -> ActionOutcome {
        let _turn = self.0.turn.lock().await;
        if let Some(stands) = self.working(key) {
            return ActionOutcome::MakeStands { stands };
        }
        let now = Timestamp::now();
        let Some(mut made) = self.kept(key) else {
            return match self.begin(key, order, now).await {
                Ok(stands) => ActionOutcome::MakeStands { stands },
                Err(reason) => refused(reason),
            };
        };
        if now.0.saturating_sub(made.asked.0) >= NOTE_EVERY {
            made.asked = now;
            if let Err(reason) = self.keep(&made) {
                warn!(%reason, "couldn't note that a move is still on");
            }
        }
        match &made.stage {
            Stage::Over { why, left } => refused(with_left(why, left.as_deref())),
            Stage::Kept => made_it(),
            Stage::Made if self.is_there(&made).await => made_it(),
            Stage::Made => {
                let why = GONE.to_owned();
                self.set(&made, Stage::Over { why, left: None });
                refused(GONE.to_owned())
            }
            // `maxd` stopped in the middle of it.
            Stage::Making => {
                made.starts += 1;
                if made.starts > STARTS {
                    let why = "MaxHQ stopped there each time it made it.".to_owned();
                    return refused(self.end(&made, why).await);
                }
                if let Err(reason) = self.keep(&made) {
                    return refused(reason);
                }
                info!(%key, "going on with a place a move makes");
                let stands = self.launch(made, true);
                ActionOutcome::MakeStands { stands }
            }
        }
    }

    /// How the place a move makes now stands, if it's being made.
    fn working(&self, key: IdempotencyKey) -> Option<MakeStands> {
        let shown = lock(&self.0.jobs).get(&key)?.stands.clone();
        let stands = lock(&shown).clone();
        // Once all the code is here it wants no more, also before the job
        // takes it up.
        if stands == MakeStands::WantsCode && self.code_came(key) {
            return Some(MakeStands::Making {
                step: stage_words(CloneStage::Connecting).to_owned(),
                done: 0,
                of: 0,
                percent: None,
            });
        }
        Some(stands)
    }

    /// Whether all the code of a move is here.
    fn code_came(&self, key: IdempotencyKey) -> bool {
        let coming = lock(&self.0.coming).get(&key).cloned();
        coming.is_some_and(|coming| lock(&coming).receiver.is_done())
    }

    /// Starts on a place, unless this device would make another one by now.
    async fn begin(
        &self,
        key: IdempotencyKey,
        order: MakeOrder,
        now: Timestamp,
    ) -> Result<MakeStands, String> {
        let would = self.again(&order.ask.project, &order.place.kind).await?;
        if !order.place.same_as(&would) {
            let name = &self.0.hub.device().name;
            return Err(format!(
                "{name} would make something else by now than the user saw."
            ));
        }
        let fetched = matches!(
            would.kind,
            PlaceKind::Container {
                image_there: false,
                ..
            }
        );
        let made = Made {
            key,
            order: Some(Box::new(order)),
            asked: now,
            fetched,
            starts: 1,
            stage: Stage::Making,
        };
        self.keep(&made)?;
        info!(%key, "making a place for an agent that moves here");
        Ok(self.launch(made, false))
    }

    /// Runs the making of a place in a task of its own. `again` is set when
    /// an earlier start may have left something.
    fn launch(&self, made: Made, again: bool) -> MakeStands {
        let first = MakeStands::Making {
            step: "Starting".to_owned(),
            done: 0,
            of: 0,
            percent: None,
        };
        let stands = Arc::new(Mutex::new(first.clone()));
        let (stop, mut stopped) = watch::channel(false);
        let key = made.key;
        let makes = self.clone();
        let shows = stands.clone();
        // Held so the job can't end before it's noted.
        let mut jobs = lock(&self.0.jobs);
        let task = tokio::spawn(async move {
            let ended = tokio::select! {
                ended = makes.work(&made, again, &shows) => ended,
                _ = stopped.wait_for(|stop| *stop) => Err(CALLED_OFF.to_owned()),
            };
            match ended {
                Ok(()) => makes.set(&made, Stage::Made),
                Err(why) => {
                    info!(%key, why, "a move's place wasn't made");
                    makes.end(&made, why).await;
                }
            }
            lock(&makes.0.jobs).remove(&key);
        });
        jobs.insert(key, Job { stands, stop, task });
        first
    }

    /// Takes away what a move made and notes why it's over. Gives why in
    /// full, with what stays.
    async fn end(&self, made: &Made, why: String) -> String {
        let left = self.take_away(made).await.err();
        let said = with_left(&why, left.as_deref());
        self.set(made, Stage::Over { why, left });
        said
    }

    /// Makes the place. It's there once this ends well.
    async fn work(
        &self,
        made: &Made,
        again: bool,
        stands: &Mutex<MakeStands>,
    ) -> Result<(), String> {
        let order = made.order.as_deref().ok_or(GONE)?;
        match &order.place.kind {
            PlaceKind::Container { name, .. } => {
                self.make_container(made, order, name, again, stands).await
            }
            PlaceKind::Checkout { folder } => {
                let folder = Path::new(folder);
                self.make_checkout(made, order, folder, again, stands).await
            }
        }
    }

    async fn make_container(
        &self,
        made: &Made,
        order: &MakeOrder,
        name: &str,
        again: bool,
        stands: &Mutex<MakeStands>,
    ) -> Result<(), String> {
        let containers = self.0.containers.as_ref().ok_or(GONE)?;
        let workspace = order.place.workspace;
        // The one an earlier start made goes on if it was finished, and goes
        // first if it wasn't, so there's never a second one.
        let there = again && {
            let there = self.made_before(containers, name, made.key).await?;
            if there == Some(false) {
                containers.unmake(workspace, name, made.key, false).await?;
            }
            there == Some(true)
        };
        if !there {
            let project = order.ask.project.project;
            let remote = self.remote(&order.ask.project);
            let began = containers.make_for(project, remote.as_deref(), made.key);
            if began.await? != workspace {
                return Err("It became another workspace than the user saw.".to_owned());
            }
        }
        loop {
            match containers.state_of(workspace) {
                Some(WorkspaceState::Running) => return Ok(()),
                Some(WorkspaceState::Creating { step, done, of }) => {
                    *lock(stands) = MakeStands::Making {
                        step,
                        done,
                        of,
                        percent: None,
                    };
                }
                Some(WorkspaceState::Starting) => {}
                Some(WorkspaceState::Failed { reason }) => return Err(reason),
                Some(_) => return Err("It stopped before the agent got there.".to_owned()),
                None => return Err(GONE.to_owned()),
            }
            tokio::time::sleep(LOOK_EVERY).await;
        }
    }

    /// Whether the move's container is there from before a restart, and
    /// finished. Incus may take a while to answer then.
    async fn made_before(
        &self,
        containers: &workspace::Manager,
        name: &str,
        key: IdempotencyKey,
    ) -> Result<Option<bool>, String> {
        let until = Instant::now() + INCUS_WITHIN;
        loop {
            match containers.has_made(name, key).await {
                Err(_) if Instant::now() < until => tokio::time::sleep(LOOK_EVERY * 5).await,
                answer => return answer,
            }
        }
    }

    async fn make_checkout(
        &self,
        made: &Made,
        order: &MakeOrder,
        folder: &Path,
        again: bool,
        stands: &Mutex<MakeStands>,
    ) -> Result<(), String> {
        let workspace = order.place.workspace;
        if again && made::is_by(folder, made.key) {
            return self.show(folder, workspace).await;
        }
        let project = &order.ask.project;
        let remote = self.remote(project);
        let (url, sent) = match order.place.code {
            CodeFrom::Remote { .. } => (remote.ok_or(GONE)?, None),
            CodeFrom::Device => {
                *lock(stands) = MakeStands::WantsCode;
                let bundle = self.code_for_key(made.key).await;
                let remote =
                    remote.filter(|remote| maxhq_core::git::normalize_remote(remote).is_some());
                let sent = Sent {
                    remote,
                    pushed: !project.unpushed,
                };
                (bundle.to_string_lossy().into_owned(), Some(sent))
            }
        };
        let (Some(parent), Some(name)) = (folder.parent(), folder.file_name()) else {
            return Err(GONE.to_owned());
        };
        let began = self.0.clones.start(
            project.project,
            url,
            parent.to_string_lossy().into_owned(),
            name.to_string_lossy().into_owned(),
            For::Move(ForMove {
                key: made.key,
                sent,
            }),
        );
        if began.await? != workspace {
            return Err("It became another workspace than the user saw.".to_owned());
        }
        loop {
            match self.0.clones.state(workspace) {
                Some(CloneState::Cloning { stage, percent, .. }) => {
                    *lock(stands) = MakeStands::Making {
                        step: stage_words(stage).to_owned(),
                        done: 0,
                        of: 0,
                        percent,
                    };
                }
                Some(CloneState::Failed { reason, .. }) => return Err(reason),
                Some(CloneState::Canceled) => return Err("The clone was canceled.".to_owned()),
                None => break,
            }
            tokio::time::sleep(LOOK_EVERY).await;
        }
        if !made::is_by(folder, made.key) {
            return Err("The clone was removed.".to_owned());
        }
        self.drop_code_in(made.key);
        self.show(folder, workspace).await
    }

    /// Keeps and shows a checkout that's done, which the clone does too, so
    /// the agent finds it.
    async fn show(&self, folder: &Path, workspace: WorkspaceId) -> Result<(), String> {
        let (hub, db, folder) = (self.0.hub.clone(), self.0.db.clone(), folder.to_owned());
        let shown = blocking(move || {
            let path = folder.to_str().ok_or("its path isn't text")?;
            db.add_folder(path, Timestamp::now())
                .map_err(|err| format!("maxd couldn't keep the checkout: {err}"))?;
            Ok::<_, String>(hub.cloned(&folder))
        });
        if shown.await?? == workspace {
            Ok(())
        } else {
            Err("It became another workspace than the user saw.".to_owned())
        }
    }

    /// Whether what a move made is still there.
    async fn is_there(&self, made: &Made) -> bool {
        let Some(order) = &made.order else {
            return false;
        };
        match &order.place.kind {
            PlaceKind::Container { name, .. } => match &self.0.containers {
                // Incus that doesn't answer is no reason to call it gone.
                Some(containers) => containers.has_made(name, made.key).await != Ok(None),
                None => false,
            },
            PlaceKind::Checkout { folder } => made::is_by(Path::new(folder), made.key),
        }
    }

    /// Removes what a move made, and nothing else. Gives why something of it
    /// stays.
    async fn take_away(&self, made: &Made) -> Result<(), String> {
        self.drop_code_in(made.key);
        let Some(order) = &made.order else {
            return Ok(());
        };
        let workspace = order.place.workspace;
        match &order.place.kind {
            PlaceKind::Container { name, .. } => match &self.0.containers {
                Some(containers) => {
                    containers
                        .unmake(workspace, name, made.key, made.fetched)
                        .await
                }
                None => Ok(()),
            },
            PlaceKind::Checkout { folder } => {
                let folder = PathBuf::from(folder);
                if self.0.clones.state(workspace).is_some() {
                    // Only this move's clone is there while its job runs, or
                    // when that just ended.
                    self.0.clones.remove(workspace).await?;
                }
                self.take_folder(workspace, folder, made.key).await
            }
        }
    }

    async fn take_folder(
        &self,
        workspace: WorkspaceId,
        folder: PathBuf,
        key: IdempotencyKey,
    ) -> Result<(), String> {
        let here = self.0.hub.pick(|entity| match entity {
            Entity::Agent(agent) if agent.workspace == workspace => Some(()),
            _ => None,
        });
        let (hub, db) = (self.0.hub.clone(), self.0.db.clone());
        let shown = folder.display().to_string();
        blocking(move || {
            made::clear(&folder, key)?;
            if !made::is_by(&folder, key) {
                return Ok(());
            }
            let why = if here.is_empty() {
                made::used(&folder)
            } else {
                Some("An agent runs in it.".to_owned())
            };
            if let Some(why) = why {
                return Err(format!("The checkout in {shown} stays there. {why}"));
            }
            made::remove(&folder, key)?;
            if let Some(path) = folder.to_str()
                && let Err(err) = db.remove_folder(path)
            {
                warn!(%err, path, "couldn't forget a checkout made for a move");
            }
            hub.forget_worktree(&folder);
            Ok(())
        })
        .await?
    }

    /// Calls a move's place off: stops making it, and takes away what's
    /// there of it. Nothing starts under its key after this.
    pub(crate) async fn unmake(&self, key: IdempotencyKey) -> ActionOutcome {
        let _turn = self.0.turn.lock().await;
        let job = lock(&self.0.jobs).remove(&key);
        if let Some(job) = job {
            // The job takes away what it made itself.
            let _ = job.stop.send(true);
            let _ = job.task.await;
        }
        let Some(made) = self.kept(key) else {
            let off = Made {
                key,
                order: None,
                asked: Timestamp::now(),
                fetched: false,
                starts: 0,
                stage: Stage::Over {
                    why: CALLED_OFF.to_owned(),
                    left: None,
                },
            };
            if let Err(reason) = self.keep(&off) {
                return refused(reason);
            }
            return ActionOutcome::Unmade { left: None };
        };
        let left = match &made.stage {
            Stage::Kept => None,
            Stage::Over { left, .. } => left.clone(),
            Stage::Making | Stage::Made => {
                let left = self.take_away(&made).await.err();
                let why = CALLED_OFF.to_owned();
                self.set(
                    &made,
                    Stage::Over {
                        why,
                        left: left.clone(),
                    },
                );
                left
            }
        };
        ActionOutcome::Unmade { left }
    }

    /// Keeps the place a move made in `workspace` for good, now that its
    /// agent is there.
    pub(crate) fn arrived(&self, workspace: WorkspaceId) {
        let Some((made, order)) = self.made_in(workspace) else {
            return;
        };
        self.set(&made, Stage::Kept);
        if let PlaceKind::Checkout { folder } = &order.place.kind {
            made::keep(Path::new(folder));
        }
    }

    /// The project a place was made for, while its agent has yet to come. A
    /// checkout of one with no remote counts as another project's here.
    pub(crate) fn made_for(&self, workspace: WorkspaceId) -> Option<ProjectId> {
        let (_, order) = self.made_in(workspace)?;
        Some(order.ask.project.project)
    }

    /// The finished place that a move made in `workspace`.
    fn made_in(&self, workspace: WorkspaceId) -> Option<(Made, Box<MakeOrder>)> {
        self.all().into_iter().find_map(|made| {
            let order = made.order.clone()?;
            let here = order.place.workspace == workspace && made.stage == Stage::Made;
            here.then_some((made, order))
        })
    }

    /// Lets go of the places nobody asked about in [`LAPSES`].
    async fn sweep(&self, now: Timestamp) {
        for made in self.all() {
            let quiet = now.0.saturating_sub(made.asked.0);
            if quiet < LAPSES || self.working(made.key).is_some() {
                continue;
            }
            if matches!(made.stage, Stage::Making | Stage::Made) {
                info!(key = %made.key, "taking away a place nobody asks about any more");
                let _ = self.unmake(made.key).await;
            }
            if let Err(err) = self.0.db.remove_made_place(made.key) {
                warn!(%err, "couldn't forget a place nobody asks about");
            }
        }
        lock(&self.0.leaving).retain(|_, leaving| lock(&leaving.used).elapsed() < CODE_KEPT);
    }

    /// What this device knows of the project in `cwd`, for another that has
    /// to make a place for it.
    pub(crate) async fn look(&self, cwd: Option<PathBuf>, known: ProjectLook) -> ProjectLook {
        let Some(cwd) = cwd else {
            return known;
        };
        let fallback = known.clone();
        let looked = blocking(move || code::look(&cwd, known)).await;
        looked.unwrap_or(fallback)
    }

    /// Packs the code of the project in `cwd` for the move `key`.
    pub(crate) async fn pack(&self, key: IdempotencyKey, cwd: PathBuf) -> ActionOutcome {
        let files = Files(self.0.dir.join(format!("out-{key}")));
        // A pack from an earlier try goes first.
        lock(&self.0.leaving).remove(&key);
        let packed = blocking(move || {
            private(&files.0).map_err(|err| format!("couldn't make a folder for it: {err}"))?;
            code::pack(&cwd, &files.0).map(|walk| (walk, files))
        });
        match packed.await {
            Ok(Ok((walk, files))) => {
                let leaving = Leaving {
                    source: Mutex::new(Source::new(&walk)),
                    used: Mutex::new(Instant::now()),
                    _files: files,
                };
                lock(&self.0.leaving).insert(key, Arc::new(leaving));
                ActionOutcome::CodePacked {
                    entries: walk.entries,
                }
            }
            Ok(Err(reason)) | Err(reason) => refused(reason),
        }
    }

    /// Reads a part of the packed code.
    pub(crate) async fn read(&self, key: IdempotencyKey, offset: u64, len: u32) -> ActionOutcome {
        let Some(leaving) = lock(&self.0.leaving).get(&key).cloned() else {
            return refused(NO_CODE.to_owned());
        };
        let len = usize::try_from(len).unwrap_or(MAX_WORK_PART);
        let read = blocking(move || {
            *lock(&leaving.used) = Instant::now();
            lock(&leaving.source).read(offset, len.min(MAX_WORK_PART))
        });
        match read.await {
            Ok(Ok(bytes)) => ActionOutcome::WorkPart {
                data: STANDARD.encode(bytes),
            },
            Ok(Err(err)) => refused(format!("couldn't read the packed code: {err}")),
            Err(reason) => refused(reason),
        }
    }

    /// Clears the packed code of a move.
    pub(crate) fn drop_code(&self, key: IdempotencyKey) -> ActionOutcome {
        lock(&self.0.leaving).remove(&key);
        ActionOutcome::Done
    }

    /// Where the code of a move comes in.
    fn code_in(&self, key: IdempotencyKey) -> PathBuf {
        self.0.dir.join(format!("in-{key}"))
    }

    fn drop_code_in(&self, key: IdempotencyKey) {
        lock(&self.0.coming).remove(&key);
        clear(&self.code_in(key));
    }

    /// Takes what code comes for a place that waits for it, and says where
    /// the next part starts. The same again goes on where it was.
    pub(crate) async fn expect(
        &self,
        key: IdempotencyKey,
        entries: Vec<ManifestEntry>,
    ) -> ActionOutcome {
        if self.working(key) != Some(MakeStands::WantsCode) {
            return refused(NO_CODE.to_owned());
        }
        let there = lock(&self.0.coming).get(&key).cloned();
        if let Some(coming) = there {
            let mut coming = lock(&coming);
            if coming.entries == entries {
                return next(&mut coming.receiver);
            }
        }
        self.drop_code_in(key);
        let dir = self.code_in(key);
        let opened = blocking(move || {
            private(&dir).map_err(|err| format!("couldn't make a folder for it: {err}"))?;
            code::landing(&dir, &entries)?;
            let receiver = Receiver::open(&dir, &entries, ROOM);
            let receiver = receiver.map_err(|failure| failure.message)?;
            Ok::<_, String>(Coming {
                entries,
                receiver,
                wrong: 0,
            })
        });
        match opened.await {
            Ok(Ok(mut coming)) => {
                let answer = next(&mut coming.receiver);
                lock(&self.0.coming).insert(key, Arc::new(Mutex::new(coming)));
                answer
            }
            Ok(Err(reason)) | Err(reason) => refused(reason),
        }
    }

    /// Takes the next part, and says where the one after it starts.
    pub(crate) async fn write(
        &self,
        key: IdempotencyKey,
        offset: u64,
        data: String,
    ) -> ActionOutcome {
        let Some(coming) = lock(&self.0.coming).get(&key).cloned() else {
            return refused(NO_CODE.to_owned());
        };
        let wrote = blocking(move || {
            let Coming {
                receiver, wrong, ..
            } = &mut *lock(&coming);
            take_part(receiver, wrong, offset, &data)
        });
        match wrote.await {
            Ok(Ok(answer)) => answer,
            Ok(Err(reason)) | Err(reason) => refused(reason),
        }
    }

    /// Waits until all the code of a move came, and gives the bundle.
    async fn code_for_key(&self, key: IdempotencyKey) -> PathBuf {
        while !self.code_came(key) {
            tokio::time::sleep(LOOK_EVERY).await;
        }
        self.code_in(key).join(code::BUNDLE)
    }
}

/// The places of a device with no Incus, for the tests of the modules around
/// this one. Its home is a folder beside `dir`. It can't read any remote,
/// since no test asks a real one, unless there's a program called `git` there
/// too, which then runs in git's place.
#[cfg(test)]
pub(crate) fn for_tests(hub: &Hub, db: &Db, dir: &Path) -> Makes {
    let home = dir.with_file_name("home");
    let program = dir.with_file_name("git");
    let program = program.exists().then(|| program.into_os_string());
    std::fs::create_dir_all(&home).expect("a home folder");
    Makes::new(Parts {
        hub: hub.clone(),
        db: db.clone(),
        dir: dir.to_owned(),
        containers: None,
        clones: crate::clone::shown_by(
            hub.clone(),
            db.clone(),
            program.clone().unwrap_or_else(|| "git".into()),
        ),
        git: program.unwrap_or_else(|| "no-such-git".into()),
        home: Some(home),
    })
}

fn made_it() -> ActionOutcome {
    ActionOutcome::MakeStands {
        stands: MakeStands::Made,
    }
}

/// Why a place wasn't made, and what stays of it.
fn with_left(why: &str, left: Option<&str>) -> String {
    let why = maxhq_core::moving::sentence(why);
    match left {
        Some(left) => format!("{why} {left}"),
        None => why,
    }
}

/// What git does while it clones, in a few words.
fn stage_words(stage: CloneStage) -> &'static str {
    match stage {
        CloneStage::Connecting => "Reaching the project",
        CloneStage::Counting => "Counting the project's files",
        CloneStage::Receiving => "Receiving the project",
        CloneStage::Resolving => "Putting the project together",
        CloneStage::Checkout => "Writing the project's files",
    }
}

fn refused(reason: String) -> ActionOutcome {
    ActionOutcome::Refused { reason }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Makes a folder only its owner can look in, with the one above it.
fn private(dir: &Path) -> std::io::Result<()> {
    maxhq_os::fsmode::private_dir_all(dir)
}
