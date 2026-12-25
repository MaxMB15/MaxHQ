// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Cleans up after finished work. Agents, their CLIs and people make git
//! worktrees, and hardly anyone removes them, so they pile up with tens of
//! gigabytes of build output in each. This looks at the worktrees of the
//! repositories you use here, whoever made them, now and then and when you
//! open the list.
//!
//! What it's certain of goes by itself, but only once you confirmed its
//! first list: a worktree in a folder a tool makes them in, whose commits
//! are in the remote's main branch, with nothing in it that would be lost,
//! nothing that uses it and no change for some days. Anything else that's
//! finished waits for your click, and what isn't finished never goes.
//! [`look`] says which is which. Of a finished worktree that waits, the
//! build folders are cleared, only the parts a build made ([`leftovers`]).
//!
//! Every worktree is looked at again right before it goes. Nothing is deleted
//! then: its folder is held, whole, for some days ([`hold`]), and Bring back
//! puts it back.
//!
//! An agent can't remove anything here. Its tool only notes that it's done
//! with a worktree, which the list shows.

mod around;
pub(crate) mod hold;
mod leftovers;
mod look;
mod rows;
#[cfg(test)]
mod tests;

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use maxhq_core::git::{find_checkout, main_checkout};
use maxhq_os::disk;
use maxhq_protocol::clean_up::{
    CleanUpCall, CleanUpDoing, CleanUpList, CleanUpMode, CleanUpPick, CleanUpReason,
    CleanUpSettings, CleanUpStanding, CleanUpStayed, CleanUpWork, CleanedUp, MergedBranch,
    MergedBranches, CLEAN_UP_BY_ITSELF, MAX_CLEAN_UP_PICKS,
};
use maxhq_protocol::ids::{AgentId, DeviceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{DeviceSettings, WorkspaceLocation};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_transfer::{folder_bytes, human};
use tokio::sync::OwnedMutexGuard;
use tracing::{info, warn};

use self::around::{plain, Around, Checked, Lister};
use self::hold::Removal;
use self::look::{Found, Listed, Said};
use self::rows::{Rows, Size, Tally};
use crate::db::Db;
use crate::hub::Hub;
use crate::notices::{self, Raised};
use crate::worktrees::{blocking, ours, there, within};

/// When the first look is after a start, and how often then. Nothing goes
/// before it's days old, so there's no hurry.
const FIRST: Duration = Duration::from_secs(15 * 60);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// How long a list stays fresh for someone who opens it.
const FRESH: Duration = Duration::from_secs(10 * 60);

/// How long after a notice the next may come, and the next when the disk
/// runs low.
const NOTICE_EVERY: u64 = 7 * 24 * 60 * 60 * 1_000;
const LOW_EVERY: u64 = 24 * 60 * 60 * 1_000;

const GB: u64 = 1_000_000_000;

/// The disk runs low below this much.
const LOW: u64 = 20 * GB;

const ELSEWHERE: &str = "Those worktrees are on another device.";
const BUSY: &str = "MaxHQ is still working on the clean-up. Try again once it's done.";
const NOT_SEEN: &str = "The list changed since you saw it. Look at it again first.";
const NOT_READ: &str = "MaxHQ couldn't read what it knows about your worktrees.";

static INSTALLED: OnceLock<CleanUp> = OnceLock::new();

/// Makes `clean_up` the one requests and the agents' tool reach.
pub fn install(clean_up: CleanUp) {
    let _ = INSTALLED.set(clean_up);
}

/// Answers a client's request.
pub async fn answer(device: DeviceId, call: CleanUpCall) -> ActionOutcome {
    match INSTALLED.get() {
        Some(clean_up) => clean_up.answer(device, call).await,
        None => refused("This device doesn't clean up."),
    }
}

/// Notes that an agent working in `folder` is done with the worktrees at
/// `paths`, and gives what it reads.
pub async fn done_with(folder: PathBuf, paths: Vec<String>) -> Result<String, String> {
    let clean_up = INSTALLED
        .get()
        .ok_or("This device doesn't clean up.")?
        .clone();
    blocking(move || clean_up.note_done(&folder, &paths)).await?
}

fn refused(reason: &str) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: reason.to_owned(),
    }
}

/// The device's clean-up. Clones share it.
#[derive(Clone)]
pub struct CleanUp {
    inner: Arc<Inner>,
}

struct Inner {
    hub: Hub,
    rows: Rows,
    /// Lists the processes that run.
    processes: Lister,
    /// Held by the one piece of work that runs.
    turn: Arc<tokio::sync::Mutex<()>>,
    seen: Mutex<Seen>,
    /// Whether anything may go by itself: [`CLEAN_UP_BY_ITSELF`], and always
    /// in the tests of what does.
    by_itself: bool,
    /// Since when `maxd`'s running time isn't counted yet.
    counted: Mutex<Instant>,
}

/// What the last look found.
#[derive(Default)]
struct Seen {
    looked_at: Option<Timestamp>,
    working: Option<CleanUpWork>,
    found: Vec<Found>,
    branches: Vec<MergedBranches>,
    stayed: Vec<CleanUpStayed>,
}

/// The turn to work. The list stops saying that something works once it
/// goes, also when the work stopped halfway.
struct Turn {
    clean_up: CleanUp,
    _held: OwnedMutexGuard<()>,
}

impl Turn {
    fn of(clean_up: CleanUp, held: OwnedMutexGuard<()>) -> Self {
        Self {
            clean_up,
            _held: held,
        }
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        self.clean_up.working(None);
    }
}

/// Work that goes on after the answer.
enum Work {
    Look,
    /// What may go by itself, right after you confirmed the list.
    ByItself,
    Remove(Vec<CleanUpPick>),
    ClearBuilds(Vec<PathBuf>),
    /// Held worktrees, for good.
    DeleteNow(Vec<String>),
    DeleteBranches(PathBuf, Vec<MergedBranch>),
}

impl CleanUp {
    /// The clean-up of the device `hub` is for. It does nothing until
    /// [`CleanUp::watch`] runs or a request comes.
    pub fn new(hub: Hub, db: Db) -> Self {
        Self::listing(hub, db, around::processes)
    }

    /// The same, with `processes` listing what runs.
    fn listing(hub: Hub, db: Db, processes: Lister) -> Self {
        Self {
            inner: Arc::new(Inner {
                hub,
                rows: Rows(db),
                processes,
                turn: Arc::default(),
                seen: Mutex::default(),
                by_itself: CLEAN_UP_BY_ITSELF || cfg!(test),
                counted: Mutex::new(Instant::now()),
            }),
        }
    }

    /// Looks now and then, and removes what may go by itself.
    pub async fn watch(self) {
        let turn = self.next_turn().await;
        hold::go_on(&self.inner.rows.0).await;
        drop(turn);
        tokio::time::sleep(FIRST).await;
        loop {
            if self.settings().mode != CleanUpMode::Off {
                let _turn = self.next_turn().await;
                self.let_go_old().await;
                self.look().await;
                // Before anything goes, so its note says how large it was.
                self.measure().await;
                self.by_itself().await;
                self.tell();
            }
            tokio::time::sleep(EVERY).await;
        }
    }

    /// Deletes for good what has been held for as long as the settings say.
    /// Until they're there nothing goes, since they may say longer.
    async fn let_go_old(&self) {
        let days = || {
            let settings = self.device_settings()?.clean_up;
            // Turning it off stops this too.
            (settings.mode != CleanUpMode::Off).then_some(settings.hold_days)
        };
        let Some(held) = days() else { return };
        for id in hold::due(&self.inner.rows.0, held, self.ran()).await {
            // You can change it while they go.
            if days() != Some(held) {
                return;
            }
            if let Err(reason) = self.let_go(&id).await {
                info!(reason, id, "a held worktree stays longer");
            }
        }
    }

    /// How long `maxd` has run in all, in milliseconds. A clock can be days
    /// off, and this only goes on.
    fn ran(&self) -> u64 {
        let mut since = (self.inner.counted.lock()).unwrap_or_else(PoisonError::into_inner);
        let mut state = self.inner.rows.state();
        let more = u64::try_from(since.elapsed().as_millis()).unwrap_or(0);
        state.ran = state.ran.saturating_add(more);
        let ran = state.ran;
        match self.inner.rows.set_state(state) {
            Ok(()) => *since = Instant::now(),
            Err(err) => warn!(%err, "couldn't note how long maxd ran"),
        }
        ran
    }

    /// Deletes one held worktree for good, unless something works in it.
    async fn let_go(&self, id: &str) -> Result<(), String> {
        let db = &self.inner.rows.0;
        if let Some(folder) = hold::folder_of(db, id) {
            let clean_up = self.clone();
            let uses = blocking(move || clean_up.around().uses(&plain(folder))).await?;
            if !uses.is_empty() {
                return Err("Something may be working in it.".to_owned());
            }
        }
        hold::let_go(db, id).await
    }

    async fn answer(&self, device: DeviceId, call: CleanUpCall) -> ActionOutcome {
        if device != self.inner.hub.device().id {
            return refused(ELSEWHERE);
        }
        let work = match call {
            CleanUpCall::List => {
                let fresh = (self.seen().looked_at)
                    .is_some_and(|at| since(at) < FRESH.as_millis().try_into().unwrap_or(u64::MAX));
                // A list that's being worked on is as fresh as it gets.
                if !fresh
                    && self.settings().mode != CleanUpMode::Off
                    && let Ok(turn) = self.turn()
                {
                    self.run(turn, Work::Look);
                }
                return self.listed().await;
            }
            CleanUpCall::LookAgain => Work::Look,
            CleanUpCall::Confirm { looked_at } => {
                // The turn comes first, so a yes that's refused is never
                // one that was kept.
                let turn = match self.turn() {
                    Ok(turn) => turn,
                    Err(reason) => return refused(reason),
                };
                if self.seen().looked_at != Some(looked_at) {
                    return refused(NOT_SEEN);
                }
                // A yes isn't kept for a version in which it means something.
                if !self.inner.by_itself {
                    return refused("This device only suggests.");
                }
                let mut state = self.inner.rows.state();
                state.confirmed_at = Some(Timestamp::now());
                if let Err(err) = self.inner.rows.set_state(state) {
                    warn!(%err, "couldn't keep that the clean-up's list was confirmed");
                    return refused("MaxHQ couldn't keep that. Try again.");
                }
                self.run(turn, Work::ByItself);
                return self.listed().await;
            }
            CleanUpCall::Keep { path, keep } => {
                let path = PathBuf::from(path);
                if let Err(err) = self.inner.rows.keep(&path, keep, Timestamp::now()) {
                    warn!(%err, "couldn't keep what to leave alone");
                    return refused("MaxHQ couldn't keep that. Try again.");
                }
                self.show_kept();
                return self.listed().await;
            }
            CleanUpCall::BringBack { id, beside } => {
                match self.bring_back(&id, beside).await {
                    Err(reason) => return refused(&reason),
                    Ok(None) => self.seen().stayed.clear(),
                    Ok(Some(said)) => self.seen().stayed = vec![said],
                }
                // It's a worktree again, which the list doesn't have yet.
                if let Ok(turn) = self.turn() {
                    self.run(turn, Work::Look);
                }
                return self.listed().await;
            }
            CleanUpCall::Remove { worktrees } => Work::Remove(worktrees),
            CleanUpCall::DeleteNow { ids } => Work::DeleteNow(ids),
            CleanUpCall::ClearBuilds { paths } => {
                Work::ClearBuilds(paths.into_iter().map(PathBuf::from).collect())
            }
            CleanUpCall::DeleteBranches { repo, branches } => {
                Work::DeleteBranches(repo.into(), branches)
            }
        };
        let picked = match &work {
            Work::Look | Work::ByItself => 0,
            Work::Remove(picks) => picks.len(),
            Work::ClearBuilds(paths) => paths.len(),
            Work::DeleteNow(ids) => ids.len(),
            Work::DeleteBranches(_, branches) => branches.len(),
        };
        if picked > MAX_CLEAN_UP_PICKS {
            return refused("That's too many at once.");
        }
        match self.turn() {
            Ok(turn) => {
                self.run(turn, work);
                self.listed().await
            }
            Err(reason) => refused(reason),
        }
    }

    /// The turn to work, once nothing else does.
    async fn next_turn(&self) -> Turn {
        let held = self.inner.turn.clone().lock_owned().await;
        Turn::of(self.clone(), held)
    }

    /// The turn to work, unless something works already.
    fn turn(&self) -> Result<Turn, &'static str> {
        let held = self.inner.turn.clone().try_lock_owned().map_err(|_| BUSY)?;
        Ok(Turn::of(self.clone(), held))
    }

    /// Does `work` off the caller, for as long as it holds the turn.
    fn run(&self, turn: Turn, work: Work) {
        let (what, total) = match &work {
            Work::Look => (CleanUpDoing::Looking, 0),
            Work::ByItself => (CleanUpDoing::Removing, 0),
            Work::Remove(picks) => (CleanUpDoing::Removing, picks.len()),
            Work::ClearBuilds(paths) => (CleanUpDoing::Removing, paths.len()),
            Work::DeleteNow(ids) => (CleanUpDoing::Removing, ids.len()),
            Work::DeleteBranches(_, branches) => (CleanUpDoing::Removing, branches.len()),
        };
        self.working(Some((what, 0, total)));
        let clean_up = self.clone();
        tokio::spawn(async move {
            match work {
                Work::Look => {
                    clean_up.look().await;
                    clean_up.measure().await;
                }
                Work::ByItself => clean_up.by_itself().await,
                Work::Remove(picks) => clean_up.remove_picked(picks).await,
                Work::ClearBuilds(paths) => {
                    clean_up.clear_builds(paths).await;
                }
                Work::DeleteNow(ids) => clean_up.delete_now(ids).await,
                Work::DeleteBranches(repo, branches) => {
                    clean_up.delete_branches(&repo, branches).await;
                }
            }
            drop(turn);
        });
    }

    fn seen(&self) -> MutexGuard<'_, Seen> {
        self.inner
            .seen
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// Shows how far the work is, or that none runs.
    fn working(&self, how: Option<(CleanUpDoing, usize, usize)>) {
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        self.seen().working = how.map(|(what, done, total)| CleanUpWork {
            what,
            done: count(done),
            total: count(total),
        });
    }

    fn device_settings(&self) -> Option<DeviceSettings> {
        let key = EntityKey::DeviceSettings(self.inner.hub.device().id);
        let Some(Entity::DeviceSettings(settings)) = self.inner.hub.get(&key) else {
            return None;
        };
        let mut settings = settings.clamped();
        if !self.inner.by_itself && settings.clean_up.mode == CleanUpMode::Automatic {
            settings.clean_up.mode = CleanUpMode::Suggest;
        }
        Some(settings)
    }

    /// How much to do. Until the settings are there nothing goes by itself,
    /// since they may say so.
    fn settings(&self) -> CleanUpSettings {
        self.device_settings().map_or(
            CleanUpSettings {
                mode: CleanUpMode::Suggest,
                ..CleanUpSettings::default()
            },
            |settings| settings.clean_up,
        )
    }

    /// The list as it stands.
    async fn listed(&self) -> ActionOutcome {
        let rows = self.inner.rows.clone();
        let read = blocking(move || {
            let free = maxhq_os::home::home_dir().and_then(|home| disk::free_space(&home).ok());
            (rows.state(), rows.removed(Timestamp::now()), free)
        });
        let (state, removed, free) = match read.await {
            Ok((state, Ok(removed), free)) => (state, removed, free),
            Ok((_, Err(err), _)) => {
                warn!(%err, "couldn't read what was cleaned up");
                return refused(NOT_READ);
            }
            Err(reason) => return refused(&reason),
        };
        let seen = self.seen();
        ActionOutcome::CleanUp {
            list: Box::new(CleanUpList {
                looked_at: seen.looked_at,
                working: seen.working.clone(),
                confirmed: state.confirmed_at.is_some(),
                free,
                worktrees: seen.found.iter().map(|found| found.row.clone()).collect(),
                branches: seen.branches.clone(),
                removed,
                stayed: seen.stayed.clone(),
            }),
        }
    }

    /// What you and agents said, and the settings. An error reads as
    /// nothing being known, so no look goes by half of it.
    fn said(&self) -> Result<Said, String> {
        let read = |rows: rusqlite::Result<HashSet<PathBuf>>| {
            rows.map_err(|err| {
                warn!(%err, "couldn't read what to leave alone");
                NOT_READ.to_owned()
            })
        };
        Ok(Said {
            kept: read(self.inner.rows.kept())?,
            done: read(self.inner.rows.done())?,
            settings: self.settings(),
        })
    }

    /// The main folders of the repositories you use here.
    fn repos(&self) -> Vec<PathBuf> {
        let folders = self.inner.hub.pick(|entity| match entity {
            Entity::Workspace(workspace) => match &workspace.location {
                WorkspaceLocation::Folder { path } if workspace.clone.is_none() => {
                    Some(PathBuf::from(path))
                }
                _ => None,
            },
            _ => None,
        });
        let repos: BTreeSet<PathBuf> = (folders.iter())
            .filter_map(|folder| {
                let root = find_checkout(folder)?.root;
                Some(plain(main_checkout(&root).unwrap_or(root)))
            })
            .collect();
        repos.into_iter().collect()
    }

    /// Every worktree of `repos` that isn't held, and their folders. Those
    /// are an error when a repository couldn't be listed, since one of its may
    /// be inside another's.
    fn every(&self, repos: &[PathBuf]) -> (Vec<Listed>, Checked<Vec<PathBuf>>) {
        let held = self.inner.rows.0.holding().map(plain);
        let is_held = |one: &Listed| held.as_ref().is_some_and(|held| one.path.starts_with(held));
        let mut all = Vec::new();
        let mut missed = None;
        for repo in repos {
            match look::listed(repo) {
                Ok(listed) => all.extend(listed.into_iter().filter(|one| !is_held(one))),
                Err(reason) => {
                    info!(repo = %repo.display(), reason, "couldn't list its worktrees");
                    missed = Some(format!(
                        "the worktrees of {} couldn't be listed, and one may be in here",
                        repo.display()
                    ));
                }
            }
        }
        let paths = all.iter().map(|one: &Listed| one.path.clone()).collect();
        (all, missed.map_or(Ok(paths), Err))
    }

    fn around(&self) -> Around {
        let worktrees = self.device_settings().map(|settings| settings.worktrees);
        Around::read(
            &self.inner.hub,
            &self.inner.rows.0,
            self.inner.processes,
            &worktrees.unwrap_or_default().folder,
        )
    }

    /// Looks at every worktree, one at a time, and shows what it found.
    async fn look(&self) {
        self.working(Some((CleanUpDoing::Looking, 0, 0)));
        let clean_up = self.clone();
        let started = blocking(move || {
            let said = clean_up.said()?;
            let repos = clean_up.repos();
            let (all, paths) = clean_up.every(&repos);
            Ok::<_, String>((said, repos, all, paths, clean_up.around()))
        });
        let (said, repos, all, paths, around) = match started.await.and_then(|started| started) {
            Ok(started) => started,
            Err(reason) => {
                warn!(reason, "couldn't look for finished work");
                return;
            }
        };
        let idle = said.settings.after_days;
        let (said, paths, around) = (Arc::new(said), Arc::new(paths), Arc::new(around));
        let mut found = Vec::new();
        for (at, one) in all.iter().enumerate() {
            self.working(Some((CleanUpDoing::Looking, at, all.len())));
            let (one, paths) = (one.clone(), paths.clone());
            let (said, around) = (said.clone(), around.clone());
            let looked =
                blocking(move || look::look(&one, &paths, &around, &said, Timestamp::now()));
            match looked.await {
                Ok(one) => found.push(self.sized(one)),
                Err(err) => warn!(err, "a look at a worktree stopped"),
            }
        }
        let mut branches = Vec::new();
        for repo in repos {
            let at = repo.clone();
            let merged = blocking(move || look::merged_branches(&at, idle, Timestamp::now()));
            match merged.await.and_then(|merged| merged) {
                Ok(merged) if !merged.is_empty() => branches.push(MergedBranches {
                    repo: repo.display().to_string(),
                    branches: merged,
                }),
                Ok(_) => {}
                Err(reason) => info!(repo = %repo.display(), reason, "couldn't list its branches"),
            }
        }
        let mut seen = self.seen();
        seen.looked_at = Some(Timestamp::now());
        seen.found = found;
        seen.branches = branches;
    }

    /// Fills in how large a worktree was found to be, unless it changed
    /// since.
    fn sized(&self, mut found: Found) -> Found {
        let size = self.inner.rows.size(Path::new(&found.row.path));
        if let Some(size) = size.filter(|size| size.changed_at == found.row.changed_at) {
            found.row.bytes = Some(size.bytes);
            found.row.build_bytes = Some(size.build_bytes);
        }
        found
    }

    /// Measures the worktrees that nothing uses and that changed since they
    /// were measured last. Reading a big one takes a while, so each is read
    /// once.
    async fn measure(&self) {
        let wanted: Vec<Found> = (self.seen().found.iter())
            .filter(|one| one.row.standing != CleanUpStanding::InUse && one.row.bytes.is_none())
            .cloned()
            .collect();
        for (at, one) in wanted.iter().enumerate() {
            self.working(Some((CleanUpDoing::Measuring, at, wanted.len())));
            let (path, builds) = (PathBuf::from(&one.row.path), one.builds.clone());
            let changed_at = one.row.changed_at;
            let measured = blocking(move || {
                let size = Size {
                    changed_at,
                    bytes: folder_bytes(&path).ok()?,
                    build_bytes: builds
                        .iter()
                        .filter_map(|part| folder_bytes(part).ok())
                        .sum(),
                };
                Some((path, size))
            });
            let Ok(Some((path, size))) = measured.await else {
                continue;
            };
            self.inner.rows.measured(&path, size);
            let mut seen = self.seen();
            if let Some(row) = row_of(&mut seen, &path) {
                row.row.bytes = Some(size.bytes);
                row.row.build_bytes = Some(size.build_bytes);
            }
        }
    }

    /// Marks what you said to leave alone in the list that's there.
    fn show_kept(&self) {
        let Ok(kept) = self.inner.rows.kept() else {
            return;
        };
        for one in &mut self.seen().found {
            let row = &mut one.row;
            row.kept = [&row.path, &row.repo]
                .iter()
                .any(|path| kept.contains(Path::new(path)));
            row.clear_builds &= !row.kept;
        }
    }

    /// Looks at one worktree again, right before something happens to it.
    async fn again(&self, path: &Path) -> Result<Found, String> {
        let (clean_up, path) = (self.clone(), path.to_owned());
        blocking(move || {
            let said = clean_up.said()?;
            // Only what the last look showed, so a request can't name any
            // folder it likes.
            let repo = (clean_up.seen().found.iter())
                .find(|one| Path::new(&one.row.path) == path)
                .map(|one| PathBuf::from(&one.row.repo))
                .ok_or("It isn't on the list any more.")?;
            let (all, paths) = clean_up.every(&clean_up.repos());
            let one = (all.iter())
                .find(|one: &&Listed| one.path == path && one.repo == repo)
                .cloned()
                .ok_or("It isn't a worktree of that repository any more.")?;
            let around = clean_up.around();
            Ok(look::look(&one, &paths, &around, &said, Timestamp::now()))
        })
        .await?
    }

    /// Removes the worktrees you picked, and keeps why others stayed.
    async fn remove_picked(&self, picks: Vec<CleanUpPick>) {
        let total = picks.len();
        let mut stayed = Vec::new();
        for (at, pick) in picks.into_iter().enumerate() {
            self.working(Some((CleanUpDoing::Removing, at, total)));
            if let Err(reason) = self.remove(&pick, false).await {
                info!(path = pick.path, reason, "a worktree stays");
                stayed.push(CleanUpStayed {
                    name: pick.path,
                    reason,
                });
            }
        }
        self.seen().stayed = stayed;
    }

    /// Removes one worktree if it still stands as you saw it, or if it's
    /// certain when it goes by itself. Gives the bytes it took.
    async fn remove(&self, pick: &CleanUpPick, by_itself: bool) -> Result<Option<u64>, String> {
        let path = PathBuf::from(&pick.path);
        let found = self.again(&path).await?;
        let row = &found.row;
        if row.commit != pick.commit {
            return Err("It has moved to another commit since.".to_owned());
        }
        if row.kept {
            return Err("You said to leave it alone.".to_owned());
        }
        match row.standing {
            CleanUpStanding::Certain => {}
            CleanUpStanding::Suggested if !by_itself => {}
            CleanUpStanding::Suggested => return Err("It waits for you.".to_owned()),
            CleanUpStanding::LookFirst => {
                self.show(found);
                return Err("It isn't finished after all. Look at it again.".to_owned());
            }
            CleanUpStanding::InUse => {
                let why = why_used(&found);
                self.show(found);
                return Err(why);
            }
        }
        if let Some(new) = row.reasons.iter().find(|one| !pick.reasons.contains(one)) {
            info!(path = %path.display(), ?new, "a worktree has a reason to stay nobody saw");
            self.show(found);
            return Err("There's something about it the list didn't say. Look at it again.".into());
        }
        // A settled agent of MaxHQ's own worktree comes back to it at your
        // next message, which takes its record.
        let agents: Vec<AgentId> = (around::agents(&self.inner.hub, &self.inner.rows.0)
            .map_err(sentence)?
            .into_iter())
        .filter(|agent| agent.folder.starts_with(&path))
        .map(|agent| agent.id)
        .collect();
        let comes_back = !agents.is_empty();
        let repo = PathBuf::from(&row.repo);
        let mut record = self.inner.rows.0.worktree(&path);
        if let (Some(record), Some(branch), true) = (&mut record, &row.branch, comes_back) {
            record.branch.clone_from(branch);
            if let Err(err) = self.inner.rows.0.put_worktree(&path, record) {
                warn!(%err, "couldn't note the branch an agent comes back to");
                return Err("MaxHQ couldn't write down that it goes.".to_owned());
            }
        }
        if found.lock_left {
            let unlock = ["worktree".as_ref(), "unlock".as_ref(), path.as_os_str()];
            // One that stays locked is refused below.
            let _ = within(ours(&repo).run(unlock)).await;
        }
        let ask = hold::Ask {
            repo: &repo,
            path: &path,
            bytes: self.sized(found.clone()).row.bytes,
            by_itself,
            half_made: false,
            agents,
        };
        let bytes = hold::hold(&self.inner.rows.0, ask).await?.bytes;
        self.inner.rows.forget(&path, true);
        if !comes_back {
            if let Err(err) = self.inner.rows.0.remove_worktree(&path) {
                warn!(%err, "couldn't forget a worktree that went");
            }
            self.inner.hub.forget_worktree(&path);
        }
        self.seen()
            .found
            .retain(|one| Path::new(&one.row.path) != path);
        Ok(bytes)
    }

    /// Puts a fresh look at one worktree in the list.
    fn show(&self, found: Found) {
        let mut seen = self.seen();
        let path = PathBuf::from(&found.row.path);
        if let Some(row) = row_of(&mut seen, &path) {
            *row = found;
        }
    }

    /// Clears the build folders of these worktrees, and gives how many
    /// there were and how much that freed.
    async fn clear_builds(&self, paths: Vec<PathBuf>) -> Tally {
        let total = paths.len();
        let mut stayed = Vec::new();
        let mut tally = Tally::default();
        for (at, path) in paths.into_iter().enumerate() {
            self.working(Some((CleanUpDoing::Removing, at, total)));
            match self.clear(&path).await {
                Ok(bytes) => {
                    tally.builds += 1;
                    tally.bytes += bytes;
                }
                Err(reason) => stayed.push(CleanUpStayed {
                    name: path.display().to_string(),
                    reason,
                }),
            }
        }
        self.seen().stayed = stayed;
        tally
    }

    /// Clears one worktree's build folders, unless something uses it, and
    /// gives the bytes they took.
    async fn clear(&self, path: &Path) -> Result<u64, String> {
        let found = self.again(path).await?;
        if found.row.standing == CleanUpStanding::InUse {
            let why = why_used(&found);
            self.show(found);
            return Err(why);
        }
        if found.row.kept {
            return Err("You said to leave it alone.".to_owned());
        }
        let (top, builds) = (path.to_owned(), found.builds.clone());
        let cleared = blocking(move || leftovers::clear(&top, &builds));
        let cleared = cleared.await?;
        self.inner.rows.forget(path, false);
        if let Ok(found) = self.again(path).await {
            self.show(found);
        }
        let bytes = cleared?;
        info!(path = %path.display(), bytes, "cleared a worktree's build folders");
        Ok(bytes)
    }

    /// Deletes the branches of `repo` that still are where you saw them and
    /// still are merged.
    async fn delete_branches(&self, repo: &Path, picked: Vec<MergedBranch>) {
        let (at, idle) = (repo.to_owned(), self.settings().after_days);
        // Only a repository the last look showed is read at all.
        let known = (self.seen().branches.iter()).any(|one| Path::new(&one.repo) == repo);
        let merged = if known {
            let read = blocking(move || look::merged_branches(&at, idle, Timestamp::now())).await;
            read.and_then(|merged| merged).unwrap_or_default()
        } else {
            Vec::new()
        };
        let total = picked.len();
        let mut stayed = Vec::new();
        let mut gone = HashSet::new();
        for (at, one) in picked.into_iter().enumerate() {
            self.working(Some((CleanUpDoing::Removing, at, total)));
            let result = if merged.contains(&one) {
                self.delete_branch(repo, &one).await
            } else {
                Err("It moved, or something uses it now.".to_owned())
            };
            match result {
                Ok(()) => {
                    gone.insert(one.name);
                }
                Err(reason) => stayed.push(CleanUpStayed {
                    name: one.name,
                    reason,
                }),
            }
        }
        let mut seen = self.seen();
        seen.stayed = stayed;
        for one in (seen.branches.iter_mut()).filter(|one| Path::new(&one.repo) == repo) {
            one.branches.retain(|branch| !gone.contains(&branch.name));
        }
        seen.branches.retain(|one| !one.branches.is_empty());
    }

    async fn delete_branch(&self, repo: &Path, branch: &MergedBranch) -> Result<(), String> {
        let shown = CleanedUp {
            id: uuid::Uuid::now_v7().to_string(),
            at: Timestamp::now(),
            repo: repo.display().to_string(),
            path: None,
            branch: Some(branch.name.clone()),
            commit: branch.commit.clone(),
            bytes: None,
            by_itself: false,
            held: false,
            taken: false,
            stuck: None,
        };
        let gone = Removal {
            shown,
            going: false,
            half_made: false,
            agents: Vec::new(),
            to: None,
            due_at: None,
        };
        if let Err(err) = self.inner.rows.removing(&gone) {
            warn!(%err, "couldn't write a deleted branch down");
            return Err("MaxHQ couldn't write down that it goes.".to_owned());
        }
        // Git takes the name only while it's at that commit.
        let name = format!("refs/heads/{}", branch.name);
        let deleted =
            within(ours(repo).run(["update-ref", "--no-deref", "-d", &name, &branch.commit])).await;
        if deleted.is_err() {
            self.inner.rows.not_removed(&gone.shown.id);
        }
        deleted.map(|_| ()).map_err(sentence)
    }

    /// Deletes these held worktrees for good, and keeps why others stayed.
    async fn delete_now(&self, ids: Vec<String>) {
        let total = ids.len();
        let mut stayed = Vec::new();
        for (at, id) in ids.into_iter().enumerate() {
            self.working(Some((CleanUpDoing::Removing, at, total)));
            let was = self.inner.rows.removal(&id).and_then(|one| one.shown.path);
            if let Err(reason) = self.let_go(&id).await {
                stayed.push(CleanUpStayed {
                    name: was.unwrap_or(id),
                    reason,
                });
            }
        }
        self.seen().stayed = stayed;
    }

    /// Puts a held worktree back where it was, or `beside` that, or makes a
    /// deleted branch again. Gives what to know about it, if anything.
    async fn bring_back(&self, id: &str, beside: bool) -> Result<Option<CleanUpStayed>, String> {
        let _turn = self.turn()?;
        let gone = (self.inner.rows.removal(id))
            .ok_or("MaxHQ has no note of that any more.")?
            .shown;
        if let Some(path) = &gone.path {
            let to = match beside {
                true => free_beside(Path::new(path)).ok_or("There's no free name beside it.")?,
                false => PathBuf::from(path),
            };
            let said = hold::put_back(&self.inner.rows.0, id, &to).await?;
            return Ok(said.map(|reason| CleanUpStayed {
                name: to.display().to_string(),
                reason,
            }));
        }
        let branch = gone.branch.as_deref().unwrap_or_default();
        let name = format!("refs/heads/{branch}");
        // Zeros say that it isn't there now.
        let none = "0".repeat(gone.commit.len());
        let args = ["update-ref", "--no-deref", &name, &gone.commit, &none];
        let repo = PathBuf::from(&gone.repo);
        within(ours(&repo).run(args)).await.map_err(sentence)?;
        self.inner.rows.not_removed(id);
        info!(repo = gone.repo, branch, "brought a branch back");
        Ok(None)
    }

    /// Removes what's certain, and clears the build folders of what's
    /// finished and waits for you, once you confirmed a list.
    async fn by_itself(&self) {
        let may = || {
            self.settings().mode == CleanUpMode::Automatic
                && self.inner.rows.state().confirmed_at.is_some()
        };
        if !may() {
            return;
        }
        let rows: Vec<_> = (self.seen().found.iter())
            .filter(|one| !one.row.kept)
            .map(|one| (one.row.clone(), !one.builds.is_empty()))
            .collect();
        let certain: Vec<_> = (rows.iter())
            .filter(|(row, _)| row.standing == CleanUpStanding::Certain)
            .collect();
        let mut tally = Tally::default();
        for (at, (row, _)) in certain.iter().enumerate() {
            // You can turn it off while it goes.
            if !may() {
                break;
            }
            self.working(Some((CleanUpDoing::Removing, at, certain.len())));
            let pick = CleanUpPick {
                path: row.path.clone(),
                commit: row.commit.clone(),
                reasons: row.reasons.clone(),
            };
            match self.remove(&pick, true).await {
                Ok(bytes) => {
                    tally.worktrees += 1;
                    tally.bytes += bytes.unwrap_or(0);
                }
                Err(reason) => info!(path = row.path, reason, "a finished worktree stays"),
            }
        }
        let builds = rows
            .iter()
            .filter(|(row, builds)| *builds && row.standing == CleanUpStanding::Suggested)
            .map(|(row, _)| PathBuf::from(&row.path))
            .collect();
        let cleared = if may() {
            self.clear_builds(builds).await
        } else {
            Tally::default()
        };
        // Nobody asked for these, so nobody waits to hear what stayed.
        self.seen().stayed.clear();
        let mut state = self.inner.rows.state();
        state.since.worktrees += tally.worktrees;
        state.since.builds += cleared.builds;
        state.since.bytes += tally.bytes + cleared.bytes;
        if let Err(err) = self.inner.rows.set_state(state) {
            warn!(%err, "couldn't keep what was cleaned up");
        }
    }

    /// Puts one notice in the log when there's something worth saying: what
    /// went by itself, at most once a week, or enough to clean up, or a disk
    /// that runs low with something to free.
    fn tell(&self) {
        let now = Timestamp::now();
        let mut state = self.inner.rows.state();
        let settings = self.settings();
        let waits = waiting(self.seen().found.iter());
        let free = maxhq_os::home::home_dir().and_then(|home| disk::free_space(&home).ok());
        let low = free.is_some_and(|free| free < LOW) && waits.bytes >= GB;
        let much = waits.bytes >= u64::from(settings.notice_gb) * GB;
        let last = state
            .told_at
            .map_or(u64::MAX, |at| now.0.saturating_sub(at.0));
        let went = state.since != Tally::default();
        let due = (last >= NOTICE_EVERY && (went || much)) || (last >= LOW_EVERY && low);
        if !due {
            return;
        }
        let days = settings.hold_days;
        let summary = summary(state.since, waits, free.filter(|_| low), days);
        let raised = Raised::clean_up(&self.inner.hub.device().name, summary, now);
        // Noted first, so a log that can't be written to isn't tried at
        // every look.
        state.told_at = Some(now);
        state.since = Tally::default();
        if let Err(err) = self.inner.rows.set_state(state) {
            warn!(%err, "couldn't note a clean-up's notice");
            return;
        }
        if let Err(err) = notices::record(&self.inner.rows.0.lock(), &raised) {
            warn!(%err, "couldn't keep a clean-up's notice");
        }
    }

    /// Notes the worktrees at `paths` an agent in `folder` is done with. It
    /// can name only ones of the repository it works in, and never a main
    /// checkout.
    fn note_done(&self, folder: &Path, paths: &[String]) -> Result<String, String> {
        let repo_of = |folder: &Path| {
            let root = find_checkout(folder)?.root;
            Some(plain(main_checkout(&root).unwrap_or(root)))
        };
        let own = repo_of(folder).ok_or("Your folder isn't in a git repository.")?;
        let mut worktrees = Vec::new();
        for path in paths {
            let named = plain(folder.join(path));
            let root = find_checkout(&named).map(|checkout| plain(checkout.root));
            if root.as_ref() != Some(&named)
                || main_checkout(&named).map(plain) != Some(own.clone())
            {
                return Err(format!(
                    "{path} isn't the top folder of a worktree of the repository you work in."
                ));
            }
            worktrees.push(named);
        }
        for path in &worktrees {
            if let Err(err) = self.inner.rows.done_with(path, Timestamp::now()) {
                warn!(%err, "couldn't note a worktree an agent is done with");
                return Err("MaxHQ couldn't note it.".to_owned());
            }
        }
        Ok(
            "Noted. MaxHQ lists it for the user as done with, and checks that nothing in it \
             would be lost before it goes. Nothing was removed."
                .to_owned(),
        )
    }
}

/// Why a worktree that counts as used stays: what couldn't be checked, or
/// that something uses it.
fn why_used(found: &Found) -> String {
    let unchecked = found.row.reasons.iter().find_map(|reason| match reason {
        CleanUpReason::Unchecked { reason, .. } => Some(reason),
        _ => None,
    });
    unchecked.map_or_else(
        || "Something uses it, or did lately.".to_owned(),
        |reason| format!("MaxHQ couldn't check whether anything uses it: {reason}."),
    )
}

fn since(at: Timestamp) -> u64 {
    Timestamp::now().0.saturating_sub(at.0)
}

fn row_of<'a>(seen: &'a mut Seen, path: &Path) -> Option<&'a mut Found> {
    seen.found
        .iter_mut()
        .find(|one| Path::new(&one.row.path) == path)
}

/// What works in the folder at `path`, or that it couldn't be checked, as a
/// sentence. The one that asks knows of its agents. This blocks.
pub(crate) fn in_use(path: &Path) -> Option<String> {
    let folder = plain(path.to_owned());
    match around::processes(&[]) {
        Ok(processes) => (processes.iter())
            .find(|process| process.uses(&folder))
            .map(|process| format!("{} runs in it.", process.name)),
        Err(reason) => Some(format!(
            "MaxHQ couldn't check whether anything uses it: {reason}."
        )),
    }
}

/// A free name beside `path`, with a number behind it.
fn free_beside(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    (2..100)
        .map(|n| path.with_file_name(format!("{name}-{n}")))
        .find(|path| matches!(there(path), Ok(false)))
}

/// What git or a check said, as a sentence.
fn sentence(reason: impl AsRef<str>) -> String {
    let reason = reason.as_ref().trim_end_matches('.');
    let mut letters = reason.chars();
    match letters.next() {
        Some(first) => format!("{}{}.", first.to_uppercase(), letters.as_str()),
        None => "Git failed.".to_owned(),
    }
}

/// What waits for you: finished worktrees, and the build folders of others.
fn waiting<'a>(found: impl Iterator<Item = &'a Found>) -> Tally {
    let mut tally = Tally::default();
    for one in found.filter(|one| !one.row.kept) {
        match one.row.standing {
            CleanUpStanding::Certain | CleanUpStanding::Suggested => {
                tally.worktrees += 1;
                tally.bytes += one.row.bytes.unwrap_or(0);
            }
            CleanUpStanding::LookFirst if one.row.clear_builds => {
                tally.builds += 1;
                tally.bytes += one.row.build_bytes.unwrap_or(0);
            }
            CleanUpStanding::LookFirst | CleanUpStanding::InUse => {}
        }
    }
    tally
}

/// A notice's words: what went, what waits, and how full the disk is.
fn summary(went: Tally, waits: Tally, low: Option<u64>, days: u16) -> String {
    let count = |n: u32, one: &str, more: &str| match n {
        1 => format!("1 {one}"),
        n => format!("{n} {more}"),
    };
    let what = |tally: Tally| {
        let worktrees = (tally.worktrees > 0)
            .then(|| count(tally.worktrees, "finished worktree", "finished worktrees"));
        let builds = (tally.builds > 0).then(|| {
            let of = count(tally.builds, "worktree", "worktrees");
            format!("the build folders of {of}")
        });
        let parts: Vec<String> = worktrees.into_iter().chain(builds).collect();
        parts.join(" and ")
    };
    let mut said = Vec::new();
    if let Some(free) = low {
        said.push(format!("Only {} of the disk is free.", human(free)));
    }
    if went != Tally::default() {
        said.push(format!(
            "Removed {}, about {}.",
            what(went),
            human(went.bytes)
        ));
        if went.worktrees > 0 {
            said.push(format!(
                "You can bring a worktree back for {}, and its disk space is free after that.",
                count(days.into(), "day", "days")
            ));
        }
    }
    if waits != Tally::default() {
        said.push(format!(
            "You can remove {}, about {}.",
            what(waits),
            human(waits.bytes)
        ));
    }
    said.join(" ")
}
