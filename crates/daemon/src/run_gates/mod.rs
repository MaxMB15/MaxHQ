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
//! GitLab is watched the same way, one host at a time, by each device
//! signed in to it there in a way that may approve, or by the device you
//! picked, which watches with a sign-in that only reads too and leaves its
//! gates to be answered on GitLab. It keeps the GitLab projects MaxHQ knows
//! there that you may run jobs in, and reads their deployments held for
//! approval and the manual jobs their pipelines wait on. GitLab counts
//! every request, so its own rate limit paces those reads.
//!
//! A run that waits, or changed while it waits, is read as you: which
//! environments hold it, whether you may review each, and the jobs that
//! wait. Each environment that waits on you is a [`RunGate`], which goes
//! once the run moves on. A new gate pushes once to the phones under the
//! Approvals switch, time-sensitive, and keeps a row in the notification
//! log; `maxd.db` remembers it, so a restart doesn't push it again, and
//! forgets it once the gate goes, so a run that asks again at a later job
//! pushes again. There are no reminders: the bell, the badge and the card
//! hold it until it's reviewed. One you dismiss with [`dismiss`] leaves the
//! bell and the badge on every device and still waits; `maxd.db` remembers
//! that for as long as it does.
//!
//! Every device that can watch publishes a [`RunGateWatch`] saying how its
//! watch stands, so Settings shows which one watches and why the others
//! don't.
//!
//! You answer a gate from the app or a phone with [`answer`]: the device
//! that published it approves or rejects it on the forge as you, with your
//! own sign-in, never an agent. A phone may reject; it may approve only
//! where the Mac lets it do everything and
//! [`RunGateSettings::phones_approve`] is on. Once the forge takes it, a
//! [`RunReview`] stands in the gate's place and follows the run, as often
//! as the watch looks, until it ends and
//! [`RunGateSettings::finished_minutes`] after. The gate stays off until
//! the repository is read again, so a list GitHub hasn't caught up on
//! doesn't bring it back; a later job that asks again is a new gate.
//!
//! GitLab can't turn down a manual job, so turning one down leaves it
//! waiting there, where anyone may still run it. The watch remembers it in
//! `maxd.db` and shows it no more, and publishes no review, since nothing
//! moved.

pub mod source;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::notify::run_gate_notice;
use maxhq_core::pulls::cadence;
use maxhq_protocol::ids::{DeviceId, PhoneId, RunGateId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::run_gates::{
    GateAnswer, GateKind, GateOutcome, GateRun, HostWatch, JobProgress, RunGate, RunGateSettings,
    RunGateWatch, RunProgress, RunReview, RunState, WatchState, WatchedRepo, MAX_GATE_COMMENT,
    MAX_GATE_JOBS,
};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::{params, Connection};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::Notify;
use tracing::{debug, info, warn};

use self::source::{Found, GateSource, Held, Reach, Refusal, RunStanding};
use crate::db::Db;
use crate::forge::ForgeError;
use crate::hub::{default_settings, Hub};
use crate::notices::{self, Raised};
use crate::secrets::Fetched;

/// The refusal for an answer on a device that doesn't watch.
const NOT_WATCHING: &str =
    "This device doesn't watch for runs that wait on you, so it can't answer one.";

/// The refusal for Approve from a phone the Mac doesn't let do everything.
const PHONE_NEEDS_SWITCH: &str = concat!(
    "To approve from the phone, turn on Let this phone do everything for this device in ",
    maxhq_core::the_computer!(),
    "'s Settings, under Phones. Reject works from any paired phone."
);

/// The refusal for Approve from a phone where Settings say phones don't.
const PHONES_DONT_APPROVE: &str = concat!(
    "Phones don't approve runs on this device. Approve from ",
    maxhq_core::the_computer!(),
    ", or turn on Phones may approve under Settings, Notifications, Approvals."
);

/// How often the environments are read again, to find the repositories
/// that name you.
const ENVIRONMENTS_EVERY: Duration = Duration::from_secs(60 * 60);
/// How soon they're read again after a read failed.
const ENVIRONMENTS_RETRY: Duration = Duration::from_secs(5 * 60);
/// How long the watch sleeps while it doesn't watch, unless a change to
/// the settings or the sign-in wakes it first.
const LOOK_AGAIN: Duration = Duration::from_secs(10 * 60);
/// The category of a gate's push, which picks the phone's buttons: Reject
/// only, since a notification shows only part of the run. A tap opens the
/// card, where Approve is.
pub const PUSH_CATEGORY: &str = "run-gate";
/// What a gate's push names where an agent's ID would be, before the
/// gate's ID, so the phone opens the gate's card.
pub const PUSH_ABOUT: &str = "run-gate:";
/// How long a gate that went while `maxd` was down is remembered: past
/// the 35 days GitHub lets a run live, waiting included.
const REMEMBER_MS: u64 = 40 * 24 * 60 * 60 * 1000;
/// What a manual job you turned down is kept as in `run_gates`, before the
/// gate's ID: a row of its own, so it lasts as long as the job waits.
const LEFT: &str = "left:";
/// What a gate you dismissed is kept as, the same way.
const DISMISSED: &str = "dismissed:";

/// A repository kept because something of it may wait on you.
struct Watched {
    repo: RepoRef,
    /// Its environments that name you.
    environments: Vec<String>,
    /// Whether its manual jobs are watched too.
    manual_jobs: bool,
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

/// What one host's hourly look last found.
struct Swept {
    login: String,
    /// The repositories it reached then, by ID.
    repos: Vec<String>,
    /// When they're read next.
    next: Timestamp,
    /// When they were read.
    at: Timestamp,
    problem: Option<String>,
}

/// A run you answered, which the watch follows.
struct Followed {
    repo: RepoRef,
    review: RunReview,
    /// The run as a whole as last read, and the ETag it came with.
    standing: Option<(RunStanding, Option<String>)>,
    /// Its jobs as last read, and the ETag they came with.
    jobs: Option<(Vec<JobProgress>, Option<String>)>,
    /// When it's read next, or once it ended, when it goes.
    next: Timestamp,
}

/// Who answers a gate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asker {
    /// The app.
    App,
    /// A paired phone that proved its key.
    Phone {
        /// The phone.
        phone: PhoneId,
        /// Whether the Mac turned on its "Let this phone do everything"
        /// switch for this device.
        everything: bool,
    },
}

/// What came since the last look, from the answers.
enum News {
    /// A gate you answered, whose run the watch follows now.
    Answered(Box<RunReview>, RepoRef),
    /// A repository whose gates may have moved on, to read again at once.
    Recheck(String),
}

/// What the watch and the answers share.
#[derive(Default)]
struct Shared {
    /// The gates answered, with their repository's ID. The watch leaves
    /// them unpublished until it reads the repository again.
    answered: HashMap<RunGateId, String>,
    /// The manual jobs you turned down, with their repository's ID, which
    /// stay unpublished for as long as they wait.
    left: HashMap<RunGateId, String>,
    /// The gates you dismissed, with their repository's ID, for as long as
    /// they wait.
    dismissed: HashMap<RunGateId, String>,
    news: Vec<News>,
}

/// Answers the gates this device's watch publishes, from any task. The
/// watch wakes when one is answered.
#[derive(Clone)]
pub struct Answers {
    hub: Hub,
    db: Db,
    sources: Vec<Arc<dyn GateSource>>,
    shared: Arc<Mutex<Shared>>,
    wake: Arc<Notify>,
}

/// The answers of the watch `maxd` runs, once it started.
static ANSWERS: OnceLock<Answers> = OnceLock::new();

/// Answers gate `gate` as you, for `asker`, with `comment`, through the
/// watch `maxd` runs.
pub async fn answer(
    gate: RunGateId,
    answer: GateAnswer,
    comment: String,
    asker: Asker,
) -> ActionOutcome {
    match ANSWERS.get() {
        Some(answers) => {
            answers
                .answer(gate, answer, &comment, asker, Timestamp::now())
                .await
        }
        None => refused(NOT_WATCHING),
    }
}

/// Dismisses gate `gate` from the bell, the badges and the notifications,
/// or puts it back, through the watch `maxd` runs.
pub fn dismiss(gate: RunGateId, dismissed: bool) -> ActionOutcome {
    match ANSWERS.get() {
        Some(answers) => answers.dismiss(gate, dismissed, Timestamp::now()),
        None => refused(NOT_WATCHING),
    }
}

fn refused(reason: &str) -> ActionOutcome {
    ActionOutcome::Refused {
        reason: reason.to_owned(),
    }
}

fn answered(outcome: GateOutcome) -> ActionOutcome {
    ActionOutcome::RunGateAnswered { outcome }
}

fn lock(shared: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(PoisonError::into_inner)
}

/// This device's watch settings, or the defaults before any are stored.
fn settings_of(hub: &Hub) -> RunGateSettings {
    match hub.get(&EntityKey::DeviceSettings(hub.device().id)) {
        Some(Entity::DeviceSettings(settings)) => settings.run_gates,
        _ => default_settings(hub.device()).run_gates,
    }
}

/// The repository a gate is in, as the watch keyed it.
fn repo_of(gate: &RunGate) -> Option<RepoRef> {
    let host = (!gate.host.eq_ignore_ascii_case("github.com")).then_some(gate.host.as_str());
    RepoRef::at(host, &gate.repo)
}

/// The ID a gate's repository is kept by, as [`RepoRef::id`] gives it:
/// its path on github.com, and its host and path anywhere else, in lower
/// case.
fn repo_id_of(gate: &RunGate) -> String {
    if gate.host.eq_ignore_ascii_case("github.com") {
        gate.repo.to_ascii_lowercase()
    } else {
        format!("{}/{}", gate.host, gate.repo).to_ascii_lowercase()
    }
}

/// The source of the forge `forge` among `sources`.
fn source_for(sources: &[Arc<dyn GateSource>], forge: Forge) -> Option<Arc<dyn GateSource>> {
    sources
        .iter()
        .find(|source| source.forge() == forge)
        .cloned()
}

impl Answers {
    /// Answers gate `id` as you, for `asker`, with `comment`, at `now`.
    /// Only a gate this device published and still holds takes it. A
    /// phone may reject; it approves only with its switch on and this
    /// device's settings letting phones approve.
    pub async fn answer(
        &self,
        id: RunGateId,
        answer: GateAnswer,
        comment: &str,
        asker: Asker,
        now: Timestamp,
    ) -> ActionOutcome {
        let comment = comment.trim();
        if comment.chars().count() > MAX_GATE_COMMENT {
            return refused(&format!(
                "A review's comment takes at most {MAX_GATE_COMMENT} characters."
            ));
        }
        let me = self.hub.device().id;
        let gate = match self.hub.get(&EntityKey::RunGate(id)) {
            Some(Entity::RunGate(gate)) if gate.device == me => gate,
            _ => {
                // Answered here before, as from another window or phone.
                let reviewed = self.hub.get(&EntityKey::RunReview(id)).is_some();
                return answered(if reviewed {
                    GateOutcome::AlreadyAnswered
                } else {
                    GateOutcome::Gone
                });
            }
        };
        if let Asker::Phone { everything, .. } = asker
            && answer == GateAnswer::Approve
        {
            if !everything {
                return refused(PHONE_NEEDS_SWITCH);
            }
            if !settings_of(&self.hub).phones_approve {
                return refused(PHONES_DONT_APPROVE);
            }
        }
        let (Some(repo), Some(source)) = (repo_of(&gate), source_for(&self.sources, gate.forge))
        else {
            return refused(&crate::forge::not_a_repo().to_string());
        };
        let said = source
            .answer(
                &repo,
                &gate.run,
                gate.kind,
                &gate.environment,
                answer,
                comment,
            )
            .await;
        let by = match said {
            Ok(by) => by,
            Err(refusal) => {
                if matches!(refusal, Refusal::AlreadyAnswered | Refusal::Gone) {
                    lock(&self.shared).news.push(News::Recheck(repo.id()));
                    self.wake.notify_one();
                }
                return match refusal {
                    Refusal::NotGranted => answered(GateOutcome::NotGranted),
                    Refusal::NotReviewer => answered(GateOutcome::NotReviewer),
                    Refusal::AlreadyAnswered => answered(GateOutcome::AlreadyAnswered),
                    Refusal::Gone => answered(GateOutcome::Gone),
                    Refusal::NotOnPlan => answered(GateOutcome::NotOnPlan),
                    Refusal::Failed(err) => refused(&err.to_string()),
                };
            }
        };
        if gate.kind == GateKind::ManualJob && answer == GateAnswer::Reject {
            return self.leave(&gate, now);
        }
        info!(
            repo = %gate.repo,
            run = gate.run.id,
            environment = %gate.environment,
            ?answer,
            "answered a run that waited on you"
        );
        let review = RunReview {
            id,
            device: me,
            gate,
            answer,
            by,
            phone: match asker {
                Asker::App => None,
                Asker::Phone { phone, .. } => Some(phone),
            },
            at: now,
            progress: None,
        };
        {
            let mut shared = lock(&self.shared);
            // A later job of the same attempt that asks again is news.
            shared.dismissed.remove(&id);
            shared.answered.insert(id, repo.id());
            shared
                .news
                .push(News::Answered(Box::new(review.clone()), repo));
        }
        self.hub.apply([
            Change::Remove {
                key: EntityKey::RunGate(id),
            },
            Change::Upsert {
                value: Entity::RunReview(review),
            },
        ]);
        self.wake.notify_one();
        answered(match answer {
            GateAnswer::Approve => GateOutcome::Approved,
            GateAnswer::Reject => GateOutcome::Rejected,
        })
    }

    /// Leaves the manual job `gate` waiting on GitLab, which can't turn one
    /// down, and shows it no more: it's remembered in `maxd.db` for as long
    /// as the job waits, and no review follows it, since nothing moved.
    fn leave(&self, gate: &RunGate, now: Timestamp) -> ActionOutcome {
        info!(
            repo = %gate.repo,
            run = gate.run.id,
            job = %gate.environment,
            "left a manual job waiting"
        );
        if let Err(err) = note(&self.db.lock(), LEFT, gate, now) {
            warn!(%err, "couldn't remember a manual job you left");
        }
        lock(&self.shared).left.insert(gate.id, repo_id_of(gate));
        self.hub.apply([Change::Remove {
            key: EntityKey::RunGate(gate.id),
        }]);
        self.wake.notify_one();
        answered(GateOutcome::Left)
    }

    /// Dismisses gate `id`, or puts it back. It stays published, saying so,
    /// and one that has moved on since needs nothing more.
    pub fn dismiss(&self, id: RunGateId, dismissed: bool, now: Timestamp) -> ActionOutcome {
        // Held throughout, so a look that publishes meanwhile sees either
        // both or neither.
        let mut shared = lock(&self.shared);
        let me = self.hub.device().id;
        let gate = match self.hub.get(&EntityKey::RunGate(id)) {
            Some(Entity::RunGate(gate)) if gate.device == me => gate,
            _ => return ActionOutcome::Done,
        };
        if gate.dismissed == dismissed {
            return ActionOutcome::Done;
        }
        let conn = self.db.lock();
        let kept = if dismissed {
            shared.dismissed.insert(id, repo_id_of(&gate));
            note(&conn, DISMISSED, &gate, now)
        } else {
            shared.dismissed.remove(&id);
            drop_note(&conn, DISMISSED, id)
        };
        drop(conn);
        if let Err(err) = kept {
            warn!(%err, "couldn't remember a run gate you dismissed");
        }
        self.hub.apply([Change::Upsert {
            value: Entity::RunGate(RunGate { dismissed, ..gate }),
        }]);
        ActionOutcome::Done
    }
}

/// What the watch keeps between looks.
pub struct Watcher {
    hub: Hub,
    db: Db,
    sources: Vec<Arc<dyn GateSource>>,
    me: DeviceId,
    /// What each host's hourly look last found, by forge and host.
    swept: HashMap<(Forge, String), Swept>,
    /// The repositories watched, by [`RepoRef::id`].
    repos: BTreeMap<String, Watched>,
    /// The gates as published, by ID.
    published: HashMap<RunGateId, RunGate>,
    /// The watch as published.
    shown: Option<RunGateWatch>,
    /// The runs you answered, by their gate's ID.
    following: BTreeMap<RunGateId, Followed>,
    answers: Answers,
}

/// One host a source reads, as it stands at this look.
struct Lane {
    source: Arc<dyn GateSource>,
    reach: Reach,
    state: WatchState,
}

impl Lane {
    fn key(&self) -> (Forge, String) {
        (self.source.forge(), self.reach.host.clone())
    }

    /// Your login there, while the watch on it runs.
    fn watching(&self) -> Option<&str> {
        self.reach
            .login
            .as_deref()
            .filter(|_| self.state == WatchState::Watching)
    }
}

impl Watcher {
    /// A watch that hasn't looked yet, on one forge.
    #[cfg(test)]
    pub fn new(hub: Hub, db: Db, source: Arc<dyn GateSource>) -> Self {
        Self::with_sources(hub, db, vec![source])
    }

    /// A watch that hasn't looked yet, on every forge of `sources`. It
    /// remembers the manual jobs you left and the gates you dismissed from
    /// before a restart.
    pub fn with_sources(hub: Hub, db: Db, sources: Vec<Arc<dyn GateSource>>) -> Self {
        let me = hub.device().id;
        let shared = Shared {
            left: noted(&db, LEFT),
            dismissed: noted(&db, DISMISSED),
            ..Shared::default()
        };
        let answers = Answers {
            hub: hub.clone(),
            db: db.clone(),
            sources: sources.clone(),
            shared: Arc::new(Mutex::new(shared)),
            wake: Arc::default(),
        };
        Self {
            hub,
            db,
            sources,
            me,
            swept: HashMap::new(),
            repos: BTreeMap::new(),
            published: HashMap::new(),
            shown: None,
            following: BTreeMap::new(),
            answers,
        }
    }

    /// What answers the gates this watch publishes.
    pub fn answers(&self) -> Answers {
        self.answers.clone()
    }

    /// This device's watch settings, or the defaults before any are
    /// stored.
    fn settings(&self) -> RunGateSettings {
        settings_of(&self.hub)
    }

    /// Takes in what the answers did since the last look: runs to follow,
    /// and repositories to read again at once.
    fn take_news(&mut self, now: Timestamp) {
        let news = std::mem::take(&mut lock(&self.answers.shared).news);
        for news in news {
            let key = match news {
                News::Answered(review, repo) => {
                    let key = repo.id();
                    self.published.remove(&review.id);
                    // A later job of the same attempt that asks again, even
                    // before the next read, is a new gate and pushes again.
                    let conn = self.db.lock();
                    if let Err(err) = drop_note(&conn, "", review.id)
                        .and_then(|()| drop_note(&conn, DISMISSED, review.id))
                    {
                        warn!(%err, "couldn't forget a run gate you answered");
                    }
                    drop(conn);
                    self.following.insert(
                        review.id,
                        Followed {
                            repo,
                            review: *review,
                            standing: None,
                            jobs: None,
                            next: now,
                        },
                    );
                    key
                }
                News::Recheck(key) => key,
            };
            if let Some(watched) = self.repos.get_mut(&key) {
                watched.etag = None;
                watched.next = now;
                // What holds each run is read again, whatever the list says.
                for run in watched.runs.values_mut() {
                    run.updated.clear();
                }
            }
        }
        // A manual job left since the last look is no longer published.
        let left = lock(&self.answers.shared).left.clone();
        self.published.retain(|id, _| !left.contains_key(id));
    }

    /// Each host every source reads, and how the watch on it stands with
    /// `settings`.
    async fn lanes(&self, settings: &RunGateSettings) -> Vec<Lane> {
        let mut lanes = Vec::new();
        for source in &self.sources {
            for reach in source.reach().await {
                let state = state_of(settings, &reach);
                lanes.push(Lane {
                    source: source.clone(),
                    reach,
                    state,
                });
            }
        }
        lanes
    }

    /// Looks for runs that wait, and follows the runs you answered, as far
    /// as is due at `now`, publishes what changed, and says how long until
    /// the next look.
    pub async fn look(&mut self, now: Timestamp) -> Duration {
        self.take_news(now);
        let settings = self.settings();
        let lanes = self.lanes(&settings).await;
        let watched: HashSet<(Forge, String)> = lanes
            .iter()
            .filter(|lane| lane.watching().is_some())
            .map(Lane::key)
            .collect();
        let before = self.repos.len();
        self.repos
            .retain(|_, repo| watched.contains(&(repo.repo.forge(), repo.repo.host().to_owned())));
        self.swept.retain(|key, _| watched.contains(key));
        if self.repos.len() < before {
            info!(
                left = before - self.repos.len(),
                "stopped watching some repos for runs that wait on you"
            );
        }
        {
            let repos = &self.repos;
            lock(&self.answers.shared)
                .answered
                .retain(|_, key| repos.contains_key(key));
        }
        for lane in &lanes {
            if let Some(login) = lane.watching() {
                self.sweep(lane, login, now).await;
            }
        }
        let every = Duration::from_secs(u64::from(settings.every_seconds));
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
            let lane = lanes
                .iter()
                .find(|lane| lane.key() == (watched.repo.forge(), watched.repo.host().to_owned()));
            let Some((lane, login)) = lane.and_then(|lane| Some((lane, lane.watching()?))) else {
                continue;
            };
            if read(&*lane.source, watched, login, self.me, now).await {
                fresh.push(key.clone());
            }
            let wait = cadence::stretch(every, lane.source.pacing(&watched.repo));
            watched.next = now.after(wait);
        }
        // What a fresh read says of an answered gate holds from now on: a
        // later job that asks again is a gate again.
        lock(&self.answers.shared)
            .answered
            .retain(|_, key| !fresh.contains(key));
        self.publish_gates(now, &fresh);
        self.publish_watch(&lanes, &settings);
        let followed = self.follow(now, &settings).await;
        let longest = if watched.is_empty() {
            LOOK_AGAIN
        } else {
            every
        };
        self.repos
            .values()
            .filter(|watched| !settings.mutes(watched.repo.host(), watched.repo.path()))
            .map(|watched| watched.next)
            .chain(self.swept.values().map(|swept| swept.next))
            .chain(followed)
            .min()
            .map_or(longest, |at| {
                Duration::from_millis(at.0.saturating_sub(now.0))
            })
            .clamp(Duration::from_secs(1), longest)
    }

    /// Reads how each run you answered stands, where that's due, publishes
    /// what changed, and takes off those that ended long enough ago.
    /// Returns when the next one is due.
    async fn follow(&mut self, now: Timestamp, settings: &RunGateSettings) -> Option<Timestamp> {
        let every = Duration::from_secs(u64::from(settings.every_seconds));
        let keep = Duration::from_secs(u64::from(settings.finished_minutes) * 60);
        let sources = self.sources.clone();
        let mut changes = Vec::new();
        let mut gone = Vec::new();
        for (id, followed) in &mut self.following {
            let ended = followed
                .review
                .progress
                .as_ref()
                .and_then(|progress| progress.ended_at);
            if let Some(ended) = ended {
                // An ended run isn't read again; its card stays a while.
                followed.next = ended.after(keep).max(followed.review.at);
                if followed.next <= now {
                    gone.push(*id);
                }
                continue;
            }
            if followed.next > now {
                continue;
            }
            let Some(source) = source_for(&sources, followed.repo.forge()) else {
                gone.push(*id);
                continue;
            };
            let run = followed.review.gate.run.clone();
            let etag = followed
                .standing
                .as_ref()
                .and_then(|(_, etag)| etag.clone());
            match source.standing(&followed.repo, &run, etag.as_deref()).await {
                Ok(Fetched::Unchanged) => {}
                Ok(Fetched::Fresh { value, etag }) => followed.standing = Some((value, etag)),
                Err(ForgeError::Refused { status: 404, .. }) => {
                    debug!(run = run.id, "a run you answered is gone");
                    gone.push(*id);
                    continue;
                }
                Err(err) => debug!(run = run.id, "couldn't read a run you answered: {err}"),
            }
            let etag = followed.jobs.as_ref().and_then(|(_, etag)| etag.clone());
            match source.jobs(&followed.repo, &run, etag.as_deref()).await {
                Ok(Fetched::Unchanged) => {}
                Ok(Fetched::Fresh { value, etag }) => followed.jobs = Some((value, etag)),
                Err(err) => debug!(
                    run = run.id,
                    "couldn't read the jobs of a run you answered: {err}"
                ),
            }
            let progress = progress_of(followed, now);
            if progress.is_some() && followed.review.progress != progress {
                followed.review.progress = progress;
                changes.push(Change::Upsert {
                    value: Entity::RunReview(followed.review.clone()),
                });
            }
            followed.next = now.after(cadence::stretch(every, source.pacing(&followed.repo)));
            if let Some(ended) = followed
                .review
                .progress
                .as_ref()
                .and_then(|progress| progress.ended_at)
            {
                followed.next = ended.after(keep).max(now);
                if keep.is_zero() {
                    gone.push(*id);
                }
            }
        }
        for id in gone {
            self.following.remove(&id);
            changes.push(Change::Remove {
                key: EntityKey::RunReview(id),
            });
        }
        if !changes.is_empty() {
            self.hub.apply(changes);
        }
        self.following.values().map(|followed| followed.next).min()
    }

    /// Looks again, when that's due, at every repository `lane` reaches:
    /// what of each may wait on `login`. Those with nothing are left out.
    async fn sweep(&mut self, lane: &Lane, login: &str, now: Timestamp) {
        let reach = &lane.reach;
        let mut keys: Vec<String> = reach.repos.iter().map(RepoRef::id).collect();
        keys.sort();
        let due = self
            .swept
            .get(&lane.key())
            .is_none_or(|swept| swept.login != login || swept.repos != keys || swept.next <= now);
        if !due {
            return;
        }
        let forge = lane.source.forge();
        let mut before: BTreeMap<String, Watched> = BTreeMap::new();
        let ids: Vec<String> = self
            .repos
            .iter()
            .filter(|(_, watched)| {
                watched.repo.forge() == forge && watched.repo.host() == reach.host
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            if let Some(watched) = self.repos.remove(&id) {
                before.insert(id, watched);
            }
        }
        let mut problem = None;
        for repo in &reach.repos {
            let key = repo.id();
            let was = before.remove(&key);
            match lane.source.sweep(repo, login).await {
                Ok(None) => {}
                Ok(Some(Found {
                    environments,
                    manual_jobs,
                })) => {
                    let watched = was.unwrap_or_else(|| Watched {
                        repo: repo.clone(),
                        environments: Vec::new(),
                        manual_jobs: false,
                        etag: None,
                        next: now,
                        runs: BTreeMap::new(),
                        problem: None,
                    });
                    self.repos.insert(
                        key,
                        Watched {
                            environments,
                            manual_jobs,
                            ..watched
                        },
                    );
                }
                Err(err) => {
                    debug!(%repo, "couldn't look at the repo: {err}");
                    if !matches!(err, ForgeError::NoReader(_)) {
                        problem = Some(err.to_string());
                    }
                    if let Some(was) = was {
                        self.repos.insert(key, was);
                    }
                }
            }
        }
        let wait = if problem.is_some() {
            ENVIRONMENTS_RETRY
        } else {
            ENVIRONMENTS_EVERY
        };
        info!(
            host = %reach.host,
            repos = self
                .repos
                .values()
                .filter(|watched| watched.repo.host() == reach.host)
                .count(),
            of = reach.repos.len(),
            "looked for repos with runs that may wait on you"
        );
        self.swept.insert(
            lane.key(),
            Swept {
                login: login.to_owned(),
                repos: keys,
                next: now.after(wait),
                at: now,
                problem,
            },
        );
    }

    /// Publishes the gates every repository holds now, the muted ones and
    /// the manual jobs you left out, removes those that went, and
    /// announces each new one. The rows of gates that went in the
    /// repositories in `fresh`, read just now, are forgotten, and so are
    /// the manual jobs you left that no longer wait.
    fn publish_gates(&mut self, now: Timestamp, fresh: &[String]) {
        let settings = self.settings();
        // Held until they're published, so a gate you dismiss meanwhile isn't
        // published as it was.
        let answers = self.answers.clone();
        let mut shared = lock(&answers.shared);
        let (answered, left, dismissed) = {
            // A manual job you left and a gate you dismissed that a fresh
            // read no longer finds are forgotten: it ran, or its pipeline
            // ended.
            let read: HashSet<RunGateId> = self
                .repos
                .iter()
                .filter(|(key, _)| fresh.contains(key))
                .flat_map(|(_, watched)| watched.runs.values())
                .flat_map(|run| run.gates.iter().map(|gate| gate.id))
                .collect();
            let waits =
                |id: &RunGateId, key: &mut String| read.contains(id) || !fresh.contains(key);
            shared.left.retain(waits);
            shared.dismissed.retain(waits);
            let answered: HashSet<RunGateId> = shared.answered.keys().copied().collect();
            let left: HashSet<RunGateId> = shared.left.keys().copied().collect();
            let dismissed: HashSet<RunGateId> = shared.dismissed.keys().copied().collect();
            (answered, left, dismissed)
        };
        let gates: HashMap<RunGateId, RunGate> = self
            .repos
            .values()
            .filter(|watched| !settings.mutes(watched.repo.host(), watched.repo.path()))
            .flat_map(|watched| watched.runs.values())
            .flat_map(|run| run.gates.iter().cloned())
            .filter(|gate| !answered.contains(&gate.id) && !left.contains(&gate.id))
            .map(|gate| {
                let dismissed = dismissed.contains(&gate.id);
                (gate.id, RunGate { dismissed, ..gate })
            })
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
        drop(shared);
        self.published = gates;
        new.sort_by_key(|gate| (gate.since, gate.id));
        for gate in &new {
            self.announce(gate, now);
        }
        if !fresh.is_empty() {
            // A gate left or muted still waits, so its row stays and it
            // isn't pushed again.
            let kept: HashSet<String> = self
                .repos
                .iter()
                .filter(|(key, _)| fresh.contains(key))
                .flat_map(|(_, watched)| watched.runs.values())
                .flat_map(|run| run.gates.iter())
                .flat_map(|gate| {
                    let id = gate.id.to_string();
                    let left = left.contains(&gate.id).then(|| format!("{LEFT}{id}"));
                    let dismissed =
                        (dismissed.contains(&gate.id)).then(|| format!("{DISMISSED}{id}"));
                    std::iter::once(id).chain(left).chain(dismissed)
                })
                .chain(self.published.keys().map(ToString::to_string))
                .collect();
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

    /// Publishes how the watch stands, when that changed: GitHub's in the
    /// watch's own fields, as before other forges, and each other host's
    /// in its hosts.
    fn publish_watch(&mut self, lanes: &[Lane], settings: &RunGateSettings) {
        let github = lanes
            .iter()
            .find(|lane| lane.source.forge() == Forge::Github);
        let state = github.map_or(WatchState::NoApp, |lane| lane.state);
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
                manual_jobs: watched.manual_jobs,
            })
            .collect();
        let problem_of = |forge: Forge, host: &str| {
            self.swept
                .get(&(forge, host.to_owned()))
                .and_then(|swept| swept.problem.clone())
                .or_else(|| {
                    self.repos
                        .values()
                        .filter(|watched| {
                            watched.repo.forge() == forge && watched.repo.host() == host
                        })
                        .find_map(|watched| watched.problem.clone())
                })
        };
        let checked_at = |forge: Forge, host: &str| {
            self.swept
                .get(&(forge, host.to_owned()))
                .map(|swept| swept.at)
        };
        let mut not_granted = github.map_or_else(Vec::new, |lane| lane.reach.not_granted.clone());
        not_granted.sort_by_key(|account| account.to_ascii_lowercase());
        not_granted.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        let github_host = Forge::Github.host();
        let hosts = lanes
            .iter()
            .filter(|lane| lane.source.forge() != Forge::Github)
            .map(|lane| {
                let (forge, host) = lane.key();
                let on = lane.state == WatchState::Watching;
                HostWatch {
                    forge,
                    state: lane.state,
                    login: lane.reach.login.clone(),
                    read_only: lane.reach.read_only,
                    checked_at: checked_at(forge, &host),
                    problem: problem_of(forge, &host).filter(|_| on),
                    host,
                }
            })
            .collect();
        let watch = RunGateWatch {
            device: self.me,
            state,
            login: github.and_then(|lane| lane.reach.login.clone()),
            repos,
            not_granted: if watching { not_granted } else { Vec::new() },
            checked_at: checked_at(Forge::Github, github_host),
            problem: problem_of(Forge::Github, github_host).filter(|_| watching),
            hosts,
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

/// Remembers in `maxd.db` that you did what `mark` says with `gate`.
fn note(conn: &Connection, mark: &str, gate: &RunGate, now: Timestamp) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT OR REPLACE INTO run_gates (id, repo, at) VALUES (?1, ?2, ?3)",
        params![format!("{mark}{}", gate.id), repo_id_of(gate), now.0 as i64],
    )?;
    Ok(())
}

/// Forgets what `mark` says of gate `id`.
fn drop_note(conn: &Connection, mark: &str, id: RunGateId) -> rusqlite::Result<()> {
    conn.execute(
        "DELETE FROM run_gates WHERE id = ?1",
        params![format!("{mark}{id}")],
    )?;
    Ok(())
}

/// The gates `maxd.db` remembers under `mark`, with their repository's ID.
fn noted(db: &Db, mark: &str) -> HashMap<RunGateId, String> {
    let conn = db.lock();
    let read = conn
        .prepare("SELECT id, repo FROM run_gates WHERE id LIKE ?1 || '%'")
        .and_then(|mut query| {
            query
                .query_map(params![mark], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<(String, String)>>>()
        });
    match read {
        Ok(rows) => rows
            .into_iter()
            .filter_map(|(id, repo)| Some((id.strip_prefix(mark)?.parse().ok()?, repo)))
            .collect(),
        Err(err) => {
            warn!(%err, "couldn't read the run gates you left or dismissed");
            HashMap::new()
        }
    }
}

/// How a run you answered stands, from what was last read of it, none
/// before anything was. One that ended says when, as the forge said, else
/// when the watch saw it.
fn progress_of(followed: &Followed, now: Timestamp) -> Option<RunProgress> {
    let standing = followed.standing.as_ref().map(|(standing, _)| *standing);
    let jobs = followed.jobs.as_ref().map(|(jobs, _)| jobs.as_slice());
    if standing.is_none() && jobs.is_none() {
        return None;
    }
    let state = standing.map_or(RunState::Unknown, |standing| standing.state);
    let jobs = jobs.unwrap_or_default();
    let ended_at = state.ended().then(|| {
        standing
            .and_then(|standing| standing.ended_at)
            .or_else(|| {
                followed
                    .review
                    .progress
                    .as_ref()
                    .and_then(|progress| progress.ended_at)
            })
            .unwrap_or(now)
    });
    Some(RunProgress {
        state,
        jobs: jobs.iter().take(MAX_GATE_JOBS).cloned().collect(),
        job_count: u32::try_from(jobs.len()).unwrap_or(u32::MAX),
        ended_at,
    })
}

/// How a device's watch on one host stands with these settings and this
/// reach. Left to the default, it watches with a sign-in that may answer;
/// picked, with one that only reads too.
fn state_of(settings: &RunGateSettings, reach: &Reach) -> WatchState {
    if !settings
        .watch
        .unwrap_or(reach.login.is_some() && !reach.read_only)
    {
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
    // A manual job's name may be an environment's too, so its gate's ID
    // says which it is.
    let part = match held.kind {
        GateKind::ManualJob => format!("job:{}", held.environment),
        _ => held.environment.clone(),
    };
    let id = RunGate::id_for(me, repo.host(), repo.path(), run.id, run.attempt, &part);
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
        held_back: held.held_back,
        dismissed: false,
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
        // The repository's ID, as the watch keeps it.
        params![gate.id.to_string(), repo_id_of(gate), now.0 as i64],
    )?;
    Ok(added == 1)
}

/// Forgets the gates of the repository `key` that aren't in `kept`, since
/// they went, so asking again pushes again, and the manual jobs left there
/// that no longer wait.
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

/// Watches for runs that wait on you, for as long as `maxd` runs, and
/// takes the answers [`answer`] sends. A change to this device's settings
/// or to a credential here, or an answer, looks again at once.
pub async fn watch(hub: Hub, db: Db, sources: Vec<Arc<dyn GateSource>>) {
    let mut deltas = hub.subscribe(None).deltas;
    let mut watcher = Watcher::with_sources(hub, db, sources);
    let answers = watcher.answers();
    let wake = answers.wake.clone();
    if ANSWERS.set(answers).is_err() {
        warn!("a second watch for runs that wait started; the first one answers");
    }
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
                () = wake.notified() => break,
                () = tokio::time::sleep_until(deadline) => break,
            }
        }
    }
}
