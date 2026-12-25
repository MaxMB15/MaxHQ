// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Says when a disk of this device runs short of room, before builds and
//! agents fail. It watches the disk that holds MaxHQ's data and those that
//! hold a folder an agent works in, by asking the system for two numbers
//! every few minutes, and Incus for its storage pools when agents work in
//! containers. Any other device's `maxd` watches its own.
//!
//! [`level`] says how short a disk is and when that's news. News is a row in
//! the notification log, a push to the phones that take the Limit kind, and
//! the disk on this device's record, where an app that's open shows its own
//! notification from. The row is the disk's only one: it changes with the
//! level and goes once there's room again, as the record does. What was
//! said is kept in `maxd.db`, so a restart doesn't say it again.

mod level;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::bounded::Calls;
use maxhq_core::notify::{low_disk_notice, low_disk_target};
use maxhq_os::disk::{self, Room};
use maxhq_protocol::disks::{DiskLevel, LowDisk};
use maxhq_protocol::model::WorkspaceLocation;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use tracing::{info, warn};

use self::level::{Moved, State};
use crate::db::Db;
use crate::hub::Hub;
use crate::incus::Incus;
use crate::notices::{self, Raised};

/// How long between two looks, and how long while a disk runs short, when
/// it can fill up or get room within minutes. Diagnostics samples far more
/// often, so neither wakes a device that would sleep.
const EVERY: Duration = Duration::from_secs(5 * 60);
const SOON: Duration = Duration::from_secs(60);

/// How long the system may take to answer about one folder. One on a
/// network disk whose server went away never answers.
const ANSWERS_WITHIN: Duration = Duration::from_secs(5);

/// Two disks that are as large and have about as much room are one, such as
/// the volumes of a Mac's disk, which share their room. This is what may be
/// written between looking at the two.
const SAME: u64 = 256_000_000;

/// What the system says of the disk under a folder.
#[derive(Clone, Debug)]
struct Disk {
    room: Room,
    /// Its top folder.
    top: PathBuf,
    /// Its number, as [`disk::id`] gives it.
    id: u64,
}

/// A disk that one look came by.
struct Known {
    /// What it's kept under, as in [`Watch::disks`].
    name: String,
    room: Room,
    /// Its number, but for a containers' pool that no folder shows.
    id: Option<u64>,
}

impl Known {
    /// Whether `disk` is this one.
    fn is(&self, disk: &Disk) -> bool {
        self.id == Some(disk.id)
            || (self.room.total == disk.room.total
                && self.room.free.abs_diff(disk.room.free) <= SAME)
    }
}

/// A storage pool of the device's containers.
struct Pool {
    name: String,
    /// None when Incus doesn't tell of it now.
    room: Option<Room>,
    /// The folder or file it's kept in, or none for one in a device or a
    /// dataset.
    source: Option<PathBuf>,
}

/// What asking about a folder's disk gave.
enum Asked {
    Is(Disk),
    /// The folder isn't there, as when its disk was taken out.
    Gone,
    /// The system didn't answer, or gave an error. Nothing is known.
    Silent,
}

/// Asks about the disk under a folder. Tests have disks of their own.
type Ask = Box<dyn FnMut(&Path) -> Asked + Send>;

/// Asks the system.
fn system() -> Ask {
    let mut calls: Calls<PathBuf, io::Result<Disk>> = Calls::default();
    Box::new(move |folder| {
        let at = folder.to_owned();
        let asked = calls.call(folder.to_owned(), ANSWERS_WITHIN, move || {
            let mut room = disk::room(&at)?;
            // Only for a disk that looks short, since it takes a while. One
            // that was short has to have more room than that to be fine.
            if level::level(room, Some(DiskLevel::Low)).is_some() {
                room.free = disk::free_once_purged(&at)?;
            }
            Ok(Disk {
                room,
                top: disk::top(&at)?,
                id: disk::id(&at)?,
            })
        });
        match asked {
            Ok(Ok(disk)) => Asked::Is(disk),
            Ok(Err(err)) if err.kind() == io::ErrorKind::NotFound => Asked::Gone,
            Ok(Err(_)) | Err(_) => Asked::Silent,
        }
    })
}

/// Watches this device's disks until `maxd` stops. `data` is the folder with
/// MaxHQ's own data, and `incus` has the containers on a device that can run
/// them.
pub async fn watch(hub: Hub, db: Db, data: PathBuf, incus: Option<Incus>) {
    let mut watch = Watch::new(hub.clone(), db, data, system());
    // By then the agents from before a restart are back, and the disks they
    // work on with them.
    tokio::time::sleep(SOON).await;
    loop {
        let pools = match &incus {
            Some(incus) => pools(&hub, incus).await,
            None => Vec::new(),
        };
        let looked = tokio::task::spawn_blocking(move || {
            let short = watch.look(pools, Timestamp::now());
            (watch, short)
        });
        let short;
        (watch, short) = match looked.await {
            Ok(looked) => looked,
            Err(err) => {
                warn!(%err, "the watch on the disks stopped");
                return;
            }
        };
        tokio::time::sleep(if short { SOON } else { EVERY }).await;
    }
}

/// The containers' storage pools, or none while no agent works in one.
async fn pools(hub: &Hub, incus: &Incus) -> Vec<Pool> {
    let used = in_use(hub, |location| {
        matches!(location, WorkspaceLocation::Container { .. }).then_some(())
    });
    if used.is_empty() {
        return Vec::new();
    }
    let host = match hub.get(&EntityKey::Device(hub.device().id)) {
        Some(Entity::Device(device)) => device.workspace_host,
        _ => None,
    };
    let listed = incus.pools().await.ok();
    let source = |name: &str| {
        let pool = listed.iter().flatten().find(|pool| pool.name == name)?;
        let source = PathBuf::from(pool.config.get("source")?);
        source.is_absolute().then_some(source)
    };
    let mut pools = Vec::new();
    for name in host.map(|host| host.pools).unwrap_or_default() {
        // Without its folder a pool would pass for a disk of its own.
        let room = match listed {
            Some(_) => incus.pool_room(&name).await.ok().flatten(),
            None => None,
        };
        pools.push(Pool {
            room,
            source: source(&name),
            name: format!("Incus pool {name}"),
        });
    }
    pools
}

/// What `pick` takes from the place of each workspace that has an agent.
fn in_use<T>(hub: &Hub, pick: impl Fn(&WorkspaceLocation) -> Option<T>) -> Vec<T> {
    let used: HashSet<_> = (hub.leads().into_iter())
        .map(|agent| agent.workspace)
        .collect();
    hub.pick(|entity| match entity {
        Entity::Workspace(workspace) if used.contains(&workspace.id) => pick(&workspace.location),
        _ => None,
    })
}

/// What the watch keeps between looks.
struct Watch {
    hub: Hub,
    db: Db,
    data: PathBuf,
    ask: Ask,
    /// Each disk that runs short or did lately, by its top folder. The one
    /// with MaxHQ's data has an empty one.
    disks: BTreeMap<String, State>,
}

impl Watch {
    fn new(hub: Hub, db: Db, data: PathBuf, ask: Ask) -> Self {
        let disks = kept(&db.lock()).unwrap_or_else(|err| {
            warn!(%err, "couldn't read what was said about the disks");
            BTreeMap::new()
        });
        Self {
            hub,
            db,
            data,
            ask,
            disks,
        }
    }

    /// The folders of this device that agents work in.
    fn folders(&self) -> BTreeSet<PathBuf> {
        let folders = in_use(&self.hub, |location| match location {
            WorkspaceLocation::Folder { path } => Some(PathBuf::from(path)),
            WorkspaceLocation::Container { .. } => None,
        });
        folders.into_iter().collect()
    }

    /// The disk that `pool`, with `room`, is only a folder on. Its own
    /// folder may be closed to you, so the nearest one that answers stands
    /// for it. A pool with a disk of its own, or in a file with a size, is as
    /// large as that.
    fn under(&mut self, pool: &Pool, room: Room) -> Option<Disk> {
        let near = pool.source.as_deref()?.ancestors();
        let disk = near.map(&mut self.ask).find_map(|asked| match asked {
            Asked::Is(disk) => Some(disk),
            Asked::Gone | Asked::Silent => None,
        })?;
        (disk.room.total == room.total).then_some(disk)
    }

    /// Looks at every disk and takes in the containers' `pools`, says what's
    /// news, and says whether one runs short.
    fn look(&mut self, pools: Vec<Pool>, now: Timestamp) -> bool {
        let mut disks: Vec<Known> = Vec::new();
        let mut silent = false;
        let data = std::iter::once(self.data.clone());
        for folder in data.chain(self.folders()) {
            let disk = match (self.ask)(&folder) {
                Asked::Is(disk) => disk,
                Asked::Gone => continue,
                Asked::Silent => {
                    silent = true;
                    continue;
                }
            };
            if let Some(known) = disks.iter_mut().find(|known| known.is(&disk)) {
                // The newest, so the next one is held against what was free
                // just now.
                known.room = disk.room;
                continue;
            }
            disks.push(Known {
                name: match folder == self.data {
                    true => String::new(),
                    false => disk.top.display().to_string(),
                },
                room: disk.room,
                id: Some(disk.id),
            });
        }
        let mut unsure: HashSet<String> = HashSet::new();
        for pool in pools {
            let Some(room) = pool.room else {
                unsure.insert(pool.name);
                continue;
            };
            let under = self.under(&pool, room);
            if (under.as_ref()).is_some_and(|disk| disks.iter().any(|known| known.is(disk))) {
                continue;
            }
            disks.push(Known {
                name: pool.name,
                room,
                id: under.map(|disk| disk.id),
            });
        }
        let seen: HashSet<String> = disks.iter().map(|known| known.name.clone()).collect();
        // A disk that didn't answer may be the one that was short, so it
        // stays as it was. A folder that didn't can be on any of them.
        let stays = |name: &str| !seen.contains(name) && (silent || unsure.contains(name));
        let gone: Vec<String> = (self.disks.keys())
            .filter(|name| !seen.contains(*name) && !stays(name))
            .cloned()
            .collect();
        for name in gone {
            self.forget(&name, now);
        }
        let mut low: Vec<LowDisk> = Vec::new();
        for Known { name, room, .. } in disks {
            low.extend(self.take(&name, room, now));
        }
        let mut short = false;
        self.hub.change_device(|device| {
            let stay = |disk: &&LowDisk| stays(disk.at.as_deref().unwrap_or_default());
            low.extend(device.low_disks.iter().filter(stay).cloned());
            short = !low.is_empty();
            device.low_disks = low;
        });
        short
    }

    /// Takes in the room of the disk `name`, and gives it when it's short.
    fn take(&mut self, name: &str, room: Room, now: Timestamp) -> Option<LowDisk> {
        let state = self.disks.entry(name.to_owned()).or_default();
        let moved = state.take(room, now);
        let disk = state.level.map(|level| LowDisk {
            at: at(name).map(str::to_owned),
            level,
            free: room.free,
            total: room.total,
            alerted_at: state.alerted_at(),
        });
        self.after(name, moved, disk.as_ref(), now);
        disk
    }

    /// Takes in that the disk `name` is no longer one to watch.
    fn forget(&mut self, name: &str, now: Timestamp) {
        if let Some(state) = self.disks.get_mut(name) {
            let moved = state.settle(None, now);
            self.after(name, moved, None, now);
        }
    }

    /// Says what changed about the disk `name`, which is `disk` while it's
    /// short, and drops what's kept of it once that's no use any more.
    fn after(&mut self, name: &str, moved: Moved, disk: Option<&LowDisk>, now: Timestamp) {
        if moved != Moved::Not {
            info!(disk = name, now = ?disk, "a disk's room changed");
            self.say(name, disk, moved == Moved::Alerts, now);
        }
        let state = &self.disks[name];
        if !state.over(now) {
            return;
        }
        let stored = *state != State::default();
        self.disks.remove(name);
        if stored && let Err(err) = keep(&self.db.lock(), name, None) {
            warn!(%err, "couldn't forget what was said about a disk");
        }
    }

    /// Puts the disk's row in the log, or takes it out when `disk` is none,
    /// and with `alerts` tells the phones.
    fn say(&self, name: &str, disk: Option<&LowDisk>, alerts: bool, now: Timestamp) {
        let device = self.hub.device();
        let notification = disk.map(|disk| low_disk_notice(device, disk));
        let raised = disk.zip(notification.as_ref()).map(|(disk, notification)| {
            Raised::low_disk(&notification.title, &notification.body, disk.clone(), now)
        });
        let state = &self.disks[name];
        let kept = {
            let conn = self.db.lock();
            keep(&conn, name, Some(state))
                .and_then(|()| notices::record_disk(&conn, at(name), raised.as_ref(), alerts))
        };
        if let Err(err) = kept {
            warn!(%err, "couldn't keep a disk's notice in the log");
        }
        // A disk that's full may be why, and then the push matters most.
        if let Some(notification) = notification.filter(|_| alerts) {
            crate::push::announce(&notification, low_disk_target(device.id), PushKind::Limit);
        }
    }
}

/// The disk `name` as a [`LowDisk`] names it.
fn at(name: &str) -> Option<&str> {
    Some(name).filter(|name| !name.is_empty())
}

/// What was said about each disk.
fn kept(conn: &Connection) -> rusqlite::Result<BTreeMap<String, State>> {
    let mut query = conn.prepare("SELECT disk, record FROM low_disks")?;
    let rows = query.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut disks = BTreeMap::new();
    for row in rows {
        let (disk, record) = row?;
        // One that doesn't read counts as never said.
        disks.insert(disk, serde_json::from_str(&record).unwrap_or_default());
    }
    Ok(disks)
}

/// Keeps what was said about a disk, or forgets it.
fn keep(conn: &Connection, disk: &str, state: Option<&State>) -> rusqlite::Result<()> {
    let Some(state) = state else {
        conn.execute("DELETE FROM low_disks WHERE disk = ?1", params![disk])?;
        return Ok(());
    };
    let record = serde_json::to_string(state)
        .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
    conn.execute(
        "INSERT INTO low_disks (disk, record) VALUES (?1, ?2) \
         ON CONFLICT (disk) DO UPDATE SET record = excluded.record",
        params![disk, record],
    )?;
    Ok(())
}
