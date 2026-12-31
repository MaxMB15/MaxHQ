// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The dispatcher's tools for running MaxHQ itself, one for each area,
//! each with an `action`, and the risk table that says which changes it
//! makes at once, which it asks about first and which it never makes. Each
//! change is a request the app already sends.

use std::time::Duration;

use maxhq_protocol::agents::TestDevices;
use maxhq_protocol::dispatch::{AdminAction, PlanStep, PlanTarget, ProjectSettingChange};
use maxhq_protocol::ids::{AgentId, DeviceId};
use maxhq_protocol::leases::TestKind;
use maxhq_protocol::limits::{AgentLimits, MemoryLimit, MemoryMode, MEMORY_LIMITS_GIB};
use maxhq_protocol::local_models::LocalModelSettings;
use maxhq_protocol::message::{SendMode, ToolTarget};
use maxhq_protocol::model::{
    DeviceSettingChange, DeviceSettings, Inbox, InboxChange, PermissionMode, COMPACT_AT_MIN,
};
use maxhq_protocol::model::{ProjectSettings, Tool as Cli};
use maxhq_protocol::state::ToolPlace;
use maxhq_protocol::tasks::TaskTarget;
use maxhq_protocol::time::Timestamp;
use serde_json::{json, Map, Value};

use super::agents::{flag, id, named, number, text, MAX_TITLE};
use super::dispatch::{self, Start, Step};
use super::{fields, tasks, Call, Tool};
use crate::agents::{self, mode_rank};

/// The most things one change touches, and the most changes one request
/// makes without asking, before the dispatcher asks first.
pub const MAX_AT_ONCE: usize = 5;

/// The longest snooze, in minutes: 30 days.
const MAX_SNOOZE: u64 = 30 * 24 * 60;

/// The deepest a grant lets agents run below the one that holds it.
const MAX_DEPTH: u64 = 3;

/// The tools the dispatcher shares with other agents that change
/// something. Its copies take `asked` too.
pub const SHARED: [Tool; 7] = [
    Tool::StartAgent,
    Tool::SendAgent,
    Tool::InterruptAgent,
    Tool::MoveAgent,
    Tool::ScheduleTask,
    Tool::RunTaskNow,
    Tool::DeleteTask,
];

/// What `asked` reads, in each acting tool the dispatcher has.
const ASKED: &str = "True when the user's request asked for exactly this. False when it's \
                     your own idea, which the user then confirms.";

/// What `user_words` reads, in the dispatcher's start_agent and
/// schedule_task.
const USER_WORDS: &str = "Only when the user's own message asked for the `mode` you set: their \
                          exact words that name it, copied. Leave it out otherwise. Above the \
                          device's default mode, the user confirms the start unless their \
                          words name that mode.";

/// A change, checked: what it does, and on which device.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Act {
    /// The device, or none for this one.
    pub device: Option<DeviceId>,
    /// What it does.
    pub action: AdminAction,
    /// The fields each local_models change in `action` names, by its place
    /// in the changes, and none for any other change. [`Act::filled`]
    /// keeps the rest at the device's values.
    pub named: Vec<Option<Map<String, Value>>>,
}

impl Act {
    /// What the change does, with each local_models field it leaves out
    /// kept at `now`, the device's local model settings. `now` is none for
    /// another device, whose settings this one can't see, so a change there
    /// must name every field.
    pub fn filled(self, now: Option<&LocalModelSettings>) -> Result<AdminAction, String> {
        let mut changes = match self.action {
            AdminAction::ChangeSettings { changes } => changes,
            action => return Ok(action),
        };
        let mut now = now.cloned();
        for (change, named) in changes.iter_mut().zip(self.named) {
            let (DeviceSettingChange::LocalModels { value }, Some(named)) = (change, named) else {
                continue;
            };
            let Some(now) = &mut now else {
                let every = fields_of(&LocalModelSettings::default());
                if every.keys().all(|field| named.contains_key(field)) {
                    continue;
                }
                return Err(ELSEWHERE.into());
            };
            let mut filled = fields_of(now);
            filled.extend(named);
            // A later change in the same call starts from this one.
            *now = serde_json::from_value(Value::Object(filled)).map_err(|_| SETTING)?;
            **value = now.clone();
        }
        Ok(AdminAction::ChangeSettings { changes })
    }
}

/// Local model settings as the fields a change names.
fn fields_of(settings: &LocalModelSettings) -> Map<String, Value> {
    match serde_json::to_value(settings) {
        Ok(Value::Object(fields)) => fields,
        _ => Map::new(),
    }
}

/// What the dispatcher hears for a device setting change it can't read.
const SETTING: &str = "Each change needs a `field` Settings has and a `value` it takes.";

/// What the dispatcher hears for a local_models change on another device
/// that leaves fields out.
const ELSEWHERE: &str = "This device can't see another device's local model settings, \
                         so a local_models change there must give every field.";

/// What the dispatcher hears for a local_models value that isn't an object.
const OBJECT: &str = "Give local_models an object of the fields to change.";

/// What a dispatcher call that changes something does: what a plan item
/// does, or a change to MaxHQ itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Wants {
    /// Starts, messages or moves an agent, or makes a task.
    Step(Step),
    /// Changes MaxHQ itself.
    Act(Act),
}

/// How the dispatcher goes about a change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Risk {
    /// It makes it at once and says so.
    Direct,
    /// It adds it to a plan the user confirms.
    Confirm,
    /// It never makes it.
    Never,
}

/// Whether the call asked for exactly what it does, as its `asked` says.
/// Left out reads as false, so the user confirms it.
pub fn asked(arguments: &Value) -> bool {
    fields(arguments)
        .ok()
        .and_then(|args| flag(&args, "asked").ok().flatten())
        .unwrap_or(false)
}

/// Whether a tool changes something when the dispatcher calls it.
pub fn acts(tool: Tool) -> bool {
    SHARED.contains(&tool) || tool.administers()
}

/// Adds `asked` to the schema of a tool the dispatcher shares.
pub(super) fn add_asked(schema: &mut Value) {
    schema["properties"]["asked"] = json!({"type": "boolean", "description": ASKED});
    if let Some(required) = schema["required"].as_array_mut() {
        required.push("asked".into());
    }
}

/// The user's words the dispatcher quotes for the mode it starts an agent
/// in, or none.
pub fn user_words(arguments: &Value) -> Option<String> {
    fields(arguments)
        .ok()
        .and_then(|args| text(&args, "user_words").ok().flatten())
}

/// Adds `user_words` to the schema of the dispatcher's copy of a tool that
/// starts an agent.
pub(super) fn add_user_words(schema: &mut Value) {
    schema["properties"]["user_words"] = json!({"type": "string", "description": USER_WORDS});
}

/// The mode a start, or a task that starts a new agent, runs its agent in
/// when that's above `default`, the device's: Full access always, and any
/// other mode that ranks above the default. None when it names no mode, so
/// the agent runs in the default. The user confirms such a start, unless
/// they asked for that mode in their own words.
pub fn raised(step: &PlanStep, default: PermissionMode) -> Option<PermissionMode> {
    let spec = match step {
        PlanStep::StartAgent { spec, .. } => spec,
        PlanStep::ScheduleTask {
            target:
                PlanTarget::Task {
                    target: TaskTarget::New { spec, .. },
                },
            ..
        } => spec,
        _ => return None,
    };
    let mode = spec.permission?;
    (mode == PermissionMode::FullAccess || mode_rank(mode) > mode_rank(default)).then_some(mode)
}

/// Whether only the Mac, or a phone whose switch it turned on, may have a
/// step done, by asking for it, confirming it in a plan or putting it back.
/// It's what such a phone can't do itself either, but for a start, a move
/// or a task in a lower mode, which it gets by asking the dispatcher. Each
/// step is named here, so a new one won't compile until it's decided.
pub fn needs_switch(step: &PlanStep) -> bool {
    use AdminAction as A;
    let named = |mode: Option<PermissionMode>| mode.is_some_and(agents::needs_switch);
    let action = match step {
        // A start that names no mode runs in the default the Mac set.
        PlanStep::StartAgent { spec, .. } => return named(spec.permission),
        PlanStep::SendMessage { .. } => return false,
        // It runs a command as the user.
        PlanStep::ScheduleTask { check: Some(_), .. } => return true,
        PlanStep::ScheduleTask { target, .. } => {
            return match target {
                PlanTarget::Task {
                    target: TaskTarget::New { spec, .. },
                } => named(spec.permission),
                PlanTarget::Task {
                    target: TaskTarget::Agent { .. },
                }
                | PlanTarget::Item { .. } => false,
            }
        }
        PlanStep::MoveAgent { to, .. } => return named(to.mode),
        PlanStep::Admin { action, .. } => action,
    };
    match action {
        A::SetMode { mode, .. } => agents::needs_switch(*mode),
        // Settings let agents do more without asking, and some delete files.
        A::ChangeSettings { .. } | A::UpdateTools { .. } | A::GrantPermission { .. } => true,
        A::SetProject { changes, .. } => !changes.iter().all(|change| match change {
            ProjectSettingChange::ResumeOnRestart { .. }
            | ProjectSettingChange::SettleOnMerge { .. }
            | ProjectSettingChange::AutoSettleDays { .. }
            | ProjectSettingChange::IgnoredPorts { .. } => true,
        }),
        A::RenameAgent { .. }
        | A::SetInbox { .. }
        | A::MarkRead { .. }
        | A::SetModel { .. }
        | A::SetEffort { .. }
        | A::Interrupt { .. }
        | A::StopAgent { .. }
        | A::DeleteAgent { .. }
        | A::HideProject { .. }
        | A::StartWorkspace { .. }
        | A::StopWorkspace { .. }
        // A plan never turns on or runs a task whose check waits for you.
        | A::SetTask { .. }
        | A::RunTask { .. }
        | A::DeleteTask { .. }
        // It only takes access back.
        | A::RevokePermission { .. } => false,
    }
}

/// Whether only the Mac may have a step done, whatever a phone's switch
/// says: it lets an agent in, which outlives removing a lost phone.
pub fn only_the_mac(step: &PlanStep) -> bool {
    matches!(
        step,
        PlanStep::Admin {
            action: AdminAction::GrantPermission { .. },
            ..
        }
    )
}

/// The risk class of one change, before the switch and `asked` have their
/// say. `busy` is whether the agent it names works or waits on a prompt,
/// or for a task it turns on, whether that task waits for the user's
/// approval or an agent made it. A task with a check always asks: it runs
/// a command as the user, who reads it in the plan first.
pub fn risk(step: &PlanStep, busy: bool) -> Risk {
    use AdminAction as A;
    let idle = if busy { Risk::Confirm } else { Risk::Direct };
    let action = match step {
        PlanStep::ScheduleTask { check: Some(_), .. } => return Risk::Confirm,
        PlanStep::StartAgent { .. }
        | PlanStep::SendMessage { .. }
        | PlanStep::ScheduleTask { .. } => return Risk::Direct,
        PlanStep::MoveAgent { .. } => return Risk::Confirm,
        PlanStep::Admin { action, .. } => action,
    };
    match action {
        A::RenameAgent { .. }
        | A::SetInbox { .. }
        | A::MarkRead { .. }
        | A::HideProject { .. }
        | A::StartWorkspace { .. }
        | A::SetTask { enabled: false, .. }
        | A::RunTask { .. } => Risk::Direct,
        A::SetTask { enabled: true, .. } => idle,
        A::SetMode { mode, .. } if *mode == PermissionMode::FullAccess => Risk::Confirm,
        A::SetMode { .. } | A::SetModel { .. } | A::SetEffort { .. } => idle,
        A::Interrupt { .. } | A::StopAgent { .. } => idle,
        A::SetProject { changes, .. } => {
            let hides = |change: &ProjectSettingChange| {
                matches!(change, ProjectSettingChange::IgnoredPorts { .. })
            };
            if changes.iter().all(hides) {
                Risk::Direct
            } else {
                Risk::Confirm
            }
        }
        A::ChangeSettings { changes } if changes.len() > MAX_AT_ONCE => {
            worst(changes.iter().map(setting).chain([Risk::Confirm]))
        }
        A::ChangeSettings { changes } => worst(changes.iter().map(setting)),
        A::DeleteAgent { .. }
        | A::StopWorkspace { .. }
        | A::DeleteTask { .. }
        | A::UpdateTools { .. }
        | A::GrantPermission { .. }
        | A::RevokePermission { .. } => Risk::Confirm,
    }
}

/// How the dispatcher goes about a change of class `risk`: at once only
/// when the user asked for it, the switch lets it act, and the request
/// hasn't made [`MAX_AT_ONCE`] changes already.
pub fn decide(risk: Risk, asked: bool, acts: bool, made: usize) -> Risk {
    match risk {
        Risk::Never => Risk::Never,
        Risk::Direct if asked && acts && made < MAX_AT_ONCE => Risk::Direct,
        _ => Risk::Confirm,
    }
}

/// The worst of some classes, or direct for none.
fn worst(risks: impl Iterator<Item = Risk>) -> Risk {
    risks.fold(Risk::Direct, |worst, risk| match (worst, risk) {
        (Risk::Never, _) | (_, Risk::Never) => Risk::Never,
        (Risk::Confirm, _) | (_, Risk::Confirm) => Risk::Confirm,
        _ => Risk::Direct,
    })
}

/// The class of one device setting. Those that reach credentials, sign-ins
/// or the network, and the dispatcher's own switch, it never changes.
fn setting(change: &DeviceSettingChange) -> Risk {
    use DeviceSettingChange as S;
    match change {
        S::AutoSettleDays { .. }
        | S::SnoozeAtLimit { .. }
        | S::ContinueClaudeAtLimit { .. }
        | S::ContinueCodexAtLimit { .. }
        | S::ClaudeEffort { .. }
        | S::CodexEffort { .. }
        | S::ClaudeCompactAt { .. }
        | S::CodexCompactAt { .. }
        | S::Placement { .. }
        | S::KeepAwake { .. }
        | S::IdleReleaseMinutes { .. }
        | S::AgentLimits { .. }
        | S::Pictures { .. }
        | S::MemoryItems { .. }
        | S::HistoryMib { .. }
        | S::ChatGapMinutes { .. }
        | S::ResetNoticeHours { .. }
        | S::UnmarkedWork { .. }
        | S::Actions { .. }
        | S::Gitlab { .. }
        | S::WorkflowQuietMinutes { .. }
        | S::AgentGuidance { .. }
        | S::EveryProject { .. }
        | S::RepeatAlertMinutes { .. } => Risk::Direct,
        S::DefaultPermission { .. }
        | S::WorkspaceNetwork { .. }
        | S::WorkspacePool { .. }
        | S::ToolUpdates { .. }
        | S::CliUpdates { .. }
        | S::TestHosts { .. }
        | S::SkillLibrary { .. }
        | S::ShellIntegration { .. }
        // It picks the program `!` commands and drawer shells run in.
        | S::WindowsShell { .. }
        | S::ReadOtherAgents { .. }
        // It decides whether agents can find the chats in another app.
        | S::ChatgptSessions { .. }
        // They pick where checkouts go, and whether settling removes them.
        | S::Worktrees { .. }
        // It has git reach a repository's remote with your sign-ins.
        | S::FetchWorktrees { .. }
        | S::CheckoutFolder { .. }
        | S::ClaudeArtifacts { .. }
        // Lower ones let an agent you let move on its own go when a card
        // would have warned you.
        | S::MoveLimits { .. }
        // Fewer days or less space lets go of files saved before a turn.
        | S::SavedFiles { .. }
        // So do fewer days here, with the files in old conversations.
        | S::AttachmentDays { .. }
        // Refuse turns off the cards that let agents ask for more access.
        | S::MissingAccess { .. }
        // Its linked devices switch lets other devices use this one's models.
        | S::LocalModels { .. }
        // Which device watches, and the mutes, decide whether you hear of
        // a run that waits for your review.
        | S::RunGates { .. }
        // It decides which agents you hear at all.
        | S::Notify { .. }
        // It decides which of your subscriptions agents spend.
        | S::Routing { .. }
        // Fewer remembered addresses can leave a phone away from home no
        // way back to the device.
        | S::RememberedAddresses { .. } => Risk::Confirm,
        S::CursorUsage { .. }
        // It decides what goes from your disk without asking you.
        | S::CleanUp { .. }
        | S::Network { .. }
        | S::ClaudeSetupToken { .. }
        // It decides how long containers' GitLab tokens last and what they
        // may do.
        | S::GitlabContainers { .. }
        // Your own word for what you hold.
        | S::ResetNotes { .. }
        | S::DispatcherActs { .. } => Risk::Never,
    }
}

/// What a dispatcher call that changes something does, or why it can't.
pub fn wants(call: Call) -> Result<Wants, String> {
    Ok(match call {
        Call::Admin(act) => Wants::Act(act),
        Call::StartAgent(start) => {
            if start.context_from.is_some() {
                return Err("Copy the [Agent: title] marker into `task` instead of \
                            `context_from`."
                    .into());
            }
            let agent = tasks::NewAgent {
                device: start.device,
                vendor: start.vendor,
                account: start.account,
                place: start.place,
                model: start.model,
                mode: start.mode,
            };
            if agent.place.is_none() {
                return Err("Give a `workspace` or a `folder`.".into());
            }
            Wants::Step(Step::Start(Start {
                agent,
                title: start.title,
                first: Some(start.task),
            }))
        }
        Call::SendAgent(message) if message.mode == SendMode::Interrupt => {
            return Err(
                "Messages wait for the turn to end. Stop the turn first with \
                        interrupt_agent."
                    .into(),
            )
        }
        Call::SendAgent(message) => Wants::Step(Step::Send {
            device: message.device,
            agent: message.agent,
            text: message.text,
        }),
        Call::MoveAgent(moved) => Wants::Step(Step::Move {
            device: moved.device,
            agent: moved.agent.ok_or("Give an `agent`.")?,
            to: moved.to.full()?,
        }),
        Call::ScheduleTask(schedule) => {
            if schedule.task.is_some() {
                return Err(
                    "You can make tasks but not change them. Turn one on or off \
                            with manage_task."
                        .into(),
                );
            }
            let target = match schedule.target {
                Some(tasks::Aim::Agent { device, agent }) => dispatch::Aim::Agent { device, agent },
                Some(tasks::Aim::New(new)) if new.place.is_some() => dispatch::Aim::New(new),
                Some(tasks::Aim::New(_)) => {
                    return Err("Give the new agent a `workspace` or a `folder`.".into())
                }
                _ => return Err("Give a `target`: an agent that runs, or new_agent.".into()),
            };
            let prompt = schedule.prompt.unwrap_or_default();
            Wants::Step(Step::Schedule {
                device: None,
                name: schedule.name.unwrap_or_else(|| {
                    let line = prompt.lines().next().unwrap_or_default();
                    line.chars().take(MAX_TITLE).collect()
                }),
                schedule: schedule.schedule.unwrap_or_default(),
                check: schedule.check,
                prompt,
                target,
            })
        }
        Call::InterruptAgent(stop) => Wants::Act(Act {
            device: stop.device,
            action: if stop.stop {
                AdminAction::StopAgent { agent: stop.agent }
            } else {
                AdminAction::Interrupt { agent: stop.agent }
            },
            named: Vec::new(),
        }),
        Call::RunTaskNow(named) => Wants::Act(Act {
            device: None,
            action: AdminAction::RunTask { task: named.task },
            named: Vec::new(),
        }),
        Call::DeleteTask(named) => Wants::Act(Act {
            device: None,
            action: AdminAction::DeleteTask { task: named.task },
            named: Vec::new(),
        }),
        call => return Err(format!("{} doesn't change anything.", call.tool().name())),
    })
}

/// The tool that makes a change, for [`Call::tool`].
pub fn tool(action: &AdminAction) -> Tool {
    use AdminAction as A;
    match action {
        A::RenameAgent { .. }
        | A::SetInbox { .. }
        | A::MarkRead { .. }
        | A::SetMode { .. }
        | A::SetModel { .. }
        | A::SetEffort { .. }
        | A::Interrupt { .. }
        | A::StopAgent { .. }
        | A::DeleteAgent { .. } => Tool::ManageAgent,
        A::HideProject { .. } | A::SetProject { .. } => Tool::ManageProject,
        A::StartWorkspace { .. } | A::StopWorkspace { .. } => Tool::ManageWorkspace,
        A::SetTask { .. } | A::RunTask { .. } | A::DeleteTask { .. } => Tool::ManageTask,
        A::ChangeSettings { .. } | A::UpdateTools { .. } => Tool::ManageDevice,
        A::GrantPermission { .. } | A::RevokePermission { .. } => Tool::ManagePermission,
    }
}

/// Changes a project's settings.
pub fn apply_project(settings: &mut ProjectSettings, changes: &[ProjectSettingChange]) {
    for change in changes {
        match change.clone() {
            ProjectSettingChange::ResumeOnRestart { value } => settings.resume_on_restart = value,
            ProjectSettingChange::SettleOnMerge { value } => settings.settle_on_merge = value,
            ProjectSettingChange::AutoSettleDays { value } => settings.auto_settle_days = value,
            ProjectSettingChange::IgnoredPorts { value } => settings.ignored_ports = value,
        }
    }
}

/// The values a project has now of the settings `changes` names, which
/// put them back.
pub fn project_now(
    settings: &ProjectSettings,
    changes: &[ProjectSettingChange],
) -> Vec<ProjectSettingChange> {
    changes
        .iter()
        .map(|change| match change {
            ProjectSettingChange::ResumeOnRestart { .. } => ProjectSettingChange::ResumeOnRestart {
                value: settings.resume_on_restart,
            },
            ProjectSettingChange::SettleOnMerge { .. } => ProjectSettingChange::SettleOnMerge {
                value: settings.settle_on_merge,
            },
            ProjectSettingChange::AutoSettleDays { .. } => ProjectSettingChange::AutoSettleDays {
                value: settings.auto_settle_days,
            },
            ProjectSettingChange::IgnoredPorts { .. } => ProjectSettingChange::IgnoredPorts {
                value: settings.ignored_ports.clone(),
            },
        })
        .collect()
}

/// The values a device has now of the settings `changes` names, which put
/// them back.
pub fn settings_now(
    settings: &DeviceSettings,
    changes: &[DeviceSettingChange],
) -> Vec<DeviceSettingChange> {
    let all = settings.changes_from(None);
    changes
        .iter()
        .filter_map(|change| {
            // Ticks can't say which mode a CLI had, so its mode goes back.
            if matches!(change, DeviceSettingChange::ToolUpdates { .. }) {
                return Some(DeviceSettingChange::CliUpdates {
                    value: settings.cli_updates.clone(),
                });
            }
            let field = std::mem::discriminant(change);
            all.iter()
                .find(|now| std::mem::discriminant(*now) == field)
                .cloned()
        })
        .collect()
}

/// What an agent's own limits let it use: its memory limit, and whether
/// Keep loaded and Full speed are on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentRoom {
    /// Its memory limit.
    pub memory_limit: MemoryLimit,
    /// Whether Keep loaded is on.
    pub keep_loaded: bool,
    /// Whether Full speed is on.
    pub full_speed: bool,
}

impl AgentRoom {
    /// The limits `inbox` holds.
    #[must_use]
    pub fn of(inbox: &Inbox) -> Self {
        Self {
            memory_limit: inbox.memory_limit,
            keep_loaded: inbox.keep_loaded,
            full_speed: inbox.full_speed,
        }
    }

    /// Whether it lets the agent use more than `than` does in any way: a
    /// bigger memory limit or none, or Keep loaded or Full speed on where
    /// `than` has it off.
    #[must_use]
    pub fn looser_than(&self, than: &Self) -> bool {
        memory_room(self.memory_limit) > memory_room(than.memory_limit)
            || (self.keep_loaded && !than.keep_loaded)
            || (self.full_speed && !than.full_speed)
    }
}

/// How much memory a limit leaves an agent, in order: a limit of its own
/// by its size, then Auto, which holds it only while memory is short, then
/// none.
fn memory_room(limit: MemoryLimit) -> (u8, u16) {
    match limit {
        MemoryLimit::Gib { gib } if gib > 0 => (0, gib),
        MemoryLimit::Auto => (1, 0),
        MemoryLimit::Gib { .. } | MemoryLimit::NoLimit => (2, 0),
    }
}

/// Whether `next` lets all agents together use more of the device than
/// `than`: a laxer memory mode, a bigger memory cap or none, or more cores
/// or none.
#[must_use]
pub fn looser_limits(next: &AgentLimits, than: &AgentLimits) -> bool {
    let mode = |mode: MemoryMode| match mode {
        MemoryMode::Firm => 0,
        MemoryMode::Gentle => 1,
        MemoryMode::Off => 2,
    };
    let cap = |cap: Option<u16>| cap.filter(|cap| *cap > 0).map_or(u32::MAX, u32::from);
    mode(next.memory_mode) > mode(than.memory_mode)
        || cap(next.memory_cap_gib) > cap(than.memory_cap_gib)
        || cap(next.cores) > cap(than.cores)
}

/// A short title for each admin tool.
pub(super) fn title(tool: Tool) -> &'static str {
    match tool {
        Tool::ManageAgent => "Manage an agent",
        Tool::ManageProject => "Manage a project",
        Tool::ManageWorkspace => "Manage a workspace",
        Tool::ManageTask => "Manage a scheduled task",
        Tool::ManageDevice => "Manage a device",
        Tool::ManagePermission => "Manage what an agent may run",
        _ => unreachable!("not an admin tool"),
    }
}

/// What the dispatcher reads about each admin tool.
pub(super) fn description(tool: Tool) -> &'static str {
    match tool {
        Tool::ManageAgent => {
            "Changes an agent, by the id list_agents gives: rename it, snooze it for some \
             minutes, wake, settle or unsettle it, mark it read, set its permission mode, \
             model or effort, set its memory limit or turn Keep loaded or Full speed on or \
             off, set the token count its conversation compacts at, or stop or delete it. \
             A limit looser than the user set asks first."
        }
        Tool::ManageProject => {
            "Hides a project from the sidebar or shows it, or changes its settings on a \
             device: whether its agents resume after a restart, whether an agent settles \
             once its PR merges, its auto-settle days, and the ports it doesn't offer to \
             forward."
        }
        Tool::ManageWorkspace => "Starts or stops a container workspace.",
        Tool::ManageTask => "Turns a scheduled task on or off.",
        Tool::ManageDevice => {
            "Changes a device's settings, as Settings shows them, or updates its agent CLIs \
             on the device and in its workspaces. Sign-ins, network access, Cursor usage and \
             your own switch stay with the user."
        }
        Tool::ManagePermission => {
            "Lets an agent start, message and stop other agents on its own device, and sets \
             whether it may lease test devices, or takes that back."
        }
        _ => unreachable!("not an admin tool"),
    }
}

/// The JSON schema for each admin tool's arguments.
pub(super) fn input_schema(tool: Tool) -> Value {
    let id = |what: &str| json!({"type": "string", "minLength": 1, "description": what});
    let (required, actions, mut properties) = match tool {
        Tool::ManageAgent => (
            "agent",
            json!([
                "rename",
                "snooze",
                "wake",
                "settle",
                "unsettle",
                "mark_read",
                "set_mode",
                "set_model",
                "set_effort",
                "set_memory_limit",
                "keep_loaded",
                "full_speed",
                "set_compact_at",
                "stop",
                "delete"
            ]),
            json!({
                "agent": id("The agent's id, as list_agents gives it."),
                "title": {"type": "string", "minLength": 1, "maxLength": MAX_TITLE, "description": "rename: the new title."},
                "minutes": {"type": "integer", "minimum": 1, "maximum": MAX_SNOOZE, "description": "snooze: for how long."},
                "mode": {"type": "string", "enum": ["ask", "accept_edits", "auto", "plan", "full_access"], "description": "set_mode: the permission mode."},
                "model": {"type": "string", "minLength": 1, "description": "set_model: the model, as list_targets names it."},
                "effort": {"type": ["string", "null"], "description": "set_effort: the level, as list_targets names it, or null for the model's default."},
                "gib": {"type": ["integer", "null"], "enum": memory_limit_choices(), "description": "set_memory_limit: the most memory in GiB before its CLI restarts between turns, 0 for no limit, or null to let MaxHQ pick."},
                "on": {"type": "boolean", "description": "keep_loaded, full_speed: on or off."},
                "tokens": {"type": ["integer", "null"], "minimum": 0, "description": format!("set_compact_at: the size in tokens its conversation compacts at, at least {COMPACT_AT_MIN}, 0 for the model's own point, or null for the device's default. Claude Code and Codex agents only.")},
            }),
        ),
        Tool::ManageProject => (
            "project",
            json!(["hide", "show", "set"]),
            json!({
                "project": id("The project's id, as list_targets gives it."),
                "resume_on_restart": {"type": "boolean", "description": "set: whether its agents start again after a restart."},
                "settle_on_merge": {"type": "boolean", "description": "set: whether an agent settles once its PR merges."},
                "auto_settle_days": {"type": ["integer", "null"], "minimum": 0, "maximum": 90, "description": "set: idle days before an agent settles, 0 for never, null for the device's."},
                "ignored_ports": {"type": "array", "items": {"type": "integer", "minimum": 1, "maximum": 65535}, "description": "set: the ports it doesn't offer to forward."},
            }),
        ),
        Tool::ManageWorkspace => (
            "workspace",
            json!(["start", "stop"]),
            json!({"workspace": id("The workspace's id, as list_targets gives it.")}),
        ),
        Tool::ManageTask => (
            "task",
            json!(["enable", "disable"]),
            json!({"task": id("The task's id, as list_tasks gives it.")}),
        ),
        Tool::ManageDevice => (
            "action",
            json!(["settings", "update_tools"]),
            json!({
                "changes": {
                    "type": "array",
                    "minItems": 1,
                    "items": {
                        "type": "object",
                        "properties": {
                            "field": {"type": "string", "enum": ["default_permission", "workspace_network", "workspace_pool", "auto_settle_days", "snooze_at_limit", "continue_claude_at_limit", "continue_codex_at_limit", "claude_effort", "codex_effort", "placement", "tool_updates", "keep_awake", "idle_release_minutes", "memory_items", "history_mib", "chat_gap_minutes", "reset_notice_hours", "shell_integration", "windows_shell", "read_other_agents", "every_project", "local_models", "skill_library", "agent_limits", "missing_access", "unmarked_work"]},
                            "value": {"description": "The new value: true or false for a switch, a whole number for days, minutes (0 for never), hours (0 for none), items or MiB, a mode for default_permission, a level or null for an effort, prefer or normal for placement, charger, always, working or off for keep_awake, auto, git_bash, pwsh or power_shell for windows_shell, ask or refuse for missing_access, left_running or waiting for unmarked_work, a list of claude, codex or cursor for tool_updates, and for local_models an object with idle_unload_minutes (0 keeps a model loaded), kv_type (f16 or q8_0), context in tokens, fewer_tools, default_model ({server, model} or null) and linked_devices. Give only the fields to change; the rest keep their current values. On another device, give them all. For agent_limits, an object with memory_mode (off, gentle or firm), memory_cap_gib (GiB or null for no cap) and cores (a number or null for no cap); give all three. Limits looser than the user set ask first."},
                        },
                        "required": ["field", "value"],
                    },
                    "description": "settings: the settings to change.",
                },
                "tools": {
                    "type": "array",
                    "minItems": 1,
                    "items": {
                        "type": "object",
                        "properties": {
                            "tool": {"type": "string", "enum": ["claude", "codex", "cursor"]},
                            "workspace": {"type": "string", "description": "A container workspace's id. Leave it out for the device itself."},
                        },
                        "required": ["tool"],
                    },
                    "description": "update_tools: the CLIs to update, and where.",
                },
            }),
        ),
        Tool::ManagePermission => (
            "agent",
            json!(["grant", "revoke"]),
            json!({
                "agent": id("The agent's id, as list_agents gives it."),
                "depth": {"type": "integer", "minimum": 1, "maximum": MAX_DEPTH, "description": format!("grant: how many levels of agents may run below it. {MAX_DEPTH} when left out.")},
                "tests": {"type": "string", "enum": ["ask", "allowed", "off"], "description": "grant: whether it may lease test devices. ask, the default, asks the user before each lease; allowed leases the kinds in test_kinds without asking and asks for the rest; off refuses every lease."},
                "test_kinds": {"type": "array", "items": {"type": "string", "enum": TestKind::ALL.map(TestKind::name)}, "description": "grant: the kinds of test device it leases without asking, with tests allowed."},
            }),
        ),
        _ => unreachable!("not an admin tool"),
    };
    properties["action"] = json!({"type": "string", "enum": actions});
    properties["device"] = json!({"type": "string", "description": concat!("The device's id, as list_targets gives it. Leave it out for ", crate::this_device!(), ".")});
    properties["asked"] = json!({"type": "boolean", "description": ASKED});
    let required = if required == "action" {
        json!(["action", "asked"])
    } else {
        json!(["action", required, "asked"])
    };
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

/// Checks an admin tool's arguments.
pub(super) fn parse(tool: Tool, arguments: &Value) -> Result<Call, String> {
    let args = fields(arguments)?;
    let action = text(&args, "action")?.ok_or("Give an `action`.")?;
    let wrong = || Err(format!("`action` can't be {action:?}."));
    let required = |name: &str| format!("Give `{name}`.");
    let mut given = Vec::new();
    let action = match tool {
        Tool::ManageAgent => {
            let agent: AgentId = id(&args, "agent")?.ok_or_else(|| required("agent"))?;
            let inbox = |change| AdminAction::SetInbox { agent, change };
            match action.as_str() {
                "rename" => AdminAction::RenameAgent {
                    agent,
                    title: text(&args, "title")?.ok_or_else(|| required("title"))?,
                },
                "snooze" => {
                    let minutes = number(&args, "minutes", 1, MAX_SNOOZE)?
                        .ok_or_else(|| required("minutes"))?;
                    inbox(InboxChange::Snooze {
                        until: Timestamp::now().after(Duration::from_secs(minutes * 60)),
                    })
                }
                "wake" => inbox(InboxChange::Wake),
                "settle" => inbox(InboxChange::Settle),
                "unsettle" => inbox(InboxChange::Unsettle),
                "mark_read" => AdminAction::MarkRead { agent },
                "set_mode" => AdminAction::SetMode {
                    agent,
                    mode: named(&args, "mode")?.ok_or_else(|| required("mode"))?,
                },
                "set_model" => AdminAction::SetModel {
                    agent,
                    model: text(&args, "model")?.ok_or_else(|| required("model"))?,
                },
                "set_effort" => AdminAction::SetEffort {
                    agent,
                    effort: text(&args, "effort")?,
                },
                "set_memory_limit" => inbox(InboxChange::MemoryLimit {
                    limit: memory_limit(&args)?,
                }),
                "keep_loaded" => inbox(InboxChange::KeepLoaded {
                    on: flag(&args, "on")?.ok_or_else(|| required("on"))?,
                }),
                "full_speed" => inbox(InboxChange::FullSpeed {
                    on: flag(&args, "on")?.ok_or_else(|| required("on"))?,
                }),
                "set_compact_at" => inbox(InboxChange::CompactAt {
                    tokens: compact_at(&args)?,
                }),
                "stop" => AdminAction::StopAgent { agent },
                "delete" => AdminAction::DeleteAgent { agent },
                _ => return wrong(),
            }
        }
        Tool::ManageProject => {
            let project = id(&args, "project")?.ok_or_else(|| required("project"))?;
            match action.as_str() {
                "hide" | "show" => AdminAction::HideProject {
                    project,
                    hidden: action == "hide",
                },
                "set" => AdminAction::SetProject {
                    project,
                    changes: project_changes(&args)?,
                },
                _ => return wrong(),
            }
        }
        Tool::ManageWorkspace => {
            let workspace = id(&args, "workspace")?.ok_or_else(|| required("workspace"))?;
            match action.as_str() {
                "start" => AdminAction::StartWorkspace { workspace },
                "stop" => AdminAction::StopWorkspace { workspace },
                _ => return wrong(),
            }
        }
        Tool::ManageTask => {
            let task = id(&args, "task")?.ok_or_else(|| required("task"))?;
            match action.as_str() {
                "enable" | "disable" => AdminAction::SetTask {
                    task,
                    enabled: action == "enable",
                },
                _ => return wrong(),
            }
        }
        Tool::ManageDevice => match action.as_str() {
            "settings" => {
                let parsed = list(&args, "changes", |item| {
                    let change = serde_json::from_value(Value::Object(item.clone()))
                        .map_err(|_| SETTING.to_owned())?;
                    let fields = match (&change, item.get("value")) {
                        (DeviceSettingChange::LocalModels { .. }, Some(Value::Object(fields))) => {
                            Some(fields.clone())
                        }
                        (DeviceSettingChange::LocalModels { .. }, _) => {
                            return Err(OBJECT.into());
                        }
                        _ => None,
                    };
                    Ok((change, fields))
                })?;
                let (changes, fields) = parsed.into_iter().unzip();
                given = fields;
                AdminAction::ChangeSettings { changes }
            }
            "update_tools" => AdminAction::UpdateTools {
                tools: list(&args, "tools", |item| {
                    Ok(ToolTarget {
                        tool: named::<Cli>(item, "tool")?.ok_or("Give each a `tool`.")?,
                        place: match id(item, "workspace")? {
                            Some(workspace) => ToolPlace::Workspace { workspace },
                            None => ToolPlace::Host,
                        },
                    })
                })?,
            },
            _ => return wrong(),
        },
        Tool::ManagePermission => {
            let agent = id(&args, "agent")?.ok_or_else(|| required("agent"))?;
            match action.as_str() {
                "grant" => {
                    let (tests, test_kinds) = test_devices(&args)?;
                    AdminAction::GrantPermission {
                        agent,
                        devices: Vec::new(),
                        depth: number(&args, "depth", 1, MAX_DEPTH)?.unwrap_or(MAX_DEPTH) as u8,
                        tests,
                        test_kinds,
                    }
                }
                "revoke" => AdminAction::RevokePermission { agent },
                _ => return wrong(),
            }
        }
        _ => unreachable!("not an admin tool"),
    };
    Ok(Call::Admin(Act {
        device: id(&args, "device")?,
        action,
        named: given,
    }))
}

/// Whether a grant may lease test devices, and the kinds it leases without
/// asking. It asks when `tests` is left out, and only `allowed` takes
/// kinds.
fn test_devices(args: &Map<String, Value>) -> Result<(TestDevices, Vec<TestKind>), String> {
    let tests = match text(args, "tests")?.as_deref() {
        None | Some("ask") => TestDevices::Ask,
        Some("allowed") => TestDevices::Allowed,
        Some("off") => TestDevices::Off,
        Some(other) => {
            return Err(format!(
                "`tests` can't be {other:?}. It's ask, allowed or off."
            ))
        }
    };
    let mut kinds = Vec::new();
    match args.get("test_kinds") {
        None | Some(Value::Null) => {}
        Some(Value::Array(names)) => {
            for name in names {
                let Value::String(name) = name else {
                    return Err("Give each of `test_kinds` as a string.".into());
                };
                let kind = TestKind::named(&name.to_lowercase().replace([' ', '-'], "_"))
                    .ok_or_else(|| {
                        let all = TestKind::ALL.map(TestKind::name).join(", ");
                        format!("`test_kinds` can't hold {name:?}. Each is one of {all}.")
                    })?;
                if !kinds.contains(&kind) {
                    kinds.push(kind);
                }
            }
        }
        Some(_) => return Err("Give `test_kinds` as a list.".into()),
    }
    match (tests, kinds.is_empty()) {
        (TestDevices::Allowed, true) => Err("Give `test_kinds` with `tests` allowed.".into()),
        (TestDevices::Ask | TestDevices::Off, false) => {
            Err("Give `test_kinds` only with `tests` allowed.".into())
        }
        _ => Ok((tests, kinds)),
    }
}

/// The values `gib` takes: null, 0 and each limit Settings offers.
fn memory_limit_choices() -> Value {
    let mut choices = vec![Value::Null, json!(0)];
    choices.extend(MEMORY_LIMITS_GIB.iter().map(|gib| json!(gib)));
    Value::Array(choices)
}

/// The memory limit `gib` names: null lets MaxHQ pick, 0 is none, and
/// otherwise one of the limits Settings offers.
fn memory_limit(args: &Map<String, Value>) -> Result<MemoryLimit, String> {
    let gib = match args.get("gib") {
        None => return Err("Give `gib`.".into()),
        Some(Value::Null) => return Ok(MemoryLimit::Auto),
        Some(value) => super::whole(value),
    };
    match gib {
        Some(0) => Ok(MemoryLimit::NoLimit),
        Some(gib) => MEMORY_LIMITS_GIB
            .iter()
            .find(|offered| u64::from(**offered) == gib)
            .map(|gib| MemoryLimit::Gib { gib: *gib })
            .ok_or_else(memory_limit_wrong),
        None => Err(memory_limit_wrong()),
    }
}

/// The compaction point `tokens` names: null or left out for the device's
/// default, 0 for the model's own point, and otherwise at least
/// [`COMPACT_AT_MIN`].
fn compact_at(args: &Map<String, Value>) -> Result<Option<u32>, String> {
    let wrong = || {
        format!(
            "`tokens` must be null, 0, or from {COMPACT_AT_MIN} to {}.",
            u32::MAX
        )
    };
    let Some(tokens) = number(args, "tokens", 0, u64::from(u32::MAX)).map_err(|_| wrong())? else {
        return Ok(None);
    };
    let tokens = u32::try_from(tokens).map_err(|_| wrong())?;
    if tokens != 0 && tokens < COMPACT_AT_MIN {
        return Err(wrong());
    }
    Ok(Some(tokens))
}

/// What the dispatcher hears for a `gib` it can't use.
fn memory_limit_wrong() -> String {
    let offered: Vec<String> = MEMORY_LIMITS_GIB.iter().map(ToString::to_string).collect();
    format!("`gib` must be null, 0 or one of {}.", offered.join(", "))
}

/// A list argument of objects, each checked by `item`.
fn list<T>(
    args: &Map<String, Value>,
    name: &str,
    item: impl Fn(&Map<String, Value>) -> Result<T, String>,
) -> Result<Vec<T>, String> {
    let Some(Value::Array(values)) = args.get(name) else {
        return Err(format!("Give `{name}` as a list."));
    };
    if values.is_empty() {
        return Err(format!("Give `{name}` at least one entry."));
    }
    values
        .iter()
        .map(|value| match value {
            Value::Object(entry) => item(entry),
            _ => Err(format!("Each of `{name}` must be an object.")),
        })
        .collect()
}

/// The settings a `set` on a project changes.
fn project_changes(args: &Map<String, Value>) -> Result<Vec<ProjectSettingChange>, String> {
    let mut changes = Vec::new();
    if let Some(value) = flag(args, "resume_on_restart")? {
        changes.push(ProjectSettingChange::ResumeOnRestart { value });
    }
    if let Some(value) = flag(args, "settle_on_merge")? {
        changes.push(ProjectSettingChange::SettleOnMerge { value });
    }
    if args.contains_key("auto_settle_days") {
        let value = number(args, "auto_settle_days", 0, 90)?.map(|days| days as u16);
        changes.push(ProjectSettingChange::AutoSettleDays { value });
    }
    if let Some(ports) = args.get("ignored_ports") {
        let value = ports
            .as_array()
            .and_then(|ports| {
                ports
                    .iter()
                    .map(|port| super::whole(port).and_then(|port| u16::try_from(port).ok()))
                    .collect::<Option<Vec<u16>>>()
            })
            .ok_or("`ignored_ports` must be a list of port numbers.")?;
        changes.push(ProjectSettingChange::IgnoredPorts { value });
    }
    if changes.is_empty() {
        return Err("Give at least one setting to change.".into());
    }
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    use maxhq_protocol::clis::CliUpdateMode;
    use maxhq_protocol::ids::{ProjectId, TaskId, WorkspaceId};
    use maxhq_protocol::local_models::KvCacheType;
    use maxhq_protocol::model::KeepAwake;

    fn admin(action: AdminAction) -> PlanStep {
        PlanStep::Admin {
            device: DeviceId::derive("mac"),
            action,
        }
    }

    fn parsed(tool: Tool, arguments: Value) -> AdminAction {
        act(tool, arguments).action
    }

    fn act(tool: Tool, arguments: Value) -> Act {
        match tool.parse(&arguments) {
            Ok(Call::Admin(act)) => act,
            other => panic!("{other:?}"),
        }
    }

    /// A device's settings as a new `maxd` stores them.
    fn settings() -> DeviceSettings {
        serde_json::from_value(json!({
            "device": DeviceId::derive("mac"),
            "default_permission": "ask",
            "workspace_network": null,
            "workspace_pool": null,
        }))
        .expect("settings")
    }

    /// `settings` with `changes` made.
    fn changed(settings: &DeviceSettings, changes: &[DeviceSettingChange]) -> DeviceSettings {
        let mut changed = settings.clone();
        for change in changes {
            changed.change(change.clone());
        }
        changed
    }

    #[test]
    fn each_admin_tool_reads_its_actions() {
        let agent = AgentId::derive("a");
        let task = TaskId::derive("t");
        let workspace = WorkspaceId::derive("w");
        let project = ProjectId::derive("p");
        assert_eq!(
            parsed(
                Tool::ManageAgent,
                json!({"action": "rename", "agent": agent.to_string(), "title": "Auth fix", "asked": true})
            ),
            AdminAction::RenameAgent {
                agent,
                title: "Auth fix".into()
            }
        );
        assert_eq!(
            parsed(
                Tool::ManageAgent,
                json!({"action": "set_effort", "agent": agent.to_string(), "effort": null})
            ),
            AdminAction::SetEffort {
                agent,
                effort: None
            }
        );
        let AdminAction::SetInbox {
            change: InboxChange::Snooze { until },
            ..
        } = parsed(
            Tool::ManageAgent,
            json!({"action": "snooze", "agent": agent.to_string(), "minutes": 60}),
        )
        else {
            panic!("a snooze");
        };
        assert!(until > Timestamp::now());
        assert_eq!(
            parsed(
                Tool::ManageProject,
                json!({"action": "set", "project": project.to_string(), "auto_settle_days": null, "ignored_ports": [3000]})
            ),
            AdminAction::SetProject {
                project,
                changes: vec![
                    ProjectSettingChange::AutoSettleDays { value: None },
                    ProjectSettingChange::IgnoredPorts { value: vec![3000] },
                ],
            }
        );
        assert_eq!(
            parsed(
                Tool::ManageWorkspace,
                json!({"action": "stop", "workspace": workspace.to_string()})
            ),
            AdminAction::StopWorkspace { workspace }
        );
        assert_eq!(
            parsed(
                Tool::ManageTask,
                json!({"action": "disable", "task": task.to_string()})
            ),
            AdminAction::SetTask {
                task,
                enabled: false
            }
        );
        assert_eq!(
            parsed(
                Tool::ManageDevice,
                json!({"action": "settings", "changes": [{"field": "keep_awake", "value": "always"}]})
            ),
            AdminAction::ChangeSettings {
                changes: vec![DeviceSettingChange::KeepAwake {
                    value: KeepAwake::Always
                }]
            }
        );
        assert_eq!(
            parsed(
                Tool::ManageDevice,
                json!({"action": "update_tools", "tools": [{"tool": "codex"}, {"tool": "claude", "workspace": workspace.to_string()}]})
            ),
            AdminAction::UpdateTools {
                tools: vec![
                    ToolTarget {
                        tool: Cli::Codex,
                        place: ToolPlace::Host
                    },
                    ToolTarget {
                        tool: Cli::Claude,
                        place: ToolPlace::Workspace { workspace }
                    },
                ]
            }
        );
        assert_eq!(
            parsed(
                Tool::ManagePermission,
                json!({"action": "grant", "agent": agent.to_string()})
            ),
            AdminAction::GrantPermission {
                agent,
                devices: Vec::new(),
                depth: 3,
                tests: TestDevices::Ask,
                test_kinds: Vec::new(),
            }
        );
        assert_eq!(
            parsed(
                Tool::ManagePermission,
                json!({"action": "grant", "agent": agent.to_string(), "tests": "allowed", "test_kinds": ["ios_simulator", "android emulator", "ios_simulator"]})
            ),
            AdminAction::GrantPermission {
                agent,
                devices: Vec::new(),
                depth: 3,
                tests: TestDevices::Allowed,
                test_kinds: vec![TestKind::IosSimulator, TestKind::AndroidEmulator],
            }
        );
        assert_eq!(
            parsed(
                Tool::ManagePermission,
                json!({"action": "grant", "agent": agent.to_string(), "tests": "off"})
            ),
            AdminAction::GrantPermission {
                agent,
                devices: Vec::new(),
                depth: 3,
                tests: TestDevices::Off,
                test_kinds: Vec::new(),
            }
        );
        let grant = |extra: Value| {
            let mut args = json!({"action": "grant", "agent": agent.to_string()});
            for (name, value) in extra.as_object().unwrap() {
                args[name] = value.clone();
            }
            parse(Tool::ManagePermission, &args).err()
        };
        assert_eq!(
            grant(json!({"tests": "allowed"})).as_deref(),
            Some("Give `test_kinds` with `tests` allowed.")
        );
        assert_eq!(
            grant(json!({"test_kinds": ["ios_simulator"]})).as_deref(),
            Some("Give `test_kinds` only with `tests` allowed.")
        );
        assert!(grant(json!({"tests": "sometimes"})).is_some());
        assert!(grant(json!({"tests": "allowed", "test_kinds": ["toaster"]})).is_some());
    }

    #[test]
    fn manage_agent_sets_an_agents_own_limits() {
        let agent = AgentId::derive("a");
        let set = |arguments: Value| match parsed(Tool::ManageAgent, arguments) {
            AdminAction::SetInbox { change, .. } => change,
            other => panic!("{other:?}"),
        };
        let limit = |gib: Value| {
            set(json!({"action": "set_memory_limit", "agent": agent.to_string(), "gib": gib}))
        };
        assert_eq!(
            limit(json!(4)),
            InboxChange::MemoryLimit {
                limit: MemoryLimit::Gib { gib: 4 }
            }
        );
        assert_eq!(
            limit(json!(0)),
            InboxChange::MemoryLimit {
                limit: MemoryLimit::NoLimit
            }
        );
        assert_eq!(
            limit(Value::Null),
            InboxChange::MemoryLimit {
                limit: MemoryLimit::Auto
            }
        );
        assert_eq!(
            set(json!({"action": "full_speed", "agent": agent.to_string(), "on": true})),
            InboxChange::FullSpeed { on: true }
        );
        assert_eq!(
            set(json!({"action": "keep_loaded", "agent": agent.to_string(), "on": false})),
            InboxChange::KeepLoaded { on: false }
        );
        for (arguments, says) in [
            (
                json!({"action": "set_memory_limit", "agent": agent.to_string(), "gib": 3}),
                "2, 4, 8",
            ),
            (
                json!({"action": "set_memory_limit", "agent": agent.to_string()}),
                "`gib`",
            ),
            (
                json!({"action": "keep_loaded", "agent": agent.to_string()}),
                "`on`",
            ),
        ] {
            let refused = Tool::ManageAgent.parse(&arguments).expect_err("refused");
            assert!(refused.contains(says), "{refused}");
        }
        assert_eq!(
            parsed(
                Tool::ManageDevice,
                json!({"action": "settings", "changes": [{"field": "agent_limits", "value": {"memory_mode": "firm", "memory_cap_gib": 16, "cores": null}}]})
            ),
            AdminAction::ChangeSettings {
                changes: vec![DeviceSettingChange::AgentLimits {
                    value: AgentLimits {
                        memory_mode: MemoryMode::Firm,
                        memory_cap_gib: Some(16),
                        cores: None,
                    }
                }]
            }
        );
    }

    #[test]
    fn manage_agent_sets_where_an_agent_compacts() {
        let agent = AgentId::derive("a");
        let arguments = |tokens: Option<Value>| {
            let mut arguments = json!({"action": "set_compact_at", "agent": agent.to_string()});
            if let Some(tokens) = tokens {
                arguments["tokens"] = tokens;
            }
            arguments
        };
        let set = |tokens: Option<Value>| match parsed(Tool::ManageAgent, arguments(tokens)) {
            AdminAction::SetInbox {
                agent: named,
                change,
            } => {
                assert_eq!(named, agent);
                change
            }
            other => panic!("{other:?}"),
        };
        let compact = |tokens| InboxChange::CompactAt { tokens };
        assert_eq!(set(Some(json!(150_000))), compact(Some(150_000)));
        assert_eq!(set(Some(json!(0))), compact(Some(0)));
        assert_eq!(set(Some(Value::Null)), compact(None));
        assert_eq!(set(None), compact(None));
        for wrong in [json!(50_000), json!(-1), json!("200k"), json!(1.5e10)] {
            let refused = Tool::ManageAgent
                .parse(&arguments(Some(wrong)))
                .expect_err("refused");
            assert!(refused.contains("`tokens`"), "{refused}");
        }
        let step = admin(AdminAction::SetInbox {
            agent,
            change: compact(Some(300_000)),
        });
        assert_eq!(
            (risk(&step, false), risk(&step, true)),
            (Risk::Direct, Risk::Direct)
        );
    }

    #[test]
    fn a_limit_is_looser_when_it_lets_agents_use_more() {
        let room = |memory_limit, keep_loaded, full_speed| AgentRoom {
            memory_limit,
            keep_loaded,
            full_speed,
        };
        let four = room(MemoryLimit::Gib { gib: 4 }, false, false);
        assert!(!room(MemoryLimit::Gib { gib: 2 }, false, false).looser_than(&four));
        assert!(!four.looser_than(&four));
        for looser in [
            room(MemoryLimit::Gib { gib: 8 }, false, false),
            room(MemoryLimit::Auto, false, false),
            room(MemoryLimit::NoLimit, false, false),
            room(MemoryLimit::Gib { gib: 2 }, true, false),
            room(MemoryLimit::Gib { gib: 2 }, false, true),
        ] {
            assert!(looser.looser_than(&four), "{looser:?}");
        }
        assert!(
            !room(MemoryLimit::Gib { gib: 8 }, false, false).looser_than(&room(
                MemoryLimit::Auto,
                true,
                true
            ))
        );

        let limits = |memory_mode, memory_cap_gib, cores| AgentLimits {
            memory_mode,
            memory_cap_gib,
            cores,
        };
        let set = limits(MemoryMode::Gentle, Some(16), Some(4));
        assert!(!looser_limits(
            &limits(MemoryMode::Firm, Some(8), Some(2)),
            &set
        ));
        assert!(!looser_limits(&set, &set));
        for looser in [
            limits(MemoryMode::Off, Some(16), Some(4)),
            limits(MemoryMode::Gentle, Some(32), Some(4)),
            limits(MemoryMode::Gentle, None, Some(4)),
            limits(MemoryMode::Gentle, Some(16), Some(8)),
            limits(MemoryMode::Gentle, Some(16), None),
        ] {
            assert!(looser_limits(&looser, &set), "{looser:?}");
        }
    }

    #[test]
    fn bad_admin_calls_say_what_is_wrong() {
        for (tool, arguments, says) in [
            (Tool::ManageAgent, json!({"action": "rename"}), "`agent`"),
            (
                Tool::ManageAgent,
                json!({"action": "fly", "agent": AgentId::derive("a").to_string()}),
                "\"fly\"",
            ),
            (
                Tool::ManageProject,
                json!({"action": "set", "project": ProjectId::derive("p").to_string()}),
                "at least one",
            ),
            (
                Tool::ManageDevice,
                json!({"action": "settings", "changes": [{"field": "theme", "value": "dark"}]}),
                "`field`",
            ),
            (
                Tool::ManageDevice,
                json!({"action": "settings", "changes": [{"field": "local_models", "value": [0]}]}),
                "an object",
            ),
        ] {
            let refused = tool.parse(&arguments).expect_err("refused");
            assert!(refused.contains(says), "{refused}");
        }
    }

    #[test]
    fn the_risk_table_sorts_each_change() {
        let agent = AgentId::derive("a");
        let mode = |mode| AdminAction::SetMode { agent, mode };
        for (action, idle, busy) in [
            (
                AdminAction::RenameAgent {
                    agent,
                    title: "t".into(),
                },
                Risk::Direct,
                Risk::Direct,
            ),
            (mode(PermissionMode::Auto), Risk::Direct, Risk::Confirm),
            (
                mode(PermissionMode::FullAccess),
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::StopAgent { agent },
                Risk::Direct,
                Risk::Confirm,
            ),
            (
                AdminAction::DeleteAgent { agent },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::MemoryItems { value: 512 }],
                },
                Risk::Direct,
                Risk::Direct,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![
                        DeviceSettingChange::MemoryItems { value: 512 },
                        DeviceSettingChange::DefaultPermission {
                            value: PermissionMode::Auto,
                        },
                    ],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::ClaudeSetupToken { value: true }],
                },
                Risk::Never,
                Risk::Never,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::DispatcherActs { value: false }],
                },
                Risk::Never,
                Risk::Never,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::ReadOtherAgents { value: false }],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::LocalModels {
                        value: Default::default(),
                    }],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::SavedFiles {
                        value: Default::default(),
                    }],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::ChangeSettings {
                    changes: vec![DeviceSettingChange::SnoozeAtLimit { value: true }; 6],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::SetProject {
                    project: ProjectId::derive("p"),
                    changes: vec![ProjectSettingChange::IgnoredPorts { value: vec![3000] }],
                },
                Risk::Direct,
                Risk::Direct,
            ),
            (
                AdminAction::SetProject {
                    project: ProjectId::derive("p"),
                    changes: vec![ProjectSettingChange::ResumeOnRestart { value: false }],
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::GrantPermission {
                    agent,
                    devices: Vec::new(),
                    depth: 3,
                    tests: TestDevices::Ask,
                    test_kinds: Vec::new(),
                },
                Risk::Confirm,
                Risk::Confirm,
            ),
            (
                AdminAction::SetTask {
                    task: TaskId::derive("t"),
                    enabled: false,
                },
                Risk::Direct,
                Risk::Direct,
            ),
            (
                AdminAction::SetTask {
                    task: TaskId::derive("t"),
                    enabled: true,
                },
                Risk::Direct,
                Risk::Confirm,
            ),
        ] {
            let step = admin(action);
            assert_eq!(
                (risk(&step, false), risk(&step, true)),
                (idle, busy),
                "{step:?}"
            );
        }
    }

    #[test]
    fn only_an_asked_direct_change_runs_at_once() {
        assert_eq!(decide(Risk::Direct, true, true, 0), Risk::Direct);
        assert_eq!(decide(Risk::Direct, false, true, 0), Risk::Confirm);
        assert_eq!(decide(Risk::Direct, true, false, 0), Risk::Confirm);
        assert_eq!(decide(Risk::Direct, true, true, MAX_AT_ONCE), Risk::Confirm);
        assert_eq!(decide(Risk::Confirm, true, true, 0), Risk::Confirm);
        assert_eq!(decide(Risk::Never, true, true, 0), Risk::Never);
        assert!(asked(&json!({"asked": true})));
        assert!(!asked(&json!({"asked": false})));
        assert!(!asked(&json!({})));
    }

    #[test]
    fn the_pause_before_a_new_chat_changes_at_once_and_goes_back() {
        let tool = Tool::ManageDevice;
        let enum_ =
            &input_schema(tool)["properties"]["changes"]["items"]["properties"]["field"]["enum"];
        assert!(enum_
            .as_array()
            .expect("fields")
            .contains(&json!("chat_gap_minutes")));
        let action = parsed(
            tool,
            json!({"action": "settings", "changes": [{"field": "chat_gap_minutes", "value": 0}]}),
        );
        let changes = vec![DeviceSettingChange::ChatGapMinutes { value: 0 }];
        assert_eq!(
            action,
            AdminAction::ChangeSettings {
                changes: changes.clone()
            }
        );
        let step = admin(action);
        assert_eq!(
            (risk(&step, false), risk(&step, true)),
            (Risk::Direct, Risk::Direct)
        );
        let settings = settings();
        assert_eq!(
            settings_now(&settings, &changes),
            [DeviceSettingChange::ChatGapMinutes { value: 30 }]
        );
    }

    #[test]
    fn undoing_a_tick_puts_the_mode_back() {
        let settings = settings();
        let unticked = vec![DeviceSettingChange::ToolUpdates { value: Vec::new() }];
        let back = settings_now(&settings, &unticked);
        let mut after = changed(&settings, &unticked);
        assert_eq!(after.cli_updates.claude, CliUpdateMode::Off);
        after = changed(&after, &back);
        assert_eq!(after.cli_updates, settings.cli_updates);
    }

    #[test]
    fn a_local_models_change_keeps_what_it_leaves_out_and_waits_for_a_confirm() {
        let tool = Tool::ManageDevice;
        let enum_ =
            &input_schema(tool)["properties"]["changes"]["items"]["properties"]["field"]["enum"];
        assert!(enum_
            .as_array()
            .expect("fields")
            .contains(&json!("local_models")));
        let local_models = |values: Value| {
            let changes: Vec<Value> = values
                .as_array()
                .expect("values")
                .iter()
                .map(|value| json!({"field": "local_models", "value": value}))
                .collect();
            act(tool, json!({"action": "settings", "changes": changes}))
        };
        let mut settings = settings();
        settings.local_models.linked_devices = false;

        // Only the context changes. Linked devices stay off.
        let context = local_models(json!([{"context": 32768}]));
        let after = LocalModelSettings {
            context: 32_768,
            linked_devices: false,
            ..Default::default()
        };
        let changes = vec![DeviceSettingChange::LocalModels {
            value: Box::new(after.clone()),
        }];
        assert_eq!(
            context.clone().filled(Some(&settings.local_models)),
            Ok(AdminAction::ChangeSettings {
                changes: changes.clone()
            })
        );
        let step = admin(AdminAction::ChangeSettings {
            changes: changes.clone(),
        });
        assert_eq!(
            (risk(&step, false), risk(&step, true)),
            (Risk::Confirm, Risk::Confirm)
        );

        // Undo puts back the old context and nothing else.
        let made = changed(&settings, &changes);
        assert_eq!(*made.local_models, after);
        assert_eq!(changed(&made, &settings_now(&settings, &changes)), settings);

        // A second change in the same call keeps what the first changed.
        let both = local_models(json!([{"context": 32768}, {"fewer_tools": false}]))
            .filled(Some(&settings.local_models));
        let Ok(AdminAction::ChangeSettings { changes }) = both else {
            panic!("{both:?}");
        };
        assert_eq!(
            *changed(&settings, &changes).local_models,
            LocalModelSettings {
                fewer_tools: false,
                ..after.clone()
            }
        );

        // Another device's settings aren't known here, so a change there
        // gives every field.
        let refused = context.filled(None).expect_err("refused");
        assert!(refused.contains("every field"), "{refused}");
        let every = local_models(json!([{"idle_unload_minutes": 0, "kv_type": "q8_0",
            "context": 32768, "fewer_tools": false, "default_model": null,
            "linked_devices": false}]));
        let given = LocalModelSettings {
            idle_unload_minutes: 0,
            kv_type: KvCacheType::Q8_0,
            fewer_tools: false,
            ..after
        };
        assert_eq!(
            every.filled(None),
            Ok(AdminAction::ChangeSettings {
                changes: vec![DeviceSettingChange::LocalModels {
                    value: Box::new(given)
                }]
            })
        );
    }

    #[test]
    fn the_current_values_put_a_change_back() {
        let settings = settings();
        let changes = [
            DeviceSettingChange::MemoryItems { value: 1 },
            DeviceSettingChange::KeepAwake {
                value: KeepAwake::Off,
            },
        ];
        let now = settings_now(&settings, &changes);
        assert_eq!(changed(&changed(&settings, &changes), &now), settings);
    }

    #[test]
    fn shared_calls_become_what_a_plan_does() {
        let agent = AgentId::derive("a");
        let Ok(Wants::Step(Step::Start(start))) = wants(
            Tool::StartAgent
                .parse(&json!({"request_id": "r", "vendor": "claude", "folder": "/work", "task": "fix it"}))
                .expect("parses"),
        ) else {
            panic!("a start");
        };
        assert_eq!(start.first.as_deref(), Some("fix it"));
        assert_eq!(
            wants(
                Tool::InterruptAgent
                    .parse(&json!({"request_id": "r", "agent": agent.to_string(), "stop": true}))
                    .expect("parses")
            ),
            Ok(Wants::Act(Act {
                device: None,
                action: AdminAction::StopAgent { agent },
                named: Vec::new(),
            }))
        );
        let refused = wants(
            Tool::ScheduleTask
                .parse(&json!({"request_id": "r", "prompt": "p", "schedule": {"type": "webhook"}, "bind_to_current_agent": true}))
                .expect("parses"),
        )
        .expect_err("refused");
        assert!(refused.contains("`target`"), "{refused}");
    }

    #[test]
    fn steps_that_name_auto_or_full_access_need_the_switch() {
        use maxhq_protocol::ids::AccountId;
        use maxhq_protocol::message::{AgentPlace, AgentSpec};
        use maxhq_protocol::model::Vendor;
        use maxhq_protocol::tasks::{TaskCheck, Trigger, CHECK_MINUTES};

        let device = DeviceId::derive("mac");
        let agent = AgentId::derive("a");
        let spec = |permission| {
            Box::new(AgentSpec {
                worktree: None,
                effort: None,
                vendor: Vendor::Claude,
                account: AccountId::derive("claude"),
                place: AgentPlace::Folder {
                    path: "/work".into(),
                },
                model: None,
                permission,
                title: None,
                first: None,
                branch: None,
                origin: None,
            })
        };
        let start = |permission| PlanStep::StartAgent {
            device,
            spec: spec(permission),
            files: Vec::new(),
        };
        let task = |permission| PlanStep::ScheduleTask {
            device,
            name: "nightly".into(),
            prompt: "p".into(),
            trigger: Box::new(Trigger::Every { minutes: 60 }),
            check: None,
            target: PlanTarget::Task {
                target: TaskTarget::New {
                    device,
                    spec: spec(permission),
                },
            },
        };
        let mut checked = task(None);
        assert!(!needs_switch(&checked));
        assert_eq!(risk(&checked, false), Risk::Direct);
        if let PlanStep::ScheduleTask { check, .. } = &mut checked {
            *check = Some(TaskCheck {
                command: "git fetch".into(),
                minutes: CHECK_MINUTES,
                folder: None,
            });
        }
        assert!(needs_switch(&checked));
        assert_eq!(risk(&checked, false), Risk::Confirm);
        let mode = |mode| admin(AdminAction::SetMode { agent, mode });
        let default = |value| {
            admin(AdminAction::ChangeSettings {
                changes: vec![
                    DeviceSettingChange::AutoSettleDays { value: 3 },
                    DeviceSettingChange::DefaultPermission { value },
                ],
            })
        };
        for high in [PermissionMode::Auto, PermissionMode::FullAccess] {
            assert!(needs_switch(&start(Some(high))), "{high:?}");
            assert!(needs_switch(&task(Some(high))), "{high:?}");
            assert!(needs_switch(&mode(high)), "{high:?}");
            assert!(needs_switch(&default(high)), "{high:?}");
        }
        for low in [
            PermissionMode::Plan,
            PermissionMode::Ask,
            PermissionMode::AcceptEdits,
        ] {
            assert!(!needs_switch(&start(Some(low))), "{low:?}");
            assert!(!needs_switch(&task(Some(low))), "{low:?}");
            assert!(!needs_switch(&mode(low)), "{low:?}");
            assert!(needs_switch(&default(low)), "{low:?}");
        }
        // A start that names no mode runs in the default the Mac set.
        assert!(!needs_switch(&start(None)));
        assert!(!needs_switch(&admin(AdminAction::StopAgent { agent })));

        // Any setting, a CLI's update and a permission.
        let days = DeviceSettingChange::AttachmentDays { value: 1 };
        let settings = admin(AdminAction::ChangeSettings {
            changes: vec![days],
        });
        let update = admin(AdminAction::UpdateTools { tools: Vec::new() });
        let grant = admin(AdminAction::GrantPermission {
            agent,
            devices: vec![device],
            depth: 1,
            tests: TestDevices::default(),
            test_kinds: Vec::new(),
        });
        for step in [&settings, &update, &grant] {
            assert!(needs_switch(step), "{step:?}");
        }
        // Taking one back is the phone's too, and giving one the Mac's alone.
        let revoke = admin(AdminAction::RevokePermission { agent });
        assert!(!needs_switch(&revoke));
        assert!(only_the_mac(&grant));
        assert!(!only_the_mac(&revoke) && !only_the_mac(&settings));
    }
}
