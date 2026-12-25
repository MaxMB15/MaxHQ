// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Pull requests. A project's list goes to a device with a checkout of
//! it, the viewer's reads and `PullsDue` to the device the caller names,
//! a link change to the agent's device, and a new PR, a merge or an
//! approval to the device holding your sign-in on the PR's forge: for GitHub the one that
//! holds it, for a GitLab host one signed in to that host, not just to
//! read. Each comes back as the device's outcome, for the window to read.
//! A request about a PR on any host but github.com goes only to a `maxd`
//! that reads GitLab.

use maxhq_core::forge::{self, Forge, KnownHost, RepoRef};
use maxhq_protocol::ids::{AgentId, DeviceId, IdempotencyKey, ProjectId};
use maxhq_protocol::link::LinkState;
use maxhq_protocol::message::{ActionOutcome, GITLAB_SINCE};
use maxhq_protocol::model::CredentialKind;
use maxhq_protocol::pulls::{NewPull, PullAction, PullKey, PullListState};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::ClientMessage;
use serde::Serialize;
use specta::Type;

use crate::devices::{agent_device, capabilities, device_links, is_local, Connector};
use crate::fleet::{check_can, Needs};
use crate::merge::Merge;
use crate::request::{lookup_failed, CommandError};
use crate::App;

/// Why an agent's work has nowhere to open a PR.
const NO_REPO: &str = "This agent's project names no repository on GitHub or on a GitLab you \
                       signed in to.";

/// What needs your sign-in, for a refusal to name.
#[derive(Clone, Copy)]
enum Needing {
    /// A merge or an approval.
    Merge,
    /// A new PR.
    Open,
}

impl Needing {
    /// What it does on `forge`.
    fn words(self, forge: Forge) -> &'static str {
        match (self, forge) {
            (Self::Merge, _) => "merge and approve",
            (Self::Open, Forge::Github) => "open pull requests",
            (Self::Open, Forge::Gitlab) => "open merge requests",
        }
    }
}

/// The PR that's open for an agent's branch now.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
pub struct OpenedPull {
    /// Which PR.
    pub pull: PullKey,
    /// Its page on its forge.
    pub url: String,
    /// Whether it was open already, so nothing was opened.
    pub existing: bool,
    /// Why the agent's device didn't link it to the agent, or null when it
    /// did. The PR is open either way, so asking again opens no other.
    pub link_problem: Option<String>,
}

/// Where a PR is, as its key names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullAt {
    /// The repository's path on its host.
    pub repo: String,
    /// The host, for any but github.com.
    pub host: Option<String>,
    /// The forge the host is.
    pub forge: Forge,
}

impl<C: Connector> App<C> {
    /// A project's open or closed PRs, from the device that reads them.
    pub async fn list_pulls(
        &self,
        project: ProjectId,
        state: PullListState,
    ) -> Result<ActionOutcome, CommandError> {
        self.act_on_project(project, |key| ClientMessage::ListPulls {
            key,
            project,
            state,
        })
        .await
    }

    /// The branches of a project's repository, from the device that reads
    /// its PRs.
    pub async fn list_branches(&self, project: ProjectId) -> Result<ActionOutcome, CommandError> {
        self.act_on_project(project, |key| ClientMessage::ListBranches { key, project })
            .await
    }

    /// Sends a read of a project's repository to the device that reads its
    /// PRs, under a fresh key.
    async fn act_on_project(
        &self,
        project: ProjectId,
        action: impl FnOnce(IdempotencyKey) -> ClientMessage,
    ) -> Result<ActionOutcome, CommandError> {
        let device = self.view.read(|merge| {
            let device = project_device(merge, project)?;
            check_can(merge, device, Needs::Pulls)?;
            if project_forge(merge, project).is_some_and(|(forge, _)| forge != Forge::Github) {
                check_can(merge, device, Needs::Gitlab)?;
            }
            Ok::<_, CommandError>(device)
        })?;
        self.devices
            .act_on(device, action(IdempotencyKey::generate()))
            .await
    }

    /// Sends a PR read or `PullsDue` to `device` under a fresh key, once
    /// its `maxd` reads PRs, and GitLab for one that names a host.
    pub async fn act_on_pulls(
        &self,
        device: DeviceId,
        action: impl FnOnce(IdempotencyKey) -> ClientMessage,
    ) -> Result<ActionOutcome, CommandError> {
        let message = action(IdempotencyKey::generate());
        self.view.read(|merge| {
            check_can(merge, device, Needs::Pulls)?;
            if message.since() >= GITLAB_SINCE {
                check_can(merge, device, Needs::Gitlab)?;
            }
            Ok::<_, CommandError>(())
        })?;
        self.devices.act_on(device, message).await
    }

    /// Sends a link change to the device the agent runs on.
    pub async fn act_on_pull_link(
        &self,
        agent: AgentId,
        action: impl FnOnce(IdempotencyKey) -> ClientMessage,
    ) -> Result<ActionOutcome, CommandError> {
        let message = action(IdempotencyKey::generate());
        let device = self.view.read(|merge| {
            let device = agent_device(merge, agent).ok_or_else(|| CommandError::NotFound {
                what: "This agent".to_owned(),
            })?;
            check_can(merge, device, Needs::Pulls)?;
            if message.since() >= GITLAB_SINCE {
                check_can(merge, device, Needs::Gitlab)?;
            }
            Ok::<_, CommandError>(device)
        })?;
        self.devices.act_on(device, message).await
    }

    /// Merges or approves a PR as you, or does what else [`PullAction`]
    /// names, on a device holding your sign-in on the PR's forge, if the
    /// head is still `expect_sha`.
    pub async fn pull_action(
        &self,
        at: PullAt,
        number: u64,
        action: PullAction,
        expect_sha: String,
    ) -> Result<ActionOutcome, CommandError> {
        let PullAt { repo, host, forge } = at;
        let holder = self
            .view
            .read(|merge| holder(merge, forge, host.as_deref(), Needing::Merge))?;
        let action = ClientMessage::PullAction {
            key: IdempotencyKey::generate(),
            repo,
            host,
            number,
            action,
            expect_sha,
        };
        self.devices.act_on(holder, action).await
    }

    /// Opens a PR as you for an agent's branch, in its project's
    /// repository, on a device holding your sign-in on that forge, then
    /// links it to the agent on the agent's device. None when the holder's
    /// `maxd` is too old to open one.
    pub async fn open_pull(
        &self,
        agent: AgentId,
        pull: NewPull,
    ) -> Result<Option<OpenedPull>, CommandError> {
        let (holder, repo) = self.view.read(|merge| {
            let repo = agent_repo(merge, agent)?;
            let host = repo.key_host();
            let holder = holder(merge, repo.forge(), host.as_deref(), Needing::Open)?;
            Ok::<_, CommandError>((holder, repo))
        })?;
        let open = ClientMessage::OpenPull {
            key: IdempotencyKey::generate(),
            repo: repo.path().to_owned(),
            host: repo.key_host(),
            pull,
        };
        let (pull, url, existing) = match self.devices.act_on_unless_old(holder, open).await? {
            None => return Ok(None),
            Some(ActionOutcome::PullOpened {
                pull,
                url,
                existing,
            }) => (pull, url, existing),
            Some(other) => return Err(lookup_failed(other)),
        };
        let number = pull.number;
        // It's open from here on, so nothing below may read as a failure to
        // open it.
        let linked = self
            .act_on_pull_link(agent, |key| ClientMessage::LinkPull { key, agent, number })
            .await;
        let link_problem = match linked {
            Ok(ActionOutcome::Done) => None,
            Ok(other) => Some(lookup_failed(other).to_string()),
            Err(err) => Some(err.to_string()),
        };
        Ok(Some(OpenedPull {
            pull,
            url,
            existing,
            link_problem,
        }))
    }

    /// Sends a sign-in step to `device`, once its `maxd` holds a GitHub
    /// sign-in.
    pub async fn act_on_github_sign_in(
        &self,
        device: DeviceId,
        action: impl FnOnce(IdempotencyKey) -> ClientMessage,
    ) -> Result<ActionOutcome, CommandError> {
        self.act_needing(device, Needs::GithubUser, action).await
    }

    /// Sends a forge sign-in step to `device`, once its `maxd` reads
    /// GitLab.
    pub async fn act_on_forge_sign_in(
        &self,
        device: DeviceId,
        action: impl FnOnce(IdempotencyKey) -> ClientMessage,
    ) -> Result<ActionOutcome, CommandError> {
        self.act_needing(device, Needs::Gitlab, action).await
    }
}

/// The forge a project's main remote is on and its host, as its device
/// published them, or the forge read from the remote where it didn't.
fn project_forge(merge: &Merge, project: ProjectId) -> Option<(Forge, String)> {
    let Some(Entity::Project(project)) = merge.store().get(&EntityKey::Project(project)) else {
        return None;
    };
    let repo = project.repo.as_deref()?;
    let host = forge::remote_host(repo)?;
    let forge = project
        .forge
        .or_else(|| forge::known(&host).map(|known| known.forge))?;
    Some((forge, host))
}

/// The repository of an agent's project, the only one its PRs are linked
/// and watched in. The app knows a GitLab of your own by your sign-ins.
fn agent_repo(merge: &Merge, agent: AgentId) -> Result<RepoRef, CommandError> {
    let gone = || CommandError::NotFound {
        what: "This agent".to_owned(),
    };
    let store = merge.store();
    let Some(Entity::Agent(agent)) = store.get(&EntityKey::Agent(agent)) else {
        return Err(gone());
    };
    let Some(Entity::Workspace(workspace)) = store.get(&EntityKey::Workspace(agent.workspace))
    else {
        return Err(gone());
    };
    let remote =
        workspace
            .project
            .and_then(|project| match store.get(&EntityKey::Project(project)) {
                Some(Entity::Project(project)) => project.repo.as_deref(),
                _ => None,
            });
    remote
        .and_then(|remote| {
            RepoRef::parse(remote).or_else(|| {
                let host = forge::remote_host(remote)?;
                RepoRef::parse_on(remote, signed_in_host(merge, &host)?)
            })
        })
        .ok_or_else(|| CommandError::Failed {
            message: NO_REPO.to_owned(),
        })
}

/// The GitLab at `host`, as a device's sign-in to it says where it is.
fn signed_in_host(merge: &Merge, host: &str) -> Option<KnownHost> {
    merge.store().entities().find_map(|entity| match entity {
        Entity::Credential(credential) => match &credential.kind {
            CredentialKind::GitlabUser {
                host: signed, url, ..
            } if signed.eq_ignore_ascii_case(host) => KnownHost::gitlab(url),
            _ => None,
        },
        _ => None,
    })
}

/// The device that acts as you on `forge`, at `host` for a GitLab, once
/// its `maxd` can.
fn holder(
    merge: &Merge,
    forge: Forge,
    host: Option<&str>,
    needing: Needing,
) -> Result<DeviceId, CommandError> {
    let holder = match (forge, host) {
        (Forge::Gitlab, Some(host)) => gitlab_holder(merge, host, needing)?,
        _ => sign_in_holder(merge, Forge::Github).ok_or_else(|| CommandError::Failed {
            message: format!(
                "Sign in to GitHub in Settings to {} here.",
                needing.words(Forge::Github)
            ),
        })?,
    };
    check_can(merge, holder, signed_in(forge))?;
    Ok(holder)
}

/// Whether a device holds what reads a project's PRs on `forge` at
/// `host`: a GitHub App on GitHub, your sign-in to the host on GitLab.
fn reads(merge: &Merge, device: DeviceId, forge: Option<&(Forge, String)>) -> bool {
    holds(merge, device, |kind| match (forge, kind) {
        (None | Some((Forge::Github, _)), CredentialKind::GithubApp { .. }) => true,
        (Some((Forge::Gitlab, host)), CredentialKind::GitlabUser { host: signed, .. }) => {
            signed == host
        }
        _ => false,
    })
}

/// The device that reads a project's PRs: of those with a checkout of it,
/// a connected one first, then one whose `maxd` reads PRs, then one with
/// what reads the forge, a GitHub App or your sign-in to the GitLab host,
/// since reads go through that, then this machine. A device picks its own
/// ID, so that alone never decides over this machine.
fn project_device(merge: &Merge, project: ProjectId) -> Result<DeviceId, CommandError> {
    let forge = project_forge(merge, project);
    let mut devices: Vec<DeviceId> = merge
        .store()
        .entities()
        .filter_map(|entity| match entity {
            Entity::Workspace(workspace) if workspace.project == Some(project) => {
                Some(workspace.device)
            }
            _ => None,
        })
        .collect();
    devices.sort_by_key(|&device| {
        (
            !connected(merge, device),
            !capabilities(merge, device).is_some_and(|does| does.pulls),
            !reads(merge, device, forge.as_ref()),
            !is_local(merge, device),
            device,
        )
    });
    devices
        .first()
        .copied()
        .ok_or_else(|| CommandError::NotFound {
            what: "A device with this project".to_owned(),
        })
}

/// The device holding your sign-in on `forge`, a connected one first, then
/// this machine. Whatever acts as you on a forge goes there.
pub(crate) fn sign_in_holder(merge: &Merge, forge: Forge) -> Option<DeviceId> {
    let mut holders: Vec<DeviceId> = merge
        .store()
        .entities()
        .filter_map(|entity| match entity {
            Entity::Credential(credential) if signs_in(&credential.kind, forge) => {
                Some(credential.device)
            }
            _ => None,
        })
        .collect();
    holders.sort_by_key(|&device| (!connected(merge, device), !is_local(merge, device), device));
    holders.first().copied()
}

/// Whether a credential is your own sign-in on `forge` that may act as
/// you: on GitLab, one that doesn't only read.
pub(crate) fn signs_in(kind: &CredentialKind, forge: Forge) -> bool {
    match forge {
        Forge::Github => matches!(kind, CredentialKind::GithubUser { .. }),
        Forge::Gitlab => matches!(
            kind,
            CredentialKind::GitlabUser {
                read_only: false,
                ..
            }
        ),
    }
}

/// The device signed in to the GitLab at `host` in a way that may act as
/// you, a connected one first, then this machine. A sign-in that
/// only reads doesn't count, and the refusal says so.
fn gitlab_holder(merge: &Merge, host: &str, needing: Needing) -> Result<DeviceId, CommandError> {
    let does = needing.words(Forge::Gitlab);
    let mut signed: Vec<(DeviceId, bool)> = merge
        .store()
        .entities()
        .filter_map(|entity| match entity {
            Entity::Credential(credential) => match &credential.kind {
                CredentialKind::GitlabUser {
                    host: signed,
                    read_only,
                    ..
                } if signed.eq_ignore_ascii_case(host) => Some((credential.device, *read_only)),
                _ => None,
            },
            _ => None,
        })
        .collect();
    if signed.is_empty() {
        return Err(CommandError::Failed {
            message: format!("Sign in to {host} in Settings to {does} here."),
        });
    }
    signed.retain(|(_, read_only)| !read_only);
    signed
        .sort_by_key(|&(device, _)| (!connected(merge, device), !is_local(merge, device), device));
    signed
        .first()
        .map(|(device, _)| *device)
        .ok_or_else(|| CommandError::Failed {
            message: format!(
                "Your sign-in to {host} only reads. Sign in again without Read only to {does} here."
            ),
        })
}

/// What a device's `maxd` needs to act as you on `forge`.
fn signed_in(forge: Forge) -> Needs {
    match forge {
        Forge::Github => Needs::GithubUser,
        Forge::Gitlab => Needs::Gitlab,
    }
}

/// Whether a link to the device is connected.
fn connected(merge: &Merge, device: DeviceId) -> bool {
    device_links(merge, device).any(|link| matches!(link.state, LinkState::Connected { .. }))
}

/// Whether the device holds a credential of a kind `is` picks.
fn holds(merge: &Merge, device: DeviceId, is: impl Fn(&CredentialKind) -> bool) -> bool {
    merge.store().entities().any(|entity| {
        matches!(entity, Entity::Credential(credential)
            if credential.device == device && is(&credential.kind))
    })
}

#[cfg(test)]
mod tests {
    use maxhq_client::{LinkEvent, LinkSpec};
    use maxhq_protocol::ids::{CredentialId, LinkId};
    use maxhq_protocol::message::Capabilities;
    use maxhq_protocol::model::Credential;
    use maxhq_protocol::pulls::MergeMethod;
    use maxhq_protocol::state::Change;
    use maxhq_protocol::time::Timestamp;

    use super::*;
    use crate::devices::tests::{connect_doing, disconnect, on, two_devices, Call, Fake, Harness};
    use crate::merge::tests::workspace;
    use crate::tests::{block_on, FakeShell};

    /// What a `maxd` with PRs and a GitHub sign-in does.
    fn pulls() -> Capabilities {
        Capabilities {
            pulls: true,
            github_user: true,
            ..Capabilities::default()
        }
    }

    /// Has `link` publish a credential of `kind` on `device`.
    fn credential(h: &Harness, link: &LinkSpec, device: &str, kind: CredentialKind) {
        let value = Entity::Credential(Credential {
            id: CredentialId::derive(device),
            device: DeviceId::derive(device),
            kind,
            stored_at: Timestamp(1),
            problem: None,
        });
        h.report(link.id, LinkEvent::Changed(vec![Change::Upsert { value }]));
    }

    /// Your GitHub sign-in.
    fn user() -> CredentialKind {
        CredentialKind::GithubUser {
            login: "octo".to_owned(),
        }
    }

    /// The app over this machine and devbox, both with project "p" and
    /// both reading PRs, with a GitHub App on devbox, after `setup`.
    fn app(
        setup: impl FnOnce(&Harness, &LinkSpec, &LinkSpec),
    ) -> (App<Fake>, Fake, LinkSpec, LinkSpec) {
        let (h, local, nl) = two_devices();
        connect_doing(&h, &local, "mac", pulls());
        connect_doing(&h, &nl, "nl", pulls());
        let app_kind = CredentialKind::GithubApp {
            app_id: 1,
            slug: None,
            key_sha256: "00".to_owned(),
            repos: vec!["owner/repo".to_owned()],
        };
        credential(&h, &nl, "nl", app_kind);
        setup(&h, &local, &nl);
        let Harness {
            devices,
            view,
            fake,
            ..
        } = h;
        drop(fake.calls());
        (
            App::new(view, devices, FakeShell::default()),
            fake,
            local,
            nl,
        )
    }

    /// Each message sent, with the link it went through.
    fn sent(fake: &Fake) -> Vec<(LinkId, ClientMessage)> {
        fake.calls()
            .into_iter()
            .filter_map(|(link, call)| match call {
                Call::Send(message) => Some((link, message)),
                _ => None,
            })
            .collect()
    }

    /// A squash merge of owner/repo#7 at head "abc".
    fn merge(app: &App<Fake>) -> Result<ActionOutcome, CommandError> {
        let at = PullAt {
            repo: "owner/repo".to_owned(),
            host: None,
            forge: Forge::Github,
        };
        merge_at(app, at)
    }

    /// A squash merge of PR 7 at `at`, at head "abc".
    fn merge_at(app: &App<Fake>, at: PullAt) -> Result<ActionOutcome, CommandError> {
        let action = PullAction::Merge {
            method: MergeMethod::Squash,
        };
        block_on(app.pull_action(at, 7, action, "abc".to_owned()))
    }

    /// group/app on the GitLab at `host`.
    fn on_gitlab(host: &str) -> PullAt {
        PullAt {
            repo: "group/app".to_owned(),
            host: Some(host.to_owned()),
            forge: Forge::Gitlab,
        }
    }

    /// Your sign-in to the GitLab at `host`, read-only or not.
    fn gitlab_user(host: &str, read_only: bool) -> CredentialKind {
        CredentialKind::GitlabUser {
            host: host.to_owned(),
            url: format!("https://{host}"),
            login: "octo".to_owned(),
            method: maxhq_protocol::gitlab::ForgeSignInMethod::Token,
            read_only,
            client_id: None,
            custom_ca: false,
            version: None,
            expires_at: None,
        }
    }

    /// What a `maxd` with PRs, a GitHub sign-in and GitLab does.
    fn gitlab() -> Capabilities {
        Capabilities {
            gitlab: true,
            ..pulls()
        }
    }

    #[test]
    fn this_machine_comes_before_a_device_whose_id_sorts_first() {
        // A remote ID that sorts first, so only the check for this machine
        // keeps its work here.
        let remote = (0..)
            .map(|n| format!("remote-{n}"))
            .find(|name| DeviceId::derive(name) < DeviceId::derive("mac"))
            .unwrap();
        let registry = crate::registry::Registry::in_memory().unwrap();
        let link = registry.add("devbox").unwrap();
        let h = crate::devices::tests::harness(registry, None);
        let local = h.local();
        connect_doing(&h, &local, "mac", pulls());
        connect_doing(&h, &link, &remote, pulls());
        h.report(
            local.id,
            LinkEvent::Changed(vec![Change::Upsert {
                value: on("mac", workspace("here", "p")),
            }]),
        );
        h.report(
            link.id,
            LinkEvent::Changed(vec![Change::Upsert {
                value: on(&remote, workspace("there", "p")),
            }]),
        );
        credential(&h, &link, &remote, user());
        credential(&h, &local, "mac", user());
        let Harness {
            devices,
            view,
            fake,
            ..
        } = h;
        drop(fake.calls());
        let app = App::new(view, devices, FakeShell::default());

        block_on(app.list_pulls(ProjectId::derive("p"), PullListState::Open)).unwrap();
        merge(&app).unwrap();
        let calls = sent(&fake);
        assert_eq!(calls.len(), 2, "{calls:?}");
        assert!(calls.iter().all(|(sent_on, _)| *sent_on == local.id));
    }

    #[test]
    fn a_list_goes_to_the_project_s_device_with_the_app() {
        let (app, fake, _, nl) = app(|_, _, _| {});
        let project = ProjectId::derive("p");
        block_on(app.list_pulls(project, PullListState::Open)).unwrap();
        let calls = sent(&fake);
        let [(link, ClientMessage::ListPulls { project: asked, .. })] = calls.as_slice() else {
            panic!("sent {calls:?}");
        };
        assert_eq!((*link, *asked), (nl.id, project));

        let missing = block_on(app.list_pulls(ProjectId::derive("none"), PullListState::Open));
        assert!(matches!(missing, Err(CommandError::NotFound { .. })));
    }

    #[test]
    fn a_branch_list_goes_where_the_project_s_prs_are_read() {
        let (app, fake, _, nl) = app(|_, _, _| {});
        let project = ProjectId::derive("p");
        block_on(app.list_branches(project)).unwrap();
        let calls = sent(&fake);
        let [(link, ClientMessage::ListBranches { project: asked, .. })] = calls.as_slice() else {
            panic!("sent {calls:?}");
        };
        assert_eq!((*link, *asked), (nl.id, project));

        let missing = block_on(app.list_branches(ProjectId::derive("none")));
        assert!(matches!(missing, Err(CommandError::NotFound { .. })));
    }

    #[test]
    fn a_list_skips_a_device_that_is_offline() {
        let (app, fake, local, _) = app(|h, _, nl| disconnect(h, nl, "nl"));
        block_on(app.list_pulls(ProjectId::derive("p"), PullListState::Closed)).unwrap();
        let calls = sent(&fake);
        let [(link, ClientMessage::ListPulls { .. })] = calls.as_slice() else {
            panic!("sent {calls:?}");
        };
        assert_eq!(*link, local.id);
    }

    #[test]
    fn reads_go_to_the_device_named_and_links_to_the_agent_s() {
        let (app, fake, local, nl) = app(|_, _, _| {});
        let read = app.act_on_pulls(DeviceId::derive("mac"), |key| ClientMessage::PullChecks {
            key,
            repo: "owner/repo".to_owned(),
            host: None,
            number: 7,
        });
        block_on(read).unwrap();
        let link = app.act_on_pull_link(AgentId::derive("b"), |key| ClientMessage::LinkPull {
            key,
            agent: AgentId::derive("b"),
            number: 7,
        });
        block_on(link).unwrap();
        let calls = sent(&fake);
        let [(read, ClientMessage::PullChecks { .. }), (linked, ClientMessage::LinkPull { .. })] =
            calls.as_slice()
        else {
            panic!("sent {calls:?}");
        };
        assert_eq!((*read, *linked), (local.id, nl.id));

        let gone = app.act_on_pull_link(AgentId::derive("none"), |key| ClientMessage::UnlinkPull {
            key,
            agent: AgentId::derive("none"),
            repo: "owner/repo".to_owned(),
            host: None,
            number: 7,
        });
        assert!(matches!(block_on(gone), Err(CommandError::NotFound { .. })));
    }

    #[test]
    fn a_merge_goes_to_the_sign_in_s_holder() {
        let (unsigned, fake, _, _) = app(|_, _, _| {});
        assert_eq!(
            merge(&unsigned).unwrap_err().to_string(),
            "Sign in to GitHub in Settings to merge and approve here."
        );
        assert!(sent(&fake).is_empty());

        let (app, fake, local, _) = app(|h, local, _| credential(h, local, "mac", user()));
        fake.record()
            .acts
            .push_back(ActionOutcome::PullMerged { queued: false });
        assert_eq!(merge(&app), Ok(ActionOutcome::PullMerged { queued: false }));
        let calls = sent(&fake);
        let [(link, ClientMessage::PullAction { expect_sha, .. })] = calls.as_slice() else {
            panic!("sent {calls:?}");
        };
        assert_eq!((*link, expect_sha.as_str()), (local.id, "abc"));
    }

    /// Has `link` publish the project of the remote `repo`, and that agent
    /// "b" works in a checkout of it.
    fn project(h: &Harness, link: &LinkSpec, repo: &str) {
        let device = DeviceId::derive("nl");
        let named = maxhq_core::names::project(device, "", Some(repo));
        let Entity::Workspace(mut checkout) = on("nl", workspace("w-nl", "p")) else {
            unreachable!("it's a workspace");
        };
        checkout.project = Some(named.id);
        let project = maxhq_protocol::model::Project {
            id: named.id,
            name: named.name,
            repo: Some(repo.to_owned()),
            default_vendor: None,
            default_account: None,
            default_workspace: None,
            forge: None,
            web_url: None,
        };
        let changes = [Entity::Project(project), Entity::Workspace(checkout)];
        let changes = changes.map(|value| Change::Upsert { value });
        h.report(link.id, LinkEvent::Changed(changes.into()));
    }

    /// Opens fix/login into main for agent "b", which runs on devbox.
    fn open(app: &App<Fake>) -> Result<Option<OpenedPull>, CommandError> {
        let pull = NewPull {
            head: "fix/login".to_owned(),
            base: "main".to_owned(),
            title: "Fix the login".to_owned(),
            body: "Why.".to_owned(),
            draft: false,
        };
        block_on(app.open_pull(AgentId::derive("b"), pull))
    }

    /// The holder's answer for owner/repo#7.
    fn pull_opened(existing: bool) -> ActionOutcome {
        ActionOutcome::PullOpened {
            pull: seven(),
            url: "https://github.com/owner/repo/pull/7".to_owned(),
            existing,
        }
    }

    fn seven() -> PullKey {
        maxhq_core::pulls::key("owner/repo", 7)
    }

    fn opened(existing: bool, link_problem: Option<&str>) -> OpenedPull {
        OpenedPull {
            pull: seven(),
            url: "https://github.com/owner/repo/pull/7".to_owned(),
            existing,
            link_problem: link_problem.map(str::to_owned),
        }
    }

    /// The app with your GitHub sign-in on this machine and agent "b" on
    /// devbox, in owner/repo.
    fn signed_in_here(
        setup: impl FnOnce(&Harness, &LinkSpec, &LinkSpec),
    ) -> (App<Fake>, Fake, LinkSpec, LinkSpec) {
        app(|h, local, nl| {
            credential(h, local, "mac", user());
            project(h, nl, "git@github.com:Owner/Repo.git");
            setup(h, local, nl);
        })
    }

    #[test]
    fn a_pr_opens_where_you_signed_in_and_links_where_the_agent_runs() {
        let (app, fake, local, nl) = signed_in_here(|_, _, _| {});
        for existing in [false, true] {
            fake.record().acts = [pull_opened(existing), ActionOutcome::Done].into();
            assert_eq!(open(&app), Ok(Some(opened(existing, None))));
            let calls = sent(&fake);
            let [(
                opened_on,
                ClientMessage::OpenPull {
                    repo, host, pull, ..
                },
            ), (
                linked_on,
                ClientMessage::LinkPull {
                    agent, number: 7, ..
                },
            )] = calls.as_slice()
            else {
                panic!("sent {calls:?}");
            };
            assert_eq!((*opened_on, *linked_on), (local.id, nl.id));
            assert_eq!((repo.as_str(), host), ("Owner/Repo", &None));
            assert_eq!(pull.head, "fix/login");
            assert_eq!(*agent, AgentId::derive("b"));
        }
    }

    #[test]
    fn a_pr_that_opened_and_didnt_link_is_still_opened() {
        let (app, fake, _, _) = signed_in_here(|_, _, _| {});
        let refused = ActionOutcome::Refused {
            reason: "No link today.".to_owned(),
        };
        fake.record().acts = [pull_opened(false), refused].into();
        assert_eq!(open(&app), Ok(Some(opened(false, Some("No link today.")))));

        let (app, fake, _, _) = signed_in_here(|h, _, nl| disconnect(h, nl, "nl"));
        fake.record().acts = [pull_opened(false)].into();
        let answer = open(&app).unwrap().unwrap();
        assert_eq!(answer.pull, seven());
        let problem = answer.link_problem.unwrap();
        assert!(problem.ends_with("isn't connected"), "{problem}");
    }

    #[test]
    fn a_pr_that_didnt_open_fails_in_words_and_links_nothing() {
        let (app, fake, _, _) = signed_in_here(|_, _, _| {});
        let refused = ActionOutcome::Refused {
            reason: "The branch isn't there.".to_owned(),
        };
        fake.record().acts = [refused].into();
        let err = open(&app).unwrap_err().to_string();
        assert_eq!(err, "The branch isn't there.");
        assert_eq!(sent(&fake).len(), 1);

        // A maxd from before this is asked nothing it can't read.
        let (app, fake, _, _) = signed_in_here(|h, local, _| {
            h.fake.record().oldest.insert(local.id);
        });
        assert_eq!(open(&app), Ok(None));
        assert_eq!(sent(&fake).len(), 1);
    }

    #[test]
    fn a_pr_needs_a_repository_and_your_sign_in() {
        let why = |app: &App<Fake>| open(app).unwrap_err().to_string();
        let (app_only, fake, _, _) =
            app(|h, _, nl| project(h, nl, "git@github.com:owner/repo.git"));
        assert_eq!(
            why(&app_only),
            "Sign in to GitHub in Settings to open pull requests here."
        );
        let (elsewhere, other, _, _) =
            signed_in_here(|h, _, nl| project(h, nl, "https://example.test/owner/repo"));
        assert_eq!(why(&elsewhere), NO_REPO);
        assert!(sent(&fake).is_empty() && sent(&other).is_empty());

        let gone = app_only.open_pull(
            AgentId::derive("none"),
            NewPull {
                head: "fix".to_owned(),
                base: "main".to_owned(),
                title: "Fix".to_owned(),
                body: String::new(),
                draft: false,
            },
        );
        assert!(matches!(block_on(gone), Err(CommandError::NotFound { .. })));
    }

    #[test]
    fn an_mr_opens_on_a_gitlab_of_your_own() {
        let host = "gitlab.open-mr.example.test";
        let own = |read_only: bool| {
            app(move |h, local, nl| {
                connect_doing(h, local, "mac", gitlab());
                connect_doing(h, nl, "nl", gitlab());
                let CredentialKind::GitlabUser {
                    host,
                    login,
                    method,
                    ..
                } = gitlab_user(host, read_only)
                else {
                    unreachable!("it's a GitLab sign-in");
                };
                let kind = CredentialKind::GitlabUser {
                    url: format!("https://{host}/gitlab"),
                    host: host.clone(),
                    login,
                    method,
                    read_only,
                    client_id: None,
                    custom_ca: false,
                    version: None,
                    expires_at: None,
                };
                credential(h, local, "mac", kind);
                project(h, nl, &format!("https://{host}/gitlab/group/app.git"));
            })
        };
        let (reader, fake, _, _) = own(true);
        assert_eq!(
            open(&reader).unwrap_err().to_string(),
            format!("Your sign-in to {host} only reads. Sign in again without Read only to open merge requests here.")
        );
        assert!(sent(&fake).is_empty());

        let (app, fake, local, _) = own(false);
        fake.record().acts = [pull_opened(false), ActionOutcome::Done].into();
        open(&app).unwrap();
        let calls = sent(&fake);
        let Some((link, ClientMessage::OpenPull { repo, host: at, .. })) = calls.first() else {
            panic!("sent {calls:?}");
        };
        assert_eq!(*link, local.id);
        assert_eq!((repo.as_str(), at.as_deref()), ("group/app", Some(host)));
    }

    #[test]
    fn an_old_maxd_is_refused_in_words() {
        let (app, fake, _, _) = app(|h, local, _| {
            connect_doing(h, local, "mac", Capabilities::default());
            credential(h, local, "mac", user());
        });
        // The local device's name differs by platform.
        let refused = merge(&app).unwrap_err().to_string();
        assert!(
            refused.ends_with("'s maxd is too old to hold your GitHub sign-in. Update it first")
        );
        let begin = app.act_on_github_sign_in(DeviceId::derive("mac"), |key| {
            ClientMessage::BeginGithubSignIn {
                key,
                client_id: None,
            }
        });
        assert!(block_on(begin).is_err());
        let due = app.act_on_pulls(DeviceId::derive("mac"), |key| ClientMessage::PullsDue {
            key,
            repo: "owner/repo".to_owned(),
            host: None,
        });
        let refused = block_on(due).unwrap_err().to_string();
        assert!(refused.ends_with("'s maxd is too old to read pull requests. Update it first"));
        assert!(sent(&fake).is_empty());
    }

    #[test]
    fn a_gitlab_merge_goes_to_a_device_signed_in_to_its_host_not_just_to_read() {
        let host = "gitlab.example.test";
        let (unsigned, fake, _, _) = app(|h, local, _| credential(h, local, "mac", user()));
        assert_eq!(
            merge_at(&unsigned, on_gitlab(host))
                .unwrap_err()
                .to_string(),
            format!("Sign in to {host} in Settings to merge and approve here.")
        );
        assert!(sent(&fake).is_empty());

        let (reader, fake, _, _) = app(|h, local, nl| {
            connect_doing(h, local, "mac", gitlab());
            credential(h, local, "mac", gitlab_user(host, true));
            connect_doing(h, nl, "nl", gitlab());
        });
        let refused = merge_at(&reader, on_gitlab(host)).unwrap_err().to_string();
        assert!(refused.contains("only reads"), "{refused}");
        assert!(sent(&fake).is_empty());

        let (app, fake, local, nl) = app(|h, local, nl| {
            connect_doing(h, local, "mac", gitlab());
            connect_doing(h, nl, "nl", gitlab());
            credential(h, local, "mac", gitlab_user(host, true));
            let value = Entity::Credential(Credential {
                id: CredentialId::derive("nl-gitlab"),
                device: DeviceId::derive("nl"),
                kind: gitlab_user(host, false),
                stored_at: Timestamp(1),
                problem: None,
            });
            h.report(nl.id, LinkEvent::Changed(vec![Change::Upsert { value }]));
        });
        fake.record()
            .acts
            .push_back(ActionOutcome::PullMerged { queued: false });
        merge_at(&app, on_gitlab(host)).unwrap();
        let calls = sent(&fake);
        let [(
            link,
            ClientMessage::PullAction {
                host: sent_host, ..
            },
        )] = calls.as_slice()
        else {
            panic!("sent {calls:?}");
        };
        assert_eq!(*link, nl.id);
        assert_ne!(*link, local.id);
        assert_eq!(sent_host.as_deref(), Some(host));
    }

    #[test]
    fn a_gitlab_read_goes_only_to_a_maxd_that_reads_gitlab() {
        let (app, fake, _, _) = app(|_, _, _| {});
        let read = app.act_on_pulls(DeviceId::derive("mac"), |key| ClientMessage::GetPull {
            key,
            repo: "group/app".to_owned(),
            host: Some("gitlab.com".to_owned()),
            number: 7,
        });
        let refused = block_on(read).unwrap_err().to_string();
        assert!(refused.ends_with("'s maxd is too old to read GitLab. Update it first"));
        let begin = app.act_on_forge_sign_in(DeviceId::derive("mac"), |key| {
            ClientMessage::BeginForgeSignIn {
                key,
                forge: Forge::Gitlab,
                host: "gitlab.com".to_owned(),
                setup: maxhq_protocol::gitlab::ForgeHostSetup::default(),
            }
        });
        assert!(block_on(begin).is_err());
        assert!(sent(&fake).is_empty());
    }
}
