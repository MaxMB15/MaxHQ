// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! GitLab's reads and writes for the merge requests' source, through a
//! cache. A host this device signed in to is read with that sign-in,
//! read-only or not, and one only `glab` is signed in to through `glab`.
//! Every request counts: gitlab.com counts a 304 too, against 5,000 an
//! hour and 100 a minute for each person, so the watcher's pace comes from
//! what this device sent in the last hour and minute there, and elsewhere
//! from what GitLab's `RateLimit-*` headers say. A 429's `Retry-After`
//! holds every read of that host.

use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::pulls::cadence::{Budget, Cadence};
use maxhq_protocol::gitlab::GitlabSettings;
use maxhq_protocol::state::{Entity, EntityKey};
use reqwest::Method;
use serde_json::Value;

use super::api::Paced;
use super::{lock, GitlabError};
use crate::pulls::gitlab::GitlabReads;
use crate::secrets::{Secrets, UserToken};

/// gitlab.com's requests an hour and a minute for each person on Free.
const COM_HOUR: u32 = 5_000;
const COM_MINUTE: u32 = 100;
/// The windows those count in.
const HOUR: Duration = Duration::from_secs(60 * 60);
const MINUTE: Duration = Duration::from_secs(60);

/// How fast each host may be read.
#[derive(Default)]
pub struct Rates {
    hosts: HashMap<String, Rate>,
}

/// What's known of one host's rate limit.
#[derive(Default)]
struct Rate {
    /// When each request of the last hour went out, oldest first.
    sent: VecDeque<Instant>,
    /// What GitLab last said of its limit.
    paced: Paced,
    /// Until when GitLab asked to wait.
    wait_until: Option<Instant>,
}

impl Rates {
    /// Counts a request to `host` at `now`, and what its reply said.
    fn sent(&mut self, host: &str, now: Instant, paced: Option<Paced>) {
        let rate = self.hosts.entry(host.to_owned()).or_default();
        rate.sent.push_back(now);
        while rate
            .sent
            .front()
            .is_some_and(|at| now.duration_since(*at) >= HOUR)
        {
            rate.sent.pop_front();
        }
        if let Some(paced) = paced {
            rate.paced = paced;
        }
    }

    /// Holds reads of `host` until `until`.
    fn wait(&mut self, host: &str, until: Instant) {
        let rate = self.hosts.entry(host.to_owned()).or_default();
        rate.wait_until = Some(rate.wait_until.map_or(until, |at| at.max(until)));
    }

    /// How long reads of `host` are held, from `now`.
    fn held(&self, host: &str, now: Instant) -> Option<Duration> {
        let until = self.hosts.get(host)?.wait_until?;
        (until > now).then(|| until - now)
    }

    /// How fast `host` may be read at `now`, with `settings`' cadence and
    /// reserve. `unix` is now in seconds since 1970, for GitLab's resets.
    pub fn budget(&self, host: &str, now: Instant, unix: u64, settings: &GitlabSettings) -> Budget {
        let cadence = Cadence {
            list: minutes(settings.list_minutes),
            active: minutes(settings.active_minutes),
            quiet: minutes(settings.quiet_minutes),
        };
        let mut budget = Budget {
            reserve: Some(u32::from(settings.reserve_hour)),
            cadence: Some(cadence),
            ..Budget::default()
        };
        let Some(rate) = self.hosts.get(host) else {
            return budget;
        };
        let within = |window: Duration| {
            rate.sent
                .iter()
                .filter(|at| now.duration_since(**at) < window)
                .count()
        };
        let frees = |window: Duration| {
            rate.sent
                .iter()
                .find(|at| now.duration_since(**at) < window)
                .map(|oldest| window.saturating_sub(now.duration_since(*oldest)))
        };
        if host == "gitlab.com" {
            let hour = u32::try_from(within(HOUR)).unwrap_or(u32::MAX);
            budget.remaining = Some(COM_HOUR.saturating_sub(hour));
            budget.limit = Some(COM_HOUR);
            budget.resets_in = frees(HOUR);
            let minute = u32::try_from(within(MINUTE)).unwrap_or(u32::MAX);
            let room = COM_MINUTE.saturating_sub(u32::from(settings.reserve_minute));
            if minute >= room {
                budget.poll_after = frees(MINUTE);
            }
        } else if let Some(remaining) = rate.paced.remaining {
            budget.remaining = Some(remaining);
            budget.limit = rate.paced.limit;
            budget.resets_in = rate
                .paced
                .reset
                .map(|reset| Duration::from_secs(reset.saturating_sub(unix)));
        }
        if let Some(held) = self.held(host, now) {
            budget.poll_after = Some(budget.poll_after.map_or(held, |after| after.max(held)));
        }
        budget
    }
}

fn minutes(minutes: u16) -> Duration {
    Duration::from_secs(u64::from(minutes) * 60)
}

/// What reads a host.
enum Reader {
    /// This device's sign-in, with its token now.
    Signed(UserToken),
    /// `glab`'s own login.
    Glab,
}

impl Secrets {
    /// What reads `host` now: this device's sign-in, else `glab`.
    async fn gitlab_reader(&self, host: &str) -> Result<Reader, GitlabError> {
        let signed = lock(&self.gitlab().sessions).contains_key(host);
        if signed {
            return self.gitlab_token(host).await.map(Reader::Signed);
        }
        let glab = lock(&self.gitlab().glab_hosts)
            .iter()
            .any(|seen| seen.host == host);
        if glab {
            Ok(Reader::Glab)
        } else {
            Err(GitlabError::NotSignedIn(host.to_owned()))
        }
    }

    /// The device's settings for reading GitLab.
    pub(crate) fn gitlab_settings(&self) -> GitlabSettings {
        match self
            .inner
            .hub
            .get(&EntityKey::DeviceSettings(self.device()))
        {
            Some(Entity::DeviceSettings(settings)) => settings.gitlab,
            _ => GitlabSettings::default(),
        }
    }

    /// Counts what `done` came to against `host`'s rate.
    fn counted<T>(&self, host: &str, done: &Result<(T, Paced), GitlabError>) {
        let now = Instant::now();
        let mut rates = lock(&self.gitlab().rates);
        match done {
            Ok((_, paced)) => rates.sent(host, now, Some(*paced)),
            Err(GitlabError::RateLimited(wait)) => {
                rates.sent(host, now, None);
                rates.wait(host, now + Duration::from_secs(*wait));
            }
            Err(_) => rates.sent(host, now, None),
        }
    }

    /// Refuses a read while GitLab asked `host`'s reads to wait.
    fn not_held(&self, host: &str) -> Result<(), GitlabError> {
        match lock(&self.gitlab().rates).held(host, Instant::now()) {
            Some(held) => Err(GitlabError::RateLimited(held.as_secs().max(1))),
            None => Ok(()),
        }
    }

    /// What `key` holds, if it's still fresh, else what `read` gives,
    /// kept for `fresh`.
    async fn cached<F>(
        &self,
        host: &str,
        key: String,
        fresh: Duration,
        read: F,
    ) -> Result<Arc<Value>, GitlabError>
    where
        F: AsyncFnOnce(Reader) -> Result<(Value, Paced), GitlabError>,
    {
        if let Some(value) = lock(&self.gitlab().cache).fresh(&key, self.now()) {
            return Ok(value);
        }
        self.not_held(host)?;
        let reader = self.gitlab_reader(host).await?;
        let done = read(reader).await;
        self.counted(host, &done);
        let (value, _) = done?;
        Ok(lock(&self.gitlab().cache).keep(key, value, None, fresh, self.now()))
    }
}

/// What a REST read of `path` on `host` is kept under.
fn rest_key(host: &str, path: &str) -> String {
    format!("gitlab {host}/api{path}")
}

/// What a query named `name` about `about` on `host` is kept under.
fn query_key(host: &str, name: &str, about: &str) -> String {
    format!("gitlab {host}/graphql/{name}/{about}")
}

impl GitlabReads for Secrets {
    fn get<'a>(
        &'a self,
        repo: &'a RepoRef,
        path: String,
        fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        Box::pin(async move {
            let host = repo.host();
            let key = rest_key(host, &path);
            self.cached(host, key, fresh, async |reader| match reader {
                Reader::Signed(token) => {
                    let api = self.session_api(host)?;
                    let api = &api;
                    let path = &path;
                    self.again_if_refused_on(host, token, |token| async move {
                        api.get(&token.value, path).await
                    })
                    .await
                }
                Reader::Glab => self.gitlab().glab().get(host, &path).await,
            })
            .await
        })
    }

    fn query<'a>(
        &'a self,
        repo: &'a RepoRef,
        name: &'static str,
        query: &'static str,
        variables: Vec<(&'static str, String)>,
        fresh: Duration,
    ) -> BoxFuture<'a, Result<Arc<Value>, GitlabError>> {
        Box::pin(async move {
            let host = repo.host();
            let about: Vec<&str> = variables.iter().map(|(_, value)| value.as_str()).collect();
            let key = query_key(host, name, &about.join("/").to_ascii_lowercase());
            self.cached(host, key, fresh, async |reader| match reader {
                Reader::Signed(token) => {
                    let api = self.session_api(host)?;
                    let object: serde_json::Map<String, Value> = variables
                        .iter()
                        .map(|(name, value)| ((*name).to_owned(), Value::String(value.clone())))
                        .collect();
                    let object = Value::Object(object);
                    let (api, object) = (&api, &object);
                    self.again_if_refused_on(host, token, |token| async move {
                        api.graphql(&token.value, query, object).await
                    })
                    .await
                }
                Reader::Glab => self.gitlab().glab().graphql(host, query, &variables).await,
            })
            .await
        })
    }

    fn send<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        method: Method,
        path: String,
        body: Value,
    ) -> BoxFuture<'a, Result<Value, GitlabError>> {
        Box::pin(async move {
            let host = repo.host();
            self.not_held(host)?;
            let api = self.session_api(host)?;
            let (api, path, body) = (&api, &path, &body);
            let done = self
                .again_if_refused_on(host, user.clone(), |token| {
                    let method = method.clone();
                    async move {
                        api.send(method, path, &token.value, body)
                            .await
                            .map(|value| (value, Paced::default()))
                    }
                })
                .await;
            self.counted(host, &done);
            done.map(|(value, _)| value)
        })
    }

    fn mutate<'a>(
        &'a self,
        user: &'a UserToken,
        repo: &'a RepoRef,
        mutation: &'static str,
        variables: Value,
    ) -> BoxFuture<'a, Result<Value, GitlabError>> {
        Box::pin(async move {
            let host = repo.host();
            self.not_held(host)?;
            let api = self.session_api(host)?;
            let (api, variables) = (&api, &variables);
            let done = self
                .again_if_refused_on(host, user.clone(), |token| async move {
                    api.graphql(&token.value, mutation, variables).await
                })
                .await;
            self.counted(host, &done);
            done.map(|(value, _)| value)
        })
    }

    fn pacing(&self, repo: &RepoRef) -> Budget {
        let unix = self.now().0 / 1_000;
        lock(&self.gitlab().rates).budget(
            repo.host(),
            Instant::now(),
            unix,
            &self.gitlab_settings().in_range(),
        )
    }

    fn forget(&self, repo: &RepoRef, number: Option<u64>) {
        let host = repo.host();
        let project = crate::pulls::gitlab::project_id(repo);
        let path = repo.key();
        let mut cache = lock(&self.gitlab().cache);
        let list = format!("{host}/graphql/list/{path}");
        let rest = format!("{host}/api/projects/{project}/merge_requests");
        cache.forget(|key| key == list || key.starts_with(&format!("{rest}?")));
        if let Some(number) = number {
            let one = format!("{host}/graphql/mr/{path}/{number}");
            let rest = format!("{rest}/{number}");
            cache.forget(|key| {
                key == one
                    || key == rest
                    || key.starts_with(&format!("{rest}/"))
                    || key.starts_with(&format!("{rest}?"))
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gitlab_com_keeps_your_share_of_each_hour_and_minute() {
        let settings = GitlabSettings::default();
        let start = Instant::now();
        let mut rates = Rates::default();
        let budget = rates.budget("gitlab.com", start, 0, &settings);
        assert_eq!(budget.reserve, Some(1_000));
        assert_eq!(budget.cadence.unwrap().quiet, Duration::from_secs(600));
        assert_eq!(budget.remaining, None);
        for _ in 0..80 {
            rates.sent("gitlab.com", start, None);
        }
        let budget = rates.budget("gitlab.com", start + Duration::from_secs(10), 0, &settings);
        assert_eq!(budget.remaining, Some(4_920));
        assert_eq!(budget.limit, Some(5_000));
        // 80 of the 100 a minute are out and 20 are yours, so the next read
        // waits for the minute to free up.
        assert_eq!(budget.poll_after, Some(Duration::from_secs(50)));
        let later = rates.budget("gitlab.com", start + Duration::from_secs(61), 0, &settings);
        assert_eq!(later.poll_after, None);
    }

    #[test]
    fn another_gitlab_paces_by_what_it_says() {
        let settings = GitlabSettings::default();
        let now = Instant::now();
        let mut rates = Rates::default();
        let said = Paced {
            remaining: Some(900),
            limit: Some(7_200),
            reset: Some(1_000),
        };
        rates.sent("gitlab.example.test", now, Some(said));
        let budget = rates.budget("gitlab.example.test", now, 400, &settings);
        assert_eq!(budget.remaining, Some(900));
        assert_eq!(budget.resets_in, Some(Duration::from_secs(600)));
        rates.wait("gitlab.example.test", now + Duration::from_secs(30));
        let budget = rates.budget("gitlab.example.test", now, 400, &settings);
        assert_eq!(budget.poll_after, Some(Duration::from_secs(30)));
        assert_eq!(
            rates.held("gitlab.example.test", now + Duration::from_secs(31)),
            None
        );
    }
}
