// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The dispatcher: an agent on the Mac behind the header's text field. It
//! reads what MaxHQ knows, asks what a request leaves open, and submits a
//! plan. Nothing in the plan runs until you confirm it in the app.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::agents::{MoveTo, TestDevices};
use crate::ids::{AgentId, DeviceId, IdempotencyKey, ProjectId, TaskId, WorkspaceId};
use crate::leases::TestKind;
use crate::message::{AgentSpec, ToolTarget, UserInput, TASK_ONCE_SINCE};
use crate::model::{DeviceSettingChange, InboxChange, PermissionMode};
use crate::tasks::{TaskCheck, TaskTarget, Trigger};
use crate::time::Timestamp;
use crate::timeline::AttachmentRef;
use crate::OLDEST_PROTOCOL_VERSION;

/// A device's dispatcher, as its `maxd` publishes it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Dispatcher {
    /// The device it runs on.
    pub device: DeviceId,
    /// The workspace of its own folder. Its agents run there, and clients
    /// leave them out of the sidebar.
    pub workspace: WorkspaceId,
    /// The agent of the conversation now. None before the first request,
    /// and after you start a new conversation.
    pub agent: Option<AgentId>,
    /// The plan it submitted, until you confirm or dismiss it.
    pub plan: Option<Plan>,
    /// The changes it made at once that Undo may still put back, by the
    /// key on each one's card. An older `maxd` leaves it out, which reads
    /// as none.
    #[serde(default)]
    pub undo: Vec<IdempotencyKey>,
}

impl Dispatcher {
    /// Shapes the dispatcher for a client speaking `protocol`: a plan with
    /// a step it can't show whole stays out, so nobody confirms a command
    /// or a time their app doesn't show.
    pub fn for_protocol(&mut self, protocol: u32) {
        self.plan
            .take_if(|plan| plan.items.iter().any(|item| item.step.since() > protocol));
    }
}

/// What the dispatcher proposes to do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Plan {
    /// Numbers each plan, so a confirm runs the one you saw.
    pub id: u32,
    /// The items, which run in this order.
    pub items: Vec<PlanItem>,
}

/// One item of a plan.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct PlanItem {
    /// Why it's in the plan, in one line.
    pub reason: String,
    /// What it does.
    pub step: PlanStep,
}

/// What one item of a plan does.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PlanStep {
    /// Starts an agent. One with no first message starts idle.
    StartAgent {
        /// The device it starts on.
        device: DeviceId,
        /// What it should be.
        spec: Box<AgentSpec>,
        /// The request's files its first message hands on, for the plan's
        /// card. The agent gets copies of its own once the item runs. None
        /// before [`crate::message::DISPATCHER_FILES_SINCE`].
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[specta(optional)]
        files: Vec<AttachmentRef>,
    },
    /// Sends an agent that runs a message.
    SendMessage {
        /// The device the agent is on.
        device: DeviceId,
        /// The agent.
        agent: AgentId,
        /// The message, as the dispatcher wrote it.
        text: String,
        /// The message as it goes, when it hands on something from the
        /// request, such as a file or a quote. None before
        /// [`crate::message::DISPATCHER_FILES_SINCE`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        input: Option<Box<UserInput>>,
        /// The request's files it hands on, as in [`Self::StartAgent`].
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[specta(optional)]
        files: Vec<AttachmentRef>,
    },
    /// Makes a scheduled task.
    ScheduleTask {
        /// The device that holds and runs it.
        device: DeviceId,
        /// Its name.
        name: String,
        /// What each run sends.
        prompt: String,
        /// What makes it run.
        trigger: Box<Trigger>,
        /// The command its device runs before each run. None before
        /// [`crate::message::TASK_ONCE_SINCE`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[specta(optional)]
        check: Option<TaskCheck>,
        /// The agent each run reaches.
        target: PlanTarget,
    },
    /// Moves an agent to another device: it stops and settles, and a new
    /// one starts there from a summary of its conversation.
    MoveAgent {
        /// The device the agent is on.
        device: DeviceId,
        /// The agent.
        agent: AgentId,
        /// Where it goes.
        to: MoveTo,
    },
    /// Changes MaxHQ itself: an agent's name, inbox or mode, a project, a
    /// workspace, a task, the device's settings or tools, or a permission.
    /// A `maxd` from before [`crate::message::DISPATCHER_ADMIN_SINCE`]
    /// never plans one.
    Admin {
        /// The device it changes.
        device: DeviceId,
        /// What it does.
        action: AdminAction,
    },
}

impl PlanStep {
    /// The first protocol whose clients show all of this step, of those
    /// that [`Dispatcher::for_protocol`] keeps a plan from.
    fn since(&self) -> u32 {
        match self {
            Self::ScheduleTask { check: Some(_), .. } => TASK_ONCE_SINCE,
            Self::ScheduleTask { trigger, .. } => trigger.since(),
            _ => OLDEST_PROTOCOL_VERSION,
        }
    }
}

/// A change the dispatcher makes to MaxHQ itself, as a plan item or at
/// once. Each one is a request the app already sends.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum AdminAction {
    /// Renames an agent.
    RenameAgent {
        /// The agent.
        agent: AgentId,
        /// Its new title.
        title: String,
    },
    /// Snoozes, wakes, settles or unsettles an agent, or puts its inbox
    /// back as it was.
    SetInbox {
        /// The agent.
        agent: AgentId,
        /// The change.
        change: InboxChange,
    },
    /// Marks what an agent did as read.
    MarkRead {
        /// The agent.
        agent: AgentId,
    },
    /// Sets an agent's permission mode.
    SetMode {
        /// The agent.
        agent: AgentId,
        /// The mode.
        mode: PermissionMode,
    },
    /// Sets an agent's model.
    SetModel {
        /// The agent.
        agent: AgentId,
        /// The model.
        model: String,
    },
    /// Sets an agent's effort level.
    SetEffort {
        /// The agent.
        agent: AgentId,
        /// The level, or none for its model's default.
        effort: Option<String>,
    },
    /// Stops an agent's turn.
    Interrupt {
        /// The agent.
        agent: AgentId,
    },
    /// Stops an agent.
    StopAgent {
        /// The agent.
        agent: AgentId,
    },
    /// Deletes an agent and its timeline.
    DeleteAgent {
        /// The agent.
        agent: AgentId,
    },
    /// Hides a project from the sidebar, or shows it again.
    HideProject {
        /// The project.
        project: ProjectId,
        /// Whether it's hidden.
        hidden: bool,
    },
    /// Changes some of a project's settings on the device.
    SetProject {
        /// The project.
        project: ProjectId,
        /// The settings to change.
        changes: Vec<ProjectSettingChange>,
    },
    /// Starts a workspace.
    StartWorkspace {
        /// The workspace.
        workspace: WorkspaceId,
    },
    /// Stops a workspace.
    StopWorkspace {
        /// The workspace.
        workspace: WorkspaceId,
    },
    /// Turns a scheduled task on or off.
    SetTask {
        /// The task.
        task: TaskId,
        /// Whether it runs.
        enabled: bool,
    },
    /// Runs a scheduled task now.
    RunTask {
        /// The task.
        task: TaskId,
    },
    /// Deletes a scheduled task.
    DeleteTask {
        /// The task.
        task: TaskId,
    },
    /// Changes some of the device's settings.
    ChangeSettings {
        /// The settings to change.
        changes: Vec<DeviceSettingChange>,
    },
    /// Updates agent CLIs on the device and in its workspaces.
    UpdateTools {
        /// The CLIs and where.
        tools: Vec<ToolTarget>,
    },
    /// Lets an agent start, message and stop agents.
    GrantPermission {
        /// The agent.
        agent: AgentId,
        /// The devices it may run agents on.
        devices: Vec<DeviceId>,
        /// How many levels of agents may run below it.
        depth: u8,
        /// Whether it may lease test devices. One sent before this asks.
        /// Since [`crate::message::ACCESS_ASK_SINCE`].
        #[serde(default)]
        tests: TestDevices,
        /// The kinds it leases without asking, with `tests` at
        /// [`TestDevices::Allowed`].
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        #[specta(optional)]
        test_kinds: Vec<TestKind>,
    },
    /// Takes back what an agent was allowed to run.
    RevokePermission {
        /// The agent.
        agent: AgentId,
    },
}

/// One of a project's settings on a device, for
/// [`AdminAction::SetProject`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "field", rename_all = "snake_case")]
pub enum ProjectSettingChange {
    /// Whether its agents start again after a restart.
    ResumeOnRestart {
        /// The new value.
        value: bool,
    },
    /// Whether an agent settles once its PR merges.
    SettleOnMerge {
        /// The new value.
        value: bool,
    },
    /// The days after which an idle agent settles, or none for the
    /// device's own.
    AutoSettleDays {
        /// The new value.
        value: Option<u16>,
    },
    /// The ports its workspaces don't offer to forward.
    IgnoredPorts {
        /// The new value.
        value: Vec<u16>,
    },
}

/// The agent a planned task's runs reach.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PlanTarget {
    /// An agent that runs now, or a new agent for each run.
    Task {
        /// The target, as the task keeps it.
        target: TaskTarget,
    },
    /// The agent an earlier item of the same plan starts.
    Item {
        /// That item's place in the plan, from 0.
        item: u32,
    },
}

/// How one item of a confirmed plan went.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PlanOutcome {
    /// The agent started.
    Started {
        /// The new agent.
        agent: AgentId,
    },
    /// The message went to the agent.
    Sent {
        /// The agent.
        agent: AgentId,
    },
    /// The task was saved.
    TaskSaved {
        /// The new task.
        task: TaskId,
    },
    /// The change was made.
    Done,
    /// The item didn't go, and the items after it didn't run.
    Failed {
        /// Why, for a person to read.
        reason: String,
    },
    /// An outcome from a newer `maxd`. The item went, and how needs a newer
    /// app to show.
    Unknown,
}

/// One conversation with a device's dispatcher. Each runs its own agent, so
/// a chat you pick or the dispatcher moves a message to resumes where it
/// stopped. Since protocol 53.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DispatcherChat {
    /// The agent that holds the conversation, which also names the chat.
    pub agent: AgentId,
    /// The device the dispatcher runs on.
    pub device: DeviceId,
    /// Counts the device's chats from 1, so the dispatcher can name one in
    /// a tool call.
    pub number: u32,
    /// Its title. Empty until the dispatcher names it or you rename it.
    pub title: String,
    /// What it's about, in one line.
    pub summary: String,
    /// The project it's about, if one. Save to Notes writes there.
    pub project: Option<ProjectId>,
    /// When you last wrote in it or picked it.
    pub active_at: Timestamp,
    /// Whether you archived it. Clients also show one untouched for a week
    /// as archived.
    pub archived: bool,
    /// The chat the dispatcher moved your last message to, until you write
    /// again. Keep here moves it back.
    pub moved_to: Option<AgentId>,
}

/// What you do to one dispatcher chat. Delete one with `DeleteAgent`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatAct {
    /// Makes it the conversation now.
    Pick,
    /// Gives it your own title, which the dispatcher then keeps.
    Rename {
        /// The new title.
        title: String,
    },
    /// Archives it, or brings it back.
    Archive {
        /// Whether it's archived.
        archived: bool,
    },
    /// Moves the message the dispatcher moved out of this chat back here,
    /// and has this chat answer it.
    KeepHere,
    /// Makes it the conversation now and asks its agent to save it to
    /// Notes.
    SaveNote,
}

#[cfg(test)]
mod tests {
    use crate::tasks::{Zone, CHECK_MINUTES};

    use super::*;

    #[test]
    fn an_older_client_gets_no_plan_it_cant_show_whole() {
        let device = DeviceId::derive("d");
        let schedule = |trigger, check| PlanStep::ScheduleTask {
            device,
            name: "Deploy".into(),
            prompt: "Deploy it".into(),
            trigger: Box::new(trigger),
            check,
            target: PlanTarget::Item { item: 0 },
        };
        let every = Trigger::Every { minutes: 5 };
        let once = Trigger::Once {
            at: Timestamp(1),
            zone: Zone("UTC".into()),
            done: false,
        };
        let check = TaskCheck {
            command: "git fetch".into(),
            minutes: CHECK_MINUTES,
            folder: None,
        };
        for (step, shown) in [
            (schedule(every.clone(), None), true),
            (schedule(every, Some(check)), false),
            (schedule(once, None), false),
        ] {
            let whole = Dispatcher {
                device,
                workspace: WorkspaceId::derive("dispatcher"),
                agent: None,
                plan: Some(Plan {
                    id: 1,
                    items: vec![PlanItem {
                        reason: "You asked".into(),
                        step,
                    }],
                }),
                undo: Vec::new(),
            };
            let mut older = whole.clone();
            older.for_protocol(TASK_ONCE_SINCE - 1);
            assert_eq!(older.plan.is_some(), shown);
            let mut newer = whole.clone();
            newer.for_protocol(TASK_ONCE_SINCE);
            assert_eq!(newer, whole);
        }
    }
}
