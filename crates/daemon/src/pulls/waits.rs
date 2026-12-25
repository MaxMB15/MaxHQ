// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The PRs you had their forge merge by themselves, with "Merge when
//! checks pass".
//!
//! You said yes to the commits you saw, and a forge checks those only as
//! it takes the request. GitHub goes on with commits pushed later, unless
//! whoever pushed them may not write to the repository, and an agent
//! pushes as you. GitLab turns it off at any new commit. So the device
//! that did it for you keeps each one as a [`MergeWait`], looks at the PR
//! every [`LOOK_EVERY`], and once its head moves turns the merge off and
//! tells you. Commits whose checks all pass between two looks merge before
//! that, which it tells you too.

use std::collections::BTreeMap;
use std::future::Future;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::notify::{merge_wait_notice, merge_wait_target};
use maxhq_core::pulls::{self, cadence};
use maxhq_protocol::ids::MergeWaitId;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::pulls::{MergeWait, MergeWaitState, PullAction, PullKey, PullState};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use rusqlite::params;
use tokio::sync::Notify;
use tracing::{debug, info, warn};

use super::source::{self, PullSource};
use crate::db::Db;
use crate::forge::{self, ForgeError};
use crate::hub::Hub;
use crate::notices::{self, Raised};
use crate::secrets::UserToken;

/// How often a PR that merges by itself is looked at. A look that finds
/// nothing new costs nothing against GitHub's rate limit.
const LOOK_EVERY: Duration = Duration::from_secs(10);
/// The longest a low rate limit stretches that.
const LOOK_AT_LEAST: Duration = Duration::from_secs(60);
/// How long a forge may take to show that it merges a PR by itself.
const SETTLES: Duration = Duration::from_secs(60);
/// How long what became of one stays on the PR.
const SHOWN: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// How long the watch sleeps with nothing to look at, unless you leave it
/// a merge first.
const IDLE: Duration = Duration::from_secs(60 * 60);

/// Gives your sign-in for a repository, as [`forge::you`] does.
type You = fn(RepoRef) -> BoxFuture<'static, Result<UserToken, ForgeError>>;

/// The waits this device keeps: in `maxd.db`, so a restart goes on
/// watching, and with every client.
pub struct Waits {
    hub: Hub,
    db: Db,
    you: You,
    kept: Mutex<Kept>,
    wake: Notify,
}

/// The waits by ID, each with whether the forge took it.
type Kept = BTreeMap<MergeWaitId, Held>;

/// One wait, and until the forge took it, why that's in doubt.
struct Held {
    wait: MergeWait,
    doubt: Option<Doubt>,
}

/// A wait nobody knows the forge took: it was asked and hasn't answered, or
/// it refused, which it also seems to when only its answer got lost.
struct Doubt {
    /// What the PR had before, which stands again if the forge didn't.
    before: Option<MergeWait>,
    refused: bool,
}

/// The waits `maxd` watches, once it started.
static WAITS: OnceLock<Arc<Waits>> = OnceLock::new();

/// The waits `maxd` watches, if it does.
pub fn here() -> Option<&'static Waits> {
    WAITS.get().map(|waits| &**waits)
}

/// Watches the PRs that merge by themselves for as long as `maxd` runs.
pub async fn watch(hub: Hub, db: Db) {
    let waits = Arc::new(Waits::open(hub, db, |repo| {
        Box::pin(async move { forge::you(&repo).await })
    }));
    if WAITS.set(waits.clone()).is_err() {
        return;
    }
    loop {
        let source = source::here();
        let every = match &source {
            Some(source) => waits.every(&**source),
            None => IDLE,
        };
        let _ = tokio::time::timeout(every, waits.wake.notified()).await;
        if let Some(source) = source::here() {
            waits.pass(&*source, Timestamp::now()).await;
        }
    }
}

/// Whether a PR in this state is still looked at.
fn watched(state: &MergeWaitState) -> bool {
    matches!(
        state,
        MergeWaitState::Waiting | MergeWaitState::StillOn { .. }
    )
}

impl Waits {
    /// The waits `db` keeps, published through `hub`.
    fn open(hub: Hub, db: Db, you: You) -> Self {
        let kept = match load(&db) {
            Ok(kept) => kept,
            Err(err) => {
                warn!(%err, "couldn't load the PRs that merge by themselves");
                BTreeMap::new()
            }
        };
        hub.apply(kept.values().map(|held| Change::Upsert {
            value: Entity::MergeWait(held.wait.clone()),
        }));
        Self {
            hub,
            db,
            you,
            kept: Mutex::new(kept),
            wake: Notify::new(),
        }
    }

    fn kept(&self) -> MutexGuard<'_, Kept> {
        self.kept.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How long until the next look.
    fn every(&self, source: &dyn PullSource) -> Duration {
        let kept = self.kept();
        let looked_at = kept.values().filter(|held| watched(&held.wait.now));
        looked_at
            .filter_map(|held| pulls::repo_of(&held.wait.pull))
            .map(|repo| cadence::stretch(LOOK_EVERY, source.pacing(&repo)).min(LOOK_AT_LEAST))
            .max()
            .unwrap_or(IDLE)
    }

    /// Runs `act`, which does `action` to the PR `pull` at the head `sha`,
    /// and keeps up with what that means for its wait. One that begins is
    /// stored before the forge hears of it, so a `maxd` that ends in between
    /// still watches it, and shows once the forge took it. After a refusal,
    /// a later look settles whether it did.
    pub async fn around(
        &self,
        pull: PullKey,
        action: &PullAction,
        sha: &str,
        act: impl Future<Output = ActionOutcome>,
    ) -> ActionOutcome {
        let device = self.hub.device().id;
        let id = MergeWait::id_for(device, &pull);
        let begins = matches!(action, PullAction::AutoMerge { method: Some(_) });
        if begins {
            let now = Timestamp::now();
            let wait = MergeWait {
                id,
                device,
                pull,
                title: String::new(),
                head_sha: sha.to_owned(),
                at: now,
                now: MergeWaitState::Waiting,
                changed_at: now,
            };
            self.begin(wait);
        }
        let outcome = act.await;
        let ends = matches!(action, PullAction::AutoMerge { method: None });
        match &outcome {
            ActionOutcome::PullMerged { .. } => self.forget(&mut self.kept(), id),
            ActionOutcome::Done if begins => self.took(id),
            ActionOutcome::Done if ends => self.forget(&mut self.kept(), id),
            _ if begins => self.refused(id),
            _ => {}
        }
        self.wake.notify_one();
        outcome
    }

    /// Looks at each PR that still waits, and lets go of what became of the
    /// others after [`SHOWN`].
    async fn pass(&self, source: &dyn PullSource, now: Timestamp) {
        // One the forge is being asked about now isn't settled yet.
        let kept: Vec<(MergeWait, bool)> = self
            .kept()
            .values()
            .filter(|held| held.doubt.as_ref().is_none_or(|doubt| doubt.refused))
            .map(|held| (held.wait.clone(), held.doubt.is_some()))
            .collect();
        for (wait, refused) in kept {
            if refused && !self.took_after_all(source, &wait, now).await {
                continue;
            }
            let next = if watched(&wait.now) {
                match self.look(source, &wait, now).await {
                    Ok(next) => next,
                    Err(err) => {
                        debug!(repo = %wait.pull.repo, number = wait.pull.number, "couldn't look at a PR that merges by itself: {err}");
                        continue;
                    }
                }
            } else if now < wait.changed_at.after(SHOWN) {
                continue;
            } else {
                None
            };
            self.settle(&wait, next, now);
        }
    }

    /// What `wait` is now, or none once it's over: the PR merged as you saw
    /// it, closed, or someone turned the merge off.
    async fn look(
        &self,
        source: &dyn PullSource,
        wait: &MergeWait,
        now: Timestamp,
    ) -> Result<Option<MergeWait>, ForgeError> {
        let Some(repo) = pulls::repo_of(&wait.pull) else {
            return Ok(None);
        };
        let number = wait.pull.number;
        let standing = source.standing(&repo, number).await?;
        let as_is = MergeWait {
            title: standing.title,
            ..wait.clone()
        };
        let became = |state| {
            Some(MergeWait {
                now: state,
                changed_at: now,
                ..as_is.clone()
            })
        };
        let moved = standing.head_sha != wait.head_sha;
        Ok(match standing.state {
            PullState::Merged if moved => became(MergeWaitState::MergedUnseen),
            PullState::Merged | PullState::Closed => None,
            PullState::Open if !moved => {
                let off = !standing.waits && now >= wait.at.after(SETTLES);
                (!off).then_some(as_is)
            }
            PullState::Open if !standing.waits => {
                became(MergeWaitState::TurnedOff { by_forge: true })
            }
            PullState::Open => {
                let turned = match (self.you)(repo.clone()).await {
                    Ok(user) => {
                        let sha = &standing.head_sha;
                        source.auto_merge(&user, &repo, number, None, sha).await
                    }
                    Err(err) => Err(err),
                };
                match turned {
                    Ok(()) => {
                        source.forget(&repo, Some(number));
                        became(MergeWaitState::TurnedOff { by_forge: false })
                    }
                    // Said once, and tried again at each look.
                    Err(_) if wait.now != MergeWaitState::Waiting => Some(as_is),
                    Err(err) => match source.standing(&repo, number).await?.state {
                        PullState::Open => became(MergeWaitState::StillOn {
                            reason: err.to_string(),
                        }),
                        // It merged or closed meanwhile, as the next look
                        // says.
                        _ => Some(as_is),
                    },
                }
            }
        })
    }

    /// Takes what a look found of `was`, unless you did something to the PR
    /// meanwhile, and tells you when new commits arrived.
    fn settle(&self, was: &MergeWait, next: Option<MergeWait>, now: Timestamp) {
        {
            let mut kept = self.kept();
            let same = kept.get(&was.id).is_some_and(|held| held.wait == *was);
            if !same || next.as_ref() == Some(was) {
                return;
            }
            match &next {
                Some(next) => self.keep(&mut kept, next.clone()),
                None => self.forget(&mut kept, was.id),
            }
        }
        let Some(next) = next.filter(|next| next.now != was.now) else {
            return;
        };
        let Some(notification) = merge_wait_notice(&next) else {
            return;
        };
        info!(repo = %next.pull.repo, number = next.pull.number, now = ?next.now, "new commits on a PR that merges by itself");
        let target = merge_wait_target(next.id);
        let raised = Raised::merge_wait(&notification.title, &notification.body, next, now);
        if let Err(err) = notices::record(&self.db.lock(), &raised) {
            warn!(%err, "couldn't keep a notice about new commits");
        }
        crate::push::announce(&notification, target, PushKind::RunGate);
    }

    /// Stores `wait`, which the forge is asked for next.
    fn begin(&self, wait: MergeWait) {
        let mut kept = self.kept();
        self.store(&wait);
        // One asked for again before the last was settled goes back to what
        // there was before both.
        let before = kept.remove(&wait.id).and_then(|held| match held.doubt {
            Some(doubt) => doubt.before,
            None => Some(held.wait),
        });
        let doubt = Some(Doubt {
            before,
            refused: false,
        });
        kept.insert(wait.id, Held { wait, doubt });
    }

    /// The forge took the wait it was asked for, which shows from now on.
    fn took(&self, id: MergeWaitId) {
        let mut kept = self.kept();
        if let Some(wait) = kept.get(&id).map(|held| held.wait.clone()) {
            self.keep(&mut kept, wait);
        }
    }

    /// The forge refused the wait it was asked for.
    fn refused(&self, id: MergeWaitId) {
        if let Some(doubt) = (self.kept().get_mut(&id)).and_then(|held| held.doubt.as_mut()) {
            doubt.refused = true;
        }
    }

    /// Whether the forge merges `wait`'s PR by itself though it seemed to
    /// refuse. When it doesn't, what there was before stands again, and
    /// nothing is said: there was nothing to turn off.
    async fn took_after_all(
        &self,
        source: &dyn PullSource,
        wait: &MergeWait,
        now: Timestamp,
    ) -> bool {
        let took = match pulls::repo_of(&wait.pull) {
            Some(repo) => match source.standing(&repo, wait.pull.number).await {
                Ok(standing) if standing.waits => true,
                // It may take the forge a moment to show it.
                Ok(_) if now >= wait.at.after(SETTLES) => false,
                // The next look asks again.
                _ => return false,
            },
            None => false,
        };
        let mut kept = self.kept();
        let Some(held) = kept.get_mut(&wait.id).filter(|held| held.wait == *wait) else {
            return false;
        };
        let before = held.doubt.take().and_then(|doubt| doubt.before);
        match before {
            _ if took => self.keep(&mut kept, wait.clone()),
            Some(before) => {
                self.store(&before);
                held.wait = before;
            }
            None => self.forget(&mut kept, wait.id),
        }
        took
    }

    fn store(&self, wait: &MergeWait) {
        if let Err(err) = store(&self.db, wait) {
            warn!(%err, "couldn't store a PR that merges by itself");
        }
    }

    /// Keeps `wait` among the locked `kept`, stores it and publishes it.
    fn keep(&self, kept: &mut Kept, wait: MergeWait) {
        self.store(&wait);
        let held = Held {
            wait: wait.clone(),
            doubt: None,
        };
        kept.insert(wait.id, held);
        self.hub.apply([Change::Upsert {
            value: Entity::MergeWait(wait),
        }]);
    }

    /// Lets go of a wait among the locked `kept`, everywhere.
    fn forget(&self, kept: &mut Kept, id: MergeWaitId) {
        if kept.remove(&id).is_none() {
            return;
        }
        let gone = self.db.lock().execute(
            "DELETE FROM merge_waits WHERE id = ?1",
            params![id.to_string()],
        );
        if let Err(err) = gone {
            warn!(%err, "couldn't forget a PR that merged by itself");
        }
        self.hub.apply([Change::Remove {
            key: EntityKey::MergeWait(id),
        }]);
    }
}

/// The stored waits. One that doesn't read is skipped.
fn load(db: &Db) -> rusqlite::Result<Kept> {
    let conn = db.lock();
    let mut query = conn.prepare("SELECT record FROM merge_waits")?;
    let rows = query.query_map([], |row| row.get::<_, String>(0))?;
    let mut kept = BTreeMap::new();
    for row in rows {
        match serde_json::from_str::<MergeWait>(&row?) {
            Ok(wait) => {
                kept.insert(wait.id, Held { wait, doubt: None });
            }
            Err(err) => warn!(%err, "couldn't read a PR that merges by itself"),
        }
    }
    Ok(kept)
}

fn store(db: &Db, wait: &MergeWait) -> rusqlite::Result<()> {
    let record = serde_json::to_string(wait)
        .map_err(|err| rusqlite::Error::ToSqlConversionFailure(Box::new(err)))?;
    db.lock().execute(
        "INSERT INTO merge_waits (id, record) VALUES (?1, ?2)
         ON CONFLICT (id) DO UPDATE SET record = excluded.record",
        params![wait.id.to_string(), record],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests;
