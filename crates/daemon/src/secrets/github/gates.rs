// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitHub's runs that wait on review, for the watch in
//! [`crate::run_gates`]. The App's installation token lists a repository's
//! environments, its runs that wait, with their ETag, and each run's jobs,
//! all of which need Actions: Read on the App. What holds a run is read as
//! you, so GitHub says whether you may review it; where your token can't
//! read it, the App's token reads it and the reviewers say whether it
//! names you.
//!
//! An answer goes as you, with your user token: only a required
//! reviewer's review counts, and the App's bot is never one. It needs
//! Deployments: Read and write on the App, accepted where it's installed.
//! Before it goes, the run's attempt and what holds it are read again, so
//! an answer meant for one attempt never reaches a newer one, and a
//! refusal says why. What follows the answer, the run as a whole and its
//! jobs, reads with the App's token and the ETags.

use std::time::Duration;

use futures::future::BoxFuture;
use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::pulls::cadence::Budget;
use maxhq_protocol::run_gates::{
    GateAnswer, GateKind, GateRun, JobProgress, RunState, MAX_GATE_JOBS,
};
use maxhq_protocol::time::Timestamp;
use reqwest::Method;
use serde::Deserialize;
use serde_json::json;

use super::api::Fetched;
use super::{lock, GithubError, UserToken};
use crate::forge::ForgeError;
use crate::observe::claude::time::parse_iso8601;
use crate::run_gates::source::{Found, GateSource, Held, Reach, Refusal, RunStanding, Waiting};
use crate::secrets::Secrets;

/// What GitHub says when the App lacks a permission a request needs, even
/// for your own token, since that acts through the App.
const NOT_BY_INTEGRATION: &str = "not accessible by integration";

/// Items per page.
const PAGE: usize = 100;

/// GitHub's runs that wait on review, read through this device's secrets.
pub struct GithubGates(pub Secrets);

/// `GET /repos/{owner}/{repo}/environments`.
#[derive(Deserialize)]
struct Environments {
    #[serde(default)]
    environments: Vec<Environment>,
}

/// One environment.
#[derive(Deserialize)]
struct Environment {
    name: String,
    #[serde(default)]
    protection_rules: Vec<Rule>,
}

/// One of an environment's protection rules.
#[derive(Deserialize)]
struct Rule {
    /// Such as `required_reviewers` or `wait_timer`.
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    reviewers: Vec<Reviewer>,
}

/// A required reviewer: a user or a team.
#[derive(Deserialize)]
struct Reviewer {
    /// `User` or `Team`.
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    reviewer: Option<Named>,
}

/// A user's login, a team's slug and name, or an environment's ID and
/// name.
#[derive(Deserialize)]
struct Named {
    #[serde(default)]
    id: Option<u64>,
    #[serde(default)]
    login: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    slug: Option<String>,
}

impl Reviewer {
    fn team(&self) -> bool {
        self.kind.eq_ignore_ascii_case("team")
    }

    /// Whether it's the user `login`.
    fn is(&self, login: &str) -> bool {
        !self.team()
            && self
                .reviewer
                .as_ref()
                .and_then(|named| named.login.as_deref())
                .is_some_and(|name| name.eq_ignore_ascii_case(login))
    }

    /// Its login or its team's name.
    fn shown(&self) -> Option<String> {
        let named = self.reviewer.as_ref()?;
        let name = if self.team() {
            named.name.as_deref().or(named.slug.as_deref())
        } else {
            named.login.as_deref()
        };
        name.map(str::to_owned)
    }
}

/// Whether `reviewers` name `login`, or a team, which may hold it.
fn names(reviewers: &[Reviewer], login: &str) -> bool {
    reviewers
        .iter()
        .any(|reviewer| reviewer.team() || reviewer.is(login))
}

/// `GET /repos/{owner}/{repo}/actions/runs`.
#[derive(Deserialize)]
struct Runs {
    #[serde(default)]
    workflow_runs: Vec<RunReply>,
}

/// One workflow run.
#[derive(Deserialize)]
struct RunReply {
    id: u64,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    display_title: Option<String>,
    #[serde(default)]
    head_branch: Option<String>,
    head_sha: String,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    run_number: u64,
    #[serde(default = "first_attempt")]
    run_attempt: u32,
    #[serde(default)]
    event: String,
    #[serde(default)]
    actor: Option<Login>,
    #[serde(default)]
    triggering_actor: Option<Login>,
    html_url: String,
    #[serde(default)]
    updated_at: String,
}

fn first_attempt() -> u32 {
    1
}

/// An account on GitHub.
#[derive(Deserialize)]
struct Login {
    login: String,
}

impl RunReply {
    fn run(self) -> Waiting {
        let actor = self.triggering_actor.or(self.actor);
        let workflow = self.name.unwrap_or_default();
        Waiting {
            run: GateRun {
                id: self.id,
                attempt: self.run_attempt.max(1),
                number: self.run_number,
                title: self.display_title.unwrap_or_else(|| workflow.clone()),
                workflow,
                path: self.path.filter(|path| !path.is_empty()),
                sha: self.head_sha,
                ref_name: self.head_branch.filter(|name| !name.is_empty()),
                event: self.event,
                actor: actor.map(|actor| actor.login),
                url: self.html_url,
            },
            updated: self.updated_at,
        }
    }
}

/// One environment a run waits on, from `pending_deployments`.
#[derive(Deserialize)]
struct Pending {
    environment: Named,
    #[serde(default)]
    current_user_can_approve: bool,
    #[serde(default)]
    reviewers: Vec<Reviewer>,
}

/// `GET .../runs/{id}/attempts/{attempt}/jobs`.
#[derive(Deserialize)]
struct Jobs {
    #[serde(default)]
    jobs: Vec<Job>,
}

/// One job of a run.
#[derive(Deserialize)]
struct Job {
    name: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    started_at: Option<String>,
}

/// `GET .../actions/runs/{id}`, or one attempt of it, as far as following
/// it goes.
#[derive(Deserialize)]
struct Standing {
    #[serde(default = "first_attempt")]
    run_attempt: u32,
    #[serde(default)]
    status: String,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
}

/// Where a run or a job stands, from GitHub's status and conclusion.
fn state_of(status: &str, conclusion: Option<&str>) -> RunState {
    match status {
        "completed" => match conclusion.unwrap_or_default() {
            "success" => RunState::Succeeded,
            "failure" | "timed_out" | "startup_failure" | "action_required" => RunState::Failed,
            "cancelled" => RunState::Canceled,
            "skipped" | "neutral" => RunState::Skipped,
            _ => RunState::Unknown,
        },
        "in_progress" => RunState::Running,
        "queued" | "requested" | "pending" => RunState::Queued,
        "waiting" => RunState::Waiting,
        _ => RunState::Unknown,
    }
}

/// A refusal for what GitHub said, telling a permission the App lacks
/// from the rest.
fn refusal(err: GithubError) -> Refusal {
    match &err {
        GithubError::Refused {
            status: 403,
            message,
        } if message.to_ascii_lowercase().contains(NOT_BY_INTEGRATION) => Refusal::NotGranted,
        _ => Refusal::Failed(err.into()),
    }
}

/// The jobs that wait, by name, at most [`MAX_GATE_JOBS`], how many wait,
/// and when the first of them began to.
fn waiting_jobs(jobs: Vec<Job>) -> (Vec<String>, u32, Option<Timestamp>) {
    let waiting: Vec<Job> = jobs
        .into_iter()
        .filter(|job| job.status == "waiting")
        .collect();
    let since = waiting
        .iter()
        .filter_map(|job| {
            job.created_at
                .as_deref()
                .or(job.started_at.as_deref())
                .and_then(parse_iso8601)
        })
        .min();
    let count = u32::try_from(waiting.len()).unwrap_or(u32::MAX);
    let names = waiting
        .into_iter()
        .take(MAX_GATE_JOBS)
        .map(|job| job.name)
        .collect();
    (names, count, since)
}

impl GithubGates {
    /// `GET path` on `repo` with the App's token, read as `T`.
    async fn get<T: serde::de::DeserializeOwned>(
        &self,
        repo: &RepoRef,
        path: &str,
        etag: Option<&str>,
    ) -> Result<Fetched<T>, GithubError> {
        let token = self.0.github(&repo.to_string()).await?;
        let api = &self.0.inner.github.api;
        let (fetched, paced) = api.get_paced(&token.value, path, etag).await?;
        self.0.paced(repo, paced);
        Ok(fetched)
    }

    /// `GET path` on `repo` with the App's token, in full.
    async fn read<T: serde::de::DeserializeOwned>(
        &self,
        repo: &RepoRef,
        path: &str,
    ) -> Result<T, GithubError> {
        match self.get(repo, path, None).await? {
            Fetched::Fresh { value, .. } => Ok(value),
            Fetched::Unchanged => Err(GithubError::BadReply),
        }
    }

    /// What holds run `id` of `repo`: read as you, so GitHub says whether
    /// you may review each, or with the App's token where yours can't read
    /// it, which says you may not.
    async fn pending(&self, repo: &RepoRef, id: u64) -> Result<Vec<Pending>, GithubError> {
        let path = format!(
            "/repos/{}/{}/actions/runs/{id}/pending_deployments",
            repo.owner(),
            repo.name()
        );
        let secrets = &self.0;
        let api = &secrets.inner.github.api;
        let path = path.as_str();
        let as_you = match secrets.github_user().await {
            Ok(user) => {
                secrets
                    .again_if_refused(user, |user| async move {
                        match api.get_paced(&user.value, path, None).await? {
                            (Fetched::Fresh { value, .. }, _) => Ok(value),
                            (Fetched::Unchanged, _) => Err(GithubError::BadReply),
                        }
                    })
                    .await
            }
            Err(err) => Err(err),
        };
        match as_you {
            Err(GithubError::Refused {
                status: 403 | 404, ..
            })
            | Err(GithubError::NotSignedIn) => self.read(repo, path).await,
            read => read,
        }
    }
}

impl GithubGates {
    /// The API's path to run `id` of `repo`, such as
    /// `/repos/o/n/actions/runs/42`.
    fn run_path(repo: &RepoRef, id: u64) -> String {
        format!("/repos/{}/{}/actions/runs/{id}", repo.owner(), repo.name())
    }

    /// What holds run `id`, read as you only, so `current_user_can_approve`
    /// is yours. A run GitHub doesn't find is gone.
    async fn pending_as_you(
        &self,
        user: &UserToken,
        repo: &RepoRef,
        id: u64,
    ) -> Result<Vec<Pending>, Refusal> {
        let path = format!("{}/pending_deployments", Self::run_path(repo, id));
        let api = &self.0.inner.github.api;
        let path = path.as_str();
        let read = self
            .0
            .again_if_refused(user.clone(), |user| async move {
                match api.get_paced(&user.value, path, None).await? {
                    (Fetched::Fresh { value, .. }, _) => Ok(value),
                    (Fetched::Unchanged, _) => Err(GithubError::BadReply),
                }
            })
            .await;
        match read {
            Ok(pending) => Ok(pending),
            Err(GithubError::Refused { status: 404, .. }) => Err(Refusal::Gone),
            Err(err) => Err(refusal(err)),
        }
    }

    /// The ID of `environment` while it waits on you, as `pending` says,
    /// or why it can't take your answer: it doesn't wait anymore, or
    /// GitHub doesn't let you review it.
    fn waits_on_you(pending: &[Pending], environment: &str) -> Result<u64, Refusal> {
        let Some(held) = pending.iter().find(|held| {
            held.environment
                .name
                .as_deref()
                .is_some_and(|name| name.eq_ignore_ascii_case(environment))
        }) else {
            return Err(Refusal::AlreadyAnswered);
        };
        if !held.current_user_can_approve {
            return Err(Refusal::NotReviewer);
        }
        held.environment
            .id
            .ok_or_else(|| Refusal::Failed(GithubError::BadReply.into()))
    }
}

impl GateSource for GithubGates {
    fn forge(&self) -> Forge {
        Forge::Github
    }

    fn reach(&self) -> BoxFuture<'_, Vec<Reach>> {
        Box::pin(async move {
            let login = self.0.github_user().await.ok().map(|user| user.login);
            let host = Forge::Github.host().to_owned();
            let Some(app) = self.0.inner.github.current() else {
                return vec![Reach {
                    host,
                    login,
                    ..Reach::default()
                }];
            };
            let found = lock(&app.found).clone();
            let mut reach = Reach {
                host,
                reader: true,
                asks_runs: found.asks_actions,
                login,
                ..Reach::default()
            };
            for name in &found.repos {
                let Some(repo) = RepoRef::github(name) else {
                    continue;
                };
                // A repo the check hasn't reached since `maxd` started
                // waits for it.
                let Some(installed) = found.installations.get(&repo.key()) else {
                    continue;
                };
                if installed.reads.actions {
                    reach.repos.push(repo);
                } else if !reach
                    .not_granted
                    .iter()
                    .any(|account| account.eq_ignore_ascii_case(repo.owner()))
                {
                    reach.not_granted.push(repo.owner().to_owned());
                }
            }
            vec![reach]
        })
    }

    fn sweep<'a>(
        &'a self,
        repo: &'a RepoRef,
        login: &'a str,
    ) -> BoxFuture<'a, Result<Option<Found>, ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/repos/{}/{}/environments?per_page={PAGE}",
                repo.owner(),
                repo.name()
            );
            let listed: Environments = self.read(repo, &path).await?;
            let mut names: Vec<String> = listed
                .environments
                .into_iter()
                .filter(|environment| {
                    environment.protection_rules.iter().any(|rule| {
                        rule.kind == "required_reviewers" && names(&rule.reviewers, login)
                    })
                })
                .map(|environment| environment.name)
                .collect();
            names.sort();
            // A repository with no environment that names you holds nothing
            // that waits on you.
            Ok((!names.is_empty()).then_some(Found {
                environments: names,
                manual_jobs: false,
            }))
        })
    }

    fn waiting<'a>(
        &'a self,
        repo: &'a RepoRef,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<Vec<Waiting>>, ForgeError>> {
        Box::pin(async move {
            let path = format!(
                "/repos/{}/{}/actions/runs?status=waiting&per_page={PAGE}",
                repo.owner(),
                repo.name()
            );
            Ok(match self.get::<Runs>(repo, &path, etag).await? {
                Fetched::Unchanged => Fetched::Unchanged,
                Fetched::Fresh { value, etag } => Fetched::Fresh {
                    value: value.workflow_runs.into_iter().map(RunReply::run).collect(),
                    etag,
                },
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
            let pending = self.pending(repo, run.id).await?;
            // A run held only by a wait timer names no one, and waits on no
            // one.
            let pending: Vec<Pending> = pending
                .into_iter()
                .filter(|pending| !pending.reviewers.is_empty())
                .collect();
            if pending.is_empty() {
                return Ok(Vec::new());
            }
            let path = format!(
                "/repos/{}/{}/actions/runs/{}/attempts/{}/jobs?per_page={PAGE}",
                repo.owner(),
                repo.name(),
                run.id,
                run.attempt
            );
            let jobs: Jobs = self.read(repo, &path).await?;
            let (jobs, job_count, since) = waiting_jobs(jobs.jobs);
            Ok(pending
                .into_iter()
                .filter_map(|pending| {
                    let environment = pending.environment.name.clone()?;
                    Some(Held {
                        kind: GateKind::EnvironmentReview,
                        for_you: pending.current_user_can_approve
                            || names(&pending.reviewers, login),
                        you_may_review: pending.current_user_can_approve,
                        reviewers: pending
                            .reviewers
                            .iter()
                            .filter_map(Reviewer::shown)
                            .collect(),
                        environment,
                        jobs: jobs.clone(),
                        job_count,
                        since,
                        url: run.url.clone(),
                        held_back: None,
                    })
                })
                .collect())
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        let paced = lock(&self.0.inner.github.pacing)
            .get(&repo.key())
            .copied()
            .unwrap_or_default();
        let now = self.0.now().0;
        Budget {
            poll_after: paced.poll_after,
            remaining: paced.remaining,
            limit: paced.limit,
            resets_in: paced
                .reset
                .map(|reset| Duration::from_millis(reset.saturating_mul(1000).saturating_sub(now))),
            ..Budget::default()
        }
    }

    fn answer<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        _kind: GateKind,
        environment: &'a str,
        answer: GateAnswer,
        comment: &'a str,
    ) -> BoxFuture<'a, Result<String, Refusal>> {
        // GitHub holds a run only at an environment's reviewers.
        Box::pin(async move {
            let user = self
                .0
                .github_user()
                .await
                .map_err(|err| Refusal::Failed(err.into()))?;
            // A newer attempt took this one's place: the answer was meant
            // for the run you saw.
            let latest: Standing = match self.read(repo, &Self::run_path(repo, run.id)).await {
                Ok(latest) => latest,
                Err(GithubError::Refused { status: 404, .. }) => return Err(Refusal::Gone),
                Err(err) => return Err(Refusal::Failed(err.into())),
            };
            if latest.run_attempt != run.attempt {
                return Err(Refusal::Gone);
            }
            let pending = self.pending_as_you(&user, repo, run.id).await?;
            let id = Self::waits_on_you(&pending, environment)?;
            let state = match answer {
                GateAnswer::Approve => "approved",
                GateAnswer::Reject => "rejected",
            };
            // GitHub asks for a comment; one you didn't type goes empty, as
            // a review on GitHub's own page does.
            let body = json!({
                "environment_ids": [id],
                "state": state,
                "comment": comment,
            });
            let path = format!("{}/pending_deployments", Self::run_path(repo, run.id));
            let api = &self.0.inner.github.api;
            let (path, body) = (path.as_str(), &body);
            let login = user.login.clone();
            let posted = self
                .0
                .again_if_refused(user.clone(), |user| async move {
                    api.send(Method::POST, path, &user.value, body).await
                })
                .await;
            match posted {
                Ok(_) => Ok(login),
                Err(GithubError::Refused { status: 404, .. }) => Err(Refusal::Gone),
                // Someone answered between the read and the post, or GitHub
                // changed its mind about you: read again to say which.
                Err(
                    err @ GithubError::Refused {
                        status: 403 | 422, ..
                    },
                ) => match refusal(err.clone()) {
                    Refusal::NotGranted => Err(Refusal::NotGranted),
                    _ => {
                        let again = self.pending_as_you(&user, repo, run.id).await?;
                        match Self::waits_on_you(&again, environment) {
                            Ok(_) => Err(Refusal::Failed(err.into())),
                            Err(why) => Err(why),
                        }
                    }
                },
                Err(err) => Err(refusal(err)),
            }
        })
    }

    fn standing<'a>(
        &'a self,
        repo: &'a RepoRef,
        run: &'a GateRun,
        etag: Option<&'a str>,
    ) -> BoxFuture<'a, Result<Fetched<RunStanding>, ForgeError>> {
        Box::pin(async move {
            let path = format!("{}/attempts/{}", Self::run_path(repo, run.id), run.attempt);
            Ok(match self.get::<Standing>(repo, &path, etag).await? {
                Fetched::Unchanged => Fetched::Unchanged,
                Fetched::Fresh { value, etag } => {
                    let state = state_of(&value.status, value.conclusion.as_deref());
                    let ended_at = if state.ended() {
                        value.updated_at.as_deref().and_then(parse_iso8601)
                    } else {
                        None
                    };
                    Fetched::Fresh {
                        value: RunStanding { state, ended_at },
                        etag,
                    }
                }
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
                "{}/attempts/{}/jobs?per_page={PAGE}",
                Self::run_path(repo, run.id),
                run.attempt
            );
            Ok(match self.get::<Jobs>(repo, &path, etag).await? {
                Fetched::Unchanged => Fetched::Unchanged,
                Fetched::Fresh { value, etag } => Fetched::Fresh {
                    value: value
                        .jobs
                        .into_iter()
                        .map(|job| JobProgress {
                            state: state_of(&job.status, job.conclusion.as_deref()),
                            name: job.name,
                        })
                        .collect(),
                    etag,
                },
            })
        })
    }
}
