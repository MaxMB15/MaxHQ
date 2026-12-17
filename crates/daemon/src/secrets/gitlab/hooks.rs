// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! This device's webhook on each GitLab project its tasks watch, made,
//! kept and deleted with your sign-in on that host, which must be able to
//! do more than read: GitLab lets a Maintainer manage a project's
//! webhooks, and has no narrower token for it. Each webhook's token, secret
//! token and signing secret sit in a file of their own, read to check a
//! delivery. GitLab never sends a webhook's secrets back, so a webhook
//! this device keeps is changed only when its URL or events differ, and
//! one it finds without them is given new ones. Hooks this device didn't
//! make are never changed.

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use futures::future::BoxFuture;
use maxhq_core::forge::RepoRef;
use maxhq_core::gitlab_events::{flags_match, hook_flags};
use maxhq_protocol::Secret;
use reqwest::Method;
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tracing::warn;
use zeroize::Zeroizing;

use super::{lock, GitlabError};
use crate::gitlab_events::keeper::{HookSecrets, KeptHook, ProjectHooks};
use crate::pulls::gitlab::{project_id, GitlabReads};
use crate::secrets::{Secrets, UserToken};

/// The shortest token or secret kept. A shorter one counts as missing, so
/// a new one replaces it.
const SHORTEST: usize = 32;

/// What the webhook's file keeps.
#[derive(Serialize, Deserialize)]
struct Kept {
    door: Secret,
    token: Secret,
    signing: Secret,
}

/// The file for the webhook on the project `key` names: a name from its
/// SHA-256, since a key holds slashes.
fn file(key: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, key.as_bytes());
    let name: String = digest.as_ref()[..16]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("gitlab-hook-{name}.json")
}

/// 32 random bytes.
fn random() -> Option<Zeroizing<[u8; 32]>> {
    let mut bytes = Zeroizing::new([0u8; 32]);
    SystemRandom::new().fill(bytes.as_mut()).ok()?;
    Some(bytes)
}

/// New secrets for a webhook: a URL-safe token and secret token, and a
/// signing secret as GitLab takes one, `whsec_` and a base64 key.
fn made() -> Option<Kept> {
    let door = Secret::new(URL_SAFE_NO_PAD.encode(random()?.as_ref()));
    let token = Secret::new(URL_SAFE_NO_PAD.encode(random()?.as_ref()));
    let signing = Secret::new(format!("whsec_{}", STANDARD.encode(random()?.as_ref())));
    Some(Kept {
        door,
        token,
        signing,
    })
}

/// Whether `hook`, as GitLab lists it, sends `kinds` to `url` and checks
/// the address's certificate.
fn matches(hook: &Value, url: &str, kinds: &[&str]) -> bool {
    hook["url"] == json!(url)
        && hook["enable_ssl_verification"] == json!(true)
        && flags_match(hook, kinds)
}

/// The webhook found or made, as GitLab answered with it.
fn kept(hook: &Value, changed: bool) -> Result<KeptHook, GitlabError> {
    let off = matches!(
        hook["alert_status"].as_str(),
        Some("disabled" | "temporarily_disabled")
    );
    Ok(KeptHook {
        id: hook["id"].as_u64().ok_or(GitlabError::BadReply)?,
        changed,
        signed: hook["signing_token_present"] == json!(true),
        off,
    })
}

impl Secrets {
    /// Your sign-in on `host` that may manage a project's webhooks: one
    /// that does more than read. `glab`'s login only reads here.
    async fn hooks_user(&self, host: &str) -> Result<UserToken, GitlabError> {
        match self.gitlab_user(host).await {
            Err(GitlabError::NotSignedIn(_))
                if lock(&self.gitlab().glab_hosts)
                    .iter()
                    .any(|seen| seen.host == host) =>
            {
                Err(GitlabError::ReadOnly(host.to_owned()))
            }
            user => user,
        }
    }

    /// This device's webhook on `repo`: `known` if GitLab still has it,
    /// else one already at `url`, whose token only this device knows, else
    /// a new one, sending `kinds` to `url` with `secrets`.
    async fn keep_gitlab_hook(
        &self,
        repo: &RepoRef,
        known: Option<u64>,
        url: &str,
        kinds: &[&str],
        secrets: &HookSecrets,
    ) -> Result<KeptHook, GitlabError> {
        let user = self.hooks_user(repo.host()).await?;
        let hooks = format!("/projects/{}/hooks", project_id(repo));
        let listed = self
            .send(
                &user,
                repo,
                Method::GET,
                format!("{hooks}?per_page=100"),
                Value::Null,
            )
            .await?;
        let listed = listed.as_array().ok_or(GitlabError::BadReply)?;
        let found = listed
            .iter()
            .find(|hook| known.is_some() && hook["id"].as_u64() == known)
            .or_else(|| listed.iter().find(|hook| hook["url"] == json!(url)));
        if let Some(hook) = found.filter(|hook| matches(hook, url, kinds)) {
            return kept(hook, false);
        }
        let mut body = hook_flags(kinds);
        for (name, value) in [
            ("url", json!(url)),
            ("token", json!(secrets.token.expose())),
            ("signing_token", json!(secrets.signing.expose())),
            ("enable_ssl_verification", json!(true)),
            ("name", json!("MaxHQ")),
            (
                "description",
                json!("Made by MaxHQ for its GitLab events tasks."),
            ),
        ] {
            body.insert(name.to_owned(), value);
        }
        let body = Value::Object(body);
        let answered = match found.and_then(|hook| hook["id"].as_u64()) {
            Some(id) => {
                self.send(&user, repo, Method::PUT, format!("{hooks}/{id}"), body)
                    .await?
            }
            None => self.send(&user, repo, Method::POST, hooks, body).await?,
        };
        kept(&answered, true)
    }

    /// Deletes this device's webhook `hook` on `repo`. One already gone
    /// counts.
    async fn remove_gitlab_hook(&self, repo: &RepoRef, hook: u64) -> Result<(), GitlabError> {
        let user = self.hooks_user(repo.host()).await?;
        let path = format!("/projects/{}/hooks/{hook}", project_id(repo));
        match self
            .send(&user, repo, Method::DELETE, path, Value::Null)
            .await
        {
            Ok(_) | Err(GitlabError::Refused { status: 404, .. }) => Ok(()),
            Err(err) => Err(err),
        }
    }

    /// The secrets of the webhook on the project `key` names, made and
    /// kept now when `make` and none are.
    fn gitlab_hook_secrets(&self, key: &str, make: bool) -> Option<HookSecrets> {
        let folder = &self.inner.folder;
        let read = folder.read(&file(key)).unwrap_or_else(|err| {
            warn!(
                project = key,
                "couldn't read a GitLab webhook's secrets: {err}"
            );
            None
        });
        let kept = read
            .and_then(|text| serde_json::from_str::<Kept>(text.expose()).ok())
            .filter(|kept| {
                [&kept.door, &kept.token]
                    .iter()
                    .all(|secret| secret.expose().len() >= SHORTEST)
                    && kept.signing.expose().starts_with("whsec_")
            });
        let kept = match kept {
            Some(kept) => kept,
            None if make => {
                let made = made()?;
                let text = Zeroizing::new(serde_json::to_vec(&made).ok()?);
                if let Err(err) = folder.write(&file(key), &text) {
                    warn!(
                        project = key,
                        "couldn't keep a GitLab webhook's secrets: {err}"
                    );
                    return None;
                }
                made
            }
            None => return None,
        };
        Some(HookSecrets {
            door: kept.door,
            token: kept.token,
            signing: kept.signing,
        })
    }
}

impl ProjectHooks for Secrets {
    fn secrets(&self, key: &str, make: bool) -> Option<HookSecrets> {
        self.gitlab_hook_secrets(key, make)
    }

    fn keep<'a>(
        &'a self,
        repo: &'a RepoRef,
        known: Option<u64>,
        url: &'a str,
        kinds: &'a [&'a str],
        secrets: &'a HookSecrets,
    ) -> BoxFuture<'a, Result<KeptHook, GitlabError>> {
        Box::pin(self.keep_gitlab_hook(repo, known, url, kinds, secrets))
    }

    fn remove<'a>(
        &'a self,
        repo: &'a RepoRef,
        hook: u64,
    ) -> BoxFuture<'a, Result<(), GitlabError>> {
        Box::pin(self.remove_gitlab_hook(repo, hook))
    }

    fn forget(&self, key: &str) {
        if let Err(err) = self.inner.folder.remove(&file(key)) {
            warn!(
                project = key,
                "couldn't delete a GitLab webhook's secrets: {err}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use maxhq_core::forge::Forge;
    use maxhq_core::hooks::verify::signing_key;
    use maxhq_protocol::gitlab::ForgeHostSetup;
    use maxhq_protocol::message::ActionOutcome;

    use super::super::fake::{Fake, CLIENT_ID};
    use super::super::Glab;
    use super::*;
    use crate::gitlab_events;
    use crate::secrets::chatgpt::Issuer;
    use crate::secrets::github::{self, RunError};
    use crate::secrets::testing::{hub, Clock, UNUSED_ISSUER};
    use crate::secrets::DIR;
    use crate::testing::TempDir;

    /// A store signed in to `fake` with a token that may do more than
    /// read, unless `read_only`.
    async fn signed_in(fake: &Fake, temp: &TempDir, read_only: bool) -> Secrets {
        let secrets = Secrets::open_with(
            temp.path().join(DIR),
            hub(),
            github::Api::local("http://127.0.0.1:9"),
            github::Gh::fake(|_| Err(RunError::Missing)),
            Issuer::local(UNUSED_ISSUER),
            Clock::at("2026-12-14T12:00:00Z").now(),
        )
        .unwrap();
        secrets
            .set_glab(Glab::fake(|_| Err(RunError::Missing)))
            .await;
        let scopes: &[&'static str] = if read_only { &["read_api"] } else { &["api"] };
        let setup = ForgeHostSetup {
            url: Some(fake.url.clone()),
            client_id: Some(CLIENT_ID.to_owned()),
            read_only,
            ca_cert: None,
        };
        let token = Secret::new(fake.token(scopes));
        let signed = secrets
            .set_forge_token(Forge::Gitlab, fake.host(), token, setup)
            .await;
        assert_eq!(signed, ActionOutcome::Done);
        secrets
    }

    fn repo(fake: &Fake) -> RepoRef {
        RepoRef::at(Some(&fake.host()), "group/app").unwrap()
    }

    #[tokio::test]
    async fn a_webhook_is_made_kept_changed_and_removed_with_your_sign_in() {
        let fake = Fake::start().await;
        let temp = TempDir::new();
        let secrets = signed_in(&fake, &temp, false).await;
        let repo = repo(&fake);
        let key = gitlab_events::key(&fake.host(), "group/app");

        assert!(secrets.secrets(&key, false).is_none());
        let made = secrets.secrets(&key, true).unwrap();
        assert_eq!(
            signing_key(made.signing.expose()).map(|key| key.len()),
            Some(32)
        );
        let again = secrets.secrets(&key, false).unwrap();
        assert_eq!(again.door, made.door);
        let url = format!(
            "https://devbox.example.ts.net/maxhq/gitlab/devbox/{}",
            made.door.expose()
        );

        let kinds = ["push", "merge_request"];
        let kept = secrets
            .keep(&repo, None, &url, &kinds, &made)
            .await
            .unwrap();
        assert!(kept.changed && kept.signed && !kept.off);
        {
            let state = fake.state();
            let hook = &state.hooks[0];
            assert_eq!(hook["url"], json!(url));
            assert_eq!(hook["token"], json!(made.token.expose()));
            assert_eq!(hook["signing_token"], json!(made.signing.expose()));
            assert_eq!(hook["enable_ssl_verification"], true);
            assert_eq!(hook["push_events"], true);
            assert_eq!(hook["merge_requests_events"], true);
            assert_eq!(hook["note_events"], false);
            assert_eq!(hook["confidential_note_events"], false);
        }

        // Kept as it is, it isn't sent again.
        let sent = fake.state().requests.len();
        let same = secrets
            .keep(&repo, Some(kept.id), &url, &kinds, &made)
            .await
            .unwrap();
        assert_eq!((same.id, same.changed, same.signed), (kept.id, false, true));
        assert_eq!(fake.state().requests.len(), sent + 1, "only the list");

        // Other kinds change the same webhook, its secrets sent again.
        let fewer = secrets
            .keep(&repo, Some(kept.id), &url, &["push"], &made)
            .await
            .unwrap();
        assert_eq!((fewer.id, fewer.changed), (kept.id, true));
        {
            let state = fake.state();
            assert_eq!(state.hooks.len(), 1);
            assert_eq!(state.hooks[0]["merge_requests_events"], false);
            let put = state.requests.last().unwrap();
            assert_eq!(put.method, "PUT");
            assert_eq!(put.body["token"], json!(made.token.expose()));
        }

        secrets.remove(&repo, kept.id).await.unwrap();
        assert!(fake.state().hooks.is_empty());
        // One already gone counts.
        secrets.remove(&repo, kept.id).await.unwrap();
        ProjectHooks::forget(&secrets, &key);
        assert!(secrets.secrets(&key, false).is_none());
    }

    #[tokio::test]
    async fn an_older_gitlab_makes_an_unsigned_webhook() {
        let fake = Fake::start().await;
        fake.state().unsigned_hooks = true;
        let temp = TempDir::new();
        let secrets = signed_in(&fake, &temp, false).await;
        let key = gitlab_events::key(&fake.host(), "group/app");
        let made = secrets.secrets(&key, true).unwrap();
        let kept = secrets
            .keep(
                &repo(&fake),
                None,
                "https://devbox.example.ts.net/x",
                &["note"],
                &made,
            )
            .await
            .unwrap();
        assert!(!kept.signed);
        assert_eq!(fake.state().hooks[0]["token_present"], true);
    }

    #[tokio::test]
    async fn a_sign_in_that_only_reads_cant_make_a_webhook() {
        let fake = Fake::start().await;
        let temp = TempDir::new();
        let secrets = signed_in(&fake, &temp, true).await;
        let key = gitlab_events::key(&fake.host(), "group/app");
        let made = secrets.secrets(&key, true).unwrap();
        let refused = secrets
            .keep(
                &repo(&fake),
                None,
                "https://devbox.example.ts.net/x",
                &["note"],
                &made,
            )
            .await;
        assert_eq!(refused, Err(GitlabError::ReadOnly(fake.host())));
        assert!(fake.state().hooks.is_empty());
    }
}
