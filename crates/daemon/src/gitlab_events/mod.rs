// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab events: what happens in a GitLab project, for the tasks that
//! watch it. Where the device has a public address and a sign-in there
//! that may do more than read, `maxd` makes a webhook on each watched
//! project, which GitLab signs or carries a secret token on, and each
//! verified delivery goes to the tasks as GitLab sent it. Polling GitLab's
//! listings brings the same events in the same shape, at the device's
//! pace, while there's no webhook, and backs one up while there is. One
//! event heard both ways runs once.
//!
//! The tasks' problems and how each webhook stands go by the project's
//! key, its host and path in lower case, which no GitHub repository's
//! has, so GitHub's and GitLab's share one map each.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::gitlab::GitlabSettings;
use maxhq_protocol::ids::DeviceId;
use maxhq_protocol::tasks::{Task, Trigger};
use serde_json::Value;
use tokio::sync::watch;

use crate::db::Db;
use crate::hooks::Webhooks;
use crate::pulls::gitlab::GitlabReads;
use crate::secrets::{GitlabError, Secrets};
use crate::session::clock::{Clock, SystemClock};
use crate::tasks::Tasks;

pub mod doorbell;
pub mod keeper;
pub mod pollers;
pub mod store;
#[cfg(test)]
mod tests;

pub use crate::github_events::pollers::Problems;
pub use crate::github_events::{HookProblem, HookState, HookStates};

/// How long a read stays fresh in the store's cache: less than the
/// quickest poll, so each poll reads anew.
const FRESH: Duration = Duration::from_secs(30);

/// A project's key: its host and path, in lower case, as
/// [`RepoRef::id`] gives a GitLab project's.
pub fn key(host: &str, project: &str) -> String {
    format!(
        "{}/{}",
        host.to_ascii_lowercase(),
        project.to_ascii_lowercase()
    )
}

/// The project an enabled GitLab events task watches: its key, host and
/// path.
pub fn watched_by(task: &Task) -> Option<(String, &str, &str)> {
    let Trigger::GitlabEvents { host, project, .. } = &task.trigger else {
        return None;
    };
    task.enabled
        .then(|| (key(host, project), host.as_str(), project.as_str()))
}

/// What GitLab events read GitLab through.
pub trait Reads: Send + Sync {
    /// `GET path` under the REST API on the project's host, with this
    /// device's sign-in there, or `glab`'s.
    fn get<'a>(
        &'a self,
        repo: &'a RepoRef,
        path: String,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>>;

    /// How fast the project's host may be read now.
    fn pacing(&self, repo: &RepoRef) -> Budget;

    /// The device's settings for reading GitLab.
    fn settings(&self) -> GitlabSettings;
}

impl Reads for Secrets {
    fn get<'a>(
        &'a self,
        repo: &'a RepoRef,
        path: String,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        GitlabReads::get(self, repo, path, FRESH)
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        GitlabReads::pacing(self, repo)
    }

    fn settings(&self) -> GitlabSettings {
        self.gitlab_settings().in_range()
    }
}

/// What GitLab events run on.
pub struct Wiring<'a> {
    pub tasks: &'a dyn Tasks,
    /// The webhook listener the doorbell rings on, and what takes events.
    pub webhooks: Webhooks,
    /// What reads GitLab.
    pub reads: Arc<dyn Reads>,
    /// This device's webhooks on GitLab.
    pub hooks: Arc<dyn keeper::ProjectHooks>,
    pub db: Db,
    pub device: DeviceId,
}

/// Starts the pollers, the webhooks' keeper and their doorbell, and gives
/// what the tasks show: why a project can't be polled, and how its webhook
/// stands.
pub fn install(wiring: Wiring<'_>) -> (watch::Receiver<Problems>, watch::Receiver<HookStates>) {
    let Wiring {
        tasks,
        webhooks,
        reads,
        hooks,
        db,
        device,
    } = wiring;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let states = watch::Sender::new(HookStates::new());
    let pollers = pollers::start(
        tasks,
        reads,
        Arc::new(webhooks.clone()),
        db.clone(),
        clock.clone(),
        states.clone(),
    );
    let path = keeper::path(device);
    webhooks.add_doorbell(Arc::new(doorbell::GitlabDoorbell::new(
        path.clone(),
        pollers.clone(),
        hooks.clone(),
        db.clone(),
        clock.clone(),
        tasks.watch(),
        states.clone(),
    )));
    let keeper = keeper::Keeper {
        path,
        tasks: tasks.watch(),
        door: Arc::new(webhooks),
        hooks,
        db,
        states: states.clone(),
        clock,
    };
    tokio::spawn(keeper.run());
    (pollers.problems(), states.subscribe())
}

/// One map that holds what `a` and `b` say, as they change, for two
/// sources whose keys never meet, such as GitHub's and GitLab's.
pub fn merged<V>(
    mut a: watch::Receiver<BTreeMap<String, V>>,
    mut b: watch::Receiver<BTreeMap<String, V>>,
) -> watch::Receiver<BTreeMap<String, V>>
where
    V: Clone + PartialEq + Send + Sync + 'static,
{
    let both = |a: &watch::Receiver<BTreeMap<String, V>>,
                b: &watch::Receiver<BTreeMap<String, V>>| {
        let mut both = a.borrow().clone();
        both.extend(
            b.borrow()
                .iter()
                .map(|(key, value)| (key.clone(), value.clone())),
        );
        both
    };
    let sender = watch::Sender::new(both(&a, &b));
    let receiver = sender.subscribe();
    tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = a.changed() => if changed.is_err() { return },
                changed = b.changed() => if changed.is_err() { return },
                () = sender.closed() => return,
            }
            let next = both(&a, &b);
            sender.send_if_modified(|now| {
                let changed = *now != next;
                *now = next;
                changed
            });
        }
    });
    receiver
}
