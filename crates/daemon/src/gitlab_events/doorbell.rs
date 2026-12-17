// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The doorbell GitLab's project webhooks ring: this device's path, then a
//! token only that project's webhook knows, which finds the project. A
//! webhook GitLab signs is checked by its Standard Webhooks signature, over
//! the delivery's ID, time and body, and one from a GitLab older than
//! signing by its secret token, compared in constant time. A delivery that
//! can't be either is refused before its body is read.
//!
//! Once it checks out, is an event a task on the project watches, is
//! within the rate, names the project, and isn't one whose body came
//! before, the event goes to the tasks as GitLab sent it. GitLab doesn't
//! send a delivery again by itself, so one that comes before the project's
//! poller is running is still handed on. An event no task watches is
//! answered 202, since GitLab turns off a webhook that keeps failing.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

use futures::future::BoxFuture;
use hyper::StatusCode;
use maxhq_core::gitlab_events::{self, kind_of_header};
use maxhq_core::hooks::verify::{signing_key, verify_signed, Signed, SIGNED, SIGNED_ID};
use maxhq_protocol::tasks::{Task, Trigger};
use maxhq_protocol::time::Timestamp;
use serde_json::Value;
use tokio::sync::watch;
use tracing::warn;
use uuid::Uuid;

use super::keeper::ProjectHooks;
use super::pollers::Pollers;
use super::store::HookRow;
use super::{watched_by, HookStates};
use crate::agents::{hash, same_hash};
use crate::db::Db;
use crate::hooks::{Counter, Doorbell, Slot};
use crate::session::clock::Clock;

/// How many deliveries a project's webhook may ring with a minute.
pub const RATE: u32 = 120;
const RATE_SPAN_MS: u64 = 60_000;

/// The header with the secret token, sent as it is.
const TOKEN: &str = "x-gitlab-token";
/// The header naming the event.
const EVENT: &str = "x-gitlab-event";
/// The header GitLab names each delivery by, the same in each retry, from
/// before signing.
const IDEMPOTENCY: &str = "idempotency-key";

/// The doorbell.
pub struct GitlabDoorbell {
    /// The device's path, which each webhook's token follows.
    path: String,
    pollers: Pollers,
    hooks: Arc<dyn ProjectHooks>,
    db: Db,
    clock: Arc<dyn Clock>,
    tasks: watch::Receiver<Arc<[Task]>>,
    /// Where a verified delivery is noted, which slows the polls.
    states: watch::Sender<HookStates>,
    /// What each project's webhook rang with lately, by key.
    rate: Mutex<Counter<String>>,
}

impl Doorbell for GitlabDoorbell {
    fn rings(&self, path: &str) -> bool {
        self.hook_at(path).is_some()
    }

    fn admit(
        &self,
        path: &str,
        headers: &BTreeMap<String, String>,
    ) -> Result<(), (StatusCode, &'static str)> {
        let refused = Err((StatusCode::UNAUTHORIZED, "invalid_signature"));
        let Some((key, row)) = self.hook_at(path) else {
            return refused;
        };
        let given = |name: &str| {
            headers
                .get(name)
                .is_some_and(|value| !value.trim().is_empty())
        };
        if !given(EVENT) {
            return refused;
        }
        // A signed delivery is read before it's checked. One with only the
        // secret token is checked now.
        if given(SIGNED) || (!row.signed && self.token_matches(&key, headers)) {
            Ok(())
        } else {
            refused
        }
    }

    fn ring<'a>(
        &'a self,
        path: &'a str,
        headers: BTreeMap<String, String>,
        body: Vec<u8>,
    ) -> BoxFuture<'a, (StatusCode, &'static str)> {
        Box::pin(async move { self.answer(path, &headers, body) })
    }
}

impl GitlabDoorbell {
    /// A doorbell at `path` for the webhooks `hooks` keeps, handing what
    /// rings to `pollers` and noting each verified delivery in `states`.
    pub fn new(
        path: String,
        pollers: Pollers,
        hooks: Arc<dyn ProjectHooks>,
        db: Db,
        clock: Arc<dyn Clock>,
        tasks: watch::Receiver<Arc<[Task]>>,
        states: watch::Sender<HookStates>,
    ) -> Self {
        Self {
            path,
            pollers,
            hooks,
            db,
            clock,
            tasks,
            states,
            rate: Mutex::default(),
        }
    }

    /// The project whose webhook's URL is `path`, by key, with its webhook:
    /// this device's path, whole or without the prefix the Funnel may drop,
    /// then the webhook's token.
    fn hook_at(&self, path: &str) -> Option<(String, HookRow)> {
        let (at, door) = path.rsplit_once('/')?;
        let ours = at == self.path || self.path.strip_prefix("/maxhq") == Some(at);
        if !ours || door.is_empty() {
            return None;
        }
        self.db.gitlab_hook_at(&hash(door)).ok().flatten()
    }

    /// Whether `headers` carry the secret token of the webhook on the
    /// project `key` names.
    fn token_matches(&self, key: &str, headers: &BTreeMap<String, String>) -> bool {
        let Some(secrets) = self.hooks.secrets(key, false) else {
            return false;
        };
        let wanted = secrets.token.expose();
        headers.get(TOKEN).is_some_and(|given| {
            !wanted.is_empty() && same_hash(&hash(given.trim()), &hash(wanted))
        })
    }

    /// Whether a delivery to the project `key` names checks out: by its
    /// signature when it carries one, which a signed webhook's must, or
    /// else by its secret token.
    fn verified(
        &self,
        key: &str,
        row: HookRow,
        headers: &BTreeMap<String, String>,
        body: &[u8],
    ) -> bool {
        if headers.contains_key(SIGNED) {
            let Some(secrets) = self.hooks.secrets(key, false) else {
                return false;
            };
            let Some(signing) = signing_key(secrets.signing.expose()) else {
                return false;
            };
            let now = self.clock.wall().0 / 1_000;
            return matches!(
                verify_signed(&signing, headers, body, now),
                Signed::Valid { .. }
            );
        }
        !row.signed && self.token_matches(key, headers)
    }

    /// Checks one delivery and hands on its event.
    fn answer(
        &self,
        path: &str,
        headers: &BTreeMap<String, String>,
        body: Vec<u8>,
    ) -> (StatusCode, &'static str) {
        let Some((key, row)) = self.hook_at(path) else {
            return (StatusCode::UNAUTHORIZED, "invalid_signature");
        };
        if !self.verified(&key, row, headers, &body) {
            return (StatusCode::UNAUTHORIZED, "invalid_signature");
        }
        let kind = headers.get(EVENT).and_then(|event| kind_of_header(event));
        let Some(kind) = kind.filter(|kind| self.watched(&key).contains(&kind.kind)) else {
            return (StatusCode::ACCEPTED, "event_not_watched");
        };
        let now = self.clock.wall();
        let slot = self
            .rate
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take(key.clone(), now, RATE, RATE_SPAN_MS);
        match slot {
            Slot::Allowed => {}
            Slot::FirstRejected => {
                warn!(
                    project = key,
                    "a GitLab webhook rang too often, so some deliveries were dropped"
                );
                return (StatusCode::TOO_MANY_REQUESTS, "rate_limited");
            }
            Slot::Rejected => return (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        }
        let Ok(event) = serde_json::from_slice::<Value>(&body) else {
            return (StatusCode::BAD_REQUEST, "bad_body");
        };
        if event["object_kind"].as_str() != Some(kind.kind) {
            return (StatusCode::BAD_REQUEST, "bad_body");
        }
        let named = event["project"]["path_with_namespace"].as_str();
        let project = key.split_once('/').map(|(_, project)| project);
        if !named
            .zip(project)
            .is_some_and(|(named, project)| named.eq_ignore_ascii_case(project))
        {
            return (StatusCode::BAD_REQUEST, "wrong_project");
        }
        let digest = ring::digest::digest(&ring::digest::SHA256, &body);
        drop(body);
        match self.db.first_github_body(digest.as_ref(), now) {
            Ok(true) => {}
            Ok(false) => return (StatusCode::ACCEPTED, "duplicate"),
            Err(err) => {
                warn!(project = key, "couldn't note a GitLab delivery: {err}");
                return (StatusCode::SERVICE_UNAVAILABLE, "unavailable");
            }
        }
        self.delivered(&key, now);
        let delivery = delivery_id(headers);
        let pollers = self.pollers.clone();
        tokio::spawn(async move { pollers.ring(&key, event, delivery).await });
        (StatusCode::ACCEPTED, "accepted")
    }

    /// The kinds the enabled tasks on the project `key` names watch.
    fn watched(&self, key: &str) -> Vec<&'static str> {
        let tasks = self.tasks.borrow();
        let listed = tasks
            .iter()
            .filter(|task| watched_by(task).is_some_and(|(watched, ..)| watched == key))
            .filter_map(|task| match &task.trigger {
                Trigger::GitlabEvents { events, .. } => Some(events),
                _ => None,
            })
            .flatten()
            .map(String::as_str);
        gitlab_events::watched(listed)
    }

    /// Notes a verified delivery on the project `key` names.
    fn delivered(&self, key: &str, now: Timestamp) {
        self.states
            .send_if_modified(|states| match states.get_mut(key) {
                Some(state) => {
                    state.delivered = Some(now);
                    state.instant = true;
                    true
                }
                None => false,
            });
    }
}

/// The ID a delivery goes by: the one GitLab gives it, the same in each
/// retry, when it's a plain one, or else a new one.
fn delivery_id(headers: &BTreeMap<String, String>) -> String {
    [SIGNED_ID, IDEMPOTENCY]
        .iter()
        .filter_map(|name| headers.get(*name))
        .map(|id| id.trim())
        .find(|id| {
            (1..=100).contains(&id.len())
                && id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
        })
        .map_or_else(|| Uuid::now_v7().to_string(), str::to_owned)
}
