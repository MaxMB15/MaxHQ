// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! How long saves stay: until their agent is deleted, they're older than
//! the device keeps them, or all of them together take more than it may
//! keep, when the oldest go first. And until you delete them all.

use std::collections::HashSet;
use std::io;
use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use maxhq_os::fsmode;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::time::Timestamp;
use tracing::{info, warn};

use super::store::{size_of, Missing, Store};
use super::{lock, Id, Save, Saves};

/// How long tidying one store may take.
const TIDY_WITHIN: Duration = Duration::from_secs(10 * 60);

/// How much of what the device may keep is left once the oldest saves went,
/// in percent, so the next save doesn't start it over.
const DOWN_TO: u64 = 90;

/// What the saves on this device take.
#[allow(dead_code)] // The settings read it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Space {
    /// How many bytes, all stores together.
    pub(crate) bytes: u64,
    /// How many agents have some.
    pub(crate) agents: usize,
    /// How many turns.
    pub(crate) turns: usize,
}

impl Saves {
    /// What the saves take now. This blocks.
    #[allow(dead_code)] // The settings call it.
    pub(crate) fn space(&self) -> Space {
        let (turns, agents) = self.count();
        Space {
            bytes: size_of(&self.0.dir),
            agents,
            turns,
        }
    }

    /// Lets go of what's older than `days` days, then of the oldest until the
    /// rest takes less than `bytes`, and puts every store in order. This
    /// blocks, and a save of the same repository waits for it.
    pub(crate) fn tidy(&self, now: Timestamp, days: u32, bytes: u64) {
        if self.0.dir.is_dir() {
            leave_out_of_backups(&self.0.dir);
        }
        let age = u64::from(days) * 24 * 60 * 60 * 1000;
        let before = Timestamp(now.0.saturating_sub(age));
        self.went(self.0.db.forget_saves_before(before));
        self.sweep(self.names());
        self.fit(bytes);
    }

    /// Drops what saves cut short left behind, then lets go of the oldest
    /// saves until all of them take less than `bytes`. This blocks.
    ///
    /// A store gets smaller by being written anew, which takes room. On a
    /// disk with too little, no save goes for nothing: they all stay, and
    /// none is added until there's room again.
    pub(super) fn fit(&self, bytes: u64) {
        // Whoever sweeps now takes these along, and a save doesn't wait.
        let Ok(_alone) = self.0.sweeping.try_lock() else {
            return;
        };
        self.sweep_leftovers();
        let fits = size_of(&self.0.dir) <= bytes || self.shrink(bytes);
        self.0.over.store(!fits, Ordering::Release);
    }

    /// Lets go of the oldest saves until the rest takes well under `bytes`.
    /// False when a store couldn't be made smaller.
    fn shrink(&self, bytes: u64) -> bool {
        // Putting the stores in order may be enough, with nothing lost.
        if !self.gather(&self.names()) {
            return false;
        }
        let enough = bytes / 100 * DOWN_TO;
        while size_of(&self.0.dir) > enough {
            let turns = self.count().0;
            let went = self.went(self.0.db.forget_oldest_saves(turns.div_ceil(8)));
            if went.is_empty() {
                // What's left is the saves of turns under way, which don't
                // fit either.
                lock(&self.0.handed).clear();
                return self.gather(&self.names());
            }
            info!(
                turns,
                "the saved files outgrew their limit, so the oldest went"
            );
            if !self.gather(&went) {
                return false;
            }
        }
        true
    }

    /// How many turns have saves, and of how many agents.
    fn count(&self) -> (usize, usize) {
        self.0.db.count_saves().unwrap_or_else(|err| {
            warn!(%err, "couldn't count the saves");
            (0, 0)
        })
    }

    /// Lets go of every save of `agent`. This blocks.
    pub(crate) fn forget_agent(&self, agent: AgentId) {
        let went = self.went(self.0.db.forget_agent_saves(agent));
        self.sweep(went);
    }

    /// Lets go of a save nobody will name. This blocks.
    pub(crate) fn let_go(&self, save: Save) {
        let store = save.store.clone();
        drop(save);
        self.sweep(HashSet::from([store]));
    }

    /// Drops what nothing names from the stores `names`. Asked for many times
    /// at once, as when you delete many agents, it goes through each store
    /// only a few times.
    fn sweep(&self, names: HashSet<String>) {
        lock(&self.0.leftovers).extend(names);
        let _alone = lock(&self.0.sweeping);
        self.sweep_leftovers();
    }

    fn sweep_leftovers(&self) {
        let leftovers = std::mem::take(&mut *lock(&self.0.leftovers));
        self.gather(&leftovers);
    }

    /// Deletes everything saved on this device, and ends the saves that run.
    /// This blocks until it's gone.
    #[allow(dead_code)] // The settings call it.
    pub(crate) fn delete_all(&self) -> Result<(), String> {
        self.0.deleted.fetch_add(1, Ordering::AcqRel);
        self.0
            .db
            .forget_all_saves()
            .map_err(|err| format!("couldn't forget the saves: {err}"))?;
        lock(&self.0.handed).clear();
        for name in self.names() {
            let store = self.store_lock(&name);
            let _alone = store.write().unwrap_or_else(|err| err.into_inner());
            match maxhq_transfer::remove_tree(self.store_dir(&name)) {
                Err(err) if err.kind() != io::ErrorKind::NotFound => {
                    return Err(format!("couldn't delete the saved files: {err}"));
                }
                _ => {}
            }
        }
        self.0.over.store(false, Ordering::Release);
        Ok(())
    }

    /// The names of the stores there are.
    pub(super) fn names(&self) -> HashSet<String> {
        std::fs::read_dir(&self.0.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect()
    }

    fn went(&self, went: rusqlite::Result<HashSet<String>>) -> HashSet<String> {
        went.unwrap_or_else(|err| {
            warn!(%err, "couldn't let go of old saves");
            HashSet::new()
        })
    }

    /// Drops what nothing names from each of the stores `names`, and removes
    /// the stores that leaves empty. False when one stays as it was. It's
    /// then tried again with the others.
    pub(super) fn gather(&self, names: &HashSet<String>) -> bool {
        let mut all = true;
        for name in names {
            let store = self.store_lock(name);
            let _alone = store.write().unwrap_or_else(|err| err.into_inner());
            if let Err(err) = self.gather_one(name) {
                warn!(%err, store = %name, "couldn't tidy the saved files");
                all = false;
            }
        }
        all
    }

    /// [`Saves::gather`] for one store, whose lock the caller holds alone.
    fn gather_one(&self, name: &str) -> Result<(), String> {
        let failed = |err: io::Error| err.to_string();
        let dir = self.store_dir(name);
        let mut keep: HashSet<Id> = self.0.db.kept_saves(name).map_err(|err| err.to_string())?;
        keep.extend(
            lock(&self.0.handed)
                .iter()
                .filter(|(store, _, hold)| store == name && hold.strong_count() > 0)
                .map(|(_, id, _)| *id),
        );
        if keep.is_empty() {
            return match maxhq_transfer::remove_tree(&dir) {
                Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
                removed => removed.map_err(failed),
            };
        }
        let Some(store) = Store::find(&dir).map_err(failed)? else {
            return Ok(());
        };
        // What's kept is written anew before the old goes.
        if !self.has_room(size_of(&dir)) {
            return Err("the disk is too full to write them anew".to_owned());
        }
        let keep: Vec<Id> = keep.into_iter().collect();
        let until = Instant::now() + TIDY_WITHIN;
        let Err(err) = store.gather(&keep, Missing::Stop, until) else {
            // A save that went can't be what the next one builds on.
            return store
                .forget_checkouts(|save| keep.contains(&save))
                .map_err(failed);
        };
        if store.whole(&keep, until)? {
            return Err(err);
        }
        // Something took objects out of it. Each save in it still gives what
        // it has, and the next save builds on none of them.
        warn!(%err, store = %name, "parts of the saved files are missing");
        store.forget_checkouts(|_| false).map_err(failed)?;
        if let Err(err) = store.gather(&keep, Missing::Skip, until) {
            // What's there can't be read either, so it starts over.
            warn!(%err, store = %name, "the saved files can't be read, so they go");
            self.went(self.0.db.forget_store_saves(name));
            maxhq_transfer::remove_tree(&dir).map_err(failed)?;
        }
        Ok(())
    }
}

/// Makes the folder the stores are in, private to you and out of the
/// system's backups, which would carry copies off this device.
pub(super) fn make_private_dir(dir: &Path) -> io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    fsmode::private_dir_all(dir)?;
    leave_out_of_backups(dir);
    Ok(())
}

/// Leaves the stores out of the system's backups. A folder that stays in
/// them still works.
fn leave_out_of_backups(dir: &Path) {
    if let Err(err) = maxhq_os::backup::exclude(dir) {
        warn!(%err, "couldn't leave the saved files out of backups");
    }
}
