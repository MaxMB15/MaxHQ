// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Notices before a banked reset expires. This device's `maxd` reads its
//! own accounts' usage and keeps the Claude resets you noted, so it knows
//! when each one expires while the app is closed.
//! [`DeviceSettings::reset_notice_hours`] before one does, it keeps a row in
//! the notification log, pushes to the phones that take usage limit pushes,
//! and marks the account, so an app that's open shows it too. Each reset
//! gets one notice for each lead time, kept in `maxd.db` so a restart never
//! sends one again. A row goes once its reset has expired.
//!
//! [`DeviceSettings::reset_notice_hours`]: maxhq_protocol::model::DeviceSettings::reset_notice_hours

use std::collections::HashSet;
use std::time::Duration;

use maxhq_core::notify::reset_notice;
use maxhq_protocol::ids::{AccountId, DeviceId};
use maxhq_protocol::model::{Account, ResetNote, ResetNotice, DEFAULT_RESET_NOTICE_HOURS};
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::state::{Change, Entity};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use tokio::sync::broadcast::error::RecvError;
use tracing::{info, warn};

use crate::db::Db;
use crate::hub::Hub;
use crate::notices::{self, Raised};

const HOUR: u64 = 60 * 60 * 1000;

/// The longest the watch sleeps before it looks again, as a computer's
/// timers stop while it sleeps and the wall clock doesn't.
const LOOK_AGAIN: Duration = Duration::from_secs(10 * 60);

/// One notice: which account, which of its resets and how far ahead.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct Due {
    account: AccountId,
    notice: ResetNotice,
}

/// Whether this device notices `account`'s resets: one of its own, but not
/// one that stands for an account on another device, which notices them.
fn own(account: &Account, me: DeviceId) -> bool {
    account.device == me && account.origin.is_none()
}

/// When each of the account's banked resets expires, as last listed.
fn expiries(account: &Account) -> impl Iterator<Item = Timestamp> + '_ {
    account.usage.iter().flat_map(|usage| {
        usage
            .reset_credit_expiry
            .iter()
            .flatten()
            .flatten()
            .copied()
    })
}

/// One reset that expires: the account that has it, and when.
type Expiring = (AccountId, Timestamp);

/// Each reset of `me`'s accounts that expires: those its CLI listed, and
/// those you noted.
fn expiring(accounts: &[Account], notes: &[ResetNote], me: DeviceId) -> Vec<Expiring> {
    let mut all = Vec::new();
    for account in accounts.iter().filter(|account| own(account, me)) {
        let noted = notes.iter().filter(|note| note.account == account.id);
        all.extend(
            expiries(account)
                .chain(noted.filter_map(|note| note.expires_at))
                .map(|at| (account.id, at)),
        );
    }
    all
}

/// The notices due at `now`, `hours` ahead of each of `resets` that hasn't
/// expired yet. None with 0 hours.
fn due(resets: &[Expiring], hours: u16, now: Timestamp) -> Vec<Due> {
    let lead = u64::from(hours) * HOUR;
    let mut due = Vec::new();
    if hours == 0 {
        return due;
    }
    for &(account, expires_at) in resets {
        let one = Due {
            account,
            notice: ResetNotice { expires_at, hours },
        };
        let window = expires_at.0.saturating_sub(lead)..expires_at.0;
        if window.contains(&now.0) && !due.contains(&one) {
            due.push(one);
        }
    }
    due
}

/// When the next notice falls due after `now`, if one will.
fn next(resets: &[Expiring], hours: u16, now: Timestamp) -> Option<Timestamp> {
    if hours == 0 {
        return None;
    }
    let lead = u64::from(hours) * HOUR;
    resets
        .iter()
        .map(|(_, expires_at)| expires_at.0.saturating_sub(lead))
        .filter(|&at| at > now.0)
        .min()
        .map(Timestamp)
}

/// Takes a notice to send, unless it went before, and drops those whose
/// reset has expired by `now`.
fn claim(conn: &Connection, due: Due, now: Timestamp) -> rusqlite::Result<bool> {
    conn.execute(
        "DELETE FROM reset_notices WHERE expires_at <= ?1",
        params![now.0 as i64],
    )?;
    let added = conn.execute(
        "INSERT OR IGNORE INTO reset_notices (account, expires_at, hours) VALUES (?1, ?2, ?3)",
        params![
            due.account.to_string(),
            due.notice.expires_at.0 as i64,
            due.notice.hours
        ],
    )?;
    Ok(added == 1)
}

/// What a notice's push names where an agent's ID would be, which the
/// phone opens Usage for.
fn about(account: AccountId) -> String {
    format!("account:{account}")
}

/// What the watch keeps between looks.
struct Watch {
    hub: Hub,
    db: Db,
    me: DeviceId,
    /// The notices this run looked at, sent or found sent before.
    seen: HashSet<Due>,
}

impl Watch {
    fn new(hub: Hub, db: Db) -> Self {
        let me = hub.device().id;
        Self {
            hub,
            db,
            me,
            seen: HashSet::new(),
        }
    }

    /// How far ahead the stored settings say, or the default before any
    /// are stored, and the resets you noted. The store has them before the
    /// hub does at start.
    fn settings(&self) -> (u16, Vec<ResetNote>) {
        match self.db.device_settings(self.me) {
            Ok(Some(settings)) => (settings.reset_notice_hours, settings.reset_notes),
            Ok(None) => (DEFAULT_RESET_NOTICE_HOURS, Vec::new()),
            Err(err) => {
                warn!(%err, "couldn't read the device settings for reset notices");
                (0, Vec::new())
            }
        }
    }

    /// Sends each notice due at `now`, and says how long until the next.
    fn look(&mut self, now: Timestamp) -> Duration {
        let (hours, notes) = self.settings();
        let me = self.me;
        let accounts = self.hub.pick(|entity| match entity {
            Entity::Account(account) if own(account, me) => Some(account.clone()),
            _ => None,
        });
        let resets = expiring(&accounts, &notes, me);
        for due in due(&resets, hours, now) {
            if !self.seen.insert(due) {
                continue;
            }
            let Some(account) = accounts.iter().find(|account| account.id == due.account) else {
                continue;
            };
            if let Err(err) = self.send(account, due, now) {
                warn!(%err, account = %due.account, "couldn't send a reset notice");
            }
        }
        next(&resets, hours, now)
            .map(|at| Duration::from_millis(at.0 - now.0))
            .unwrap_or(LOOK_AGAIN)
            .min(LOOK_AGAIN)
    }

    /// Sends one notice, unless a run before sent it: a row in the log, a
    /// push to the phones, and the mark on the account.
    fn send(&self, account: &Account, due: Due, now: Timestamp) -> rusqlite::Result<()> {
        let device = self.hub.device().name.clone();
        let notification = reset_notice(account, due.notice, Some(&device), now);
        {
            let conn = self.db.lock();
            if !claim(&conn, due, now)? {
                return Ok(());
            }
            notices::record(
                &conn,
                &Raised::reset_expiring(notification.title.clone(), now),
            )?;
        }
        info!(account = %due.account, hours = due.notice.hours, "a banked reset expires soon");
        crate::push::announce(&notification, about(account.id), PushKind::Limit);
        self.hub.reset_notice_sent(account.id, due.notice);
        Ok(())
    }
}

/// Whether a change can bring a notice due: an account's usage or the
/// device's settings.
fn about_resets(change: &Change) -> bool {
    matches!(
        change,
        Change::Upsert {
            value: Entity::Account(_) | Entity::DeviceSettings(_)
        }
    )
}

/// Sends each notice as it falls due, until the hub stops.
pub async fn watch(hub: Hub, db: Db) {
    let mut deltas = hub.subscribe(None).deltas;
    let mut watch = Watch::new(hub, db);
    loop {
        let looked = tokio::task::spawn_blocking(move || {
            let wait = watch.look(Timestamp::now());
            (watch, wait)
        })
        .await;
        let wait;
        (watch, wait) = match looked {
            Ok(looked) => looked,
            Err(err) => {
                warn!(%err, "the reset notices stopped");
                return;
            }
        };
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            tokio::select! {
                got = deltas.recv() => match got {
                    Ok(delta) if !delta.changes.iter().any(about_resets) => {}
                    Ok(_) | Err(RecvError::Lagged(_)) => break,
                    Err(RecvError::Closed) => return,
                },
                () = tokio::time::sleep_until(deadline) => break,
            }
        }
    }
}

#[cfg(test)]
mod tests;
