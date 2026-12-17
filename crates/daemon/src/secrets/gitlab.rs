// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Your sign-ins to GitLab hosts on this device. GitLab has nothing like a
//! GitHub App, so each device that reads a GitLab signs in to it by
//! itself: through your own OAuth application's device flow there, with a
//! token you made there, or, for reads only, through `glab`'s own login.
//! Every sign-in is kept in [`GITLAB_FILE`], one for each host, and its
//! token never leaves `maxd`: not to a client, a link, a guest or an agent.
//!
//! A host counts as GitLab once this device signed in to it or `glab` is
//! signed in to it here, and this store tells `maxhq_core::forge` so
//! through its [`Known`]. MaxHQ never guesses a host from its name and
//! never probes one it doesn't know.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use maxhq_core::forge::{Forge, Known, KnownHost};
use maxhq_protocol::gitlab::{ForgeHostSetup, ForgeSignInMethod};
use maxhq_protocol::ids::{CredentialId, DeviceId, SignInId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Credential, CredentialKind};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use tracing::{info, warn};
use zeroize::Zeroizing;

use self::api::Clients;
pub use self::glab::{Glab, GlabHost};
use super::github::cache::Cache;
use super::{refused, Secrets, UserToken};
use crate::forge::ForgeError;
use crate::session::clock::{Clock, SystemClock};

mod api;
mod containers;
#[cfg(test)]
pub(crate) mod fake;
mod gates;
mod glab;
mod hooks;
mod items;
mod reads;
mod sign_in;
#[cfg(test)]
mod tests;

pub use self::containers::ContainerToken;
pub use self::gates::GitlabGates;
pub use self::reads::Rates;

/// Your sign-ins to GitLab hosts.
pub const GITLAB_FILE: &str = "gitlab.json";

/// Why a GitLab couldn't be read or acted on.
#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum GitlabError {
    /// Nothing on this device reads the host.
    #[error(
        "This device isn't signed in to {0}, and glab isn't either. Sign in to it in Settings."
    )]
    NotSignedIn(String),
    /// The sign-in only reads.
    #[error(
        "Your sign-in to {0} on this device only reads. Sign in again without Read only to merge and approve here."
    )]
    ReadOnly(String),
    /// GitLab said no.
    #[error("GitLab refused with {status}: {message}")]
    Refused {
        /// The HTTP status.
        status: u16,
        /// GitLab's message.
        message: String,
    },
    /// GitLab asked to wait this many seconds.
    #[error("GitLab asked this device to slow down. It reads again in {0} seconds.")]
    RateLimited(u64),
    /// GitLab couldn't be reached.
    #[error("This device couldn't reach GitLab: {0}")]
    Unreachable(String),
    /// GitLab's reply wasn't what its API promises.
    #[error("GitLab's reply wasn't what this device expected.")]
    BadReply,
    /// `glab` ran but couldn't read from GitLab.
    #[error("glab couldn't read from GitLab: {0}")]
    GlabFailed(String),
    /// A container workspace can't have a token, for this reason.
    #[error("{0}")]
    Container(String),
}

impl From<GitlabError> for ForgeError {
    fn from(err: GitlabError) -> Self {
        match err {
            GitlabError::NotSignedIn(_) => Self::NoReader(err.to_string()),
            GitlabError::Refused { status, .. } => Self::Refused {
                status,
                message: err.to_string(),
            },
            err => Self::Failed(err.to_string()),
        }
    }
}

/// One sign-in, as [`GITLAB_FILE`] keeps it.
#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Session {
    /// The host, in lower case.
    host: String,
    /// Where GitLab is.
    url: String,
    /// How the device signed in: the device flow or a token.
    method: ForgeSignInMethod,
    access_token: Secret,
    /// None for a token that doesn't expire on its own.
    #[serde(default)]
    access_expires_at: Option<Timestamp>,
    #[serde(default)]
    refresh_token: Option<Secret>,
    /// The OAuth application the device flow went through.
    #[serde(default)]
    client_id: Option<String>,
    /// Whether it only reads.
    #[serde(default)]
    read_only: bool,
    /// A CA certificate GitLab's TLS may chain to, as PEM.
    #[serde(default)]
    ca_cert: Option<String>,
    login: String,
    user_id: u64,
    /// GitLab's version, as it last said.
    #[serde(default)]
    version: Option<String>,
    /// When a token you gave stops working, as GitLab said.
    #[serde(default)]
    token_expires_at: Option<Timestamp>,
    signed_in_at: Timestamp,
    /// The last thing that went wrong with it.
    #[serde(default)]
    problem: Option<String>,
    /// GitLab refused the access token, so it's refreshed before reuse.
    #[serde(skip)]
    refused: bool,
}

/// [`GITLAB_FILE`].
#[derive(Default, Serialize, Deserialize)]
struct Kept {
    sessions: Vec<Session>,
}

/// A device flow polling for you.
struct Pending {
    id: SignInId,
    task: tokio::task::AbortHandle,
}

/// What this device holds for GitLab.
pub struct Gitlab {
    /// The sign-ins by host. Changes to them and to the file go together
    /// under this lock.
    sessions: Mutex<BTreeMap<String, Session>>,
    /// Held through each refresh, since each one rotates the refresh token.
    refreshing: tokio::sync::Mutex<()>,
    /// The device flow polling for you on each host, if any.
    pending: Mutex<HashMap<String, Pending>>,
    /// How the device flows that ended came out: none once they signed
    /// you in, else why not.
    ended: Mutex<HashMap<SignInId, Option<String>>>,
    /// `glab`, and the hosts it said it's signed in to.
    glab: Mutex<Arc<Glab>>,
    glab_hosts: Mutex<Vec<GlabHost>>,
    /// What this store tells `maxhq_core::forge` of GitLab hosts.
    known: Known,
    /// The client for each host's CA certificate.
    clients: Clients,
    /// What was read lately.
    cache: Mutex<Cache>,
    /// How fast each host may be read.
    rates: Mutex<Rates>,
    /// The tokens container workspaces use.
    containers: containers::Containers,
    /// What polling waits on. Tests bring their own.
    clock: Mutex<Arc<dyn Clock>>,
}

impl Default for Gitlab {
    /// Reads through the `glab` installed here. A test's store has none,
    /// so no test runs the real one.
    fn default() -> Self {
        #[cfg(test)]
        let glab = Glab::fake(|_| Err(super::github::RunError::Missing));
        #[cfg(not(test))]
        let glab = Glab::installed();
        Self::with_glab(glab)
    }
}

impl Gitlab {
    /// A store that reads through `glab`.
    pub fn with_glab(glab: Glab) -> Self {
        Self {
            sessions: Mutex::new(BTreeMap::new()),
            refreshing: tokio::sync::Mutex::new(()),
            pending: Mutex::new(HashMap::new()),
            ended: Mutex::new(HashMap::new()),
            glab: Mutex::new(Arc::new(glab)),
            glab_hosts: Mutex::new(Vec::new()),
            known: Known::new(),
            clients: Clients::default(),
            cache: Mutex::new(Cache::default()),
            rates: Mutex::new(Rates::default()),
            containers: containers::Containers::default(),
            clock: Mutex::new(Arc::new(SystemClock)),
        }
    }

    fn glab(&self) -> Arc<Glab> {
        lock(&self.glab).clone()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A host as a sign-in names it: in lower case, letters, digits, dots and
/// dashes only. None for anything else.
fn host_of(host: &str) -> Option<String> {
    let host = host.trim().to_ascii_lowercase();
    let fits = (1..=253).contains(&host.len())
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.".contains(&b))
        && !host.starts_with(['-', '.']);
    fits.then_some(host)
}

/// Where the GitLab at `host` is, from `url` or else `https://{host}`,
/// without a slash at the end. A test's GitLab on this machine may be
/// plain http, which is kept as https and reached as http.
fn where_is(host: &str, url: Option<&str>) -> Result<String, String> {
    let url = url
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .map_or_else(|| format!("https://{host}"), str::to_owned);
    if url.chars().count() > maxhq_protocol::gitlab::MAX_URL {
        return Err("That address is too long.".to_owned());
    }
    #[cfg(test)]
    let url = url.replacen("http://127.0.0.1", "https://127.0.0.1", 1);
    let url = url.trim_end_matches('/').to_owned();
    let known = KnownHost::gitlab(&url)
        .ok_or_else(|| format!("{url} isn't an https address of a GitLab."))?;
    if known.host != host {
        return Err(format!("{url} isn't at {host}."));
    }
    Ok(url)
}

/// The address the API is reached at: the one a sign-in keeps, which is
/// plain http only for a test's GitLab on this machine.
fn reach(url: &str) -> String {
    #[cfg(test)]
    if let Some(rest) = url.strip_prefix("https://127.0.0.1") {
        return format!("http://127.0.0.1{rest}");
    }
    url.to_owned()
}

/// A sign-in's credential on `device`.
fn credential(device: DeviceId, host: &str) -> CredentialId {
    CredentialId::derive(&format!("gitlab-user:{device}:{host}"))
}

/// `glab`'s sign-in to `host`'s credential on `device`.
fn glab_credential(device: DeviceId, host: &str) -> CredentialId {
    CredentialId::derive(&format!("gitlab-glab:{device}:{host}"))
}

/// Why `ca` isn't a certificate this device can trust, or none when it is.
fn bad_ca(ca: &str) -> Option<String> {
    if ca.len() > maxhq_protocol::gitlab::MAX_CA_CERT {
        return Some("That certificate is too large.".to_owned());
    }
    let pem = ca.trim();
    if !pem.starts_with("-----BEGIN CERTIFICATE-----") {
        return Some("That isn't a PEM certificate.".to_owned());
    }
    reqwest::Certificate::from_pem(pem.as_bytes())
        .err()
        .map(|_| "That certificate couldn't be read.".to_owned())
}

impl Secrets {
    fn gitlab(&self) -> &Gitlab {
        &self.inner.gitlab
    }

    /// Makes `glab` what reads where there's no sign-in, and reads its
    /// hosts again.
    #[cfg(test)]
    pub(in crate::secrets) async fn set_glab(&self, glab: Glab) {
        *lock(&self.gitlab().glab) = Arc::new(glab);
        self.check_glab().await;
    }

    /// Makes polling wait on `clock`.
    #[cfg(test)]
    pub(in crate::secrets) fn set_gitlab_clock(&self, clock: Arc<dyn Clock>) {
        *lock(&self.gitlab().clock) = clock;
    }

    /// Reads the sign-ins the folder holds, and publishes them.
    pub(in crate::secrets) fn load_gitlab(&self) {
        // The container tokens show even without a sign-in.
        let containers = self.load_gitlab_containers();
        let publish = || {
            if containers {
                self.publish_gitlab();
            }
        };
        let text = match self.inner.folder.read(GITLAB_FILE) {
            Ok(Some(text)) => text,
            Ok(None) => return publish(),
            Err(err) => {
                warn!("skipped {GITLAB_FILE}: {err}");
                return publish();
            }
        };
        let Ok(kept) = serde_json::from_str::<Kept>(text.expose()) else {
            warn!("skipped {GITLAB_FILE}: it doesn't hold GitLab sign-ins");
            return publish();
        };
        let mut sessions = lock(&self.gitlab().sessions);
        for session in kept.sessions {
            sessions.insert(session.host.clone(), session);
        }
        drop(sessions);
        self.publish_gitlab();
    }

    /// Writes every sign-in to the file. The caller holds the lock.
    fn write_gitlab(&self, sessions: &BTreeMap<String, Session>) -> std::io::Result<()> {
        if sessions.is_empty() {
            return self.inner.folder.remove(GITLAB_FILE);
        }
        let kept = Kept {
            sessions: sessions.values().cloned().collect(),
        };
        let text = serde_json::to_vec_pretty(&kept).map(Zeroizing::new)?;
        self.inner.folder.write(GITLAB_FILE, &text)
    }

    /// Shows each sign-in, each host `glab` reads that has none, and each
    /// container token as a credential, takes away those that went, and
    /// tells which hosts are GitLab.
    fn publish_gitlab(&self) {
        let device = self.device();
        let sessions = lock(&self.gitlab().sessions).clone();
        let glab = lock(&self.gitlab().glab_hosts).clone();
        let mut shown: Vec<Credential> = sessions
            .values()
            .map(|session| Credential {
                id: credential(device, &session.host),
                device,
                kind: CredentialKind::GitlabUser {
                    host: session.host.clone(),
                    url: session.url.clone(),
                    login: session.login.clone(),
                    method: session.method,
                    read_only: session.read_only,
                    client_id: session.client_id.clone(),
                    custom_ca: session.ca_cert.is_some(),
                    version: session.version.clone(),
                    expires_at: session.token_expires_at,
                },
                stored_at: session.signed_in_at,
                problem: session.problem.clone(),
            })
            .collect();
        for host in glab
            .iter()
            .filter(|host| !sessions.contains_key(&host.host))
        {
            shown.push(Credential {
                id: glab_credential(device, &host.host),
                device,
                kind: CredentialKind::GitlabUser {
                    host: host.host.clone(),
                    url: host.url.clone(),
                    login: host.login.clone(),
                    method: ForgeSignInMethod::Glab,
                    read_only: true,
                    client_id: None,
                    custom_ca: false,
                    version: None,
                    expires_at: None,
                },
                stored_at: Timestamp(0),
                problem: None,
            });
        }
        shown.extend(self.container_credentials(device));
        let ids: Vec<CredentialId> = shown.iter().map(|credential| credential.id).collect();
        let gone: Vec<CredentialId> = self.inner.hub.pick(|entity| match entity {
            Entity::Credential(Credential {
                id,
                device: on,
                kind: CredentialKind::GitlabUser { .. } | CredentialKind::GitlabProject { .. },
                ..
            }) if *on == device && !ids.contains(id) => Some(*id),
            _ => None,
        });
        let changes = shown
            .into_iter()
            .map(|credential| Change::Upsert {
                value: Entity::Credential(credential),
            })
            .chain(gone.into_iter().map(|id| Change::Remove {
                key: EntityKey::Credential(id),
            }));
        self.inner.hub.apply(changes);
        let given = self.given_urls();
        let hosts = sessions
            .values()
            .filter_map(|session| KnownHost::gitlab(&session.url))
            .chain(glab.iter().filter_map(|host| KnownHost::gitlab(&host.url)))
            .chain(given.iter().filter_map(|url| KnownHost::gitlab(url)));
        self.gitlab().known.set(hosts);
        self.inner.hub.refresh_forges();
    }

    /// Reads which hosts `glab` is signed in to now, and shows them. A
    /// `glab` that couldn't say keeps what it said before.
    pub(in crate::secrets) async fn check_glab(&self) {
        let Some(hosts) = self.gitlab().glab().hosts().await else {
            return;
        };
        let changed = {
            let mut kept = lock(&self.gitlab().glab_hosts);
            let changed = *kept != hosts;
            *kept = hosts;
            changed
        };
        if changed {
            self.publish_gitlab();
        }
    }

    /// Checks each sign-in with GitLab, refreshes a device flow's token
    /// that's about to run out, notes a token GitLab refused or that's about
    /// to expire, and reads `glab`'s hosts again. The hourly check calls
    /// it.
    pub(in crate::secrets) async fn keep_gitlab(&self) {
        self.check_glab().await;
        let hosts: Vec<String> = lock(&self.gitlab().sessions).keys().cloned().collect();
        for host in hosts {
            self.check_gitlab_host(&host).await;
        }
        self.rotate_container_tokens().await;
    }

    /// Answers `ForgetForgeSignIn`: signs this device out of `host`.
    pub(in crate::secrets) fn forget_forge_sign_in(
        &self,
        forge: Forge,
        host: &str,
    ) -> ActionOutcome {
        if forge != Forge::Gitlab {
            return refused("Only GitLab signs in this way. GitHub has its own sign-in.");
        }
        let Some(host) = host_of(host) else {
            return refused("That isn't a host.");
        };
        self.forget_gitlab_host(&host)
            .unwrap_or_else(|| refused(format!("This device isn't signed in to {host}.")))
    }

    /// Answers `ForgetCredential` for a GitLab sign-in, or none when
    /// `credential` isn't one.
    pub(in crate::secrets) fn forget_gitlab(
        &self,
        credential_id: CredentialId,
    ) -> Option<ActionOutcome> {
        let device = self.device();
        let hosts: Vec<String> = lock(&self.gitlab().sessions).keys().cloned().collect();
        if let Some(host) = hosts
            .iter()
            .find(|host| credential(device, host) == credential_id)
        {
            return self.forget_gitlab_host(host);
        }
        let glab = lock(&self.gitlab().glab_hosts).clone();
        glab.iter()
            .find(|host| glab_credential(device, &host.host) == credential_id)
            .map(|host| glab_refusal(&host.host))
    }

    /// Signs out of `host`: deletes its sign-in and takes its credential
    /// away. None when there's none. A host `glab` reads says so.
    fn forget_gitlab_host(&self, host: &str) -> Option<ActionOutcome> {
        let mut sessions = lock(&self.gitlab().sessions);
        let Some(session) = sessions.remove(host) else {
            drop(sessions);
            let glab = lock(&self.gitlab().glab_hosts).clone();
            return glab
                .iter()
                .any(|seen| seen.host == host)
                .then(|| glab_refusal(host));
        };
        if let Err(err) = self.write_gitlab(&sessions) {
            warn!(%host, "couldn't forget the GitLab sign-in: {err}");
            sessions.insert(host.to_owned(), session);
            return Some(refused(format!(
                "This device couldn't delete the sign-in: {err}"
            )));
        }
        drop(sessions);
        lock(&self.gitlab().cache).forget(|key| key.starts_with(&format!("{host}/")));
        self.publish_gitlab();
        info!(%host, login = %session.login, "signed out of GitLab");
        Some(ActionOutcome::Done)
    }

    /// Your token on `host`, which may merge and approve as you there.
    pub async fn gitlab_user(&self, host: &str) -> Result<UserToken, GitlabError> {
        let read_only = lock(&self.gitlab().sessions)
            .get(host)
            .map(|session| session.read_only);
        match read_only {
            None => Err(GitlabError::NotSignedIn(host.to_owned())),
            Some(true) => Err(GitlabError::ReadOnly(host.to_owned())),
            Some(false) => self.gitlab_token(host).await,
        }
    }
}

/// Why `glab`'s sign-in to `host` can't be forgotten here.
fn glab_refusal(host: &str) -> ActionOutcome {
    refused(format!(
        "glab is signed in to {host} on this device, and MaxHQ only reads through it. Sign it out with glab auth logout --hostname {host} there."
    ))
}

/// What a sign-in needs checked before anything is sent: a GitLab, a host,
/// where it is, and a CA certificate that reads. Gives the host and where
/// GitLab is.
fn checked(forge: Forge, host: &str, setup: &ForgeHostSetup) -> Result<(String, String), String> {
    if forge != Forge::Gitlab {
        return Err("Only GitLab signs in this way. GitHub has its own sign-in.".to_owned());
    }
    let host = host_of(host).ok_or_else(|| "That isn't a host.".to_owned())?;
    let url = where_is(&host, setup.url.as_deref())?;
    if let Some(why) = setup.ca_cert.as_deref().and_then(bad_ca) {
        return Err(why);
    }
    Ok((host, url))
}

/// When something that lasts `seconds` from `now` ends.
fn after(now: Timestamp, seconds: Option<u64>) -> Option<Timestamp> {
    seconds.map(|seconds| now.after(Duration::from_secs(seconds)))
}
