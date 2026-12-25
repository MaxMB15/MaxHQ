// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Lets go of the files in the conversations of agents you're done with.
//!
//! Each agent has a folder here with the files you attached, the pictures
//! its tools gave back and the pages it showed. Deleting an agent deletes
//! its folder. The folders of agents that only left the sidebar would stay
//! forever, so once a day those that nothing was added to for
//! [`DeviceSettings::attachment_days`] go. A folder goes whole, so a
//! conversation has all its files or none.
//!
//! Going is only a new name at first, under which nothing finds the files.
//! The folder is removed once a look found it that way on [`WAITS`] days
//! more. Until then each look asks again whether it still goes, and puts it
//! back when it doesn't: the agent is in the sidebar again, you chose to
//! keep files longer, or the clock was wrong and is right again.
//!
//! An agent has left the sidebar when `maxd` shows it no more, as a
//! terminal session that ended and went, or once it has been settled for a
//! day ([`inbox::has_left`]). Even then its folder stays while something
//! names it: a message that waits to go to it, the conversation of an agent
//! that hasn't left, such as a fork of it, a task or a note. Whatever can't
//! be read counts as a reason to stay.
//!
//! A sub-agent has a folder of its own for its tools' pictures, and `maxd`
//! forgets it soon after it ends. Its folder then goes by its age alone:
//! opening the sub-agent again reads its CLI's history and writes the
//! pictures again.
//!
//! A draft in an app isn't among those, since `maxd` can't see it. A
//! message with a file that went is refused, and says to attach it again.
//!
//! [`DeviceSettings::attachment_days`]: maxhq_protocol::model::DeviceSettings::attachment_days

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use maxhq_core::inbox;
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use tracing::{info, warn};

use crate::db::{Db, Naming};
use crate::hub::Hub;

/// The folder in the data folder that holds every agent's.
pub const DIR: &str = "attachments";

/// How long after a start the folders are first looked at, and again while
/// `maxd` doesn't know every agent yet.
const FIRST: Duration = Duration::from_secs(15 * 60);

/// How often they're looked at from then on.
const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

const DAY: Duration = Duration::from_secs(24 * 60 * 60);

/// What starts the name of a folder that was set aside. A message sent to
/// its agent meanwhile gets a fresh folder.
const LEAVING: &str = "leaving-";

/// What starts the name of a folder that waited long enough. What a stop of
/// `maxd` leaves of it goes the next time, though it looks changed then.
const REMOVING: &str = "removing-";

/// On how many days after it was set aside a folder is found before it's
/// removed. They're days with a look, so a device that's mostly off takes
/// longer.
const WAITS: u32 = 14;

/// Lets go of old folders in `root` now and then, for as long as `maxd`
/// runs.
pub async fn watch(hub: Hub, db: Db, root: PathBuf) {
    loop {
        tokio::time::sleep(FIRST).await;
        // Until then an agent that isn't shown may be one still to come.
        if !hub.observers_reported() {
            continue;
        }
        let (hub, db, root) = (hub.clone(), db.clone(), root.clone());
        let tidied =
            tokio::task::spawn_blocking(move || tidy(&hub, &db, &root, SystemTime::now())).await;
        if let Err(err) = tidied {
            warn!(%err, "looking for old attachments stopped");
        }
        tokio::time::sleep(EVERY).await;
    }
}

/// Looks through the folders in `root` as of `now`. This blocks.
fn tidy(hub: &Hub, db: &Db, root: &Path, now: SystemTime) {
    sort_out(hub, db, root, now);
    remove(root);
}

/// Sets aside the folders in `root` that aren't kept any longer as of `now`,
/// takes back those that are after all, and marks the ones that waited long
/// enough for [`remove`].
fn sort_out(hub: &Hub, db: &Db, root: &Path, now: SystemTime) {
    // Asked of the database, since the hub shows the defaults when the
    // settings couldn't be read, and those may keep less than you chose.
    let days = match db.device_settings(hub.device().id) {
        Ok(Some(settings)) => settings.clamped().attachment_days,
        Ok(None) => maxhq_protocol::model::DEFAULT_ATTACHMENT_DAYS,
        Err(err) => {
            warn!(%err, "couldn't read how long to keep attachments, so all stay");
            return;
        }
    };
    let since = match days {
        0 => None,
        days => now.checked_sub(DAY * u32::from(days)),
    };
    let at = Timestamp::from(now);
    // What a folder holds once it's old and its agent has left, or none.
    let old = |agent: AgentId, folder: &Path| {
        since
            .filter(|_| has_left(hub, agent, at))
            .and_then(|since| size_unless_changed(folder, since))
    };
    let aside: Vec<AgentId> = folders(root, LEAVING).collect();
    // One with files aside takes those back first.
    let candidates: Vec<AgentId> = folders(root, "")
        .filter(|agent| !aside.contains(agent))
        .filter(|agent| old(*agent, &folder_of(root, *agent)).is_some())
        .collect();
    if aside.is_empty() && candidates.is_empty() {
        return;
    }
    let before = waits(&db.lock());
    let (named, before) = match (db.naming(), before) {
        (Ok(naming), Ok(before)) => (named(&naming, hub, at), before),
        (Err(err), _) | (_, Err(err)) => {
            warn!(%err, "couldn't tell which attachments are still named, so all stay");
            return;
        }
    };
    let goes =
        |agent: AgentId, folder: &Path| old(agent, folder).filter(|_| !named.contains(&agent));
    let mut after = HashMap::new();
    for agent in aside {
        let (folder, new) = (leaving(root, agent), folder_of(root, agent));
        // A new folder means the agent got files since, and a conversation
        // has all its files or none.
        if goes(agent, &folder).is_none() || new.exists() {
            match take_back(&folder, &new) {
                Ok(()) => info!(%agent, "took a conversation's files back"),
                Err(err) => warn!(%err, %agent, "couldn't take a conversation's files back"),
            }
            continue;
        }
        let waited = (before.get(&agent)).map_or(Waited::from(at), |waited| waited.on(at));
        if waited.days < WAITS {
            after.insert(agent, waited);
            continue;
        }
        match fs::rename(&folder, root.join(format!("{REMOVING}{agent}"))) {
            Ok(()) => info!(%agent, "removing an old conversation's files"),
            Err(err) => {
                warn!(%err, %agent, "couldn't remove an old conversation's files");
                after.insert(agent, waited);
            }
        }
    }
    for agent in candidates {
        let folder = folder_of(root, agent);
        // It may have come back since, as with a message you sent it.
        let Some(bytes) = goes(agent, &folder) else {
            continue;
        };
        match fs::rename(&folder, leaving(root, agent)) {
            Ok(()) => {
                info!(%agent, bytes, days, "set an old conversation's files aside");
                after.insert(agent, Waited::from(at));
            }
            Err(err) => warn!(%err, %agent, "couldn't set an old conversation's files aside"),
        }
    }
    if after != before
        && let Err(err) = keep_waits(&mut db.lock(), &after)
    {
        // A folder without a row starts its wait again.
        warn!(%err, "couldn't store which attachments wait to go");
    }
}

/// How long a folder has waited since it was set aside.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Waited {
    /// On how many days a look found it since.
    days: u32,
    /// The last look that counted.
    counted: Timestamp,
}

impl Waited {
    /// A folder set aside, or first found that way, at `now`.
    fn from(now: Timestamp) -> Self {
        Self {
            days: 0,
            counted: now,
        }
    }

    /// With a look at `now`. However far the clock moved, a look counts for
    /// one day at most, so a clock that jumped ahead can't end the wait.
    fn on(self, now: Timestamp) -> Self {
        let day = u64::try_from(DAY.as_millis()).unwrap_or(u64::MAX);
        if now < self.counted {
            // The clock went back.
            return Self {
                counted: now,
                ..self
            };
        }
        if now.0 - self.counted.0 < day {
            return self;
        }
        Self {
            days: self.days + 1,
            counted: now,
        }
    }
}

/// How long each folder that was set aside has waited, by its agent.
fn waits(conn: &Connection) -> rusqlite::Result<HashMap<AgentId, Waited>> {
    let mut query = conn.prepare("SELECT agent, days, counted FROM leaving_attachments")?;
    let rows = query.query_map([], |row| {
        let waited = Waited {
            days: row.get(1)?,
            counted: Timestamp(u64::try_from(row.get::<_, i64>(2)?).unwrap_or_default()),
        };
        Ok((row.get::<_, String>(0)?, waited))
    })?;
    let mut waits = HashMap::new();
    for row in rows {
        let (agent, waited) = row?;
        if let Ok(agent) = agent.parse() {
            waits.insert(agent, waited);
        }
    }
    Ok(waits)
}

/// Stores `waits` in place of what was there.
fn keep_waits(conn: &mut Connection, waits: &HashMap<AgentId, Waited>) -> rusqlite::Result<()> {
    let change = conn.transaction()?;
    change.execute("DELETE FROM leaving_attachments", [])?;
    for (agent, waited) in waits {
        change.execute(
            "INSERT INTO leaving_attachments (agent, days, counted) VALUES (?1, ?2, ?3)",
            params![
                agent.to_string(),
                waited.days,
                i64::try_from(waited.counted.0).unwrap_or(i64::MAX)
            ],
        )?;
    }
    change.commit()
}

/// Whether the agent, or for a sub-agent the one that started it, is no
/// longer in the sidebar's lists.
fn has_left(hub: &Hub, agent: AgentId, now: Timestamp) -> bool {
    match hub.get(&EntityKey::Agent(agent)) {
        Some(Entity::Agent(shown)) => {
            inbox::has_left(&hub.inbox(shown.parent.unwrap_or(agent)), now)
        }
        _ => true,
    }
}

/// The agents whose folder something still names.
fn named(naming: &Naming, hub: &Hub, now: Timestamp) -> HashSet<AgentId> {
    let mut kept = HashSet::new();
    for (agent, record) in &naming.held {
        let Ok(agent) = agent.parse::<AgentId>() else {
            continue;
        };
        // One whose record can't be read is held all the same.
        if hub.get(&EntityKey::Agent(agent)).is_none() {
            kept.insert(agent);
        }
        // A record names the agent's own files only in a message that
        // waits to go to it.
        let left = has_left(hub, agent, now);
        kept.extend(folders_in(record).filter(|named| *named == agent || !left));
    }
    for (row, items) in &naming.earlier {
        // A row for a conversation the agent left has more after its ID.
        let owner = row.split('/').next();
        let owner = owner.and_then(|id| id.parse::<AgentId>().ok());
        if owner.is_some_and(|owner| !kept.contains(&owner) && has_left(hub, owner, now)) {
            continue;
        }
        // Its own files in it are the ones its age already speaks for.
        kept.extend(folders_in(items).filter(|named| Some(*named) != owner));
    }
    for text in &naming.others {
        kept.extend(folders_in(text));
    }
    kept
}

/// The agents whose folders `text` names a file in, by path as it is or as
/// JSON writes a Windows one.
fn folders_in(text: &str) -> impl Iterator<Item = AgentId> + '_ {
    const ID: usize = 36;
    text.match_indices(DIR).filter_map(|(at, found)| {
        let rest = text[at + found.len()..].trim_start_matches(['/', '\\']);
        rest.get(..ID)?.parse::<AgentId>().ok()
    })
}

/// The agents with a folder in `root` whose name is `prefix` and their ID.
/// The other folders there are for files on their way in.
fn folders(root: &Path, prefix: &'static str) -> impl Iterator<Item = AgentId> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(move |entry| {
            let name = entry.file_name();
            name.to_str()?.strip_prefix(prefix)?.parse().ok()
        })
}

/// The folder of `agent`'s files in `root`.
fn folder_of(root: &Path, agent: AgentId) -> PathBuf {
    root.join(agent.to_string())
}

/// Where the folder of `agent`'s files in `root` waits once it was set
/// aside.
pub fn leaving(root: &Path, agent: AgentId) -> PathBuf {
    root.join(format!("{LEAVING}{agent}"))
}

/// How many bytes the folder holds, or none when something in it changed
/// after `since` or it can't be read. A file keeps its own date when it's
/// copied in, but the folder it lands in changes then.
fn size_unless_changed(folder: &Path, since: SystemTime) -> Option<u64> {
    let mut bytes = 0;
    let mut waiting = vec![folder.to_owned()];
    while let Some(path) = waiting.pop() {
        let meta = path.symlink_metadata().ok()?;
        if meta.modified().ok()? > since {
            return None;
        }
        if meta.is_dir() {
            for entry in fs::read_dir(&path).ok()? {
                waiting.push(entry.ok()?.path());
            }
        } else {
            bytes += meta.len();
        }
    }
    Some(bytes)
}

/// Removes the folders that waited long enough.
fn remove(root: &Path) {
    for agent in folders(root, REMOVING) {
        let folder = root.join(format!("{REMOVING}{agent}"));
        if let Err(err) = maxhq_transfer::remove_tree(&folder) {
            warn!(%err, %agent, "couldn't remove an old conversation's files");
        }
    }
}

/// Puts what was set aside at `aside` back at `folder`, among the files
/// that came there since. One that's there again stays as it is now.
fn take_back(aside: &Path, folder: &Path) -> io::Result<()> {
    let Ok(there) = folder.symlink_metadata() else {
        return fs::rename(aside, folder);
    };
    // Tools' pictures share a folder, named for their bytes, and come again
    // when the conversation opens.
    if !there.is_dir() || !aside.symlink_metadata()?.is_dir() {
        return fs::remove_file(aside);
    }
    for entry in fs::read_dir(aside)? {
        let entry = entry?;
        take_back(&entry.path(), &folder.join(entry.file_name()))?;
    }
    fs::remove_dir(aside)
}

#[cfg(test)]
mod tests;
