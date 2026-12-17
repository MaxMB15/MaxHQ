// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! One poller for each GitLab project an enabled task watches, started and
//! stopped as the tasks change. Each poll reads the listings the tasks
//! need: the project's events for pushes, tags and notes, and its merge
//! requests, issues, pipelines and releases by what changed since the last
//! read, and makes each change it sees into the event GitLab's webhook
//! would send. What happened before a listing was first read doesn't run
//! anything. A webhook delivery comes in through [`Pollers::ring`] and goes
//! the same way, and one event heard both ways runs once. GitLab counts
//! every request, so polls come at the device's pace for GitLab, slow to
//! a backstop while a webhook delivers, and wait for the rate budget.
//!
//! An issue, merge request or note runs a task that keeps to the project's
//! people only once its author's role there is read.

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::gitlab_events::{
    self, author_id, happened, issue, merge_request, noted, pair_key, pipeline, pushed, release,
    set_role, time, Kind, NO_ROLE,
};
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::tasks::{Task, Trigger};
use maxhq_protocol::time::Timestamp;
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tracing::{debug, warn};
use uuid::Uuid;

use super::store::{Cursor, Mark};
use super::{watched_by, HookStates, Problems, Reads};
use crate::db::Db;
use crate::github_events::poll::backoff;
use crate::github_events::seen::Heard;
use crate::hooks::{Deliver, Request};
use crate::pulls::gitlab::project_id;
use crate::secrets::GitlabError;
use crate::session::clock::Clock;
use crate::tasks::Tasks;

/// How long after a webhook's last delivery polls only back it up.
pub const FRESH: Duration = Duration::from_secs(60 * 60);
/// How long an author's role in a project is kept before it's read again.
const ROLE_KEPT: Duration = Duration::from_secs(10 * 60);
/// The most pages of one listing a poll reads.
const MAX_PAGES: u32 = 3;
/// The items on a page.
const PER_PAGE: usize = 50;
/// The releases a poll reads, newest first.
const RELEASES: usize = 20;
/// How long before a listing's last change it's read from again, for one
/// GitLab dated a little earlier than it showed. Marks keep what's read
/// twice from running twice.
const OVERLAP: Duration = Duration::from_secs(5 * 60);

/// What a task shows when a project's host isn't one this device reads.
pub fn not_signed_in(host: &str) -> String {
    GitlabError::NotSignedIn(host.to_owned()).to_string()
}

/// The listings a poll reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Listing {
    /// The project's events: pushes, tags and notes.
    Events,
    MergeRequests,
    Issues,
    Pipelines,
    Releases,
}

impl Listing {
    const ALL: [Self; 5] = [
        Self::Events,
        Self::MergeRequests,
        Self::Issues,
        Self::Pipelines,
        Self::Releases,
    ];

    /// Its name in a cursor.
    fn key(self) -> &'static str {
        match self {
            Self::Events => "events",
            Self::MergeRequests => "merge_requests",
            Self::Issues => "issues",
            Self::Pipelines => "pipelines",
            Self::Releases => "releases",
        }
    }

    /// Whether it shows events of `kind`.
    fn shows(self, kind: &str) -> bool {
        match self {
            Self::Events => matches!(kind, "push" | "tag_push" | "note"),
            Self::MergeRequests => kind == "merge_request",
            Self::Issues => kind == "issue",
            Self::Pipelines => kind == "pipeline",
            Self::Releases => kind == "release",
        }
    }

    /// The listings that show `kinds`.
    fn needed(kinds: &[&str]) -> Vec<Self> {
        Self::ALL
            .into_iter()
            .filter(|listing| kinds.iter().any(|kind| listing.shows(kind)))
            .collect()
    }

    /// Its page `page` for the project `id`, of what changed after `after`.
    fn path(self, id: &str, after: Option<&str>, page: u32) -> String {
        let after = after
            .map(|after| format!("&updated_after={}", encoded(after)))
            .unwrap_or_default();
        let page = format!("per_page={PER_PAGE}&page={page}");
        match self {
            Self::Events => format!("/projects/{id}/events?sort=desc&{page}"),
            Self::MergeRequests => format!(
                "/projects/{id}/merge_requests?state=all&order_by=updated_at&sort=desc&{page}{after}"
            ),
            Self::Issues => format!(
                "/projects/{id}/issues?scope=all&order_by=updated_at&sort=desc&{page}{after}"
            ),
            Self::Pipelines => {
                format!("/projects/{id}/pipelines?order_by=updated_at&sort=desc&{page}{after}")
            }
            Self::Releases => format!(
                "/projects/{id}/releases?order_by=created_at&sort=desc&per_page={RELEASES}"
            ),
        }
    }
}

/// `text` for a query string.
fn encoded(text: &str) -> String {
    url::form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

/// What the pollers share.
struct Shared {
    tasks: watch::Receiver<Arc<[Task]>>,
    reads: Arc<dyn Reads>,
    deliver: Arc<dyn Deliver>,
    db: Db,
    clock: Arc<dyn Clock>,
    problems: watch::Sender<Problems>,
    /// How each project's webhook stands, which paces its polls.
    hooks: watch::Sender<HookStates>,
    /// Each running poller, by its project's key.
    pollers: Mutex<HashMap<String, Arc<Poller>>>,
}

/// The running pollers, which the webhook doorbell hands events to.
/// Clones share them.
#[derive(Clone)]
pub struct Pollers {
    shared: Arc<Shared>,
}

/// Starts polling for `tasks`' GitLab events tasks, reading through
/// `reads` and handing each new event to `deliver`. It stops when `tasks`
/// stops sending. A project whose webhook in `hooks` delivers is polled
/// less.
pub fn start(
    tasks: &dyn Tasks,
    reads: Arc<dyn Reads>,
    deliver: Arc<dyn Deliver>,
    db: Db,
    clock: Arc<dyn Clock>,
    hooks: watch::Sender<HookStates>,
) -> Pollers {
    let shared = Arc::new(Shared {
        tasks: tasks.watch(),
        reads,
        deliver,
        db,
        clock,
        problems: watch::Sender::new(Problems::new()),
        hooks,
        pollers: Mutex::default(),
    });
    tokio::spawn(run(shared.clone(), tasks.watch()));
    Pollers { shared }
}

impl Pollers {
    /// Which projects can't be polled, and why.
    pub fn problems(&self) -> watch::Receiver<Problems> {
        self.shared.problems.subscribe()
    }

    /// Hands `body`, a verified webhook delivery `delivery` from the
    /// project `key` names, to the tasks that watch it, as a poll would.
    pub async fn ring(&self, key: &str, body: Value, delivery: String) {
        let existing = lock(&self.shared.pollers).get(key).cloned();
        let poller = match existing {
            Some(poller) => poller,
            // While maxd starts or a task is turned on, the project may
            // have no poller yet, and GitLab doesn't send a delivery
            // again, so one is made for this event.
            None => {
                let tasks = self.shared.tasks.borrow().clone();
                let Some((_, host, project)) = tasks
                    .iter()
                    .filter_map(watched_by)
                    .find(|(watched, ..)| watched == key)
                else {
                    return;
                };
                Poller::new(self.shared.clone(), key.to_owned(), host, project)
            }
        };
        let at = happened(&body).unwrap_or_else(|| self.shared.clock.wall());
        poller.hand(body, at, Heard::Hooked, delivery).await;
    }
}

/// Keeps one poller running for each watched project.
async fn run(shared: Arc<Shared>, mut tasks: watch::Receiver<Arc<[Task]>>) {
    let mut running: HashMap<String, JoinHandle<()>> = HashMap::new();
    loop {
        let projects = watched(&tasks.borrow_and_update());
        let gone: Vec<String> = running
            .keys()
            .filter(|key| !projects.contains_key(*key))
            .cloned()
            .collect();
        for key in gone {
            lock(&shared.pollers).remove(&key);
            if let Some(poller) = running.remove(&key) {
                poller.abort();
                let _ = poller.await;
            }
            // Turning a task on again starts from then, not from here.
            if let Err(err) = shared.db.remove_gitlab_cursor(&key) {
                warn!(project = key, "couldn't forget a GitLab cursor: {err}");
            }
            shared
                .problems
                .send_if_modified(|problems| problems.remove(&key).is_some());
        }
        for (key, (host, project)) in projects {
            if let Entry::Vacant(entry) = running.entry(key) {
                let poller = Poller::new(shared.clone(), entry.key().clone(), &host, &project);
                lock(&shared.pollers).insert(entry.key().clone(), poller.clone());
                entry.insert(tokio::spawn(poller.poll()));
            }
        }
        if tasks.changed().await.is_err() {
            break;
        }
    }
    lock(&shared.pollers).clear();
    for poller in running.into_values() {
        poller.abort();
    }
}

/// The projects enabled tasks watch, by key, with each one's host and
/// path.
fn watched(tasks: &[Task]) -> HashMap<String, (String, String)> {
    tasks
        .iter()
        .filter_map(watched_by)
        .map(|(key, host, project)| (key, (host.to_owned(), project.to_owned())))
        .collect()
}

/// Whether `task` takes events of `kind` from the project `key` names.
fn takes(task: &Task, key: &str, kind: &str) -> bool {
    let Trigger::GitlabEvents { events, .. } = &task.trigger else {
        return false;
    };
    watched_by(task).is_some_and(|(watched, ..)| watched == key)
        && events.iter().any(|listed| listed == kind)
}

/// Whether `task` keeps to some roles, so its events need their author's.
fn keeps_to_roles(task: &Task) -> bool {
    matches!(&task.trigger, Trigger::GitlabEvents { rules, .. } if !rules.authors.is_empty())
}

/// An event a listing showed, with when it happened.
struct Found {
    body: Value,
    at: u64,
}

/// One project's poller.
struct Poller {
    shared: Arc<Shared>,
    key: String,
    host: String,
    project: String,
    /// Where it got to.
    cursor: Mutex<Cursor>,
    /// The project as GitLab reads it, once it's been read.
    about: Mutex<Option<Arc<Value>>>,
    /// Each author's role in the project, by GitLab's ID, with when it was
    /// read.
    roles: Mutex<HashMap<u64, (&'static str, Instant)>>,
}

impl Poller {
    /// A poller for the project `key` names, from its stored cursor if it
    /// has one.
    fn new(shared: Arc<Shared>, key: String, host: &str, project: &str) -> Arc<Self> {
        let cursor = shared.db.gitlab_cursor(&key).unwrap_or_else(|err| {
            warn!(project = key, "couldn't read a GitLab cursor: {err}");
            None
        });
        Arc::new(Self {
            shared,
            key,
            host: host.to_ascii_lowercase(),
            project: project.to_owned(),
            cursor: Mutex::new(cursor.unwrap_or_default()),
            about: Mutex::default(),
            roles: Mutex::default(),
        })
    }

    /// The project, on a host this device reads, or none until it does.
    fn repo(&self) -> Option<RepoRef> {
        RepoRef::at(Some(&self.host), &self.project).filter(|repo| repo.forge() == Forge::Gitlab)
    }

    /// Polls until it's stopped. After polls that read nothing, the wait
    /// doubles up to 15 minutes.
    async fn poll(self: Arc<Self>) {
        let mut failures = 0;
        loop {
            let wait = match self.sweep().await {
                Some(wait) => {
                    failures = 0;
                    wait
                }
                None => {
                    failures += 1;
                    backoff(failures).max(self.every())
                }
            };
            let clock = &self.shared.clock;
            clock.sleep_until(clock.now() + self.paced(wait)).await;
        }
    }

    /// How often the device's settings say to poll.
    fn every(&self) -> Duration {
        minutes(self.shared.reads.settings().events_minutes)
    }

    /// `wait`, stretched to the backstop while the webhook delivered within
    /// [`FRESH`], though never past then. It keeps the webhook's `instant`
    /// in step.
    fn paced(&self, wait: Duration) -> Duration {
        let clock = &self.shared.clock;
        let hooks = &self.shared.hooks;
        let delivered = hooks
            .borrow()
            .get(&self.key)
            .and_then(|state| state.delivered);
        let ago = delivered
            .map(|at| Duration::from_millis(clock.wall().0.saturating_sub(at.0)))
            .filter(|ago| *ago < FRESH);
        hooks.send_if_modified(|states| match states.get_mut(&self.key) {
            Some(state) if state.instant != ago.is_some() => {
                state.instant = ago.is_some();
                true
            }
            _ => false,
        });
        let backstop = minutes(self.shared.reads.settings().backstop_minutes);
        match ago {
            Some(ago) => wait.max(backstop.min(FRESH - ago)),
            None => wait,
        }
    }

    /// One poll: reads each listing the tasks need, hands on what's new in
    /// them, oldest first, and moves the cursor. It gives how long to wait
    /// before the next poll, or none when every read failed.
    async fn sweep(&self) -> Option<Duration> {
        let every = self.every();
        let kinds = self.watching();
        let listings = Listing::needed(&kinds);
        let Some(repo) = self.repo() else {
            self.show(Some(not_signed_in(&self.host)));
            return None;
        };
        let budget = self.shared.reads.pacing(&repo);
        let about = self.about(&repo).await;
        let now = self.shared.clock.wall().0;
        let mut cursor = lock(&self.cursor).clone();
        let mut found = Vec::new();
        let mut failed = None;
        let mut worked = false;
        for &listing in &listings {
            let read = Read {
                repo: &repo,
                about: &about,
                now,
            };
            match self.read(listing, read, &mut cursor, &mut found).await {
                Ok(()) => worked = true,
                Err(err) => {
                    warn!(
                        project = self.key,
                        listing = listing.key(),
                        "couldn't poll GitLab: {err}"
                    );
                    let stop = matches!(
                        err,
                        GitlabError::NotSignedIn(_) | GitlabError::RateLimited(_)
                    );
                    failed.get_or_insert(err);
                    if stop {
                        break;
                    }
                }
            }
        }
        forget_unneeded(&mut cursor, &listings);
        found.sort_by_key(|found| found.at);
        for Found { body, at } in found {
            let delivery = self.polled_id(&body, at);
            self.hand(body, Timestamp(at), Heard::Polled, delivery)
                .await;
        }
        cursor.prune();
        if cursor != *lock(&self.cursor) {
            if let Err(err) = self.shared.db.put_gitlab_cursor(&self.key, &cursor) {
                warn!(project = self.key, "couldn't store a GitLab cursor: {err}");
            }
            *lock(&self.cursor) = cursor;
        }
        self.show(failed.as_ref().map(ToString::to_string));
        (worked || failed.is_none()).then(|| budgeted(every, &budget))
    }

    /// The kinds the enabled tasks on this project watch.
    fn watching(&self) -> Vec<&'static str> {
        let tasks = self.shared.tasks.borrow().clone();
        let listed = tasks
            .iter()
            .filter(|task| watched_by(task).is_some_and(|(key, ..)| key == self.key))
            .filter_map(|task| match &task.trigger {
                Trigger::GitlabEvents { events, .. } => Some(events),
                _ => None,
            })
            .flatten()
            .map(String::as_str);
        gitlab_events::watched(listed)
    }

    /// The project as GitLab's API gives it, or only its path and page
    /// until a read works.
    async fn about(&self, repo: &RepoRef) -> Arc<Value> {
        if let Some(known) = lock(&self.about).clone() {
            return known;
        }
        let path = format!("/projects/{}", project_id(repo));
        match self.shared.reads.get(repo, path).await {
            Ok(read) if read["path_with_namespace"].is_string() => {
                *lock(&self.about) = Some(read.clone());
                read
            }
            Ok(_) | Err(_) => Arc::new(json!({
                "path_with_namespace": repo.path(),
                "web_url": repo.web_url(),
            })),
        }
    }

    /// Reads `listing` into `found`, moving `cursor` past it.
    async fn read(
        &self,
        listing: Listing,
        read: Read<'_>,
        cursor: &mut Cursor,
        found: &mut Vec<Found>,
    ) -> Result<(), GitlabError> {
        let first = !cursor.since.contains_key(listing.key());
        let since = *cursor
            .since
            .entry(listing.key().to_owned())
            .or_insert(read.now);
        let items = self.list(listing, read.repo, cursor, first).await?;
        let project = read.about;
        match listing {
            Listing::Events => {
                let after = cursor.event.filter(|_| !first);
                for item in items.iter().rev() {
                    let Some(id) = item["id"].as_u64() else {
                        continue;
                    };
                    cursor.event = cursor.event.max(Some(id));
                    if after.is_none_or(|after| id <= after) || first {
                        continue;
                    }
                    let at = when(&item["created_at"], read.now);
                    let body = pushed(item, project).or_else(|| noted(item, project));
                    found.extend(body.map(|body| Found { body, at }));
                }
            }
            Listing::Releases => {
                for item in items.iter().rev() {
                    let Some(tag) = item["tag_name"].as_str() else {
                        continue;
                    };
                    let at = when(&item["created_at"], read.now);
                    let new = cursor.releases.insert(tag.to_owned(), at).is_none();
                    if new && !first && at > since {
                        found.push(Found {
                            body: release(item, project),
                            at,
                        });
                    }
                }
            }
            changes => {
                // Oldest first, so the latest change is the one kept.
                for item in items.iter().rev() {
                    let at = when(&item["updated_at"], read.now);
                    if let Some(text) = item["updated_at"].as_str() {
                        let later = cursor
                            .read_to
                            .get(changes.key())
                            .is_none_or(|kept| time(&json!(kept)).is_none_or(|kept| kept.0 < at));
                        if later {
                            cursor
                                .read_to
                                .insert(changes.key().to_owned(), text.to_owned());
                        }
                    }
                    let seen = Seen { first, since, at };
                    let made = match changes {
                        Listing::MergeRequests => merge_request_events(item, project, cursor, seen),
                        Listing::Issues => issue_events(item, project, cursor, seen),
                        _ => pipeline_events(item, project, cursor, seen),
                    };
                    found.extend(made);
                }
            }
        }
        Ok(())
    }

    /// The items of `listing`, newest first: a page, and more while each
    /// is full and still newer than what was read before, up to
    /// [`MAX_PAGES`].
    async fn list(
        &self,
        listing: Listing,
        repo: &RepoRef,
        cursor: &Cursor,
        first: bool,
    ) -> Result<Vec<Value>, GitlabError> {
        let id = project_id(repo);
        let after = cursor
            .read_to
            .get(listing.key())
            .and_then(|kept| time(&json!(kept)))
            .map(|kept| rfc3339(Timestamp(kept.0.saturating_sub(millis(OVERLAP)))));
        let mut items = Vec::new();
        for page in 1..=MAX_PAGES {
            let path = listing.path(&id, after.as_deref(), page);
            let listed = self.shared.reads.get(repo, path).await?;
            let page_items = listed.as_array().ok_or(GitlabError::BadReply)?;
            let reached = listing == Listing::Events
                && page_items.iter().any(|item| {
                    item["id"]
                        .as_u64()
                        .is_some_and(|id| Some(id) <= cursor.event)
                });
            items.extend(page_items.iter().cloned());
            let full = page_items.len() >= PER_PAGE;
            if first || reached || !full || listing == Listing::Releases {
                break;
            }
        }
        Ok(items)
    }

    /// Hands `body`, an event heard from `heard` that happened at `at`, to
    /// each task that takes it, unless the other source's copy went first.
    /// An author's role is read first when a task keeps to some.
    async fn hand(&self, mut body: Value, at: Timestamp, heard: Heard, delivery: String) {
        let Some(kind) = body["object_kind"].as_str().and_then(gitlab_events::kind) else {
            return;
        };
        let tasks = self.shared.tasks.borrow().clone();
        let takers: Vec<&Task> = tasks
            .iter()
            .filter(|task| takes(task, &self.key, kind.kind))
            .collect();
        if takers.is_empty() {
            return;
        }
        if !self.first(&body, at, heard) {
            debug!(
                project = self.key,
                delivery,
                ?heard,
                "the other source handed this GitLab event"
            );
            return;
        }
        if takers.iter().any(|task| keeps_to_roles(task))
            && let Some(author) = author_id(&body)
            && let Some(role) = self.role(author).await
        {
            set_role(&mut body, role);
        }
        let received = self.shared.clock.wall();
        for task in takers {
            let request = request(&body, kind, &delivery, received);
            let outcome = self.shared.deliver.deliver(task, request).await;
            debug!(task = %task.id, delivery, ?outcome, "handed on a GitLab event");
        }
    }

    /// Whether `body`, heard from `heard`, runs, which it doesn't when
    /// it's the other source's copy of one that ran. A copy a poll reads
    /// while the project has no webhook of this device's isn't kept to
    /// pair, as no other copy comes.
    fn first(&self, body: &Value, at: Timestamp, heard: Heard) -> bool {
        let Some(pair) = pair_key(body) else {
            return true;
        };
        let db = &self.shared.db;
        let waits = heard == Heard::Hooked || matches!(db.gitlab_hook(&self.key), Ok(Some(_)));
        let now = self.shared.clock.wall();
        db.pair_github(&self.key, &pair, heard, at, now, waits)
            .unwrap_or_else(|err| {
                warn!(project = self.key, "couldn't note a GitLab event: {err}");
                true
            })
    }

    /// The role of the user GitLab knows as `author` in the project, read
    /// once in a while. None when it couldn't be read.
    async fn role(&self, author: u64) -> Option<&'static str> {
        let now = self.shared.clock.now();
        if let Some((role, read)) = lock(&self.roles).get(&author)
            && now.saturating_duration_since(*read) < ROLE_KEPT
        {
            return Some(role);
        }
        let repo = self.repo()?;
        let path = format!("/projects/{}/members/all/{author}", project_id(&repo));
        let role = match self.shared.reads.get(&repo, path).await {
            Ok(member) => gitlab_events::role(member["access_level"].as_u64().unwrap_or(0)),
            Err(GitlabError::Refused { status: 404, .. }) => NO_ROLE,
            Err(err) => {
                warn!(
                    project = self.key,
                    "couldn't read an author's role from GitLab: {err}"
                );
                return None;
            }
        };
        lock(&self.roles).insert(author, (role, now));
        Some(role)
    }

    /// The ID a polled event's delivery takes: the same for the same event,
    /// so a run isn't queued twice for it.
    fn polled_id(&self, body: &Value, at: u64) -> String {
        let pair = pair_key(body).unwrap_or_default();
        let name = format!("{}|{pair}|{at}", self.key);
        Uuid::new_v5(&Uuid::NAMESPACE_URL, name.as_bytes()).to_string()
    }

    /// Shows why the last poll fell short on the project's tasks, or
    /// nothing.
    fn show(&self, problem: Option<String>) {
        self.shared
            .problems
            .send_if_modified(|problems| match problem {
                Some(problem) => {
                    problems.insert(self.key.clone(), problem.clone()) != Some(problem)
                }
                None => problems.remove(&self.key).is_some(),
            });
    }
}

/// What a poll reads with.
#[derive(Clone, Copy)]
struct Read<'a> {
    repo: &'a RepoRef,
    /// The project as GitLab's API gives it.
    about: &'a Value,
    /// When the poll began, in milliseconds.
    now: u64,
}

/// Where an item fits: whether its listing is read for the first time,
/// from when the listing's items are new, and when the item last changed,
/// in milliseconds.
#[derive(Clone, Copy)]
struct Seen {
    first: bool,
    since: u64,
    at: u64,
}

impl Seen {
    /// `at`, a time in an item, in milliseconds, when it's after the
    /// listing began.
    fn after(&self, at: &Value) -> Option<u64> {
        time(at).map(|at| at.0).filter(|at| *at > self.since)
    }
}

/// What a merge request listed as `item` did since it was last listed:
/// opened, its head moved, merged, closed or reopened. It notes where the
/// merge request stands in `cursor`.
fn merge_request_events(
    item: &Value,
    project: &Value,
    cursor: &mut Cursor,
    seen: Seen,
) -> Vec<Found> {
    let Some(iid) = item["iid"].as_u64() else {
        return Vec::new();
    };
    let state = item["state"].as_str().unwrap_or_default();
    let sha = item["sha"].as_str().map(str::to_owned);
    let mark = cursor.mrs.insert(
        iid,
        Mark {
            state: state.to_owned(),
            sha: sha.clone(),
            updated: seen.at,
        },
    );
    if seen.first {
        return Vec::new();
    }
    let author = &item["author"];
    let merged_by = match &item["merge_user"] {
        Value::Null => &item["merged_by"],
        user => user,
    };
    let mut done: Vec<(&str, Option<String>, &Value, u64)> = Vec::new();
    match &mark {
        None => {
            if let Some(at) = seen.after(&item["created_at"]) {
                done.push(("open", None, author, at));
            }
            if state == "merged"
                && let Some(at) = seen.after(&item["merged_at"])
            {
                done.push(("merge", None, merged_by, at));
            }
            if state == "closed"
                && let Some(at) = seen.after(&item["closed_at"])
            {
                done.push(("close", None, &item["closed_by"], at));
            }
        }
        Some(mark) => match (mark.state.as_str(), state) {
            ("opened" | "locked", "merged") => {
                let at = seen.after(&item["merged_at"]).unwrap_or(seen.at);
                done.push(("merge", None, merged_by, at));
            }
            ("opened" | "locked", "closed") => {
                let at = seen.after(&item["closed_at"]).unwrap_or(seen.at);
                done.push(("close", None, &item["closed_by"], at));
            }
            ("closed", "opened") => done.push(("reopen", None, author, seen.at)),
            ("opened", "opened") if mark.sha.is_some() && mark.sha != sha => {
                done.push(("update", mark.sha.clone(), author, seen.at));
            }
            _ => {}
        },
    }
    done.into_iter()
        .map(|(action, oldrev, by, at)| Found {
            body: merge_request(item, action, oldrev.as_deref(), by, project),
            at,
        })
        .collect()
}

/// What an issue listed as `item` did since it was last listed: opened,
/// closed or reopened. A confidential one stays out of every task.
fn issue_events(item: &Value, project: &Value, cursor: &mut Cursor, seen: Seen) -> Vec<Found> {
    let Some(iid) = item["iid"].as_u64() else {
        return Vec::new();
    };
    let state = item["state"].as_str().unwrap_or_default();
    let mark = cursor.issues.insert(
        iid,
        Mark {
            state: state.to_owned(),
            sha: None,
            updated: seen.at,
        },
    );
    if seen.first || item["confidential"].as_bool() == Some(true) {
        return Vec::new();
    }
    let author = &item["author"];
    let mut done: Vec<(&str, &Value, u64)> = Vec::new();
    match &mark {
        None => {
            if let Some(at) = seen.after(&item["created_at"]) {
                done.push(("open", author, at));
            }
            if state == "closed"
                && let Some(at) = seen.after(&item["closed_at"])
            {
                done.push(("close", &item["closed_by"], at));
            }
        }
        Some(mark) => match (mark.state.as_str(), state) {
            ("opened", "closed") => {
                let at = seen.after(&item["closed_at"]).unwrap_or(seen.at);
                done.push(("close", &item["closed_by"], at));
            }
            ("closed", "opened") => done.push(("reopen", author, seen.at)),
            _ => {}
        },
    }
    done.into_iter()
        .map(|(action, by, at)| Found {
            body: issue(item, action, by, project),
            at,
        })
        .collect()
}

/// A pipeline listed as `item` whose status changed since it was last
/// listed, or that's new.
fn pipeline_events(item: &Value, project: &Value, cursor: &mut Cursor, seen: Seen) -> Vec<Found> {
    let Some(id) = item["id"].as_u64() else {
        return Vec::new();
    };
    let status = item["status"].as_str().unwrap_or_default();
    let mark = cursor.pipelines.insert(
        id,
        Mark {
            state: status.to_owned(),
            sha: None,
            updated: seen.at,
        },
    );
    let changed = match &mark {
        None => seen.after(&item["created_at"]).is_some(),
        Some(mark) => mark.state != status,
    };
    if seen.first || !changed {
        return Vec::new();
    }
    vec![Found {
        body: pipeline(item, project),
        at: seen.at,
    }]
}

/// Forgets where the listings the tasks no longer need got to, so one
/// needed again starts afresh.
fn forget_unneeded(cursor: &mut Cursor, needed: &[Listing]) {
    let keep = |key: &str| needed.iter().any(|listing| listing.key() == key);
    cursor.since.retain(|key, _| keep(key));
    cursor.read_to.retain(|key, _| keep(key));
    let gone = |listing| !needed.contains(&listing);
    if gone(Listing::Events) {
        cursor.event = None;
    }
    if gone(Listing::MergeRequests) {
        cursor.mrs.clear();
    }
    if gone(Listing::Issues) {
        cursor.issues.clear();
    }
    if gone(Listing::Pipelines) {
        cursor.pipelines.clear();
    }
    if gone(Listing::Releases) {
        cursor.releases.clear();
    }
}

/// How long to wait before the next poll: `every`, or longer while GitLab
/// asked to wait or the hour's budget is down to what's left for you.
fn budgeted(every: Duration, budget: &Budget) -> Duration {
    let mut wait = every;
    if let Some(after) = budget.poll_after {
        wait = wait.max(after);
    }
    if let (Some(left), Some(reserve)) = (budget.remaining, budget.reserve)
        && left <= reserve
    {
        wait = wait.max(budget.resets_in.unwrap_or(every));
    }
    wait
}

/// `event`, of `kind`, as the request GitLab's webhook would have sent,
/// as delivery `delivery`.
fn request(body: &Value, kind: &Kind, delivery: &str, received: Timestamp) -> Request {
    let headers: BTreeMap<String, String> = [
        ("content-type", "application/json"),
        ("x-gitlab-event", kind.header),
    ]
    .into_iter()
    .map(|(name, value)| (name.to_owned(), value.to_owned()))
    .collect();
    Request {
        delivery: delivery.to_owned(),
        received,
        headers,
        query: String::new(),
        body: serde_json::to_vec(body).unwrap_or_default(),
    }
}

/// When `at`, a time in an item, was, in milliseconds, or `now` for an
/// item that doesn't say.
fn when(at: &Value, now: u64) -> u64 {
    time(at).map_or(now, |at| at.0)
}

/// `at` as GitLab's API takes a time, such as `2026-01-02T03:04:05Z`.
fn rfc3339(at: Timestamp) -> String {
    let millis = i64::try_from(at.0).unwrap_or(i64::MAX);
    jiff::Timestamp::from_millisecond(millis)
        .map(|at| at.strftime("%Y-%m-%dT%H:%M:%SZ").to_string())
        .unwrap_or_default()
}

fn minutes(minutes: u16) -> Duration {
    Duration::from_secs(u64::from(minutes.max(1)) * 60)
}

fn millis(duration: Duration) -> u64 {
    u64::try_from(duration.as_millis()).unwrap_or(u64::MAX)
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
