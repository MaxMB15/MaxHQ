// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Keeps this device's webhook on each GitLab project its enabled tasks
//! watch, while the device has a public address: made with your sign-in
//! there when a task needs it, its events kept in step with the tasks, and
//! deleted when the last task on the project goes or the address goes back
//! to local. A sign-in that only reads, or `glab`'s login, can't make one,
//! and the task says so and polls.
//!
//! Each webhook's URL is this device's path and a token of the webhook's
//! own, which finds the project when it rings. Its secret token and
//! signing secret sit beside that token in the secret store, and only the
//! token's SHA-256 is in the database. GitLab signs its deliveries since
//! 19.1, and a webhook it took the signing secret for is checked that way
//! alone. Hooks this device didn't make are never changed.

use std::collections::BTreeMap;
use std::sync::Arc;

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::gitlab_events;
use maxhq_protocol::ids::DeviceId;
use maxhq_protocol::tasks::{HookAddress, Task, Trigger};
use maxhq_protocol::Secret;
use tokio::sync::watch;
use tracing::{debug, warn};

use super::store::HookRow;
use super::{watched_by, HookProblem, HookState, HookStates};
use crate::agents::hash;
use crate::db::Db;
use crate::github_events::repo_hooks::{Doorway, RECHECK, RETRY};
use crate::secrets::GitlabError;
use crate::session::clock::Clock;

/// The webhook [`ProjectHooks::keep`] found or made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KeptHook {
    /// GitLab's ID for it.
    pub id: u64,
    /// Whether it was made or changed.
    pub changed: bool,
    /// Whether GitLab took its signing secret, so it signs what it sends.
    pub signed: bool,
    /// Whether GitLab turned it off after deliveries failed.
    pub off: bool,
}

/// What this device keeps for its webhook on one project.
#[derive(Clone)]
pub struct HookSecrets {
    /// The token after the device's path in the webhook's URL.
    pub door: Secret,
    /// The secret token GitLab sends with each delivery.
    pub token: Secret,
    /// The signing secret, `whsec_` and a base64 key, GitLab signs with.
    pub signing: Secret,
}

/// This device's webhooks on GitLab, managed with your sign-in there.
pub trait ProjectHooks: Send + Sync {
    /// The secrets of this device's webhook on the project `key` names,
    /// made now when `make` and there are none. None when there are none
    /// or they can't be kept.
    fn secrets(&self, key: &str, make: bool) -> Option<HookSecrets>;

    /// Makes this device's webhook on `repo`, `known` or the one already
    /// at `url`, send `kinds` to `url` with `secrets`.
    fn keep<'a>(
        &'a self,
        repo: &'a RepoRef,
        known: Option<u64>,
        url: &'a str,
        kinds: &'a [&'a str],
        secrets: &'a HookSecrets,
    ) -> BoxFuture<'a, Result<KeptHook, GitlabError>>;

    /// Deletes `hook` from `repo`. One already gone counts.
    fn remove<'a>(&'a self, repo: &'a RepoRef, hook: u64)
        -> BoxFuture<'a, Result<(), GitlabError>>;

    /// Forgets the secrets of the webhook on the project `key` names.
    fn forget(&self, key: &str);
}

/// The path GitLab's webhooks for `device` ring, which each webhook's
/// token follows.
pub fn path(device: DeviceId) -> String {
    format!("/maxhq/gitlab/{device}")
}

/// What a task shows when its project's webhook can't be made because the
/// sign-in only reads.
pub fn reads_only(host: &str) -> String {
    format!(
        "Your sign-in to {host} on this device only reads, so it can't make a webhook there, and \
         this task checks GitLab on a timer instead. Sign in again without Read only to hear of \
         events at once."
    )
}

/// What a task shows when GitLab won't let your sign-in manage the
/// project's webhooks.
pub const NOT_MAINTAINER: &str = "GitLab let your sign-in manage this project's webhooks only as \
     a Maintainer, so this task checks GitLab on a timer instead.";

/// What a task shows when GitLab turned the webhook off.
pub const TURNED_OFF: &str = "GitLab turned this project's webhook off after deliveries to this \
     device failed, so this task checks GitLab on a timer until it's on again. Check that the \
     device's address takes requests, then send a test from the webhook's page on GitLab.";

/// What keeps the webhooks.
pub struct Keeper {
    /// The device's doorbell path, which the Funnel opens.
    pub path: String,
    pub tasks: watch::Receiver<Arc<[Task]>>,
    pub door: Arc<dyn Doorway>,
    pub hooks: Arc<dyn ProjectHooks>,
    pub db: Db,
    /// How each project's webhook stands, which this keeps an entry in for
    /// each one wanted.
    pub states: watch::Sender<HookStates>,
    pub clock: Arc<dyn Clock>,
}

/// The webhooks this device should have.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Wanted {
    address: HookAddress,
    /// Each project's host, path and the kinds its hook sends, by key.
    projects: BTreeMap<String, (String, String, Vec<&'static str>)>,
}

impl Keeper {
    /// Keeps the webhooks in step with the tasks and the address, and
    /// checks them again now and then, until the tasks stop sending.
    pub async fn run(mut self) {
        let mut reach = self.door.reach();
        let mut done: Option<Wanted> = None;
        let mut due = self.clock.now();
        loop {
            let address = reach.borrow_and_update().address.clone();
            let wanted = wanted(&self.tasks.borrow_and_update(), address);
            if done.as_ref() != Some(&wanted) || self.clock.now() >= due {
                let worked = self.reconcile(&wanted).await;
                due = self.clock.now() + if worked { RECHECK } else { RETRY };
                done = Some(wanted);
            }
            tokio::select! {
                changed = self.tasks.changed() => if changed.is_err() { return },
                changed = reach.changed() => if changed.is_err() { return },
                () = self.clock.sleep_until(due) => {}
            }
        }
    }

    /// Makes GitLab's webhooks what `wanted` says, and says whether all of
    /// it worked.
    async fn reconcile(&self, wanted: &Wanted) -> bool {
        let mut worked = true;
        let made = self.db.gitlab_hook_projects().unwrap_or_else(|err| {
            warn!("couldn't list this device's GitLab webhooks: {err}");
            Vec::new()
        });
        for key in made
            .iter()
            .filter(|key| !wanted.projects.contains_key(*key))
        {
            worked &= self.remove(key).await;
        }
        self.states.send_if_modified(|states| {
            if states.keys().eq(wanted.projects.keys()) {
                return false;
            }
            states.retain(|key, _| wanted.projects.contains_key(key));
            for key in wanted.projects.keys() {
                states.entry(key.clone()).or_insert_with(HookState::default);
            }
            true
        });
        if wanted.projects.is_empty() {
            self.door.close(&self.path).await;
            return worked;
        }
        let base = match self.door.open(&self.path).await {
            Ok(base) => base,
            Err(err) => {
                warn!("couldn't open the path GitLab's webhooks ring: {err}");
                let problem = HookProblem {
                    reason: format!(
                        "Couldn't open the address GitLab sends to, so this task checks GitLab \
                         on a timer instead: {err}"
                    ),
                    link: None,
                };
                for key in wanted.projects.keys() {
                    self.show(key, Some(problem.clone()));
                }
                return false;
            }
        };
        for (key, (host, project, kinds)) in &wanted.projects {
            worked &= self.keep(key, host, project, &base, kinds).await;
        }
        worked
    }

    /// Deletes the webhook on the project `key` names, and says whether
    /// that worked or there's nothing to do for now. One on a project this
    /// device can no longer manage stays noted, with its secrets, and is
    /// tried again at each check.
    async fn remove(&self, key: &str) -> bool {
        let row = self.db.gitlab_hook(key).ok().flatten();
        let repo = key
            .split_once('/')
            .and_then(|(host, project)| RepoRef::at(Some(host), project));
        let (Some(repo), Some(row)) = (repo, row) else {
            return self.forget(key);
        };
        match self.hooks.remove(&repo, row.hook).await {
            Ok(()) => self.forget(key),
            Err(GitlabError::NotSignedIn(_) | GitlabError::ReadOnly(_)) => {
                debug!(
                    project = key,
                    "a GitLab webhook's project is out of this device's reach"
                );
                true
            }
            Err(err) => {
                warn!(project = key, "couldn't delete a GitLab webhook: {err}");
                false
            }
        }
    }

    fn forget(&self, key: &str) -> bool {
        self.hooks.forget(key);
        self.db
            .remove_gitlab_hook(key)
            .map_err(|err| {
                warn!(project = key, "couldn't forget a GitLab webhook: {err}");
            })
            .is_ok()
    }

    /// Keeps the webhook on the project `key` names and notes it. Says
    /// whether that worked.
    async fn keep(
        &self,
        key: &str,
        host: &str,
        project: &str,
        base: &str,
        kinds: &[&'static str],
    ) -> bool {
        // The poller says when this device doesn't read the host.
        let Some(repo) = RepoRef::at(Some(host), project) else {
            self.show(key, None);
            return true;
        };
        let Some(secrets) = self.hooks.secrets(key, true) else {
            let problem = HookProblem {
                reason: "This device couldn't keep the webhook's secrets, so this task checks \
                         GitLab on a timer instead."
                    .to_owned(),
                link: None,
            };
            self.show(key, Some(problem));
            return false;
        };
        let url = format!("{base}/{}", secrets.door.expose());
        let known = self.db.gitlab_hook(key).ok().flatten().map(|row| row.hook);
        let kept = match self.hooks.keep(&repo, known, &url, kinds, &secrets).await {
            Ok(kept) => kept,
            Err(err) => {
                warn!(project = key, "couldn't set up a GitLab webhook: {err}");
                self.show(key, problem(&err, host));
                return matches!(err, GitlabError::NotSignedIn(_) | GitlabError::ReadOnly(_));
            }
        };
        let row = HookRow {
            hook: kept.id,
            signed: kept.signed,
        };
        if let Err(err) = self
            .db
            .put_gitlab_hook(key, row, &hash(secrets.door.expose()))
        {
            warn!(project = key, "couldn't note a GitLab webhook: {err}");
            return false;
        }
        let off = kept.off.then(|| HookProblem {
            reason: TURNED_OFF.to_owned(),
            link: Some(format!("{}/-/hooks", repo.web_url())),
        });
        self.show(key, off);
        true
    }

    /// Shows `problem` on the project `key` names.
    fn show(&self, key: &str, problem: Option<HookProblem>) {
        self.states.send_if_modified(|states| {
            let Some(state) = states.get_mut(key) else {
                return false;
            };
            let changed = state.problem != problem;
            state.problem = problem;
            changed
        });
    }
}

/// The webhooks `tasks` need at `address`: none unless it's public.
fn wanted(tasks: &[Task], address: HookAddress) -> Wanted {
    let mut listed: BTreeMap<String, (String, String, Vec<&str>)> = BTreeMap::new();
    if address != HookAddress::Local {
        for task in tasks {
            let (Some((key, host, project)), Trigger::GitlabEvents { events, .. }) =
                (watched_by(task), &task.trigger)
            else {
                continue;
            };
            listed
                .entry(key)
                .or_insert_with(|| (host.to_ascii_lowercase(), project.to_owned(), Vec::new()))
                .2
                .extend(events.iter().map(String::as_str));
        }
    }
    let projects = listed
        .into_iter()
        .map(|(key, (host, project, events))| {
            (key, (host, project, gitlab_events::watched(events)))
        })
        .filter(|(_, (_, _, kinds))| !kinds.is_empty())
        .collect();
    Wanted { address, projects }
}

/// What a task shows when its project's webhook can't be set up, if
/// anything: a host this device doesn't read shows through polling
/// already.
fn problem(err: &GitlabError, host: &str) -> Option<HookProblem> {
    let reason = match err {
        GitlabError::NotSignedIn(_) => return None,
        GitlabError::ReadOnly(_) => reads_only(host),
        GitlabError::Refused {
            status: 403 | 404, ..
        } => NOT_MAINTAINER.to_owned(),
        err => format!(
            "Couldn't set up the webhook, so this task checks GitLab on a timer instead: {err}"
        ),
    };
    Some(HookProblem { reason, link: None })
}

/// A [`ProjectHooks`] for tests, in memory.
#[cfg(test)]
pub mod fake {
    use std::sync::Mutex;

    use super::*;

    /// A hook as the fake holds it: its ID, URL, kinds and whether it's
    /// signed.
    #[derive(Clone, Debug, PartialEq, Eq)]
    pub struct Hook {
        pub id: u64,
        pub url: String,
        pub kinds: Vec<String>,
        pub signed: bool,
    }

    /// What the fake GitLab holds and was asked.
    #[derive(Default)]
    pub struct Gitlab {
        /// Each project's hook, by the project's key.
        pub hooks: Mutex<BTreeMap<String, Hook>>,
        /// The secrets kept, by the project's key.
        pub secrets: Mutex<BTreeMap<String, HookSecrets>>,
        /// What every call answers instead, while it's set.
        pub refuse: Mutex<Option<GitlabError>>,
        /// Whether GitLab is older than signing, so a hook isn't signed.
        pub unsigned: Mutex<bool>,
        /// Whether GitLab turned the hooks off.
        pub off: Mutex<bool>,
        next: Mutex<u64>,
    }

    impl Gitlab {
        fn refused(&self) -> Result<(), GitlabError> {
            match self.refuse.lock().unwrap().clone() {
                Some(err) => Err(err),
                None => Ok(()),
            }
        }
    }

    /// Secrets the fake makes for the project `key` names.
    pub fn secrets_for(key: &str) -> HookSecrets {
        let tag = key.replace('/', "-");
        HookSecrets {
            door: Secret::new(format!("door-{tag}")),
            token: Secret::new(format!("token-{tag}")),
            // The Standard Webhooks scheme's own example key.
            signing: Secret::new("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw".to_owned()),
        }
    }

    impl ProjectHooks for Gitlab {
        fn secrets(&self, key: &str, make: bool) -> Option<HookSecrets> {
            let mut kept = self.secrets.lock().unwrap();
            if make && !kept.contains_key(key) {
                kept.insert(key.to_owned(), secrets_for(key));
            }
            kept.get(key).cloned()
        }

        fn keep<'a>(
            &'a self,
            repo: &'a RepoRef,
            known: Option<u64>,
            url: &'a str,
            kinds: &'a [&'a str],
            _: &'a HookSecrets,
        ) -> BoxFuture<'a, Result<KeptHook, GitlabError>> {
            let kept = self.refused().map(|()| {
                let signed = !*self.unsigned.lock().unwrap();
                let off = *self.off.lock().unwrap();
                let wanted = Hook {
                    id: 0,
                    url: url.to_owned(),
                    kinds: kinds.iter().map(|kind| (*kind).to_owned()).collect(),
                    signed,
                };
                let mut hooks = self.hooks.lock().unwrap();
                match hooks.get_mut(&repo.id()) {
                    Some(hook) if known == Some(hook.id) || hook.url == wanted.url => {
                        let changed = (&hook.url, &hook.kinds) != (&wanted.url, &wanted.kinds);
                        hook.url = wanted.url;
                        hook.kinds = wanted.kinds;
                        KeptHook {
                            id: hook.id,
                            changed,
                            signed: hook.signed,
                            off,
                        }
                    }
                    _ => {
                        let mut next = self.next.lock().unwrap();
                        *next += 1;
                        hooks.insert(
                            repo.id(),
                            Hook {
                                id: *next,
                                ..wanted
                            },
                        );
                        KeptHook {
                            id: *next,
                            changed: true,
                            signed,
                            off,
                        }
                    }
                }
            });
            Box::pin(std::future::ready(kept))
        }

        fn remove<'a>(
            &'a self,
            repo: &'a RepoRef,
            hook: u64,
        ) -> BoxFuture<'a, Result<(), GitlabError>> {
            let removed = self.refused().map(|()| {
                let mut hooks = self.hooks.lock().unwrap();
                if hooks.get(&repo.id()).is_some_and(|kept| kept.id == hook) {
                    hooks.remove(&repo.id());
                }
            });
            Box::pin(std::future::ready(removed))
        }

        fn forget(&self, key: &str) {
            self.secrets.lock().unwrap().remove(key);
        }
    }
}
