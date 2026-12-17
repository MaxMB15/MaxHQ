// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's runs that wait on you, for the watch in [`crate::run_gates`].
//! A pipeline waits on you in two ways:
//!
//! - A deployment to a protected environment with approval rules, which
//!   GitLab holds as blocked until enough of the people its rules name
//!   approve it. That needs the Premium or Ultimate tier. Approving one
//!   goes as you, with your sign-in on that host; GitLab then leaves the
//!   job waiting for someone to run it, so once GitLab has every approval
//!   it needs, MaxHQ runs it too, unless Settings say not to. A deployment
//!   created without that tier carries no approval summary, and its card
//!   says the plan lacks approvals.
//! - A manual job (`when: manual`). By default only one its pipeline waits
//!   on counts, which GitLab calls blocking; Settings may count every one,
//!   or none. Approving runs it. GitLab can't turn down a manual job, and
//!   canceling the pipeline would stop jobs that have nothing to do with
//!   it, so rejecting one leaves it waiting there for anyone to run, and
//!   only checks that it still waits.
//!
//! A project counts once you may run its jobs there, as a Developer or
//! more. Each look asks for a project's manual jobs and its blocked
//! deployments, two requests that GitLab counts, 304 or not; what holds a
//! pipeline is read only when those change, or every
//! [`HELD_AGAIN`], so approvals given on GitLab show. A pipeline older
//! than the settings' days, or one a newer pipeline of its branch or tag
//! took the place of, is left out. Every read goes through the sign-in, or
//! `glab`, that reads the host, and every answer through a sign-in that
//! may approve.

use std::collections::{BTreeMap, HashMap};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::model::Project;
use maxhq_protocol::run_gates::{
    GateAnswer, GateKind, GateRun, HeldBack, JobProgress, ManualJobs, RunGateSettings, RunState,
    MAX_GATE_JOBS,
};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use reqwest::Method;
use serde_json::{json, Value};
use tracing::{debug, warn};

use super::{lock, GitlabError};
use crate::forge::ForgeError;
use crate::observe::claude::time::parse_iso8601;
use crate::pulls::gitlab::{project_id, GitlabReads};
use crate::run_gates::source::{Found, GateSource, Held, Reach, Refusal, RunStanding, Waiting};
use crate::secrets::{Fetched, Secrets, UserToken};

/// How long a project's settings and your role in it are used without
/// asking, as the merge requests' source keeps them.
const PROJECT_FRESH: Duration = Duration::from_secs(10 * 60);
/// How often what holds a pipeline that still waits is read again, though
/// its jobs didn't change, so an approval given on GitLab shows.
pub const HELD_AGAIN: Duration = Duration::from_secs(10 * 60);
/// Items a page, GitLab's most.
const PAGE: usize = 100;
/// The role that may run a project's jobs: Developer.
const DEVELOPER: u64 = 30;
/// What GitLab says of a token that lacks a scope, such as `api`.
const INSUFFICIENT_SCOPE: &str = "insufficient_scope";
/// What else GitLab may say of one.
const HIGHER_PRIVILEGES: &str = "higher privileges";

/// GitLab's runs that wait on you, read through this device's secrets.
pub struct GitlabGates {
    secrets: Secrets,
    /// The last look's manual jobs and blocked deployments of each project,
    /// by its ID, so what holds a pipeline reads them without asking again.
    last: Mutex<HashMap<String, Listed>>,
}

/// One look at a project: its manual jobs and its blocked deployments.
#[derive(Clone, Default)]
struct Listed {
    jobs: Vec<Value>,
    blocked: Vec<Value>,
}

impl GitlabGates {
    /// GitLab's gates, read through `secrets`.
    pub fn new(secrets: Secrets) -> Self {
        Self {
            secrets,
            last: Mutex::new(HashMap::new()),
        }
    }

    /// This device's watch settings, or the defaults.
    fn settings(&self) -> RunGateSettings {
        match self
            .secrets
            .inner
            .hub
            .get(&EntityKey::DeviceSettings(self.secrets.device()))
        {
            Some(Entity::DeviceSettings(settings)) => settings.run_gates.in_range(),
            _ => RunGateSettings::default(),
        }
    }

    /// `GET path` on `repo`'s host, kept for `fresh`.
    async fn get(
        &self,
        repo: &RepoRef,
        path: String,
        fresh: Duration,
    ) -> Result<Arc<Value>, GitlabError> {
        GitlabReads::get(&self.secrets, repo, path, fresh).await
    }

    /// The project's settings and your role in it.
    async fn project(&self, repo: &RepoRef) -> Result<Arc<Value>, GitlabError> {
        let path = format!("/projects/{}", project_id(repo));
        self.get(repo, path, PROJECT_FRESH).await
    }

    /// The project's manual jobs, newest first, read now.
    async fn manual_jobs(&self, repo: &RepoRef) -> Result<Vec<Value>, GitlabError> {
        let path = format!(
            "/projects/{}/jobs?scope[]=manual&per_page={PAGE}",
            project_id(repo)
        );
        Ok(items(&*self.get(repo, path, Duration::ZERO).await?))
    }

    /// The project's deployments held for approval, newest first, read now.
    async fn blocked(&self, repo: &RepoRef) -> Result<Vec<Value>, GitlabError> {
        let path = format!(
            "/projects/{}/deployments?status=blocked&order_by=id&sort=desc&per_page={PAGE}",
            project_id(repo)
        );
        Ok(items(&*self.get(repo, path, Duration::ZERO).await?))
    }

    /// One deployment, with its approval summary where the tier has one,
    /// read now.
    async fn deployment(&self, repo: &RepoRef, id: u64) -> Result<Arc<Value>, GitlabError> {
        let path = format!("/projects/{}/deployments/{id}", project_id(repo));
        self.get(repo, path, Duration::ZERO).await
    }

    /// The manual jobs of pipeline `pipeline`, read now.
    async fn pipeline_manual_jobs(
        &self,
        repo: &RepoRef,
        pipeline: u64,
    ) -> Result<Vec<Value>, GitlabError> {
        let path = format!(
            "/projects/{}/pipelines/{pipeline}/jobs?scope[]=manual&per_page={PAGE}",
            project_id(repo)
        );
        Ok(items(&*self.get(repo, path, Duration::ZERO).await?))
    }

    /// Your user ID on `repo`'s host: the sign-in's, else as GitLab says
    /// to `glab`.
    async fn me(&self, repo: &RepoRef) -> Option<u64> {
        let signed = lock(&self.secrets.gitlab().sessions)
            .get(repo.host())
            .map(|session| session.user_id);
        if signed.is_some() {
            return signed;
        }
        let you = self
            .get(repo, "/user".to_owned(), PROJECT_FRESH)
            .await
            .ok()?;
        you["id"].as_u64()
    }

    /// The sign-in that answers on `repo`'s host, one that may approve.
    async fn you(&self, repo: &RepoRef) -> Result<UserToken, Refusal> {
        self.secrets
            .gitlab_user(repo.host())
            .await
            .map_err(|err| Refusal::Failed(err.into()))
    }

    /// `method path` on `repo` as `user`, with `body`.
    async fn send(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        method: Method,
        path: String,
        body: Value,
    ) -> Result<Value, GitlabError> {
        GitlabReads::send(&self.secrets, user, repo, method, path, body).await
    }

    /// Runs job `job` of `repo` as `user`.
    async fn play(&self, user: &UserToken, repo: &RepoRef, job: u64) -> Result<(), GitlabError> {
        let path = format!("/projects/{}/jobs/{job}/play", project_id(repo));
        self.send(user, repo, Method::POST, path, Value::Null)
            .await
            .map(|_| ())
    }

    /// Whether pipeline `id` of `repo` is still there.
    async fn pipeline_there(&self, repo: &RepoRef, id: u64) -> Result<bool, GitlabError> {
        let path = format!("/projects/{}/pipelines/{id}", project_id(repo));
        match self.get(repo, path, Duration::ZERO).await {
            Ok(_) => Ok(true),
            Err(GitlabError::Refused { status: 404, .. }) => Ok(false),
            Err(err) => Err(err),
        }
    }

    /// What the last look found of `repo`, or a fresh read where it found
    /// nothing yet.
    async fn listed(&self, repo: &RepoRef) -> Result<Listed, GitlabError> {
        let kept = lock(&self.last).get(&repo.id()).cloned();
        match kept {
            Some(listed) => Ok(listed),
            None => Ok(Listed {
                jobs: self.manual_jobs(repo).await?,
                blocked: self.blocked(repo).await?,
            }),
        }
    }

    /// Approves or rejects every deployment of pipeline `run` to
    /// `environment` that's held for approval, as you, and runs those
    /// GitLab no longer holds once approved, where Settings say so.
    async fn review(
        &self,
        repo: &RepoRef,
        run: &GateRun,
        environment: &str,
        answer: GateAnswer,
        comment: &str,
    ) -> Result<String, Refusal> {
        let user = self.you(repo).await?;
        let held: Vec<Value> = self
            .blocked(repo)
            .await
            .map_err(failed)?
            .into_iter()
            .filter(|deployment| {
                pipeline_of(deployment) == Some(run.id)
                    && environment_of(deployment).eq_ignore_ascii_case(environment)
            })
            .collect();
        if held.is_empty() {
            return Err(gone_or_answered(self.pipeline_there(repo, run.id).await));
        }
        let status = match answer {
            GateAnswer::Approve => "approved",
            GateAnswer::Reject => "rejected",
        };
        let mut body = json!({ "status": status });
        // A comment you didn't type isn't sent.
        if !comment.is_empty() {
            body["comment"] = json!(comment);
        }
        for deployment in &held {
            let Some(id) = deployment["id"].as_u64() else {
                continue;
            };
            let detail = self.deployment(repo, id).await.map_err(failed)?;
            if detail["approval_summary"].is_null() {
                return Err(Refusal::NotOnPlan);
            }
            let path = format!("/projects/{}/deployments/{id}/approval", project_id(repo));
            if let Err(err) = self
                .send(&user, repo, Method::POST, path, body.clone())
                .await
            {
                return Err(refused(err, &detail, &user.login));
            }
        }
        if answer == GateAnswer::Approve && self.settings().start_approved {
            for deployment in &held {
                self.start(&user, repo, deployment).await;
            }
        }
        Ok(user.login)
    }

    /// Runs the job of `deployment` once GitLab no longer holds it, as
    /// GitLab leaves an approved job waiting. One that still waits on
    /// other approvals waits on.
    async fn start(&self, user: &UserToken, repo: &RepoRef, deployment: &Value) {
        let Some(id) = deployment["id"].as_u64() else {
            return;
        };
        let detail = match self.deployment(repo, id).await {
            Ok(detail) => detail,
            Err(err) => {
                debug!(%repo, deployment = id, "couldn't read an approved deployment: {err}");
                return;
            }
        };
        let job = &detail["deployable"];
        let ready = detail["status"].as_str() != Some("blocked")
            && job["status"].as_str() == Some("manual");
        let Some(job) = job["id"].as_u64().filter(|_| ready) else {
            return;
        };
        if let Err(err) = self.play(user, repo, job).await {
            warn!(%repo, job, "couldn't run an approved deployment's job: {err}");
        }
    }

    /// Runs manual job `name` of pipeline `run` as you, or with `Reject`
    /// leaves it, once it's known to still wait.
    async fn manual(
        &self,
        repo: &RepoRef,
        run: &GateRun,
        name: &str,
        answer: GateAnswer,
    ) -> Result<String, Refusal> {
        let user = self.you(repo).await?;
        let jobs = match self.pipeline_manual_jobs(repo, run.id).await {
            Ok(jobs) => jobs,
            Err(GitlabError::Refused { status: 404, .. }) => return Err(Refusal::Gone),
            Err(err) => return Err(failed(err)),
        };
        let Some(job) = jobs
            .iter()
            .find(|job| job["name"].as_str() == Some(name))
            .and_then(|job| job["id"].as_u64())
        else {
            return Err(Refusal::AlreadyAnswered);
        };
        if answer == GateAnswer::Reject {
            return Ok(user.login);
        }
        match self.play(&user, repo, job).await {
            Ok(()) => Ok(user.login),
            Err(GitlabError::Refused { status: 404, .. }) => Err(Refusal::Gone),
            Err(err @ GitlabError::Refused { status: 403, .. }) => Err(if lacks_scope(&err) {
                Refusal::NotGranted
            } else {
                Refusal::NotReviewer
            }),
            // GitLab won't run a job that no longer waits.
            Err(GitlabError::Refused {
                status: 400 | 409 | 422,
                ..
            }) => Err(Refusal::AlreadyAnswered),
            Err(err) => Err(failed(err)),
        }
    }

    /// Drops what's cached of `repo`'s gates, so the next look reads them
    /// afresh after an answer.
    fn forget(&self, repo: &RepoRef) {
        lock(&self.last).remove(&repo.id());
        let prefix = format!("{}/api/projects/{}/", repo.host(), project_id(repo));
        lock(&self.secrets.gitlab().cache).forget(|key| {
            key.starts_with(&prefix)
                && (key.contains("/deployments")
                    || key.contains("/jobs")
                    || key.contains("/pipelines"))
        });
    }
}

/// The items of a list reply.
fn items(reply: &Value) -> Vec<Value> {
    reply.as_array().cloned().unwrap_or_default()
}

/// A read that failed, as a refusal in GitLab's words.
fn failed(err: GitlabError) -> Refusal {
    Refusal::Failed(err.into())
}

/// Gone, when the pipeline is, else answered first, from whether it's
/// still there.
fn gone_or_answered(there: Result<bool, GitlabError>) -> Refusal {
    match there {
        Ok(false) => Refusal::Gone,
        Ok(true) => Refusal::AlreadyAnswered,
        Err(err) => failed(err),
    }
}

/// Whether GitLab refused for want of a scope, such as `api` on a token
/// that only reads.
fn lacks_scope(err: &GitlabError) -> bool {
    let GitlabError::Refused { message, .. } = err else {
        return false;
    };
    let message = message.to_ascii_lowercase();
    message.contains(INSUFFICIENT_SCOPE) || message.contains(HIGHER_PRIVILEGES)
}

/// Why GitLab didn't take a review of `deployment` from `login`.
fn refused(err: GitlabError, deployment: &Value, login: &str) -> Refusal {
    match &err {
        GitlabError::Refused { status: 403, .. } if lacks_scope(&err) => Refusal::NotGranted,
        GitlabError::Refused {
            status: 401 | 403, ..
        } => Refusal::NotReviewer,
        GitlabError::Refused { status: 404, .. } => Refusal::Gone,
        GitlabError::Refused {
            status: 400 | 409 | 422,
            message,
        } => {
            let message = message.to_ascii_lowercase();
            let answered = ["already", "not blocked", "not waiting"]
                .iter()
                .any(|said| message.contains(said));
            if answered || approved_by(deployment, login) {
                Refusal::AlreadyAnswered
            } else if message.contains("own") || message.contains("trigger") {
                Refusal::NotReviewer
            } else {
                failed(err)
            }
        }
        _ => failed(err),
    }
}

/// Whether `login` already answered `deployment`.
fn approved_by(deployment: &Value, login: &str) -> bool {
    rules(deployment).iter().any(|rule| {
        rule["deployment_approvals"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .any(|approval| {
                approval["user"]["username"]
                    .as_str()
                    .is_some_and(|name| name.eq_ignore_ascii_case(login))
            })
    })
}

/// A deployment's approval rules, none without a summary.
fn rules(deployment: &Value) -> &[Value] {
    deployment["approval_summary"]["rules"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// The pipeline a manual job or a deployment's job is in.
fn pipeline_of(item: &Value) -> Option<u64> {
    item["pipeline"]["id"]
        .as_u64()
        .or_else(|| item["deployable"]["pipeline"]["id"].as_u64())
}

/// A deployment's environment.
fn environment_of(deployment: &Value) -> &str {
    deployment["environment"]["name"]
        .as_str()
        .unwrap_or_default()
}

/// Your role in a project: the higher of the project's and its group's.
fn access_of(project: &Value) -> u64 {
    let level = |of: &str| project["permissions"][of]["access_level"].as_u64();
    level("project_access")
        .max(level("group_access"))
        .unwrap_or(0)
}

/// When something happened, as GitLab says it.
fn time(value: &Value) -> Option<Timestamp> {
    value.as_str().and_then(parse_iso8601)
}

/// The pipeline a manual job or a deployment's job is in, as a run.
fn run_of(repo: &RepoRef, item: &Value) -> Option<GateRun> {
    let job = if item["deployable"].is_object() {
        &item["deployable"]
    } else {
        item
    };
    let pipeline = &job["pipeline"];
    let id = pipeline["id"].as_u64()?;
    let sha = pipeline["sha"]
        .as_str()
        .or_else(|| item["sha"].as_str())
        .unwrap_or_default();
    let reference = pipeline["ref"]
        .as_str()
        .or_else(|| job["ref"].as_str())
        .or_else(|| item["ref"].as_str())
        .filter(|name| !name.is_empty());
    Some(GateRun {
        id,
        attempt: 1,
        number: pipeline["iid"].as_u64().unwrap_or(id),
        workflow: String::new(),
        path: None,
        title: job["commit"]["title"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        sha: sha.to_owned(),
        ref_name: reference.map(str::to_owned),
        event: pipeline["source"].as_str().unwrap_or_default().to_owned(),
        actor: job["user"]["username"]
            .as_str()
            .or_else(|| item["user"]["username"].as_str())
            .map(str::to_owned),
        url: pipeline["web_url"].as_str().map_or_else(
            || format!("{}/-/pipelines/{id}", repo.web_url()),
            str::to_owned,
        ),
    })
}

/// When the pipeline an item is in began, as near as GitLab says.
fn began(item: &Value) -> Option<Timestamp> {
    time(&item["pipeline"]["created_at"])
        .or_else(|| time(&item["deployable"]["pipeline"]["created_at"]))
        .or_else(|| time(&item["created_at"]))
}

/// A short digest of `parts`, which tells whether a list changed.
fn digest<T: Hash>(parts: &T) -> String {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    parts.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Where a run or a job stands, from GitLab's status.
fn state_of(status: &str) -> RunState {
    match status {
        "success" => RunState::Succeeded,
        "failed" => RunState::Failed,
        "canceled" | "canceling" => RunState::Canceled,
        "skipped" => RunState::Skipped,
        "running" => RunState::Running,
        "manual" | "waiting_for_callback" => RunState::Waiting,
        "created" | "pending" | "preparing" | "scheduled" | "waiting_for_resource" => {
            RunState::Queued
        }
        _ => RunState::Unknown,
    }
}

/// The GitLab projects MaxHQ knows on `host`: those of the projects this
/// device holds.
fn projects_on(projects: &[RepoRef], host: &str) -> Vec<RepoRef> {
    let mut found: Vec<RepoRef> = projects
        .iter()
        .filter(|repo| repo.forge() == Forge::Gitlab && repo.host() == host)
        .cloned()
        .collect();
    found.sort_by_key(RepoRef::id);
    found.dedup_by_key(|repo| repo.id());
    found
}

impl GateSource for GitlabGates {
    fn forge(&self) -> Forge {
        Forge::Gitlab
    }

    fn reach(&self) -> BoxFuture<'_, Vec<Reach>> {
        Box::pin(async move {
            let projects: Vec<RepoRef> = self.secrets.inner.hub.pick(|entity| match entity {
                Entity::Project(Project {
                    repo: Some(repo), ..
                }) => RepoRef::parse(repo),
                _ => None,
            });
            let gitlab = self.secrets.gitlab();
            let mut hosts: BTreeMap<String, (String, bool)> = lock(&gitlab.sessions)
                .values()
                .map(|session| {
                    (
                        session.host.clone(),
                        (session.login.clone(), session.read_only),
                    )
                })
                .collect();
            for seen in lock(&gitlab.glab_hosts).iter() {
                hosts
                    .entry(seen.host.clone())
                    .or_insert_with(|| (seen.login.clone(), true));
            }
            hosts
                .into_iter()
                .map(|(host, (login, read_only))| Reach {
                    repos: projects_on(&projects, &host),
                    host,
                    reader: true,
                    asks_runs: Some(true),
                    login: Some(login),
                    not_granted: Vec::new(),
                    read_only,
                })
                .collect()
        })
    }

    fn sweep<'a>(
        &'a self,
        repo: &'a RepoRef,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Option<Found>, ForgeError>> {
        Box::pin(async move {
            let project = self.project(repo).await?;
            let access = access_of(&project);
            if access < DEVELOPER {
                debug!(%repo, %login, access, "you can't run jobs in the project");
                return Ok(None);
            }
            let me = self.me(repo).await;
            // Listing protected environments may take more than your role,
            // and a tier without them has none; either way the project's
            // deployments still say what waits on you.
            let path = format!(
                "/projects/{}/protected_environments?per_page={PAGE}",
                project_id(repo)
            );
            let environments = match self.get(repo, path, PROJECT_FRESH).await {
                Ok(listed) => {
                    let mut names: Vec<String> = items(&listed)
                        .iter()
                        .filter(|environment| names_you(environment, me, access))
                        .filter_map(|environment| environment["name"].as_str())
                        .map(str::to_owned)
                        .collect();
                    names.sort();
                    names
                }
                Err(err) => {
                    debug!(%repo, "couldn't list the protected environments: {err}");
                    Vec::new()
                }
            };
            Ok(Some(Found {
                environments,
                manual_jobs: self.settings().manual_jobs != ManualJobs::Off,
            }))
        })
    }

    fn waiting<'a>(
        &'a self,
        repo: &'a RepoRef,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<Waiting>>, ForgeError>> {
        Box::pin(async move {
            let settings = self.settings();
            let jobs = self.manual_jobs(repo).await?;
            let blocked = self.blocked(repo).await?;
            let now = self.secrets.now();
            let oldest = (settings.pipeline_days > 0).then(|| {
                Timestamp(
                    now.0
                        .saturating_sub(u64::from(settings.pipeline_days) * 24 * 60 * 60 * 1000),
                )
            });
            // Each pipeline's items, and its run.
            let mut pipelines: BTreeMap<u64, (GateRun, Vec<String>, Option<Timestamp>)> =
                BTreeMap::new();
            for (kind, item) in jobs
                .iter()
                .map(|job| ("job", job))
                .chain(blocked.iter().map(|deployment| ("deployment", deployment)))
            {
                let Some(run) = run_of(repo, item) else {
                    continue;
                };
                let entry = pipelines
                    .entry(run.id)
                    .or_insert_with(|| (run, Vec::new(), None));
                entry.1.push(format!(
                    "{kind}:{}:{}:{}:{}",
                    item["id"].as_u64().unwrap_or(0),
                    item["name"].as_str().unwrap_or_default(),
                    item["status"].as_str().unwrap_or_default(),
                    item["allow_failure"].as_bool().unwrap_or(false),
                ));
                let at = began(item);
                entry.2 = match (entry.2, at) {
                    (Some(was), Some(at)) => Some(was.min(at)),
                    (was, at) => was.or(at),
                };
            }
            // Only the newest pipeline of each branch or tag counts, and
            // only one young enough.
            let mut newest: HashMap<Option<String>, u64> = HashMap::new();
            for (id, (run, _, _)) in &pipelines {
                let entry = newest.entry(run.ref_name.clone()).or_insert(*id);
                *entry = (*entry).max(*id);
            }
            // What holds a pipeline is read again now and then, though its
            // jobs don't change, so an approval given on GitLab shows.
            let bucket = now.0 / u64::try_from(HELD_AGAIN.as_millis()).unwrap_or(u64::MAX);
            let waiting: Vec<Waiting> = pipelines
                .into_iter()
                .filter(|(id, (run, _, _))| newest.get(&run.ref_name) == Some(id))
                .filter(|(_, (_, _, began))| {
                    oldest.is_none_or(|oldest| began.is_none_or(|began| began >= oldest))
                })
                .map(|(_, (run, mut parts, _))| {
                    parts.sort();
                    Waiting {
                        run,
                        updated: format!("{}@{bucket}", digest(&parts)),
                    }
                })
                .collect();
            let tag = digest(
                &waiting
                    .iter()
                    .map(|waiting| (waiting.run.id, waiting.updated.clone()))
                    .collect::<Vec<_>>(),
            );
            lock(&self.last).insert(repo.id(), Listed { jobs, blocked });
            if etag == Some(tag.as_str()) {
                return Ok(Fetched::Unchanged);
            }
            Ok(Fetched::Fresh {
                value: waiting,
                etag: Some(tag),
            })
        })
    }

    fn held<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Vec<Held>, ForgeError>> {
        Box::pin(async move {
            let settings = self.settings();
            let project = self.project(repo).await?;
            let access = access_of(&project);
            let me = self.me(repo).await;
            let own_allowed = project["allow_pipeline_trigger_approve_deployment"]
                .as_bool()
                .unwrap_or(false);
            let listed = self.listed(repo).await?;
            let mut held = Vec::new();

            // Deployments held for approval, one gate for each environment.
            let mut environments: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
            for deployment in &listed.blocked {
                if pipeline_of(deployment) == Some(run.id) {
                    environments
                        .entry(environment_of(deployment).to_owned())
                        .or_default()
                        .push(deployment);
                }
            }
            let mut blocking_jobs = Vec::new();
            for (environment, deployments) in environments {
                let mut details = Vec::new();
                for deployment in &deployments {
                    if let Some(job) = deployment["deployable"]["id"].as_u64() {
                        blocking_jobs.push(job);
                    }
                    let Some(id) = deployment["id"].as_u64() else {
                        continue;
                    };
                    details.push(self.deployment(repo, id).await?);
                }
                let no_plan = details
                    .iter()
                    .any(|detail| detail["approval_summary"].is_null());
                let rules: Vec<&Value> = details.iter().flat_map(|detail| rules(detail)).collect();
                let waits_on_you = rules
                    .iter()
                    .any(|rule| names_you(rule, me, access) && still_needs(rule))
                    && !details.iter().any(|detail| approved_by(detail, login));
                let own = run
                    .actor
                    .as_deref()
                    .is_some_and(|actor| actor.eq_ignore_ascii_case(login))
                    && !own_allowed;
                let held_back = if no_plan {
                    Some(HeldBack::NoPlan)
                } else if own && waits_on_you {
                    Some(HeldBack::OwnPipeline)
                } else {
                    None
                };
                let mut reviewers: Vec<String> = rules
                    .iter()
                    .filter_map(|rule| {
                        rule["access_level_description"]
                            .as_str()
                            .filter(|name| !name.is_empty())
                            .map(str::to_owned)
                    })
                    .collect();
                reviewers.sort();
                reviewers.dedup();
                let names: Vec<String> = deployments
                    .iter()
                    .filter_map(|deployment| deployment["deployable"]["name"].as_str())
                    .map(str::to_owned)
                    .collect();
                let since = deployments
                    .iter()
                    .filter_map(|deployment| time(&deployment["created_at"]))
                    .min();
                let page = deployments
                    .first()
                    .and_then(|deployment| deployment["environment"]["id"].as_u64())
                    .map_or_else(
                        || format!("{}/-/environments", repo.web_url()),
                        |id| format!("{}/-/environments/{id}", repo.web_url()),
                    );
                held.push(Held {
                    kind: GateKind::EnvironmentReview,
                    environment,
                    reviewers,
                    for_you: no_plan || waits_on_you,
                    // A rule that names a group may hold you; GitLab says
                    // when it doesn't, as you answer.
                    you_may_review: !no_plan && waits_on_you && held_back.is_none(),
                    job_count: u32::try_from(names.len()).unwrap_or(u32::MAX),
                    jobs: names.into_iter().take(MAX_GATE_JOBS).collect(),
                    since,
                    url: page,
                    held_back,
                });
            }

            // Manual jobs, as Settings count them.
            if settings.manual_jobs != ManualJobs::Off {
                for job in &listed.jobs {
                    let Some(id) = job["id"].as_u64() else {
                        continue;
                    };
                    if pipeline_of(job) != Some(run.id) || blocking_jobs.contains(&id) {
                        continue;
                    }
                    let blocks = !job["allow_failure"].as_bool().unwrap_or(true);
                    if settings.manual_jobs == ManualJobs::Blocking && !blocks {
                        continue;
                    }
                    let Some(name) = job["name"].as_str() else {
                        continue;
                    };
                    held.push(Held {
                        kind: GateKind::ManualJob,
                        environment: name.to_owned(),
                        reviewers: Vec::new(),
                        for_you: true,
                        you_may_review: access >= DEVELOPER,
                        jobs: vec![name.to_owned()],
                        job_count: 1,
                        since: time(&job["created_at"]),
                        url: job["web_url"].as_str().map_or_else(
                            || format!("{}/-/jobs/{id}", repo.web_url()),
                            str::to_owned,
                        ),
                        held_back: None,
                    });
                }
            }
            Ok(held)
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        GitlabReads::pacing(&self.secrets, repo)
    }

    fn answer<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        kind: GateKind,
        environment: &'a str,
        answer: GateAnswer,
        comment: &'a str,
    ) -> BoxFuture<'a, Result<String, Refusal>> {
        Box::pin(async move {
            self.forget(repo);
            let said = match kind {
                GateKind::EnvironmentReview => {
                    self.review(repo, run, environment, answer, comment).await
                }
                GateKind::ManualJob => self.manual(repo, run, environment, answer).await,
                GateKind::Unknown => Err(Refusal::Gone),
            };
            self.forget(repo);
            said
        })
    }

    fn standing<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<RunStanding>, ForgeError>> {
        Box::pin(async move {
            let path = format!("/projects/{}/pipelines/{}", project_id(repo), run.id);
            let pipeline = self.get(repo, path, Duration::ZERO).await?;
            let state = state_of(pipeline["status"].as_str().unwrap_or_default());
            let ended_at = state
                .ended()
                .then(|| time(&pipeline["finished_at"]).or_else(|| time(&pipeline["updated_at"])))
                .flatten();
            let standing = RunStanding { state, ended_at };
            let tag = digest(&(format!("{state:?}"), ended_at.map(|at| at.0)));
            if etag == Some(tag.as_str()) {
                return Ok(Fetched::Unchanged);
            }
            Ok(Fetched::Fresh {
                value: standing,
                etag: Some(tag),
            })
        })
    }

    fn jobs<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<JobProgress>>, ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/projects/{}/pipelines/{}/jobs?per_page={PAGE}",
                project_id(repo),
                run.id
            );
            let mut jobs = items(&*self.get(repo, path, Duration::ZERO).await?);
            // GitLab lists the newest first; the card reads in order.
            jobs.sort_by_key(|job| job["id"].as_u64().unwrap_or(0));
            let jobs: Vec<JobProgress> = jobs
                .iter()
                .map(|job| JobProgress {
                    name: job["name"].as_str().unwrap_or("job").to_owned(),
                    state: state_of(job["status"].as_str().unwrap_or_default()),
                })
                .collect();
            let tag = digest(
                &jobs
                    .iter()
                    .map(|job| (job.name.clone(), format!("{:?}", job.state)))
                    .collect::<Vec<_>>(),
            );
            if etag == Some(tag.as_str()) {
                return Ok(Fetched::Unchanged);
            }
            Ok(Fetched::Fresh {
                value: jobs,
                etag: Some(tag),
            })
        })
    }
}

/// Whether an approval rule, or a protected environment's rules, name you:
/// by your user ID, by a role you have, or by a group, which may hold you,
/// since group membership costs too much to check.
fn names_you(rule: &Value, me: Option<u64>, access: u64) -> bool {
    let one = |rule: &Value| {
        rule["user_id"].as_u64().is_some_and(|id| Some(id) == me)
            || rule["group_id"].as_u64().is_some()
            || rule["access_level"]
                .as_u64()
                .is_some_and(|level| access >= level)
    };
    // A protected environment lists its rules, or, set up the older way,
    // a count of approvals any of those who may deploy give.
    let listed = |field: &str| {
        rule[field]
            .as_array()
            .is_some_and(|rules| rules.iter().any(one))
    };
    if rule.get("approval_rules").is_some() || rule.get("required_approval_count").is_some() {
        listed("approval_rules")
            || (rule["required_approval_count"].as_u64().unwrap_or(0) > 0
                && listed("deploy_access_levels"))
    } else {
        one(rule)
    }
}

/// Whether an approval rule still wants approvals.
fn still_needs(rule: &Value) -> bool {
    let required = rule["required_approvals"].as_u64().unwrap_or(1);
    let given = rule["deployment_approvals"]
        .as_array()
        .map_or(0, |approvals| {
            approvals
                .iter()
                .filter(|approval| approval["status"].as_str() == Some("approved"))
                .count()
        });
    u64::try_from(given).unwrap_or(u64::MAX) < required
}

#[cfg(test)]
mod tests;
