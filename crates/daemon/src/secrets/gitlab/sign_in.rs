// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: the device
// flow's polling, what each answer means, when a session is refreshed and
// what ends it, the check again under the lock, and saving a refreshed pair
// only over the session it came from, rewritten in Rust for GitLab. The
// rest is MaxHQ's: each device signs in to each host by itself, a pasted
// token is the second way in, and the hourly check notes what went wrong.

//! Signing in to a GitLab host: the device flow of your own OAuth
//! application there, which needs only its public client ID and asks for
//! `api` and `read_user`, or `read_api` alone for a read-only sign-in; or
//! a token you made there. GitLab rotates the refresh token on each
//! refresh, so refreshes take a lock and go one at a time.

use std::future::Future;
use std::time::Duration;

use maxhq_core::forge::Forge;
use maxhq_protocol::gitlab::{ForgeHostSetup, ForgeSignInMethod, MAX_CLIENT_ID};
use maxhq_protocol::ids::SignInId;
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use serde::Deserialize;
use tracing::{info, warn};

use super::api::{Api, OauthReply};
use super::{after, checked, lock, reach, GitlabError, Pending, Session};
use crate::observe::claude::time::parse_iso8601;
use crate::secrets::{pasted, refused, Secrets, UserToken};

/// Where a device flow starts.
const AUTHORIZE_DEVICE: &str = "/oauth/authorize_device";
/// Where codes and refresh tokens are traded for tokens.
const TOKEN: &str = "/oauth/token";
/// The grant a device flow polls with.
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
/// What a sign-in that merges and approves asks for.
const SCOPES: &str = "api read_user";
/// What a read-only sign-in asks for.
const READ_SCOPES: &str = "read_api read_user";
/// An access token is refreshed this long before it expires.
const REFRESH_MARGIN: Duration = Duration::from_secs(5 * 60);
/// A token you gave is noted as about to expire this long before.
const EXPIRES_SOON: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// Seconds between polls when GitLab names none.
const POLL: u64 = 5;
/// Seconds `slow_down` adds.
const SLOW_DOWN: u64 = 5;
/// The longest token taken.
const MAX_TOKEN: usize = 1_000;
/// The most ended sign-ins remembered for `CheckForgeSignIn`.
const ENDED: usize = 32;

/// A code that ran out before you entered it.
const EXPIRED: &str = "The sign-in code ran out. Start the sign-in again.";
/// A sign-in you turned down on GitLab.
const DENIED: &str = "The sign-in was canceled on GitLab.";
/// A sign-in this device doesn't know, such as one from before a restart.
const GONE: &str = "This sign-in isn't waiting anymore. Start it again.";

/// What `GET /personal_access_tokens/self` says of a token.
#[derive(Deserialize)]
struct TokenInfo {
    #[serde(default)]
    scopes: Vec<String>,
    /// The day it expires, as `YYYY-MM-DD`.
    #[serde(default)]
    expires_at: Option<String>,
}

/// What one poll of the device flow comes to.
#[derive(Debug, PartialEq)]
enum Polled {
    /// You signed in.
    Token,
    /// Poll again after this many seconds.
    Wait(u64),
    /// The flow ended, for this reason.
    Failed(String),
}

/// What `reply` to a poll means, polling every `interval` seconds.
fn polled(reply: &OauthReply, interval: u64) -> Polled {
    if reply.access_token.is_some() {
        return Polled::Token;
    }
    match reply.error.as_deref() {
        Some("authorization_pending") => Polled::Wait(interval),
        Some("slow_down") => Polled::Wait(reply.interval.unwrap_or(interval + SLOW_DOWN)),
        Some("expired_token") => Polled::Failed(EXPIRED.to_owned()),
        Some("access_denied") => Polled::Failed(DENIED.to_owned()),
        _ => Polled::Failed(format!("GitLab refused the sign-in: {}", said(reply))),
    }
}

/// GitLab's words for a refusal in `reply`, kept short.
fn said(reply: &OauthReply) -> String {
    let text = reply
        .error_description
        .as_deref()
        .or(reply.error.as_deref())
        .unwrap_or("no reason given");
    text.chars().take(300).collect()
}

/// Whether `client_id` reads as an OAuth application's client ID.
fn client_id_ok(client_id: &str) -> bool {
    (1..=MAX_CLIENT_ID).contains(&client_id.len())
        && client_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

/// The midnight UTC a day such as `2026-12-31` ends at, when tokens expire.
fn end_of(day: &str) -> Option<Timestamp> {
    parse_iso8601(&format!("{day}T00:00:00Z"))
}

impl Session {
    /// Whether the access token serves as is: not refused and with more
    /// than [`REFRESH_MARGIN`] left.
    fn fresh(&self, now: Timestamp) -> bool {
        !self.refused
            && self
                .access_expires_at
                .is_none_or(|at| now.after(REFRESH_MARGIN) < at)
    }

    /// Whether the access token still works, if only just.
    fn usable(&self, now: Timestamp) -> bool {
        !self.refused && self.access_expires_at.is_none_or(|at| now < at)
    }

    fn token(&self) -> UserToken {
        UserToken {
            value: self.access_token.clone(),
            login: self.login.clone(),
        }
    }
}

impl Secrets {
    /// The API of the GitLab a sign-in or a setup names.
    pub(super) fn gitlab_api(&self, url: &str, ca: Option<&str>) -> Result<Api, GitlabError> {
        let http = self.gitlab().clients.get(&reach(url), ca)?;
        Ok(Api::new(http, &reach(url)))
    }

    /// The API of the GitLab at `host`, where this device signed in to it.
    pub(super) fn session_api(&self, host: &str) -> Result<Api, GitlabError> {
        let (url, ca) = lock(&self.gitlab().sessions)
            .get(host)
            .map(|session| (session.url.clone(), session.ca_cert.clone()))
            .ok_or_else(|| GitlabError::NotSignedIn(host.to_owned()))?;
        self.gitlab_api(&url, ca.as_deref())
    }

    /// Your token on `host`, refreshed first when it has under five minutes
    /// left or GitLab refused it. Read-only or not.
    pub(super) async fn gitlab_token(&self, host: &str) -> Result<UserToken, GitlabError> {
        let current = || lock(&self.gitlab().sessions).get(host).cloned();
        let session = current().ok_or_else(|| GitlabError::NotSignedIn(host.to_owned()))?;
        if session.fresh(self.now()) {
            return Ok(session.token());
        }
        let _refreshing = self.gitlab().refreshing.lock().await;
        // Another ask may have refreshed while this one waited.
        let session = current().ok_or_else(|| GitlabError::NotSignedIn(host.to_owned()))?;
        let now = self.now();
        if session.fresh(now) {
            return Ok(session.token());
        }
        if session.method != ForgeSignInMethod::DeviceFlow {
            // A token you gave can't be refreshed; GitLab refused it.
            return Err(GitlabError::NotSignedIn(host.to_owned()));
        }
        match self.refresh_gitlab(&session).await {
            Ok(token) => token.ok_or_else(|| GitlabError::NotSignedIn(host.to_owned())),
            Err(err) if session.usable(now) => {
                warn!(%host, "couldn't refresh the GitLab sign-in, so kept its token: {err}");
                Ok(session.token())
            }
            Err(err) => {
                warn!(%host, "couldn't refresh the GitLab sign-in: {err}");
                Err(err)
            }
        }
    }

    /// Runs `act` with `token` on `host`, and once more with a fresh token
    /// when GitLab refuses `token` with 401.
    pub(super) async fn again_if_refused_on<T, F, Fut>(
        &self,
        host: &str,
        token: UserToken,
        act: F,
    ) -> Result<T, GitlabError>
    where
        F: Fn(UserToken) -> Fut,
        Fut: Future<Output = Result<T, GitlabError>>,
    {
        let rejected = token.value.clone();
        match act(token).await {
            Err(GitlabError::Refused { status: 401, .. }) => {
                self.refuse_gitlab(host, &rejected);
                act(self.gitlab_token(host).await?).await
            }
            done => done,
        }
    }

    /// Marks `rejected` refused, so the next ask refreshes, and a token you
    /// gave shows why it stopped working.
    fn refuse_gitlab(&self, host: &str, rejected: &Secret) {
        let mut sessions = lock(&self.gitlab().sessions);
        let Some(session) = sessions
            .get_mut(host)
            .filter(|session| session.access_token == *rejected)
        else {
            return;
        };
        session.refused = true;
        if session.method == ForgeSignInMethod::Token {
            let problem = Some(
                "GitLab refused the token. It may have expired or been revoked. Sign in again with a new one."
                    .to_owned(),
            );
            if session.problem != problem {
                session.problem = problem;
                drop(sessions);
                self.publish_gitlab();
            }
        }
    }

    /// Refreshes `from`, which needs the lock held. None when GitLab ended
    /// the sign-in, which signs out, or when it changed meanwhile and has
    /// no session now.
    async fn refresh_gitlab(&self, from: &Session) -> Result<Option<UserToken>, GitlabError> {
        let (Some(refresh_token), Some(client_id)) = (&from.refresh_token, &from.client_id) else {
            warn!(host = %from.host, "the GitLab sign-in can't be refreshed, so it ended");
            self.replace_gitlab(from, None);
            return Ok(None);
        };
        let api = self.gitlab_api(&from.url, from.ca_cert.as_deref())?;
        let form = [
            ("client_id", client_id.as_str()),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token.expose()),
        ];
        let mut reply = api.oauth(TOKEN, &form).await?;
        if reply.error.as_deref() == Some("invalid_grant") {
            // You revoked the application, or an admin did.
            warn!(host = %from.host, "GitLab ended the GitLab sign-in");
            self.replace_gitlab(from, None);
            return Ok(None);
        }
        let Some(access_token) = reply.access_token.take() else {
            return Err(GitlabError::Refused {
                status: 200,
                message: said(&reply),
            });
        };
        let now = self.now();
        let next = Session {
            access_token,
            access_expires_at: after(now, reply.expires_in),
            refresh_token: reply.refresh_token.take().or(from.refresh_token.clone()),
            refused: false,
            problem: None,
            ..from.clone()
        };
        if self.replace_gitlab(from, Some(next.clone())) {
            info!(host = %next.host, login = %next.login, "refreshed the GitLab sign-in");
            return Ok(Some(next.token()));
        }
        Ok(lock(&self.gitlab().sessions)
            .get(&from.host)
            .map(Session::token))
    }

    /// Puts `next` in place of `from`, in the file and in memory, unless
    /// the sign-in changed since `from` was read. None signs out. Returns
    /// whether it was put in place.
    fn replace_gitlab(&self, from: &Session, next: Option<Session>) -> bool {
        let mut sessions = lock(&self.gitlab().sessions);
        if sessions
            .get(&from.host)
            .map(|session| &session.access_token)
            != Some(&from.access_token)
        {
            return false;
        }
        match next {
            Some(next) => {
                sessions.insert(from.host.clone(), next);
            }
            None => {
                sessions.remove(&from.host);
            }
        }
        // GitLab has retired the old pair, so the new one is used even when
        // the file can't take it.
        if let Err(err) = self.write_gitlab(&sessions) {
            warn!(host = %from.host, "couldn't store the refreshed GitLab sign-in: {err}");
        }
        drop(sessions);
        self.publish_gitlab();
        true
    }

    /// Checks one sign-in with GitLab: who it is, GitLab's version, a
    /// token's expiry, and a device flow's token refreshed when it's about
    /// to run out. What went wrong shows on its credential.
    pub(super) async fn check_gitlab_host(&self, host: &str) {
        let token = match self.gitlab_token(host).await {
            Ok(token) => token,
            Err(err) => return self.note_gitlab(host, Some(err.to_string()), None),
        };
        let Ok(api) = self.session_api(host) else {
            return;
        };
        let checked = self
            .again_if_refused_on(host, token, |token| {
                let api = &api;
                async move { api.user(&token.value).await }
            })
            .await;
        let problem = match checked {
            Ok(_) => None,
            Err(GitlabError::Refused { status: 401, .. }) => {
                Some("GitLab refused this sign-in. Sign in again.".to_owned())
            }
            // Out of reach for now says nothing about the sign-in.
            Err(_) => return,
        };
        let version = match self.gitlab_token(host).await {
            Ok(token) => api
                .get(&token.value, "/metadata")
                .await
                .ok()
                .and_then(|(value, _)| value["version"].as_str().map(str::to_owned)),
            Err(_) => None,
        };
        let soon = lock(&self.gitlab().sessions).get(host).and_then(|session| {
            session
                .token_expires_at
                .filter(|at| self.now().after(EXPIRES_SOON) > *at)
        });
        let problem = problem.or_else(|| {
            soon.map(|_| {
                "This token expires within a week. Make a new one and sign in with it.".to_owned()
            })
        });
        self.note_gitlab(host, problem, version);
    }

    /// Keeps `problem` and, where it's known, GitLab's `version` on the
    /// sign-in to `host`, and shows them when they changed.
    fn note_gitlab(&self, host: &str, problem: Option<String>, version: Option<String>) {
        let mut sessions = lock(&self.gitlab().sessions);
        let Some(session) = sessions.get_mut(host) else {
            return;
        };
        let version = version.or_else(|| session.version.clone());
        if session.problem == problem && session.version == version {
            return;
        }
        session.problem = problem;
        session.version = version;
        if let Err(err) = self.write_gitlab(&sessions) {
            warn!(%host, "couldn't store the GitLab sign-in: {err}");
        }
        drop(sessions);
        self.publish_gitlab();
    }

    /// Answers `BeginForgeSignIn`: starts the device flow of your OAuth
    /// application on the host and polls for you in the background. A
    /// newer sign-in to the same host replaces one still waiting.
    pub(in crate::secrets) async fn begin_forge_sign_in(
        &self,
        forge: Forge,
        host: String,
        setup: ForgeHostSetup,
    ) -> ActionOutcome {
        let (host, url) = match checked(forge, &host, &setup) {
            Ok(checked) => checked,
            Err(why) => return refused(why),
        };
        let client_id = setup
            .client_id
            .as_deref()
            .map(str::trim)
            .unwrap_or_default();
        if client_id.is_empty() {
            return refused(format!(
                "Add the client ID of your OAuth application on {host} first. Settings shows how to make one."
            ));
        }
        if !client_id_ok(client_id) {
            return refused("That doesn't read as a client ID.");
        }
        let api = match self.gitlab_api(&url, setup.ca_cert.as_deref()) {
            Ok(api) => api,
            Err(err) => return refused(err.to_string()),
        };
        let scope = if setup.read_only { READ_SCOPES } else { SCOPES };
        let form = [("client_id", client_id), ("scope", scope)];
        let reply = match api.oauth(AUTHORIZE_DEVICE, &form).await {
            Ok(reply) => reply,
            Err(GitlabError::Refused { status: 404, .. }) => {
                return refused(format!(
                    "{host} doesn't offer the device flow, which came in GitLab 17.9. Sign in with a token instead."
                ))
            }
            Err(err) => {
                warn!(%host, "couldn't start a GitLab sign-in: {err}");
                return refused(format!("GitLab wouldn't start the sign-in. {err}"));
            }
        };
        let OauthReply {
            device_code: Some(device_code),
            user_code: Some(user_code),
            verification_uri: Some(verification_uri),
            expires_in: Some(expires_in),
            interval,
            ..
        } = reply
        else {
            if reply.error.as_deref() == Some("invalid_client") {
                return refused(format!(
                    "{host} doesn't know that client ID, or the application is confidential. Make a non-confidential OAuth application there with the Device Authorization Grant, then sign in again."
                ));
            }
            return refused(format!(
                "GitLab wouldn't start the sign-in: {}",
                said(&reply)
            ));
        };

        let sign_in = SignInId::generate();
        let expires_at = self.now().after(Duration::from_secs(expires_in));
        let secrets = self.clone();
        let start = Started {
            host: host.clone(),
            url,
            client_id: client_id.to_owned(),
            setup,
        };
        let mut pending = lock(&self.gitlab().pending);
        let task = tokio::spawn(async move {
            let polled = secrets
                .poll_gitlab(&start, &device_code, expires_in, interval)
                .await;
            // Storing it writes the file, which goes off the async threads.
            let host = start.host;
            let _ = tokio::task::spawn_blocking(move || {
                secrets.finish_gitlab(&host, sign_in, polled);
            })
            .await;
        });
        let replaced = pending.insert(
            host.clone(),
            Pending {
                id: sign_in,
                task: task.abort_handle(),
            },
        );
        drop(pending);
        if let Some(replaced) = replaced {
            replaced.task.abort();
            info!(sign_in = %replaced.id, "a newer GitLab sign-in replaced this one");
        }
        info!(%sign_in, %host, "started a GitLab sign-in");
        ActionOutcome::DeviceCode {
            sign_in,
            user_code,
            verification_uri,
            expires_at,
        }
    }

    /// Answers `CancelForgeSignIn`: stops polling for `sign_in`. One that
    /// already ended counts as stopped.
    pub(in crate::secrets) fn cancel_forge_sign_in(&self, sign_in: SignInId) -> ActionOutcome {
        let mut pending = lock(&self.gitlab().pending);
        let host = pending
            .iter()
            .find(|(_, waiting)| waiting.id == sign_in)
            .map(|(host, _)| host.clone());
        if let Some(waiting) = host.and_then(|host| pending.remove(&host)) {
            waiting.task.abort();
            info!(%sign_in, "canceled the GitLab sign-in");
        }
        ActionOutcome::Done
    }

    /// Answers `CheckForgeSignIn`: done while `sign_in` waits and once it
    /// signed you in, refused with why once it ended otherwise.
    pub(in crate::secrets) fn check_forge_sign_in(&self, sign_in: SignInId) -> ActionOutcome {
        let pending = lock(&self.gitlab().pending);
        if pending.values().any(|waiting| waiting.id == sign_in) {
            return ActionOutcome::Done;
        }
        match lock(&self.gitlab().ended).get(&sign_in) {
            Some(None) => ActionOutcome::Done,
            Some(Some(why)) => refused(why.clone()),
            None => refused(GONE),
        }
    }

    /// Polls GitLab with `device_code` until you authorize the
    /// application, then asks who you are. The error says why the flow
    /// ended.
    async fn poll_gitlab(
        &self,
        start: &Started,
        device_code: &Secret,
        expires_in: u64,
        interval: Option<u64>,
    ) -> Result<Session, String> {
        let api = self
            .gitlab_api(&start.url, start.setup.ca_cert.as_deref())
            .map_err(|err| err.to_string())?;
        let clock = lock(&self.gitlab().clock).clone();
        let deadline = clock.now() + Duration::from_secs(expires_in);
        let mut interval = interval.unwrap_or(POLL);
        let form = [
            ("client_id", start.client_id.as_str()),
            ("device_code", device_code.expose()),
            ("grant_type", DEVICE_GRANT),
        ];
        let mut reply = loop {
            clock
                .sleep_until(clock.now() + Duration::from_secs(interval))
                .await;
            if clock.now() >= deadline {
                return Err(EXPIRED.to_owned());
            }
            // A dropped poll is tried again on the next one, since the code
            // works until it expires.
            let Ok(reply) = api.oauth(TOKEN, &form).await else {
                continue;
            };
            match polled(&reply, interval) {
                Polled::Token => break reply,
                Polled::Wait(next) => interval = next,
                Polled::Failed(why) => return Err(why),
            }
        };
        let Some(access_token) = reply.access_token.take() else {
            return Err("GitLab's reply wasn't what this device expected.".to_owned());
        };
        let you = api
            .user(&access_token)
            .await
            .map_err(|err| format!("GitLab signed you in but wouldn't say who you are. {err}"))?;
        let version = version(&api, &access_token).await;
        let now = self.now();
        Ok(Session {
            host: start.host.clone(),
            url: start.url.clone(),
            method: ForgeSignInMethod::DeviceFlow,
            access_token,
            access_expires_at: after(now, reply.expires_in),
            refresh_token: reply.refresh_token.take(),
            client_id: Some(start.client_id.clone()),
            read_only: start.setup.read_only,
            ca_cert: start.setup.ca_cert.clone(),
            login: you.username,
            user_id: you.id,
            version,
            token_expires_at: None,
            signed_in_at: now,
            problem: None,
            refused: false,
        })
    }

    /// Stores and publishes the session `polled` gave, unless a newer
    /// sign-in or a cancel took its place meanwhile, and keeps how it
    /// ended for `CheckForgeSignIn`.
    fn finish_gitlab(&self, host: &str, sign_in: SignInId, polled: Result<Session, String>) {
        {
            let mut pending = lock(&self.gitlab().pending);
            if pending
                .get(host)
                .is_none_or(|waiting| waiting.id != sign_in)
            {
                return;
            }
            pending.remove(host);
        }
        let stored = polled.and_then(|session| self.keep_session(session));
        let mut ended = lock(&self.gitlab().ended);
        if ended.len() >= ENDED {
            ended.clear();
        }
        ended.insert(sign_in, stored.as_ref().err().cloned());
        drop(ended);
        match stored {
            Ok(login) => info!(%sign_in, %host, %login, "signed in to GitLab"),
            Err(why) => warn!(%sign_in, %host, "the GitLab sign-in ended: {why}"),
        }
    }

    /// Stores `session` over any sign-in to its host, and publishes it.
    /// Returns who it signs in as.
    fn keep_session(&self, session: Session) -> Result<String, String> {
        let login = session.login.clone();
        let host = session.host.clone();
        let mut sessions = lock(&self.gitlab().sessions);
        let before = sessions.insert(host.clone(), session);
        if let Err(err) = self.write_gitlab(&sessions) {
            match before {
                Some(before) => sessions.insert(host, before),
                None => sessions.remove(&host),
            };
            return Err(format!("This device couldn't store the sign-in: {err}"));
        }
        drop(sessions);
        lock(&self.gitlab().cache).forget(|key| key.starts_with(&format!("{host}/")));
        self.publish_gitlab();
        Ok(login)
    }

    /// Answers `SetForgeToken`: checks who `token` signs in as on the host
    /// and what it may do, then keeps it. A token that may only read signs
    /// in read-only.
    pub(in crate::secrets) async fn set_forge_token(
        &self,
        forge: Forge,
        host: String,
        token: Secret,
        setup: ForgeHostSetup,
    ) -> ActionOutcome {
        let (host, url) = match checked(forge, &host, &setup) {
            Ok(checked) => checked,
            Err(why) => return refused(why),
        };
        let Some(token) = pasted(token, MAX_TOKEN) else {
            return refused("That doesn't look like a token.");
        };
        let api = match self.gitlab_api(&url, setup.ca_cert.as_deref()) {
            Ok(api) => api,
            Err(err) => return refused(err.to_string()),
        };
        let you = match api.user(&token).await {
            Ok(you) => you,
            Err(GitlabError::Refused { status: 401, .. }) => {
                return refused(format!("{host} didn't take that token. Check it, and that it hasn't expired."))
            }
            Err(GitlabError::Refused { status: 403, .. }) => {
                return refused("That token can't read the API. Give it the read_api scope, or api to merge and approve.")
            }
            Err(err) => return refused(format!("GitLab wouldn't say who the token is. {err}")),
        };
        // A personal or fine-grained token says what it may do and when it
        // expires. Another kind says nothing, and is taken as you chose.
        let info = api
            .get(&token, "/personal_access_tokens/self")
            .await
            .ok()
            .and_then(|(value, _)| TokenInfo::deserialize(&value).ok());
        let reads_only = info.as_ref().is_some_and(|info| {
            !info.scopes.is_empty() && !info.scopes.iter().any(|scope| scope == "api")
        });
        let version = version(&api, &token).await;
        let now = self.now();
        let session = Session {
            host: host.clone(),
            url,
            method: ForgeSignInMethod::Token,
            access_token: token,
            access_expires_at: None,
            refresh_token: None,
            client_id: None,
            read_only: setup.read_only || reads_only,
            ca_cert: setup.ca_cert,
            login: you.username,
            user_id: you.id,
            version,
            token_expires_at: info
                .and_then(|info| info.expires_at)
                .as_deref()
                .and_then(end_of),
            signed_in_at: now,
            problem: None,
            refused: false,
        };
        let secrets = self.clone();
        let kept = tokio::task::spawn_blocking(move || secrets.keep_session(session))
            .await
            .unwrap_or_else(|_| Err("This device couldn't store the sign-in.".to_owned()));
        match kept {
            Ok(login) => {
                info!(%host, %login, "signed in to GitLab with a token");
                ActionOutcome::Done
            }
            Err(why) => refused(why),
        }
    }
}

/// What a device flow needs while it polls.
struct Started {
    host: String,
    url: String,
    client_id: String,
    setup: ForgeHostSetup,
}

/// GitLab's version, as `/metadata` says, where the token may read it.
async fn version(api: &Api, token: &Secret) -> Option<String> {
    let (value, _) = api.get(token, "/metadata").await.ok()?;
    value["version"].as_str().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(error: &str) -> OauthReply {
        OauthReply {
            error: Some(error.to_owned()),
            ..OauthReply::default()
        }
    }

    #[test]
    fn each_poll_answer_means_what_gitlab_says() {
        assert_eq!(polled(&reply("authorization_pending"), 5), Polled::Wait(5));
        assert_eq!(polled(&reply("slow_down"), 5), Polled::Wait(10));
        assert_eq!(
            polled(&reply("expired_token"), 5),
            Polled::Failed(EXPIRED.to_owned())
        );
        assert_eq!(
            polled(&reply("access_denied"), 5),
            Polled::Failed(DENIED.to_owned())
        );
        assert!(
            matches!(polled(&reply("invalid_grant"), 5), Polled::Failed(why) if why.contains("invalid_grant"))
        );
        assert!(client_id_ok("0123abcd"));
        assert!(!client_id_ok("has space"));
        assert_eq!(end_of("2026-12-31"), parse_iso8601("2026-12-31T00:00:00Z"));
        assert_eq!(end_of("soon"), None);
    }
}
