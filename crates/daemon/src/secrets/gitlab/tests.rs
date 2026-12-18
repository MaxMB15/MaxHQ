// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Signing in to GitLab and reading it, against a fake GitLab on
//! 127.0.0.1 and a fake `glab`.

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_protocol::gitlab::{ForgeHostSetup, ForgeSignInMethod};
use maxhq_protocol::message::ActionOutcome;
use maxhq_protocol::model::{Credential, CredentialKind};
use maxhq_protocol::Secret;
use reqwest::Method;
use serde_json::{json, Value};

use maxhq_protocol::gitlab::ContainerTokenSettings;
use maxhq_protocol::ids::WorkspaceId;
use maxhq_protocol::state::{Change, Entity, EntityKey};

use super::containers::CONTAINERS_FILE;
use super::fake::{merge_request, Fake, CLIENT_ID, LOGIN, USER_CODE};
use super::{GitlabError, Glab, GITLAB_FILE};
use crate::pulls::gitlab::GitlabReads;
use crate::pulls::source::PullSource;
use crate::secrets::chatgpt::Issuer;
use crate::secrets::github::{Ran, RunError};
use crate::secrets::testing::{at, hub, Clock, UNUSED_ISSUER};
use crate::secrets::{github, Secrets, DIR};
use crate::session::clock::FakeClock;
use crate::testing::TempDir;

/// A store with a fake GitLab.
struct Rig {
    temp: TempDir,
    fake: Fake,
    clock: Clock,
    secrets: Secrets,
}

impl Rig {
    async fn new() -> Self {
        Self::on(Fake::start().await).await
    }

    async fn on(fake: Fake) -> Self {
        let temp = TempDir::new();
        let clock = Clock::at("2026-12-14T12:00:00Z");
        let secrets = open(&temp, &clock).await;
        Self {
            temp,
            fake,
            clock,
            secrets,
        }
    }

    /// What a sign-in to the fake names: where it is.
    fn setup(&self, read_only: bool) -> ForgeHostSetup {
        ForgeHostSetup {
            url: Some(self.fake.url.clone()),
            client_id: Some(CLIENT_ID.to_owned()),
            read_only,
            ca_cert: self.fake.ca.clone(),
        }
    }

    /// Signs in with a token that has `scopes`.
    async fn token(&self, scopes: &[&'static str], read_only: bool) -> ActionOutcome {
        let token = self.fake.token(scopes);
        self.secrets
            .set_forge_token(
                Forge::Gitlab,
                self.fake.host(),
                Secret::new(token),
                self.setup(read_only),
            )
            .await
    }

    /// Signs in through the device flow.
    async fn device_flow(&self, read_only: bool) -> Arc<FakeClock> {
        let clock = Arc::new(FakeClock::new());
        self.secrets.set_gitlab_clock(clock.clone());
        let begun = self
            .secrets
            .begin_forge_sign_in(Forge::Gitlab, self.fake.host(), self.setup(read_only))
            .await;
        let ActionOutcome::DeviceCode { user_code, .. } = begun else {
            panic!("expected a code, got {begun:?}");
        };
        assert_eq!(user_code, USER_CODE);
        poll(&clock, 5).await;
        eventually(|| signed_in(&self.secrets)).await;
        clock
    }

    /// How many times the device flow polled.
    fn polls(&self) -> usize {
        self.fake
            .state()
            .requests
            .iter()
            .filter(|request| request.target == "/oauth/token")
            .count()
    }

    fn file(&self) -> Option<Value> {
        let text = fs::read_to_string(self.temp.path().join(DIR).join(GITLAB_FILE)).ok()?;
        Some(serde_json::from_str(&text).unwrap())
    }

    /// The fake's project as a repository, once it's known.
    fn repo(&self) -> RepoRef {
        RepoRef::at(Some(&self.fake.host()), "group/app").expect("the host is known")
    }
}

async fn open(temp: &TempDir, clock: &Clock) -> Secrets {
    let secrets = Secrets::open_with(
        temp.path().join(DIR),
        hub(),
        github::Api::local("http://127.0.0.1:9"),
        github::Gh::fake(|_| Err(RunError::Missing)),
        Issuer::local(UNUSED_ISSUER),
        clock.now(),
    )
    .unwrap();
    secrets
        .set_glab(Glab::fake(|_| Err(RunError::Missing)))
        .await;
    secrets
}

/// Waits for the device flow to sleep, then moves its clock past the wait.
async fn poll(clock: &FakeClock, secs: u64) {
    eventually(|| (clock.sleepers() == 1).then_some(())).await;
    clock.advance(Duration::from_secs(secs));
}

async fn eventually<T>(mut probe: impl FnMut() -> Option<T>) -> T {
    for _ in 0..500 {
        if let Some(found) = probe() {
            return found;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("it never happened");
}

/// The GitLab sign-ins the hub shows on this device.
fn gitlab_credentials(secrets: &Secrets) -> Vec<Credential> {
    crate::secrets::testing::credentials(secrets)
        .into_iter()
        .filter(|credential| matches!(credential.kind, CredentialKind::GitlabUser { .. }))
        .collect()
}

/// The login the hub shows signed in through MaxHQ, if any.
fn signed_in(secrets: &Secrets) -> Option<String> {
    gitlab_credentials(secrets)
        .into_iter()
        .find_map(|credential| match credential.kind {
            CredentialKind::GitlabUser { login, method, .. }
                if method != ForgeSignInMethod::Glab =>
            {
                Some(login)
            }
            _ => None,
        })
}

#[tokio::test]
async fn a_token_signs_in_reads_as_who_it_is_and_never_leaves_the_device() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let [credential] = gitlab_credentials(&rig.secrets).try_into().unwrap();
    let CredentialKind::GitlabUser {
        host,
        login,
        method,
        read_only,
        version,
        expires_at,
        ..
    } = credential.kind
    else {
        unreachable!()
    };
    assert_eq!((host.as_str(), login.as_str()), ("127.0.0.1", LOGIN));
    assert_eq!((method, read_only), (ForgeSignInMethod::Token, false));
    assert_eq!(version.as_deref(), Some("17.9.1"));
    assert!(expires_at.is_some());
    // The credential carries no token, and the file is the store's own.
    assert!(!serde_json::to_string(&gitlab_credentials(&rig.secrets))
        .unwrap()
        .contains("glpat-"));
    assert_eq!(rig.file().unwrap()["sessions"][0]["login"], LOGIN);
    // The host is GitLab now, so its projects are.
    assert_eq!(rig.repo().forge(), Forge::Gitlab);
    // A second start reads it back.
    let again = open(&rig.temp, &rig.clock).await;
    assert_eq!(signed_in(&again).as_deref(), Some(LOGIN));
}

#[tokio::test]
async fn a_token_that_only_reads_signs_in_read_only() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["read_api"], false).await, ActionOutcome::Done);
    let host = rig.fake.host();
    assert_eq!(
        rig.secrets.gitlab_user(&host).await.unwrap_err(),
        GitlabError::ReadOnly(host.clone())
    );
    // It still reads.
    rig.fake.state().open = vec![merge_request(4, "abc")];
    let data = rig
        .secrets
        .query(
            &rig.repo(),
            "list",
            "query { mergeRequests( }",
            vec![("path", "group/app".into())],
            Duration::from_secs(30),
        )
        .await
        .unwrap();
    assert_eq!(data["project"]["mergeRequests"]["nodes"][0]["iid"], "4");
}

#[tokio::test]
async fn a_bad_token_or_setup_is_refused_in_words() {
    let rig = Rig::new().await;
    let refused = rig
        .secrets
        .set_forge_token(
            Forge::Gitlab,
            rig.fake.host(),
            Secret::new("glpat-test-not-a-real-token-unknown".to_owned()),
            rig.setup(false),
        )
        .await;
    assert!(
        matches!(refused, ActionOutcome::Refused { reason } if reason.contains("didn't take that token"))
    );
    let github = rig
        .secrets
        .set_forge_token(
            Forge::Github,
            "github.com".into(),
            Secret::new("x".into()),
            ForgeHostSetup::default(),
        )
        .await;
    assert!(matches!(github, ActionOutcome::Refused { .. }));
    let elsewhere = ForgeHostSetup {
        url: Some("https://other.example.test".into()),
        ..ForgeHostSetup::default()
    };
    let refused = rig
        .secrets
        .set_forge_token(
            Forge::Gitlab,
            "gitlab.example.test".into(),
            Secret::new("x".into()),
            elsewhere,
        )
        .await;
    assert!(matches!(refused, ActionOutcome::Refused { reason } if reason.contains("isn't at")));
    let bad_ca = ForgeHostSetup {
        ca_cert: Some("not a certificate".into()),
        ..rig.setup(false)
    };
    let refused = rig
        .secrets
        .set_forge_token(
            Forge::Gitlab,
            rig.fake.host(),
            Secret::new("x".into()),
            bad_ca,
        )
        .await;
    assert!(matches!(refused, ActionOutcome::Refused { reason } if reason.contains("PEM")));
    assert!(gitlab_credentials(&rig.secrets).is_empty());
}

#[tokio::test]
async fn the_device_flow_signs_in_through_your_application_and_refreshes() {
    let rig = Rig::new().await;
    rig.fake.state().polls.push_back("authorization_pending");
    let clock = Arc::new(FakeClock::new());
    rig.secrets.set_gitlab_clock(clock.clone());
    let begun = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, rig.fake.host(), rig.setup(false))
        .await;
    let ActionOutcome::DeviceCode { sign_in, .. } = begun else {
        panic!("expected a code, got {begun:?}");
    };
    assert_eq!(
        rig.secrets.check_forge_sign_in(sign_in),
        ActionOutcome::Done
    );
    poll(&clock, 5).await;
    eventually(|| (rig.polls() == 1).then_some(())).await;
    poll(&clock, 5).await;
    eventually(|| signed_in(&rig.secrets)).await;
    assert_eq!(
        rig.secrets.check_forge_sign_in(sign_in),
        ActionOutcome::Done
    );
    let asked = rig.fake.state().requests[0].body["scope"].clone();
    assert_eq!(asked, "api read_user");
    let host = rig.fake.host();
    let first = rig.secrets.gitlab_user(&host).await.unwrap();
    // Within five minutes of its end, the token is refreshed, and the
    // refresh token turns over.
    rig.clock.advance(Duration::from_secs(7_200 - 60));
    let next = rig.secrets.gitlab_user(&host).await.unwrap();
    assert_ne!(first.value, next.value);
    assert_eq!(
        rig.file().unwrap()["sessions"][0]["access_token"],
        next.value.expose()
    );
    // Once GitLab ends it, the sign-in goes.
    rig.fake.state().refresh = None;
    rig.clock.advance(Duration::from_secs(7_200));
    assert_eq!(
        rig.secrets.gitlab_user(&host).await.unwrap_err(),
        GitlabError::NotSignedIn(host)
    );
    assert!(gitlab_credentials(&rig.secrets).is_empty());
}

#[tokio::test]
async fn a_read_only_device_flow_asks_only_to_read() {
    let rig = Rig::new().await;
    rig.device_flow(true).await;
    let asked = rig.fake.state().requests[0].body["scope"].clone();
    assert_eq!(asked, "read_api read_user");
}

#[tokio::test]
async fn the_device_flow_says_why_it_cant_start() {
    let rig = Rig::new().await;
    let host = rig.fake.host();
    let no_client = ForgeHostSetup {
        client_id: None,
        ..rig.setup(false)
    };
    let refused = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, host.clone(), no_client)
        .await;
    assert!(matches!(refused, ActionOutcome::Refused { reason } if reason.contains("client ID")));
    let unknown = ForgeHostSetup {
        client_id: Some("someone-else".into()),
        ..rig.setup(false)
    };
    let refused = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, host.clone(), unknown)
        .await;
    assert!(
        matches!(refused, ActionOutcome::Refused { reason } if reason.contains("non-confidential"))
    );
    rig.fake.state().device_flow = false;
    let refused = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, host, rig.setup(false))
        .await;
    assert!(matches!(refused, ActionOutcome::Refused { reason } if reason.contains("17.9")));
}

#[tokio::test]
async fn a_denied_or_canceled_sign_in_ends_and_says_why() {
    let rig = Rig::new().await;
    rig.fake.state().polls.push_back("access_denied");
    let clock = Arc::new(FakeClock::new());
    rig.secrets.set_gitlab_clock(clock.clone());
    let ActionOutcome::DeviceCode { sign_in, .. } = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, rig.fake.host(), rig.setup(false))
        .await
    else {
        panic!("expected a code");
    };
    poll(&clock, 5).await;
    let why = eventually(|| match rig.secrets.check_forge_sign_in(sign_in) {
        ActionOutcome::Refused { reason } => Some(reason),
        _ => None,
    })
    .await;
    assert!(why.contains("canceled on GitLab"));
    let ActionOutcome::DeviceCode { sign_in, .. } = rig
        .secrets
        .begin_forge_sign_in(Forge::Gitlab, rig.fake.host(), rig.setup(false))
        .await
    else {
        panic!("expected a code");
    };
    assert_eq!(
        rig.secrets.cancel_forge_sign_in(sign_in),
        ActionOutcome::Done
    );
    assert!(matches!(
        rig.secrets.check_forge_sign_in(sign_in),
        ActionOutcome::Refused { .. }
    ));
    assert!(signed_in(&rig.secrets).is_none());
}

#[tokio::test]
async fn signing_out_forgets_the_host() {
    let rig = Rig::new().await;
    rig.token(&["api"], false).await;
    let host = rig.fake.host();
    assert_eq!(
        rig.secrets.forget_forge_sign_in(Forge::Gitlab, &host),
        ActionOutcome::Done
    );
    assert!(gitlab_credentials(&rig.secrets).is_empty());
    assert!(rig.file().is_none());
    assert!(matches!(
        rig.secrets.forget_forge_sign_in(Forge::Gitlab, &host),
        ActionOutcome::Refused { .. }
    ));
}

#[tokio::test]
async fn glab_s_hosts_read_through_glab_and_cant_be_signed_out_here() {
    let rig = Rig::new().await;
    let said = "code.glab-only.test\n  ✓ Logged in to code.glab-only.test as octo (keyring)\n  ✓ REST API Endpoint: https://code.glab-only.test/api/v4/\n";
    rig.secrets
        .set_glab(Glab::fake(move |args| {
            if args.first().map(String::as_str) == Some("auth") {
                return Ok(Ran {
                    code: Some(0),
                    stdout: Vec::new(),
                    stderr: said.as_bytes().to_vec(),
                });
            }
            assert!(args.contains(&"--hostname".to_owned()));
            assert!(args.contains(&"code.glab-only.test".to_owned()));
            Ok(Ran {
                code: Some(0),
                stdout: b"HTTP/2.0 200 OK\r\n\r\n[{\"name\":\"main\"}]".to_vec(),
                stderr: Vec::new(),
            })
        }))
        .await;
    let [credential] = gitlab_credentials(&rig.secrets).try_into().unwrap();
    assert!(matches!(
        credential.kind,
        CredentialKind::GitlabUser {
            method: ForgeSignInMethod::Glab,
            read_only: true,
            ..
        }
    ));
    let repo = RepoRef::parse("git@code.glab-only.test:team/app.git").unwrap();
    assert_eq!(repo.forge(), Forge::Gitlab);
    let branches = rig
        .secrets
        .get(
            &repo,
            "/projects/team%2Fapp/repository/branches".into(),
            Duration::from_secs(60),
        )
        .await
        .unwrap();
    assert_eq!(branches[0]["name"], "main");
    assert!(matches!(
        rig.secrets.forget_forge_sign_in(Forge::Gitlab, "code.glab-only.test"),
        ActionOutcome::Refused { reason } if reason.contains("glab auth logout")
    ));
    assert!(matches!(
        rig.secrets.gitlab_user("code.glab-only.test").await,
        Err(GitlabError::NotSignedIn(_))
    ));
}

#[tokio::test]
async fn a_host_no_one_signed_in_to_is_never_read() {
    let rig = Rig::new().await;
    let repo = RepoRef::parse("git@gitlab.com:group/app.git").unwrap();
    assert!(matches!(
        rig.secrets.get(&repo, "/projects".into(), Duration::from_secs(1)).await,
        Err(GitlabError::NotSignedIn(host)) if host == "gitlab.com"
    ));
    assert!(rig.fake.state().requests.is_empty());
}

#[tokio::test]
async fn a_429_holds_reads_of_that_host() {
    let rig = Rig::new().await;
    rig.token(&["api"], false).await;
    rig.fake.state().limited = true;
    let repo = rig.repo();
    let read = rig
        .secrets
        .get(
            &repo,
            "/projects/group%2Fapp".into(),
            Duration::from_secs(1),
        )
        .await;
    assert_eq!(read.unwrap_err(), GitlabError::RateLimited(30));
    let sent = rig.fake.state().requests.len();
    let held = rig
        .secrets
        .get(&repo, "/projects/other".into(), Duration::from_secs(1))
        .await;
    assert!(matches!(held, Err(GitlabError::RateLimited(_))));
    assert_eq!(
        rig.fake.state().requests.len(),
        sent,
        "a held read goes nowhere"
    );
    assert!(GitlabReads::pacing(&rig.secrets, &repo)
        .poll_after
        .is_some());
}

#[tokio::test]
async fn merging_as_you_goes_with_your_token() {
    let rig = Rig::new().await;
    rig.token(&["api"], false).await;
    rig.fake.state().mrs.insert(4, merge_request(4, "abc"));
    let host = rig.fake.host();
    let you = rig.secrets.gitlab_user(&host).await.unwrap();
    let path = "/projects/group%2Fapp/merge_requests/4/merge".to_owned();
    let merged = rig
        .secrets
        .send(
            &you,
            &rig.repo(),
            Method::PUT,
            path,
            json!({ "sha": "abc", "squash": true }),
        )
        .await
        .unwrap();
    assert_eq!(merged["state"], "merged");
    let request = rig.fake.state().requests.last().cloned().unwrap();
    assert_eq!(request.token.as_deref(), Some(you.value.expose()));
    assert_eq!(request.body["squash"], true);
}

#[tokio::test]
async fn an_mr_opens_with_your_token_or_says_why_not() {
    let rig = Rig::new().await;
    rig.token(&["api"], false).await;
    let host = rig.fake.host();
    let you = rig.secrets.gitlab_user(&host).await.unwrap();
    let pull = maxhq_protocol::pulls::NewPull {
        head: "fix".to_owned(),
        base: "main".to_owned(),
        title: "Fix the login".to_owned(),
        body: "Why.".to_owned(),
        draft: false,
    };
    let source = crate::pulls::gitlab::Gitlab(&rig.secrets);
    let repo = rig.repo();
    let opened = PullSource::open(&source, &you, &repo, &pull).await.unwrap();
    assert_eq!((opened.number, opened.existing), (9, false));
    let request = rig.fake.state().requests.last().cloned().unwrap();
    assert_eq!(request.token.as_deref(), Some(you.value.expose()));
    assert_eq!(request.body["title"], "Fix the login");

    rig.fake.state().may_write = false;
    let refused = PullSource::open(&source, &you, &repo, &pull).await;
    let said = refused.unwrap_err().to_string();
    assert_eq!(
        said,
        "You need the Developer role or more on this project to open a merge request."
    );
}

#[tokio::test]
async fn the_lookup_finds_mrs_and_issues_by_number_or_words() {
    let rig = Rig::new().await;
    rig.token(&["read_api"], false).await;
    {
        let mut state = rig.fake.state();
        state.listed = vec![json!({
            "iid": 3, "title": "Fix the login", "state": "opened", "draft": true,
            "web_url": "https://gitlab.example.test/group/app/-/merge_requests/3",
            "source_branch": "fix", "target_branch": "main",
            "description": "Fixes it.\r\nAll of it.", "updated_at": "2026-12-14T10:00:00Z",
        })];
        state.issues = vec![json!({
            "iid": 3, "title": "Login fails", "state": "closed",
            "web_url": "https://gitlab.example.test/group/app/-/issues/3",
            "description": null, "updated_at": "2026-12-13T10:00:00Z",
        })];
    }
    let found = rig.secrets.find_gitlab_items(&rig.repo(), "!3").await;
    assert_eq!(found.unavailable, None);
    assert_eq!(
        found.items.len(),
        2,
        "an MR and an issue may share a number"
    );
    let found = rig.secrets.find_gitlab_items(&rig.repo(), "login").await;
    let urls: Vec<String> = found
        .items
        .iter()
        .map(|item| match item {
            maxhq_protocol::context::InlineRef::GitItem { url, state, .. } => {
                format!("{url} {state:?}")
            }
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        urls,
        [
            "https://gitlab.example.test/group/app/-/merge_requests/3 Draft",
            "https://gitlab.example.test/group/app/-/issues/3 Closed",
        ]
    );
    let found = rig
        .secrets
        .find_gitlab_items(&rig.repo(), "nothing like it")
        .await;
    assert!(found.items.is_empty());
}

#[tokio::test]
async fn a_gitlab_behind_your_own_ca_is_reached_with_it() {
    let rig = Rig::on(Fake::start_tls().await).await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let [credential] = gitlab_credentials(&rig.secrets).try_into().unwrap();
    assert!(matches!(
        credential.kind,
        CredentialKind::GitlabUser {
            custom_ca: true,
            ..
        }
    ));
    // Without the CA the same GitLab isn't trusted.
    let other = Rig::on(Fake::start_tls().await).await;
    let setup = ForgeHostSetup {
        ca_cert: None,
        ..other.setup(false)
    };
    let token = other.fake.token(&["api"]);
    let refused = other
        .secrets
        .set_forge_token(Forge::Gitlab, other.fake.host(), Secret::new(token), setup)
        .await;
    assert!(
        matches!(refused, ActionOutcome::Refused { .. }),
        "{refused:?}"
    );
}

// Tokens for container workspaces of a GitLab project.

/// The container tokens the hub shows on this device.
fn container_credentials(secrets: &Secrets) -> Vec<Credential> {
    crate::secrets::testing::credentials(secrets)
        .into_iter()
        .filter(|credential| matches!(credential.kind, CredentialKind::GitlabProject { .. }))
        .collect()
}

/// The requests the fake got, as "METHOD /path".
fn asked(fake: &Fake) -> Vec<String> {
    fake.state()
        .requests
        .iter()
        .map(|request| format!("{} {}", request.method, request.target))
        .collect()
}

/// The access token the device signed in with.
fn your_token(rig: &Rig) -> String {
    rig.file().unwrap()["sessions"][0]["access_token"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Sets this device's container token settings.
fn container_settings(secrets: &Secrets, value: ContainerTokenSettings) {
    let hub = &secrets.inner.hub;
    let Some(Entity::DeviceSettings(mut settings)) =
        hub.get(&EntityKey::DeviceSettings(hub.device().id))
    else {
        panic!("a hub has settings");
    };
    settings.gitlab_containers = value;
    hub.apply([Change::Upsert {
        value: Entity::DeviceSettings(settings),
    }]);
}

fn workspace() -> WorkspaceId {
    WorkspaceId::derive("ws")
}

#[tokio::test]
async fn a_container_gets_a_token_for_its_project_alone_never_yours() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let yours = your_token(&rig);
    let token = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_ne!(token.value.expose(), yours);
    // A project access token for the workspace, as a Developer, with what
    // cloning, pushing and opening a merge request take, ending on the
    // first midnight a day away.
    let [made] = rig.fake.live_made().try_into().unwrap();
    assert_eq!(made["token"], token.value.expose());
    assert_eq!(made["name"], "MaxHQ workspace mhq-app");
    assert_eq!(made["access_level"], 30);
    assert_eq!(
        made["scopes"],
        json!(["read_repository", "write_repository", "api"])
    );
    assert_eq!(made["expires_at"], "2026-12-16");
    assert_eq!(token.expires_at, at("2026-12-16T00:00:00Z"));
    // It shows as the workspace's, without the token.
    let [credential] = container_credentials(&rig.secrets).try_into().unwrap();
    let CredentialKind::GitlabProject {
        path,
        workspace: shown,
        name,
        ..
    } = &credential.kind
    else {
        unreachable!()
    };
    assert_eq!(
        (path.as_str(), *shown, name.as_deref()),
        (
            "group/app",
            Some(workspace()),
            Some("MaxHQ workspace mhq-app")
        )
    );
    assert!(!serde_json::to_string(&credential)
        .unwrap()
        .contains("glpat-"));

    // Asked again, it's the same one, with no new token on GitLab.
    let before = asked(&rig.fake).len();
    let again = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(again.value, token.value);
    assert_eq!(asked(&rig.fake).len(), before);

    // A second start reads it back.
    let reopened = open(&rig.temp, &rig.clock).await;
    let kept = reopened
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(kept.value, token.value);
}

#[tokio::test]
async fn a_token_without_the_api_scope_only_clones_and_pushes() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    container_settings(
        &rig.secrets,
        ContainerTokenSettings {
            token_days: 7,
            rotate_hours: 6,
            api: false,
        },
    );
    rig.secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    let [made] = rig.fake.live_made().try_into().unwrap();
    assert_eq!(
        made["scopes"],
        json!(["read_repository", "write_repository"])
    );
    assert_eq!(made["expires_at"], "2026-12-22");
}

#[tokio::test]
async fn the_next_token_comes_before_the_last_one_ends_and_the_old_one_is_revoked() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let first = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    // Until six hours before it ends, it stays.
    rig.clock.set(at("2026-12-15T17:59:00Z"));
    let same = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(same.value, first.value);
    // Then the hourly check makes the next one, and revokes the first.
    rig.clock.set(at("2026-12-15T18:30:00Z"));
    rig.secrets.keep_gitlab().await;
    let [made] = rig.fake.live_made().try_into().unwrap();
    assert_ne!(made["token"], first.value.expose());
    assert_eq!(made["name"], "MaxHQ workspace mhq-app");
    assert_eq!(made["expires_at"], "2026-12-17");
    assert!(asked(&rig.fake)
        .iter()
        .any(|request| request == "DELETE /api/v4/projects/42/access_tokens/100"));
    let next = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(next.value.expose(), made["token"]);
}

#[tokio::test]
async fn an_idle_containers_token_runs_out_and_the_next_ask_makes_another() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let first = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    // As a token no agent asked for since it was made.
    rig.secrets.mark_containers_unused();
    rig.clock.set(at("2026-12-15T20:00:00Z"));
    rig.secrets.keep_gitlab().await;
    assert_eq!(rig.fake.live_made().len(), 1);
    let next = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_ne!(next.value, first.value);
}

#[tokio::test]
async fn a_workspace_that_goes_takes_its_token_with_it() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let token = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    rig.secrets.revoke_container_token(workspace()).await;
    assert!(rig.fake.live_made().is_empty());
    assert!(!rig.fake.state().tokens.contains_key(token.value.expose()));
    assert!(container_credentials(&rig.secrets).is_empty());
    // Nothing of it stays in the store's folder.
    let kept = fs::read_to_string(rig.temp.path().join(DIR).join(CONTAINERS_FILE));
    assert!(kept.is_err(), "{kept:?}");

    // Signed out by then, the token ends itself.
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let token = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(
        rig.secrets
            .forget_forge_sign_in(Forge::Gitlab, &rig.fake.host()),
        ActionOutcome::Done
    );
    rig.secrets.revoke_container_token(workspace()).await;
    assert!(asked(&rig.fake)
        .iter()
        .any(|request| request == "DELETE /api/v4/personal_access_tokens/self"));
    assert!(!rig.fake.state().tokens.contains_key(token.value.expose()));
}

#[tokio::test]
async fn whether_a_container_could_have_a_token_is_said_without_making_one() {
    let rig = Rig::new().await;
    // The host is known on this device, as when `glab` is signed in to it,
    // but this store isn't. Without that, its project can't be named before
    // the sign-in, unless another test's store happens to know the host.
    let known = maxhq_core::forge::Known::new();
    known.set(maxhq_core::forge::KnownHost::gitlab(&format!(
        "https://{}",
        rig.fake.host()
    )));
    let no = rig.secrets.could_make_container_token(&rig.repo()).await;
    let no = no.unwrap_err().to_string();
    assert!(no.contains("isn't signed in to"), "{no}");
    // From here on the sign-in is what makes the host known.
    drop(known);
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let could = rig.secrets.could_make_container_token(&rig.repo()).await;
    could.expect("a Maintainer can");
    rig.fake.state().maintainer = false;
    let no = rig.secrets.could_make_container_token(&rig.repo()).await;
    let no = no.unwrap_err().to_string();
    assert!(no.contains("aren't a Maintainer of group/app"), "{no}");
    assert!(rig.fake.state().made.is_empty());
}

#[tokio::test]
async fn a_container_token_needs_a_maintainer_and_a_plan_that_has_them() {
    // Not signed in.
    let rig = Rig::new().await;
    let repo = RepoRef::at(Some("gitlab.com"), "group/app").unwrap();
    let err = rig
        .secrets
        .container_token(workspace(), &repo, "mhq-app")
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("isn't signed in to gitlab.com"),
        "{err}"
    );

    // Signed in to read only.
    assert_eq!(rig.token(&["read_api"], false).await, ActionOutcome::Done);
    let err = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap_err();
    assert!(err.to_string().contains("only reads"), "{err}");

    // Not a Maintainer.
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    rig.fake.state().maintainer = false;
    let err = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap_err();
    assert!(
        err.to_string().contains("aren't a Maintainer of group/app"),
        "{err}"
    );
    assert!(rig.fake.state().made.is_empty());

    // A plan without project access tokens.
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    rig.fake.state().project_tokens = false;
    let err = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("Premium"), "{err}");
    assert!(err.contains("fine-grained token"), "{err}");
    assert!(container_credentials(&rig.secrets).is_empty());
}

#[tokio::test]
async fn a_token_you_give_is_checked_and_then_used_instead_of_making_one() {
    let rig = Rig::new().await;
    let setup = ForgeHostSetup {
        client_id: None,
        ..rig.setup(false)
    };
    let give = |token: String, path: &str| {
        rig.secrets.set_forge_project_token(
            Forge::Gitlab,
            rig.fake.host(),
            path.to_owned(),
            Secret::new(token),
            setup.clone(),
        )
    };
    let refusal = |outcome: ActionOutcome| match outcome {
        ActionOutcome::Refused { reason } => reason,
        other => panic!("expected a refusal, got {other:?}"),
    };

    // Your own token reaches every project you can, so it's turned down.
    let why = refusal(give(rig.fake.token(&["api"]), "group/app").await);
    assert!(why.contains("reaches more than group/app"), "{why}");
    // One that can't push.
    let why = refusal(give(rig.fake.bot_token(&["read_repository"]), "group/app").await);
    assert!(why.contains("can't push"), "{why}");
    // One for another project.
    let why = refusal(give(rig.fake.bot_token(&["write_repository"]), "group/other").await);
    assert!(why.contains("can't reach group/other"), "{why}");
    // One GitLab doesn't take.
    let why = refusal(give("glpat-test-not-a-real-token-x".to_owned(), "group/app").await);
    assert!(why.contains("didn't take that token"), "{why}");
    assert!(container_credentials(&rig.secrets).is_empty());

    // A project access token made for the project alone is kept.
    let given = rig.fake.bot_token(&["read_repository", "write_repository"]);
    assert_eq!(give(given.clone(), "group/app").await, ActionOutcome::Done);
    let [credential] = container_credentials(&rig.secrets).try_into().unwrap();
    assert!(matches!(
        &credential.kind,
        CredentialKind::GitlabProject { workspace: None, path, .. } if path == "group/app"
    ));
    // The host counts as a GitLab now, and its containers use the token,
    // with no sign-in and no token made on GitLab.
    let token = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_eq!(token.value.expose(), given);
    assert!(rig.fake.state().made.is_empty());
    assert!(rig.secrets.gitlab_url(&rig.fake.host()).is_some());
    // A second start shows it, with no sign-in there either.
    let again = open(&rig.temp, &rig.clock).await;
    assert_eq!(container_credentials(&again).len(), 1);

    // Forgotten, it's gone, and nothing is revoked on GitLab.
    assert_eq!(rig.secrets.forget(credential.id).await, ActionOutcome::Done);
    assert!(container_credentials(&rig.secrets).is_empty());
    assert!(rig.fake.state().tokens.contains_key(&given));
}

#[tokio::test]
async fn forgetting_a_made_token_revokes_it_and_the_next_ask_makes_another() {
    let rig = Rig::new().await;
    assert_eq!(rig.token(&["api"], false).await, ActionOutcome::Done);
    let first = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    let [credential] = container_credentials(&rig.secrets).try_into().unwrap();
    assert_eq!(rig.secrets.forget(credential.id).await, ActionOutcome::Done);
    assert!(rig.fake.live_made().is_empty());
    let next = rig
        .secrets
        .container_token(workspace(), &rig.repo(), "mhq-app")
        .await
        .unwrap();
    assert_ne!(next.value, first.value);
}
