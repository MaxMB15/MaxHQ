// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The work in an agent's folder, on its way to the device the agent moves
//! to: the commits no remote has and the changes that aren't committed,
//! staged or not, with new files, deletions, renames, modes and links.
//! `session::move_work` says when each step runs, and this does it, off the
//! manager's loop.
//!
//! The device the agent leaves looks at its folder for the card ([`look`]),
//! then packs the work ([`pack`]). The one it goes to says where it would
//! land, then lands it ([`land`]). In between the packed files go over in
//! parts, each asked for and answered on its own, so a link that drops
//! picks up where it was. [`Works`] keeps what's underway on this device.
//!
//! Neither end trusts the other's repository, or its own: an agent can
//! write either one's config. `crate::changes` says what git runs and what
//! waits for your yes.
//!
//! Work in a container goes the same way. There the steps run inside it, as
//! [`boxed`] says, and the device around it passes them on.

// Only a guest runs these, and the guest role builds on Unix alone.
#[cfg_attr(not(unix), allow(dead_code))]
pub(crate) mod boxed;
mod checkout;
mod land;
mod large;
mod look;
mod pack;
#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use maxhq_core::moving;
use maxhq_protocol::ids::IdempotencyKey;
use maxhq_protocol::message::{ActionOutcome, ErrorCode};
use maxhq_protocol::work::{WorkPack, WorkPlace, WorkState, WorkStays, MAX_WORK_PART};
use maxhq_protocol::worktrees::ProjectWorktrees;
use maxhq_transfer::send::RESTARTS;
use maxhq_transfer::{Receiver, Room, Source, GIB};
use tracing::{info, warn};

use crate::db::Db;
use crate::worktrees::{self, Tree};

pub(crate) use land::{landing, landing_in_new, Home, NewCheckout, Where};
pub(crate) use look::{look, Ask as Look};

/// The packed files' names: all in one folder, git's pack first, then what
/// Git LFS keeps and the ignored files that go along.
const TOP: &str = "work";
const PACK: &str = "work/objects.pack";
const LARGE: &str = "work/large";
const ENV: &str = "work/env";

/// How long work nobody asks for any more is kept, such as when the device
/// that ran the move went away.
const KEPT: Duration = Duration::from_secs(60 * 60);

/// How much of this disk stays free. The card warns well before that, by
/// the device's own setting, and you may pass it, so this only keeps the disk
/// from filling up. Tests run on full disks too.
const ROOM: Room = Room {
    keep_bytes: if cfg!(test) { 0 } else { GIB },
    keep_percent: 0,
    keep_at_most: GIB,
};

/// Why a step finds nothing: `maxd` restarted, or it took too long.
pub(crate) const GONE: &str = "The work isn't here any more.";

/// The work underway on this device, both what leaves and what comes.
#[derive(Clone)]
pub(crate) struct Works(Arc<Inner>);

struct Inner {
    /// Where the packed files go, a folder for each move.
    dir: PathBuf,
    db: Db,
    leaving: Mutex<HashMap<IdempotencyKey, Arc<Leaving>>>,
    coming: Mutex<HashMap<IdempotencyKey, Arc<Coming>>>,
}

/// Work that leaves. It's listed while it's still being packed, so one
/// that's dropped meanwhile goes as soon as that's done.
struct Leaving {
    used: Mutex<Instant>,
    packed: tokio::sync::Mutex<Option<Packed>>,
}

/// Packed work, for the other device to read.
struct Packed {
    source: Source,
    /// Goes with it.
    _files: Files,
}

/// Work that comes in. A step waits for the one before it, and it's listed
/// before there's room for it, for the same reason.
struct Coming {
    used: Mutex<Instant>,
    stage: tokio::sync::Mutex<Stage>,
}

/// How far work that comes in is.
enum Stage {
    Arriving(Box<Arriving>),
    Landed(Box<Landed>),
    /// Nothing came yet, it failed to land, or an agent has it.
    Over,
}

struct Arriving {
    pack: WorkPack,
    /// The branch you saw it land on.
    branch: String,
    trusted: Option<String>,
    at: Where,
    receiver: Receiver,
    /// How often a file came out wrong.
    wrong: u32,
    files: Files,
}

struct Landed {
    tree: Tree,
    state: WorkState,
    place: WorkPlace,
}

/// A folder that goes when it's dropped.
struct Files(PathBuf);

impl Drop for Files {
    fn drop(&mut self) {
        if let Err(err) = maxhq_transfer::remove_tree(&self.0)
            && err.kind() != std::io::ErrorKind::NotFound
        {
            warn!(%err, path = %self.0.display(), "couldn't clear packed work");
        }
    }
}

/// What to expect.
pub(crate) struct Expected {
    pub(crate) pack: WorkPack,
    pub(crate) branch: String,
    pub(crate) trusted: Option<String>,
    pub(crate) at: Where,
}

impl Works {
    /// The work underway in `dir`, which holds nothing else. What a `maxd`
    /// that stopped left there goes.
    pub(crate) fn new(dir: PathBuf, db: Db) -> Self {
        drop(Files(dir.clone()));
        Self(Arc::new(Inner {
            dir,
            db,
            leaving: Mutex::default(),
            coming: Mutex::default(),
        }))
    }

    /// An empty folder for a move's files that only this user looks in.
    fn folder(&self) -> Result<Files, String> {
        let name = uuid::Uuid::now_v7().simple().to_string();
        let files = Files(self.0.dir.join(name));
        private(&files.0).map_err(|err| format!("couldn't make a folder for the work: {err}"))?;
        Ok(files)
    }

    /// Packs the work around the folder `cwd`, for the move `key`. Asked
    /// again, it packs it again. `boxed` says it's in the container this
    /// runs in.
    pub(crate) async fn pack(
        &self,
        key: IdempotencyKey,
        cwd: PathBuf,
        has: Vec<String>,
        env: Option<ProjectWorktrees>,
        trusted: Option<String>,
        boxed: bool,
    ) -> ActionOutcome {
        self.sweep();
        let leaving = {
            let mut all = lock(&self.0.leaving);
            all.entry(key).or_default().clone()
        };
        *lock(&leaving.used) = Instant::now();
        let mut room = leaving.packed.lock().await;
        *room = None;
        let packed = async {
            let files = self.folder()?;
            let packed = worktrees::blocking(move || {
                let ask = pack::Ask {
                    cwd: &cwd,
                    has: &has,
                    env: env.as_ref(),
                    trusted: trusted.as_deref(),
                    boxed,
                };
                pack::pack(&ask, &files.0).map(|packed| (packed, files))
            });
            packed.await?
        };
        match packed.await {
            Ok(((pack, walk), files)) => {
                *room = Some(Packed {
                    source: Source::new(&walk),
                    _files: files,
                });
                *lock(&leaving.used) = Instant::now();
                ActionOutcome::WorkPacked {
                    pack: Box::new(pack),
                }
            }
            Err(reason) => refused(&reason),
        }
    }

    /// Reads a part of the packed work.
    pub(crate) async fn read(&self, key: IdempotencyKey, offset: u64, len: u32) -> ActionOutcome {
        let Some(leaving) = lock(&self.0.leaving).get(&key).cloned() else {
            return refused(GONE);
        };
        *lock(&leaving.used) = Instant::now();
        let len = usize::try_from(len)
            .unwrap_or(MAX_WORK_PART)
            .min(MAX_WORK_PART);
        let read = worktrees::blocking(move || {
            let mut packed = leaving.packed.blocking_lock();
            let packed = packed.as_mut()?;
            Some(packed.source.read(offset, len))
        });
        match read.await {
            Ok(Some(Ok(bytes))) => ActionOutcome::WorkPart {
                data: STANDARD.encode(bytes),
            },
            Ok(Some(Err(err))) => refused(&format!("couldn't read the packed work: {err}")),
            Ok(None) => refused(GONE),
            Err(reason) => refused(&reason),
        }
    }

    /// Makes room for work that comes, and says where its next part starts.
    /// The same work asked for again goes on where it was.
    pub(crate) async fn expect(&self, key: IdempotencyKey, expected: Expected) -> ActionOutcome {
        self.sweep();
        let coming = {
            let mut all = lock(&self.0.coming);
            all.entry(key).or_default().clone()
        };
        *lock(&coming.used) = Instant::now();
        let mut stage = coming.stage.lock().await;
        match &mut *stage {
            Stage::Arriving(arriving) if arriving.pack == expected.pack => {
                return next(&mut arriving.receiver);
            }
            // It landed, so nothing of it has to come again.
            Stage::Landed(landed) if landed.state == expected.pack.state => {
                let total = total(&expected.pack);
                return ActionOutcome::WorkTaken {
                    next: total,
                    window_end: total,
                };
            }
            stage => self.end(std::mem::replace(stage, Stage::Over)).await,
        }
        let limit = u64::from(expected.at.limit_mb).saturating_mul(1_000_000);
        if limit > 0 && total(&expected.pack) > limit {
            let limit_mb = expected.at.limit_mb;
            return refused(&reason(&WorkStays::TooBig { limit_mb }));
        }
        let opened = async {
            let files = self.folder()?;
            let (entries, into) = (expected.pack.entries.clone(), files.0.clone());
            let opened = move || Receiver::open(&into, &entries, ROOM);
            let receiver = worktrees::blocking(opened).await?;
            receiver
                .map(|receiver| (files, receiver))
                .map_err(|failure| failure.message)
        };
        let (files, mut receiver) = match opened.await {
            Ok(opened) => opened,
            Err(reason) => return refused(&reason),
        };
        let answer = next(&mut receiver);
        let Expected {
            pack,
            branch,
            trusted,
            at,
        } = expected;
        let arriving = Arriving {
            pack,
            branch,
            trusted,
            at,
            receiver,
            wrong: 0,
            files,
        };
        *stage = Stage::Arriving(Box::new(arriving));
        answer
    }

    /// The work that comes for the move `key`.
    fn coming(&self, key: IdempotencyKey) -> Option<Arc<Coming>> {
        let coming = lock(&self.0.coming).get(&key).cloned()?;
        *lock(&coming.used) = Instant::now();
        Some(coming)
    }

    /// Takes the next part, and says where the one after it starts.
    pub(crate) async fn write(
        &self,
        key: IdempotencyKey,
        offset: u64,
        data: String,
    ) -> ActionOutcome {
        let Some(coming) = self.coming(key) else {
            return refused(GONE);
        };
        let wrote = worktrees::blocking(move || {
            let mut stage = coming.stage.blocking_lock();
            let Stage::Arriving(arriving) = &mut *stage else {
                return Err(GONE.to_owned());
            };
            take_part(&mut arriving.receiver, &mut arriving.wrong, offset, &data)
        });
        match wrote.await.and_then(|wrote| wrote) {
            Ok(answer) => answer,
            Err(reason) => refused(&reason),
        }
    }

    /// Lands the work once all of it came, and says what's there then.
    /// Asked again, it says so again.
    pub(crate) async fn land(&self, key: IdempotencyKey) -> ActionOutcome {
        let Some(coming) = self.coming(key) else {
            return refused(GONE);
        };
        let mut stage = coming.stage.lock().await;
        let arriving = match std::mem::replace(&mut *stage, Stage::Over) {
            Stage::Arriving(arriving) => arriving,
            Stage::Landed(landed) => {
                let answer = landed.answer();
                *stage = Stage::Landed(landed);
                return answer;
            }
            Stage::Over => return refused(GONE),
        };
        if !arriving.receiver.is_done() {
            *stage = Stage::Arriving(arriving);
            return refused("Not all of the work came.");
        }
        let Arriving {
            pack,
            branch,
            trusted,
            at,
            files,
            ..
        } = *arriving;
        let trusted = trusted.as_deref();
        match land::land(&self.0.db, &files.0, &pack, &branch, trusted, at).await {
            Ok((tree, state, place)) => {
                info!(path = place.path, "an agent's work landed");
                let landed = Landed { tree, state, place };
                let answer = landed.answer();
                *stage = Stage::Landed(Box::new(landed));
                *lock(&coming.used) = Instant::now();
                self.expire();
                answer
            }
            Err(reason) => {
                lock(&self.0.coming).remove(&key);
                refused(&reason)
            }
        }
    }

    /// The worktree the move `key`'s work landed in, for the agent that
    /// starts in it. Nothing else gets it after that.
    pub(crate) async fn claim(&self, key: IdempotencyKey) -> Option<Tree> {
        let coming = lock(&self.0.coming).remove(&key)?;
        let mut stage = coming.stage.lock().await;
        match std::mem::replace(&mut *stage, Stage::Over) {
            Stage::Landed(landed) => Some(landed.tree),
            stage => {
                self.end(stage).await;
                None
            }
        }
    }

    /// Clears what's kept for a move.
    pub(crate) async fn drop_work(&self, key: IdempotencyKey) -> ActionOutcome {
        lock(&self.0.leaving).remove(&key);
        let coming = lock(&self.0.coming).remove(&key);
        if let Some(coming) = coming {
            let mut stage = coming.stage.lock().await;
            self.end(std::mem::replace(&mut *stage, Stage::Over)).await;
        }
        ActionOutcome::Done
    }

    /// Takes away what work that goes nowhere left here.
    async fn end(&self, stage: Stage) {
        if let Stage::Landed(landed) = stage {
            let Tree { path, record, .. } = &landed.tree;
            worktrees::discard(&self.0.db, path, record).await;
        }
    }

    /// Whether nothing leaves or comes now.
    pub(crate) fn is_empty(&self) -> bool {
        self.sweep();
        lock(&self.0.leaving).is_empty() && lock(&self.0.coming).is_empty()
    }

    /// Clears the work nobody asked for in [`KEPT`].
    fn sweep(&self) {
        let old = |used: &Mutex<Instant>| lock(used).elapsed() >= KEPT;
        lock(&self.0.leaving).retain(|_, leaving| !old(&leaving.used));
        let stale: Vec<IdempotencyKey> = lock(&self.0.coming)
            .iter()
            .filter(|(_, coming)| old(&coming.used))
            .map(|(key, _)| *key)
            .collect();
        for key in stale {
            let works = self.clone();
            tokio::spawn(async move { works.drop_work(key).await });
        }
    }

    /// Has landed work go in a while if no agent starts in it.
    fn expire(&self) {
        let works = Arc::downgrade(&self.0);
        tokio::spawn(async move {
            tokio::time::sleep(KEPT + Duration::from_secs(1)).await;
            if let Some(works) = works.upgrade() {
                Self(works).sweep();
            }
        });
    }
}

impl Landed {
    fn answer(&self) -> ActionOutcome {
        ActionOutcome::WorkLanded {
            state: self.state.clone(),
            place: self.place.clone(),
        }
    }
}

impl Default for Leaving {
    fn default() -> Self {
        Self {
            used: Mutex::new(Instant::now()),
            packed: tokio::sync::Mutex::new(None),
        }
    }
}

impl Default for Coming {
    fn default() -> Self {
        Self {
            used: Mutex::new(Instant::now()),
            stage: tokio::sync::Mutex::new(Stage::Over),
        }
    }
}

/// Takes a part of what another device sends, and says where the one after
/// it starts. `wrong` counts how often a file came out wrong, and then its
/// first byte is asked for again.
pub(crate) fn take_part(
    receiver: &mut Receiver,
    wrong: &mut u32,
    offset: u64,
    data: &str,
) -> Result<ActionOutcome, String> {
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| "a part of it can't be read".to_owned())?;
    match receiver.write(offset, &bytes, Instant::now()) {
        Ok(()) => {}
        Err(failure) if failure.code == ErrorCode::HashMismatch && *wrong < RESTARTS => *wrong += 1,
        Err(failure) => return Err(failure.message),
    }
    Ok(next(receiver))
}

/// Where the next part starts and how far it may go.
pub(crate) fn next(receiver: &mut Receiver) -> ActionOutcome {
    let window_end = receiver.extend_grant(Instant::now());
    ActionOutcome::WorkTaken {
        next: receiver.written(),
        window_end,
    }
}

/// How many bytes a pack's files have.
pub(crate) fn total(pack: &WorkPack) -> u64 {
    pack.entries
        .iter()
        .fold(0, |sum, entry| sum.saturating_add(entry.size))
}

/// Why the work stays, in the words of the device that says so.
fn reason(why: &WorkStays) -> String {
    moving::work::stays(why, "that device", "this device")
}

fn refused(reason: &str) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: moving::sentence(&moving::capital(reason)),
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Makes a folder only its owner can look in, with the one above it.
fn private(dir: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)
}
