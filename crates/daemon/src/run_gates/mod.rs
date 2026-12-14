// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The watch for runs that wait on your review, such as a release held at
//! its signing step until you approve it.
//!
//! One device watches: the one whose settings say so, or with none set,
//! the one holding your GitHub sign-in. It needs the GitHub App too, and
//! the App must read Actions. Each hour it reads the environments of every
//! repository the App reaches and keeps those with an environment that
//! names you as a reviewer, or a team, since team membership costs too
//! much to check. Every [`RunGateSettings::every_seconds`] it asks each
//! one it keeps, and you haven't muted, for its runs that wait, with the
//! list's ETag, so a look that finds nothing new costs nothing against the
//! rate limit. A low rate limit stretches the wait, as for the PR watcher.
//!
//! A run that waits, or changed while it waits, is read as you: which
//! environments hold it, whether you may review each, and the jobs that
//! wait. Each environment that waits on you is a [`RunGate`], which goes
//! once the run moves on. A new gate pushes once to the phones under the
//! Approvals switch, time-sensitive, and keeps a row in the notification
//! log; `maxd.db` remembers it, so a restart doesn't push it again, and
//! forgets it once the gate goes, so a run that asks again at a later job
//! pushes again. There are no reminders: the bell, the badge and the card
//! hold it until it's reviewed.
//!
//! Every device that can watch publishes a [`RunGateWatch`] saying how its
//! watch stands, so Settings shows which one watches and why the others
//! don't. The watch only reads: you review on the forge.

pub mod source;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use maxhq_core::forge::RepoRef;
use maxhq_core::notify::run_gate_notice;
use maxhq_core::pulls::cadence;
use maxhq_protocol::ids::{DeviceId, RunGateId};
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::run_gates::{
    GateRun, RunGate, RunGateSettings, RunGateWatch, WatchState, WatchedRepo,
};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use tokio::sync::broadcast::error::RecvError;
use tracing::{debug, info, warn};

use self::source::{GateSource, Held, Reach};
use crate::db::Db;
use crate::forge::ForgeError;
use crate::hub::{default_settings, Hub};
use crate::notices::{self, Raised};
use crate::secrets::Fetched;

/// How often the environments are read again, to find the repositories
/// that name you.
const ENVIRONMENTS_EVERY: Duration = Duration::from_secs(60 * 60);
/// How soon they're read again after a read failed.
const ENVIRONMENTS_RETRY: Duration = Duration::from_secs(5 * 60);
/// How long the watch sleeps while it doesn't watch, unless a change to
/// the settings or the sign-in wakes it first.
const LOOK_AGAIN: Duration = Duration::from_secs(10 * 60);
/// The category of a gate's push, which picks the phone's buttons. It has
/// none yet: a tap opens the card.
pub const PUSH_CATEGORY: &str = "run-gate";
/// What a gate's push names where an agent's ID would be, before the
/// gate's ID, so the phone opens the gate's card.
pub const PUSH_ABOUT: &str = "run-gate:";
/// How long a gate that went while `maxd` was down is remembered: past
/// the 35 days GitHub lets a run live, waiting included.
const REMEMBER_MS: u64 = 40 * 24 * 60 * 60 * 1000;

/// A repository kept because an environment of it names you.
struct Watched {
    repo: RepoRef,
    /// Its environments that name you.
    environments: Vec<String>,
    /// The ETag of the last list of runs that wait.
    etag: Option<String>,
    /// When its runs are read next.
    next: Timestamp,
    /// The runs that wait, by ID, as last read.
    runs: BTreeMap<u64, Run>,
    /// What went wrong when it was last read.
    problem: Option<String>,
}

/// A run that waits, and its gates that wait on you.
struct Run {
    attempt: u32,
    /// When it last changed, as the list said, or empty when what holds it
    /// couldn't be read, so it's read again.
    updated: String,
    gates: Vec<RunGate>,
}

/// The environments as last read.
struct Swept {
    login: String,
    /// The repositories the App reached then, by key.
    repos: Vec<String>,
    /// When they're read next.
    next: Timestamp,
    /// When they were read.
    at: Timestamp,
    problem: Option<String>,
}

/// What the watch keeps between looks.
pub struct Watcher {
    hub: Hub,
    db: Db,
    source: Arc<dyn GateSource>,
    me: DeviceId,
    swept: Option<Swept>,
    repos: BTreeMap<String, Watched>,
    /// The gates as published, by ID.
    published: HashMap<RunGateId, RunGate>,
    /// The watch as published.
    shown: Option<RunGateWatch>,
}

impl Watcher {
    /// A watch that hasn't looked yet.
    pub fn new(hub: Hub, db: Db, source: Arc<dyn GateSource>) -> Self {
        let me = hub.device().id;
        Self {
            hub,
            db,
            source,
            me,
            swept: None,
            repos: BTreeMap::new(),
            published: HashMap::new(),
            shown: None,
        }
    }

    /// This device's watch settings, or the defaults before any are
    /// stored.
    fn settings(&self) -> RunGateSettings {
        match self.hub.get(&EntityKey::DeviceSettings(self.me)) {
            Some(Entity::DeviceSettings(settings)) => settings.run_gates,
            _ => default_settings(self.hub.device()).run_gates,
        }
    }

    /// Looks for runs that wait, as far as is due at `now`, publishes what
    /// changed, and says how long until the next look.
    pub async fn look(&mut self, now: Timestamp) -> Duration {
        let settings = self.settings();
        let reach = self.source.reach().await;
        let state = state_of(&settings, &reach);
        let Some(login) = reach
            .login
            .clone()
            .filter(|_| state == WatchState::Watching)
        else {
            if !self.repos.is_empty() || self.swept.is_some() {
                info!(?state, "stopped watching for runs that wait on you");
            }
            self.repos.clear();
            self.swept = None;
            self.publish_gates(now, &[]);
            self.publish_watch(state, &reach, &settings);
            return LOOK_AGAIN;
        };
        self.sweep(&reach, &login, now).await;
        let every = Duration::from_secs(u64::from(settings.every_seconds));
        let source = self.source.clone();
        let mut fresh = Vec::new();
        for (key, watched) in &mut self.repos {
            if settings.mutes(watched.repo.host(), watched.repo.path()) {
                // Unmuted, it reads afresh at once.
                watched.runs.clear();
                watched.etag = None;
                watched.problem = None;
                continue;
            }
            if watched.next > now {
                continue;
            }
            if read(&*source, watched, &login, self.me, now).await {
                fresh.push(key.clone());
            }
            let wait = cadence::stretch(every, source.pacing(&watched.repo));
            watched.next = now.after(wait);
        }
        self.publish_gates(now, &fresh);
        self.publish_watch(WatchState::Watching, &reach, &settings);
        let soonest = self
            .repos
            .values()
            .filter(|watched| !settings.mutes(watched.repo.host(), watched.repo.path()))
            .map(|watched| watched.next)
            .chain(self.swept.as_ref().map(|swept| swept.next))
            .min()
            .map_or(every, |at| {
                Duration::from_millis(at.0.saturating_sub(now.0))
            });
        soonest.clamp(Duration::from_secs(1), every)
    }

    /// Reads the environments of every repository the App reaches, when
    /// that's due, and keeps those that name you.
    async fn sweep(&mut self, reach: &Reach, login: &str, now: Timestamp) {
        let mut keys: Vec<String> = reach.repos.iter().map(RepoRef::key).collect();
        keys.sort();
        let due = self
            .swept
            .as_ref()
            .is_none_or(|swept| swept.login != login || swept.repos != keys || swept.next <= now);
        if !due {
            return;
        }
        let mut problem = None;
        let mut kept = BTreeMap::new();
        for repo in &reach.repos {
            let key = repo.key();
            let before = self.repos.remove(&key);
            match self.source.environments(repo, login).await {
                Ok(environments) if environments.is_empty() => {}
                Ok(environments) => {
                    let watched = before.unwrap_or_else(|| Watched {
                        repo: repo.clone(),
                        environments: Vec::new(),
                        etag: None,
                        next: now,
                        runs: BTreeMap::new(),
                        problem: None,
                    });
                    kept.insert(
                        key,
                        Watched {
                            environments,
                            ..watched
                        },
                    );
                }
                Err(err) => {
                    debug!(%repo, "couldn't read the repo's environments: {err}");
                    if !matches!(err, ForgeError::NoReader(_)) {
                        problem = Some(err.to_string());
                    }
                    if let Some(before) = before {
                        kept.insert(key, before);
                    }
                }
            }
        }
        self.repos = kept;
        let wait = if problem.is_some() {
            ENVIRONMENTS_RETRY
        } else {
            ENVIRONMENTS_EVERY
        };
        info!(
            repos = self.repos.len(),
            of = reach.repos.len(),
            "looked for repos whose environments name you"
        );
        self.swept = Some(Swept {
            login: login.to_owned(),
            repos: keys,
            next: now.after(wait),
            at: now,
            problem,
        });
    }

    /// Publishes the gates every repository holds now, the muted ones
    /// left out, removes those that went, and announces each new one. The
    /// rows of gates that went in the repositories in `fresh`, read just
    /// now, are forgotten.
    fn publish_gates(&mut self, now: Timestamp, fresh: &[String]) {
        let settings = self.settings();
        let gates: HashMap<RunGateId, RunGate> = self
            .repos
            .values()
            .filter(|watched| !settings.mutes(watched.repo.host(), watched.repo.path()))
            .flat_map(|watched| watched.runs.values())
            .flat_map(|run| run.gates.iter().cloned())
            .map(|gate| (gate.id, gate))
            .collect();
        let mut changes = Vec::new();
        for id in self.published.keys() {
            if !gates.contains_key(id) {
                changes.push(Change::Remove {
                    key: EntityKey::RunGate(*id),
                });
            }
        }
        let mut new = Vec::new();
        for (id, gate) in &gates {
            match self.published.get(id) {
                Some(was) if was == gate => {}
                Some(_) => changes.push(Change::Upsert {
                    value: Entity::RunGate(gate.clone()),
                }),
                None => {
                    new.push(gate.clone());
                    changes.push(Change::Upsert {
                        value: Entity::RunGate(gate.clone()),
                    });
                }
            }
        }
        if !changes.is_empty() {
            self.hub.apply(changes);
        }
        self.published = gates;
        new.sort_by_key(|gate| (gate.since, gate.id));
        for gate in &new {
            self.announce(gate, now);
        }
        if !fresh.is_empty() {
            let kept: HashSet<String> = self.published.keys().map(ToString::to_string).collect();
            let conn = self.db.lock();
            for key in fresh {
                if let Err(err) = forget(&conn, key, &kept) {
                    warn!(%err, "couldn't forget the run gates that went");
                }
            }
        }
    }

    /// Pushes a new gate to the phones and logs it, unless this device did
    /// before, as before a restart.
    fn announce(&self, gate: &RunGate, now: Timestamp) {
        let device = self.hub.device().name.clone();
        let notification = run_gate_notice(gate, Some(&device));
        let claimed = {
            let conn = self.db.lock();
            claim(&conn, gate, now).and_then(|claimed| {
                if claimed {
                    notices::record(
                        &conn,
                        &Raised::run_gate(
                            notification.title.clone(),
                            notification.body.clone(),
                            now,
                        ),
                    )?;
                }
                Ok(claimed)
            })
        };
        match claimed {
            Ok(true) => {
                info!(
                    repo = %gate.repo,
                    run = gate.run.id,
                    environment = %gate.environment,
                    "a run waits on your review"
                );
                crate::push::announce_urgent(
                    &notification,
                    format!("{PUSH_ABOUT}{}", gate.id),
                    PushKind::RunGate,
                    PUSH_CATEGORY,
                );
            }
            Ok(false) => {}
            Err(err) => warn!(%err, "couldn't note a run that waits on you"),
        }
    }

    /// Publishes how the watch stands, when that changed.
    fn publish_watch(&mut self, state: WatchState, reach: &Reach, settings: &RunGateSettings) {
        let watching = state == WatchState::Watching;
        let repos = self
            .repos
            .values()
            .map(|watched| WatchedRepo {
                forge: watched.repo.forge(),
                host: watched.repo.host().to_owned(),
                repo: watched.repo.path().to_owned(),
                environments: watched.environments.clone(),
                muted: settings.mutes(watched.repo.host(), watched.repo.path()),
            })
            .collect();
        let problem = self
            .swept
            .as_ref()
            .and_then(|swept| swept.problem.clone())
            .or_else(|| {
                self.repos
                    .values()
                    .find_map(|watched| watched.problem.clone())
            });
        let mut not_granted = reach.not_granted.clone();
        not_granted.sort_by_key(|account| account.to_ascii_lowercase());
        not_granted.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        let watch = RunGateWatch {
            device: self.me,
            state,
            login: reach.login.clone(),
            repos,
            not_granted: if watching { not_granted } else { Vec::new() },
            checked_at: self.swept.as_ref().map(|swept| swept.at),
            problem: problem.filter(|_| watching),
        };
        if self.shown.as_ref() == Some(&watch) {
            return;
        }
        self.hub.apply([Change::Upsert {
            value: Entity::RunGateWatch(watch.clone()),
        }]);
        self.shown = Some(watch);
    }

    /// Whether `change` may change what the watch does: this device's
    /// settings, or a credential, such as your sign-in or the App.
    fn wakes(&self, change: &Change) -> bool {
        match change {
            Change::Upsert {
                value: Entity::DeviceSettings(settings),
            } => settings.device == self.me,
            Change::Upsert {
                value: Entity::Credential(credential),
            } => credential.device == self.me,
            Change::Remove {
                key: EntityKey::Credential(_),
            } => true,
            _ => false,
        }
    }
}

/// How a device's watch stands with these settings and this reach.
fn state_of(settings: &RunGateSettings, reach: &Reach) -> WatchState {
    if !settings.watch.unwrap_or(reach.login.is_some()) {
        WatchState::Off
    } else if !reach.reader {
        WatchState::NoApp
    } else if reach.login.is_none() {
        WatchState::NoSignIn
    } else if reach.asks_runs == Some(false) {
        WatchState::NoActions
    } else {
        WatchState::Watching
    }
}

/// Reads one repository's runs that wait, and what holds each that's new
/// or changed. Returns whether the list was read afresh.
async fn read(
    source: &dyn GateSource,
    watched: &mut Watched,
    login: &str,
    me: DeviceId,
    now: Timestamp,
) -> bool {
    let repo = watched.repo.clone();
    let runs = match source.waiting(&repo, watched.etag.as_deref()).await {
        Ok(Fetched::Unchanged) => return false,
        Ok(Fetched::Fresh { value, etag }) => {
            watched.etag = etag;
            value
        }
        Err(err) => {
            let said = err.to_string();
            if watched.problem.as_deref() != Some(&said) && !matches!(err, ForgeError::NoReader(_))
            {
                warn!(%repo, "couldn't read the runs that wait: {err}");
            }
            watched.problem = Some(said);
            return false;
        }
    };
    watched.problem = None;
    let mut before = std::mem::take(&mut watched.runs);
    for waiting in runs {
        let run = &waiting.run;
        let was = before.remove(&run.id);
        if let Some(was) = was
            .as_ref()
            .filter(|was| was.attempt == run.attempt && was.updated == waiting.updated)
        {
            watched.runs.insert(
                run.id,
                Run {
                    attempt: was.attempt,
                    updated: was.updated.clone(),
                    gates: was.gates.clone(),
                },
            );
            continue;
        }
        let since_before = |id: RunGateId| {
            was.as_ref()
                .and_then(|was| was.gates.iter().find(|gate| gate.id == id))
                .map(|gate| gate.since)
        };
        let read = match source.held(&repo, run, login).await {
            Ok(held) => Run {
                attempt: run.attempt,
                updated: waiting.updated.clone(),
                gates: held
                    .into_iter()
                    .filter(|held| held.for_you)
                    .map(|held| gate(me, &repo, run, held, &since_before, now))
                    .collect(),
            },
            Err(err) => {
                warn!(%repo, run = run.id, "couldn't read what holds a run: {err}");
                watched.problem = Some(err.to_string());
                // Read again at the next look, whatever the list says.
                watched.etag = None;
                Run {
                    attempt: run.attempt,
                    updated: String::new(),
                    gates: was.map(|was| was.gates).unwrap_or_default(),
                }
            }
        };
        watched.runs.insert(run.id, read);
    }
    true
}

/// The gate `held` makes of `run` in `repo`, for device `me`. It began to
/// wait when the forge says, else when it was first seen.
fn gate(
    me: DeviceId,
    repo: &RepoRef,
    run: &GateRun,
    held: Held,
    since_before: &dyn Fn(RunGateId) -> Option<Timestamp>,
    now: Timestamp,
) -> RunGate {
    let id = RunGate::id_for(
        me,
        repo.host(),
        repo.path(),
        run.id,
        run.attempt,
        &held.environment,
    );
    RunGate {
        id,
        device: me,
        forge: repo.forge(),
        host: repo.host().to_owned(),
        repo: repo.path().to_owned(),
        kind: held.kind,
        environment: held.environment,
        run: run.clone(),
        jobs: held.jobs,
        job_count: held.job_count,
        since: held.since.or_else(|| since_before(id)).unwrap_or(now),
        you_may_review: held.you_may_review,
        reviewers: held.reviewers,
        url: held.url,
    }
}

/// Takes a gate to announce, unless this device announced it before, and
/// drops what's remembered past [`REMEMBER_MS`].
fn claim(conn: &Connection, gate: &RunGate, now: Timestamp) -> rusqlite::Result<bool> {
    conn.execute(
        "DELETE FROM run_gates WHERE at < ?1",
        params![now.0.saturating_sub(REMEMBER_MS) as i64],
    )?;
    let added = conn.execute(
        "INSERT OR IGNORE INTO run_gates (id, repo, at) VALUES (?1, ?2, ?3)",
        // The repository's key, as the watch keeps it.
        params![
            gate.id.to_string(),
            gate.repo.to_ascii_lowercase(),
            now.0 as i64
        ],
    )?;
    Ok(added == 1)
}

/// Forgets the gates of the repository `key` that aren't in `kept`, since
/// they went, so asking again pushes again.
fn forget(conn: &Connection, key: &str, kept: &HashSet<String>) -> rusqlite::Result<()> {
    let mut query = conn.prepare("SELECT id FROM run_gates WHERE repo = ?1")?;
    let ids: Vec<String> = query
        .query_map(params![key], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for id in ids.iter().filter(|id| !kept.contains(*id)) {
        conn.execute("DELETE FROM run_gates WHERE id = ?1", params![id])?;
    }
    Ok(())
}

/// Watches for runs that wait on you, for as long as `maxd` runs. A change
/// to this device's settings or to a credential here looks again at once.
pub async fn watch(hub: Hub, db: Db, source: Arc<dyn GateSource>) {
    let mut deltas = hub.subscribe(None).deltas;
    let mut watcher = Watcher::new(hub, db, source);
    loop {
        let wait = watcher.look(Timestamp::now()).await;
        let deadline = tokio::time::Instant::now() + wait;
        loop {
            tokio::select! {
                got = deltas.recv() => match got {
                    Ok(delta) if !delta.changes.iter().any(|change| watcher.wakes(change)) => {}
                    Ok(_) | Err(RecvError::Lagged(_)) => break,
                    Err(RecvError::Closed) => return,
                },
                () = tokio::time::sleep_until(deadline) => break,
            }
        }
    }
}
