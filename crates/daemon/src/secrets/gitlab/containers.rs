// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Tokens for GitLab projects in container workspaces, per G7. GitLab has
//! nothing like a GitHub App's one-hour token for one repository, and your
//! own sign-in reaches everything you can, so it never goes into a
//! container. A workspace gets instead:
//!
//! - a project access token this device makes for it with your sign-in,
//!   which needs the Maintainer role on the project (and Premium on
//!   gitlab.com). It reaches that project alone, as a bot with the
//!   Developer role, with `read_repository` and `write_repository`, and
//!   `api` unless the device's settings leave it out, since `glab` and
//!   opening a merge request through the API need it. GitLab ends tokens by
//!   the day, so it lasts the settings' days, the next one is made the
//!   settings' hours before it ends, and it's revoked when the workspace
//!   goes; or
//! - a token you made for the project and gave this device, which the
//!   device checks reaches that project alone and may push before it keeps
//!   it.
//!
//! Both are kept in [`CONTAINERS_FILE`] and shown as
//! [`CredentialKind::GitlabProject`]. Only the guest link and the clone
//! take them.

use std::time::Duration;

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_protocol::gitlab::{ContainerTokenSettings, ForgeHostSetup};
use maxhq_protocol::ids::{CredentialId, DeviceId, WorkspaceId};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Credential, CredentialKind};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::Secret;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::{info, warn};
use zeroize::Zeroizing;

use super::api::Api;
use super::{bad_ca, host_of, lock, where_is, GitlabError, Session};
use crate::secrets::{pasted, refused, Secrets, UserToken};

/// The tokens container workspaces use.
pub const CONTAINERS_FILE: &str = "gitlab-containers.json";

/// The role a token this device makes has: Developer, which pushes a
/// branch and opens a merge request but can't push to a protected branch.
const DEVELOPER: u64 = 30;
/// The role making a project access token needs.
const MAINTAINER: u64 = 40;
/// The longest token taken.
const MAX_TOKEN: usize = 1_000;
/// How long a token with no end of its own is said to last, so git
/// asks again after it.
const NO_END: Duration = Duration::from_secs(24 * 60 * 60);
/// A day.
const DAY_SECS: u64 = 24 * 60 * 60;

/// A token this device made for one workspace.
#[derive(Clone, Serialize, Deserialize)]
struct Made {
    workspace: WorkspaceId,
    /// The host, in lower case.
    host: String,
    /// The project's path, as GitLab spells it.
    path: String,
    /// Where GitLab is, so the token can end itself after you sign out.
    url: String,
    #[serde(default)]
    ca_cert: Option<String>,
    /// GitLab's ID for the project and for the token.
    project_id: u64,
    token_id: u64,
    /// Its name on GitLab.
    name: String,
    value: Secret,
    scopes: Vec<String>,
    /// The midnight UTC GitLab ends it at.
    expires_at: Timestamp,
    made_at: Timestamp,
    /// Whether an agent asked for it since it was made, so the hourly
    /// check makes the next one before it ends. An idle workspace's token
    /// runs out on its own, and the next ask makes another.
    #[serde(default)]
    used: bool,
}

/// A token you gave this device for one project.
#[derive(Clone, Serialize, Deserialize)]
struct Given {
    /// The host, in lower case.
    host: String,
    /// The project's path, as GitLab spells it.
    path: String,
    /// Where GitLab is.
    url: String,
    #[serde(default)]
    ca_cert: Option<String>,
    value: Secret,
    #[serde(default)]
    scopes: Vec<String>,
    /// The midnight UTC GitLab ends it at, when it said.
    #[serde(default)]
    expires_at: Option<Timestamp>,
    stored_at: Timestamp,
}

/// What it takes to make a token for a project.
struct Maker {
    session: Session,
    api: Api,
    /// Your own token, which makes the other.
    me: UserToken,
    project_id: u64,
    /// The project's path, as GitLab spells it.
    path: String,
}

/// [`CONTAINERS_FILE`].
#[derive(Clone, Default, Serialize, Deserialize)]
pub(super) struct Kept {
    #[serde(default)]
    made: Vec<Made>,
    #[serde(default)]
    given: Vec<Given>,
}

/// The tokens this device holds for containers.
#[derive(Default)]
pub(super) struct Containers {
    /// Changes to them and to the file go together under this lock.
    kept: std::sync::Mutex<Kept>,
    /// Held while a token is made, so asks at once share one.
    making: tokio::sync::Mutex<()>,
}

/// A token a container clones and pushes with.
#[derive(Clone, Debug)]
pub struct ContainerToken {
    /// The token, for git as the password with any user name.
    pub value: Secret,
    /// When it stops working.
    pub expires_at: Timestamp,
}

/// What `GET /personal_access_tokens/self` says of a token.
#[derive(Deserialize)]
struct TokenInfo {
    #[serde(default)]
    scopes: Vec<String>,
    #[serde(default)]
    expires_at: Option<String>,
    #[serde(default = "yes")]
    active: bool,
}

fn yes() -> bool {
    true
}

/// A made token's credential on `device`.
fn made_credential(device: DeviceId, workspace: WorkspaceId) -> CredentialId {
    CredentialId::derive(&format!("gitlab-project:{device}:{workspace}"))
}

/// A given token's credential on `device`.
fn given_credential(device: DeviceId, host: &str, path: &str) -> CredentialId {
    CredentialId::derive(&format!(
        "gitlab-project-given:{device}:{host}/{}",
        path.to_ascii_lowercase()
    ))
}

/// A project's path as the API takes it in a URL.
fn encoded(path: &str) -> String {
    url::form_urlencoded::byte_serialize(path.as_bytes()).collect()
}

/// The highest role GitLab says the token's user has on `project`, through
/// the project itself or its group.
fn role(project: &Value) -> u64 {
    let permissions = &project["permissions"];
    let level = |of: &str| permissions[of]["access_level"].as_u64().unwrap_or(0);
    level("project_access").max(level("group_access"))
}

/// The day a token made at `now` to last `days` ends on, as GitLab takes it,
/// and the midnight UTC that starts it, when GitLab ends the token. It's
/// the first midnight at least `days` away, so the token lasts that long
/// and less than a day more.
pub(super) fn ending(now: Timestamp, days: u16) -> (String, Timestamp) {
    let last = now.0 / 1000 + u64::from(days) * DAY_SECS;
    let day = last.div_ceil(DAY_SECS);
    let midnight = day * DAY_SECS;
    let date = i64::try_from(midnight)
        .ok()
        .and_then(|secs| jiff::Timestamp::from_second(secs).ok())
        .map(|at| at.to_zoned(jiff::tz::TimeZone::UTC).date().to_string())
        .unwrap_or_default();
    (date, Timestamp(midnight * 1000))
}

/// The plain reasons a container can't have a token.
fn plain(text: String) -> GitlabError {
    GitlabError::Container(text)
}

impl Made {
    /// Whether it serves as is: more than `margin` left.
    fn fresh(&self, now: Timestamp, margin: Duration) -> bool {
        now.after(margin) < self.expires_at
    }

    fn token(&self) -> ContainerToken {
        ContainerToken {
            value: self.value.clone(),
            expires_at: self.expires_at,
        }
    }

    fn api(&self, secrets: &Secrets) -> Result<Api, GitlabError> {
        secrets.gitlab_api(&self.url, self.ca_cert.as_deref())
    }
}

impl Given {
    fn token(&self, now: Timestamp) -> ContainerToken {
        ContainerToken {
            value: self.value.clone(),
            expires_at: self.expires_at.unwrap_or_else(|| now.after(NO_END)),
        }
    }

    fn of(&self, repo: &RepoRef) -> bool {
        self.host == repo.host() && self.path.eq_ignore_ascii_case(repo.path())
    }
}

impl Secrets {
    fn containers(&self) -> &Containers {
        &self.gitlab().containers
    }

    /// Reads the container tokens the folder holds, and says whether it
    /// held any. The caller publishes.
    pub(in crate::secrets) fn load_gitlab_containers(&self) -> bool {
        let text = match self.inner.folder.read(CONTAINERS_FILE) {
            Ok(Some(text)) => text,
            Ok(None) => return false,
            Err(err) => {
                warn!("skipped {CONTAINERS_FILE}: {err}");
                return false;
            }
        };
        match serde_json::from_str::<Kept>(text.expose()) {
            Ok(kept) => {
                let any = !kept.made.is_empty() || !kept.given.is_empty();
                *lock(&self.containers().kept) = kept;
                any
            }
            Err(_) => {
                warn!("skipped {CONTAINERS_FILE}: it doesn't hold container tokens");
                false
            }
        }
    }

    /// Writes `kept` to the file. The caller holds the lock.
    fn write_containers(&self, kept: &Kept) -> std::io::Result<()> {
        if kept.made.is_empty() && kept.given.is_empty() {
            return self.inner.folder.remove(CONTAINERS_FILE);
        }
        let text = serde_json::to_vec_pretty(kept).map(Zeroizing::new)?;
        self.inner.folder.write(CONTAINERS_FILE, &text)
    }

    /// Changes what's kept with `change`, writes it, and publishes it. The
    /// change is undone when it can't be written.
    fn change_containers(&self, change: impl FnOnce(&mut Kept)) -> Result<(), String> {
        let mut kept = lock(&self.containers().kept);
        let before = kept.clone();
        change(&mut kept);
        if let Err(err) = self.write_containers(&kept) {
            *kept = before;
            return Err(format!("This device couldn't store the token: {err}"));
        }
        drop(kept);
        self.publish_gitlab();
        Ok(())
    }

    /// The container tokens as credentials on `device`.
    pub(super) fn container_credentials(&self, device: DeviceId) -> Vec<Credential> {
        let kept = lock(&self.containers().kept).clone();
        let made = kept.made.into_iter().map(|made| Credential {
            id: made_credential(device, made.workspace),
            device,
            kind: CredentialKind::GitlabProject {
                host: made.host,
                path: made.path,
                workspace: Some(made.workspace),
                name: Some(made.name),
                scopes: made.scopes,
                expires_at: Some(made.expires_at),
            },
            stored_at: made.made_at,
            problem: None,
        });
        let given = kept.given.into_iter().map(|given| Credential {
            id: given_credential(device, &given.host, &given.path),
            device,
            kind: CredentialKind::GitlabProject {
                host: given.host,
                path: given.path,
                workspace: None,
                name: None,
                scopes: given.scopes,
                expires_at: given.expires_at,
            },
            stored_at: given.stored_at,
            problem: None,
        });
        made.chain(given).collect()
    }

    /// The addresses of the GitLabs you gave tokens for, which count as
    /// GitLab on this device as a sign-in's do.
    pub(super) fn given_urls(&self) -> Vec<String> {
        lock(&self.containers().kept)
            .given
            .iter()
            .map(|given| given.url.clone())
            .collect()
    }

    /// The device's settings for container tokens.
    fn container_settings(&self) -> ContainerTokenSettings {
        match self
            .inner
            .hub
            .get(&EntityKey::DeviceSettings(self.device()))
        {
            Some(Entity::DeviceSettings(settings)) => settings.gitlab_containers.in_range(),
            _ => ContainerTokenSettings::default(),
        }
    }

    /// Where the GitLab at `host` is: this device's sign-in's address, or
    /// a token's you gave for it, or `https://{host}` for gitlab.com. None
    /// for a GitLab this device knows nothing of.
    pub fn gitlab_url(&self, host: &str) -> Option<String> {
        if let Some(session) = lock(&self.gitlab().sessions).get(host) {
            return Some(session.url.clone());
        }
        let given = lock(&self.containers().kept)
            .given
            .iter()
            .find(|given| given.host == host)
            .map(|given| given.url.clone());
        given
            .or_else(|| (Forge::at(host) == Some(Forge::Gitlab)).then(|| format!("https://{host}")))
    }

    /// The token a container of `workspace` clones and pushes `repo` with:
    /// the one you gave for the project, else the one this device made for
    /// the workspace while it has more than the settings' hours left, else
    /// a new one made with your sign-in, named after `label`. A new one
    /// replaces the old, which is revoked. Never your own sign-in's token.
    pub async fn container_token(
        &self,
        workspace: WorkspaceId,
        repo: &RepoRef,
        label: &str,
    ) -> Result<ContainerToken, GitlabError> {
        if repo.forge() != Forge::Gitlab {
            return Err(plain(format!("{repo} isn't on a GitLab.")));
        }
        if let Some(token) = self.given_token(repo)? {
            return Ok(token);
        }
        let margin = Duration::from_secs(u64::from(self.container_settings().rotate_hours) * 3600);
        if let Some(token) = self.kept_made(workspace, repo, margin) {
            return Ok(token);
        }
        let _making = self.containers().making.lock().await;
        if let Some(token) = self.kept_made(workspace, repo, margin) {
            return Ok(token);
        }
        let old = self.made_for(workspace);
        let label = old.as_ref().map_or(label, |old| old.name.as_str());
        let name = token_name(label);
        match self.make_container_token(workspace, repo, &name).await {
            Ok(made) => {
                let token = made.token();
                let kept = made.clone();
                self.change_containers(move |kept_now| {
                    kept_now.made.retain(|other| other.workspace != workspace);
                    kept_now.made.push(kept);
                })
                .map_err(plain)?;
                info!(%workspace, host = %made.host, path = %made.path, token_id = made.token_id, "made a GitLab token for a container");
                if let Some(old) = old {
                    self.revoke_made(&old).await;
                }
                Ok(token)
            }
            // The old one still works, so the container keeps it until the
            // next try.
            Err(err) => match old.filter(|old| {
                self.now() < old.expires_at && old.path.eq_ignore_ascii_case(repo.path())
            }) {
                Some(old) => {
                    warn!(%workspace, "couldn't make the next GitLab token for a container, so it keeps the one it has: {err}");
                    Ok(old.token())
                }
                None => Err(err),
            },
        }
    }

    /// Whether [`Self::container_token`] would have a token for a container
    /// of `repo`, or why not. It makes none.
    pub async fn could_make_container_token(&self, repo: &RepoRef) -> Result<(), GitlabError> {
        if self.given_token(repo)?.is_some() {
            return Ok(());
        }
        self.maker(repo).await.map(drop)
    }

    /// The token you gave for `repo`'s project, if any. One that has ended
    /// says so rather than falling back on your sign-in.
    fn given_token(&self, repo: &RepoRef) -> Result<Option<ContainerToken>, GitlabError> {
        let given = lock(&self.containers().kept)
            .given
            .iter()
            .find(|given| given.of(repo))
            .cloned();
        let Some(given) = given else {
            return Ok(None);
        };
        let now = self.now();
        if given.expires_at.is_some_and(|at| at <= now) {
            return Err(plain(format!(
                "The token you gave this device for {} has expired. Give it a new one in Settings.",
                given.path
            )));
        }
        Ok(Some(given.token(now)))
    }

    /// The token made for `workspace`, while it's for `repo` and has more
    /// than `margin` left, marked as used.
    fn kept_made(
        &self,
        workspace: WorkspaceId,
        repo: &RepoRef,
        margin: Duration,
    ) -> Option<ContainerToken> {
        let now = self.now();
        let mut kept = lock(&self.containers().kept);
        let made = kept.made.iter_mut().find(|made| {
            made.workspace == workspace
                && made.host == repo.host()
                && made.path.eq_ignore_ascii_case(repo.path())
        })?;
        if !made.fresh(now, margin) {
            return None;
        }
        let token = made.token();
        if !made.used {
            made.used = true;
            if let Err(err) = self.write_containers(&kept) {
                warn!(%workspace, "couldn't note that a container used its GitLab token: {err}");
            }
        }
        Some(token)
    }

    /// Marks every made token as one no agent asked for since it was made.
    #[cfg(test)]
    pub(super) fn mark_containers_unused(&self) {
        for made in &mut lock(&self.containers().kept).made {
            made.used = false;
        }
    }

    /// The token made for `workspace`, whatever its project.
    fn made_for(&self, workspace: WorkspaceId) -> Option<Made> {
        lock(&self.containers().kept)
            .made
            .iter()
            .find(|made| made.workspace == workspace)
            .cloned()
    }

    /// What making a token for `repo`'s project takes: your sign-in on its
    /// host, with the Maintainer role there.
    async fn maker(&self, repo: &RepoRef) -> Result<Maker, GitlabError> {
        let host = repo.host();
        let path = repo.path();
        let session: Option<Session> = lock(&self.gitlab().sessions).get(host).cloned();
        let Some(session) = session else {
            return Err(plain(format!(
                "This device isn't signed in to {host}, so it can't make a token for {path}'s container. Sign in to {host} in Settings, or give it a token made for {path}."
            )));
        };
        if session.read_only {
            return Err(plain(format!(
                "Your sign-in to {host} on this device only reads, so it can't make a token for {path}'s container. Sign in again without Read only, or give it a token made for {path}."
            )));
        }
        let api = self.session_api(host)?;
        let me = self.gitlab_token(host).await?;
        let project = self
            .again_if_refused_on(host, me, |me| {
                let api = &api;
                async move {
                    api.get(&me.value, &format!("/projects/{}", encoded(path)))
                        .await
                        .map(|(project, _)| (project, me))
                }
            })
            .await;
        let (project, me) = match project {
            Ok(found) => found,
            Err(GitlabError::Refused {
                status: 403 | 404, ..
            }) => {
                return Err(plain(format!(
                    "Your sign-in to {host} can't see {path}, so it can't make a token for its container."
                )))
            }
            Err(err) => return Err(err),
        };
        let project_id = project["id"].as_u64().ok_or(GitlabError::BadReply)?;
        if role(&project) < MAINTAINER {
            return Err(plain(format!(
                "You aren't a Maintainer of {path} on {host}, and making a token for its container takes one. Ask for the role there, or give this device a token made for {path} in Settings."
            )));
        }
        Ok(Maker {
            session,
            api,
            me,
            project_id,
            path: project["path_with_namespace"]
                .as_str()
                .unwrap_or(path)
                .to_owned(),
        })
    }

    /// Makes a project access token for `repo`'s project named `name`,
    /// with your sign-in on its host, which needs the Maintainer role.
    async fn make_container_token(
        &self,
        workspace: WorkspaceId,
        repo: &RepoRef,
        name: &str,
    ) -> Result<Made, GitlabError> {
        let Maker {
            session,
            api,
            me,
            project_id,
            path: spelled,
        } = self.maker(repo).await?;
        let (host, path) = (repo.host(), repo.path());
        let settings = self.container_settings();
        let (date, expires_at) = ending(self.now(), settings.token_days);
        let scopes = settings.scopes();
        let body = json!({
            "name": name,
            "description": format!("Made by MaxHQ for a container workspace. It ends with the workspace, or on {date}."),
            "scopes": scopes,
            "access_level": DEVELOPER,
            "expires_at": date,
        });
        let made = api
            .send(
                Method::POST,
                &format!("/projects/{project_id}/access_tokens"),
                &me.value,
                &body,
            )
            .await
            .map_err(|err| match err {
                GitlabError::Refused { status, message } if (400..500).contains(&status) => {
                    plain(format!(
                        "{host} didn't make a project access token for {path}: {message}. On gitlab.com they take Premium or Ultimate. Give this device a fine-grained token made for {path} in Settings instead."
                    ))
                }
                err => err,
            })?;
        let value = made["token"]
            .as_str()
            .filter(|token| !token.is_empty())
            .ok_or(GitlabError::BadReply)?;
        let token_id = made["id"].as_u64().ok_or(GitlabError::BadReply)?;
        Ok(Made {
            workspace,
            host: host.to_owned(),
            path: spelled,
            url: session.url,
            ca_cert: session.ca_cert,
            project_id,
            token_id,
            name: name.to_owned(),
            value: Secret::new(value.to_owned()),
            scopes: scopes.iter().map(|scope| (*scope).to_owned()).collect(),
            expires_at,
            made_at: self.now(),
            used: true,
        })
    }

    /// Revokes `made` with your sign-in, else with the token itself, which
    /// may end itself. Neither working leaves it to run out on its day.
    async fn revoke_made(&self, made: &Made) {
        let path = format!(
            "/projects/{}/access_tokens/{}",
            made.project_id, made.token_id
        );
        let by_you = async {
            let api = self.session_api(&made.host)?;
            let me = self.gitlab_token(&made.host).await?;
            api.send(Method::DELETE, &path, &me.value, &Value::Null)
                .await
        }
        .await;
        let ended = match by_you {
            Ok(_) | Err(GitlabError::Refused { status: 404, .. }) => Ok(()),
            Err(err) => {
                let itself = match made.api(self) {
                    Ok(api) => api
                        .send(
                            Method::DELETE,
                            "/personal_access_tokens/self",
                            &made.value,
                            &Value::Null,
                        )
                        .await
                        .map(drop),
                    Err(err) => Err(err),
                };
                itself.map_err(|itself| format!("{err}; and by itself: {itself}"))
            }
        };
        match ended {
            Ok(()) => {
                info!(workspace = %made.workspace, host = %made.host, token_id = made.token_id, "revoked a container's GitLab token")
            }
            Err(err) => {
                warn!(workspace = %made.workspace, host = %made.host, token_id = made.token_id, "couldn't revoke a container's GitLab token, so it runs out on its day: {err}")
            }
        }
    }

    /// Forgets and revokes the token made for `workspace`, which has gone.
    pub async fn revoke_container_token(&self, workspace: WorkspaceId) {
        let Some(made) = self.made_for(workspace) else {
            return;
        };
        if let Err(err) = self.change_containers(|kept| {
            kept.made.retain(|other| other.workspace != workspace);
        }) {
            warn!(%workspace, "couldn't forget a container's GitLab token: {err}");
        }
        self.revoke_made(&made).await;
    }

    /// Makes the next token for each one an agent used that ends within the
    /// settings' hours, so a busy container never waits on GitLab. The
    /// hourly check calls it.
    pub(in crate::secrets) async fn rotate_container_tokens(&self) {
        let margin = Duration::from_secs(u64::from(self.container_settings().rotate_hours) * 3600);
        let now = self.now();
        let due: Vec<Made> = lock(&self.containers().kept)
            .made
            .iter()
            .filter(|made| made.used && !made.fresh(now, margin) && now < made.expires_at)
            .cloned()
            .collect();
        for made in due {
            let Some(repo) = RepoRef::at(Some(&made.host), &made.path) else {
                continue;
            };
            if let Err(err) = self
                .container_token(made.workspace, &repo, &made.name)
                .await
            {
                warn!(workspace = %made.workspace, "couldn't make the next GitLab token for a container: {err}");
            }
        }
    }

    /// Answers `ForgetCredential` for a container token, or none when
    /// `credential` isn't one. A token this device made is revoked, and the
    /// workspace's next ask makes another. One you gave is only forgotten
    /// here, since it's yours to revoke on GitLab.
    pub(in crate::secrets) async fn forget_gitlab_project(
        &self,
        credential: CredentialId,
    ) -> Option<ActionOutcome> {
        let device = self.device();
        let kept = lock(&self.containers().kept).clone();
        if let Some(made) = kept
            .made
            .iter()
            .find(|made| made_credential(device, made.workspace) == credential)
        {
            let workspace = made.workspace;
            if let Err(err) = self.change_containers(|kept| {
                kept.made.retain(|other| other.workspace != workspace);
            }) {
                return Some(refused(err));
            }
            self.revoke_made(made).await;
            return Some(ActionOutcome::Done);
        }
        let given = kept
            .given
            .iter()
            .find(|given| given_credential(device, &given.host, &given.path) == credential)?;
        let (host, path) = (given.host.clone(), given.path.clone());
        Some(
            match self.change_containers(|kept| {
                kept.given.retain(|other| {
                    !(other.host == host && other.path.eq_ignore_ascii_case(&path))
                });
            }) {
                Ok(()) => {
                    info!(%host, %path, "forgot a GitLab token given for containers");
                    ActionOutcome::Done
                }
                Err(err) => refused(err),
            },
        )
    }

    /// Answers `SetForgeProjectToken`: checks `token` reaches `path` on
    /// `host` alone and may push there, then keeps it for that project's
    /// containers.
    pub(in crate::secrets) async fn set_forge_project_token(
        &self,
        forge: Forge,
        host: String,
        path: String,
        token: Secret,
        setup: ForgeHostSetup,
    ) -> ActionOutcome {
        match self.check_given(forge, &host, &path, token, setup).await {
            Ok(given) => {
                let (host, path) = (given.host.clone(), given.path.clone());
                match self.change_containers(move |kept| {
                    kept.given.retain(|other| {
                        !(other.host == given.host && other.path.eq_ignore_ascii_case(&given.path))
                    });
                    kept.given.push(given);
                }) {
                    Ok(()) => {
                        info!(%host, %path, "kept a GitLab token given for containers");
                        ActionOutcome::Done
                    }
                    Err(err) => refused(err),
                }
            }
            Err(why) => refused(why),
        }
    }

    /// What [`Secrets::set_forge_project_token`] keeps, once it checks out.
    async fn check_given(
        &self,
        forge: Forge,
        host: &str,
        path: &str,
        token: Secret,
        setup: ForgeHostSetup,
    ) -> Result<Given, String> {
        if forge != Forge::Gitlab {
            return Err("Only a GitLab project takes a token this way.".to_owned());
        }
        let host = host_of(host).ok_or_else(|| "That isn't a host.".to_owned())?;
        let path = path.trim().trim_matches('/');
        if !Forge::Gitlab.holds(path) {
            return Err("That isn't a project's path, such as group/app.".to_owned());
        }
        let token =
            pasted(token, MAX_TOKEN).ok_or_else(|| "That doesn't look like a token.".to_owned())?;
        let session = lock(&self.gitlab().sessions)
            .get(&host)
            .map(|session| (session.url.clone(), session.ca_cert.clone()));
        let (url, ca) = match (setup.url.as_deref(), session) {
            (Some(url), _) => (where_is(&host, Some(url))?, setup.ca_cert),
            (None, Some((url, ca))) => (url, setup.ca_cert.or(ca)),
            (None, None) => (where_is(&host, None)?, setup.ca_cert),
        };
        if let Some(why) = ca.as_deref().and_then(bad_ca) {
            return Err(why);
        }
        let api = self
            .gitlab_api(&url, ca.as_deref())
            .map_err(|err| err.to_string())?;
        let info = match api.get(&token, "/personal_access_tokens/self").await {
            Ok((value, _)) => {
                TokenInfo::deserialize(&value).map_err(|_| GitlabError::BadReply.to_string())?
            }
            Err(GitlabError::Refused { status: 401, .. }) => {
                return Err(format!(
                    "{host} didn't take that token. Check it, and that it hasn't expired."
                ));
            }
            Err(err) => return Err(format!("GitLab wouldn't say what the token may do. {err}")),
        };
        if !info.active {
            return Err("That token isn't active anymore. Make a new one.".to_owned());
        }
        // A fine-grained token names what it may do per resource, which
        // its scopes don't say.
        let fine = info.scopes.is_empty() || info.scopes.iter().any(|scope| scope == "granular");
        let pushes = info
            .scopes
            .iter()
            .any(|scope| scope == "write_repository" || scope == "api");
        if !fine && !pushes {
            return Err("That token can't push. Give it the write_repository scope.".to_owned());
        }
        let project = match api
            .get(&token, &format!("/projects/{}", encoded(path)))
            .await
        {
            Ok((project, _)) => project,
            Err(GitlabError::Refused {
                status: 401 | 403 | 404,
                ..
            }) => return Err(format!("That token can't reach {path} on {host}.")),
            Err(err) => return Err(format!("GitLab wouldn't show {path}. {err}")),
        };
        let id = project["id"]
            .as_u64()
            .ok_or_else(|| GitlabError::BadReply.to_string())?;
        if !fine && role(&project) < DEVELOPER {
            return Err(format!(
                "That token can only read {path}. It needs the Developer role or higher to push."
            ));
        }
        // The token reaches this project alone: its user belongs to no
        // other, as a project access token's bot does.
        let narrow = match api
            .get(&token, "/projects?membership=true&simple=true&per_page=2")
            .await
        {
            Ok((Value::Array(listed), _)) => {
                listed.len() == 1 && listed[0]["id"].as_u64() == Some(id)
            }
            Ok(_) => false,
            Err(GitlabError::Refused { status: 403, .. }) => fine,
            Err(err) => {
                return Err(format!(
                    "GitLab wouldn't say what else the token reaches. {err}"
                ))
            }
        };
        if !narrow {
            return Err(format!(
                "That token reaches more than {path}, so it would let a container act on your other projects. Give this device a project access token or a fine-grained token made for {path} alone."
            ));
        }
        Ok(Given {
            host,
            path: project["path_with_namespace"]
                .as_str()
                .unwrap_or(path)
                .to_owned(),
            url,
            ca_cert: ca,
            value: token,
            scopes: info.scopes,
            expires_at: info.expires_at.as_deref().and_then(|day| {
                crate::observe::claude::time::parse_iso8601(&format!("{day}T00:00:00Z"))
            }),
            stored_at: self.now(),
        })
    }
}

/// A token's name on GitLab, which says it's MaxHQ's and for which
/// workspace, as `label` names it.
fn token_name(label: &str) -> String {
    if label.starts_with("MaxHQ ") {
        return label.to_owned();
    }
    let name = format!("MaxHQ workspace {label}");
    name.chars().take(255).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::testing::at;

    #[test]
    fn a_token_ends_at_the_first_midnight_its_days_away() {
        // Late in the day, a day's token gets most of the next one too.
        let (date, end) = ending(at("2026-12-14T23:50:00Z"), 1);
        assert_eq!(date, "2026-12-16");
        assert_eq!(end, at("2026-12-16T00:00:00Z"));
        // Early in the day, a little over a day.
        let (date, end) = ending(at("2026-12-14T00:10:00Z"), 1);
        assert_eq!(date, "2026-12-16");
        assert_eq!(end, at("2026-12-16T00:00:00Z"));
        // Right at midnight, exactly the days asked.
        let (date, _) = ending(at("2026-12-14T00:00:00Z"), 7);
        assert_eq!(date, "2026-12-21");
    }

    #[test]
    fn a_tokens_name_says_its_maxhqs_and_whose() {
        assert_eq!(token_name("mhq-app"), "MaxHQ workspace mhq-app");
        assert_eq!(
            token_name("MaxHQ workspace mhq-app"),
            "MaxHQ workspace mhq-app"
        );
        assert!(token_name(&"x".repeat(400)).chars().count() <= 255);
    }

    #[test]
    fn the_role_is_the_higher_of_the_projects_and_the_groups() {
        let project = json!({ "permissions": { "project_access": { "access_level": 30 }, "group_access": { "access_level": 40 } } });
        assert_eq!(role(&project), 40);
        let project = json!({ "permissions": { "project_access": null, "group_access": null } });
        assert_eq!(role(&project), 0);
    }
}
