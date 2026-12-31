// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem
// Portions copyright (c) 2026 T3 Tools Inc., see THIRD_PARTY_NOTICES

// Adapted from MIT-licensed code, see THIRD_PARTY_NOTICES: ranking and
// resolving a delegated task's mode, translated to Rust over MaxHQ's one
// permission mode, with plan as the narrowest; and the access checks a
// call passes before it runs. The original's runtime and interaction modes
// are one scale here, and its link and token checks become a permission's
// devices, vendors, accounts, places, depth and limits. A caller wakes when
// a task it started reaches an end, or asks something.

//! Whether a caller may use the agent tools for one call. Local agents,
//! access keys and calls from other devices all go through [`check`].

use std::fmt;
use std::path::{Component, Path};

use maxhq_protocol::agents::{
    AccessLevel, Actor, LeaveContainer, Limits, Permission, Pick, PickTarget, Reach, TestDevices,
    Timed, TimedRight,
};
use maxhq_protocol::ids::{
    AccountId, AgentId, DeviceId, PermissionId, ProjectId, TaskId, WorkspaceId,
};
use maxhq_protocol::leases::TestKind;
use maxhq_protocol::message::AgentPlace;
use maxhq_protocol::model::{Activity, PermissionMode, Vendor};
use maxhq_protocol::tasks::{Task, TaskTarget};
use maxhq_protocol::time::Timestamp;

/// What the caller reads when it has no permission at all.
pub const NOT_ALLOWED: &str =
    "You aren't allowed to run other agents. Ask the user to allow it on this agent.";

/// What the caller reads when it may lease no test machines at all.
pub const NO_LEASES: &str =
    "You aren't allowed to lease test machines. Ask the user to allow it on this agent.";

/// How much a mode allows, narrowest first.
pub fn mode_rank(mode: PermissionMode) -> u8 {
    match mode {
        PermissionMode::Plan => 0,
        PermissionMode::Ask => 1,
        PermissionMode::AcceptEdits => 2,
        PermissionMode::Auto => 3,
        PermissionMode::FullAccess => 4,
    }
}

/// Whether only the Mac, or a phone whose switch it turned on, may put an
/// agent in `mode`: Auto and Full access.
pub fn needs_switch(mode: PermissionMode) -> bool {
    mode_rank(mode) >= mode_rank(PermissionMode::Auto)
}

/// Whether a vendor's CLI runs in a mode. Codex has no plan mode.
pub fn offers(vendor: Vendor, mode: PermissionMode) -> bool {
    !(vendor == Vendor::Codex && mode == PermissionMode::Plan)
}

/// The mode a new agent runs at: the one asked for, never broader than its
/// caller's. With none asked, it takes the caller's, and steps down to the
/// broadest the vendor offers below it. One asked for that the vendor
/// lacks is refused. A caller with no mode of its own, such as a key, caps
/// nothing, and none asked means the device's default.
pub fn child_mode(
    caller: Option<PermissionMode>,
    asked: Option<PermissionMode>,
    vendor: Vendor,
) -> Result<Option<PermissionMode>, Refusal> {
    let Some(resolved) = asked.or(caller) else {
        return Ok(None);
    };
    if let Some(caller) = caller
        && mode_rank(resolved) > mode_rank(caller)
    {
        return Err(Refusal::BroaderMode {
            asked: resolved,
            caller,
        });
    }
    if offers(vendor, resolved) {
        return Ok(Some(resolved));
    }
    if asked.is_some() {
        return Err(Refusal::NoSuchMode {
            vendor,
            mode: resolved,
        });
    }
    ALL_MODES
        .into_iter()
        .filter(|mode| mode_rank(*mode) <= mode_rank(resolved) && offers(vendor, *mode))
        .max_by_key(|mode| mode_rank(*mode))
        .map(Some)
        .ok_or(Refusal::NoSuchMode {
            vendor,
            mode: resolved,
        })
}

/// The narrower of two modes.
pub fn narrower(one: PermissionMode, other: PermissionMode) -> PermissionMode {
    if mode_rank(one) <= mode_rank(other) {
        one
    } else {
        other
    }
}

/// `mode`, or asking first when the vendor lacks it, as a switch does.
pub fn runnable(vendor: Vendor, mode: PermissionMode) -> PermissionMode {
    if offers(vendor, mode) {
        mode
    } else {
        PermissionMode::Ask
    }
}

/// The two modes an agent that moves may start in where it goes: the
/// lower and the higher of `ran`, the one it ran in, and `default`, the
/// one that device starts its vendor in.
pub fn move_modes(
    ran: PermissionMode,
    default: PermissionMode,
) -> (PermissionMode, PermissionMode) {
    let lower = narrower(ran, default);
    let higher = if lower == ran { default } else { ran };
    (lower, higher)
}

/// The mode a moved agent starts in, which the device it goes to decides
/// from `default`, its own for the vendor: the lower of that and `ran`,
/// the mode the agent ran in, or the one you chose, which goes no higher
/// than the higher of the two. The device it left reports `ran`, so it
/// alone can't raise the agent above that default.
pub fn arrival_mode(
    ran: PermissionMode,
    default: PermissionMode,
    chosen: Option<PermissionMode>,
    vendor: Vendor,
) -> PermissionMode {
    let (lower, higher) = move_modes(ran, default);
    runnable(
        vendor,
        chosen.map_or(lower, |chosen| narrower(chosen, higher)),
    )
}

/// Every mode, narrowest first.
const ALL_MODES: [PermissionMode; 5] = [
    PermissionMode::Plan,
    PermissionMode::Ask,
    PermissionMode::AcceptEdits,
    PermissionMode::Auto,
    PermissionMode::FullAccess,
];

/// What a call asks to do, as far as the check needs to know.
#[derive(Clone, Debug)]
pub enum Ask<'a> {
    /// Read, list, message, wait on, stop or move agents on a device.
    Act {
        /// The device.
        device: DeviceId,
        /// What the call needs: read for a read, a list or a wait, control
        /// for a message, an interrupt, a stop or a move.
        level: AccessLevel,
        /// The agents it acts on, each checked against the caller's reach.
        /// None for a call that names no agent, such as a list.
        targets: &'a [Target],
    },
    /// Start an agent.
    Start(Start<'a>),
}

impl Ask<'_> {
    /// A call on `device` that names no agent.
    pub fn on(device: DeviceId) -> Self {
        Ask::Act {
            device,
            level: AccessLevel::Read,
            targets: &[],
        }
    }
}

/// An agent a call acts on, as the check sees it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Target {
    /// The agent.
    pub agent: AgentId,
    /// The project it works in, if it's in one.
    pub project: Option<ProjectId>,
    /// Whether it's in the caller's own tree: an agent the caller started,
    /// or one those started.
    pub own: bool,
}

impl Target {
    /// An agent outside the caller's tree, in no project the check knows.
    pub fn agent(agent: AgentId) -> Self {
        Target {
            agent,
            project: None,
            own: false,
        }
    }
}

/// How far a caller under `permission` reaches `target`: control, read, or
/// not at all. In this order, the caller's own tree, its permission's
/// reach and picks, and control you gave with a pill. Only the holder uses
/// the picks and the pills; an agent it started reaches its own tree, and
/// every agent only while the reach is [`Reach::All`], as before reach.
/// A pick on an agent doesn't cover the agents that one starts.
/// Reach you allowed from a card for a time counts for the holder until
/// it ends, whatever the reach.
pub fn reach_of(
    permission: &Permission,
    caller: Caller,
    target: &Target,
    now: Timestamp,
) -> Option<AccessLevel> {
    if target.own {
        return Some(AccessLevel::Control);
    }
    let reach = permission.reach();
    if reach == Reach::All {
        return Some(AccessLevel::Control);
    }
    let picked = active_picks(permission, caller)
        .filter(|pick| match pick.target {
            PickTarget::Agent { agent, .. } => agent == target.agent,
            PickTarget::Project { project } => target.project == Some(project),
        })
        .map(|pick| pick.level)
        .max();
    let timed = timed_agents(permission, caller, now)
        .filter(|(agent, _, _)| *agent == target.agent)
        .map(|(_, _, level)| level)
        .max();
    picked.max(timed)
}

/// The agents you let the holder reach for a time, with their devices and
/// levels: none below the holder, and none once they've ended.
fn timed_agents(
    permission: &Permission,
    caller: Caller,
    now: Timestamp,
) -> impl Iterator<Item = (AgentId, DeviceId, AccessLevel)> + '_ {
    permission
        .timed_at(now)
        .filter(move |_| caller.level == 0)
        .filter_map(|right| match *right {
            Timed::Agent {
                agent,
                device,
                level,
            } => Some((agent, device, level)),
            _ => None,
        })
}

/// The picks that count for `caller`: none below the holder, and for the
/// holder the pills, with the rest while the reach is [`Reach::Picked`].
fn active_picks(permission: &Permission, caller: Caller) -> impl Iterator<Item = &Pick> {
    let picked = permission.reach() == Reach::Picked;
    permission
        .picks
        .iter()
        .filter(move |pick| caller.level == 0 && (pick.pill.is_some() || picked))
}

/// Whether a call on `device`, which the permission doesn't name, acts
/// only on agents picked there one by one, which it then reaches there.
fn picked_there(
    permission: &Permission,
    caller: Caller,
    device: DeviceId,
    targets: &[Target],
    now: Timestamp,
) -> bool {
    !targets.is_empty()
        && targets.iter().all(|target| {
            active_picks(permission, caller).any(|pick| {
                pick.target
                    == PickTarget::Agent {
                        agent: target.agent,
                        device,
                    }
            }) || timed_agents(permission, caller, now)
                .any(|(agent, on, _)| agent == target.agent && on == device)
        })
}

/// A start, as the check sees it.
#[derive(Clone, Debug)]
pub struct Start<'a> {
    /// The device it runs on.
    pub device: DeviceId,
    /// Its vendor.
    pub vendor: Vendor,
    /// Its account.
    pub account: AccountId,
    /// Where it runs, as asked.
    pub place: &'a AgentPlace,
    /// The workspace a folder belongs to, once it's looked up.
    pub workspace: Option<WorkspaceId>,
    /// The mode asked for, if any.
    pub mode: Option<PermissionMode>,
    /// The counts to hold the limits to, on the device that keeps them.
    /// None leaves the limits to that device.
    pub counts: Option<Counts>,
}

/// What a permission has used so far.
#[derive(Clone, Copy, Debug, Default)]
pub struct Counts {
    /// Agents started under it, with those starting now.
    pub started: u32,
    /// Agents started under it that run now, with those starting.
    pub running: u32,
    /// The account's use in its fullest window, in percent, if known.
    pub used_percent: Option<f64>,
}

/// Who calls, under a permission.
#[derive(Clone, Copy, Debug)]
pub struct Caller {
    /// How many levels below the permission's holder it is, 0 for the
    /// holder.
    pub level: u8,
    /// Its own permission mode, or none for a key.
    pub mode: Option<PermissionMode>,
    /// The device and container workspace it runs in, or none outside a
    /// container.
    pub container: Option<(DeviceId, WorkspaceId)>,
}

/// Why a call is refused. Each reads as a sentence the caller can act on.
#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    /// It has no permission.
    NotAllowed,
    /// The permission has ended.
    Expired,
    /// The device isn't one it names.
    Device,
    /// The vendor isn't one it names.
    Vendor(Vendor),
    /// The account isn't one it names.
    Account,
    /// The workspace or folder isn't one it names.
    Place,
    /// The caller is as deep as the permission reaches.
    Depth,
    /// It started as many agents as it may.
    Started(u32),
    /// As many of its agents run as may.
    Running(u32),
    /// The account is above the usage cap.
    Usage(u8),
    /// The mode asked for is broader than the caller's.
    BroaderMode {
        /// The mode asked for.
        asked: PermissionMode,
        /// The caller's.
        caller: PermissionMode,
    },
    /// The vendor has no such mode.
    NoSuchMode {
        /// The vendor.
        vendor: Vendor,
        /// The mode.
        mode: PermissionMode,
    },
    /// It may lease no test machines.
    NoLeases,
    /// It may lease test machines, but not of this kind, or its grant
    /// asks you before each lease.
    TestKind(TestKind),
    /// Its grant turns test devices off.
    LeasesOff,
    /// It runs in a container, the call reaches outside it, and its
    /// permission says never.
    LeavesContainer,
    /// It runs in a container and the call reaches outside it, which its
    /// permission leaves to the user to allow call by call.
    NeedsConsent,
    /// Its permission reaches agents but doesn't let it start them.
    NoStarts,
    /// The agent is past its reach, or it may read the agent but the call
    /// needs control. The holder of the permission may ask you; an agent
    /// it started reaches only its own tree.
    OutOfReach {
        /// The agent.
        agent: AgentId,
        /// What the call needs.
        needs: AccessLevel,
        /// What it may do with the agent now.
        has: Option<AccessLevel>,
        /// Whether the caller is an agent the holder started, which can't
        /// use the holder's picks.
        started: bool,
    },
}

impl Refusal {
    /// Whether the user could allow it past its reach on an ask card.
    pub fn asks(&self) -> bool {
        matches!(self, Refusal::OutOfReach { started: false, .. })
    }
}

impl fmt::Display for Refusal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Refusal::NotAllowed => f.write_str(NOT_ALLOWED),
            Refusal::Expired => f.write_str(
                "Your permission from the user has ended. Ask the user to allow it again.",
            ),
            Refusal::Device => f.write_str("You aren't allowed to act on that device."),
            Refusal::Vendor(vendor) => {
                write!(f, "You aren't allowed to start {} agents.", vendor.name())
            }
            Refusal::Account => f.write_str("You aren't allowed to start agents on that account."),
            Refusal::Place => {
                f.write_str("You aren't allowed to start agents in that workspace or folder.")
            }
            Refusal::Depth => f.write_str(
                "Agents at your level can't start agents of their own. Do the work yourself, \
                 or ask the user.",
            ),
            Refusal::Started(most) => write!(
                f,
                "You've started {most} agents, the most you're allowed. Ask the user to raise \
                 the limit."
            ),
            Refusal::Running(most) => write!(
                f,
                "{most} of your agents are running, the most you're allowed at once. Wait for \
                 one to finish, or stop one."
            ),
            Refusal::Usage(cap) => write!(
                f,
                "That account has used more than {cap} percent of its limit. Pick another \
                 account, or wait for it to reset."
            ),
            Refusal::BroaderMode { asked, caller } => write!(
                f,
                "A new agent can't run in {} mode, since that allows more than your own {} \
                 mode.",
                mode_name(*asked),
                mode_name(*caller)
            ),
            Refusal::NoSuchMode { vendor, mode } => {
                write!(f, "{} has no {} mode.", vendor.name(), mode_name(*mode))
            }
            Refusal::NoLeases => f.write_str(NO_LEASES),
            Refusal::TestKind(kind) => write!(
                f,
                "You aren't allowed to lease {} machines. Ask the user to allow that kind on \
                 this agent.",
                kind.name()
            ),
            Refusal::LeasesOff => {
                f.write_str("The user turned off test devices for you, so you can't lease them.")
            }
            Refusal::LeavesContainer => f.write_str(
                "You run in a container, and your permission doesn't let you reach outside it. \
                 You can start and reach agents only in that container. Ask the user to allow \
                 more.",
            ),
            Refusal::NeedsConsent => f.write_str(
                "You run in a container, and this call reaches outside it, so it waits for the \
                 user to allow it.",
            ),
            Refusal::NoStarts => f.write_str(
                "You aren't allowed to start agents. Ask the user to allow starting on this \
                 agent.",
            ),
            Refusal::OutOfReach { started: true, .. } => f.write_str(
                "You can reach only the agents you start, and the ones those start. Ask the \
                 agent that started you, or the user.",
            ),
            Refusal::OutOfReach {
                needs: AccessLevel::Control,
                has: Some(_),
                ..
            } => f.write_str(
                "You may read that agent but not control it, so you can't message, interrupt, \
                 stop or move it. Ask the user to let you control it.",
            ),
            Refusal::OutOfReach { .. } => f.write_str(
                "That agent is past your reach. You reach the agents you start and the ones \
                 the user picked for you. Ask the user to let you reach it.",
            ),
        }
    }
}

/// Checks that a caller may reach an agent on `device`, in the container
/// workspace `target` or else on the host. A caller in a container stays in
/// that one unless its permission lets it leave. On
/// [`LeaveContainer::Ask`] the call waits for the user, which
/// [`Refusal::NeedsConsent`] tells the caller's device to ask.
pub fn check_reach(
    permission: &Permission,
    caller: Caller,
    device: DeviceId,
    target: Option<WorkspaceId>,
) -> Result<(), Refusal> {
    let Some((home, own)) = caller.container else {
        return Ok(());
    };
    if device == home && target == Some(own) {
        return Ok(());
    }
    match permission.leave_container {
        LeaveContainer::Allow => Ok(()),
        LeaveContainer::Never => Err(Refusal::LeavesContainer),
        LeaveContainer::Ask => Err(Refusal::NeedsConsent),
    }
}

/// A mode in words.
pub fn mode_name(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::Plan => "plan",
        PermissionMode::Ask => "ask",
        PermissionMode::AcceptEdits => "accept edits",
        PermissionMode::Auto => "auto",
        PermissionMode::FullAccess => "full access",
    }
}

/// A mode's name to start a line or a label with, such as Full access.
pub fn mode_title(mode: PermissionMode) -> String {
    let name = mode_name(mode);
    let mut chars = name.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_ascii_uppercase().to_string() + chars.as_str()
    })
}

/// Checks one call under a permission. A start gives the mode the new
/// agent runs at, or none for the device's default.
pub fn check(
    permission: Option<&Permission>,
    caller: Caller,
    ask: &Ask,
    now: Timestamp,
) -> Result<Option<PermissionMode>, Refusal> {
    let Some(permission) = permission else {
        return Err(Refusal::NotAllowed);
    };
    let limits = permission.limits;
    if limits.expires_at.is_some_and(|at| at <= now) {
        return Err(Refusal::Expired);
    }
    let opened;
    let permission = match ask {
        Ask::Start(start) if starts_for_a_time(permission, start.device, now) => {
            opened = start_opened(permission, start);
            &opened
        }
        _ => permission,
    };
    let device = match ask {
        Ask::Act { device, .. } => *device,
        Ask::Start(start) => start.device,
    };
    let picked = match ask {
        Ask::Act { targets, .. } => picked_there(permission, caller, device, targets, now),
        Ask::Start(_) => false,
    };
    if !permission.devices.contains(&device) && !picked {
        return Err(Refusal::Device);
    }
    let start = match ask {
        Ask::Act { level, targets, .. } => {
            for target in *targets {
                let has = reach_of(permission, caller, target, now);
                if has < Some(*level) {
                    return Err(Refusal::OutOfReach {
                        agent: target.agent,
                        needs: *level,
                        has,
                        started: caller.level > 0,
                    });
                }
            }
            return Ok(None);
        }
        Ask::Start(start) => start,
    };
    if !permission.starts {
        return Err(Refusal::NoStarts);
    }
    if !permission.vendors.contains(&start.vendor) {
        return Err(Refusal::Vendor(start.vendor));
    }
    if let Some(accounts) = &permission.accounts
        && !accounts.contains(&start.account)
    {
        return Err(Refusal::Account);
    }
    if let Some(places) = &permission.places
        && !places
            .iter()
            .any(|allowed| place_allows(allowed, start.place, start.workspace))
    {
        return Err(Refusal::Place);
    }
    if caller.level.saturating_add(1) > permission.depth {
        return Err(Refusal::Depth);
    }
    if let Some(counts) = start.counts {
        if let Some(most) = limits.max_started
            && counts.started >= most
        {
            return Err(Refusal::Started(most));
        }
        if let Some(most) = limits.max_running
            && counts.running >= most
        {
            return Err(Refusal::Running(most));
        }
        if let (Some(cap), Some(used)) = (limits.usage_cap_percent, counts.used_percent)
            && used > f64::from(cap)
        {
            return Err(Refusal::Usage(cap));
        }
    }
    let mode = child_mode(caller.mode, start.mode, start.vendor)?;
    // A folder is on the host, so only the caller's own workspace stays
    // inside. This comes last, so a call that waits for the user passes
    // every other check first.
    let target = match start.place {
        AgentPlace::Workspace { workspace } => Some(*workspace),
        AgentPlace::Folder { .. } => None,
    };
    check_reach(permission, caller, start.device, target)?;
    Ok(mode)
}

/// Checks that a caller may move an agent off `from`, to start again as
/// `start` says, and gives the broadest mode it may start in there: the
/// caller's own, or none for a caller with no mode. The user approves each
/// move, so a caller in a container may ask for one unless its permission
/// never lets it reach outside, and the card says it crosses. A move needs
/// control of `target`, not the start switch: the agent goes on as itself.
pub fn check_move(
    permission: &Permission,
    caller: Caller,
    from: DeviceId,
    target: Target,
    start: Start,
    now: Timestamp,
) -> Result<Option<PermissionMode>, Refusal> {
    let ask = Ask::Act {
        device: from,
        level: AccessLevel::Control,
        targets: &[target],
    };
    check(Some(permission), caller, &ask, now)?;
    if caller.container.is_some() && permission.leave_container == LeaveContainer::Never {
        return Err(Refusal::LeavesContainer);
    }
    let caller = Caller {
        container: None,
        ..caller
    };
    let start = Start {
        mode: None,
        counts: None,
        ..start
    };
    let starting = Permission {
        starts: true,
        ..permission.clone()
    };
    check(Some(&starting), caller, &Ask::Start(start), now)
}

/// Checks one lease tool call under a permission, on the device that runs
/// it. `kind` is the kind the call leases or acts on, or none for a call
/// that names no kind, such as a list, which passes unless test devices
/// are off. Leasing is its own permission, apart from running agents: a
/// kind passes when the grant allows it, or while you allowed it there for
/// a time, and asks you otherwise, which [`Refusal::TestKind`] tells the
/// device to do.
pub fn check_lease(
    permission: Option<&Permission>,
    device: DeviceId,
    kind: Option<TestKind>,
    now: Timestamp,
) -> Result<(), Refusal> {
    let Some(permission) = permission else {
        return Err(Refusal::NoLeases);
    };
    if permission.limits.expires_at.is_some_and(|at| at <= now) {
        return Err(Refusal::Expired);
    }
    let mode = permission.test_devices();
    if mode == TestDevices::Off {
        return Err(Refusal::LeasesOff);
    }
    let timed = permission.timed_at(now).any(|right| {
        matches!(*right, Timed::Lease { kind: leased, device: on }
            if on == device && kind.is_none_or(|kind| kind == leased))
    });
    if timed {
        return Ok(());
    }
    if !permission.devices.contains(&device) {
        return Err(Refusal::Device);
    }
    match kind {
        Some(kind) if mode != TestDevices::Allowed || !permission.test_kinds.contains(&kind) => {
            Err(Refusal::TestKind(kind))
        }
        _ => Ok(()),
    }
}

/// Whether you let a grant start agents on `device` for a time that
/// hasn't ended.
pub fn starts_for_a_time(permission: &Permission, device: DeviceId, now: Timestamp) -> bool {
    permission
        .timed_at(now)
        .any(|right| *right == Timed::Start { device })
}

/// A grant as it stands while you let it start agents on a device for a
/// time: any vendor, account and place there, within its depth of at least
/// one and its limits.
fn start_opened(permission: &Permission, start: &Start) -> Permission {
    let mut opened = permission.clone();
    opened.starts = true;
    if !opened.vendors.contains(&start.vendor) {
        opened.vendors.push(start.vendor);
    }
    opened.accounts = None;
    opened.places = None;
    if !opened.devices.contains(&start.device) {
        opened.devices.push(start.device);
    }
    opened.depth = opened.depth.max(1);
    opened
}

/// Widens a grant just enough to take `start` for good, as a card's Always
/// does: Start agents on, for its vendor, account, place and device. A
/// grant that didn't start agents starts only this vendor, account and
/// place, whatever its start rules said while they were off.
pub fn allow_start(permission: &mut Permission, start: &Start) {
    if !permission.starts {
        permission.starts = true;
        permission.vendors = vec![start.vendor];
        permission.accounts = Some(vec![start.account]);
        permission.places = Some(vec![start.place.clone()]);
    } else if !permission.vendors.contains(&start.vendor) {
        permission.vendors.push(start.vendor);
    }
    if let Some(accounts) = &mut permission.accounts
        && !accounts.contains(&start.account)
    {
        accounts.push(start.account);
    }
    if let Some(places) = &mut permission.places
        && !places
            .iter()
            .any(|allowed| place_allows(allowed, start.place, start.workspace))
    {
        places.push(start.place.clone());
    }
    if !permission.devices.contains(&start.device) {
        permission.devices.push(start.device);
    }
    permission.depth = permission.depth.max(1);
}

/// Lets a grant lease `kind` without asking, as a card's Always does. A
/// grant that asked before each lease, or had test devices off, now leases
/// only this kind without asking.
pub fn allow_lease(permission: &mut Permission, kind: TestKind) {
    if permission.test_devices() != TestDevices::Allowed {
        permission.tests = Some(TestDevices::Allowed);
        permission.test_kinds = vec![kind];
    } else if !permission.test_kinds.contains(&kind) {
        permission.test_kinds.push(kind);
    }
}

/// Keeps `right` on a grant until `until`, or until the later end it
/// already had.
pub fn add_timed(permission: &mut Permission, right: Timed, until: Timestamp) {
    match permission.timed.iter_mut().find(|kept| kept.right == right) {
        Some(kept) => kept.until = Timestamp(kept.until.0.max(until.0)),
        None => permission.timed.push(TimedRight { right, until }),
    }
}

/// Drops the timed rights that ended by `now`, and says whether any did.
pub fn drop_ended(permission: &mut Permission, now: Timestamp) -> bool {
    let before = permission.timed.len();
    permission.timed.retain(|kept| kept.until.0 > now.0);
    permission.timed.len() != before
}

/// Whether an allowed place takes the one a start asks for. A folder takes
/// every folder inside it, and a workspace takes its folders once they're
/// looked up. A folder path that climbs with `..` is never taken, since its
/// words can start inside an allowed folder and lead out of it.
fn place_allows(allowed: &AgentPlace, asked: &AgentPlace, located: Option<WorkspaceId>) -> bool {
    if let AgentPlace::Folder { path } = asked
        && Path::new(path)
            .components()
            .any(|part| part == Component::ParentDir)
    {
        return false;
    }
    match (allowed, asked) {
        (AgentPlace::Workspace { workspace }, AgentPlace::Workspace { workspace: asked }) => {
            workspace == asked
        }
        (AgentPlace::Workspace { workspace }, AgentPlace::Folder { .. }) => {
            located == Some(*workspace)
        }
        (AgentPlace::Folder { path }, AgentPlace::Folder { path: asked }) => {
            Path::new(asked).starts_with(Path::new(path))
        }
        (AgentPlace::Folder { .. }, AgentPlace::Workspace { .. }) => false,
    }
}

/// How an agent's turn stands, for waiting on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    /// It's working.
    Working,
    /// It finished its turn.
    Done,
    /// It asks you something.
    NeedsInput,
    /// It stopped, or can't go on now.
    Stopped,
}

impl Turn {
    /// How a wait reports it.
    pub fn name(self) -> &'static str {
        match self {
            Turn::Working => "working",
            Turn::Done => "done",
            Turn::NeedsInput => "needs_input",
            Turn::Stopped => "stopped",
        }
    }

    /// Whether a wait ends on it.
    pub fn is_settled(self) -> bool {
        self != Turn::Working
    }
}

/// How an agent's turn stands, from its activity.
pub fn turn(activity: &Activity) -> Turn {
    match activity {
        // A waiting agent carries on by itself, so its turn isn't over.
        Activity::Starting
        | Activity::Busy
        | Activity::BusyInSubagents
        | Activity::Waiting { .. } => Turn::Working,
        Activity::DoneUnread | Activity::IdleCacheWarm { .. } | Activity::Idle => Turn::Done,
        Activity::NeedsInput { .. } => Turn::NeedsInput,
        Activity::WaitingForLimitReset { .. }
        | Activity::Paused { .. }
        | Activity::Error { .. }
        | Activity::NotAccessible => Turn::Stopped,
    }
}

/// The state a list or a wait reports for an agent: how its turn stands, or
/// that it can't be reached, when nobody can tell whether it still runs.
pub fn state_name(activity: &Activity) -> &'static str {
    match activity {
        Activity::NotAccessible => "unreachable",
        other => turn(other).name(),
    }
}

/// Whether an agent that moved from `from` to `to` wakes the agent that
/// started it: a turn that ran ended, or the agent asks something or
/// stopped. Coming up idle after a start or a resume isn't a turn, so it
/// doesn't wake.
pub fn wakes(from: &Activity, to: &Activity) -> bool {
    match (turn(from), turn(to)) {
        (Turn::Working, Turn::Done) => !matches!(from, Activity::Starting),
        (Turn::Working, Turn::NeedsInput | Turn::Stopped) => true,
        _ => false,
    }
}

/// The device a task's target is on.
pub fn target_device(target: &TaskTarget) -> DeviceId {
    match target {
        TaskTarget::Agent { device, .. } | TaskTarget::New { device, .. } => *device,
    }
}

/// The ID of the permission a task the user made runs under.
pub fn user_permission(task: TaskId) -> PermissionId {
    PermissionId::derive(&format!("task:{task}"))
}

/// The permission a task the user made runs under, kept on its `home`:
/// it may act only on its target, and start only the agent it names.
pub fn task_permission(task: &Task, home: DeviceId) -> Permission {
    let (device, vendors, accounts, places, depth) = match &task.target {
        TaskTarget::Agent { device, .. } => (*device, Vec::new(), Vec::new(), Vec::new(), 0),
        TaskTarget::New { device, spec } => (
            *device,
            vec![spec.vendor],
            vec![spec.account],
            vec![spec.place.clone()],
            1,
        ),
    };
    Permission {
        id: task.permission,
        holder: Actor::Task { task: task.id },
        home,
        devices: vec![device],
        vendors,
        accounts: Some(accounts),
        places: Some(places),
        depth,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: LeaveContainer::Ask,
        reach: None,
        picks: Vec::new(),
        starts: true,
        tests: Some(TestDevices::Off),
        timed: Vec::new(),
    }
}

/// The ID every read right carries. It's never stored, so nothing is kept
/// on it.
pub fn read_right_id() -> PermissionId {
    PermissionId::derive("read-right")
}

/// What every agent may do without a permission while its device lets
/// agents read other agents: act on `home` and `device` with the tools
/// that only look, start nothing, and lease nothing. A caller in a
/// container still asks before it reads outside it, unless `leave` says
/// otherwise.
pub fn read_right(
    holder: Actor,
    home: DeviceId,
    device: DeviceId,
    leave: LeaveContainer,
) -> Permission {
    let mut devices = vec![home];
    if device != home {
        devices.push(device);
    }
    Permission {
        id: read_right_id(),
        holder,
        home,
        devices,
        vendors: Vec::new(),
        accounts: Some(Vec::new()),
        places: Some(Vec::new()),
        depth: 0,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: leave,
        reach: None,
        picks: Vec::new(),
        starts: false,
        tests: Some(TestDevices::Off),
        timed: Vec::new(),
    }
}

/// The ID of the permission that carries the control you gave `holder`
/// with pills while it has no grant of its own. Every device derives the
/// same one, so the target's device keeps its copy under it too.
pub fn pill_right_id(holder: AgentId) -> PermissionId {
    PermissionId::derive(&format!("pills:{holder}"))
}

/// The permission that carries the control you gave `holder` with pills
/// while it has no grant of its own: it reaches the agents its pills name,
/// on `home` and the devices those run on, and starts and leases nothing.
pub fn pill_right(holder: AgentId, home: DeviceId) -> Permission {
    Permission {
        id: pill_right_id(holder),
        holder: Actor::Agent { agent: holder },
        home,
        devices: vec![home],
        vendors: Vec::new(),
        accounts: Some(Vec::new()),
        places: Some(Vec::new()),
        depth: 0,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: LeaveContainer::default(),
        reach: Some(Reach::Own),
        picks: Vec::new(),
        starts: false,
        tests: None,
        timed: Vec::new(),
    }
}

/// Whether a permission gives nothing past its pills: it reaches only its
/// own agents, starts and leases nothing, and every pick is a pill. Its
/// holder isn't treated as one with a grant, so a call past it is refused
/// rather than asked about, and an agent started under another's grant
/// keeps calling under that one.
pub fn holds_only_pills(permission: &Permission) -> bool {
    permission.reach() == Reach::Own
        && !permission.starts
        && permission.test_kinds.is_empty()
        && permission.tests.is_none()
        && permission.timed.is_empty()
        && permission.picks.iter().all(|pick| pick.pill.is_some())
}

/// The ID of the grant a card's Always or Time limit gives an agent that
/// had none. Every device derives the same one.
pub fn asked_right_id(holder: AgentId) -> PermissionId {
    PermissionId::derive(&format!("asked:{holder}"))
}

/// The grant an agent without one asks under, and the one a card's Always
/// or Time limit keeps for it with what you allowed: on `home`, reaching
/// only its own agents, starting none, and asking before each lease.
pub fn asked_right(holder: AgentId, home: DeviceId) -> Permission {
    Permission {
        id: asked_right_id(holder),
        holder: Actor::Agent { agent: holder },
        home,
        devices: vec![home],
        vendors: Vec::new(),
        accounts: Some(Vec::new()),
        places: Some(Vec::new()),
        depth: 1,
        limits: Limits::default(),
        test_kinds: Vec::new(),
        leave_container: LeaveContainer::default(),
        reach: Some(Reach::Own),
        picks: Vec::new(),
        starts: false,
        tests: Some(TestDevices::Ask),
        timed: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxhq_protocol::agents::{ControlUntil, PillGrant, DEPTH};
    use maxhq_protocol::ids::PermissionId;

    const NOW: Timestamp = Timestamp(1_000_000);

    fn here() -> DeviceId {
        DeviceId::derive("here")
    }

    fn account() -> AccountId {
        AccountId::derive("account")
    }

    fn permission() -> Permission {
        Permission {
            id: PermissionId::derive("p"),
            holder: Actor::Agent {
                agent: AgentId::derive("lead"),
            },
            home: here(),
            devices: vec![here()],
            vendors: vec![Vendor::Claude, Vendor::Codex],
            accounts: None,
            places: None,
            depth: DEPTH,
            limits: Limits::default(),
            test_kinds: Vec::new(),
            leave_container: LeaveContainer::Ask,
            reach: None,
            picks: Vec::new(),
            starts: true,
            tests: None,
            timed: Vec::new(),
        }
    }

    fn folder(path: &str) -> AgentPlace {
        AgentPlace::Folder { path: path.into() }
    }

    fn start(place: &AgentPlace) -> Start<'_> {
        Start {
            device: here(),
            vendor: Vendor::Codex,
            account: account(),
            place,
            workspace: None,
            mode: None,
            counts: Some(Counts::default()),
        }
    }

    fn holder() -> Caller {
        Caller {
            level: 0,
            mode: Some(PermissionMode::FullAccess),
            container: None,
        }
    }

    /// The holder, running in the container `boxed` on this device.
    fn boxed() -> Caller {
        Caller {
            container: Some((here(), WorkspaceId::derive("boxed"))),
            ..holder()
        }
    }

    fn checked(permission: &Permission, caller: Caller, start: Start) -> Result<(), Refusal> {
        check(Some(permission), caller, &Ask::Start(start), NOW).map(|_| ())
    }

    #[test]
    fn a_read_right_acts_on_its_devices_but_starts_and_leases_nothing() {
        let there = DeviceId::derive("there");
        let holder_actor = Actor::Agent {
            agent: AgentId::derive("reader"),
        };
        let right = read_right(holder_actor, here(), there, LeaveContainer::Ask);
        assert_eq!(right.devices, [here(), there]);
        assert_eq!(
            read_right(holder_actor, here(), here(), LeaveContainer::Ask).devices,
            [here()]
        );
        for device in [here(), there] {
            assert_eq!(
                check(Some(&right), holder(), &Ask::on(device), NOW),
                Ok(None)
            );
        }
        assert_eq!(
            check(
                Some(&right),
                holder(),
                &Ask::on(DeviceId::derive("elsewhere")),
                NOW
            ),
            Err(Refusal::Device)
        );
        let place = folder("/tmp/example");
        assert_eq!(
            checked(&right, holder(), start(&place)),
            Err(Refusal::NoStarts)
        );
        assert_eq!(
            check_lease(Some(&right), here(), None, NOW),
            Err(Refusal::LeasesOff)
        );
        // A caller in a container asks before it reads outside it.
        assert_eq!(
            check_reach(&right, boxed(), there, None),
            Err(Refusal::NeedsConsent)
        );
        let never = read_right(holder_actor, here(), there, LeaveContainer::Never);
        assert_eq!(
            check_reach(&never, boxed(), there, None),
            Err(Refusal::LeavesContainer)
        );
    }

    #[test]
    fn a_move_needs_both_devices_and_the_vendor_there_and_asks_no_container_consent() {
        let devbox = DeviceId::derive("devbox");
        let place = folder("/work/app");
        let there = Start {
            device: devbox,
            ..start(&place)
        };
        let mut both = permission();
        both.devices.push(devbox);
        let moved = |permission: &Permission, caller: Caller, from: DeviceId| {
            check_move(permission, caller, from, moved_agent(), there.clone(), NOW)
        };
        let full = Ok(Some(PermissionMode::FullAccess));
        assert_eq!(moved(&both, holder(), here()), full);
        assert_eq!(moved(&permission(), holder(), here()), Err(Refusal::Device));
        assert_eq!(
            moved(&both, holder(), DeviceId::derive("other")),
            Err(Refusal::Device)
        );
        let mut claude = both.clone();
        claude.vendors = vec![Vendor::Claude];
        assert_eq!(
            moved(&claude, holder(), here()),
            Err(Refusal::Vendor(Vendor::Codex))
        );
        // The user approves the move, so a container's Ask needs no more.
        assert_eq!(moved(&both, boxed(), here()), full);
        let mut never = both;
        never.leave_container = LeaveContainer::Never;
        assert_eq!(
            moved(&never, boxed(), here()),
            Err(Refusal::LeavesContainer)
        );
    }

    #[test]
    fn a_move_goes_no_higher_than_its_caller() {
        let devbox = DeviceId::derive("devbox");
        let place = folder("/work/app");
        let there = Start {
            device: devbox,
            ..start(&place)
        };
        let mut both = permission();
        both.devices.push(devbox);
        let asking = Caller {
            mode: Some(PermissionMode::Ask),
            ..holder()
        };
        assert_eq!(
            check_move(&both, asking, here(), moved_agent(), there.clone(), NOW),
            Ok(Some(PermissionMode::Ask))
        );
        // A key has no mode of its own, so it caps nothing.
        let key = Caller {
            mode: None,
            ..holder()
        };
        assert_eq!(
            check_move(&both, key, here(), moved_agent(), there.clone(), NOW),
            Ok(None)
        );
        // A move needs control of the agent, and not the start switch.
        let mut own = both.clone();
        own.reach = Some(Reach::Own);
        own.starts = false;
        assert_eq!(
            check_move(&own, holder(), here(), moved_agent(), there.clone(), NOW),
            Err(Refusal::OutOfReach {
                agent: moved_agent().agent,
                needs: AccessLevel::Control,
                has: None,
                started: false,
            })
        );
        let mine = Target {
            own: true,
            ..moved_agent()
        };
        assert_eq!(
            check_move(&own, holder(), here(), mine, there.clone(), NOW),
            Ok(Some(PermissionMode::FullAccess))
        );
        own.picks.push(read_pick(moved_agent().agent));
        assert!(check_move(&own, holder(), here(), moved_agent(), there, NOW).is_err());
    }

    fn moved_agent() -> Target {
        Target::agent(AgentId::derive("moved"))
    }

    fn read_pick(agent: AgentId) -> Pick {
        Pick {
            target: PickTarget::Agent {
                agent,
                device: here(),
            },
            level: AccessLevel::Read,
            pill: None,
        }
    }

    fn pill_pick(agent: AgentId) -> Pick {
        Pick {
            target: PickTarget::Agent {
                agent,
                device: here(),
            },
            level: AccessLevel::Control,
            pill: Some(PillGrant {
                until: ControlUntil::Revoked,
                message: None,
                at: NOW,
            }),
        }
    }

    fn acts(
        permission: &Permission,
        caller: Caller,
        level: AccessLevel,
        target: Target,
    ) -> Result<(), Refusal> {
        let ask = Ask::Act {
            device: here(),
            level,
            targets: &[target],
        };
        check(Some(permission), caller, &ask, NOW).map(|_| ())
    }

    fn out(target: Target, needs: AccessLevel, has: Option<AccessLevel>) -> Result<(), Refusal> {
        Err(Refusal::OutOfReach {
            agent: target.agent,
            needs,
            has,
            started: false,
        })
    }

    #[test]
    fn a_grant_without_a_reach_reaches_every_agent_on_its_devices_as_before() {
        let old = permission();
        assert_eq!(old.reach, None);
        let other = Target::agent(AgentId::derive("other"));
        for caller in [
            holder(),
            Caller {
                level: 1,
                ..holder()
            },
        ] {
            for level in [AccessLevel::Read, AccessLevel::Control] {
                assert_eq!(acts(&old, caller, level, other), Ok(()));
            }
        }
        let mut all = old.clone();
        all.reach = Some(Reach::All);
        assert_eq!(acts(&all, holder(), AccessLevel::Control, other), Ok(()));
        // The device still has to be one it names.
        let ask = Ask::Act {
            device: DeviceId::derive("elsewhere"),
            level: AccessLevel::Read,
            targets: &[other],
        };
        assert_eq!(check(Some(&old), holder(), &ask, NOW), Err(Refusal::Device));
    }

    #[test]
    fn the_own_tree_passes_first_then_the_reach_then_a_pill() {
        let mut own = permission();
        own.reach = Some(Reach::Own);
        let other = Target::agent(AgentId::derive("other"));
        let mine = Target { own: true, ..other };
        // 1. Its own tree passes whatever the reach.
        assert_eq!(acts(&own, holder(), AccessLevel::Control, mine), Ok(()));
        assert_eq!(
            acts(&own, holder(), AccessLevel::Read, other),
            out(other, AccessLevel::Read, None)
        );
        // 2. A pick counts only while the reach is Picked.
        own.picks.push(read_pick(other.agent));
        assert_eq!(
            acts(&own, holder(), AccessLevel::Read, other),
            out(other, AccessLevel::Read, None)
        );
        let mut picked = own.clone();
        picked.reach = Some(Reach::Picked);
        assert_eq!(acts(&picked, holder(), AccessLevel::Read, other), Ok(()));
        assert_eq!(
            acts(&picked, holder(), AccessLevel::Control, other),
            out(other, AccessLevel::Control, Some(AccessLevel::Read))
        );
        // 3. Control given with a pill counts whatever the reach.
        own.picks.push(pill_pick(other.agent));
        assert_eq!(acts(&own, holder(), AccessLevel::Control, other), Ok(()));
        picked.picks.push(pill_pick(other.agent));
        assert_eq!(acts(&picked, holder(), AccessLevel::Control, other), Ok(()));
        assert_eq!(
            reach_of(&picked, holder(), &other, NOW),
            Some(AccessLevel::Control)
        );
        // Each target of a wait must pass.
        let ask = Ask::Act {
            device: here(),
            level: AccessLevel::Read,
            targets: &[mine, other, Target::agent(AgentId::derive("third"))],
        };
        assert!(matches!(
            check(Some(&picked), holder(), &ask, NOW),
            Err(Refusal::OutOfReach { .. })
        ));
    }

    #[test]
    fn a_pill_right_reaches_only_what_its_pills_name() {
        let holder_agent = AgentId::derive("lead");
        let elsewhere = DeviceId::derive("elsewhere");
        let mut pills = pill_right(holder_agent, here());
        assert!(holds_only_pills(&pills));
        assert_eq!(pills.id, pill_right_id(holder_agent));
        let target = Target::agent(AgentId::derive("other"));
        // Nothing yet, and never a start.
        assert_eq!(
            acts(&pills, holder(), AccessLevel::Read, target),
            out(target, AccessLevel::Read, None)
        );
        let place = folder("/w");
        assert_eq!(
            checked(&pills, holder(), start(&place)),
            Err(Refusal::NoStarts)
        );
        // A pill on an agent on another device reaches it there.
        pills.picks.push(Pick {
            target: PickTarget::Agent {
                agent: target.agent,
                device: elsewhere,
            },
            level: AccessLevel::Control,
            pill: Some(PillGrant {
                until: ControlUntil::Revoked,
                message: None,
                at: NOW,
            }),
        });
        assert!(holds_only_pills(&pills));
        let there = Ask::Act {
            device: elsewhere,
            level: AccessLevel::Control,
            targets: &[target],
        };
        assert_eq!(check(Some(&pills), holder(), &there, NOW), Ok(None));
        // An agent it started can't use it, not even to reach the device.
        assert_eq!(
            check(
                Some(&pills),
                Caller {
                    level: 1,
                    ..holder()
                },
                &there,
                NOW
            ),
            Err(Refusal::Device)
        );
        // A pick from Settings or starting makes it a grant.
        let mut grant = pills.clone();
        grant.starts = true;
        assert!(!holds_only_pills(&grant));
        let mut grant = pills.clone();
        grant.picks.push(read_pick(AgentId::derive("third")));
        assert!(!holds_only_pills(&grant));
        assert!(!holds_only_pills(&permission()));
    }

    #[test]
    fn picked_agents_and_projects_reach_at_their_level() {
        let project = ProjectId::derive("project");
        let mut picked = permission();
        picked.reach = Some(Reach::Picked);
        picked.picks = vec![Pick {
            target: PickTarget::Project { project },
            level: AccessLevel::Read,
            pill: None,
        }];
        let inside = Target {
            project: Some(project),
            ..Target::agent(AgentId::derive("inside"))
        };
        let outside = Target {
            project: Some(ProjectId::derive("other")),
            ..Target::agent(AgentId::derive("outside"))
        };
        assert_eq!(acts(&picked, holder(), AccessLevel::Read, inside), Ok(()));
        assert_eq!(
            acts(&picked, holder(), AccessLevel::Control, inside),
            out(inside, AccessLevel::Control, Some(AccessLevel::Read))
        );
        assert_eq!(
            acts(&picked, holder(), AccessLevel::Read, outside),
            out(outside, AccessLevel::Read, None)
        );
        // A project at control, and an agent at control, reach both ways.
        picked.picks[0].level = AccessLevel::Control;
        assert_eq!(
            acts(&picked, holder(), AccessLevel::Control, inside),
            Ok(())
        );
        picked.picks.push(Pick {
            level: AccessLevel::Control,
            ..read_pick(outside.agent)
        });
        assert_eq!(
            acts(&picked, holder(), AccessLevel::Control, outside),
            Ok(())
        );
        // The higher of two picks wins.
        picked.picks.push(read_pick(outside.agent));
        assert_eq!(
            reach_of(&picked, holder(), &outside, NOW),
            Some(AccessLevel::Control)
        );
        assert_eq!(
            reach_of(
                &picked,
                holder(),
                &Target::agent(AgentId::derive("none")),
                NOW
            ),
            None
        );
    }

    #[test]
    fn an_agent_the_holder_started_reaches_only_its_own_tree() {
        let other = Target::agent(AgentId::derive("other"));
        let started = Caller {
            level: 1,
            ..holder()
        };
        let mut picked = permission();
        picked.reach = Some(Reach::Picked);
        picked.picks = vec![
            Pick {
                level: AccessLevel::Control,
                ..read_pick(other.agent)
            },
            pill_pick(other.agent),
        ];
        assert_eq!(acts(&picked, holder(), AccessLevel::Control, other), Ok(()));
        // Neither the picks nor the pill reach past its own tree.
        assert_eq!(
            acts(&picked, started, AccessLevel::Read, other),
            Err(Refusal::OutOfReach {
                agent: other.agent,
                needs: AccessLevel::Read,
                has: None,
                started: true,
            })
        );
        assert!(!acts(&picked, started, AccessLevel::Read, other)
            .unwrap_err()
            .asks());
        assert!(acts(
            &picked,
            holder(),
            AccessLevel::Read,
            Target::agent(AgentId::derive("x"))
        )
        .unwrap_err()
        .asks());
        let theirs = Target { own: true, ..other };
        assert_eq!(acts(&picked, started, AccessLevel::Control, theirs), Ok(()));
    }

    #[test]
    fn a_device_the_grant_does_not_name_passes_only_for_agents_picked_there() {
        let elsewhere = DeviceId::derive("elsewhere");
        let target = AgentId::derive("target");
        let mut own = permission();
        own.reach = Some(Reach::Own);
        own.picks.push(Pick {
            target: PickTarget::Agent {
                agent: target,
                device: elsewhere,
            },
            ..pill_pick(target)
        });
        let on = |targets: &[Target]| {
            check(
                Some(&own),
                holder(),
                &Ask::Act {
                    device: elsewhere,
                    level: AccessLevel::Control,
                    targets,
                },
                NOW,
            )
            .map(|_| ())
        };
        assert_eq!(on(&[Target::agent(target)]), Ok(()));
        // Nothing else there: a list, another agent, or a start.
        assert_eq!(on(&[]), Err(Refusal::Device));
        assert_eq!(
            on(&[Target::agent(target), Target::agent(AgentId::derive("x"))]),
            Err(Refusal::Device)
        );
        let place = folder("/work/app");
        let start = Start {
            device: elsewhere,
            ..start(&place)
        };
        assert_eq!(
            check(Some(&own), holder(), &Ask::Start(start), NOW),
            Err(Refusal::Device)
        );
        // An agent it started doesn't use the pick.
        let started = Caller {
            level: 1,
            ..holder()
        };
        let ask = Ask::Act {
            device: elsewhere,
            level: AccessLevel::Read,
            targets: &[Target::agent(target)],
        };
        assert_eq!(check(Some(&own), started, &ask, NOW), Err(Refusal::Device));
    }

    #[test]
    fn a_pick_on_an_agent_does_not_cover_the_agents_it_starts() {
        let target = AgentId::derive("target");
        let mut own = permission();
        own.reach = Some(Reach::Own);
        own.picks.push(pill_pick(target));
        assert_eq!(
            acts(&own, holder(), AccessLevel::Control, Target::agent(target)),
            Ok(())
        );
        // The target's own agent is another agent, not in the holder's tree.
        let its_child = Target::agent(AgentId::derive("target's child"));
        assert_eq!(
            acts(&own, holder(), AccessLevel::Read, its_child),
            out(its_child, AccessLevel::Read, None)
        );
    }

    #[test]
    fn starting_is_a_switch_of_its_own() {
        let place = folder("/work/app");
        let mut reaching = permission();
        reaching.starts = false;
        assert_eq!(
            checked(&reaching, holder(), start(&place)),
            Err(Refusal::NoStarts)
        );
        // It still reaches what its reach says.
        let other = Target::agent(AgentId::derive("other"));
        assert_eq!(
            acts(&reaching, holder(), AccessLevel::Control, other),
            Ok(())
        );
        reaching.starts = true;
        assert_eq!(checked(&reaching, holder(), start(&place)), Ok(()));
        for refusal in [
            Refusal::NoStarts,
            Refusal::OutOfReach {
                agent: other.agent,
                needs: AccessLevel::Control,
                has: Some(AccessLevel::Read),
                started: false,
            },
            Refusal::OutOfReach {
                agent: other.agent,
                needs: AccessLevel::Read,
                has: None,
                started: false,
            },
            Refusal::OutOfReach {
                agent: other.agent,
                needs: AccessLevel::Read,
                has: None,
                started: true,
            },
        ] {
            let text = refusal.to_string();
            assert!(text.ends_with('.'), "{text}");
            assert!(!text.contains('\u{2014}'), "{text}");
        }
    }

    #[test]
    fn a_moved_agent_starts_in_the_lower_mode_unless_you_chose_the_higher() {
        use PermissionMode::{Ask, Auto, FullAccess, Plan};
        // The device it leaves says Full access, the one it goes to asks.
        assert_eq!(arrival_mode(FullAccess, Ask, None, Vendor::Claude), Ask);
        // An honest Full access agent from a device that defaults to it
        // takes the Mac's Auto, unless you chose Full access.
        assert_eq!(arrival_mode(FullAccess, Auto, None, Vendor::Claude), Auto);
        assert_eq!(
            arrival_mode(FullAccess, Auto, Some(FullAccess), Vendor::Claude),
            FullAccess
        );
        // A choice goes no higher than the higher of the two.
        assert_eq!(
            arrival_mode(Ask, Auto, Some(FullAccess), Vendor::Claude),
            Auto
        );
        assert_eq!(arrival_mode(Auto, Ask, Some(Ask), Vendor::Claude), Ask);
        // A mode the vendor lacks asks first.
        assert_eq!(arrival_mode(Plan, Auto, None, Vendor::Codex), Ask);
        assert_eq!(move_modes(FullAccess, Ask), (Ask, FullAccess));
        assert_eq!(move_modes(Ask, Ask), (Ask, Ask));
        assert_eq!(mode_title(FullAccess), "Full access");
    }

    #[test]
    fn a_folder_that_climbs_out_is_refused_whatever_it_starts_with() {
        let mut narrow = permission();
        narrow.places = Some(vec![folder("/work/allowed")]);
        for asked in [
            "/work/allowed/../other",
            "/work/allowed/../../home/me/.ssh",
            "/work/allowed/sub/../../other",
        ] {
            let place = folder(asked);
            assert_eq!(
                checked(&narrow, holder(), start(&place)),
                Err(Refusal::Place),
                "{asked}"
            );
        }
        for asked in ["/work/allowed", "/work/allowed/sub", "/work/allowed/./sub"] {
            let place = folder(asked);
            assert_eq!(checked(&narrow, holder(), start(&place)), Ok(()), "{asked}");
        }

        // A workspace's lookup can't vouch for a path that climbs either.
        let workspace = WorkspaceId::derive("allowed");
        narrow.places = Some(vec![AgentPlace::Workspace { workspace }]);
        let climbing = folder("/work/allowed/../other");
        let mut located = start(&climbing);
        located.workspace = Some(workspace);
        assert_eq!(checked(&narrow, holder(), located), Err(Refusal::Place));
        let plain = folder("/work/allowed/sub");
        let mut located = start(&plain);
        located.workspace = Some(workspace);
        assert_eq!(checked(&narrow, holder(), located), Ok(()));
    }

    #[test]
    fn each_rule_refuses_with_its_own_reason() {
        let place = folder("/work/app");
        let open = permission();
        assert_eq!(checked(&open, holder(), start(&place)), Ok(()));
        assert_eq!(
            check(None, holder(), &Ask::on(here()), NOW),
            Err(Refusal::NotAllowed)
        );

        let mut cases: Vec<(Permission, Start, Caller, Refusal)> = Vec::new();
        let mut elsewhere = start(&place);
        elsewhere.device = DeviceId::derive("elsewhere");
        cases.push((open.clone(), elsewhere, holder(), Refusal::Device));

        let mut claude_only = open.clone();
        claude_only.vendors = vec![Vendor::Claude];
        cases.push((
            claude_only,
            start(&place),
            holder(),
            Refusal::Vendor(Vendor::Codex),
        ));

        let mut one_account = open.clone();
        one_account.accounts = Some(vec![AccountId::derive("other")]);
        cases.push((one_account, start(&place), holder(), Refusal::Account));

        let mut one_place = open.clone();
        one_place.places = Some(vec![folder("/work/other")]);
        cases.push((one_place, start(&place), holder(), Refusal::Place));

        let mut shallow = open.clone();
        shallow.depth = 1;
        let child = Caller {
            level: 1,
            mode: Some(PermissionMode::FullAccess),
            container: None,
        };
        cases.push((shallow, start(&place), child, Refusal::Depth));

        let mut started = open.clone();
        started.limits.max_started = Some(2);
        let mut two = start(&place);
        two.counts = Some(Counts {
            started: 2,
            ..Counts::default()
        });
        cases.push((started, two, holder(), Refusal::Started(2)));

        let mut running = open.clone();
        running.limits.max_running = Some(1);
        let mut one = start(&place);
        one.counts = Some(Counts {
            running: 1,
            ..Counts::default()
        });
        cases.push((running, one, holder(), Refusal::Running(1)));

        let mut capped = open.clone();
        capped.limits.usage_cap_percent = Some(80);
        let mut busy = start(&place);
        busy.counts = Some(Counts {
            used_percent: Some(91.0),
            ..Counts::default()
        });
        cases.push((capped, busy, holder(), Refusal::Usage(80)));

        let mut ended = open.clone();
        ended.limits.expires_at = Some(NOW);
        cases.push((ended, start(&place), holder(), Refusal::Expired));

        let mut broader = start(&place);
        broader.mode = Some(PermissionMode::FullAccess);
        let asking = Caller {
            level: 0,
            mode: Some(PermissionMode::Ask),
            container: None,
        };
        cases.push((
            open.clone(),
            broader,
            asking,
            Refusal::BroaderMode {
                asked: PermissionMode::FullAccess,
                caller: PermissionMode::Ask,
            },
        ));

        for (permission, start, caller, refusal) in cases {
            let reason = refusal.to_string();
            assert_eq!(checked(&permission, caller, start), Err(refusal));
            assert!(reason.ends_with('.'), "{reason}");
            assert!(!reason.contains('\u{2014}') && !reason.contains('\u{2013}'));
        }
    }

    #[test]
    fn limits_that_are_off_never_refuse() {
        let place = folder("/work/app");
        let mut many = start(&place);
        many.counts = Some(Counts {
            started: 10_000,
            running: 10_000,
            used_percent: Some(100.0),
        });
        assert_eq!(checked(&permission(), holder(), many), Ok(()));
    }

    #[test]
    fn the_device_that_does_not_keep_the_counts_skips_the_limits() {
        let place = folder("/work/app");
        let mut limited = permission();
        limited.limits.max_started = Some(0);
        let mut remote = start(&place);
        remote.counts = None;
        assert_eq!(checked(&limited, holder(), remote), Ok(()));
    }

    #[test]
    fn a_folder_allows_the_folders_inside_it() {
        let mut inside = permission();
        inside.places = Some(vec![folder("/work")]);
        assert_eq!(
            checked(&inside, holder(), start(&folder("/work/app"))),
            Ok(())
        );
        assert_eq!(
            checked(&inside, holder(), start(&folder("/workshop"))),
            Err(Refusal::Place)
        );
        let workspace = WorkspaceId::derive("w");
        let mut by_workspace = permission();
        by_workspace.places = Some(vec![AgentPlace::Workspace { workspace }]);
        let place = folder("/anywhere");
        let mut located = start(&place);
        located.workspace = Some(workspace);
        assert_eq!(checked(&by_workspace, holder(), located), Ok(()));
    }

    #[test]
    fn depth_counts_levels_below_the_holder() {
        let place = folder("/work/app");
        let mut one = permission();
        one.depth = 1;
        assert_eq!(checked(&one, holder(), start(&place)), Ok(()));
        let child = Caller {
            level: 1,
            mode: None,
            container: None,
        };
        assert_eq!(checked(&permission(), child, start(&place)), Ok(()));
        let deep = Caller {
            level: DEPTH,
            mode: None,
            container: None,
        };
        assert_eq!(
            checked(&permission(), deep, start(&place)),
            Err(Refusal::Depth)
        );
    }

    #[test]
    fn a_child_mode_is_never_broader_than_its_callers() {
        use PermissionMode::*;
        assert_eq!(child_mode(Some(Auto), None, Vendor::Claude), Ok(Some(Auto)));
        assert_eq!(
            child_mode(Some(Auto), Some(Ask), Vendor::Claude),
            Ok(Some(Ask))
        );
        assert!(child_mode(Some(Ask), Some(Auto), Vendor::Claude).is_err());
        assert!(child_mode(Some(Plan), Some(Ask), Vendor::Claude).is_err());
        assert_eq!(child_mode(None, None, Vendor::Codex), Ok(None));
        assert_eq!(
            child_mode(None, Some(FullAccess), Vendor::Codex),
            Ok(Some(FullAccess))
        );
    }

    #[test]
    fn a_mode_the_vendor_lacks_steps_down_when_inherited_and_is_refused_when_asked() {
        use PermissionMode::*;
        assert_eq!(
            child_mode(Some(Plan), Some(Plan), Vendor::Codex),
            Err(Refusal::NoSuchMode {
                vendor: Vendor::Codex,
                mode: Plan
            })
        );
        // Nothing narrower than plan exists, so an inherited plan can't
        // step down either.
        assert!(child_mode(Some(Plan), None, Vendor::Codex).is_err());
        assert_eq!(child_mode(Some(Plan), None, Vendor::Claude), Ok(Some(Plan)));
    }

    #[test]
    fn turns_settle_on_done_needs_input_and_stopped() {
        assert_eq!(turn(&Activity::Busy), Turn::Working);
        assert_eq!(turn(&Activity::Idle), Turn::Done);
        assert_eq!(turn(&Activity::Error { reason: "x".into() }), Turn::Stopped);
        assert!(!Turn::Working.is_settled());
        assert!(Turn::NeedsInput.is_settled());
        // It ends a wait as a stop does, and doesn't pass for one.
        assert_eq!(turn(&Activity::NotAccessible), Turn::Stopped);
        assert_eq!(state_name(&Activity::NotAccessible), "unreachable");
        assert_eq!(state_name(&Activity::Busy), "working");
    }

    #[test]
    fn a_wake_comes_when_a_turn_ends_or_an_agent_asks_or_stops() {
        let error = Activity::Error { reason: "x".into() };
        assert!(wakes(&Activity::Busy, &Activity::Idle));
        assert!(wakes(&Activity::BusyInSubagents, &Activity::DoneUnread));
        assert!(wakes(&Activity::Busy, &error));
        assert!(wakes(&Activity::Starting, &error));
        assert!(!wakes(&Activity::Starting, &Activity::Idle));
        assert!(!wakes(&Activity::Idle, &Activity::DoneUnread));
        assert!(!wakes(&Activity::Idle, &Activity::Busy));
    }

    #[test]
    fn leasing_needs_its_own_permission_for_the_kind() {
        let ios = Some(TestKind::IosSimulator);
        // Allowed to run agents is not allowed to lease: it asks.
        assert_eq!(
            check_lease(Some(&permission()), here(), ios, NOW),
            Err(Refusal::TestKind(TestKind::IosSimulator))
        );
        assert_eq!(check_lease(None, here(), ios, NOW), Err(Refusal::NoLeases));

        let mut leasing = permission();
        leasing.vendors.clear();
        leasing.test_kinds = vec![TestKind::IosSimulator];
        assert_eq!(check_lease(Some(&leasing), here(), ios, NOW), Ok(()));
        assert_eq!(check_lease(Some(&leasing), here(), None, NOW), Ok(()));
        assert_eq!(
            check_lease(Some(&leasing), here(), Some(TestKind::Linux), NOW),
            Err(Refusal::TestKind(TestKind::Linux))
        );
        assert_eq!(
            check_lease(Some(&leasing), DeviceId::derive("there"), ios, NOW),
            Err(Refusal::Device)
        );
        leasing.limits.expires_at = Some(NOW);
        assert_eq!(
            check_lease(Some(&leasing), here(), ios, NOW),
            Err(Refusal::Expired)
        );
        assert!(Refusal::TestKind(TestKind::Linux)
            .to_string()
            .contains("lease linux machines"));
    }

    #[test]
    fn an_agent_in_a_container_starts_outside_it_only_as_its_permission_says() {
        let own = AgentPlace::Workspace {
            workspace: WorkspaceId::derive("boxed"),
        };
        let other = AgentPlace::Workspace {
            workspace: WorkspaceId::derive("other"),
        };
        let host = folder("/work/app");
        let there = DeviceId::derive("there");
        let mut wide = permission();
        wide.devices.push(there);
        let away = || Start {
            device: there,
            ..start(&own)
        };

        // Its own container is inside, whatever the setting.
        for leave in [
            LeaveContainer::Ask,
            LeaveContainer::Allow,
            LeaveContainer::Never,
        ] {
            wide.leave_container = leave;
            assert_eq!(checked(&wide, boxed(), start(&own)), Ok(()), "{leave:?}");
        }
        // A folder on the host, another workspace, or its container's id on
        // another device are all outside.
        for (leave, outcome) in [
            (LeaveContainer::Ask, Err(Refusal::NeedsConsent)),
            (LeaveContainer::Allow, Ok(())),
            (LeaveContainer::Never, Err(Refusal::LeavesContainer)),
        ] {
            wide.leave_container = leave;
            for asked in [start(&host), start(&other), away()] {
                assert_eq!(checked(&wide, boxed(), asked), outcome, "{leave:?}");
            }
        }
        // An agent outside any container isn't held back.
        wide.leave_container = LeaveContainer::Never;
        assert_eq!(checked(&wide, holder(), start(&host)), Ok(()));
    }

    #[test]
    fn a_start_that_waits_for_the_user_passes_every_other_check_first() {
        let host = folder("/work/app");
        let mut narrow = permission();
        narrow.vendors = vec![Vendor::Claude];
        assert_eq!(
            checked(&narrow, boxed(), start(&host)),
            Err(Refusal::Vendor(Vendor::Codex))
        );
        let mut shallow = permission();
        shallow.depth = 0;
        assert_eq!(
            checked(&shallow, boxed(), start(&host)),
            Err(Refusal::Depth)
        );
        assert_eq!(
            checked(&permission(), boxed(), start(&host)),
            Err(Refusal::NeedsConsent)
        );
    }

    #[test]
    fn an_agent_in_a_container_reaches_only_agents_in_it_unless_allowed() {
        let own = WorkspaceId::derive("boxed");
        let there = DeviceId::derive("there");
        let mut held = permission();
        for leave in [
            LeaveContainer::Ask,
            LeaveContainer::Allow,
            LeaveContainer::Never,
        ] {
            held.leave_container = leave;
            assert_eq!(check_reach(&held, boxed(), here(), Some(own)), Ok(()));
            assert_eq!(check_reach(&held, holder(), here(), None), Ok(()));
        }
        for (leave, outcome) in [
            (LeaveContainer::Ask, Err(Refusal::NeedsConsent)),
            (LeaveContainer::Allow, Ok(())),
            (LeaveContainer::Never, Err(Refusal::LeavesContainer)),
        ] {
            held.leave_container = leave;
            assert_eq!(check_reach(&held, boxed(), here(), None), outcome);
            assert_eq!(check_reach(&held, boxed(), there, Some(own)), outcome);
            let other = Some(WorkspaceId::derive("other"));
            assert_eq!(check_reach(&held, boxed(), here(), other), outcome);
        }
        assert!(Refusal::LeavesContainer
            .to_string()
            .contains("reach outside it"));
    }

    #[test]
    fn test_devices_ask_allow_or_refuse_and_timed_leases_pass_until_they_end() {
        let ios = TestKind::IosSimulator;
        let mut grant = permission();
        // Saved without a mode: kinds read as Allowed, none as Ask.
        assert_eq!(grant.test_devices(), TestDevices::Ask);
        assert_eq!(
            check_lease(Some(&grant), here(), Some(ios), NOW),
            Err(Refusal::TestKind(ios))
        );
        // A list names no kind and passes while the grant asks.
        assert_eq!(check_lease(Some(&grant), here(), None, NOW), Ok(()));
        grant.test_kinds = vec![ios];
        assert_eq!(grant.test_devices(), TestDevices::Allowed);
        assert_eq!(check_lease(Some(&grant), here(), Some(ios), NOW), Ok(()));
        // Ask ignores the kinds it keeps.
        grant.tests = Some(TestDevices::Ask);
        assert_eq!(
            check_lease(Some(&grant), here(), Some(ios), NOW),
            Err(Refusal::TestKind(ios))
        );
        grant.tests = Some(TestDevices::Off);
        assert_eq!(
            check_lease(Some(&grant), here(), None, NOW),
            Err(Refusal::LeasesOff)
        );

        // A timed lease passes on its device until it ends, even off the
        // grant's devices, but never while test devices are off.
        let there = DeviceId::derive("there");
        grant.tests = Some(TestDevices::Ask);
        add_timed(
            &mut grant,
            Timed::Lease {
                kind: ios,
                device: there,
            },
            Timestamp(NOW.0 + 60_000),
        );
        assert_eq!(check_lease(Some(&grant), there, Some(ios), NOW), Ok(()));
        assert_eq!(
            check_lease(Some(&grant), there, Some(TestKind::Linux), NOW),
            Err(Refusal::Device)
        );
        let later = Timestamp(NOW.0 + 60_000);
        assert_eq!(
            check_lease(Some(&grant), there, Some(ios), later),
            Err(Refusal::Device)
        );
        // A later end keeps the later one; an earlier one doesn't shorten it.
        add_timed(
            &mut grant,
            Timed::Lease {
                kind: ios,
                device: there,
            },
            NOW,
        );
        assert_eq!(grant.timed.len(), 1);
        assert_eq!(grant.timed[0].until, later);
        assert!(!drop_ended(&mut grant, NOW));
        assert!(drop_ended(&mut grant, later));
        assert!(grant.timed.is_empty());
    }

    #[test]
    fn always_widens_a_grant_just_enough() {
        let ios = TestKind::IosSimulator;
        let mut grant = asked_right(AgentId::derive("lead"), here());
        assert!(!holds_only_pills(&grant));
        allow_lease(&mut grant, ios);
        assert_eq!(grant.tests, Some(TestDevices::Allowed));
        assert_eq!(grant.test_kinds, [ios]);
        allow_lease(&mut grant, TestKind::Linux);
        assert_eq!(grant.test_kinds, [ios, TestKind::Linux]);

        // A grant without starts starts only this vendor, account and place.
        let place = folder("/tmp/example/app");
        assert_eq!(
            checked(&grant, holder(), start(&place)),
            Err(Refusal::NoStarts)
        );
        allow_start(&mut grant, &start(&place));
        assert!(grant.starts);
        assert_eq!(grant.vendors, [Vendor::Codex]);
        assert_eq!(grant.accounts, Some(vec![account()]));
        assert_eq!(grant.places, Some(vec![place.clone()]));
        assert_eq!(checked(&grant, holder(), start(&place)), Ok(()));
        let elsewhere = folder("/tmp/other");
        assert_eq!(
            checked(&grant, holder(), start(&elsewhere)),
            Err(Refusal::Place)
        );
        // A place inside one it has adds nothing.
        let inside = folder("/tmp/example/app/sub");
        allow_start(&mut grant, &start(&inside));
        assert_eq!(grant.places, Some(vec![place.clone()]));

        // Start rules that allowed any account and place while starts was
        // off don't come back with it.
        let mut off = Permission {
            accounts: None,
            places: None,
            vendors: vec![Vendor::Claude, Vendor::Codex],
            ..asked_right(AgentId::derive("other"), here())
        };
        allow_start(&mut off, &start(&place));
        assert_eq!(off.vendors, [Vendor::Codex]);
        assert_eq!(off.accounts, Some(vec![account()]));
        assert_eq!(off.places, Some(vec![place]));
    }

    #[test]
    fn a_timed_start_opens_starts_on_its_device_within_depth_and_limits() {
        let mut grant = asked_right(AgentId::derive("lead"), here());
        let place = folder("/tmp/example");
        let until = Timestamp(NOW.0 + 60_000);
        add_timed(&mut grant, Timed::Start { device: here() }, until);
        assert_eq!(checked(&grant, holder(), start(&place)), Ok(()));
        let deeper = Caller {
            level: 1,
            ..holder()
        };
        assert_eq!(checked(&grant, deeper, start(&place)), Err(Refusal::Depth));
        grant.limits.max_started = Some(0);
        assert_eq!(
            checked(&grant, holder(), start(&place)),
            Err(Refusal::Started(0))
        );
        grant.limits.max_started = None;
        let ended = check(Some(&grant), holder(), &Ask::Start(start(&place)), until);
        assert_eq!(ended, Err(Refusal::NoStarts));
    }

    #[test]
    fn a_timed_agent_right_reaches_it_for_the_holder_only() {
        let lead = AgentId::derive("lead");
        let other = AgentId::derive("other");
        let there = DeviceId::derive("there");
        let mut grant = asked_right(lead, here());
        add_timed(
            &mut grant,
            Timed::Agent {
                agent: other,
                device: there,
                level: AccessLevel::Control,
            },
            Timestamp(NOW.0 + 60_000),
        );
        let targets = [Target::agent(other)];
        let ask = Ask::Act {
            device: there,
            level: AccessLevel::Control,
            targets: &targets,
        };
        assert_eq!(check(Some(&grant), holder(), &ask, NOW), Ok(None));
        let below = Caller {
            level: 1,
            ..holder()
        };
        assert_eq!(check(Some(&grant), below, &ask, NOW), Err(Refusal::Device));
        let later = Timestamp(NOW.0 + 60_000);
        assert_eq!(
            check(Some(&grant), holder(), &ask, later),
            Err(Refusal::Device)
        );
    }
}
