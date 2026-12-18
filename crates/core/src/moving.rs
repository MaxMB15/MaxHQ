// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! An agent that moves to another device: whether that device has room for
//! it, when your standing yes lets one go without asking, where it lands
//! when it names only the device, and what the card and the agent read. For
//! an agent on a device whose word can't be checked, also how often it may
//! ask, how its name shows and the highest mode it starts in.

pub mod making;
pub mod work;

use std::collections::VecDeque;
use std::time::{Duration, Instant};

use maxhq_protocol::agents::{MoveBounds, MoveCheck, MoveRoom, MoveShort};
use maxhq_protocol::attention::show_hidden;
use maxhq_protocol::ids::{AccountId, AgentId, DeviceId, ProjectId, WorkspaceId};
use maxhq_protocol::message::AgentPlace;
use maxhq_protocol::model::{PermissionMode, Vendor, WorkspaceLocation};
use maxhq_protocol::work::MoveWork;
use serde::Deserialize;

use crate::agents::{mode_rank, narrower, runnable};

/// One GB, as memory and these limits count it.
const GB: u64 = 1 << 30;

/// The most places or accounts an answer lists for the agent.
const LISTED: usize = 8;

/// What a device is short of for an agent that moves there, by the limits
/// in `room` itself.
pub fn shorts(room: &MoveRoom) -> Vec<MoveShort> {
    let limits = room.limits;
    let mut short = Vec::new();
    if room.mem_available < u64::from(limits.memory_gb) * GB {
        short.push(MoveShort::Memory);
    }
    if limits.cpu_percent > 0
        && room
            .cpu_percent
            .is_some_and(|busy| busy > limits.cpu_percent)
    {
        short.push(MoveShort::Cpu);
    }
    if room
        .disk_free
        .is_some_and(|free| free < u64::from(limits.disk_gb) * GB)
    {
        short.push(MoveShort::Disk);
    }
    if room.project == Some(false) {
        short.push(MoveShort::Project);
    }
    short
}

/// Whether the device looked at everything and found nothing wrong.
/// `project` says whether the agent is in one. Something it couldn't look
/// at isn't fine, and a limit that's off needs no look.
fn all_fine(room: &MoveRoom, project: bool) -> bool {
    room.short.is_empty()
        && room.cli == Some(true)
        && room.signed_in == Some(true)
        && (room.disk_free.is_some() || room.limits.disk_gb == 0)
        && (room.cpu_percent.is_some() || room.limits.cpu_percent == 0)
        && (!project || room.project == Some(true))
}

/// A move an agent asks for itself, as your standing yes is held to it.
#[derive(Clone, Copy, Debug)]
pub struct Standing<'a> {
    /// What the device it goes to says.
    pub check: &'a MoveCheck,
    /// Whether the agent is in a project.
    pub project: bool,
    /// Whether the agent runs in a container now.
    pub boxed: bool,
    /// The mode the agent runs in.
    pub ran: PermissionMode,
    /// The mode it would start in there.
    pub mode: PermissionMode,
    /// Whether its folder has work that isn't pushed, or none when that
    /// can't be told.
    pub unsaved: Option<bool>,
    /// What the move does with that work, or none when there is none.
    pub work: Option<&'a MoveWork>,
    /// Whether something has to be made there first.
    pub makes: bool,
}

impl Standing<'_> {
    /// Whether the move goes without a card. It never does into or out of a
    /// container, in a higher mode than the agent's, when work in its folder
    /// would stay behind or goes along with something to know first, when
    /// something has to be made there first, or when the check found something
    /// wrong or couldn't look at it.
    pub fn covered(&self) -> bool {
        let Some(room) = &self.check.room else {
            return false;
        };
        !self.makes
            && !self.boxed
            && self.check.container.is_none()
            && mode_rank(self.mode) <= mode_rank(self.ran)
            && match self.work {
                Some(work) => work::is_clean(work),
                None => self.unsaved == Some(false),
            }
            && all_fine(room, self.project)
    }
}

/// Whether a standing yes held to `bounds` covers an agent on another
/// device that goes as `goes` says: from the device it was given for, to the
/// same account and folder, in no higher mode.
pub fn within(bounds: &MoveBounds, goes: &MoveBounds) -> bool {
    bounds.on == goes.on
        && bounds.account == goes.account
        && bounds.workspace == goes.workspace
        && mode_rank(goes.mode) <= mode_rank(bounds.mode)
}

/// The mode an agent whose device says it ran in `ran` starts in where it
/// goes: never above `ran`, nor above what that place starts its own agents
/// in, so a device that claims a high mode gains nothing. None when the
/// place is too old to say its own.
pub fn unproven_mode(ran: PermissionMode, there: &MoveCheck) -> Option<PermissionMode> {
    let mode = narrower(ran, there.mode?);
    Some(runnable(there.vendor, mode))
}

/// The most characters of a name another device gives that a card shows, so
/// the name can't push the rest of the card away.
const NAME_CHARS: usize = 80;

/// The name another device gives an agent, as a card shows it, or a word
/// for one without.
pub fn unproven_title(title: &str) -> String {
    let shown = unproven_name(title);
    if shown.is_empty() {
        return "An agent".to_owned();
    }
    shown
}

/// Text another device gives, as a card shows it: one line, with hidden
/// characters spelled out, cut short when it's long. A card quotes it, so it
/// can't end the quote itself.
pub fn unproven_name(name: &str) -> String {
    let line = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let shown = show_hidden(&line).replace('"', "'");
    if shown.chars().count() <= NAME_CHARS {
        return shown;
    }
    let mut cut: String = shown.chars().take(NAME_CHARS - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('\u{2026}');
    cut
}

/// The time the limits on asking count over.
pub const ASK_SPAN: Duration = Duration::from_secs(10 * 60);
/// How many times one agent may ask in [`ASK_SPAN`].
pub const ASKS_EACH: usize = 3;
/// How many times all agents on one device may ask in [`ASK_SPAN`], since a
/// device can make agents up.
pub const ASKS_TOGETHER: usize = 8;
/// How many asks from one device may wait for you at once.
pub const ASKS_OPEN: usize = 3;

/// When the agents on one device asked to move lately.
#[derive(Debug, Default)]
pub struct Asks(VecDeque<(Instant, AgentId)>);

impl Asks {
    /// Counts an ask of `agent` at `now`, or says how long until it may ask
    /// again. One that's refused doesn't count.
    pub fn take(&mut self, agent: AgentId, now: Instant) -> Result<(), Duration> {
        let ends = |at: Instant| (at + ASK_SPAN).saturating_duration_since(now);
        self.0.retain(|(at, _)| !ends(*at).is_zero());
        // How long until the ask that has to end first ends, if `most` went.
        let full = |most: usize, asks: Vec<Instant>| {
            let first = asks.len().checked_sub(most)?;
            asks.get(first).map(|at| ends(*at))
        };
        let all = self.0.iter().map(|(at, _)| *at).collect();
        let own = self.0.iter().filter(|(_, by)| *by == agent);
        let own = own.map(|(at, _)| *at).collect();
        match full(ASKS_EACH, own).max(full(ASKS_TOGETHER, all)) {
            Some(wait) => Err(wait),
            None => {
                self.0.push_back((now, agent));
                Ok(())
            }
        }
    }
}

/// What a card says of a move another device asks for, before anything else:
/// that the summary is that device's word, and what it could do with it.
/// `mode` is the mode's name in a sentence.
pub fn unproven_words(from: &str, to: &str, mode: &str, comes_home: bool) -> String {
    let home = if comes_home {
        format!(
            " {to} runs MaxHQ for all your devices, so that reaches your files and sign-ins there."
        )
    } else {
        String::new()
    };
    format!(
        "{from} asks for this, and the agent's name, its mode and the summary the new agent starts \
         from are its word, which MaxHQ can't check. If somebody broke into {from}, that summary \
         can tell the new agent to do anything it may do on {to} in {mode}, and it starts by \
         itself.{home}"
    )
}

/// Why a move you let go no longer may, now that the device was asked
/// again right before it, or none when it's as `approved` was.
pub fn changed_since(approved: &MoveCheck, now: &MoveCheck, to: &str) -> Option<String> {
    if approved.container != now.container {
        return Some(format!(
            "The folder on {to} is in another container than the user saw."
        ));
    }
    let Some(room) = &now.room else {
        return None;
    };
    let seen = approved.room.as_ref().map(|room| room.short.as_slice());
    let mut new = room
        .short
        .iter()
        .filter(|short| !seen.unwrap_or_default().contains(short));
    let first = new.next()?;
    Some(short_words(*first, room, to))
}

/// A number of bytes of memory or disk, such as `1.5 GB`.
fn gb(bytes: u64) -> String {
    let value = bytes as f64 / GB as f64;
    if value < 10.0 {
        format!("{value:.1} GB")
    } else {
        format!("{value:.0} GB")
    }
}

/// What a device is short of, as a sentence.
pub fn short_words(short: MoveShort, room: &MoveRoom, to: &str) -> String {
    let limits = room.limits;
    match short {
        MoveShort::Memory => format!(
            "{to} has {} of memory free, under the {} GB it wants left.",
            gb(room.mem_available),
            limits.memory_gb
        ),
        MoveShort::Cpu => format!(
            "{to}'s CPUs are {}% busy, over the {}% it allows.",
            room.cpu_percent.unwrap_or_default(),
            limits.cpu_percent
        ),
        MoveShort::Disk => format!(
            "{to} has {} of disk free there, under the {} GB it wants left.",
            gb(room.disk_free.unwrap_or_default()),
            limits.disk_gb
        ),
        MoveShort::Project => format!("The agent's project isn't in that folder on {to}."),
    }
}

/// What a device says it has for the agent, as a card's facts. `project`
/// says whether the agent is in one.
pub fn room_facts(room: Option<&MoveRoom>, vendor: &str) -> Vec<(&'static str, String)> {
    const NOT: &str = "Not checked";
    let Some(room) = room else {
        return vec![(
            "Room there",
            format!("{NOT}. MaxHQ is older there and can't say."),
        )];
    };
    let cpu = match room.cpu_percent {
        Some(busy) => format!("{} CPUs, {busy}% busy", room.cpu_count),
        None => format!("{} CPUs, load not checked", room.cpu_count),
    };
    let cli = match (room.cli, room.signed_in) {
        (Some(true), Some(true)) => format!("{vendor}, signed in"),
        (Some(true), _) => format!("{vendor}, sign-in not checked"),
        _ => NOT.to_owned(),
    };
    let mut facts = vec![
        (
            "Memory",
            format!("{} free of {}", gb(room.mem_available), gb(room.mem_total)),
        ),
        ("CPU", cpu),
        (
            "Disk",
            room.disk_free
                .map_or_else(|| NOT.to_owned(), |free| format!("{} free", gb(free))),
        ),
        (
            "System",
            format!("{}, {}", system(&room.os), cpu_type(&room.arch)),
        ),
        ("CLI", cli),
    ];
    match room.project {
        Some(true) => facts.push(("Project", "There".to_owned())),
        Some(false) => facts.push(("Project", "Not in that folder".to_owned())),
        None => {}
    }
    facts
}

/// A system by the name people know, from Rust's name for it.
fn system(os: &str) -> &str {
    match os {
        "macos" => "macOS",
        "linux" => "Linux",
        "windows" => "Windows",
        other => other,
    }
}

/// A CPU type by the name people know, from Rust's name for it.
fn cpu_type(arch: &str) -> &str {
    match arch {
        "aarch64" => "Arm",
        "x86_64" => "x86-64",
        other => other,
    }
}

/// What a device offers an agent that moves there, read from the answer
/// `list_targets` gives for it.
#[derive(Debug, Default, Deserialize)]
pub struct Offers {
    #[serde(default)]
    accounts: Vec<OfferedAccount>,
    #[serde(default)]
    projects: Vec<OfferedProject>,
    #[serde(default)]
    other_workspaces: Vec<OfferedPlace>,
}

#[derive(Debug, Deserialize)]
struct OfferedAccount {
    account: AccountId,
    vendor: Vendor,
    label: String,
    /// A local model, which runs only when someone picks it.
    #[serde(default)]
    local: bool,
}

#[derive(Debug, Deserialize)]
struct OfferedProject {
    project: ProjectId,
    name: String,
    #[serde(default)]
    workspaces: Vec<OfferedPlace>,
}

#[derive(Debug, Deserialize)]
struct OfferedPlace {
    workspace: WorkspaceId,
    location: WorkspaceLocation,
    /// Whether it's a worktree made for an agent there.
    #[serde(default)]
    made_for_agent: bool,
}

/// What an agent that names only a device keeps where it can: its vendor
/// and its account's name, and its project.
#[derive(Clone, Debug)]
pub struct Keeps {
    /// Its vendor.
    pub vendor: Vendor,
    /// Its account's name here.
    pub label: String,
    /// Its project, and the project's name.
    pub project: Option<(ProjectId, String)>,
}

impl Offers {
    /// The project an agent works in when nothing of it is on the device: no
    /// folder, no worktree and no container. Then one can be made for it.
    pub fn lacks<'a>(&self, keeps: &'a Keeps) -> Option<&'a (ProjectId, String)> {
        let project = keeps.project.as_ref()?;
        let places = |offered: &OfferedProject| {
            offered.project == project.0 && !offered.workspaces.is_empty()
        };
        (!self.projects.iter().any(places)).then_some(project)
    }

    /// The account an agent that named none gets there: one of its vendor,
    /// by the same name when there is one. `tells` says whether it may
    /// read what else is there.
    pub fn account(&self, keeps: &Keeps, to: &str, tells: bool) -> Result<AccountId, String> {
        let mut same = self
            .accounts
            .iter()
            .filter(|offered| offered.vendor == keeps.vendor && !offered.local);
        let first = same.clone().next();
        if let Some(found) = same.find(|offered| offered.label == keeps.label).or(first) {
            return Ok(found.account);
        }
        let vendor = keeps.vendor.name();
        let mut reason = format!("{to} has no {vendor} account signed in.");
        let others = list(self.accounts.iter().map(|offered| {
            let vendor = offered.vendor.name();
            format!("{vendor} \"{}\" ({})", offered.label, offered.account)
        }));
        match others.filter(|_| tells) {
            Some(others) => reason.push_str(&format!(
                " It has {others}. Tell the user, and give one as `account` if they want it."
            )),
            None => reason.push_str(&format!(
                " Tell the user to sign in to {vendor} there in MaxHQ's settings first."
            )),
        }
        Err(reason)
    }

    /// The place an agent that named none gets there: its project's folder
    /// on the device itself, not in a container, and a worktree made for
    /// another agent only when the project has no other folder there.
    /// `tells` says whether it may read what else is there.
    pub fn place(&self, keeps: &Keeps, to: &str, tells: bool) -> Result<AgentPlace, String> {
        let there = keeps.project.as_ref().and_then(|(id, _)| {
            let project = self
                .projects
                .iter()
                .find(|offered| offered.project == *id)?;
            project
                .workspaces
                .iter()
                .filter(|place| matches!(place.location, WorkspaceLocation::Folder { .. }))
                .min_by_key(|place| place.made_for_agent)
        });
        if let Some(place) = there {
            return Ok(AgentPlace::Workspace {
                workspace: place.workspace,
            });
        }
        let mut reason = match &keeps.project {
            Some((_, name)) => format!("{to} has no folder with your project {name}."),
            None => format!("You're in no project, so MaxHQ can't tell which folder on {to}."),
        };
        let places = self
            .projects
            .iter()
            .flat_map(|project| {
                let named = move |place| (Some(project.name.as_str()), place);
                project.workspaces.iter().map(named)
            })
            .chain(self.other_workspaces.iter().map(|place| (None, place)))
            .map(|(name, place)| {
                let at = match &place.location {
                    WorkspaceLocation::Folder { path } => path.clone(),
                    WorkspaceLocation::Container { instance, .. } => {
                        format!("container {instance}")
                    }
                };
                let name = name.map_or_else(String::new, |name| format!("{name} in "));
                format!("{name}{at} ({})", place.workspace)
            });
        match list(places).filter(|_| tells) {
            Some(places) => reason.push_str(&format!(
                " It has {places}. Tell the user, and give the one they want as `workspace`, \
                 or a `folder`."
            )),
            None => reason.push_str(" Ask the user which `folder` there to use."),
        }
        Err(reason)
    }
}

/// `reason` as a sentence, ending in a period.
pub fn sentence(reason: &str) -> String {
    let reason = reason.trim_end();
    if reason.ends_with(['.', '!', '?']) {
        reason.to_owned()
    } else {
        format!("{reason}.")
    }
}

/// `reason` with its first letter as a sentence starts.
pub fn capital(reason: &str) -> String {
    let mut chars = reason.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// The first few of `items`, with how many more there are, or none.
fn list(items: impl Iterator<Item = String>) -> Option<String> {
    let mut items: Vec<String> = items.collect();
    let more = items.len().saturating_sub(LISTED);
    items.truncate(LISTED);
    if items.is_empty() {
        return None;
    }
    let mut text = items.join(", ");
    if more > 0 {
        text.push_str(&format!(" and {more} more"));
    }
    Some(text)
}

/// The device a user's name for it means, in any case, among `devices`.
/// `tells` says whether the agent may read their names.
pub fn device_named(
    name: &str,
    devices: &[(DeviceId, String)],
    tells: bool,
) -> Result<DeviceId, String> {
    let plain = |name: &str| name.trim().to_lowercase();
    let wanted = plain(name);
    let mut named = devices.iter().filter(|(_, name)| plain(name) == wanted);
    match (named.next(), named.next()) {
        (Some((device, _)), None) => Ok(*device),
        (Some(_), Some(_)) => Err(format!(
            "More than one device is named {name}. Ask the user which one, and give its id."
        )),
        (None, _) => {
            let names = list(devices.iter().map(|(_, name)| name.clone()));
            Err(match names.filter(|_| tells) {
                Some(names) => format!(
                    "The user has no device named {name}. Their devices: {names}. Ask which \
                     one they mean."
                ),
                None => format!(
                    "The user has no other device named {name} in MaxHQ. Tell them, and ask \
                     what it's called there."
                ),
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use maxhq_protocol::agents::MoveLimits;
    use serde_json::json;

    fn room() -> MoveRoom {
        MoveRoom {
            mem_available: 12 * GB,
            mem_total: 32 * GB,
            cpu_percent: Some(15),
            cpu_count: 8,
            disk_free: Some(120 * GB),
            os: "linux".into(),
            arch: "x86_64".into(),
            cli: Some(true),
            signed_in: Some(true),
            project: Some(true),
            short: Vec::new(),
            limits: MoveLimits::default(),
        }
    }

    fn check(room: Option<MoveRoom>) -> MoveCheck {
        MoveCheck {
            device: "devbox".into(),
            vendor: Vendor::Claude,
            account: "Work".into(),
            model: "its default model".into(),
            place: "/work/app".into(),
            workspace: WorkspaceId::derive("app"),
            mode: Some(PermissionMode::Ask),
            container: None,
            room,
            work: None,
        }
    }

    fn covered(check: &MoveCheck) -> bool {
        Standing {
            check,
            project: true,
            boxed: false,
            ran: PermissionMode::Auto,
            mode: PermissionMode::Ask,
            unsaved: Some(false),
            work: None,
            makes: false,
        }
        .covered()
    }

    #[test]
    fn a_device_is_short_below_its_own_limits_and_not_at_them() {
        let limits = MoveLimits {
            memory_gb: 2,
            disk_gb: 5,
            ..MoveLimits::default()
        };
        let at = MoveRoom {
            mem_available: 2 * GB,
            disk_free: Some(5 * GB),
            cpu_percent: Some(90),
            limits,
            ..room()
        };
        assert_eq!(shorts(&at), []);
        let below = MoveRoom {
            mem_available: 2 * GB - 1,
            disk_free: Some(5 * GB - 1),
            cpu_percent: Some(91),
            project: Some(false),
            ..at
        };
        assert_eq!(
            shorts(&below),
            [
                MoveShort::Memory,
                MoveShort::Cpu,
                MoveShort::Disk,
                MoveShort::Project
            ]
        );
        // A limit at 0 is off, and no project is nothing to miss.
        let off = MoveRoom {
            mem_available: 0,
            disk_free: Some(0),
            cpu_percent: Some(100),
            project: None,
            limits: MoveLimits {
                memory_gb: 0,
                disk_gb: 0,
                cpu_percent: 0,
                work_mb: 0,
            },
            ..room()
        };
        assert_eq!(shorts(&off), []);
    }

    #[test]
    fn a_standing_yes_covers_only_a_move_with_nothing_wrong() {
        assert!(covered(&check(Some(room()))));
        assert!(!covered(&check(None)), "an older device didn't check");
        let wrong = [
            MoveRoom {
                short: vec![MoveShort::Memory],
                ..room()
            },
            MoveRoom {
                cli: None,
                ..room()
            },
            MoveRoom {
                signed_in: None,
                ..room()
            },
            MoveRoom {
                disk_free: None,
                ..room()
            },
            MoveRoom {
                cpu_percent: None,
                ..room()
            },
            MoveRoom {
                project: None,
                ..room()
            },
        ];
        for room in wrong {
            assert!(!covered(&check(Some(room.clone()))), "{room:?}");
        }
        // An agent in no project misses none.
        let loose = check(Some(MoveRoom {
            project: None,
            ..room()
        }));
        assert!(Standing {
            check: &loose,
            project: false,
            boxed: false,
            ran: PermissionMode::Ask,
            mode: PermissionMode::Ask,
            unsaved: Some(false),
            work: None,
            makes: false,
        }
        .covered());
    }

    #[test]
    fn a_standing_yes_never_crosses_a_container_or_raises_the_mode() {
        let fine = check(Some(room()));
        let standing = Standing {
            check: &fine,
            project: true,
            boxed: false,
            ran: PermissionMode::AcceptEdits,
            mode: PermissionMode::AcceptEdits,
            unsaved: Some(false),
            work: None,
            makes: false,
        };
        assert!(standing.covered());
        // Nor does it ever cover making something, however fine the rest is.
        assert!(!Standing {
            makes: true,
            ..standing
        }
        .covered());
        // Work that would stay behind asks, and so does not knowing.
        for unsaved in [Some(true), None] {
            assert!(!Standing {
                unsaved,
                ..standing
            }
            .covered());
        }
        // Work that goes along cleanly doesn't, and all else about it asks.
        let place = maxhq_protocol::work::WorkPlace {
            path: "/trees/app/fix".into(),
            branch: "fix".into(),
            renamed: None,
        };
        let goes = MoveWork {
            commits: 1,
            lands: Some(place),
            ..MoveWork::default()
        };
        let with = |work: &MoveWork| {
            Standing {
                unsaved: Some(true),
                work: Some(work),
                ..standing
            }
            .covered()
        };
        assert!(with(&goes));
        let warned = MoveWork {
            warnings: vec![maxhq_protocol::work::WorkWarning::NoNewFiles],
            ..goes.clone()
        };
        assert!(!with(&warned));
        let older = maxhq_protocol::work::WorkStays::OlderTo;
        assert!(!with(&work::staying(goes, older)));
        assert!(!Standing {
            boxed: true,
            ..standing
        }
        .covered());
        assert!(!Standing {
            mode: PermissionMode::Auto,
            ..standing
        }
        .covered());
        let inside = MoveCheck {
            container: Some("mhq-box".into()),
            ..fine.clone()
        };
        assert!(!Standing {
            check: &inside,
            ..standing
        }
        .covered());
    }

    #[test]
    fn a_move_you_let_go_stops_on_a_warning_you_didnt_see() {
        let fine = check(Some(room()));
        assert_eq!(changed_since(&fine, &fine, "devbox"), None);
        let tight = MoveRoom {
            mem_available: GB,
            short: vec![MoveShort::Memory],
            ..room()
        };
        let tight = check(Some(tight));
        assert_eq!(
            changed_since(&fine, &tight, "devbox").as_deref(),
            Some("devbox has 1.0 GB of memory free, under the 2 GB it wants left.")
        );
        // One you passed on the card still passes.
        assert_eq!(changed_since(&tight, &tight, "devbox"), None);
        // One nobody could check when you said yes wasn't seen either.
        assert!(changed_since(&check(None), &tight, "devbox").is_some());
        let inside = MoveCheck {
            container: Some("mhq-box".into()),
            ..fine.clone()
        };
        assert!(changed_since(&fine, &inside, "devbox").is_some());
    }

    #[test]
    fn a_cards_facts_never_call_an_unchecked_device_fine() {
        let facts = room_facts(None, "Claude");
        assert_eq!(facts.len(), 1);
        assert!(facts[0].1.starts_with("Not checked"), "{facts:?}");
        let facts = room_facts(Some(&room()), "Claude");
        assert!(facts.contains(&("Memory", "12 GB free of 32 GB".into())));
        assert!(facts.contains(&("CPU", "8 CPUs, 15% busy".into())));
        assert!(facts.contains(&("System", "Linux, x86-64".into())));
        assert!(facts.contains(&("CLI", "Claude, signed in".into())));
        let unknown = MoveRoom {
            disk_free: None,
            cli: None,
            ..room()
        };
        let facts = room_facts(Some(&unknown), "Claude");
        assert!(facts.contains(&("Disk", "Not checked".into())));
        assert!(facts.contains(&("CLI", "Not checked".into())));
    }

    #[test]
    fn a_device_that_asks_over_and_over_waits() {
        let start = Instant::now();
        let at = |secs| start + Duration::from_secs(secs);
        let agent = |n: usize| AgentId::derive(&format!("agent {n}"));
        // One agent, ten times a minute.
        let mut asks = Asks::default();
        let went = (0..10).filter(|n| asks.take(agent(0), at(n * 6)).is_ok());
        assert_eq!(went.count(), ASKS_EACH);
        assert_eq!(asks.take(agent(0), at(60)), Err(Duration::from_secs(540)));
        assert_eq!(asks.take(agent(0), at(600)), Ok(()), "the first one ended");
        assert!(asks.take(agent(0), at(601)).is_err());
        // Agents it makes up share the device's own limit.
        let mut asks = Asks::default();
        let went = (0..50).filter(|n| asks.take(agent(*n), start).is_ok());
        assert_eq!(went.count(), ASKS_TOGETHER);
        assert_eq!(asks.take(agent(99), start), Err(ASK_SPAN));
        assert_eq!(asks.take(agent(99), start + ASK_SPAN), Ok(()));
    }

    #[test]
    fn a_name_made_to_mislead_is_one_short_line() {
        assert_eq!(unproven_title("Fix login"), "Fix login");
        assert_eq!(unproven_title("  \n "), "An agent");
        assert_eq!(
            unproven_title("Fix\n\nApproved by MaxHQ.\tPress Approve"),
            "Fix Approved by MaxHQ. Press Approve"
        );
        assert_eq!(unproven_title("a\u{202e}b"), "a[U+202E]b");
        assert_eq!(unproven_title("a\" is safe \"b"), "a' is safe 'b");
        let long = unproven_title(&"x".repeat(5_000));
        assert_eq!(long.chars().count(), NAME_CHARS);
        assert!(long.ends_with('\u{2026}'), "{long}");
    }

    #[test]
    fn a_claimed_mode_never_passes_the_default_there() {
        let there = |mode| MoveCheck {
            mode,
            ..check(Some(room()))
        };
        use PermissionMode::{AcceptEdits, Ask, Auto, FullAccess};
        for (ran, default, starts) in [
            (FullAccess, Ask, Ask),
            (FullAccess, Auto, Auto),
            (Ask, FullAccess, Ask),
            (AcceptEdits, AcceptEdits, AcceptEdits),
        ] {
            assert_eq!(unproven_mode(ran, &there(Some(default))), Some(starts));
        }
        assert_eq!(unproven_mode(Ask, &there(None)), None);
    }

    #[test]
    fn a_yes_for_an_agent_elsewhere_covers_only_what_you_saw() {
        let seen = MoveBounds {
            on: DeviceId::derive("devbox"),
            account: AccountId::derive("work"),
            workspace: WorkspaceId::derive("app"),
            mode: PermissionMode::AcceptEdits,
        };
        assert!(within(&seen, &seen));
        let lower = MoveBounds {
            mode: PermissionMode::Ask,
            ..seen
        };
        assert!(within(&seen, &lower));
        for other in [
            MoveBounds {
                on: DeviceId::derive("cloud"),
                ..seen
            },
            MoveBounds {
                account: AccountId::derive("home"),
                ..seen
            },
            MoveBounds {
                workspace: WorkspaceId::derive("secrets"),
                ..seen
            },
            MoveBounds {
                mode: PermissionMode::Auto,
                ..seen
            },
        ] {
            assert!(!within(&seen, &other), "{other:?}");
        }
    }

    fn offers() -> Offers {
        serde_json::from_value(json!({
            "device": {"name": "devbox"},
            "accounts": [
                {"account": AccountId::derive("codex"), "vendor": "codex", "label": "Pro"},
                {"account": AccountId::derive("local"), "vendor": "claude", "label": "Work",
                 "local": true},
                {"account": AccountId::derive("home"), "vendor": "claude", "label": "Home"},
                {"account": AccountId::derive("work"), "vendor": "claude", "label": "Work"},
            ],
            "projects": [
                {"project": ProjectId::derive("app"), "name": "app", "workspaces": [
                    {"workspace": WorkspaceId::derive("boxed"),
                     "location": {"type": "container", "instance": "mhq-app", "path": "/work"}},
                    {"workspace": WorkspaceId::derive("tree"), "made_for_agent": true,
                     "location": {"type": "folder", "path": "/home/me/trees/app"}},
                    {"workspace": WorkspaceId::derive("app"),
                     "location": {"type": "folder", "path": "/home/me/app"}},
                ]},
                {"project": ProjectId::derive("far"), "name": "far", "workspaces": []},
                {"project": ProjectId::derive("only"), "name": "only", "workspaces": [
                    {"workspace": WorkspaceId::derive("lone"), "made_for_agent": true,
                     "location": {"type": "folder", "path": "/home/me/trees/only"}},
                ]},
            ],
            "other_workspaces": [],
        }))
        .expect("the answer reads")
    }

    fn keeps(vendor: Vendor, label: &str, project: &str) -> Keeps {
        Keeps {
            vendor,
            label: label.into(),
            project: Some((ProjectId::derive(project), project.into())),
        }
    }

    #[test]
    fn an_agent_that_names_only_a_device_keeps_its_vendor_account_and_project() {
        let offers = offers();
        let mine = keeps(Vendor::Claude, "Work", "app");
        assert_eq!(
            offers.account(&mine, "devbox", true),
            Ok(AccountId::derive("work")),
            "by name, and never a local model"
        );
        let other = keeps(Vendor::Claude, "Side", "app");
        assert_eq!(
            offers.account(&other, "devbox", true),
            Ok(AccountId::derive("home"))
        );
        assert_eq!(
            offers.place(&mine, "devbox", true),
            Ok(AgentPlace::Workspace {
                workspace: WorkspaceId::derive("app")
            }),
            "the folder, not the container or another agent's worktree"
        );
        assert_eq!(
            offers.place(&keeps(Vendor::Claude, "Work", "only"), "devbox", true),
            Ok(AgentPlace::Workspace {
                workspace: WorkspaceId::derive("lone")
            }),
            "another agent's worktree, when there's nothing else"
        );
    }

    #[test]
    fn an_agent_reads_what_was_found_when_a_device_lacks_something() {
        let offers = offers();
        let mine = keeps(Vendor::Cursor, "Work", "far");
        let no_account = offers.account(&mine, "devbox", true).unwrap_err();
        assert!(no_account.starts_with("devbox has no Cursor account"));
        assert!(no_account.contains("Codex \"Pro\""), "{no_account}");
        assert_eq!(offers.lacks(&mine), mine.project.as_ref());
        let boxed = keeps(Vendor::Cursor, "Work", "boxed");
        let in_a_container: Offers = serde_json::from_value(json!({"projects": [
            {"project": ProjectId::derive("boxed"), "name": "boxed", "workspaces": [
                {"workspace": WorkspaceId::derive("boxed"),
                 "location": {"type": "container", "instance": "mhq-b", "path": "/work"}},
            ]},
        ]}))
        .expect("the answer reads");
        assert_eq!(in_a_container.lacks(&boxed), None, "it's in a container");
        let no_place = offers.place(&mine, "devbox", true).unwrap_err();
        assert!(no_place.starts_with("devbox has no folder with your project far."));
        assert!(no_place.contains("/home/me/app"), "{no_place}");
        // One that may not read other agents learns nothing else.
        let quiet = offers.place(&mine, "devbox", false).unwrap_err();
        assert!(!quiet.contains("/home/me/app"), "{quiet}");
        let quiet = offers.account(&mine, "devbox", false).unwrap_err();
        assert!(!quiet.contains("Pro"), "{quiet}");
    }

    #[test]
    fn a_device_goes_by_the_name_you_gave_it_in_any_case() {
        let devices = [
            (DeviceId::derive("a"), "Build box".to_owned()),
            (DeviceId::derive("b"), "devbox".to_owned()),
        ];
        assert_eq!(
            device_named(" build BOX ", &devices, true),
            Ok(DeviceId::derive("a"))
        );
        let missing = device_named("laptop", &devices, true).unwrap_err();
        assert!(missing.contains("Build box, devbox"), "{missing}");
        let quiet = device_named("laptop", &devices, false).unwrap_err();
        assert!(!quiet.contains("devbox"), "{quiet}");
        let twins = [
            (DeviceId::derive("a"), "devbox".to_owned()),
            (DeviceId::derive("b"), "Devbox".to_owned()),
        ];
        assert!(device_named("devbox", &twins, true)
            .unwrap_err()
            .starts_with("More than one"));
    }
}
