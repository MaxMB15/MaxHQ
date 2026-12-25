// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents that run agents. An agent, or a tool outside MaxHQ holding an
//! access key, may start, message, wait on and stop other agents once you
//! allow it. A [`Permission`] says where it may act, and [`Limits`] on top
//! are optional. Every agent a permission starts carries an
//! [`AgentOrigin`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::ids::{
    AccountId, AgentId, DeviceId, IdempotencyKey, KeyId, ModelServerId, PermissionId, ProjectId,
    StreamId, TaskId, WorkspaceId,
};
use crate::leases::TestKind;
use crate::local_models::LinkedModels;
use crate::making::{MakeAsk, MakeOrder, MoveMaking};
use crate::message::{AgentPlace, ManifestEntry};
use crate::model::{PermissionMode, Vendor};
use crate::notes::{NoteVersion, VersionHash};
use crate::notify::{NotifyAsk, NotifyLevel, StarterNote};
use crate::time::Timestamp;
use crate::work::{MoveWork, WorkLanding, WorkLook, WorkPack};

/// How many levels of agents a permission reaches when you don't say.
pub const DEPTH: u8 = 3;

/// Who calls the agent tools: an agent MaxHQ holds, a tool outside it
/// with an access key, or a scheduled task.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Actor {
    /// An agent.
    Agent {
        /// The agent.
        agent: AgentId,
    },
    /// A tool with an access key.
    Key {
        /// The key.
        key: KeyId,
    },
    /// A scheduled task, on each run.
    Task {
        /// The task.
        task: TaskId,
    },
}

/// What one agent or access key may do with the agent tools. The agents
/// it starts may do the same, one level less deep, and their starts count
/// against it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Permission {
    /// The permission.
    pub id: PermissionId,
    /// Who it lets act.
    pub holder: Actor,
    /// The device that counts its starts and running agents.
    pub home: DeviceId,
    /// The devices it may act on.
    pub devices: Vec<DeviceId>,
    /// The vendors it may start.
    pub vendors: Vec<Vendor>,
    /// The accounts it may start agents under, or none for any.
    pub accounts: Option<Vec<AccountId>>,
    /// The workspaces and folders it may start agents in, or none for any.
    /// A folder allows every folder inside it.
    pub places: Option<Vec<AgentPlace>>,
    /// How many levels of agents it reaches: 1 lets the holder start
    /// agents that can't start their own.
    pub depth: u8,
    /// Optional limits, all off unless set.
    #[serde(default)]
    pub limits: Limits,
    /// The kinds of test host it may lease on its devices. None unless you
    /// pick them, apart from starting agents.
    #[serde(default)]
    pub test_kinds: Vec<TestKind>,
    /// Whether an agent in a container may reach outside it under this
    /// permission: start agents on the host or another device, or message,
    /// read, wait on or stop agents there. One saved before this reads as
    /// [`LeaveContainer::Ask`].
    #[serde(default)]
    pub leave_container: LeaveContainer,
    /// Which agents it may read and control past the ones it starts. One
    /// saved before reach, or sent by an older app, has none and reaches
    /// every agent on its devices, as [`Reach::All`] does. Since
    /// [`crate::message::AGENT_ACCESS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub reach: Option<Reach>,
    /// The agents and projects you picked, each at a level. Those you
    /// picked in Settings count when [`Self::reach`] is [`Reach::Picked`];
    /// control you gave with a pill counts whatever the reach. Since
    /// [`crate::message::AGENT_ACCESS_SINCE`]; an older one has none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub picks: Vec<Pick>,
    /// Whether it may start agents. One saved before this may, as it
    /// always could. Since [`crate::message::AGENT_ACCESS_SINCE`].
    #[serde(default = "starts_by_default")]
    pub starts: bool,
    /// Whether it may lease test devices: ask each time, the kinds in
    /// [`Self::test_kinds`], or never. One saved before this has none,
    /// which reads by its kinds: see [`Self::test_devices`]. Since
    /// [`crate::message::ACCESS_ASK_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tests: Option<TestDevices>,
    /// What you allowed for a time from a card, each until its end. `maxd`
    /// drops each once it ends, and keeps its own on
    /// [`crate::message::ClientMessage::GrantPermission`], which removes
    /// them by name. Since [`crate::message::ACCESS_ASK_SINCE`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub timed: Vec<TimedRight>,
}

fn starts_by_default() -> bool {
    true
}

/// Whether a grant's holder may lease test devices.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum TestDevices {
    /// Each lease asks you on a card. New grants start here.
    #[default]
    Ask,
    /// It leases the kinds in [`Permission::test_kinds`] without asking;
    /// the other kinds ask.
    Allowed,
    /// Lease calls are refused without asking.
    Off,
}

/// Something you allowed from a card until a time.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct TimedRight {
    /// What it allows.
    pub right: Timed,
    /// When it ends.
    pub until: Timestamp,
}

/// What a [`TimedRight`] allows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Timed {
    /// Leases of a kind of test device on a device.
    Lease {
        /// The kind.
        kind: TestKind,
        /// The device that hosts it.
        device: DeviceId,
    },
    /// Starting agents on a device, within the grant's depth and limits.
    Start {
        /// The device.
        device: DeviceId,
    },
    /// Reaching an agent at a level.
    Agent {
        /// The agent.
        agent: AgentId,
        /// Where it runs.
        device: DeviceId,
        /// Read or control.
        level: AccessLevel,
    },
}

impl Permission {
    /// How far it reaches, reading none as [`Reach::All`].
    #[must_use]
    pub fn reach(&self) -> Reach {
        self.reach.unwrap_or(Reach::All)
    }

    /// Whether it holds anything past what an older app could set: a
    /// reach, picks or starting off. An older `maxd` would drop those and
    /// reach every agent, so the app sends such a grant only to a newer
    /// one.
    #[must_use]
    pub fn uses_reach(&self) -> bool {
        self.reach.is_some() || !self.picks.is_empty() || !self.starts
    }

    /// Whether it may lease test devices, reading none as
    /// [`TestDevices::Allowed`] when it has kinds and as
    /// [`TestDevices::Ask`] when it has none.
    #[must_use]
    pub fn test_devices(&self) -> TestDevices {
        self.tests.unwrap_or(if self.test_kinds.is_empty() {
            TestDevices::Ask
        } else {
            TestDevices::Allowed
        })
    }

    /// The rights it holds for a time that haven't ended by `now`.
    pub fn timed_at(&self, now: Timestamp) -> impl Iterator<Item = &Timed> {
        (self.timed.iter())
            .filter(move |timed| timed.until.0 > now.0)
            .map(|timed| &timed.right)
    }
}

/// How far a permission reaches past the agents it starts. Every reach
/// covers those, and the agents they start.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum Reach {
    /// Only the agents it starts. New grants start here.
    Own,
    /// Also the agents and projects in its picks, each at its level.
    Picked,
    /// Every agent on its devices, at control.
    All,
}

/// How much a permission may do with an agent it reaches.
#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Serialize,
    Deserialize,
    Type,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum AccessLevel {
    /// Read its replies, list it and wait on it.
    #[default]
    Read,
    /// Also message, interrupt, stop and move it.
    Control,
}

/// One agent or project a permission reaches, at a level.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Pick {
    /// The agent or project.
    pub target: PickTarget,
    /// What the holder may do with it.
    #[serde(default)]
    pub level: AccessLevel,
    /// Set when you gave control with a pill in a message rather than in
    /// Settings. It counts whatever the permission's reach.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pill: Option<PillGrant>,
}

impl Pick {
    /// Whether it names the agent.
    #[must_use]
    pub fn names_agent(&self, agent: AgentId) -> bool {
        matches!(self.target, PickTarget::Agent { agent: named, .. } if named == agent)
    }
}

/// What a [`Pick`] reaches.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PickTarget {
    /// One agent. A deleted agent drops off every list.
    Agent {
        /// The agent.
        agent: AgentId,
        /// The device it runs on.
        device: DeviceId,
    },
    /// Every lead agent in a project, those added later too. It stays
    /// until you remove it.
    Project {
        /// The project.
        project: ProjectId,
    },
}

/// Control you gave with a pill in a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PillGrant {
    /// When it ends on its own.
    #[serde(default)]
    pub until: ControlUntil,
    /// The send the pill was in, by its key.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub message: Option<IdempotencyKey>,
    /// When you gave it.
    pub at: Timestamp,
}

/// When control given with a pill ends.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ControlUntil {
    /// When you take it back, or either agent is archived or deleted.
    #[default]
    Revoked,
    /// When the holder's current reply ends, stopped or not.
    ReplyEnds,
}

/// Control one agent holds over another through a pill, while it lasts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ControlGrant {
    /// The permission that holds it.
    pub permission: PermissionId,
    /// The agent that may control.
    pub holder: AgentId,
    /// The agent it controls.
    pub target: AgentId,
    /// The device the target runs on.
    pub target_device: DeviceId,
    /// When it ends, and the send it came from.
    pub pill: PillGrant,
}

/// The control grants a device holds for the agents it runs, one entity
/// per device. The holder's device publishes a grant, and so does the
/// target's when it runs on another one. Since
/// [`crate::message::AGENT_ACCESS_SINCE`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentControls {
    /// The device.
    pub device: DeviceId,
    /// Its grants, oldest first.
    pub grants: Vec<ControlGrant>,
    /// When a permission on the device last changed, by a card's answer,
    /// a timed right ending or the app, so a client reads the permissions
    /// again. Since [`crate::message::ACCESS_ASK_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub changed_at: Option<Timestamp>,
    /// The agents you let move to a device without asking, which only the
    /// device that runs the MaxHQ app keeps. An older peer leaves it out,
    /// which reads as none. Since [`crate::message::MOVE_SELF_SINCE`].
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub moves: Vec<MoveRight>,
    /// The places being made for moves you let go, oldest first, which only
    /// the device that runs the MaxHQ app knows. Since
    /// [`crate::message::MOVE_MAKES_SINCE`]; an older peer leaves it out,
    /// and makes none.
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "crate::tolerant::list"
    )]
    #[specta(type = Vec<MoveMaking>, optional)]
    pub making: Vec<MoveMaking>,
}

/// A standing yes: an agent you let move itself to a device without
/// asking. It covers a move whose check finds nothing wrong, in no higher
/// mode than the agent's, and never one that crosses a container's wall or
/// has to make something. You give it on the card of a move the agent asks
/// for. It isn't a [`Permission`], since the agents it starts don't get
/// it and no other device has a copy, and it stays with the agent as it
/// moves. Since [`crate::message::MOVE_SELF_SINCE`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveRight {
    /// The agent, where it is now.
    pub agent: AgentAt,
    /// The device it may move to.
    pub to: DeviceId,
    /// When you gave it.
    pub at: Timestamp,
    /// What it's held to when you gave it while the agent ran on another
    /// device than the one that runs the MaxHQ app. None for one you gave
    /// while it ran there, which counts only there. Since
    /// [`crate::message::MOVE_FROM_ELSEWHERE_SINCE`]; an older peer leaves
    /// it out, and only ever gave the other kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub bounds: Option<MoveBounds>,
}

/// What a standing yes for an agent on another device is held to. That
/// device's word for where the agent goes and what it runs as can't be
/// checked, so the yes covers only what you saw on the card you gave it on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveBounds {
    /// The device the agent ran on, the only one it counts on.
    pub on: DeviceId,
    /// The account it runs under where it goes.
    pub account: AccountId,
    /// The workspace it runs in there.
    pub workspace: WorkspaceId,
    /// The highest mode it starts in there.
    pub mode: PermissionMode,
}

/// Whether an agent in a container may reach agents outside it. Those run
/// without the container's network limits and file walls.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum LeaveContainer {
    /// Each call waits for you to allow it, until you remember an answer.
    #[default]
    Ask,
    /// Every call may.
    Allow,
    /// No call may.
    Never,
}

/// Limits on a permission. Each is off when unset.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Limits {
    /// The most agents it may start over its life.
    pub max_started: Option<u32>,
    /// The most agents it started that may run at once.
    pub max_running: Option<u32>,
    /// No starts on an account whose 5 hour or weekly use is above this
    /// percent.
    pub usage_cap_percent: Option<u8>,
    /// When it stops allowing anything.
    pub expires_at: Option<Timestamp>,
}

/// What an MCP client's config runs to reach the agent tools with an
/// access key. No shell reads it, so every path in it is absolute.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct McpCommand {
    /// The program: `maxd` on the key's device.
    pub command: String,
    /// Its arguments, the key file among them but never the key.
    pub args: Vec<String>,
}

/// An access key a device made, which a tool outside MaxHQ signs in with.
/// It never holds the key itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AccessKey {
    /// The key.
    pub id: KeyId,
    /// The device that made it and holds its file.
    pub device: DeviceId,
    /// The name you gave it.
    pub name: String,
    /// The key file, as an absolute path on the device.
    pub path: String,
    /// The permission it calls under.
    pub permission: PermissionId,
    /// What an MCP client on the device runs to use it.
    pub command: McpCommand,
}

/// Who started an agent, kept with it so it nests under its caller and a
/// stop reaches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentOrigin {
    /// The permission it was started under.
    pub permission: PermissionId,
    /// The agent or key that started it.
    pub by: Actor,
    /// The device the caller is on.
    pub device: DeviceId,
    /// How many levels below the permission's holder the agent is: 1 for
    /// one the holder started.
    #[serde(default)]
    pub level: u8,
    /// Whether the caller gets a message each time the agent finishes a
    /// turn.
    #[serde(default)]
    pub wake: bool,
    /// The container workspace the caller ran in on `device`, if it ran in
    /// one. A task an agent in a container made keeps it, so its runs stay
    /// there as the agent would.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub container: Option<WorkspaceId>,
    /// Who the caller asked to hear the agent's notifications. A `maxd`
    /// from before [`crate::message::QUIET_AGENTS_SINCE`] leaves it out.
    #[serde(default, skip_serializing_if = "NotifyAsk::is_owner")]
    #[specta(optional)]
    pub notify: NotifyAsk,
}

/// One call to an agent tool, by the tool's own name, such as
/// `start_agent`, with its arguments as the tool's schema gives them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ToolCall {
    /// The tool.
    pub tool: String,
    /// Its arguments.
    #[specta(type = specta_typescript::Unknown)]
    pub arguments: Value,
}

/// What a tool call came to, as the caller reads it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ToolAnswer {
    /// The text, often JSON.
    pub text: String,
    /// Whether the call failed or was refused.
    pub failed: bool,
    /// Images that go with the text, such as a lease's screenshot.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ToolImage>,
}

/// One image in a tool's answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct ToolImage {
    /// Its type, such as `image/png`.
    pub mime: String,
    /// Its bytes, in base64.
    pub data: String,
}

/// A call one device sends another for a caller on it. The device that
/// runs it checks its own copy of `permission`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PeerCall {
    /// The caller.
    pub by: Actor,
    /// The permission it calls under.
    pub permission: PermissionId,
    /// How many levels below the permission's holder the caller is, 0 for
    /// the holder.
    pub level: u8,
    /// The call.
    pub call: ToolCall,
    /// The agents on the asked device that the caller's pills still give
    /// it control of, as its home keeps them. The asked device drops the
    /// caller's other pills from its copies first, so control that ended
    /// at home ends there too. A `maxd` from before
    /// [`crate::message::AGENT_ACCESS_SINCE`] sends none and holds none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub pills: Vec<AgentId>,
}

/// Which kind of client a connection is. A connection whose hello leaves
/// it out is the app's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum ClientRole {
    /// The app, with every right.
    #[default]
    App,
    /// `maxd mcp`, which may send only `AuthKey` and then tool calls.
    Mcp,
    /// Another device's `maxd`, which may send only agent calls, wakes and
    /// their answers. Only a connection `maxd proxy --peer` opened has it.
    Peer,
}

/// What one device's `maxd` asks another's over a peer link.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PeerRequest {
    /// An agent tool call for a caller on the asking device. The outcome
    /// is [`crate::message::ActionOutcome::Tool`].
    Call {
        /// The call.
        call: PeerCall,
    },
    /// Tells a caller on the asked device that an agent it started on the
    /// asking device finished a turn. The outcome is
    /// [`crate::message::ActionOutcome::Done`].
    Wake {
        /// The wake.
        wake: PeerWake,
    },
    /// Lists the hash of every note version the asked device holds for a
    /// project. The outcome is
    /// [`crate::message::ActionOutcome::NoteHashes`], with none for a
    /// project the asked device doesn't have.
    NoteHashes {
        /// The project.
        project: ProjectId,
    },
    /// Reads note versions by hash. The outcome is
    /// [`crate::message::ActionOutcome::NoteVersions`], maybe only the
    /// first few.
    NoteVersions {
        /// The project.
        project: ProjectId,
        /// The versions to read.
        hashes: Vec<VersionHash>,
    },
    /// Hands the asked device note versions it lacks, parents first. The
    /// outcome is [`crate::message::ActionOutcome::NotesPut`].
    PutNoteVersions {
        /// The project.
        project: ProjectId,
        /// The versions.
        versions: Vec<NoteVersion>,
    },
    /// Tells the asked device which of its agents the asking device's
    /// enabled tasks send runs to, all of them each time, so auto-settle
    /// there leaves them be. None clears what it said before. The outcome
    /// is [`crate::message::ActionOutcome::Done`].
    TaskTargets {
        /// The agents, on the asked device.
        agents: Vec<AgentId>,
    },
    /// A step of moving an agent, from the device that runs the MaxHQ
    /// app. A `maxd` from before [`crate::message::MOVE_AGENT_SINCE`]
    /// refuses it.
    Move {
        /// The step.
        step: AgentMoveStep,
    },
    /// Opens a tunnel stream to the asked device's managed model server,
    /// for a local agent on the asking device. The device that opened the
    /// link carries the stream's client end, as with a port forward. The
    /// outcome is [`crate::message::ActionOutcome::Done`] once the stream
    /// is ready, or `Refused` with why, such as the asked device's switch
    /// being off. Since [`crate::message::LOCAL_MODELS_SINCE`]; an older
    /// `maxd` reads [`PeerRequest::Unknown`] and refuses.
    ModelStream {
        /// The stream, named by the asking device.
        stream: StreamId,
        /// The server.
        server: ModelServerId,
    },
    /// Keeps models on the asked device's managed server from idling out,
    /// while the asking device's local agents on them work. The outcome is
    /// [`crate::message::ActionOutcome::Done`]. Since
    /// [`crate::message::LOCAL_MODELS_SINCE`].
    ModelHold {
        /// The server.
        server: ModelServerId,
        /// The models, by id.
        models: Vec<String>,
    },
    /// Something about the move an agent on the asking device asks for
    /// itself, for the device that runs the MaxHQ app, which decides about
    /// it. The asking device never says that you approved, that a device was
    /// checked or that you let the agent go before: the asked device finds
    /// all three out itself. Since
    /// [`crate::message::MOVE_FROM_ELSEWHERE_SINCE`]; an older `maxd` reads
    /// [`PeerRequest::Unknown`] and refuses.
    OwnMove {
        /// The agent, on the asking device.
        agent: AgentId,
        /// What about it.
        ask: OwnMove,
    },
    /// A request from a newer `maxd`, which this one refuses.
    Unknown,
}

/// What a device tells the one that runs the MaxHQ app about a move an agent
/// on it asks for itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "about", rename_all = "snake_case")]
pub enum OwnMove {
    /// The agent asks to go. The outcome comes once you answered:
    /// [`crate::message::ActionOutcome::Done`] when it may go, or `Refused`
    /// with why not.
    Ask {
        /// Where it wants to go.
        ask: Box<OwnMoveAsk>,
    },
    /// The agent's turn is over and it can leave now, if it may still go.
    /// The asking device says so again until the move ended, so a lost
    /// answer or a restart on either side does no harm. The outcome is
    /// `Done` while the move runs,
    /// [`crate::message::ActionOutcome::Started`] with the new agent once it
    /// moved, or `Refused` with why it stays.
    Ready {
        /// The ask's key.
        key: IdempotencyKey,
        /// Whether work in its folder would stay behind now, as
        /// [`Departure::unsaved`] says it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        unsaved: Option<bool>,
    },
    /// The agent stays after all, as when you stopped it. An open card
    /// closes and a yes nobody used is gone. The outcome is `Done`.
    Off {
        /// The ask's key.
        key: IdempotencyKey,
    },
}

/// Where an agent on the asking device wants to go, and what its device says
/// of it. None of it can be checked, so the card shows it as that device's
/// word.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct OwnMoveAsk {
    /// Names the ask.
    pub key: IdempotencyKey,
    /// The device it wants to go to.
    pub to: DeviceId,
    /// The account there, or none for one like the agent's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountId>,
    /// The model there, or none for the account's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The folder there, or none for its project's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub place: Option<AgentPlace>,
    /// Its name, its mode and what would stay behind, with no summary yet.
    pub departure: Departure,
    /// Its vendor.
    pub vendor: Vendor,
    /// Its account's name on its device.
    pub label: String,
    /// The project it works in, if it's in one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<ProjectId>,
    /// That project's name.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub project_name: String,
}

/// A turn's end, for the agent that started the agent on another device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PeerWake {
    /// The permission the agent was started under.
    pub permission: PermissionId,
    /// The agent that started it, on the asked device.
    pub parent: AgentId,
    /// The agent that finished.
    pub agent: AgentId,
    /// Its title.
    pub title: String,
    /// Its vendor.
    pub vendor: Vendor,
    /// The asking device's name.
    pub device_name: String,
    /// How its turn ended.
    pub turn: WakeTurn,
    /// The notification that went to the caller instead of you, for an
    /// agent started with [`NotifyAsk::Starter`]. An older `maxd` skips it
    /// and only tells of the turn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<Box<StarterNote>>,
}

/// How a turn ended, for a wake.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum WakeTurn {
    /// It finished.
    Finished,
    /// It waits for input.
    NeedsInput,
    /// It stopped.
    Stopped,
}

/// The other devices a `maxd` may link to, as the app sends them.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PeerBook {
    /// Whether this device takes SSH logins. One that doesn't only dials,
    /// and keeps a link up to the home of each permission that names it.
    pub ssh: bool,
    /// Every other device.
    pub peers: Vec<PeerEntry>,
}

/// One other device in a [`PeerBook`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PeerEntry {
    /// The device.
    pub device: DeviceId,
    /// Its name.
    pub name: String,
    /// Where to reach it over SSH, in order. None for a device that takes
    /// no SSH logins.
    pub routes: Vec<PeerRoute>,
    /// Its SSH host key, as `ssh-ed25519 <base64>`. Empty for a device
    /// with no routes, which is never dialed.
    pub host_key: String,
    /// The kinds of test host it offers, for telling an agent where to
    /// start another that can lease one.
    #[serde(default)]
    pub test_kinds: Vec<TestKind>,
    /// Set for the device that runs the MaxHQ app, the only one that may
    /// move agents on this one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub home: bool,
    /// Its managed model server, which local agents on this device may use
    /// over the link. Since [`crate::message::LOCAL_MODELS_SINCE`]; an
    /// older `maxd` ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub model_server: Option<LinkedModels>,
    /// The devices whose managed models its local agents use. One of them
    /// that takes no SSH logins keeps a link up to it, so those agents
    /// reach it. Since [`crate::message::LOCAL_MODELS_SINCE`]; an older
    /// `maxd` ignores it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[specta(optional)]
    pub models_from: Vec<DeviceId>,
}

/// One way to reach a device over SSH, resolved by the app, with no jump
/// host.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PeerRoute {
    /// The host name or address.
    pub host: String,
    /// The SSH port.
    pub port: u16,
    /// The login.
    pub user: String,
}

/// An agent on a device, such as the one a moved agent became.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentAt {
    /// The device.
    pub device: DeviceId,
    /// The agent.
    pub agent: AgentId,
}

/// Where an agent moved between devices. A `maxd` from before
/// [`crate::message::MOVE_AGENT_SINCE`] never sets it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Moved {
    /// The agent it became on another device, once it moved there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<AgentAt>,
    /// The agent it was on the device it came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<AgentAt>,
    /// Whether the work in its folder went along. Since
    /// [`crate::message::WORK_MOVES_SINCE`]; an older device leaves it out,
    /// and its work stayed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub work: bool,
}

/// Where an agent moves to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveTo {
    /// The device.
    pub device: DeviceId,
    /// The account it runs under there, which also picks its vendor.
    pub account: AccountId,
    /// The model there, or none for the account's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The folder there.
    pub place: AgentPlace,
    /// The permission mode you chose for it there. The device it goes to
    /// takes it up to the higher of the mode it ran in and that device's
    /// own default. None, as from a peer before this field, means the
    /// lower of the two. Since protocol 56.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
}

/// What the device an agent moves to says it will run as there.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveCheck {
    /// The device's name.
    pub device: String,
    /// The account's vendor.
    pub vendor: Vendor,
    /// The account's name.
    pub account: String,
    /// The model, or the words for the account's default.
    pub model: String,
    /// The folder it runs in, or what's made for it.
    pub place: String,
    /// The workspace that folder belongs to.
    pub workspace: WorkspaceId,
    /// The mode an agent of that vendor starts in there unless you choose
    /// one. A device from before this field leaves it out, and starts a
    /// moved agent in the mode it ran in. Since protocol 56.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode: Option<PermissionMode>,
    /// The container it runs in there, by name, if it runs in one. A
    /// device from before this field leaves it out. Since protocol 56.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// How much room the device has for it and whether it finds its tools
    /// there. A device from before this field leaves it out, which reads
    /// as not checked, never as fine. Since
    /// [`crate::message::MOVE_SELF_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub room: Option<MoveRoom>,
    /// Where the agent's work would land, when the check asked. A device
    /// from before [`crate::message::WORK_MOVES_SINCE`] leaves it out, and
    /// takes none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<WorkLanding>, optional)]
    pub work: Option<Box<WorkLanding>>,
}

/// What a device found out about itself for an agent that moves there.
/// What it couldn't tell is none, which isn't fine either.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveRoom {
    /// Bytes of memory free for new work.
    #[specta(type = specta_typescript::Number)]
    pub mem_available: u64,
    /// Bytes of memory in all.
    #[specta(type = specta_typescript::Number)]
    pub mem_total: u64,
    /// How busy its CPUs are, in percent of them all.
    pub cpu_percent: Option<u8>,
    /// How many CPUs it has.
    pub cpu_count: u32,
    /// Bytes free on the disk of the folder the agent runs in. None for a
    /// folder in a container, too.
    #[specta(type = Option<specta_typescript::Number>)]
    pub disk_free: Option<u64>,
    /// Its system, as [`crate::model::Device::os`] names it.
    pub os: String,
    /// Its CPU type, as Rust's `std::env::consts::ARCH` names it.
    pub arch: String,
    /// Whether the vendor's CLI is there. One that isn't refuses the move,
    /// so this is never false on a card.
    pub cli: Option<bool>,
    /// Whether the account is signed in. One that isn't refuses the move.
    pub signed_in: Option<bool>,
    /// Whether the agent's project is checked out in that folder. None
    /// when the agent is in no project.
    pub project: Option<bool>,
    /// What it's short of by its own limits, which you may pass. One this
    /// build can't read is left out.
    #[serde(default, deserialize_with = "crate::tolerant::list")]
    #[specta(type = Vec<MoveShort>)]
    pub short: Vec<MoveShort>,
    /// The limits it went by.
    pub limits: MoveLimits,
}

/// Something a device has too little of for an agent that moves there.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum MoveShort {
    /// Free memory.
    Memory,
    /// Idle CPU.
    Cpu,
    /// Free disk.
    Disk,
    /// The agent's project, which isn't in the folder it goes to.
    Project,
}

/// How much room a device wants left before an agent moves to it, and how
/// much work it takes along. Below what it wants left the card warns, and a
/// move you let go without asking asks. Each is off at 0.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MoveLimits {
    /// Free memory, in GiB, up to [`MoveLimits::MAX_GB`].
    #[serde(default = "default_move_memory")]
    pub memory_gb: u16,
    /// Free disk where the agent would run, in GiB, up to
    /// [`MoveLimits::MAX_GB`].
    #[serde(default = "default_move_disk")]
    pub disk_gb: u16,
    /// How busy its CPUs may be, in percent of them all, up to 100.
    #[serde(default = "default_move_cpu")]
    pub cpu_percent: u8,
    /// The most of its unpushed work an agent brings, in MB, up to
    /// [`MoveLimits::MAX_WORK_MB`], which is also what 0 allows. More stays
    /// on the device it leaves. Since
    /// [`crate::message::WORK_MOVES_SINCE`].
    #[serde(default = "default_move_work")]
    pub work_mb: u32,
}

fn default_move_memory() -> u16 {
    2
}

fn default_move_disk() -> u16 {
    5
}

fn default_move_cpu() -> u8 {
    90
}

fn default_move_work() -> u32 {
    1000
}

impl Default for MoveLimits {
    fn default() -> Self {
        Self {
            memory_gb: default_move_memory(),
            disk_gb: default_move_disk(),
            cpu_percent: default_move_cpu(),
            work_mb: default_move_work(),
        }
    }
}

impl MoveLimits {
    /// The most GiB of memory or disk a device may want free.
    pub const MAX_GB: u16 = 4096;

    /// The most MB of work a move takes along, which a transfer holds.
    pub const MAX_WORK_MB: u32 = 2000;

    /// Whether they're the defaults, so they're left out on the wire.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The same with each one brought into its range.
    #[must_use]
    pub fn in_range(self) -> Self {
        Self {
            memory_gb: self.memory_gb.min(Self::MAX_GB),
            disk_gb: self.disk_gb.min(Self::MAX_GB),
            cpu_percent: self.cpu_percent.min(100),
            work_mb: self.work_mb.min(Self::MAX_WORK_MB),
        }
    }
}

/// What an agent takes along from the device it leaves.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Departure {
    /// The name of the device it leaves.
    pub device: String,
    /// Its name.
    pub title: String,
    /// The permission mode it ran in.
    pub mode: PermissionMode,
    /// The effort level it ran at, if its vendor has one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// The summary of its conversation that the new agent starts from, or
    /// none when there was nothing to carry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief: Option<String>,
    /// The container it ran in, by name, if it ran in one. A device from
    /// before this field leaves it out. Since protocol 56.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// Whether its folder has changes that aren't committed or commits that
    /// aren't pushed, when the device looked and could tell. Since
    /// [`crate::message::MOVE_SELF_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unsaved: Option<bool>,
    /// Which of its notifications reached you, when that was picked for it
    /// rather than left to its project or device, so it stays that way.
    /// Since [`crate::message::QUIET_AGENTS_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub notify: Option<NotifyLevel>,
}

/// What starts a moved agent on the device it goes to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Arrival {
    /// Where it goes.
    pub to: MoveTo,
    /// The agent it was.
    pub from: AgentAt,
    /// What it took along.
    pub departure: Departure,
    /// The permissions of the tasks that follow it, which the asking device
    /// keeps.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub grants: Vec<Permission>,
    /// Names the move when the asking device may ask for it again after a
    /// restart, so one agent starts for it. A device from before
    /// [`crate::message::MOVE_SELF_SINCE`] leaves it out, and an older one
    /// starts another each time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<IdempotencyKey>,
    /// The work that landed there under `key`, whose worktree it starts in.
    /// Without it the agent starts in the folder `to` names. Since
    /// [`crate::message::WORK_MOVES_SINCE`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<MoveWork>, optional)]
    pub work: Option<Box<MoveWork>>,
}

/// One step of moving an agent to another device. Only the device that
/// runs the MaxHQ app asks for these, of the device the agent leaves and
/// the one it goes to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "step", rename_all = "snake_case")]
pub enum AgentMoveStep {
    /// Lists the vendors, accounts, models and folders an agent could run
    /// with on the asked device. The outcome is
    /// [`crate::message::ActionOutcome::Tool`], as `list_targets` answers.
    Targets,
    /// Checks that the account is signed in and the folder is there. The
    /// outcome is [`crate::message::ActionOutcome::Checked`], naming what
    /// the agent will run as.
    Check {
        /// Where the agent goes.
        to: MoveTo,
        /// The project the agent works in, so the device says whether it's
        /// in that folder. A device from before
        /// [`crate::message::MOVE_SELF_SINCE`] leaves it out, which reads
        /// as none.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project: Option<ProjectId>,
        /// The work in the agent's folder, so the device says where that
        /// would land. Since [`crate::message::WORK_MOVES_SINCE`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(type = Option<WorkLook>, optional)]
        work: Option<Box<WorkLook>>,
        /// Whether the device the agent leaves asked for the move, so the
        /// work is only that device's word: no branch that's there moves
        /// for it. Since [`crate::message::WORK_MOVES_SINCE`].
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        unproven: bool,
    },
    /// Says whether the agent could leave now and what it would take
    /// along, without stopping it or summing anything up. The outcome is
    /// [`crate::message::ActionOutcome::Departed`] with no brief.
    Look {
        /// The agent.
        agent: AgentId,
    },
    /// Stops the agent, or refuses while it works unless `stop` is set,
    /// and sums up its conversation. The outcome is
    /// [`crate::message::ActionOutcome::Departed`].
    Leave {
        /// The agent.
        agent: AgentId,
        /// Whether to stop a turn that runs or a prompt that waits.
        #[serde(default)]
        stop: bool,
        /// Set for a move the agent asked for itself from that device, with
        /// its ask's key. It leaves only while that ask stands and nothing
        /// is left for it to do, and the outcome is
        /// [`crate::message::ActionOutcome::Done`] when it got to work
        /// again, so it goes later. Since
        /// [`crate::message::MOVE_FROM_ELSEWHERE_SINCE`]; an older device
        /// never asks.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        own: Option<IdempotencyKey>,
    },
    /// Starts the agent from what it took along. The outcome is
    /// [`crate::message::ActionOutcome::Started`].
    Arrive {
        /// The start.
        arrival: Box<Arrival>,
    },
    /// Marks the agent moved and settles it, and takes back the
    /// permissions of the tasks that left with it. The outcome is
    /// [`crate::message::ActionOutcome::Done`].
    Settle {
        /// The agent that left.
        agent: AgentId,
        /// The agent it became.
        to: AgentAt,
        /// The task permissions to take back.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        revoke: Vec<PermissionId>,
    },
    /// Has an agent that moved here because it asked to carry on with its
    /// task, once the one it was settled, so the two never work at once. An
    /// agent you wrote to first is left be. The outcome is
    /// [`crate::message::ActionOutcome::Done`]. Since
    /// [`crate::message::MOVE_SELF_SINCE`]; a device from before refuses
    /// it, and the agent waits there for a message.
    CarryOn {
        /// The agent that arrived.
        agent: AgentId,
        /// The name of the device it left.
        from: String,
    },

    /// Says whether the move `key` names brought an agent here already. The
    /// outcome is [`crate::message::ActionOutcome::Started`] with it, or
    /// `Done` when none came. Since [`crate::message::WORK_MOVES_SINCE`].
    HasCome {
        /// The move.
        key: IdempotencyKey,
    },

    // The work that goes along, since [`crate::message::WORK_MOVES_SINCE`].
    // A device from before refuses the first of them, the look, or leaves
    // out where the work would land, and then it stays. `key` names the
    // move.
    /// Says what work is in an agent's folder, also while it works. The
    /// outcome is [`crate::message::ActionOutcome::WorkLooked`].
    LookAtWork {
        /// The agent.
        agent: AgentId,
        /// The commits the device it goes to has, which needn't go, once
        /// that's known.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        has: Vec<String>,
    },
    /// Packs the work in the folder of an agent that left, beside the
    /// checkout, which stays as it is. The outcome is
    /// [`crate::message::ActionOutcome::WorkPacked`].
    PackWork {
        /// The move.
        key: IdempotencyKey,
        /// The agent that left.
        agent: AgentId,
        /// The commits the other device has.
        has: Vec<String>,
        /// The token of the programs you agreed git may run for it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        trusted: Option<String>,
    },
    /// Reads a part of the packed work. The outcome is
    /// [`crate::message::ActionOutcome::WorkPart`].
    ReadWork {
        /// The move.
        key: IdempotencyKey,
        /// Where the part starts, in the pack's files laid end to end.
        #[specta(type = specta_typescript::Number)]
        offset: u64,
        /// How many bytes to read, at most [`crate::work::MAX_WORK_PART`].
        len: u32,
    },
    /// Tells the device the agent goes to what comes, so it makes room. The
    /// same ask again picks up where the parts stopped. The outcome is
    /// [`crate::message::ActionOutcome::WorkTaken`].
    ExpectWork {
        /// The move.
        key: IdempotencyKey,
        /// Where the agent goes.
        to: MoveTo,
        /// What comes.
        pack: Box<WorkPack>,
        /// The branch it lands on.
        branch: String,
        /// The token of the programs you agreed git may run there.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        trusted: Option<String>,
        /// As in [`AgentMoveStep::Check`]. What you trusted of the
        /// project's files there doesn't count for these either.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        unproven: bool,
    },
    /// Hands over the next part. The outcome is
    /// [`crate::message::ActionOutcome::WorkTaken`].
    WriteWork {
        /// The move.
        key: IdempotencyKey,
        /// Where the part starts.
        #[specta(type = specta_typescript::Number)]
        offset: u64,
        /// Its bytes, in base64.
        data: String,
    },
    /// Unpacks the work into a worktree of its own, then reads that back.
    /// The outcome is [`crate::message::ActionOutcome::WorkLanded`].
    LandWork {
        /// The move.
        key: IdempotencyKey,
    },
    /// Clears what the device still keeps for a move: the packed files, and
    /// a worktree no agent started in. The outcome is
    /// [`crate::message::ActionOutcome::Done`], also when there's nothing.
    DropWork {
        /// The move.
        key: IdempotencyKey,
    },

    // Making the place an agent goes to, since
    // [`crate::message::MOVE_MAKES_SINCE`]. A device from before refuses
    // each of these. `key` names the move.
    /// Says what the device the agent is on knows of its project, so the
    /// other can tell what it would make for it. The outcome is
    /// [`crate::message::ActionOutcome::ProjectLooked`].
    LookAtProject {
        /// The agent.
        agent: AgentId,
    },
    /// Says what the device could make for an agent whose project it lacks,
    /// and makes nothing. The outcome is
    /// [`crate::message::ActionOutcome::CouldMake`], or `Refused` with why
    /// it can't make any and what to do.
    CouldMake {
        /// What it's for.
        ask: Box<MakeAsk>,
        /// The work in the agent's folder, as in [`AgentMoveStep::Check`],
        /// so each place says what becomes of it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        work: Option<Box<WorkLook>>,
        /// As in [`AgentMoveStep::Check`].
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        #[specta(optional)]
        unproven: bool,
    },
    /// Has the device make the place you said yes to, unless it would make
    /// another one by now. Asked again, it says how that stands and never
    /// makes a second one. The outcome is
    /// [`crate::message::ActionOutcome::MakeStands`], or `Refused` with why
    /// it failed once what it made is gone.
    Make {
        /// The move.
        key: IdempotencyKey,
        /// What you said yes to.
        order: Box<MakeOrder>,
    },
    /// Removes what the device made for the move, and nothing that was there
    /// before or that somebody uses. The outcome is
    /// [`crate::message::ActionOutcome::Unmade`], also when there's nothing.
    Unmake {
        /// The move.
        key: IdempotencyKey,
    },
    /// Packs the code of an agent's project on the device the agent is on,
    /// as a clone of its remote would have it, beside the checkout, which
    /// stays as it is. The outcome is
    /// [`crate::message::ActionOutcome::CodePacked`].
    PackCode {
        /// The move.
        key: IdempotencyKey,
        /// The agent.
        agent: AgentId,
    },
    /// Reads a part of the packed code. The outcome is
    /// [`crate::message::ActionOutcome::WorkPart`].
    ReadCode {
        /// The move.
        key: IdempotencyKey,
        /// Where the part starts.
        #[specta(type = specta_typescript::Number)]
        offset: u64,
        /// How many bytes to read, at most
        /// [`crate::work::MAX_WORK_PART`].
        len: u32,
    },
    /// Tells the device that waits for the code what comes. The same again
    /// picks up where the parts stopped. The outcome is
    /// [`crate::message::ActionOutcome::WorkTaken`].
    ExpectCode {
        /// The move.
        key: IdempotencyKey,
        /// What comes.
        entries: Vec<ManifestEntry>,
    },
    /// Hands it the next part. The outcome is
    /// [`crate::message::ActionOutcome::WorkTaken`].
    WriteCode {
        /// The move.
        key: IdempotencyKey,
        /// Where the part starts.
        #[specta(type = specta_typescript::Number)]
        offset: u64,
        /// Its bytes, in base64.
        data: String,
    },
    /// Clears the packed code. The outcome is
    /// [`crate::message::ActionOutcome::Done`].
    DropCode {
        /// The move.
        key: IdempotencyKey,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_origin_from_before_wake_reads_as_no_wake() {
        let json = serde_json::json!({
            "permission": PermissionId::derive("p"),
            "by": {"kind": "key", "key": KeyId::derive("k")},
            "device": DeviceId::derive("d"),
        });
        let origin: AgentOrigin = serde_json::from_value(json).expect("the origin reads");
        assert!(!origin.wake);
        assert_eq!(origin.level, 0);
    }

    #[test]
    fn a_permission_round_trips() {
        let permission = Permission {
            id: PermissionId::derive("p"),
            holder: Actor::Agent {
                agent: AgentId::derive("a"),
            },
            home: DeviceId::derive("d"),
            devices: vec![DeviceId::derive("d")],
            vendors: vec![Vendor::Codex],
            accounts: None,
            places: Some(vec![AgentPlace::Folder {
                path: "/work".into(),
            }]),
            depth: DEPTH,
            limits: Limits {
                max_started: Some(4),
                ..Limits::default()
            },
            test_kinds: vec![TestKind::IosSimulator],
            leave_container: LeaveContainer::Never,
            reach: Some(Reach::Picked),
            picks: vec![
                Pick {
                    target: PickTarget::Agent {
                        agent: AgentId::derive("b"),
                        device: DeviceId::derive("d"),
                    },
                    level: AccessLevel::Control,
                    pill: Some(PillGrant {
                        until: ControlUntil::ReplyEnds,
                        message: Some(IdempotencyKey::derive("send")),
                        at: Timestamp(1),
                    }),
                },
                Pick {
                    target: PickTarget::Project {
                        project: ProjectId::derive("p"),
                    },
                    level: AccessLevel::Read,
                    pill: None,
                },
            ],
            starts: false,
            tests: Some(TestDevices::Allowed),
            timed: vec![TimedRight {
                right: Timed::Lease {
                    kind: TestKind::AndroidEmulator,
                    device: DeviceId::derive("d"),
                },
                until: Timestamp(5),
            }],
        };
        let mut json = serde_json::to_value(&permission).expect("it serializes");
        assert_eq!(json["tests"], "allowed");
        assert_eq!(json["timed"][0]["right"]["type"], "lease");
        assert_eq!(json["holder"]["kind"], "agent");
        assert_eq!(json["test_kinds"], serde_json::json!(["ios_simulator"]));
        assert_eq!(json["reach"], "picked");
        assert_eq!(json["picks"][0]["target"]["type"], "agent");
        assert_eq!(json["picks"][0]["pill"]["until"], "reply_ends");
        let back: Permission = serde_json::from_value(json.clone()).expect("it reads back");
        assert_eq!(back, permission);
        assert_eq!(json["leave_container"], "never");
        // One from before test hosts leases nothing, one from before
        // containers asked asks, and one from before reach reaches every
        // agent and starts them.
        for field in [
            "test_kinds",
            "leave_container",
            "reach",
            "picks",
            "starts",
            "tests",
            "timed",
        ] {
            json.as_object_mut().unwrap().remove(field);
        }
        let old: Permission = serde_json::from_value(json).expect("an old one reads");
        assert!(old.test_kinds.is_empty());
        assert_eq!(old.test_devices(), TestDevices::Ask);
        assert!(old.timed.is_empty());
        let kinds = Permission {
            test_kinds: vec![TestKind::IosSimulator],
            ..old.clone()
        };
        assert_eq!(kinds.test_devices(), TestDevices::Allowed);
        assert_eq!(old.leave_container, LeaveContainer::Ask);
        assert_eq!(old.reach, None);
        assert_eq!(old.reach(), Reach::All);
        assert!(old.picks.is_empty());
        assert!(old.starts);
        assert!(!old.uses_reach());
        // And it writes no reach, so an older app reads it as before.
        let json = serde_json::to_value(&old).unwrap();
        assert!(json.get("reach").is_none());
        assert!(json.get("picks").is_none());
        assert!(json.get("tests").is_none());
        assert!(json.get("timed").is_none());
        let timed = TimedRight {
            right: Timed::Start {
                device: DeviceId::derive("d"),
            },
            until: Timestamp(10),
        };
        let holds = Permission {
            timed: vec![timed],
            ..old
        };
        assert_eq!(holds.timed_at(Timestamp(9)).count(), 1);
        assert_eq!(holds.timed_at(Timestamp(10)).count(), 0);
    }

    #[test]
    fn a_pick_without_a_level_reads_as_read() {
        let pick: Pick = serde_json::from_value(serde_json::json!({
            "target": {"type": "project", "project": ProjectId::derive("p")},
        }))
        .expect("it reads");
        assert_eq!(pick.level, AccessLevel::Read);
        assert_eq!(pick.pill, None);
        let pill: PillGrant =
            serde_json::from_value(serde_json::json!({ "at": 5 })).expect("a bare pill reads");
        assert_eq!(pill.until, ControlUntil::Revoked);
        assert!(AccessLevel::Control > AccessLevel::Read);
    }

    #[test]
    fn an_answer_without_images_reads_and_writes_as_before() {
        let old = serde_json::json!({ "text": "ok", "failed": false });
        let answer: ToolAnswer = serde_json::from_value(old.clone()).expect("it reads");
        assert!(answer.images.is_empty());
        assert_eq!(serde_json::to_value(&answer).unwrap(), old);
        let entry: PeerEntry = serde_json::from_value(serde_json::json!({
            "device": DeviceId::derive("d"),
            "name": "devbox",
            "routes": [],
            "host_key": "",
        }))
        .expect("an old entry reads");
        assert!(entry.test_kinds.is_empty());
        assert!(!entry.home);
        assert_eq!(entry.model_server, None);
        assert!(entry.models_from.is_empty());
        // And one with neither writes as before.
        let json = serde_json::to_value(&entry).unwrap();
        assert!(json.get("model_server").is_none());
        assert!(json.get("models_from").is_none());
    }

    #[test]
    fn a_check_from_before_room_reads_as_not_checked_and_a_newer_shortage_is_left_out() {
        let check = serde_json::json!({
            "device": "devbox",
            "vendor": "claude",
            "account": "Work",
            "model": "Opus",
            "place": "/work/app",
            "workspace": WorkspaceId::derive("app"),
        });
        let old: MoveCheck = serde_json::from_value(check.clone()).expect("an old one reads");
        assert_eq!(old.room, None);
        assert_eq!(serde_json::to_value(&old).unwrap(), check);
        let room = serde_json::json!({
            "mem_available": 1, "mem_total": 2, "cpu_percent": null, "cpu_count": 8,
            "disk_free": null, "os": "linux", "arch": "x86_64", "cli": true,
            "signed_in": null, "project": null, "short": ["memory", "battery"],
            "limits": {"memory_gb": 4},
        });
        let room: MoveRoom = serde_json::from_value(room).expect("a newer one reads");
        assert_eq!(room.short, [MoveShort::Memory]);
        assert_eq!(
            room.limits,
            MoveLimits {
                memory_gb: 4,
                ..MoveLimits::default()
            }
        );
        let wild = MoveLimits {
            memory_gb: u16::MAX,
            disk_gb: 1,
            cpu_percent: 200,
            work_mb: u32::MAX,
        };
        assert_eq!(
            wild.in_range(),
            MoveLimits {
                memory_gb: MoveLimits::MAX_GB,
                disk_gb: 1,
                cpu_percent: 100,
                work_mb: MoveLimits::MAX_WORK_MB,
            }
        );
    }

    #[test]
    fn a_step_this_build_doesnt_know_reads_as_a_request_it_refuses() {
        // What an older device makes of `carry_on`, so the home hears a
        // refusal rather than nothing.
        let message = serde_json::json!({
            "type": "peer_request",
            "key": IdempotencyKey::derive("k"),
            "request": {"kind": "move", "step": {"step": "teleport", "agent": AgentId::derive("a")}},
        });
        let message: crate::ClientMessage = serde_json::from_value(message).expect("it reads");
        let crate::ClientMessage::PeerRequest { request, .. } = message else {
            panic!("a peer request: {message:?}");
        };
        assert_eq!(request, PeerRequest::Unknown);
        let step = AgentMoveStep::CarryOn {
            agent: AgentId::derive("a"),
            from: "Mac".into(),
        };
        let json = serde_json::to_value(&step).unwrap();
        assert_eq!(json["step"], "carry_on");
        assert_eq!(serde_json::from_value::<AgentMoveStep>(json).unwrap(), step);
        // And a check from before projects names none.
        let check = serde_json::json!({"step": "check", "to": {
            "device": DeviceId::derive("d"),
            "account": AccountId::derive("a"),
            "place": {"type": "folder", "path": "/work"},
        }});
        let step: AgentMoveStep = serde_json::from_value(check).expect("an old check reads");
        assert!(matches!(
            step,
            AgentMoveStep::Check {
                project: None,
                work: None,
                ..
            }
        ));
    }

    #[test]
    fn a_devices_controls_from_before_standing_yeses_list_none() {
        let old = serde_json::json!({"device": DeviceId::derive("d"), "grants": []});
        let controls: AgentControls = serde_json::from_value(old.clone()).expect("it reads");
        assert!(controls.moves.is_empty());
        assert_eq!(serde_json::to_value(&controls).unwrap(), old);
        // One from before agents elsewhere could ask was for one at home.
        let right = serde_json::json!({
            "agent": {"device": DeviceId::derive("d"), "agent": AgentId::derive("a")},
            "to": DeviceId::derive("e"),
            "at": 5,
        });
        let read: MoveRight = serde_json::from_value(right.clone()).expect("it reads");
        assert_eq!(read.bounds, None);
        assert_eq!(serde_json::to_value(read).unwrap(), right);
    }

    #[test]
    fn what_a_device_says_of_its_agents_own_move_leaves_no_room_for_a_yes() {
        let ask = OwnMoveAsk {
            key: IdempotencyKey::derive("k"),
            to: DeviceId::derive("mac"),
            account: None,
            model: None,
            place: None,
            departure: Departure {
                device: "devbox".into(),
                title: "Fix login".into(),
                mode: PermissionMode::Ask,
                effort: None,
                brief: None,
                container: None,
                unsaved: None,
                notify: None,
            },
            vendor: Vendor::Claude,
            label: "Work".into(),
            project: None,
            project_name: String::new(),
        };
        let asks = OwnMove::Ask { ask: Box::new(ask) };
        let json = serde_json::to_value(&asks).unwrap();
        assert_eq!(json["about"], "ask");
        // Every field there is. A new one that says you approved, that a
        // device was checked or that the agent may go would be a way in.
        let fields =
            |value: &Value| -> Vec<String> { value.as_object().unwrap().keys().cloned().collect() };
        assert_eq!(
            fields(&json["ask"]),
            ["departure", "key", "label", "to", "vendor"]
        );
        assert_eq!(
            fields(&json["ask"]["departure"]),
            ["device", "mode", "title"]
        );
        assert_eq!(serde_json::from_value::<OwnMove>(json).unwrap(), asks);
        for (word, about) in [
            (
                OwnMove::Ready {
                    key: IdempotencyKey::derive("k"),
                    unsaved: Some(false),
                },
                "ready",
            ),
            (
                OwnMove::Off {
                    key: IdempotencyKey::derive("k"),
                },
                "off",
            ),
        ] {
            let json = serde_json::to_value(&word).unwrap();
            assert_eq!(json["about"], about);
            assert_eq!(serde_json::from_value::<OwnMove>(json).unwrap(), word);
        }
        // A word from a newer device reads as a request this one refuses.
        let message = serde_json::json!({
            "type": "peer_request",
            "key": IdempotencyKey::derive("k"),
            "request": {
                "kind": "own_move",
                "agent": AgentId::derive("a"),
                "ask": {"about": "approved"},
            },
        });
        let message: crate::ClientMessage = serde_json::from_value(message).expect("it reads");
        assert!(matches!(
            message,
            crate::ClientMessage::PeerRequest {
                request: PeerRequest::Unknown,
                ..
            }
        ));
        // And one leaving from before own moves names none.
        let leave = serde_json::json!({"step": "leave", "agent": AgentId::derive("a")});
        let leave: AgentMoveStep = serde_json::from_value(leave).expect("it reads");
        assert!(matches!(
            leave,
            AgentMoveStep::Leave {
                stop: false,
                own: None,
                ..
            }
        ));
    }

    #[test]
    fn model_streams_holds_and_shared_servers_round_trip() {
        let server = ModelServerId::derive("model-server:mac:managed");
        let stream = StreamId::generate();
        for request in [
            PeerRequest::ModelStream { stream, server },
            PeerRequest::ModelHold {
                server,
                models: vec!["qwen@q4".into()],
            },
        ] {
            let json = serde_json::to_value(&request).unwrap();
            assert_eq!(
                serde_json::from_value::<PeerRequest>(json).unwrap(),
                request
            );
        }
        let json = serde_json::to_value(PeerRequest::ModelStream { stream, server }).unwrap();
        assert_eq!(json["kind"], "model_stream");

        let entry = PeerEntry {
            device: DeviceId::derive("mac"),
            name: "Home Mac".into(),
            routes: Vec::new(),
            host_key: String::new(),
            test_kinds: Vec::new(),
            home: false,
            model_server: Some(LinkedModels {
                server,
                label: "Home Mac".into(),
                models: Vec::new(),
            }),
            models_from: vec![DeviceId::derive("devbox")],
        };
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["model_server"]["label"], "Home Mac");
        assert_eq!(serde_json::from_value::<PeerEntry>(json).unwrap(), entry);
    }
}
