// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What the app tracks: projects, the workspaces they're checked out in, the
//! agents working there, and the devices and accounts behind them.
//!
//! ```text
//! Project      one repository, wherever it's checked out
//!   Workspace  a folder on a device, or a container on a device
//!     Agent    a CLI session in one workspace
//!       Agent  a sub-agent, whose parent is the agent above
//! Account      a vendor login on a device
//! Device       a machine that runs maxd
//! ```
//!
//! Container workspaces add what it takes to run them: their state, the
//! ports their agents listen on, the forwards that reach those ports, each
//! project's settings on a device, and the logins and keys a device holds.

use schemars::JsonSchema;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use specta::Type;

use crate::acp::AcpFeatures;
use crate::agents::AgentOrigin;
use crate::clis::{AgentCli, CliUpdates};
use crate::ids::{
    AccountId, AgentId, AttentionId, BootId, ClientId, CredentialId, DeviceId, ForwardId,
    ModelServerId, PortId, ProjectId, SessionId, WorkspaceId,
};
use crate::leases::TestHostSettings;
use crate::local_models::{LocalModelSettings, LocalRun};
use crate::netaccess::NetworkAccessSettings;
use crate::notify::{AgentNotify, NotifyLevel, NotifySettings};
use crate::pulls::{PullKey, PullLink};
use crate::routing::{RouteStep, RoutingSettings};
use crate::time::Timestamp;

/// The company behind an agent CLI.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Vendor {
    /// Anthropic's Claude Code.
    Claude,
    /// OpenAI's Codex CLI.
    Codex,
    /// Cursor's CLI, driven over the Agent Client Protocol.
    Cursor,
    /// Any other agent that speaks the Agent Client Protocol, run as a
    /// local command. Its account says which one.
    Acp,
}

impl Vendor {
    /// What the UI and messages call the vendor's agents.
    pub fn name(self) -> &'static str {
        match self {
            Vendor::Claude => "Claude",
            Vendor::Codex => "Codex",
            Vendor::Cursor => "Cursor",
            Vendor::Acp => "ACP",
        }
    }
}

/// A machine that runs `maxd`, as `maxd` describes itself.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Device {
    /// Assigned when `maxd` is installed, and kept across restarts.
    pub id: DeviceId,
    /// The host name, unless you renamed the device.
    pub name: String,
    /// The operating system, as Rust's `std::env::consts::OS` names it.
    pub os: String,
    /// Changes on every restart.
    pub boot_id: BootId,
    /// The `maxd` version running there.
    pub maxd_version: String,
    /// Set while the device winds down for a restart, per A-11. A client
    /// that loses the device before this keeps retrying every 2 seconds.
    pub winding_down_until: Option<Timestamp>,
    /// What Incus offers for container workspaces. Unset on a device
    /// without Incus.
    pub workspace_host: Option<WorkspaceHost>,
    /// The first 16 hex characters of the sha256 of the running `maxd`. A
    /// `maxd` from before builds leaves this out.
    #[serde(default)]
    pub build: Option<String>,
    /// The Rust target `maxd` was built for, such as
    /// `x86_64-unknown-linux-musl`. A `maxd` from before builds leaves this
    /// out.
    #[serde(default)]
    pub target: Option<String>,
    /// The WSL distros on a Windows device, each of which can be set up as
    /// a device of its own. Unset on a device without WSL, and from a
    /// `maxd` older than [`crate::message::WSL_SINCE`], which reads as
    /// none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wsl: Option<Vec<WslDistro>>,
    /// How short of memory the device is and what its agents use. Unset
    /// until `maxd` first measured, and from a `maxd` older than
    /// [`crate::message::AGENT_LIMITS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<crate::limits::DeviceLimits>,
    /// The agents the device's last restart cut off, once `maxd` brought
    /// them back. Unset when it cut none off, and from a `maxd` older than
    /// [`crate::message::RESTARTS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restart: Option<DeviceRestart>,
    /// How `maxd` starts on a Mac and what that needs. Unset on other
    /// systems, when no service runs `maxd`, and from a `maxd` older than
    /// [`crate::message::MAC_SERVICE_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mac_service: Option<MacService>,
    /// The disks that run short of room, of the one with MaxHQ's data and
    /// those the device's agents work on. Empty while they all have some,
    /// and from a `maxd` older than [`crate::message::LOW_DISKS_SINCE`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub low_disks: Vec<crate::disks::LowDisk>,
}

/// The service that runs `maxd` on a Mac.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MacService {
    /// When it starts.
    pub starts: MacStart,
    /// Whether it's the `maxd` of the MaxHQ app there, which starts and
    /// updates it. A Mac set up over SSH, with no app, has its own.
    pub desktop: bool,
    /// Whether FileVault is on, once `maxd` has asked. Then nothing starts
    /// after a restart until someone unlocks the disk.
    pub filevault: Option<bool>,
    /// The macOS version's first number, such as 26, which says what can
    /// unlock the disk.
    pub macos: Option<u32>,
}

/// When `maxd` starts on a Mac.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MacStart {
    /// After you log in at the Mac's screen, as a LaunchAgent.
    Login,
    /// When the Mac starts, before anyone logs in, as a LaunchDaemon that
    /// runs as you.
    Boot,
}

/// The agents a restart of the device cut off: the ones that were working,
/// or waiting on you, when it went down. One notification names them all,
/// so a restart doesn't alert once for each agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DeviceRestart {
    /// The boot `maxd` brought them back in.
    pub boot_id: BootId,
    /// When it brought them back.
    pub at: Timestamp,
    /// Those that carry on by themselves, at once or when their usage limit
    /// resets.
    pub resumed: Vec<AgentId>,
    /// Those that wait for you: paused, or unable to start again.
    pub stopped: Vec<AgentId>,
}

/// A Linux distro WSL runs on a Windows device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WslDistro {
    /// Its name, as `wsl.exe -d` takes it, such as `Ubuntu`.
    pub name: String,
    /// Whether `wsl.exe` starts it when you name none.
    pub default: bool,
    /// The WSL version it runs under, 1 or 2, when `wsl.exe` said.
    pub version: Option<u8>,
}

/// The networks and storage pools a device's Incus offers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkspaceHost {
    /// Network names, such as "agentbr0".
    pub networks: Vec<String>,
    /// Storage pool names, such as "agents".
    pub pools: Vec<String>,
}

/// A repository, wherever it's checked out.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Project {
    /// Stable across renames and new checkouts.
    pub id: ProjectId,
    /// Shown in the sidebar.
    pub name: String,
    /// The clone URL of the main remote, if there is one.
    pub repo: Option<String>,
    /// Vendor for new agents started without one.
    pub default_vendor: Option<Vendor>,
    /// Account for new agents started without one.
    pub default_account: Option<AccountId>,
    /// Workspace for new agents started without one.
    pub default_workspace: Option<WorkspaceId>,
    /// The forge its main remote is on, as the device that publishes it
    /// knows it: none for a host it doesn't read, such as a GitLab of your
    /// own no one signed in to there. A `maxd` from before
    /// [`crate::message::GITLAB_SINCE`] leaves it out, and a client reads
    /// the forge from `repo`. One this build can't read reads as none.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_none"
    )]
    #[specta(type = Option<crate::forge::Forge>)]
    pub forge: Option<crate::forge::Forge>,
    /// Its page on its forge, which on a GitLab installed under a path
    /// carries that path. Left out where `forge` is, and by a `maxd` from
    /// before [`crate::message::GITLAB_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub web_url: Option<String>,
}

/// A checkout of a project on one device.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Workspace {
    /// Stable for the life of the checkout.
    pub id: WorkspaceId,
    /// The project this is a checkout of. Unset until you assign one.
    pub project: Option<ProjectId>,
    /// The device that holds the checkout.
    pub device: DeviceId,
    /// Where the checkout lives on that device.
    pub location: WorkspaceLocation,
    /// Set only for workspaces MaxHQ made and runs.
    #[serde(default)]
    pub managed: Option<ManagedWorkspace>,
    /// How a clone into this folder is going, for a folder MaxHQ clones.
    /// None once the clone is done. A `maxd` from before it leaves this
    /// out.
    #[serde(default)]
    pub clone: Option<CloneProgress>,
    /// The main folder of the checkout this folder is part of: the main
    /// checkout of a linked git worktree, or the top of the checkout a
    /// folder is in. None for a main folder itself, for a folder outside any
    /// checkout and for a container, and from a `maxd` before
    /// [`crate::message::OWN_PROJECTS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub main: Option<MainFolder>,
}

/// The main folder of the checkout a [`Workspace`] is part of.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MainFolder {
    /// Its absolute path on the device.
    pub path: String,
    /// Whether the workspace is in a linked git worktree of it, not in the
    /// main folder itself.
    pub worktree: bool,
}

/// How a clone into a folder workspace is going.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CloneProgress {
    /// Where the clone is.
    pub state: CloneState,
}

/// Where a clone into a folder workspace is. A client from before
/// [`crate::message::US_SPELLING_SINCE`] reads [`CloneState::Canceled`] as
/// `cancelled`, and a `maxd` from before sends it so, so it's serialized
/// and read by hand.
#[derive(Clone, Debug, PartialEq, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum CloneState {
    /// git is cloning. Agents can't start in the folder yet.
    Cloning {
        /// What git is doing.
        stage: CloneStage,
        /// How far along that stage is, 0 to 100, when git says.
        percent: Option<u8>,
        /// Whether git has said nothing for 20 s.
        stalled: bool,
    },
    /// The clone failed. Retry it or remove it.
    Failed {
        /// What git said, with credentials taken out of URLs.
        reason: String,
        /// What that means, for what to do about it, when `maxd` can tell.
        /// One from before [`crate::message::CLONE_URL_SINCE`] leaves it out.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        why: Option<CloneProblem>,
    },
    /// You stopped the clone, and its partial folder is gone.
    Canceled,
}

/// What kept git from cloning a repository.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneProblem {
    /// The server asked for a sign-in, and none on the device will do. Most
    /// ask for one before they say that a repository isn't there.
    SignIn,
    /// The server has no such repository, at least not for this device.
    NotFound,
    /// SSH doesn't trust the server: it never connected there, or its key
    /// changed.
    HostKey,
    /// The device didn't get to the server, or lost it.
    Network,
    /// The disk is full.
    Space,
    /// One this build doesn't know.
    #[default]
    Unknown,
}

impl Serialize for CloneState {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        /// The derived shape, with the old spelling beside the new one.
        #[derive(Serialize)]
        #[serde(tag = "state", rename_all = "snake_case")]
        enum Wire<'a> {
            Cloning {
                stage: &'a CloneStage,
                percent: &'a Option<u8>,
                stalled: &'a bool,
            },
            Failed {
                reason: &'a str,
                #[serde(skip_serializing_if = "Option::is_none")]
                why: Option<CloneProblem>,
            },
            Canceled,
            #[serde(rename = "cancelled")]
            OldCanceled,
        }

        match self {
            Self::Cloning {
                stage,
                percent,
                stalled,
            } => Wire::Cloning {
                stage,
                percent,
                stalled,
            },
            Self::Failed { reason, why } => Wire::Failed { reason, why: *why },
            Self::Canceled if crate::spelling::old() => Wire::OldCanceled,
            Self::Canceled => Wire::Canceled,
        }
        .serialize(serializer)
    }
}

impl<'de> Deserialize<'de> for CloneState {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        /// The derived shape, reading the old spelling too. The alias stays
        /// out of [`CloneState`], which would put it in the bindings.
        #[derive(Deserialize)]
        #[serde(tag = "state", rename_all = "snake_case")]
        enum Wire {
            Cloning {
                stage: CloneStage,
                percent: Option<u8>,
                stalled: bool,
            },
            Failed {
                reason: String,
                #[serde(default, deserialize_with = "crate::tolerant::or_default")]
                why: Option<CloneProblem>,
            },
            #[serde(alias = "cancelled")]
            Canceled,
        }

        Ok(match Wire::deserialize(deserializer)? {
            Wire::Cloning {
                stage,
                percent,
                stalled,
            } => Self::Cloning {
                stage,
                percent,
                stalled,
            },
            Wire::Failed { reason, why } => Self::Failed { reason, why },
            Wire::Canceled => Self::Canceled,
        })
    }
}

/// What `git clone` is doing, as its progress lines say.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum CloneStage {
    /// Reaching the remote, before git reports anything.
    Connecting,
    /// The remote is counting and compressing objects.
    Counting,
    /// Receiving objects.
    Receiving,
    /// Resolving deltas.
    Resolving,
    /// Checking out files.
    Checkout,
}

/// A container workspace that MaxHQ made, and how it's doing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ManagedWorkspace {
    /// What the container is doing.
    pub state: WorkspaceState,
    /// Whether it starts when its device does, per A-11.
    pub start_at_boot: bool,
    /// Whether `maxd guest` inside it answers.
    pub guest: GuestState,
    /// The last check that the container can't reach what W-7 blocks.
    pub egress: EgressCheck,
    /// The recipe version the container last finished.
    pub recipe: u32,
    /// When it was created.
    pub created_at: Timestamp,
    /// The public half of its guest's SSH host key, as an OpenSSH
    /// `ssh-ed25519` line, once the guest has reported it. It changes
    /// only when the container is made again.
    #[serde(default)]
    pub ssh_host_key: Option<String>,
    /// The work in its checkouts that isn't safe anywhere else yet, as its
    /// guest last said. None until a guest reports it.
    #[serde(default)]
    pub unsaved: Option<UnsavedSummary>,
    /// The memory it's held to before the host reclaims it, in bytes, when
    /// the host spec sets one.
    #[serde(default)]
    #[specta(type = Option<specta_typescript::Number>)]
    pub memory_soft: Option<u64>,
}

/// A container workspace's unsaved work, summed over its checkouts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UnsavedSummary {
    /// Files changed and not committed.
    pub changed: u32,
    /// Commits not on any remote.
    pub commits: u32,
    /// Checkouts whose branch has no upstream.
    pub no_upstream: u32,
    /// When the guest read it.
    pub read_at: Timestamp,
}

/// What a container workspace is doing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WorkspaceState {
    /// Being made, one step at a time.
    Creating {
        /// The step running now, for a person to read.
        step: String,
        /// Steps finished so far.
        done: u32,
        /// Steps in all.
        of: u32,
    },
    /// Starting up.
    Starting,
    /// Running, so agents can start in it.
    Running,
    /// Shutting down.
    Stopping,
    /// Stopped, with its files kept.
    Stopped,
    /// Being deleted.
    Deleting,
    /// A-11. The container's storage pool isn't available. Shown purple.
    StorageLocked,
    /// Something went wrong that needs you.
    Failed {
        /// What went wrong, for a person to read.
        reason: String,
    },
}

/// Whether `maxd guest` in a container answers its host.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum GuestState {
    /// The link to the guest is up.
    Connected {
        /// The guest's `maxd` version.
        version: String,
    },
    /// The host is putting its own `maxd` in the container.
    Installing,
    /// The link is down.
    Down {
        /// Why, such as "container stopped".
        reason: String,
        /// When the host noticed.
        since: Timestamp,
    },
}

/// What came of the probe that tries what a container mustn't reach.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum EgressCheck {
    /// The probe hasn't run yet.
    NotRun,
    /// Nothing W-7 blocks answered.
    Passed {
        /// When the probe ran.
        at: Timestamp,
    },
    /// Something W-7 blocks answered. Agents won't start until a check passes.
    Failed {
        /// When the probe ran.
        at: Timestamp,
        /// Each target that answered, such as "192.168.1.1:443".
        reached: Vec<String>,
    },
}

/// What a new container workspace should be.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct WorkspaceSpec {
    /// The project to check out in it.
    pub project: ProjectId,
    /// The device whose Incus runs it.
    pub device: DeviceId,
    /// The container's name after `mhq-`. The project's name when unset.
    pub name: Option<String>,
    /// Whether it starts when its device does, per A-11.
    pub start_at_boot: bool,
}

/// One project's settings on one device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ProjectSettings {
    /// The project these settings are for.
    pub project: ProjectId,
    /// The device that keeps them.
    pub device: DeviceId,
    /// A-11. On unless you turn it off.
    pub resume_on_restart: bool,
    /// N-6. Ports never offered, on top of the fixed ignore list.
    pub ignored_ports: Vec<u16>,
    /// The commit author for agents in this project's containers.
    pub git_author: Option<GitAuthor>,
    /// U-8. Days an agent in this project sits idle before auto-settle
    /// settles it, from 1 to 90, or 0 for never. Unset uses the device's.
    #[serde(default)]
    pub auto_settle_days: Option<u16>,
    /// Whether an agent settles when its linked PR merges. On unless you
    /// turn it off; a `maxd` from before PRs leaves it out.
    #[serde(default = "yes")]
    pub settle_on_merge: bool,
    /// Whether Claude agents MaxHQ starts here can get the variables a
    /// workflow's descriptor names, once you allow them. On unless you turn
    /// it off; a `maxd` from before workflows leaves it out.
    #[serde(default = "yes")]
    pub workflow_env: bool,
    /// W-8. Each of this project's containers' soft memory limit, in
    /// bytes. Unset uses the host spec's.
    #[serde(default)]
    #[specta(type = Option<specta_typescript::Number>)]
    pub memory_soft: Option<u64>,
    /// The workflow variables you allowed agents here to get, kept from a
    /// card's Remember box. Only `maxd` sets it, and it ignores what a
    /// client sends; turning `workflow_env` off forgets it. An older peer
    /// leaving it out reads as none allowed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub workflow_env_allowed: Option<AllowedWorkflowEnv>,
    /// What this project's new worktrees get: the ignored files that come
    /// along and the command that sets them up. Only
    /// [`crate::message::ClientMessage::SetProjectWorktrees`] changes it;
    /// `maxd` ignores what a client sends here, so one from before
    /// [`crate::message::WORKTREES_SINCE`] can't wipe it. Left out, it reads
    /// as the defaults.
    #[serde(
        default,
        skip_serializing_if = "crate::worktrees::ProjectWorktrees::is_default"
    )]
    #[specta(optional)]
    pub worktrees: crate::worktrees::ProjectWorktrees,
    /// Whether the device saves the files of this project's checkouts around
    /// its agents' turns however many there are, rather than only up to
    /// [`crate::saves::SavedFilesSettings::max_files`]. Only
    /// [`crate::message::ClientMessage::SetProjectSaving`] changes it, and
    /// `maxd` ignores what a client sends here. Left out, it reads as off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub save_large: bool,
    /// The commands you saved for this project, in the order you gave them,
    /// which clients show as buttons. Only
    /// [`crate::message::ClientMessage::SetProjectCommands`] changes them,
    /// and `maxd` ignores what a client sends here. Left out, it reads as
    /// none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub commands: Vec<crate::project_commands::ProjectCommand>,
    /// Which notifications of this project's agents reach you, or none for
    /// the device's setting. Only
    /// [`crate::message::ClientMessage::SetProjectNotify`] changes it, and
    /// `maxd` ignores what a client sends here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub notify: Option<NotifyLevel>,
    /// The priority list this project's agents go by, empty for no list, or
    /// none for the device's. Only
    /// [`crate::message::ClientMessage::SetProjectRouting`] changes it, and
    /// `maxd` ignores what a client sends here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub routing: Option<Vec<RouteStep>>,
}

/// The workflow variables you allowed for a project's agents on a device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AllowedWorkflowEnv {
    /// Each variable, by name. A change to any asks again.
    pub vars: Vec<AllowedWorkflowVar>,
    /// When you allowed them.
    pub at: Timestamp,
}

/// One workflow variable you allowed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AllowedWorkflowVar {
    /// Its name.
    pub name: String,
    /// The SHA-256 of its value, in hex, so the value itself stays in the
    /// workflow's files.
    pub digest: String,
}

/// The projects you hid from the sidebar, as one device's `maxd` keeps
/// them, with the ones that are yours there. Clients hide a project on the
/// Mac's `maxd` and treat a project any device lists as hidden, on every
/// device it's on. It still shows while one of its agents needs something.
/// A project any device lists as yours is yours on every device too.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct HiddenProjects {
    /// The device that keeps the list.
    pub device: DeviceId,
    /// The hidden projects.
    pub projects: Vec<ProjectId>,
    /// The projects that are yours, which the sidebar lists. The other ones
    /// an agent ran in gather under Other places. None when the device lists
    /// every project: its [`DeviceSettings::every_project`] is on, or its
    /// `maxd` is from before [`crate::message::OWN_PROJECTS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own: Option<Vec<OwnProject>>,
}

/// A project of yours, and who made it one.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct OwnProject {
    /// The project.
    pub project: ProjectId,
    /// The agent, task or access key that added it for you, or none when
    /// you did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub by: Option<crate::agents::Actor>,
    /// When it was added.
    pub at: Timestamp,
}

/// A shell command an agent may run without asking, which you saved by
/// answering "Always allow". The `maxd` that runs the agent answers the
/// agent's own prompt for it in every mode but Plan.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct CommandRule {
    /// The command's words, quoted the way a shell reads them back.
    pub command: String,
    /// True when only this exact command passes, as with one that
    /// deletes, moves or reaches the network. False when it's a command
    /// and its subcommand, such as `git show`, and any arguments pass.
    pub exact: bool,
}

/// A kind of file that decides what runs later, outside the agent: on
/// your next commit, in CI, from your editor or when packages install.
/// Where `maxd` decides an edit for an agent in Accept edits or Auto, a
/// change to one asks first. Since protocol 57.
#[derive(
    Clone,
    Copy,
    Debug,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
    Type,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum EditKind {
    /// Git hook managers, such as `.husky/` or `lefthook.yml`.
    GitHooks,
    /// CI pipelines, such as `.github/workflows/`.
    CiWorkflows,
    /// Editor tasks and launch settings, such as `.vscode/tasks.json`.
    EditorTasks,
    /// Package manager hooks, such as `.pnpmfile.cjs`.
    PackageHooks,
    /// `.gitmodules` and `.gitattributes`.
    GitSettings,
    /// Dev container settings, such as `.devcontainer/`.
    DevContainer,
}

impl EditKind {
    /// Every kind, in the order a list shows them.
    pub const ALL: [Self; 6] = [
        Self::GitHooks,
        Self::CiWorkflows,
        Self::EditorTasks,
        Self::PackageHooks,
        Self::GitSettings,
        Self::DevContainer,
    ];

    /// Its name on the wire, such as `git_hooks`.
    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::GitHooks => "git_hooks",
            Self::CiWorkflows => "ci_workflows",
            Self::EditorTasks => "editor_tasks",
            Self::PackageHooks => "package_hooks",
            Self::GitSettings => "git_settings",
            Self::DevContainer => "dev_container",
        }
    }

    /// The kind a wire name names, if this build knows it.
    #[must_use]
    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.name() == name)
    }
}

/// The commands agents may run without asking in one project, as the
/// device that runs those agents keeps them, and the kinds of file they
/// may change without asking. A device publishes no list for a project
/// with neither.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct CommandRules {
    /// The project.
    pub project: ProjectId,
    /// The device that keeps the rules.
    pub device: DeviceId,
    /// The rules, in the order they were saved.
    pub rules: Vec<CommandRule>,
    /// The kinds of file agents in Accept edits or Auto may change without
    /// asking, which you remembered from a card, in [`EditKind::ALL`]'s
    /// order. One this build can't read is left out. An older peer leaving
    /// it out keeps none. Since protocol 57.
    #[serde(default, deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<EditKind>)]
    pub edits: Vec<EditKind>,
}

/// The name and email that commits carry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct GitAuthor {
    /// Git's `user.name`.
    pub name: String,
    /// Git's `user.email`.
    pub email: String,
}

/// A port a process in a workspace listens on, per N-6.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ListeningPort {
    /// Stable while the port stays open.
    pub id: PortId,
    /// The workspace the process runs in.
    pub workspace: WorkspaceId,
    /// The agent whose process tree holds the socket.
    pub agent: Option<AgentId>,
    /// The port number.
    pub port: u16,
    /// The address the socket is bound to.
    pub bind: BindAddress,
    /// The process that holds the socket, when it could be found.
    pub process: Option<PortProcess>,
    /// A URL the agent printed for the port, such as a dev server's.
    pub url_hint: Option<String>,
    /// When the port was first seen open.
    pub first_seen: Timestamp,
    /// When the port was first seen gone. It stays listed for a while after.
    pub gone_since: Option<Timestamp>,
}

/// The address a listening socket is bound to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum BindAddress {
    /// 127.0.0.1 or ::1, so only the machine itself reaches it.
    Loopback,
    /// 0.0.0.0 or ::, so every interface reaches it.
    Any,
    /// One other address.
    Address {
        /// The address, such as "10.0.3.15".
        ip: String,
    },
}

/// The process that holds a listening socket.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PortProcess {
    /// Its process ID, as its container sees it for a container workspace.
    pub pid: u32,
    /// Its short name, such as "node".
    pub name: String,
    /// Its command line.
    pub command: String,
}

/// A client's local port that carries connections to a [`ListeningPort`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Forward {
    /// Stable while the forward is open.
    pub id: ForwardId,
    /// The port it reaches.
    pub port: PortId,
    /// The client that opened it and listens on `local_port`.
    pub client: ClientId,
    /// The port the client listens on. It differs from the port it reaches
    /// when that one was taken on the client.
    pub local_port: u16,
    /// When it opened.
    pub opened_at: Timestamp,
}

/// A login or key a device holds. Never carries the secret.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Credential {
    /// Stable while the device keeps it.
    pub id: CredentialId,
    /// The device that holds it.
    pub device: DeviceId,
    /// What it is.
    pub kind: CredentialKind,
    /// When the device stored it.
    pub stored_at: Timestamp,
    /// The last thing that went wrong using it, such as a refused token.
    pub problem: Option<String>,
}

/// What a [`Credential`] is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum CredentialKind {
    /// W-5. A setup-token, and the account it gives this device.
    ClaudeToken {
        /// The Mac account the token was minted for.
        origin: AccountId,
        /// The token account on this device.
        account: AccountId,
        /// Your name for it.
        label: String,
    },
    /// W-5. This device's own Sign in with ChatGPT session.
    ChatGpt {
        /// The sign-in account on this device.
        account: AccountId,
        /// The email OpenAI gave for the session.
        email: Option<String>,
    },
    /// A Cursor user API key, and the account it gives this device.
    CursorKey {
        /// The key account on this device.
        account: AccountId,
        /// Your name for it.
        label: String,
    },
    /// W-6. The App this device mints installation tokens from.
    GithubApp {
        /// GitHub's ID for the App.
        #[specta(type = specta_typescript::Number)]
        app_id: u64,
        /// The App's URL name, once GitHub has said it.
        slug: Option<String>,
        /// Hex SHA-256 of the private key, so you can tell keys apart.
        key_sha256: String,
        /// The repositories the App's installations reach, as "owner/name".
        repos: Vec<String>,
    },
    /// Your own GitHub sign-in, which merges and approves PRs as you. One
    /// device holds it, and the token never leaves that device.
    GithubUser {
        /// Your GitHub login.
        login: String,
    },
    /// Your own sign-in to a GitLab host on this device, which reads its
    /// merge requests and, unless it's read-only, merges and approves them
    /// as you. Each device signs in by itself, and what it holds never
    /// leaves it. A client from before [`crate::message::GITLAB_SINCE`]
    /// drops this credential.
    GitlabUser {
        /// The host, in lower case, such as "gitlab.com".
        host: String,
        /// Where GitLab is, `https://{host}` or with the path of one
        /// installed under it.
        url: String,
        /// Your username there.
        login: String,
        /// How the device signed in.
        method: crate::gitlab::ForgeSignInMethod,
        /// Whether it only reads, so nothing merges or approves as you
        /// there from this device. A `glab` login always reads as this.
        read_only: bool,
        /// Your OAuth application's client ID there, for a sign-in through
        /// its device flow, so another device can sign in the same way.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        client_id: Option<String>,
        /// Whether the device trusts a CA certificate of your own for the
        /// host.
        #[serde(default)]
        custom_ca: bool,
        /// GitLab's version there, as it last said.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
        /// When a token you gave the device stops working, as GitLab said.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_at: Option<Timestamp>,
    },
    /// A token for one GitLab project that container workspaces on this
    /// device clone and push with: a project access token the device made
    /// with your sign-in for one workspace, which it ends when the
    /// workspace goes, or a token you made for the project and gave it.
    /// Never your own sign-in. A client from before
    /// [`crate::message::CONTAINER_TOKENS_SINCE`] drops this credential.
    GitlabProject {
        /// The host, in lower case, such as "gitlab.com".
        host: String,
        /// The project's full path, such as "group/app".
        path: String,
        /// The workspace the device made it for, or none for a token you
        /// gave it, which every workspace of the project here uses.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        workspace: Option<WorkspaceId>,
        /// The token's name on GitLab.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        /// What GitLab lets it do, such as `write_repository`.
        #[serde(default)]
        scopes: Vec<String>,
        /// When GitLab ends it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_at: Option<Timestamp>,
    },
    /// The APNs key this device signs its pushes to phones with.
    Apns {
        /// Apple's ID for the key, from the `.p8` file's name.
        key_id: String,
        /// The Apple developer team the key belongs to.
        team_id: String,
    },
    /// The Firebase service account this device pushes to Android phones
    /// with. Since protocol 66.
    Fcm {
        /// The Firebase project the account belongs to.
        project_id: String,
        /// The service account's email.
        client_email: String,
    },
}

/// Where a workspace lives.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WorkspaceLocation {
    /// A folder on the device itself.
    Folder {
        /// Absolute path on the device.
        path: String,
    },
    /// A folder inside a container on the device.
    Container {
        /// The Incus instance name.
        instance: String,
        /// Absolute path inside the container.
        path: String,
    },
}

/// An agent CLI session, or a sub-agent inside one.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Agent {
    /// Stable across restarts and resumes.
    pub id: AgentId,
    /// The workspace the agent runs in.
    pub workspace: WorkspaceId,
    /// The git branch the agent works on, when `maxd` knows it. In a
    /// container each agent has a worktree on its own branch.
    pub branch: Option<String>,
    /// Set for a sub-agent, and names the agent that started it.
    pub parent: Option<AgentId>,
    /// Which CLI this is.
    pub vendor: Vendor,
    /// The login it runs under. Sub-agents use their parent's.
    pub account: Option<AccountId>,
    /// The model it runs, as the CLI names it. Unset for observed agents.
    pub model: Option<String>,
    /// The permission mode it runs in. Unset for observed agents.
    pub permission: Option<AgentPermission>,
    /// The terminal session holding the CLI. Sub-agents have none.
    pub session: Option<SessionId>,
    /// The CLI's own session ID, which a resume passes back to it. Claude
    /// calls it the session ID and Codex the thread ID.
    pub vendor_session_id: Option<String>,
    /// Who holds the CLI's terminal.
    pub control: Control,
    /// The CLI's process ID on its device, or inside its container. Unset
    /// for sub-agents and once the process is gone.
    pub pid: Option<u32>,
    /// Whether `maxd` can reach the agent itself. Decision N-2 shows a
    /// device that answers with an agent that doesn't as purple.
    pub link: AgentLink,
    /// A short name, from the CLI or from the first prompt.
    pub title: String,
    /// What the agent is doing.
    pub activity: Activity,
    /// How full its context window is, when the CLI reports it.
    pub context: Option<ContextUsage>,
    /// When the agent first started.
    pub started_at: Timestamp,
    /// When the agent last produced output or changed activity.
    pub last_activity_at: Timestamp,
    /// Where the agent sits in the sidebar: settled, snoozed or pinned. A
    /// `maxd` from before inboxes leaves this out, and reads as active.
    #[serde(default)]
    pub inbox: Inbox,
    /// Who started it through the agent tools, if anyone did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<AgentOrigin>,
    /// The PRs linked to its work. A `maxd` from before PRs leaves this
    /// out. A link this build can't read, such as one on a newer forge, is
    /// left out, and a client from before [`crate::message::GITLAB_SINCE`]
    /// gets only the links on github.com, as [`Agent::for_protocol`]
    /// shapes them.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "crate::tolerant::list"
    )]
    #[specta(type = Vec<PullLink>)]
    pub pulls: Vec<PullLink>,
    /// Set while `maxd` waits for an agent's turn in your own terminal to
    /// end, to stop the CLI there and continue the session here. A `maxd`
    /// from before leaves this out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub taking_over: bool,
    /// Set while `maxd` has stopped the CLI because it sat idle. The next
    /// message starts it again, and that clears it. A `maxd` from before
    /// leaves this out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub asleep: bool,
    /// The effort level its next turn runs at, as the CLI names it. None
    /// when it runs at its model's [`ModelChoice::default_effort`], as an
    /// agent started before `maxd` named a level does. A `maxd` from
    /// before [`crate::message::EFFORT_SINCE`] leaves this out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// What the agent started that still runs, and what it waits on. Unset
    /// when there's neither, for sub-agents, and from a `maxd` from before
    /// [`crate::message::PROCESSES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub running: Option<crate::processes::AgentRunning>,
    /// Where the agent moved between devices, if it did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub moved: Option<Box<crate::agents::Moved>>,
    /// What its model server is doing for a local agent: loading, and
    /// prompt and decode speed. Unset for every other agent, and from a
    /// `maxd` from before [`crate::message::LOCAL_MODELS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub local: Option<Box<LocalRun>>,
    /// What the agent's processes use of its device's memory and CPU.
    /// Unset while none runs, for sub-agents, and from a `maxd` from before
    /// [`crate::message::AGENT_LIMITS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Box<crate::limits::AgentUsage>>,
    /// The newest update the agent posted that you haven't seen, while it
    /// works or waits. Opening the agent clears it. Unset for sub-agents,
    /// and from a `maxd` from before [`crate::message::STATUSES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub update: Option<Box<UpdateMark>>,
    /// The worktree on your computer `maxd` made that the agent runs in, or
    /// none for one that runs anywhere else, a sub-agent, and an agent of a
    /// `maxd` from before [`crate::message::WORKTREES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<Box<crate::worktrees::AgentWorktree>>,
    /// What the agent's last turn ended with, in a line: the first sentence
    /// or heading of its reply in that turn, as plain text, so its Finished
    /// notification says something. Set while no turn runs and the turn
    /// had a reply. Unset for sub-agents, for agents you started in a
    /// terminal, and from a `maxd` from before
    /// [`crate::message::TURN_ENDS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_with: Option<String>,
    /// The version its CLI runs, and the newer one it moves to when it
    /// starts again. Unset while no CLI runs, for sub-agents, for a CLI
    /// that doesn't say, and from a `maxd` from before
    /// [`crate::message::CLI_UPDATES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cli: Option<Box<AgentCli>>,
    /// The change that waits for its turn to end, such as another model.
    /// Unset for sub-agents, and from a `maxd` from before
    /// [`crate::message::QUEUED_SWITCH_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued_switch: Option<Box<crate::switching::QueuedSwitch>>,
    /// The MCP servers its CLI is set up with, and whether each one's tools
    /// reach it. Unset for sub-agents, for a CLI that has none or doesn't
    /// say, and from a `maxd` from before
    /// [`crate::message::MCP_STATUS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mcp: Option<Box<crate::mcp::AgentMcp>>,
    /// Which of its notifications reach you and what settled that, unless
    /// all of them do. Unset for sub-agents, which never alert, and from a
    /// `maxd` from before [`crate::message::QUIET_AGENTS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub notify: Option<AgentNotify>,
    /// Whether a message to this sub-agent reaches it itself, at its next
    /// step, rather than its lead. False for every lead, which takes its own
    /// anyway. Left out, it reads as false, and a `maxd` from before
    /// [`crate::message::SUB_AGENT_MESSAGES_SINCE`] leaves it out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub takes_messages: bool,
    /// Where it stands on its priority list. Unset for sub-agents, which go
    /// where their lead goes, for an agent without a list, and from a `maxd`
    /// from before [`crate::message::ROUTING_SINCE`].
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "crate::tolerant::or_none"
    )]
    #[specta(type = Option<crate::routing::AgentRoute>, optional)]
    pub route: Option<Box<crate::routing::AgentRoute>>,
}

/// An update an agent posted with `post_update`, which marks its row until
/// you open it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UpdateMark {
    /// What it said, in a line.
    pub message: String,
    /// When it posted it.
    pub at: Timestamp,
}

impl Agent {
    /// The MCP servers its CLI is set up with, in the CLI's order.
    #[must_use]
    pub fn mcp_servers(&self) -> &[crate::mcp::McpServer] {
        self.mcp
            .as_ref()
            .map_or(&[][..], |mcp| mcp.servers.as_slice())
    }

    /// Shapes the agent for a client speaking `protocol`, which can't read
    /// a newer activity: an older one would drop the whole agent. A waiting
    /// agent reads as idle there, with what it waits on in
    /// [`crate::processes::AgentRunning::waiting`] where that client has a
    /// word for it.
    ///
    /// A client from before [`crate::message::GITLAB_SINCE`] gets only the
    /// PRs on github.com, since it would read any other as GitHub's and
    /// open the wrong page.
    pub fn for_protocol(&mut self, protocol: u32) {
        if protocol < crate::message::GITLAB_SINCE {
            self.pulls.retain(|link| link.key.on_github());
        }
        if protocol >= crate::message::STATUSES_SINCE {
            return;
        }
        if let Activity::Waiting { on } = &self.activity {
            let on = on.clone();
            self.activity = Activity::Idle;
            if on.old_clients_read() {
                self.running.get_or_insert_default().waiting = Some(on);
            }
        }
    }
}

/// Where a lead agent sits in the sidebar. The agent's own `maxd` keeps it,
/// so auto-settle runs with the app closed. Sub-agents keep the default.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Inbox {
    /// Set while the agent is settled: out of the active list, and for an
    /// agent MaxHQ holds, with its process stopped.
    pub settled: Option<Settled>,
    /// You brought it back by hand, so auto-settle leaves it alone until you
    /// next send it a message.
    pub kept_active: bool,
    /// You turned auto-settle off for this agent.
    pub auto_settle_off: bool,
    /// Out of the active list until then, unless it needs you sooner. A
    /// client compares it with its own clock, so a snooze ends on time even
    /// before `maxd` clears it.
    pub snoozed_until: Option<Timestamp>,
    /// When the snooze began. Only what happens after it wakes the agent
    /// early.
    pub snoozed_at: Option<Timestamp>,
    /// When a snooze last ended without you, until you dismiss the marker.
    pub woke_at: Option<Timestamp>,
    /// Set while the agent is pinned.
    pub pin: Option<Pin>,
    /// Whether the agent carries on once a usage limit that cut its turn
    /// off resets. None follows its device's default for its vendor, as
    /// [`DeviceSettings::continues_at_limit`] gives it. Only Claude Code and
    /// Codex agents MaxHQ holds carry on. A `maxd` from before this leaves
    /// it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continue_at_limit: Option<bool>,
    /// You cleared it from the bell and the badges then: what it wants
    /// that began at or before this, on its device's clock, no longer
    /// counts there. Its card still shows it. A `maxd` from before
    /// [`crate::message::INBOX_CLEAR_SINCE`] leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleared: Option<Timestamp>,
    /// The most memory the agent may use before its CLI restarts between
    /// turns and its new turns wait. A `maxd` from before
    /// [`crate::message::AGENT_LIMITS_SINCE`] leaves it out, which reads as
    /// [`crate::limits::MemoryLimit::Auto`].
    #[serde(default, skip_serializing_if = "crate::limits::MemoryLimit::is_auto")]
    pub memory_limit: crate::limits::MemoryLimit,
    /// Keeps the agent's CLI loaded when memory runs short: it isn't
    /// released early or restarted for its size.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub keep_loaded: bool,
    /// Runs the agent's CLI at normal priority rather than below your
    /// apps, from its next start.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub full_speed: bool,
    /// The context size in tokens at which the agent compacts its
    /// conversation, or 0 for its model's own point. None follows its
    /// device's default for its vendor, as [`Inbox::compacts_at`] works it
    /// out. Only Claude Code and Codex agents MaxHQ holds take one. A
    /// `maxd` from before [`crate::message::COMPACT_AT_SINCE`] leaves it
    /// out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact_at: Option<u32>,
    /// Which of its notifications you picked to get, whatever its project,
    /// its device or the agent that started it says. None leaves it to
    /// them. A `maxd` from before [`crate::message::QUIET_AGENTS_SINCE`]
    /// leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub notify: Option<NotifyLevel>,
    /// The priority list you gave the agent itself, empty for no list, or
    /// none for its project's or its device's. A `maxd` from before
    /// [`crate::message::ROUTING_SINCE`] leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub routing: Option<Vec<RouteStep>>,
}

impl Inbox {
    /// The context size in tokens at which an agent of `vendor` compacts:
    /// its own choice, else its device's default, or none for its model's
    /// own point. Only Claude Code and Codex agents take one.
    #[must_use]
    pub fn compacts_at(&self, settings: &DeviceSettings, vendor: Vendor) -> Option<u32> {
        if !matches!(vendor, Vendor::Claude | Vendor::Codex) {
            return None;
        }
        match self.compact_at {
            Some(tokens) => compact_tokens(tokens),
            None => settings.compact_at(vendor),
        }
    }
}

/// A compaction point as `maxd` sets it: none for 0, the model's own
/// point, and at least [`COMPACT_AT_MIN`] otherwise.
#[must_use]
pub fn compact_tokens(tokens: u32) -> Option<u32> {
    (tokens > 0).then(|| tokens.max(COMPACT_AT_MIN))
}

/// When and why an agent was settled.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Settled {
    /// When. Auto-settle sets it to the agent's last activity.
    pub at: Timestamp,
    /// Who settled it.
    pub by: Settler,
}

/// Who settled an agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Settler {
    /// You did.
    You,
    /// Auto-settle did, after the agent sat idle for the set number of days.
    Auto,
    /// Its PR merged.
    Merged(PullKey),
    /// Its PR closed without merging while the agent sat idle.
    Closed(PullKey),
}

/// A pinned agent's place among the pins.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Pin {
    /// When you pinned it.
    pub at: Timestamp,
    /// Orders the pins across devices: a fractional index the client picks,
    /// compared as text. Ties sort by `at`.
    pub key: String,
}

/// A change to an agent's [`Inbox`], sent with
/// [`crate::ClientMessage::SetInbox`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "change", rename_all = "snake_case")]
pub enum InboxChange {
    /// Settles the agent, which also unpins it and ends its snooze. An agent
    /// MaxHQ holds has its process stopped; an observed one only leaves the
    /// list. Refused while the agent needs input, works or has a message
    /// queued.
    Settle,
    /// Brings a settled agent back, and keeps auto-settle off it until you
    /// next send it a message. Its process stays stopped until then.
    Unsettle,
    /// Snoozes the agent until a time in the future.
    Snooze {
        /// When it comes back.
        until: Timestamp,
    },
    /// Ends the snooze now.
    Wake,
    /// Clears the marker a snooze that ended by itself leaves.
    DismissWoke,
    /// Pins the agent, which also unsettles it and ends its snooze.
    Pin {
        /// Its place among the pins, as [`Pin::key`] describes.
        key: String,
    },
    /// Unpins the agent.
    Unpin,
    /// Turns auto-settle on or off for this agent.
    AutoSettle {
        /// Whether auto-settle may settle it.
        on: bool,
    },
    /// Sets whether the agent carries on after a usage limit, over its
    /// device's default. A `maxd` before
    /// [`crate::message::CONTINUE_AT_LIMIT_SINCE`] refuses it.
    ContinueAtLimit {
        /// Whether it carries on.
        on: bool,
    },
    /// Clears the agent from the bell and the badges, up to a time no
    /// later than now. Something it begins to want after that counts
    /// again. A `maxd` before [`crate::message::INBOX_CLEAR_SINCE`]
    /// refuses it.
    Clear {
        /// When what it wants began, as [`Inbox::cleared`] keeps it.
        through: Timestamp,
    },
    /// Takes back a clear, so what it cleared since `cleared` counts again.
    /// A `maxd` before [`crate::message::PUT_BACK_SINCE`] refuses it.
    PutBack {
        /// [`Inbox::cleared`] as it was before that clear.
        cleared: Option<Timestamp>,
    },
    /// Sets [`Inbox::memory_limit`]. A `maxd` before
    /// [`crate::message::AGENT_LIMITS_SINCE`] refuses it, as it does the
    /// two below.
    MemoryLimit {
        /// The limit.
        limit: crate::limits::MemoryLimit,
    },
    /// Sets [`Inbox::keep_loaded`].
    KeepLoaded {
        /// Whether its CLI stays loaded.
        on: bool,
    },
    /// Sets [`Inbox::full_speed`]. A running CLI restarts at the new
    /// priority once its turn ends.
    FullSpeed {
        /// Whether its CLI runs at normal priority.
        on: bool,
    },
    /// Sets [`Inbox::compact_at`]. A running Claude Code CLI takes it at
    /// once, and a Codex thread when it next loads. A `maxd` before
    /// [`crate::message::COMPACT_AT_SINCE`] refuses it.
    CompactAt {
        /// The size in tokens, 0 for the model's own point, or none for
        /// the device's default.
        tokens: Option<u32>,
    },
    /// Sets [`Inbox::notify`]. A `maxd` before
    /// [`crate::message::QUIET_AGENTS_SINCE`] refuses it.
    Notify {
        /// What reaches you, or none to leave it to the agent's project,
        /// its device and the agent that started it.
        level: Option<NotifyLevel>,
    },
    /// Sets [`Inbox::routing`]. A `maxd` before
    /// [`crate::message::ROUTING_SINCE`] refuses it.
    Routing {
        /// The steps, empty for no list, or none for the project's or the
        /// device's list.
        steps: Option<Vec<RouteStep>>,
    },
    /// Puts back the inbox an undo restores. A snooze that has ended since
    /// stays ended, and restoring a settled inbox settles the agent as
    /// [`InboxChange::Settle`] does.
    Restore {
        /// The inbox to put back.
        inbox: Inbox,
    },
}

/// Who holds an agent's terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    /// You started it in your own terminal. MaxHQ shows its state but can't
    /// type into it, so you answer its prompts there.
    Observed,
    /// MaxHQ started it and holds its terminal.
    Held,
}

/// Whether `maxd` can reach an agent.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum AgentLink {
    /// The agent's process runs and `maxd` can see it.
    Live,
    /// The device answers but the agent doesn't run.
    Down {
        /// Why, such as "exited", "container stopped" or "interrupted by a
        /// restart".
        reason: String,
        /// When `maxd` noticed, if it knows.
        since: Option<Timestamp>,
    },
    /// `maxd` can't tell yet, such as just after it started.
    Unknown,
}

/// What an agent is doing. Decision N-1 lists the states and how each looks.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Activity {
    /// Launching, or resuming after a restart.
    Starting,
    /// Working.
    Busy,
    /// Waiting on its own sub-agents, which are still working.
    BusyInSubagents,
    /// Blocked on a permission prompt or a question.
    NeedsInput {
        /// The prompt to answer.
        attention: AttentionId,
    },
    /// Finished a turn you haven't looked at yet.
    DoneUnread,
    /// Waiting for a prompt, and the vendor still has the conversation cached,
    /// so the next turn is cheaper and faster.
    IdleCacheWarm {
        /// When the cache is expected to expire.
        warm_until: Timestamp,
    },
    /// Waiting for a prompt.
    Idle,
    /// Its turn ended, but it carries on by itself once what it waits on
    /// is over: its sub-agents, agents it started, a command or monitor it
    /// marked, or a wakeup. It never counts as done, and nothing alerts.
    /// Since [`crate::message::STATUSES_SINCE`]; an older client gets
    /// [`Activity::Idle`] instead, as [`Agent::for_protocol`] shapes it.
    Waiting {
        /// What it waits on.
        on: crate::processes::AgentWait,
    },
    /// Hit a usage limit, and continues when it resets.
    WaitingForLimitReset {
        /// When the limit resets, if the vendor said.
        resets_at: Option<Timestamp>,
    },
    /// Not running until you press Resume.
    Paused {
        /// Why it paused.
        reason: PauseReason,
    },
    /// The CLI exited or crashed.
    Error {
        /// The exit status or crash message.
        reason: String,
    },
    /// The app can't reach the agent's device or workspace.
    NotAccessible,
}

/// Why an agent is paused.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PauseReason {
    /// You paused it.
    ByYou,
    /// It was resumed 3 times in a row without making progress.
    ResumesMadeNoProgress,
    /// Its device or container restarted, and its project has A-11's
    /// resume on restart turned off.
    ResumeOff,
}

/// How full an agent's context window is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ContextUsage {
    /// Tokens in the conversation now.
    pub used_tokens: u32,
    /// The model's window size.
    pub window_tokens: u32,
}

/// How much an agent may do without asking you.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum PermissionMode {
    /// Asks before edits and commands.
    Ask,
    /// Edits files without asking, and asks before commands.
    AcceptEdits,
    /// Lets the vendor's reviewer approve what looks safe, and asks about
    /// the rest.
    Auto,
    /// Plans only, and changes nothing. Codex has no such mode.
    Plan,
    /// Does anything without asking.
    FullAccess,
}

/// The mode you asked for, and the one the CLI reports running.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentPermission {
    /// The mode you asked for.
    pub requested: PermissionMode,
    /// The mode the CLI reports running, once it has. It differs from
    /// `requested` when the CLI refused or changed it.
    pub effective: Option<PermissionMode>,
}

/// One model an account can run.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ModelChoice {
    /// The name the CLI takes, such as "opus".
    pub id: String,
    /// The name to show.
    pub label: String,
    /// Whether the CLI picks this one when told nothing.
    pub default: bool,
    /// The effort levels the model takes, as the CLI names them, such as
    /// "low" or "high". Empty when it takes none or the CLI doesn't say. A
    /// `maxd` from before [`crate::message::EFFORT_SINCE`] leaves this out.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub efforts: Vec<String>,
    /// The level the model runs at when told none: the one Codex names,
    /// or for Claude Code the one the login's settings save for it, else
    /// the CLI's own. `maxd` starts agents at a named level, so this is
    /// also where a new agent starts when nothing else names one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_effort: Option<String>,
    /// Set when the model can't read images, so `maxd` sends an attached
    /// image by its path only. A `maxd` from before leaves this out.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub no_images: bool,
}

/// The effort levels MaxHQ knows, lowest first.
const EFFORT_ORDER: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

impl ModelChoice {
    /// The level this model runs at when asked for `level`: `level` when
    /// the model lists it, else the highest listed level below it, as the
    /// CLIs bring a level the model can't take down. None when nothing
    /// listed is below it, or `level` is one MaxHQ doesn't know.
    #[must_use]
    pub fn fit_effort(&self, level: &str) -> Option<String> {
        if self.efforts.iter().any(|listed| listed == level) {
            return Some(level.to_owned());
        }
        let rank = |level: &str| EFFORT_ORDER.iter().position(|known| *known == level);
        let asked = rank(level)?;
        self.efforts
            .iter()
            .filter_map(|listed| Some((rank(listed)?, listed)))
            .filter(|(at, _)| *at < asked)
            .max_by_key(|(at, _)| *at)
            .map(|(_, listed)| listed.clone())
    }
}

/// Settings `maxd` keeps for its device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DeviceSettings {
    /// The device these settings are for.
    pub device: DeviceId,
    /// The mode for new agents started without one.
    pub default_permission: PermissionMode,
    /// The Incus network new container workspaces join, one of
    /// [`WorkspaceHost::networks`].
    pub workspace_network: Option<String>,
    /// The Incus storage pool new container workspaces live on, one of
    /// [`WorkspaceHost::pools`].
    pub workspace_pool: Option<String>,
    /// U-8. Days an agent sits idle before auto-settle settles it, from 1 to
    /// 90, or 0 for never. A `maxd` from before inboxes leaves this out.
    #[serde(default = "default_auto_settle_days")]
    pub auto_settle_days: u16,
    /// Snoozes an agent that hits a usage limit until the limit resets.
    #[serde(default)]
    pub snooze_at_limit: bool,
    /// Whether a Claude Code agent whose turn a usage limit cut off gets a
    /// message to carry on once the limit resets. It's the default for each
    /// agent, which [`Inbox::continue_at_limit`] can turn on or off. A
    /// `maxd` from before this leaves it out, which reads as off.
    #[serde(default)]
    pub continue_claude_at_limit: bool,
    /// The same for Codex agents.
    #[serde(default)]
    pub continue_codex_at_limit: bool,
    /// The effort level new Claude Code agents start at, or none for each
    /// model's [`ModelChoice::default_effort`]. A `maxd` from before
    /// [`crate::message::EFFORT_SINCE`] leaves it out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claude_effort: Option<String>,
    /// The same for Codex agents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub codex_effort: Option<String>,
    /// The context size in tokens at which Claude Code agents compact
    /// their conversation, or 0 for each model's own point. It's the
    /// default for each agent, which [`Inbox::compact_at`] can change. A
    /// `maxd` from before [`crate::message::COMPACT_AT_SINCE`] leaves it
    /// out, which reads as [`DEFAULT_COMPACT_AT`], though it sets none.
    #[serde(default = "default_compact_at")]
    pub claude_compact_at: u32,
    /// The same for Codex agents.
    #[serde(default = "default_compact_at")]
    pub codex_compact_at: u32,
    /// How readily new agents go to this device when you don't pick one.
    #[serde(default)]
    pub placement: Placement,
    /// The CLIs on the device itself that MaxHQ may update. Empty means you
    /// update them yourself. A `maxd` from
    /// [`crate::message::CLI_UPDATES_SINCE`] on lists each whose mode in
    /// [`DeviceSettings::cli_updates`] isn't off, for clients from before
    /// the modes.
    #[serde(default)]
    pub tool_updates: Vec<Tool>,
    /// Lets a Mac's `maxd` read the Cursor CLI's login from the Keychain
    /// and ask Cursor for the plan's usage this month. Off unless you turn
    /// it on.
    #[serde(default)]
    pub cursor_usage: bool,
    /// When a Mac's `maxd` keeps it from idling to sleep. Other systems
    /// ignore it.
    #[serde(default)]
    pub keep_awake: KeepAwake,
    /// The test hosts this device offers.
    #[serde(default)]
    pub test_hosts: TestHostSettings,
    /// Whether this device keeps the skill library. None leaves it to the
    /// default, which is that a Mac keeps it and other devices don't.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub skill_library: Option<bool>,
    /// Whether phones reach this device over the network, and on which
    /// port.
    #[serde(default)]
    pub network: NetworkAccessSettings,
    /// Minutes an agent sits idle before `maxd` stops its CLI to free the
    /// memory, or 0 for never. The agent stays as it is and its CLI starts
    /// again for the next message. A `maxd` from before this leaves it out.
    #[serde(default = "default_idle_release_minutes")]
    pub idle_release_minutes: u16,
    /// How many of each agent's newest items `maxd` keeps in memory, from
    /// [`MEMORY_ITEMS`]. The rest wait on disk until a client scrolls back.
    /// A `maxd` from before this leaves it out.
    #[serde(default = "default_memory_items")]
    pub memory_items: u16,
    /// How much of each agent's history `maxd` keeps, in MiB from
    /// [`HISTORY_MIB`], or 0 for no limit. Past it the oldest items leave
    /// the agent's timeline on this device, though the CLI's own history
    /// keeps them. A `maxd` from before this leaves it out.
    #[serde(default = "default_history_mib")]
    pub history_mib: u16,
    /// Whether this device takes a Claude setup-token: stores it and hands
    /// it to Claude Code agents when they start. It's meant for personal
    /// use and is off unless you turn it on; signing in with `claude` on
    /// the device needs no token. A `maxd` from before this leaves it out,
    /// and always takes one.
    #[serde(default)]
    pub claude_setup_token: bool,
    /// Whether terminals this device opens give zsh, bash and fish hooks
    /// that mark each prompt and command, so MaxHQ can tell commands
    /// apart. Off starts shells as their own startup files say. It applies
    /// to shells opened after it changes. A `maxd` from before
    /// [`crate::message::SHELL_MARKS_SINCE`] leaves it out and adds no
    /// hooks.
    #[serde(default = "yes")]
    pub shell_integration: bool,
    /// Whether agents on this device may list and read other agents, here
    /// and on linked devices, without a permission. Starting, messaging,
    /// stopping and moving agents still need one. Off, an agent reads only
    /// agents you attached or quoted, unless its permission reaches them.
    /// A `maxd` from before [`crate::message::READ_RIGHTS_SINCE`] leaves
    /// it out and lets agents read only what they're allowed.
    #[serde(default = "yes")]
    pub read_other_agents: bool,
    /// Whether the sidebar lists every folder an agent ran in on this
    /// device as a project, rather than only yours, as
    /// [`HiddenProjects::own`] has them. A `maxd` from before
    /// [`crate::message::OWN_PROJECTS_SINCE`] leaves it out and lists every
    /// one.
    #[serde(default)]
    pub every_project: bool,
    /// Whether the dispatcher makes safe changes at once, such as renaming
    /// an agent or turning a task off. Off makes every change a plan item
    /// you confirm. Deleting, stopping a busy agent and granting a
    /// permission ask either way. A `maxd` from before
    /// [`crate::message::DISPATCHER_ADMIN_SINCE`] leaves it out, and its
    /// dispatcher only plans.
    #[serde(default = "yes")]
    pub dispatcher_acts: bool,
    /// Minutes since a dispatcher chat's last message after which your next
    /// request starts a fresh chat, or 0 for never, which keeps it in the
    /// chat you're in. A `maxd` from before
    /// [`crate::message::DISPATCHER_CHATS_SINCE`] leaves it out.
    #[serde(default = "default_chat_gap_minutes")]
    pub chat_gap_minutes: u16,
    /// How many hours before a banked Codex reset, or a Claude reset you
    /// noted, expires this device's `maxd` sends a notice, or 0 for none. A
    /// `maxd` from before [`crate::message::RESET_NOTICE_SINCE`] leaves it
    /// out and sends none.
    #[serde(default = "default_reset_notice_hours")]
    pub reset_notice_hours: u16,
    /// Whether Claude Code agents on this device may use the claude.ai
    /// artifact tools, which publish, read and change pages on your
    /// claude.ai account. It applies to agents whose CLI starts after it
    /// changes. A `maxd` from before [`crate::message::ARTIFACTS_SINCE`]
    /// leaves it out and always lets them.
    #[serde(default = "yes")]
    pub claude_artifacts: bool,
    /// The device's choices for local models: idle unload, KV cache type,
    /// context size, fewer tools and the default model. A `maxd` from
    /// before [`crate::message::LOCAL_MODELS_SINCE`] leaves it out, and
    /// reads as the defaults.
    #[serde(default)]
    pub local_models: Box<LocalModelSettings>,
    /// The shell a Windows device's `maxd` starts for `!` commands and the
    /// terminal drawer. Other systems ignore it and start your login shell.
    /// A `maxd` from before [`crate::message::WINDOWS_SHELL_SINCE`] leaves
    /// it out, which reads as [`WindowsShell::Auto`].
    #[serde(default, skip_serializing_if = "WindowsShell::is_auto")]
    pub windows_shell: WindowsShell,
    /// What `maxd` does when memory runs short, and the caps on what all
    /// agents use together. A `maxd` from before
    /// [`crate::message::AGENT_LIMITS_SINCE`] leaves it out, which reads as
    /// the defaults: [`crate::limits::MemoryMode::Gentle`] and no caps.
    #[serde(
        default,
        skip_serializing_if = "crate::limits::AgentLimits::is_default"
    )]
    pub agent_limits: crate::limits::AgentLimits,
    /// Whether pictures are fitted to what agents take, and each vendor's
    /// long edge and size cap. A `maxd` from before
    /// [`crate::message::PICTURE_SETTINGS_SINCE`] leaves it out, which
    /// reads as the defaults: fitting on, at each vendor's own limits.
    #[serde(
        default,
        skip_serializing_if = "crate::pictures::PictureSettings::is_default"
    )]
    pub pictures: Box<crate::pictures::PictureSettings>,
    /// What happens when an agent here needs access its grant doesn't
    /// give, or has no grant: a test device, starting an agent, or
    /// reaching another agent. A `maxd` from before
    /// [`crate::message::ACCESS_ASK_SINCE`] leaves it out, which reads as
    /// [`MissingAccess::Ask`].
    #[serde(default, skip_serializing_if = "MissingAccess::is_ask")]
    pub missing_access: MissingAccess,
    /// What a background command or monitor an agent left running without
    /// marking it with `wait_on` counts as when its turn ends. A `maxd`
    /// from before [`crate::message::STATUSES_SINCE`] leaves it out, which
    /// reads as [`UnmarkedWork::LeftRunning`].
    #[serde(default, skip_serializing_if = "UnmarkedWork::is_left_running")]
    pub unmarked_work: UnmarkedWork,
    /// What `maxd` does with the actions agents here ask you to do: the
    /// reminders, an optional action's fallback, a required one's expiry,
    /// the hold for a quick answer, a secret's life, how often its checks
    /// look, and how many may be open. A `maxd` from before
    /// [`crate::message::ACTIONS_SINCE`] leaves it out, which reads as the
    /// defaults.
    #[serde(
        default,
        skip_serializing_if = "crate::actions::ActionSettings::is_default"
    )]
    pub actions: crate::actions::ActionSettings,
    /// Whether this device watches for runs that wait on your review, how
    /// often it looks, and which repositories it leaves out. A `maxd` from
    /// before [`crate::message::RUN_GATES_SINCE`] leaves it out, which
    /// reads as the defaults.
    #[serde(
        default,
        skip_serializing_if = "crate::run_gates::RunGateSettings::is_default"
    )]
    pub run_gates: crate::run_gates::RunGateSettings,
    /// How often `maxd` reads its GitLab hosts' merge requests and how
    /// much of each rate window it leaves for you. A `maxd` from before
    /// [`crate::message::GITLAB_SINCE`] leaves it out, which reads as the
    /// defaults.
    #[serde(
        default,
        skip_serializing_if = "crate::gitlab::GitlabSettings::is_default"
    )]
    pub gitlab: crate::gitlab::GitlabSettings,
    /// Minutes a workflow run that may run without its agents can go
    /// without a change before it shows as having no updates rather than
    /// running, from 1 to [`WORKFLOW_QUIET_MAX_MINUTES`], or 0 for never.
    /// A run whose agents stopped shows as stopped at once either way. A
    /// `maxd` from before [`crate::message::RUN_STALLS_SINCE`] leaves it
    /// out, and shows every run that hasn't finished as running.
    #[serde(default = "default_workflow_quiet_minutes")]
    pub workflow_quiet_minutes: u16,
    /// Where this device keeps the worktrees it makes for agents, and
    /// whether settling an agent removes its own. A `maxd` from before
    /// [`crate::message::WORKTREES_SINCE`] leaves it out and makes none.
    #[serde(
        default,
        skip_serializing_if = "crate::worktrees::WorktreeSettings::is_default"
    )]
    pub worktrees: crate::worktrees::WorktreeSettings,
    /// Whether agents on this device read how to write a reply MaxHQ can
    /// make something of: a command in a block you can run, a file with the
    /// line to open it at, data as a visual. It costs about 100 tokens of
    /// each conversation, and a conversation keeps what it started with. A
    /// `maxd` from before [`crate::message::GUIDANCE_SINCE`] leaves it out,
    /// and gives only Claude Code and Cursor the part on visuals.
    #[serde(default = "yes")]
    pub agent_guidance: bool,
    /// How long and how many of the addresses this device's network
    /// access stopped listing the phones' books keep. The Mac that writes
    /// the books reads it. A `maxd` from before
    /// [`crate::message::REMEMBERED_ADDRESSES_SINCE`] leaves it out, which
    /// reads as the defaults: 30 days and 8 addresses.
    #[serde(default)]
    pub remembered_addresses: crate::netaccess::RememberedAddresses,
    /// How much memory, disk and idle CPU this device wants left before an
    /// agent moves to it. Below one of them the move's card warns. A
    /// `maxd` from before [`crate::message::MOVE_SELF_SINCE`] leaves it
    /// out and checks none of it.
    #[serde(default, skip_serializing_if = "crate::agents::MoveLimits::is_default")]
    pub move_limits: crate::agents::MoveLimits,
    /// Minutes within which an alert about one of this device's agents
    /// that says just what the agent's last alert said doesn't show again,
    /// on a Mac or a phone, from 1 to [`REPEAT_ALERT_MAX_MINUTES`], or 0 to
    /// show every one. A prompt always shows. A `maxd` from before
    /// [`crate::message::TURN_ENDS_SINCE`] leaves it out, which reads as
    /// [`DEFAULT_REPEAT_ALERT_MINUTES`].
    #[serde(default = "default_repeat_alert_minutes")]
    pub repeat_alert_minutes: u16,
    /// How long the tokens this device makes for GitLab projects in its
    /// container workspaces last, how long before one ends the next is
    /// made, and whether they may use GitLab's API. A `maxd` from before
    /// [`crate::message::CONTAINER_TOKENS_SINCE`] leaves it out, which
    /// reads as the defaults.
    #[serde(
        default,
        skip_serializing_if = "crate::gitlab::ContainerTokenSettings::is_default"
    )]
    pub gitlab_containers: crate::gitlab::ContainerTokenSettings,
    /// Whether this device saves the files of an agent's checkout before and
    /// after each turn, how large a checkout it saves, and how long and how
    /// much it keeps. A `maxd` from before
    /// [`crate::message::SAVED_FILES_SINCE`] leaves it out and saves none.
    #[serde(
        default,
        skip_serializing_if = "crate::saves::SavedFilesSettings::is_default"
    )]
    pub saved_files: crate::saves::SavedFilesSettings,
    /// The folder that new checkouts go in when a move makes one here,
    /// absolute or starting with `~`, or none for the one your other
    /// checkouts are in. A
    /// `maxd` from before [`crate::message::MOVE_MAKES_SINCE`] leaves it
    /// out, and makes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub checkout_folder: Option<String>,
    /// Whether each agent CLI updates by itself, the versions it leaves
    /// out, and when an idle agent on an old one moves to the new. A `maxd`
    /// from before [`crate::message::CLI_UPDATES_SINCE`] leaves it out and
    /// updates none by itself, though it reads as the defaults here. Its
    /// [`DeviceSettings::tool_updates`] say which it may update.
    #[serde(default, skip_serializing_if = "CliUpdates::is_default")]
    pub cli_updates: CliUpdates,
    /// Whether this device shows the Codex sessions that run in the ChatGPT
    /// desktop app, as it shows those in terminals and editors. Chats in no
    /// project never show. A `maxd` from before
    /// [`crate::message::CHATGPT_SESSIONS_SINCE`] leaves it out, and shows
    /// none on a Mac.
    #[serde(default = "yes")]
    pub chatgpt_sessions: bool,
    /// When worktrees with finished work go from this device, and how much
    /// of that happens by itself. A `maxd` from before
    /// [`crate::message::CLEAN_UP_SINCE`] leaves it out and removes none. A
    /// setting of its own, so an older app saving [`Self::worktrees`] can't
    /// turn it back on.
    #[serde(
        default,
        skip_serializing_if = "crate::clean_up::CleanUpSettings::is_default"
    )]
    pub clean_up: crate::clean_up::CleanUpSettings,
    /// Days the files in an agent's conversation stay on this device once
    /// the agent has left the sidebar, from 1 to
    /// [`ATTACHMENT_MAX_DAYS`], or 0 to keep them forever. They're the ones
    /// you attached, and the pictures and pages it showed. A `maxd` from
    /// before [`crate::message::ATTACHMENT_DAYS_SINCE`] leaves it out and
    /// keeps them all.
    #[serde(default = "default_attachment_days")]
    pub attachment_days: u16,
    /// The resets you noted on this device's Claude accounts, one note for
    /// each account at most. Claude Code tells other programs nothing about
    /// the resets it holds, so these are your word for it. A `maxd` from
    /// before [`crate::message::CLAUDE_RESETS_SINCE`] leaves it out and
    /// keeps none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reset_notes: Vec<ResetNote>,
    /// Whether the branch that a new worktree starts from is fetched first,
    /// so an agent starts from the remote's newest commit. A `maxd` from
    /// before [`crate::message::FETCHED_WORKTREES_SINCE`] leaves it out and
    /// fetches none. A setting of its own, so an older app saving
    /// [`Self::worktrees`] can't turn it back on.
    #[serde(default = "yes")]
    pub fetch_worktrees: bool,
    /// Which notifications of this device's agents reach you, and whether
    /// an agent may start one whose don't. A `maxd` from before
    /// [`crate::message::QUIET_AGENTS_SINCE`] leaves it out and passes every
    /// one on, though it reads as the defaults here.
    #[serde(default, skip_serializing_if = "NotifySettings::is_default")]
    pub notify: NotifySettings,
    /// The priority list this device's agents go by, and its rules. A
    /// `maxd` from before [`crate::message::ROUTING_SINCE`] leaves it out
    /// and moves no agent.
    #[serde(default, skip_serializing_if = "unrouted")]
    pub routing: Box<RoutingSettings>,
}

impl DeviceSettings {
    /// What makes `old` into these settings, or every setting when there's
    /// no `old`. Naming each field here means a new one won't compile until
    /// it has a change.
    #[must_use]
    pub fn changes_from(&self, old: Option<&Self>) -> Vec<DeviceSettingChange> {
        use DeviceSettingChange as Change;
        let Self {
            device: _,
            default_permission,
            workspace_network,
            workspace_pool,
            auto_settle_days,
            snooze_at_limit,
            continue_claude_at_limit,
            continue_codex_at_limit,
            claude_effort,
            codex_effort,
            claude_compact_at,
            codex_compact_at,
            placement,
            tool_updates,
            cursor_usage,
            keep_awake,
            test_hosts,
            skill_library,
            network,
            idle_release_minutes,
            memory_items,
            history_mib,
            claude_setup_token,
            shell_integration,
            read_other_agents,
            every_project,
            dispatcher_acts,
            chat_gap_minutes,
            reset_notice_hours,
            claude_artifacts,
            local_models,
            windows_shell,
            agent_limits,
            pictures,
            missing_access,
            unmarked_work,
            actions,
            run_gates,
            gitlab,
            workflow_quiet_minutes,
            worktrees,
            agent_guidance,
            remembered_addresses,
            move_limits,
            repeat_alert_minutes,
            gitlab_containers,
            saved_files,
            checkout_folder,
            cli_updates,
            chatgpt_sessions,
            clean_up,
            attachment_days,
            reset_notes,
            fetch_worktrees,
            notify,
            routing,
        } = self;
        let differs = |same: &dyn Fn(&Self) -> bool| old.is_none_or(|old| !same(old));
        let mut changes = Vec::new();
        if differs(&|old| old.default_permission == *default_permission) {
            changes.push(Change::DefaultPermission {
                value: *default_permission,
            });
        }
        if differs(&|old| old.workspace_network == *workspace_network) {
            changes.push(Change::WorkspaceNetwork {
                value: workspace_network.clone(),
            });
        }
        if differs(&|old| old.workspace_pool == *workspace_pool) {
            changes.push(Change::WorkspacePool {
                value: workspace_pool.clone(),
            });
        }
        if differs(&|old| old.auto_settle_days == *auto_settle_days) {
            changes.push(Change::AutoSettleDays {
                value: *auto_settle_days,
            });
        }
        if differs(&|old| old.snooze_at_limit == *snooze_at_limit) {
            changes.push(Change::SnoozeAtLimit {
                value: *snooze_at_limit,
            });
        }
        if differs(&|old| old.continue_claude_at_limit == *continue_claude_at_limit) {
            changes.push(Change::ContinueClaudeAtLimit {
                value: *continue_claude_at_limit,
            });
        }
        if differs(&|old| old.continue_codex_at_limit == *continue_codex_at_limit) {
            changes.push(Change::ContinueCodexAtLimit {
                value: *continue_codex_at_limit,
            });
        }
        if differs(&|old| old.claude_effort == *claude_effort) {
            changes.push(Change::ClaudeEffort {
                value: claude_effort.clone(),
            });
        }
        if differs(&|old| old.codex_effort == *codex_effort) {
            changes.push(Change::CodexEffort {
                value: codex_effort.clone(),
            });
        }
        if differs(&|old| old.claude_compact_at == *claude_compact_at) {
            changes.push(Change::ClaudeCompactAt {
                value: *claude_compact_at,
            });
        }
        if differs(&|old| old.codex_compact_at == *codex_compact_at) {
            changes.push(Change::CodexCompactAt {
                value: *codex_compact_at,
            });
        }
        if differs(&|old| old.placement == *placement) {
            changes.push(Change::Placement { value: *placement });
        }
        if differs(&|old| old.tool_updates == *tool_updates) {
            changes.push(Change::ToolUpdates {
                value: tool_updates.clone(),
            });
        }
        if differs(&|old| old.cursor_usage == *cursor_usage) {
            changes.push(Change::CursorUsage {
                value: *cursor_usage,
            });
        }
        if differs(&|old| old.keep_awake == *keep_awake) {
            changes.push(Change::KeepAwake { value: *keep_awake });
        }
        if differs(&|old| old.test_hosts == *test_hosts) {
            changes.push(Change::TestHosts {
                value: test_hosts.clone(),
            });
        }
        if differs(&|old| old.skill_library == *skill_library) {
            changes.push(Change::SkillLibrary {
                value: *skill_library,
            });
        }
        if differs(&|old| old.network == *network) {
            changes.push(Change::Network { value: *network });
        }
        if differs(&|old| old.idle_release_minutes == *idle_release_minutes) {
            changes.push(Change::IdleReleaseMinutes {
                value: *idle_release_minutes,
            });
        }
        if differs(&|old| old.memory_items == *memory_items) {
            changes.push(Change::MemoryItems {
                value: *memory_items,
            });
        }
        if differs(&|old| old.history_mib == *history_mib) {
            changes.push(Change::HistoryMib {
                value: *history_mib,
            });
        }
        if differs(&|old| old.claude_setup_token == *claude_setup_token) {
            changes.push(Change::ClaudeSetupToken {
                value: *claude_setup_token,
            });
        }
        if differs(&|old| old.shell_integration == *shell_integration) {
            changes.push(Change::ShellIntegration {
                value: *shell_integration,
            });
        }
        if differs(&|old| old.read_other_agents == *read_other_agents) {
            changes.push(Change::ReadOtherAgents {
                value: *read_other_agents,
            });
        }
        if differs(&|old| old.every_project == *every_project) {
            changes.push(Change::EveryProject {
                value: *every_project,
            });
        }
        if differs(&|old| old.dispatcher_acts == *dispatcher_acts) {
            changes.push(Change::DispatcherActs {
                value: *dispatcher_acts,
            });
        }
        if differs(&|old| old.claude_artifacts == *claude_artifacts) {
            changes.push(Change::ClaudeArtifacts {
                value: *claude_artifacts,
            });
        }
        if differs(&|old| old.chat_gap_minutes == *chat_gap_minutes) {
            changes.push(Change::ChatGapMinutes {
                value: *chat_gap_minutes,
            });
        }
        if differs(&|old| old.reset_notice_hours == *reset_notice_hours) {
            changes.push(Change::ResetNoticeHours {
                value: *reset_notice_hours,
            });
        }
        if differs(&|old| old.local_models == *local_models) {
            changes.push(Change::LocalModels {
                value: local_models.clone(),
            });
        }
        if differs(&|old| old.windows_shell == *windows_shell) {
            changes.push(Change::WindowsShell {
                value: *windows_shell,
            });
        }
        if differs(&|old| old.agent_limits == *agent_limits) {
            changes.push(Change::AgentLimits {
                value: agent_limits.clone(),
            });
        }
        if differs(&|old| old.pictures == *pictures) {
            changes.push(Change::Pictures {
                value: pictures.clone(),
            });
        }
        if differs(&|old| old.missing_access == *missing_access) {
            changes.push(Change::MissingAccess {
                value: *missing_access,
            });
        }
        if differs(&|old| old.unmarked_work == *unmarked_work) {
            changes.push(Change::UnmarkedWork {
                value: *unmarked_work,
            });
        }
        if differs(&|old| old.actions == *actions) {
            changes.push(Change::Actions {
                value: actions.clone(),
            });
        }
        if differs(&|old| old.run_gates == *run_gates) {
            changes.push(Change::RunGates {
                value: run_gates.clone(),
            });
        }
        if differs(&|old| old.gitlab == *gitlab) {
            changes.push(Change::Gitlab {
                value: gitlab.clone(),
            });
        }
        if differs(&|old| old.workflow_quiet_minutes == *workflow_quiet_minutes) {
            changes.push(Change::WorkflowQuietMinutes {
                value: *workflow_quiet_minutes,
            });
        }
        if differs(&|old| old.worktrees == *worktrees) {
            changes.push(Change::Worktrees {
                value: worktrees.clone(),
            });
        }
        if differs(&|old| old.agent_guidance == *agent_guidance) {
            changes.push(Change::AgentGuidance {
                value: *agent_guidance,
            });
        }
        if differs(&|old| old.remembered_addresses == *remembered_addresses) {
            changes.push(Change::RememberedAddresses {
                value: *remembered_addresses,
            });
        }
        if differs(&|old| old.move_limits == *move_limits) {
            changes.push(Change::MoveLimits {
                value: *move_limits,
            });
        }
        if differs(&|old| old.repeat_alert_minutes == *repeat_alert_minutes) {
            changes.push(Change::RepeatAlertMinutes {
                value: *repeat_alert_minutes,
            });
        }
        if differs(&|old| old.gitlab_containers == *gitlab_containers) {
            changes.push(Change::GitlabContainers {
                value: *gitlab_containers,
            });
        }
        if differs(&|old| old.saved_files == *saved_files) {
            changes.push(Change::SavedFiles {
                value: *saved_files,
            });
        }
        if differs(&|old| old.checkout_folder == *checkout_folder) {
            changes.push(Change::CheckoutFolder {
                value: checkout_folder.clone(),
            });
        }
        // After the ticks, so the modes win where both differ.
        if differs(&|old| old.cli_updates == *cli_updates) {
            changes.push(Change::CliUpdates {
                value: cli_updates.clone(),
            });
        }
        if differs(&|old| old.chatgpt_sessions == *chatgpt_sessions) {
            changes.push(Change::ChatgptSessions {
                value: *chatgpt_sessions,
            });
        }
        if differs(&|old| old.clean_up == *clean_up) {
            changes.push(Change::CleanUp { value: *clean_up });
        }
        if differs(&|old| old.attachment_days == *attachment_days) {
            changes.push(Change::AttachmentDays {
                value: *attachment_days,
            });
        }
        if differs(&|old| old.reset_notes == *reset_notes) {
            changes.push(Change::ResetNotes {
                value: reset_notes.clone(),
            });
        }
        if differs(&|old| old.fetch_worktrees == *fetch_worktrees) {
            changes.push(Change::FetchWorktrees {
                value: *fetch_worktrees,
            });
        }
        if differs(&|old| old.notify == *notify) {
            changes.push(Change::Notify {
                value: notify.clone(),
            });
        }
        if differs(&|old| old.routing == *routing) {
            changes.push(Change::Routing {
                value: (**routing).clone(),
            });
        }
        changes
    }

    /// Applies one change.
    pub fn change(&mut self, change: DeviceSettingChange) {
        match change {
            DeviceSettingChange::DefaultPermission { value } => self.default_permission = value,
            DeviceSettingChange::WorkspaceNetwork { value } => self.workspace_network = value,
            DeviceSettingChange::WorkspacePool { value } => self.workspace_pool = value,
            DeviceSettingChange::AutoSettleDays { value } => self.auto_settle_days = value,
            DeviceSettingChange::SnoozeAtLimit { value } => self.snooze_at_limit = value,
            DeviceSettingChange::ContinueClaudeAtLimit { value } => {
                self.continue_claude_at_limit = value;
            }
            DeviceSettingChange::ContinueCodexAtLimit { value } => {
                self.continue_codex_at_limit = value;
            }
            DeviceSettingChange::ClaudeEffort { value } => self.claude_effort = value,
            DeviceSettingChange::CodexEffort { value } => self.codex_effort = value,
            DeviceSettingChange::ClaudeCompactAt { value } => self.claude_compact_at = value,
            DeviceSettingChange::CodexCompactAt { value } => self.codex_compact_at = value,
            DeviceSettingChange::Placement { value } => self.placement = value,
            DeviceSettingChange::ToolUpdates { value } => {
                self.cli_updates.take_ticks(&value);
                self.normalize_tool_updates();
            }
            DeviceSettingChange::CursorUsage { value } => self.cursor_usage = value,
            DeviceSettingChange::KeepAwake { value } => self.keep_awake = value,
            DeviceSettingChange::TestHosts { value } => self.test_hosts = value,
            DeviceSettingChange::SkillLibrary { value } => self.skill_library = value,
            DeviceSettingChange::Network { value } => self.network = value,
            DeviceSettingChange::IdleReleaseMinutes { value } => self.idle_release_minutes = value,
            DeviceSettingChange::MemoryItems { value } => self.memory_items = value,
            DeviceSettingChange::HistoryMib { value } => self.history_mib = value,
            DeviceSettingChange::ClaudeSetupToken { value } => self.claude_setup_token = value,
            DeviceSettingChange::ShellIntegration { value } => self.shell_integration = value,
            DeviceSettingChange::ReadOtherAgents { value } => self.read_other_agents = value,
            DeviceSettingChange::EveryProject { value } => self.every_project = value,
            DeviceSettingChange::DispatcherActs { value } => self.dispatcher_acts = value,
            DeviceSettingChange::ClaudeArtifacts { value } => self.claude_artifacts = value,
            DeviceSettingChange::ChatGapMinutes { value } => self.chat_gap_minutes = value,
            DeviceSettingChange::ResetNoticeHours { value } => self.reset_notice_hours = value,
            DeviceSettingChange::LocalModels { value } => self.local_models = value,
            DeviceSettingChange::WindowsShell { value } => self.windows_shell = value,
            DeviceSettingChange::AgentLimits { value } => self.agent_limits = value,
            DeviceSettingChange::Pictures { value } => self.pictures = value,
            DeviceSettingChange::MissingAccess { value } => self.missing_access = value,
            DeviceSettingChange::UnmarkedWork { value } => self.unmarked_work = value,
            DeviceSettingChange::Actions { value } => self.actions = value,
            DeviceSettingChange::RunGates { value } => self.run_gates = value,
            DeviceSettingChange::Gitlab { value } => self.gitlab = value,
            DeviceSettingChange::WorkflowQuietMinutes { value } => {
                self.workflow_quiet_minutes = value;
            }
            DeviceSettingChange::Worktrees { value } => self.worktrees = value,
            DeviceSettingChange::AgentGuidance { value } => self.agent_guidance = value,
            DeviceSettingChange::ChatgptSessions { value } => self.chatgpt_sessions = value,
            DeviceSettingChange::RememberedAddresses { value } => {
                self.remembered_addresses = value;
            }
            DeviceSettingChange::MoveLimits { value } => self.move_limits = value,
            DeviceSettingChange::RepeatAlertMinutes { value } => {
                self.repeat_alert_minutes = value;
            }
            DeviceSettingChange::GitlabContainers { value } => self.gitlab_containers = value,
            DeviceSettingChange::SavedFiles { value } => self.saved_files = value,
            DeviceSettingChange::CheckoutFolder { value } => self.checkout_folder = value,
            DeviceSettingChange::CliUpdates { value } => {
                self.cli_updates = value;
                self.normalize_tool_updates();
            }
            DeviceSettingChange::CleanUp { value } => self.clean_up = value,
            DeviceSettingChange::AttachmentDays { value } => self.attachment_days = value,
            DeviceSettingChange::ResetNotes { value } => self.reset_notes = value,
            DeviceSettingChange::FetchWorktrees { value } => self.fetch_worktrees = value,
            DeviceSettingChange::Notify { value } => self.notify = value,
            DeviceSettingChange::Routing { value } => *self.routing = value,
        }
    }

    /// Brings [`DeviceSettings::tool_updates`] in line with the modes. A
    /// `maxd` calls it on its own settings when it loads or takes them
    /// whole. Settings from another device keep what it sent, since those of
    /// an older `maxd` have only the ticks.
    pub fn normalize_tool_updates(&mut self) {
        self.tool_updates = self.cli_updates.ticked();
    }

    /// The settings with each value `maxd` keeps to a range brought into
    /// it, so a value out of range is taken as the nearest one in range.
    #[must_use]
    pub fn clamped(mut self) -> Self {
        self.memory_items = items_in_range(self.memory_items);
        self.history_mib = mib_in_range(self.history_mib);
        self.actions = self.actions.in_range();
        self.run_gates = self.run_gates.in_range();
        self.gitlab = self.gitlab.in_range();
        self.worktrees = self.worktrees.in_range();
        self.move_limits = self.move_limits.in_range();
        self.saved_files = self.saved_files.in_range();
        self.clean_up = self.clean_up.in_range();
        self.attachment_days = self.attachment_days.min(ATTACHMENT_MAX_DAYS);
        self.workflow_quiet_minutes = self.workflow_quiet_minutes.min(WORKFLOW_QUIET_MAX_MINUTES);
        self.remembered_addresses = self.remembered_addresses.in_range();
        self.repeat_alert_minutes = self.repeat_alert_minutes.min(REPEAT_ALERT_MAX_MINUTES);
        self.gitlab_containers = self.gitlab_containers.in_range();
        self.routing = Box::new(self.routing.in_range());
        self.checkout_folder = self
            .checkout_folder
            .map(|folder| folder.trim().to_owned())
            .filter(|folder| !folder.is_empty());
        self
    }

    /// Whether an agent of `vendor` carries on after a usage limit when its
    /// own switch is left alone. Only Claude Code and Codex say when a limit
    /// resets, so other vendors never do.
    #[must_use]
    pub fn continues_at_limit(&self, vendor: Vendor) -> bool {
        match vendor {
            Vendor::Claude => self.continue_claude_at_limit,
            Vendor::Codex => self.continue_codex_at_limit,
            _ => false,
        }
    }

    /// The effort level a new agent of `vendor` starts at, or none for its
    /// model's default. Only Claude Code and Codex take one.
    #[must_use]
    pub fn default_effort(&self, vendor: Vendor) -> Option<&str> {
        match vendor {
            Vendor::Claude => self.claude_effort.as_deref(),
            Vendor::Codex => self.codex_effort.as_deref(),
            _ => None,
        }
    }

    /// The context size in tokens at which an agent of `vendor` compacts
    /// when it has no choice of its own, or none for its model's own
    /// point. Only Claude Code and Codex take one.
    #[must_use]
    pub fn compact_at(&self, vendor: Vendor) -> Option<u32> {
        match vendor {
            Vendor::Claude => compact_tokens(self.claude_compact_at),
            Vendor::Codex => compact_tokens(self.codex_compact_at),
            _ => None,
        }
    }

    /// How many of each agent's newest items stay in memory.
    #[must_use]
    pub fn items_in_memory(&self) -> usize {
        usize::from(items_in_range(self.memory_items))
    }

    /// The most bytes of each agent's history kept, or none for no limit.
    #[must_use]
    pub fn history_bytes(&self) -> Option<u64> {
        match mib_in_range(self.history_mib) {
            0 => None,
            mib => Some(u64::from(mib) << 20),
        }
    }

    /// How long a dispatcher chat waits before your next request starts a
    /// fresh one, or none for never.
    #[must_use]
    pub fn chat_gap(&self) -> Option<std::time::Duration> {
        match self.chat_gap_minutes {
            0 => None,
            minutes => Some(std::time::Duration::from_secs(u64::from(minutes) * 60)),
        }
    }

    /// How long a workflow run that may run without its agents goes
    /// without a change before it shows as having no updates, or none for
    /// never.
    #[must_use]
    pub fn workflow_quiet(&self) -> Option<std::time::Duration> {
        match self.workflow_quiet_minutes.min(WORKFLOW_QUIET_MAX_MINUTES) {
            0 => None,
            minutes => Some(std::time::Duration::from_secs(u64::from(minutes) * 60)),
        }
    }

    /// How long an alert that repeats an agent's last one word for word
    /// stays quiet, in milliseconds, or none when every one shows.
    #[must_use]
    pub fn repeat_alert_ms(&self) -> Option<u64> {
        match self.repeat_alert_minutes.min(REPEAT_ALERT_MAX_MINUTES) {
            0 => None,
            minutes => Some(u64::from(minutes) * 60 * 1000),
        }
    }
}

impl DeviceSettingChange {
    /// The first protocol version whose `maxd` reads this change.
    #[must_use]
    pub fn since(&self) -> u32 {
        match self {
            Self::ClaudeEffort { .. } | Self::CodexEffort { .. } => crate::message::EFFORT_SINCE,
            Self::ClaudeCompactAt { .. } | Self::CodexCompactAt { .. } => {
                crate::message::COMPACT_AT_SINCE
            }
            Self::ClaudeSetupToken { .. } => crate::message::SETUP_TOKENS_SINCE,
            Self::ShellIntegration { .. } => crate::message::SHELL_MARKS_SINCE,
            Self::ReadOtherAgents { .. } => crate::message::READ_RIGHTS_SINCE,
            Self::EveryProject { .. } => crate::message::OWN_PROJECTS_SINCE,
            Self::DispatcherActs { .. } => crate::message::DISPATCHER_ADMIN_SINCE,
            Self::ClaudeArtifacts { .. } => crate::message::ARTIFACTS_SINCE,
            Self::ChatGapMinutes { .. } => crate::message::DISPATCHER_CHATS_SINCE,
            Self::ResetNoticeHours { .. } => crate::message::RESET_NOTICE_SINCE,
            Self::LocalModels { .. } => crate::message::LOCAL_MODELS_SINCE,
            Self::WindowsShell { .. } => crate::message::WINDOWS_SHELL_SINCE,
            Self::AgentLimits { .. } => crate::message::AGENT_LIMITS_SINCE,
            Self::Pictures { .. } => crate::message::PICTURE_SETTINGS_SINCE,
            Self::MissingAccess { .. } => crate::message::ACCESS_ASK_SINCE,
            Self::UnmarkedWork { .. } => crate::message::STATUSES_SINCE,
            Self::Actions { .. } => crate::message::ACTIONS_SINCE,
            Self::RunGates { .. } => crate::message::RUN_GATES_SINCE,
            Self::Gitlab { .. } => crate::message::GITLAB_SINCE,
            Self::WorkflowQuietMinutes { .. } => crate::message::RUN_STALLS_SINCE,
            Self::Worktrees { .. } => crate::message::WORKTREES_SINCE,
            Self::AgentGuidance { .. } => crate::message::GUIDANCE_SINCE,
            Self::ChatgptSessions { .. } => crate::message::CHATGPT_SESSIONS_SINCE,
            Self::RememberedAddresses { .. } => crate::message::REMEMBERED_ADDRESSES_SINCE,
            Self::MoveLimits { .. } => crate::message::MOVE_SELF_SINCE,
            Self::RepeatAlertMinutes { .. } => crate::message::TURN_ENDS_SINCE,
            Self::GitlabContainers { .. } => crate::message::CONTAINER_TOKENS_SINCE,
            Self::SavedFiles { .. } => crate::message::SAVED_FILES_SINCE,
            Self::CheckoutFolder { .. } => crate::message::MOVE_MAKES_SINCE,
            Self::CliUpdates { .. } => crate::message::CLI_UPDATES_SINCE,
            Self::CleanUp { .. } => crate::message::CLEAN_UP_SINCE,
            Self::AttachmentDays { .. } => crate::message::ATTACHMENT_DAYS_SINCE,
            Self::ResetNotes { .. } => crate::message::CLAUDE_RESETS_SINCE,
            Self::FetchWorktrees { .. } => crate::message::FETCHED_WORKTREES_SINCE,
            Self::Notify { .. } => crate::message::QUIET_AGENTS_SINCE,
            Self::Routing { .. } => crate::message::ROUTING_SINCE,
            _ => 26,
        }
    }
}

/// `items` brought into [`MEMORY_ITEMS`].
fn items_in_range(items: u16) -> u16 {
    items.clamp(MEMORY_ITEMS.0, MEMORY_ITEMS.1)
}

/// `mib` brought into [`HISTORY_MIB`], with 0 left as no limit.
fn mib_in_range(mib: u16) -> u16 {
    match mib {
        0 => 0,
        mib => mib.clamp(HISTORY_MIB.0, HISTORY_MIB.1),
    }
}

/// One setting to change in a device's [`DeviceSettings`], which leaves the
/// others as the device has them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "field", rename_all = "snake_case")]
pub enum DeviceSettingChange {
    /// See [`DeviceSettings::default_permission`].
    DefaultPermission {
        /// What it becomes.
        value: PermissionMode,
    },
    /// See [`DeviceSettings::workspace_network`].
    WorkspaceNetwork {
        /// What it becomes.
        value: Option<String>,
    },
    /// See [`DeviceSettings::workspace_pool`].
    WorkspacePool {
        /// What it becomes.
        value: Option<String>,
    },
    /// See [`DeviceSettings::auto_settle_days`].
    AutoSettleDays {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::snooze_at_limit`].
    SnoozeAtLimit {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::continue_claude_at_limit`].
    ContinueClaudeAtLimit {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::continue_codex_at_limit`].
    ContinueCodexAtLimit {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::claude_effort`].
    ClaudeEffort {
        /// What it becomes.
        value: Option<String>,
    },
    /// See [`DeviceSettings::codex_effort`].
    CodexEffort {
        /// What it becomes.
        value: Option<String>,
    },
    /// See [`DeviceSettings::claude_compact_at`].
    ClaudeCompactAt {
        /// What it becomes.
        value: u32,
    },
    /// See [`DeviceSettings::codex_compact_at`].
    CodexCompactAt {
        /// What it becomes.
        value: u32,
    },
    /// See [`DeviceSettings::placement`].
    Placement {
        /// What it becomes.
        value: Placement,
    },
    /// See [`DeviceSettings::tool_updates`].
    ToolUpdates {
        /// What it becomes.
        value: Vec<Tool>,
    },
    /// See [`DeviceSettings::cursor_usage`].
    CursorUsage {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::keep_awake`].
    KeepAwake {
        /// What it becomes.
        value: KeepAwake,
    },
    /// See [`DeviceSettings::test_hosts`].
    TestHosts {
        /// What it becomes.
        value: TestHostSettings,
    },
    /// See [`DeviceSettings::skill_library`].
    SkillLibrary {
        /// What it becomes.
        value: Option<bool>,
    },
    /// See [`DeviceSettings::network`].
    Network {
        /// What it becomes.
        value: NetworkAccessSettings,
    },
    /// See [`DeviceSettings::idle_release_minutes`].
    IdleReleaseMinutes {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::memory_items`].
    MemoryItems {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::history_mib`].
    HistoryMib {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::claude_setup_token`].
    ClaudeSetupToken {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::shell_integration`].
    ShellIntegration {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::read_other_agents`].
    ReadOtherAgents {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::every_project`].
    EveryProject {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::dispatcher_acts`].
    DispatcherActs {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::claude_artifacts`].
    ClaudeArtifacts {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::chat_gap_minutes`].
    ChatGapMinutes {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::reset_notice_hours`].
    ResetNoticeHours {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::local_models`].
    LocalModels {
        /// What it becomes.
        value: Box<LocalModelSettings>,
    },
    /// See [`DeviceSettings::windows_shell`].
    WindowsShell {
        /// What it becomes.
        value: WindowsShell,
    },
    /// See [`DeviceSettings::agent_limits`].
    AgentLimits {
        /// What it becomes.
        value: crate::limits::AgentLimits,
    },
    /// See [`DeviceSettings::pictures`].
    Pictures {
        /// What it becomes.
        value: Box<crate::pictures::PictureSettings>,
    },
    /// See [`DeviceSettings::missing_access`].
    MissingAccess {
        /// What it becomes.
        value: MissingAccess,
    },
    /// See [`DeviceSettings::unmarked_work`].
    UnmarkedWork {
        /// What it becomes.
        value: UnmarkedWork,
    },
    /// See [`DeviceSettings::actions`].
    Actions {
        /// What it becomes.
        value: crate::actions::ActionSettings,
    },
    /// See [`DeviceSettings::run_gates`].
    RunGates {
        /// What it becomes.
        value: crate::run_gates::RunGateSettings,
    },
    /// See [`DeviceSettings::gitlab`].
    Gitlab {
        /// What it becomes.
        value: crate::gitlab::GitlabSettings,
    },
    /// See [`DeviceSettings::workflow_quiet_minutes`].
    WorkflowQuietMinutes {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::worktrees`].
    Worktrees {
        /// What it becomes.
        value: crate::worktrees::WorktreeSettings,
    },
    /// See [`DeviceSettings::agent_guidance`].
    AgentGuidance {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::remembered_addresses`].
    RememberedAddresses {
        /// What it becomes.
        value: crate::netaccess::RememberedAddresses,
    },
    /// See [`DeviceSettings::move_limits`].
    MoveLimits {
        /// What it becomes.
        value: crate::agents::MoveLimits,
    },
    /// See [`DeviceSettings::repeat_alert_minutes`].
    RepeatAlertMinutes {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::gitlab_containers`].
    GitlabContainers {
        /// What it becomes.
        value: crate::gitlab::ContainerTokenSettings,
    },
    /// See [`DeviceSettings::saved_files`].
    SavedFiles {
        /// What it becomes.
        value: crate::saves::SavedFilesSettings,
    },
    /// See [`DeviceSettings::checkout_folder`].
    CheckoutFolder {
        /// What it becomes.
        value: Option<String>,
    },
    /// See [`DeviceSettings::cli_updates`].
    CliUpdates {
        /// What they become.
        value: CliUpdates,
    },
    /// See [`DeviceSettings::chatgpt_sessions`].
    ChatgptSessions {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::clean_up`].
    CleanUp {
        /// What it becomes.
        value: crate::clean_up::CleanUpSettings,
    },
    /// See [`DeviceSettings::notify`].
    Notify {
        /// What they become.
        value: NotifySettings,
    },
    /// See [`DeviceSettings::routing`].
    Routing {
        /// What they become.
        value: RoutingSettings,
    },
    /// See [`DeviceSettings::fetch_worktrees`].
    FetchWorktrees {
        /// What it becomes.
        value: bool,
    },
    /// See [`DeviceSettings::attachment_days`].
    AttachmentDays {
        /// What it becomes.
        value: u16,
    },
    /// See [`DeviceSettings::reset_notes`].
    ResetNotes {
        /// What they become.
        value: Vec<ResetNote>,
    },
}

/// Resets you noted on a Claude account, as Claude's Usage page shows them.
/// Since [`crate::message::CLAUDE_RESETS_SINCE`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ResetNote {
    /// The account that has them.
    pub account: AccountId,
    /// How many there are.
    pub count: u32,
    /// When they expire, or none for never. The note goes then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub expires_at: Option<Timestamp>,
    /// When `maxd` saw one of the account's limits refilled, until you say
    /// whether that used one of these.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub refilled_at: Option<Timestamp>,
}

impl ResetNote {
    /// Whether it still stands at `now`: it has a reset that hasn't expired.
    #[must_use]
    pub fn stands(&self, now: Timestamp) -> bool {
        self.count > 0 && self.expires_at.is_none_or(|at| at > now)
    }
}

/// What `maxd` does when an agent needs access it doesn't have.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum MissingAccess {
    /// Holds the call and asks you on a card in the agent's feed.
    #[default]
    Ask,
    /// Refuses the call without asking.
    Refuse,
}

impl MissingAccess {
    /// Whether it asks you, as it does by default.
    #[must_use]
    pub fn is_ask(&self) -> bool {
        *self == Self::Ask
    }
}

/// How readily new agents go to a device when you don't pick one.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Placement {
    /// Picked first when it has room.
    Prefer,
    /// Picked by free CPU and memory.
    #[default]
    Normal,
}

/// When a Mac's `maxd` keeps it from idling to sleep.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum KeepAwake {
    /// On external power, or while an agent here is working.
    #[default]
    Charger,
    /// Whenever `maxd` runs.
    Always,
    /// While an agent here is working.
    Working,
    /// Never.
    Off,
}

/// The shell a Windows device starts for `!` commands and the terminal
/// drawer.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum WindowsShell {
    /// Git Bash when Git for Windows is installed, else PowerShell 7, else
    /// Windows PowerShell 5.1.
    #[default]
    Auto,
    /// Git Bash, from Git for Windows.
    GitBash,
    /// PowerShell 7, `pwsh.exe`.
    Pwsh,
    /// Windows PowerShell 5.1, `powershell.exe`, which comes with Windows.
    PowerShell,
}

impl WindowsShell {
    /// Whether it leaves the pick to `maxd`.
    #[must_use]
    pub fn is_auto(&self) -> bool {
        *self == Self::Auto
    }
}

/// What a background command or monitor an agent didn't mark with
/// `wait_on` counts as once its turn ends.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum UnmarkedWork {
    /// Left running for you, like a dev server: the agent is done, and
    /// says what still runs.
    #[default]
    LeftRunning,
    /// Waited on: the agent isn't done until it ends.
    Waiting,
}

impl UnmarkedWork {
    /// Whether it's the default.
    #[must_use]
    pub fn is_left_running(&self) -> bool {
        *self == Self::LeftRunning
    }
}

/// An agent CLI that MaxHQ can update.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    /// Claude Code.
    Claude,
    /// The Codex CLI.
    Codex,
    /// The Cursor CLI.
    Cursor,
}

/// U-8's default: agents settle after 5 idle days.
pub const DEFAULT_AUTO_SETTLE_DAYS: u16 = 5;

/// An idle agent's CLI stops after an hour unless you pick otherwise.
pub const DEFAULT_IDLE_RELEASE_MINUTES: u16 = 60;

/// A dispatcher chat takes your next request for 30 minutes after its last
/// message unless you pick otherwise.
pub const DEFAULT_CHAT_GAP_MINUTES: u16 = 30;

/// A notice goes a day before a banked reset expires unless you pick
/// otherwise.
pub const DEFAULT_RESET_NOTICE_HOURS: u16 = 24;

/// A workflow run that may run without its agents shows as having no
/// updates after an hour without a change unless you pick otherwise.
pub const DEFAULT_WORKFLOW_QUIET_MINUTES: u16 = 60;

/// The longest quiet period [`DeviceSettings::workflow_quiet_minutes`]
/// keeps: a week.
pub const WORKFLOW_QUIET_MAX_MINUTES: u16 = 7 * 24 * 60;

/// An alert that repeats an agent's last one word for word stays quiet for
/// 10 minutes unless you pick otherwise.
pub const DEFAULT_REPEAT_ALERT_MINUTES: u16 = 10;

/// The longest [`DeviceSettings::repeat_alert_minutes`] keeps: a day.
pub const REPEAT_ALERT_MAX_MINUTES: u16 = 24 * 60;

/// The files in a conversation stay for 90 days after its agent left the
/// sidebar unless you pick otherwise.
pub const DEFAULT_ATTACHMENT_DAYS: u16 = 90;

/// The most days [`DeviceSettings::attachment_days`] counts: ten years.
pub const ATTACHMENT_MAX_DAYS: u16 = 3650;

/// An agent keeps its newest 256 items in memory unless you pick otherwise.
pub const DEFAULT_MEMORY_ITEMS: u16 = 256;

/// The fewest and most items [`DeviceSettings::memory_items`] keeps.
pub const MEMORY_ITEMS: (u16, u16) = (64, 4096);

/// Agents compact at their model's own point, as their window fills,
/// unless you pick a smaller one.
pub const DEFAULT_COMPACT_AT: u32 = 0;

/// The smallest compaction point `maxd` sets, Claude Code's own minimum.
/// A smaller one reads as this.
pub const COMPACT_AT_MIN: u32 = 100_000;

/// An agent keeps 256 MiB of history unless you pick otherwise.
pub const DEFAULT_HISTORY_MIB: u16 = 256;

/// The least and most MiB [`DeviceSettings::history_mib`] keeps, besides 0
/// for no limit.
pub const HISTORY_MIB: (u16, u16) = (32, 4096);

/// True, for a setting that's on unless you turn it off.
pub(crate) fn yes() -> bool {
    true
}

fn default_auto_settle_days() -> u16 {
    DEFAULT_AUTO_SETTLE_DAYS
}

fn default_idle_release_minutes() -> u16 {
    DEFAULT_IDLE_RELEASE_MINUTES
}

fn default_chat_gap_minutes() -> u16 {
    DEFAULT_CHAT_GAP_MINUTES
}

fn default_reset_notice_hours() -> u16 {
    DEFAULT_RESET_NOTICE_HOURS
}

fn default_memory_items() -> u16 {
    DEFAULT_MEMORY_ITEMS
}

fn default_workflow_quiet_minutes() -> u16 {
    DEFAULT_WORKFLOW_QUIET_MINUTES
}

fn default_repeat_alert_minutes() -> u16 {
    DEFAULT_REPEAT_ALERT_MINUTES
}

fn default_attachment_days() -> u16 {
    DEFAULT_ATTACHMENT_DAYS
}

/// Whether a device's priority list is as it comes, which goes unsaid.
#[expect(clippy::borrowed_box, reason = "serde hands the field over as it is")]
fn unrouted(routing: &Box<RoutingSettings>) -> bool {
    routing.is_default()
}

fn default_compact_at() -> u32 {
    DEFAULT_COMPACT_AT
}

fn default_history_mib() -> u16 {
    DEFAULT_HISTORY_MIB
}

/// A vendor login on one device, such as a `CLAUDE_CONFIG_DIR` or `CODEX_HOME`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Account {
    /// Stable across logins and plan changes.
    pub id: AccountId,
    /// The device whose config folder holds the login.
    pub device: DeviceId,
    /// Which vendor the login is for.
    pub vendor: Vendor,
    /// Your name for it, such as "Personal".
    pub label: String,
    /// How the login works.
    #[serde(default)]
    pub login: LoginKind,
    /// The Mac account a token or sign-in account stands for, so the app
    /// can show them as one.
    pub origin: Option<AccountId>,
    /// The `CLAUDE_CONFIG_DIR` or `CODEX_HOME` that holds the login, as an
    /// absolute path on the device. For a token or sign-in account it names
    /// the folder inside containers. Empty for a local ACP command.
    pub config_dir: String,
    /// The login's email, as the vendor's CLI reports it.
    pub email: Option<String>,
    /// The organization the login belongs to, when the vendor reports one.
    pub organization: Option<String>,
    /// The plan as the vendor's CLI reports it, such as "max" or "plus".
    /// The app shows what it's told and never guesses.
    pub plan: Option<String>,
    /// The models the login can run. Empty until a held CLI for it has
    /// reported them.
    pub models: Vec<ModelChoice>,
    /// The last good usage check. Unset until one succeeds, so the app never
    /// shows limits it hasn't read.
    pub usage: Option<Usage>,
    /// The last check that failed, when it's newer than the last good one.
    pub usage_failure: Option<UsageFailure>,
    /// What a local ACP command said it can do, the last time it started.
    /// Unset for every other account.
    #[serde(default)]
    pub acp: Option<AcpFeatures>,
    /// The model server a [`LoginKind::ModelServer`] account runs on.
    /// Unset for every other account, and from a `maxd` from before
    /// [`crate::message::LOCAL_MODELS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_server: Option<ModelServerId>,
    /// The last notice the account's device sent before one of its banked
    /// resets expires, so the app can show it too. Unset until one goes in
    /// this run of `maxd`, and from a `maxd` from before
    /// [`crate::message::RESET_NOTICE_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_notice: Option<ResetNotice>,
    /// The version of the CLI that listed `models`. Unset when it didn't
    /// say, and from a `maxd` from before
    /// [`crate::message::CLI_UPDATES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub models_version: Option<String>,
    /// Whether what runs here costs money by use, as with an API key or a
    /// cloud service, rather than being part of a plan or running on
    /// hardware you own. Unset when the sign-in doesn't tell, and from a
    /// `maxd` from before [`crate::message::ROUTING_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub by_use: Option<bool>,
}

/// A notice that one of an account's banked resets expires soon. Since
/// protocol 80.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct ResetNotice {
    /// When the reset expires.
    pub expires_at: Timestamp,
    /// How many hours ahead the notice went, as
    /// [`DeviceSettings::reset_notice_hours`] said then.
    pub hours: u16,
}

/// How an account logs in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum LoginKind {
    /// The CLI's own login in its config folder, as in M2.
    #[default]
    ConfigDir,
    /// W-5. A Claude setup-token the device keeps and hands to each launch.
    SetupToken,
    /// W-5. The device's own Sign in with ChatGPT session, which `maxd`
    /// brokers to Codex.
    ChatGptSignIn,
    /// A Cursor user API key the device keeps and hands to each launch.
    CursorApiKey,
    /// A local ACP command, which signs in through its own CLI.
    AcpCommand,
    /// A model server, local or at a URL, that Claude Code runs on with
    /// no Claude login, quota or sign-in. Its account names the server in
    /// [`Account::model_server`], and every client shows its agents as
    /// Local, never as Claude. Since
    /// [`crate::message::LOCAL_MODELS_SINCE`]: an older client leaves the
    /// whole account out.
    ModelServer,
}

/// An account's rate limits as the vendor last reported them.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Usage {
    /// When the vendor reported these numbers, which can be earlier than
    /// when `maxd` read them from a cache.
    pub checked_at: Timestamp,
    /// Where the numbers came from.
    pub source: UsageSource,
    /// Every limit, the account's own first, shortest window first.
    pub windows: Vec<UsageWindow>,
    /// How many rate-limit resets Codex holds banked for the account,
    /// which [`crate::message::ClientMessage::UseResetCredit`] spends.
    /// Unset for other vendors, when Codex didn't say, and from a `maxd`
    /// from before [`crate::message::RESET_CREDITS_SINCE`]. Since
    /// protocol 58.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_credits: Option<u32>,
    /// When each banked reset Codex listed expires, soonest first, with
    /// `None` for one that never expires. Codex may list fewer than
    /// [`Self::reset_credits`] and says nothing of the rest. Unset when
    /// `maxd` hasn't read the list for the count shown, for other vendors,
    /// and from a `maxd` from before [`crate::message::RESET_EXPIRY_SINCE`].
    /// Since protocol 72.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_credit_expiry: Option<Vec<Option<Timestamp>>>,
}

/// Where a usage reading came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum UsageSource {
    /// The figures Claude Code keeps in `.claude.json` after its own check.
    ClaudeCache,
    /// A `get_usage` control request to a short-lived `claude` process.
    ClaudeProbe,
    /// `account/rateLimits/read` from `codex app-server`.
    CodexAppServer,
    /// The rate limits a Codex session wrote to its rollout file.
    CodexRollout,
    /// Cursor's dashboard, asked for the current billing cycle.
    CursorDashboard,
}

/// One usage limit, such as a 5-hour or a weekly window, or a month of a
/// plan's billing cycle.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UsageWindow {
    /// Unset for the account's own limits. Set for a limit that covers part
    /// of it, such as one model's weekly limit or a Codex limit other than
    /// `codex`. A billing cycle's parts are `auto`, `api` and `on_demand`.
    pub scope: Option<String>,
    /// What the vendor calls the limit a scope names, such as Codex's
    /// "Codex Mini". Unset when the vendor gives it no name, and left out by
    /// a `maxd` from before protocol 51.
    #[serde(default)]
    pub name: Option<String>,
    /// The window's length. 300 is the 5-hour window and 10080 the weekly
    /// one. A billing cycle has no fixed length and sends 0.
    pub window_minutes: u32,
    /// Whether the window rolls or follows the billing cycle. A `maxd` from
    /// before billing cycles leaves this out.
    #[serde(default)]
    pub period: UsagePeriod,
    /// How much of the limit is used, from 0 to 100.
    pub used_percent: f64,
    /// When the window resets, if the vendor said.
    pub resets_at: Option<Timestamp>,
    /// What a limit set in money has spent, such as Cursor's on-demand
    /// spend. `used_percent` is the same figure as a share of the limit.
    #[serde(default)]
    pub spend: Option<UsageSpend>,
}

/// How a usage window moves.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum UsagePeriod {
    /// It covers the last `window_minutes`, as Claude's and Codex's do.
    #[default]
    Rolling,
    /// It covers the plan's billing cycle and resets when the cycle ends.
    BillingCycle,
}

/// Money spent against a limit, in US cents.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UsageSpend {
    /// What's been spent.
    pub used_cents: u32,
    /// The most it may spend.
    pub limit_cents: u32,
}

/// A usage check that didn't work.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UsageFailure {
    /// When the check ran.
    pub at: Timestamp,
    /// What went wrong, such as "logged out" or "claude not found".
    pub reason: String,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_kind_of_file_is_named_as_the_wire_names_it() {
        for kind in EditKind::ALL {
            assert_eq!(serde_json::to_value(kind).unwrap(), kind.name());
            assert_eq!(EditKind::named(kind.name()), Some(kind));
        }
        assert_eq!(EditKind::named("build_scripts"), None);
    }

    #[test]
    fn activity_is_tagged_by_state() {
        let paused = Activity::Paused {
            reason: PauseReason::ResumesMadeNoProgress,
        };
        assert_eq!(
            serde_json::to_value(&paused).unwrap(),
            json!({ "state": "paused", "reason": "resumes_made_no_progress" })
        );
        assert_eq!(
            serde_json::to_value(Activity::BusyInSubagents).unwrap(),
            json!({ "state": "busy_in_subagents" })
        );
    }

    #[test]
    fn effort_defaults_belong_to_claude_and_codex() {
        let mut settings: DeviceSettings = serde_json::from_value(json!({
            "device": "0199a7c2-0000-7000-8000-000000000007",
            "default_permission": "ask",
            "workspace_network": null,
            "workspace_pool": null,
        }))
        .unwrap();
        assert_eq!(
            settings.claude_effort, None,
            "a maxd from before leaves it out"
        );
        let old = settings.clone();
        settings.claude_effort = Some("max".into());
        settings.codex_effort = Some("low".into());
        assert_eq!(settings.default_effort(Vendor::Claude), Some("max"));
        assert_eq!(settings.default_effort(Vendor::Codex), Some("low"));
        assert_eq!(settings.default_effort(Vendor::Cursor), None);
        let changes = settings.changes_from(Some(&old));
        assert_eq!(
            changes,
            [
                DeviceSettingChange::ClaudeEffort {
                    value: Some("max".into())
                },
                DeviceSettingChange::CodexEffort {
                    value: Some("low".into())
                },
            ]
        );
        let mut rebuilt = old.clone();
        changes.into_iter().for_each(|one| rebuilt.change(one));
        assert_eq!(rebuilt, settings);
    }

    #[test]
    fn a_model_from_before_efforts_lists_none() {
        let model: ModelChoice =
            serde_json::from_value(json!({"id": "opus", "label": "Opus", "default": true}))
                .unwrap();
        assert!(model.efforts.is_empty());
        assert_eq!(model.default_effort, None);
        let wire = serde_json::to_value(&model).unwrap();
        assert!(wire.get("efforts").is_none());
        assert!(wire.get("default_effort").is_none());
    }

    #[test]
    fn a_level_a_model_cant_take_comes_down_to_one_it_can() {
        let model = ModelChoice {
            id: "haiku".into(),
            label: "Haiku".into(),
            default: false,
            efforts: ["low", "medium", "high"].map(String::from).into(),
            default_effort: Some("medium".into()),
            no_images: false,
        };
        assert_eq!(model.fit_effort("medium").as_deref(), Some("medium"));
        assert_eq!(model.fit_effort("max").as_deref(), Some("high"));
        assert_eq!(model.fit_effort("xhigh").as_deref(), Some("high"));
        // Nothing listed is below it, or MaxHQ doesn't know where it goes.
        assert_eq!(model.fit_effort("minimal"), None);
        assert_eq!(model.fit_effort("turbo"), None);
        // A level MaxHQ doesn't know still fits a model that lists it.
        let odd = ModelChoice {
            efforts: vec!["turbo".into()],
            ..model.clone()
        };
        assert_eq!(odd.fit_effort("turbo").as_deref(), Some("turbo"));
        let none = ModelChoice {
            efforts: Vec::new(),
            ..model
        };
        assert_eq!(none.fit_effort("high"), None);
    }

    #[test]
    fn an_agent_from_before_asleep_reads_as_awake() {
        let old = json!({
            "id": AgentId::derive("a"),
            "workspace": WorkspaceId::derive("w"),
            "branch": null,
            "parent": null,
            "vendor": "claude",
            "account": null,
            "model": null,
            "permission": null,
            "session": null,
            "vendor_session_id": null,
            "control": "held",
            "pid": null,
            "link": { "state": "live" },
            "title": "Fix login",
            "activity": { "state": "idle" },
            "context": null,
            "started_at": 100,
            "last_activity_at": 900,
        });
        let mut agent: Agent = serde_json::from_value(old.clone()).unwrap();
        assert!(!agent.asleep);
        // Awake, it leaves the field out, as a `maxd` from before does.
        let mut sent = serde_json::to_value(&agent).unwrap();
        sent.as_object_mut().unwrap().remove("inbox");
        assert_eq!(sent, old);
        agent.asleep = true;
        assert_eq!(serde_json::to_value(&agent).unwrap()["asleep"], json!(true));
        // Nor does it say anything about its MCP servers. One in a state
        // this build doesn't know leaves the rest of the list.
        assert!(agent.mcp_servers().is_empty());
        let mut newer = old;
        newer["mcp"] = json!({"servers": [
            {"name": "docs", "state": "connected"},
            {"name": "db", "state": "dreaming"},
        ]});
        let agent: Agent = serde_json::from_value(newer).unwrap();
        let names: Vec<&str> = (agent.mcp_servers().iter())
            .map(|server| server.name.as_str())
            .collect();
        assert_eq!(names, ["docs"]);
    }

    #[test]
    fn a_client_before_gitlab_gets_only_the_links_on_github() {
        let mut old = json!({
            "id": AgentId::derive("a"),
            "workspace": WorkspaceId::derive("w"),
            "branch": null,
            "parent": null,
            "vendor": "claude",
            "account": null,
            "model": null,
            "permission": null,
            "session": null,
            "vendor_session_id": null,
            "control": "held",
            "pid": null,
            "link": { "state": "live" },
            "title": "Fix login",
            "activity": { "state": "idle" },
            "context": null,
            "started_at": 100,
            "last_activity_at": 900,
        });
        let link = |key: serde_json::Value| json!({"key": key, "source": "branch", "at": 1, "snapshot": null});
        old["pulls"] = json!([
            link(json!({"repo": "owner/repo", "number": 1})),
            link(
                json!({"repo": "group/app", "number": 2, "host": "gitlab.com", "forge": "gitlab"})
            ),
            // A forge this build doesn't know drops that link alone.
            link(json!({"repo": "a/b", "number": 3, "host": "example.test", "forge": "newer"})),
        ]);
        let mut agent: Agent = serde_json::from_value(old).unwrap();
        assert_eq!(agent.pulls.len(), 2);
        let mut older = agent.clone();
        older.for_protocol(crate::message::GITLAB_SINCE - 1);
        assert_eq!(older.pulls.len(), 1);
        assert!(older.pulls[0].key.on_github());
        agent.for_protocol(crate::message::GITLAB_SINCE);
        assert_eq!(agent.pulls.len(), 2);
    }

    #[test]
    fn a_project_reads_its_forge_or_none() {
        let project = json!({
            "id": ProjectId::derive("p"),
            "name": "app",
            "repo": "git@gitlab.com:group/app.git",
            "default_vendor": null,
            "default_account": null,
            "default_workspace": null,
        });
        let read: Project = serde_json::from_value(project.clone()).unwrap();
        assert_eq!((read.forge, read.web_url.as_deref()), (None, None));
        let mut newer = project;
        newer["forge"] = json!("newer");
        let read: Project = serde_json::from_value(newer.clone()).unwrap();
        assert_eq!(read.forge, None);
        newer["forge"] = json!("gitlab");
        newer["web_url"] = json!("https://gitlab.com/group/app");
        let read: Project = serde_json::from_value(newer).unwrap();
        assert_eq!(read.forge, Some(crate::forge::Forge::Gitlab));
    }

    #[test]
    fn a_merge_settles_and_your_sign_in_reads() {
        let key = PullKey {
            repo: "owner/repo".into(),
            number: 12,
            host: None,
            forge: crate::forge::Forge::Github,
        };
        let merged = serde_json::to_value(Settler::Merged(key.clone())).unwrap();
        assert_eq!(
            merged,
            json!({ "merged": { "repo": "owner/repo", "number": 12 } })
        );
        assert_eq!(
            serde_json::from_value::<Settler>(merged).unwrap(),
            Settler::Merged(key)
        );
        assert_eq!(serde_json::to_value(Settler::You).unwrap(), json!("you"));
        let user = CredentialKind::GithubUser {
            login: "octocat".into(),
        };
        let value = serde_json::to_value(&user).unwrap();
        assert_eq!(value, json!({ "type": "github_user", "login": "octocat" }));
        assert_eq!(
            serde_json::from_value::<CredentialKind>(value).unwrap(),
            user
        );
    }

    #[test]
    fn an_fcm_key_names_its_project_and_account() {
        let fcm = CredentialKind::Fcm {
            project_id: "<PROJECT_ID>".into(),
            client_email: "pusher@example.invalid".into(),
        };
        let value = serde_json::to_value(&fcm).unwrap();
        assert_eq!(
            value,
            json!({
                "type": "fcm",
                "project_id": "<PROJECT_ID>",
                "client_email": "pusher@example.invalid",
            })
        );
        assert_eq!(
            serde_json::from_value::<CredentialKind>(value).unwrap(),
            fcm
        );
    }

    #[test]
    fn an_apns_key_names_its_key_and_team() {
        let apns = CredentialKind::Apns {
            key_id: "<KEY_ID>".into(),
            team_id: "<TEAM_ID>".into(),
        };
        let value = serde_json::to_value(&apns).unwrap();
        assert_eq!(
            value,
            json!({ "type": "apns", "key_id": "<KEY_ID>", "team_id": "<TEAM_ID>" })
        );
        assert_eq!(
            serde_json::from_value::<CredentialKind>(value).unwrap(),
            apns
        );
    }

    #[test]
    fn old_project_settings_settle_on_merge() {
        let old = json!({
            "project": ProjectId::derive("p"),
            "device": DeviceId::derive("d"),
            "resume_on_restart": true,
            "ignored_ports": [],
            "git_author": null,
        });
        let settings: ProjectSettings = serde_json::from_value(old).unwrap();
        assert!(settings.settle_on_merge);
        assert!(settings.workflow_env);
        assert_eq!(settings.auto_settle_days, None);
    }

    #[test]
    fn old_device_settings_keep_a_mac_awake_on_the_charger() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.keep_awake, KeepAwake::Charger);
    }

    #[test]
    fn old_device_settings_release_idle_agents_after_an_hour() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.idle_release_minutes, DEFAULT_IDLE_RELEASE_MINUTES);
        assert_eq!(DEFAULT_IDLE_RELEASE_MINUTES, 60);
        let never = DeviceSettingChange::IdleReleaseMinutes { value: 0 };
        assert_eq!(
            serde_json::to_value(&never).unwrap(),
            json!({ "field": "idle_release_minutes", "value": 0 })
        );
        let mut changed = settings.clone();
        changed.change(never.clone());
        assert_eq!(changed.idle_release_minutes, 0);
        assert_eq!(changed.changes_from(Some(&settings)), [never]);
    }

    #[test]
    fn old_device_settings_keep_attachments_for_90_days() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.attachment_days, 90);
        let forever = DeviceSettingChange::AttachmentDays { value: 0 };
        assert_eq!(
            serde_json::to_value(&forever).unwrap(),
            json!({ "field": "attachment_days", "value": 0 })
        );
        assert_eq!(forever.since(), crate::message::ATTACHMENT_DAYS_SINCE);
        let mut changed = settings.clone();
        changed.change(forever.clone());
        assert_eq!(changed.changes_from(Some(&settings)), [forever]);
        assert_eq!(changed.clone().clamped().attachment_days, 0);
        changed.attachment_days = u16::MAX;
        assert_eq!(changed.clamped().attachment_days, ATTACHMENT_MAX_DAYS);
    }

    #[test]
    fn a_quiet_workflow_run_shows_after_an_hour_until_you_pick_otherwise() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.workflow_quiet_minutes, 60);
        assert_eq!(
            settings.workflow_quiet(),
            Some(std::time::Duration::from_secs(3600))
        );
        let never = DeviceSettingChange::WorkflowQuietMinutes { value: 0 };
        assert_eq!(
            serde_json::to_value(&never).unwrap(),
            json!({ "field": "workflow_quiet_minutes", "value": 0 })
        );
        assert_eq!(never.since(), crate::message::RUN_STALLS_SINCE);
        let mut changed = settings.clone();
        changed.change(never.clone());
        assert_eq!(changed.workflow_quiet(), None);
        assert_eq!(changed.changes_from(Some(&settings)), [never]);
        changed.workflow_quiet_minutes = u16::MAX;
        assert_eq!(
            changed.clamped().workflow_quiet_minutes,
            WORKFLOW_QUIET_MAX_MINUTES
        );
    }

    #[test]
    fn agents_get_the_guidance_until_you_turn_it_off() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert!(settings.agent_guidance);
        let off = DeviceSettingChange::AgentGuidance { value: false };
        assert_eq!(
            serde_json::to_value(&off).unwrap(),
            json!({ "field": "agent_guidance", "value": false })
        );
        assert_eq!(off.since(), crate::message::GUIDANCE_SINCE);
        let mut changed = settings.clone();
        changed.change(off.clone());
        assert!(!changed.agent_guidance);
        assert_eq!(changed.changes_from(Some(&settings)), [off]);
    }

    #[test]
    fn codex_in_the_chatgpt_app_shows_until_you_turn_it_off() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert!(settings.chatgpt_sessions);
        let off = DeviceSettingChange::ChatgptSessions { value: false };
        assert_eq!(
            serde_json::to_value(&off).unwrap(),
            json!({ "field": "chatgpt_sessions", "value": false })
        );
        assert_eq!(off.since(), crate::message::CHATGPT_SESSIONS_SINCE);
        let mut changed = settings.clone();
        changed.change(off.clone());
        assert!(!changed.chatgpt_sessions);
        assert_eq!(changed.changes_from(Some(&settings)), [off]);
    }

    #[test]
    fn a_new_worktrees_branch_is_fetched_until_you_turn_it_off() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert!(settings.fetch_worktrees);
        let off = DeviceSettingChange::FetchWorktrees { value: false };
        assert_eq!(
            serde_json::to_value(&off).unwrap(),
            json!({ "field": "fetch_worktrees", "value": false })
        );
        assert_eq!(off.since(), crate::message::FETCHED_WORKTREES_SINCE);
        let mut changed = settings.clone();
        changed.change(off.clone());
        assert_eq!(changed.changes_from(Some(&settings)), [off]);
        // An older app that saves the worktree settings leaves it off.
        changed.change(DeviceSettingChange::Worktrees {
            value: Default::default(),
        });
        assert!(!changed.fetch_worktrees);
    }

    #[test]
    fn a_repeated_alert_stays_quiet_ten_minutes_until_you_pick_otherwise() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.repeat_alert_minutes, 10);
        assert_eq!(settings.repeat_alert_ms(), Some(10 * 60 * 1000));
        let off = DeviceSettingChange::RepeatAlertMinutes { value: 0 };
        assert_eq!(
            serde_json::to_value(&off).unwrap(),
            json!({ "field": "repeat_alert_minutes", "value": 0 })
        );
        assert_eq!(off.since(), crate::message::TURN_ENDS_SINCE);
        let mut changed = settings.clone();
        changed.change(off.clone());
        assert_eq!(changed.repeat_alert_ms(), None);
        assert_eq!(changed.changes_from(Some(&settings)), [off]);
        changed.repeat_alert_minutes = u16::MAX;
        assert_eq!(
            changed.clamped().repeat_alert_minutes,
            REPEAT_ALERT_MAX_MINUTES
        );
    }

    #[test]
    fn container_tokens_last_a_day_until_you_pick_otherwise() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert!(settings.gitlab_containers.is_default());
        assert!(serde_json::to_value(&settings)
            .unwrap()
            .get("gitlab_containers")
            .is_none());
        let longer = DeviceSettingChange::GitlabContainers {
            value: crate::gitlab::ContainerTokenSettings {
                token_days: 7,
                rotate_hours: 12,
                api: false,
            },
        };
        assert_eq!(
            serde_json::to_value(&longer).unwrap(),
            json!({
                "field": "gitlab_containers",
                "value": { "token_days": 7, "rotate_hours": 12, "api": false },
            })
        );
        assert_eq!(longer.since(), crate::message::CONTAINER_TOKENS_SINCE);
        let mut changed = settings.clone();
        changed.change(longer.clone());
        assert_eq!(changed.gitlab_containers.token_days, 7);
        assert_eq!(changed.changes_from(Some(&settings)), [longer]);
        changed.gitlab_containers.token_days = 0;
        assert_eq!(changed.clamped().gitlab_containers.token_days, 1);
    }

    #[test]
    fn a_device_keeps_no_noted_resets_until_you_note_one() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.reset_notes, []);
        assert!(serde_json::to_value(&settings)
            .unwrap()
            .get("reset_notes")
            .is_none());
        let account = AccountId::derive("claude");
        let note = ResetNote {
            account,
            count: 1,
            expires_at: Some(Timestamp(1_000)),
            refilled_at: None,
        };
        let noted = DeviceSettingChange::ResetNotes {
            value: vec![note.clone()],
        };
        assert_eq!(
            serde_json::to_value(&noted).unwrap(),
            json!({
                "field": "reset_notes",
                "value": [{ "account": account, "count": 1, "expires_at": 1_000 }],
            })
        );
        assert_eq!(noted.since(), crate::message::CLAUDE_RESETS_SINCE);
        const { assert!(crate::message::CLAUDE_RESETS_SINCE <= crate::PROTOCOL_VERSION) };
        let mut changed = settings.clone();
        changed.change(noted.clone());
        assert_eq!(changed.changes_from(Some(&settings)), [noted]);

        assert!(note.stands(Timestamp(999)));
        assert!(!note.stands(Timestamp(1_000)), "it goes at its date");
        let never = ResetNote {
            expires_at: None,
            ..note.clone()
        };
        assert!(never.stands(Timestamp(u64::MAX)));
        assert!(!ResetNote { count: 0, ..note }.stands(Timestamp(0)));
    }

    #[test]
    fn agents_compact_at_the_models_own_point_until_you_pick_another() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let mut settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(DEFAULT_COMPACT_AT, 0);
        assert_eq!(
            settings.compact_at(Vendor::Claude),
            None,
            "0 is the model's own"
        );
        assert_eq!(settings.compact_at(Vendor::Codex), None);
        assert_eq!(settings.compact_at(Vendor::Cursor), None);
        let before = settings.clone();
        settings.change(DeviceSettingChange::ClaudeCompactAt { value: 200_000 });
        settings.change(DeviceSettingChange::CodexCompactAt { value: 300_000 });
        assert_eq!(settings.compact_at(Vendor::Claude), Some(200_000));
        assert_eq!(settings.compact_at(Vendor::Codex), Some(300_000));
        let changes = settings.changes_from(Some(&before));
        assert_eq!(
            serde_json::to_value(&changes).unwrap(),
            json!([
                { "field": "claude_compact_at", "value": 200_000 },
                { "field": "codex_compact_at", "value": 300_000 },
            ])
        );
        assert!(changes
            .iter()
            .all(|change| change.since() == crate::message::COMPACT_AT_SINCE));

        let mut inbox = Inbox::default();
        assert_eq!(inbox.compacts_at(&settings, Vendor::Claude), Some(200_000));
        assert_eq!(inbox.compacts_at(&settings, Vendor::Codex), Some(300_000));
        inbox.compact_at = Some(150_000);
        assert_eq!(inbox.compacts_at(&settings, Vendor::Claude), Some(150_000));
        assert_eq!(inbox.compacts_at(&settings, Vendor::Cursor), None);
        inbox.compact_at = Some(0);
        assert_eq!(inbox.compacts_at(&settings, Vendor::Codex), None);
        inbox.compact_at = Some(20_000);
        assert_eq!(
            inbox.compacts_at(&settings, Vendor::Codex),
            Some(COMPACT_AT_MIN),
            "below Claude Code's minimum reads as it"
        );
        let wire = serde_json::to_value(&inbox).unwrap();
        assert_eq!(wire["compact_at"], 20_000);
        assert!(serde_json::to_value(Inbox::default())
            .unwrap()
            .get("compact_at")
            .is_none());
    }

    #[test]
    fn the_dispatcher_starts_a_chat_after_half_an_hour_until_you_pick_otherwise() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.chat_gap_minutes, 30);
        assert_eq!(
            settings.chat_gap(),
            Some(std::time::Duration::from_secs(30 * 60))
        );
        let never = DeviceSettingChange::ChatGapMinutes { value: 0 };
        let text = json!({ "field": "chat_gap_minutes", "value": 0 });
        assert_eq!(serde_json::to_value(&never).unwrap(), text);
        assert_eq!(
            serde_json::from_value::<DeviceSettingChange>(text).unwrap(),
            never
        );
        assert_eq!(never.since(), crate::message::DISPATCHER_CHATS_SINCE);
        let mut changed = settings.clone();
        changed.change(never.clone());
        assert_eq!(changed.chat_gap(), None);
        assert_eq!(changed.changes_from(Some(&settings)), [never]);
        let kept: DeviceSettings =
            serde_json::from_value(serde_json::to_value(&changed).unwrap()).unwrap();
        assert_eq!(kept, changed);
    }

    #[test]
    fn old_device_settings_keep_256_items_and_256_mib_per_agent() {
        let old = json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        });
        let settings: DeviceSettings = serde_json::from_value(old).unwrap();
        assert_eq!(settings.memory_items, 256);
        assert_eq!(settings.history_mib, 256);
        assert_eq!(settings.items_in_memory(), 256);
        assert_eq!(settings.history_bytes(), Some(256 << 20));
    }

    #[test]
    fn memory_settings_round_trip() {
        let settings: DeviceSettings = serde_json::from_value(json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
        }))
        .unwrap();
        for (change, text) in [
            (
                DeviceSettingChange::MemoryItems { value: 4096 },
                json!({ "field": "memory_items", "value": 4096 }),
            ),
            (
                DeviceSettingChange::HistoryMib { value: 1024 },
                json!({ "field": "history_mib", "value": 1024 }),
            ),
            (
                DeviceSettingChange::HistoryMib { value: 0 },
                json!({ "field": "history_mib", "value": 0 }),
            ),
        ] {
            assert_eq!(serde_json::to_value(&change).unwrap(), text);
            assert_eq!(
                serde_json::from_value::<DeviceSettingChange>(text).unwrap(),
                change
            );
            let mut changed = settings.clone();
            changed.change(change.clone());
            assert_eq!(changed.changes_from(Some(&settings)), [change]);
            let back: DeviceSettings =
                serde_json::from_value(serde_json::to_value(&changed).unwrap()).unwrap();
            assert_eq!(back, changed);
        }
        let mut unlimited = settings;
        unlimited.change(DeviceSettingChange::HistoryMib { value: 0 });
        assert_eq!(unlimited.history_bytes(), None);
    }

    #[test]
    fn memory_settings_out_of_range_clamp() {
        let mut settings: DeviceSettings = serde_json::from_value(json!({
            "device": DeviceId::derive("d"),
            "default_permission": "auto",
            "workspace_network": null,
            "workspace_pool": null,
            "memory_items": 1,
            "history_mib": 1,
        }))
        .unwrap();
        assert_eq!(settings.items_in_memory(), 64);
        assert_eq!(settings.history_bytes(), Some(32 << 20));
        let clamped = settings.clone().clamped();
        assert_eq!((clamped.memory_items, clamped.history_mib), (64, 32));

        settings.memory_items = u16::MAX;
        settings.history_mib = u16::MAX;
        assert_eq!(settings.items_in_memory(), 4096);
        assert_eq!(settings.history_bytes(), Some(4 << 30));
        let clamped = settings.clamped();
        assert_eq!((clamped.memory_items, clamped.history_mib), (4096, 4096));
    }

    #[test]
    fn windows_shell_round_trips() {
        for (shell, text) in [
            (WindowsShell::Auto, "auto"),
            (WindowsShell::GitBash, "git_bash"),
            (WindowsShell::Pwsh, "pwsh"),
            (WindowsShell::PowerShell, "power_shell"),
        ] {
            assert_eq!(serde_json::to_value(shell).unwrap(), json!(text));
            assert_eq!(
                serde_json::from_value::<WindowsShell>(json!(text)).unwrap(),
                shell
            );
        }
    }

    #[test]
    fn keep_awake_round_trips() {
        for (mode, text) in [
            (KeepAwake::Charger, "charger"),
            (KeepAwake::Always, "always"),
            (KeepAwake::Working, "working"),
            (KeepAwake::Off, "off"),
        ] {
            assert_eq!(serde_json::to_value(mode).unwrap(), json!(text));
            assert_eq!(
                serde_json::from_value::<KeepAwake>(json!(text)).unwrap(),
                mode
            );
        }
    }

    #[test]
    fn container_workspaces_name_their_instance() {
        let location = WorkspaceLocation::Container {
            instance: "ws-maxhq".into(),
            path: "/work/maxhq".into(),
        };
        assert_eq!(
            serde_json::to_value(&location).unwrap(),
            json!({ "type": "container", "instance": "ws-maxhq", "path": "/work/maxhq" })
        );
    }
}
