// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Copies of a checkout's files, saved before and after each turn of an
//! agent, so a conversation that's taken back can take its files back too.
//!
//! Each repository has a store of its own in `maxd`'s data folder, private
//! to you and shared by its worktrees. `crate::checkout` says what's in a
//! checkout and reads it, and a save puts what's new in the store. The
//! database keeps which saves belong to which turn ([`TurnSaves`]), and a
//! store keeps only what those rows name.
//!
//! A save is a folder of two things: the files, and the list of what was
//! left out with why. Its ID is the SHA-256 of that folder, which names
//! everything in it by SHA-256, so the ID in the database stands for every
//! byte. An agent's shell can write to a store, so what comes out is
//! checked against its ID and nothing is believed on sight.
//!
//! Saves of one checkout run one at a time, and those asked for while one
//! runs share the next one. Saves of other checkouts run beside them, a few
//! at once, and tidying a store waits for the saves in it.

mod back;
mod compare;
#[cfg(test)]
pub(crate) mod hook;
mod keep;
mod known;
mod object;
mod refuse;
mod rows;
mod store;
mod take;
#[cfg(test)]
mod tests;
mod whose;
mod write;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError, RwLock, Weak};
use std::time::{Duration, Instant};

use maxhq_protocol::ids::ClientId;
use maxhq_protocol::saves::SavedFilesSettings;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use tokio::sync::{oneshot, Semaphore};
use tracing::warn;

use crate::changes::{git::Git, waits_for_yes};
use crate::checkout::Head;
use crate::db::Db;
use crate::hub::Hub;

pub(crate) use crate::changes::READ_WITHIN;
pub(crate) use back::{
    Aim, EditPlace, FileStep, Halt, Holds, Journal, PutBack, Ready, Stage, Stop, Went,
};
#[allow(unused_imports)] // The settings and tests read these.
pub(crate) use compare::{Differs, SavedFile, Side, Unreadable};
pub(crate) use object::Id;
pub(crate) use refuse::may_change;
pub(crate) use rows::{FilesRow, TurnSaves};
pub(crate) use whose::{Past, Whose};
pub(crate) use write::{mend_yours, put};

/// The folder in the data folder that holds the stores.
pub(crate) const DIR: &str = "saves";

/// The most saves that run at once, so a device full of agents still works
/// for you.
const AT_ONCE: usize = 4;

/// How long one save may take. Only a large checkout's first comes near it.
const LONGEST: Duration = Duration::from_secs(20 * 60);

/// How much of the disk saves leave free. Below it there's no new save, and
/// the ones there stay as they are.
const LEAVE_FREE: u64 = 1024 * 1024 * 1024;

/// How long a checkout isn't tried again once it proved too large, or a
/// save of it took longer than [`SLOW`] and failed.
const REST: Duration = Duration::from_secs(60 * 60);
const SLOW: Duration = Duration::from_secs(30);

/// When old saves are first looked for after a start, and how often then.
const TIDY_FIRST: Duration = Duration::from_secs(10 * 60);
const TIDY_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// How much a device saves, from its settings.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) struct Limits {
    /// The most files a checkout may have.
    pub(crate) files: usize,
    /// The most bytes all stores together take.
    pub(crate) bytes: u64,
}

/// One save of a checkout's files.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Save {
    /// The store that has it.
    pub(crate) store: String,
    /// What it holds.
    pub(crate) id: Id,
    /// The checkout's top folder.
    pub(crate) root: String,
    /// The branch and commit it was on.
    pub(crate) head: Head,
    /// When it began to look. A change after this may not be in it.
    pub(crate) from: Timestamp,
    /// When it was done. A change after this isn't in it.
    pub(crate) to: Timestamp,
    /// While a clone of this is around, tidying keeps the save, whether or
    /// not the database names it yet.
    #[serde(skip)]
    hold: Arc<()>,
}

/// Why a checkout's files weren't saved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "why", rename_all = "snake_case")]
pub(crate) enum NotSaved {
    /// The folder isn't in a checkout.
    NoCheckout,
    /// The repository's git settings wait for your yes, which reading its
    /// changes asks for.
    NeedsYes,
    /// The checkout has more files than the device saves.
    TooMany {
        /// How many it has, when they could be counted.
        files: Option<usize>,
    },
    /// Its files alone take more than the device may keep.
    NoRoom,
    /// The disk is almost full.
    DiskFull,
    /// Everything saved was deleted meanwhile, or `maxd` is stopping.
    Stopped,
    /// Something went wrong.
    Failed {
        /// What.
        reason: String,
    },
}

impl NotSaved {
    fn failed(reason: impl ToString) -> Self {
        Self::Failed {
            reason: reason.to_string(),
        }
    }
}

/// A folder to save, and how much of it.
type Wanted = (PathBuf, Limits);

/// Where the result of a save goes.
type Waiting = oneshot::Sender<Result<Save, NotSaved>>;

/// The saves on this device. A clone is another handle to them.
#[derive(Clone)]
pub(crate) struct Saves(Arc<Inner>);

struct Inner {
    dir: PathBuf,
    db: Db,
    /// Each store's lock. A save holds it with others, and tidying alone.
    stores: Mutex<HashMap<String, Arc<RwLock<()>>>>,
    /// Each checkout's lock, which its saves take in turn.
    checkouts: Mutex<HashMap<PathBuf, Arc<Turn>>>,
    /// Who waits for the next save of each folder.
    wanted: Mutex<HashMap<Wanted, Vec<Waiting>>>,
    /// The saves handed out, whose [`Save::hold`] says whether anyone still
    /// has them.
    handed: Mutex<Vec<(String, Id, Weak<()>)>>,
    /// The stores with leftovers of a save that was cut short.
    leftovers: Mutex<HashSet<String>>,
    /// Held by whoever drops what nothing names.
    sweeping: Mutex<()>,
    /// The folders whose saves can't work for now, with why and until when.
    resting: Mutex<HashMap<Wanted, (NotSaved, Instant)>>,
    /// Goes up when everything saved is deleted, which ends the saves that
    /// run.
    deleted: AtomicU64,
    /// Set while the saves take more than they may and can't be made smaller,
    /// as on a full disk, so no more are taken.
    over: AtomicBool,
    /// How much of the disk saves leave free, in bytes.
    leave_free: AtomicU64,
    room: Semaphore,
    /// What a test does as a file changes.
    #[cfg(test)]
    hook: Mutex<hook::Hook>,
}

/// A checkout's lock. Unlike a mutex's guard, what holds it can move between
/// threads, as files that go back with a conversation need.
#[derive(Default)]
struct Turn {
    taken: Mutex<bool>,
    free: Condvar,
}

/// The only one at work on a checkout's files, until this is dropped.
pub(crate) struct Alone(Arc<Turn>);

impl Drop for Alone {
    fn drop(&mut self) {
        *lock(&self.0.taken) = false;
        self.0.free.notify_one();
    }
}

impl Saves {
    /// The saves kept in `dir`, which is made with the first one.
    pub(crate) fn new(dir: PathBuf, db: Db) -> Self {
        Self(Arc::new(Inner {
            dir,
            db,
            stores: Mutex::default(),
            checkouts: Mutex::default(),
            wanted: Mutex::default(),
            handed: Mutex::default(),
            leftovers: Mutex::default(),
            sweeping: Mutex::default(),
            resting: Mutex::default(),
            deleted: AtomicU64::new(0),
            over: AtomicBool::new(false),
            leave_free: AtomicU64::new(LEAVE_FREE),
            room: Semaphore::new(AT_ONCE),
            #[cfg(test)]
            hook: Mutex::default(),
        }))
    }

    /// Saves the files of the checkout around `cwd` as they are from now on.
    /// Asked for while a save of the same folder runs, it shares the next
    /// one with everyone else who asked.
    ///
    /// The save goes on when the caller stops waiting for it.
    pub(crate) fn save(
        &self,
        cwd: &Path,
        limits: Limits,
    ) -> impl Future<Output = Result<Save, NotSaved>> + Send + 'static {
        let (done, saved) = oneshot::channel();
        let key = (cwd.to_owned(), limits);
        let first = {
            let mut wanted = lock(&self.0.wanted);
            let first = !wanted.contains_key(&key);
            wanted.entry(key.clone()).or_default().push(done);
            first
        };
        // One task saves a folder until nobody wants another save of it.
        if first {
            let saves = self.clone();
            tokio::spawn(async move { saves.serve(key).await });
        }
        async move { saved.await.unwrap_or(Err(NotSaved::Stopped)) }
    }

    /// Saves a folder until nobody wants another save of it.
    async fn serve(&self, key: Wanted) {
        loop {
            let Ok(room) = self.0.room.acquire().await else {
                return;
            };
            // Whoever asked until now gets this save, since it looks at the
            // files after they asked.
            let waiting = {
                let mut wanted = lock(&self.0.wanted);
                let waiting = wanted.get_mut(&key).map(std::mem::take).unwrap_or_default();
                if waiting.is_empty() {
                    wanted.remove(&key);
                    return;
                }
                waiting
            };
            let saves = self.clone();
            let folder = key.clone();
            let saved = blocking(move || saves.try_take(&folder))
                .await
                .unwrap_or_else(|reason| Err(NotSaved::Failed { reason }));
            if let Err(NotSaved::Failed { reason }) = &saved {
                warn!(%reason, cwd = %key.0.display(), "couldn't save the checkout's files");
            }
            for done in waiting {
                let _ = done.send(saved.clone());
            }
            // Kept any longer, it would keep the save from going with its
            // agent.
            drop(saved);
            drop(room);
            let saves = self.clone();
            let most = key.1.bytes;
            let _ = blocking(move || saves.fit(most)).await;
        }
    }

    /// Takes a save, unless the last try says it's no use yet.
    fn try_take(&self, key: &Wanted) -> Result<Save, NotSaved> {
        let now = Instant::now();
        {
            let mut resting = lock(&self.0.resting);
            resting.retain(|_, (_, until)| *until > now);
            if let Some((why, _)) = resting.get(key) {
                return Err(why.clone());
            }
        }
        let saved = self.take(&key.0, key.1);
        let rests = match &saved {
            Err(NotSaved::TooMany { .. } | NotSaved::NoRoom) => true,
            Err(NotSaved::Failed { .. }) => now.elapsed() > SLOW,
            _ => false,
        };
        if let Err(why) = &saved
            && rests
        {
            let until = Instant::now() + REST;
            lock(&self.0.resting).insert(key.clone(), (why.clone(), until));
        }
        saved
    }

    /// Lets every checkout be tried again, as after the settings changed.
    pub(crate) fn try_again(&self) {
        lock(&self.0.resting).clear();
    }

    /// Lets go of old saves now and then, as the device's settings in `hub`
    /// say, for as long as `maxd` runs.
    pub(crate) async fn watch(self, hub: Hub) {
        tokio::time::sleep(TIDY_FIRST).await;
        loop {
            let settings = match hub.get(&EntityKey::DeviceSettings(hub.device().id)) {
                Some(Entity::DeviceSettings(settings)) => settings.saved_files,
                _ => SavedFilesSettings::default(),
            };
            let saves = self.clone();
            let _ = blocking(move || saves.keep_to(&settings, Timestamp::now())).await;
            tokio::time::sleep(TIDY_EVERY).await;
        }
    }

    /// Lets go of what `settings` no longer keep as of `now`. This blocks.
    pub(crate) fn keep_to(&self, settings: &SavedFilesSettings, now: Timestamp) {
        let settings = settings.in_range();
        self.tidy(now, settings.keep_days.into(), most_bytes(&settings));
    }

    /// Notes that `by` agreed to the git settings `token` stands for, in the
    /// repository of the checkout around `cwd`. A token for any others than
    /// it has now counts for nothing. This blocks.
    pub(crate) fn agree(&self, cwd: &Path, token: &str, by: ClientId) {
        let Some(key) = trust_key(cwd) else { return };
        if self.agreed(&key, token) {
            return;
        }
        let git = Git::new(cwd, None, Instant::now() + READ_WITHIN);
        if !matches!(waits_for_yes(&git), Ok(Some(now)) if now == token) {
            return;
        }
        if let Err(err) = self
            .0
            .db
            .trust_folder(&key, token, Timestamp::now(), by, &[])
        {
            warn!(%err, "couldn't store that you agreed to the repository's git settings");
        }
    }

    fn agreed(&self, key: &str, token: &str) -> bool {
        self.0.db.folder_trusted(key, token).unwrap_or(false)
    }

    /// Has saves leave `bytes` of the disk free, for a test that needs a full
    /// one or a small one.
    #[cfg(test)]
    pub(crate) fn leave_free(&self, bytes: u64) {
        self.0.leave_free.store(bytes, Ordering::Release);
    }

    /// Does what `hook` says as files change, for a test.
    #[cfg(test)]
    pub(crate) fn disturb(&self, hook: hook::Hook) {
        *lock(&self.0.hook) = hook;
    }

    /// Whether writing `bytes` more leaves enough of the disk free.
    fn has_room(&self, bytes: u64) -> bool {
        let free = maxhq_os::disk::free_space(&self.0.dir).unwrap_or(u64::MAX);
        let leave = self.0.leave_free.load(Ordering::Acquire);
        free >= leave.saturating_add(bytes)
    }

    /// Keeps every save from starting until what this gives is dropped, for
    /// a test that needs a slow one.
    #[cfg(test)]
    pub(crate) async fn stall(&self) -> tokio::sync::SemaphorePermit<'_> {
        let all = u32::try_from(AT_ONCE).unwrap();
        self.0.room.acquire_many(all).await.unwrap()
    }

    /// The lock on the store named `store`.
    fn store_lock(&self, store: &str) -> Arc<RwLock<()>> {
        let mut stores = lock(&self.0.stores);
        stores.entry(store.to_owned()).or_default().clone()
    }

    /// Waits until nobody else works on the files of the checkout at `root`.
    /// This blocks.
    fn alone(&self, root: &Path) -> Alone {
        let turn = {
            let mut checkouts = lock(&self.0.checkouts);
            checkouts.entry(root.to_owned()).or_default().clone()
        };
        let mut taken = lock(&turn.taken);
        while *taken {
            taken = turn
                .free
                .wait(taken)
                .unwrap_or_else(PoisonError::into_inner);
        }
        *taken = true;
        drop(taken);
        Alone(turn)
    }

    /// The folder of the store named `store`.
    fn store_dir(&self, store: &str) -> PathBuf {
        self.0.dir.join(store)
    }

    /// Which deletion of everything came last. A save that started under
    /// another one stops.
    fn era(&self) -> u64 {
        self.0.deleted.load(Ordering::Acquire)
    }
}

/// The most bytes all stores together take under `settings`.
pub(crate) fn most_bytes(settings: &SavedFilesSettings) -> u64 {
    u64::from(settings.max_mib) * 1024 * 1024
}

/// Runs `work` off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|err| format!("it stopped: {err}"))
}

/// The name of the store for the repository that keeps its shared folder at
/// `repository`. It's a hash, so the path isn't written down there.
fn store_name(repository: &Path) -> String {
    let id = Id::plain(repository.as_os_str().as_encoded_bytes()).to_string();
    id[..32].to_owned()
}

/// What a yes to a repository's git settings is kept under, beside the yeses
/// to a project's own files.
fn trust_key(cwd: &Path) -> Option<String> {
    let checkout = maxhq_core::git::find_checkout(cwd)?;
    let repository = maxhq_core::git::shared_dir(&checkout.root)?;
    Some(format!("git:{}", repository.display()))
}

/// The lock, whatever a thread that panicked with it was doing: what these
/// guard is whole after every step.
fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Serialize for Id {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        Self::parse(&text).ok_or_else(|| serde::de::Error::custom("not a save's ID"))
    }
}
