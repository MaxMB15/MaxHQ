// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What a look at a worktree needs to know of the rest of the device: which
//! processes run where, which agents work where, and what the pull requests
//! of their branches came to. It's read once for a look at everything, and
//! again right before anything is removed.
//!
//! A check that couldn't look says so, as an error. Finding nothing is an
//! answer only when the check can be told to have worked, since what isn't
//! known to be free may be in use.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::fs_ext;
use maxhq_core::git::{checkout_at, normalize_remote};
use maxhq_os::proc;
use maxhq_protocol::agents::Actor;
use maxhq_protocol::clean_up::{CleanUpCheck, CleanUpReason, MAX_CLEAN_UP_NAMES};
use maxhq_protocol::ids::AgentId;
use maxhq_protocol::leases::LeaseState;
use maxhq_protocol::model::{Activity, Agent, AgentLink, Control, WorkspaceLocation};
use maxhq_protocol::pulls::{PullLink, PullState};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::time::Timestamp;
use sysinfo::{Pid, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System, UpdateKind};

use super::maker::Makers;
use crate::db::Db;
use crate::hub::Hub;

/// What a check found, or why it couldn't look, as part of a sentence.
pub(super) type Checked<T> = Result<T, String>;

/// Lists the processes, given the ones that have to be there. Tests stand in
/// for one that fails.
pub(super) type Lister = fn(&[u32]) -> Checked<Vec<Process>>;

/// How long a process that didn't say where it is gets to end, or to say so
/// after all.
const SETTLES_IN: Duration = Duration::from_millis(300);

/// Programs of yours that Linux says nothing of, since they hold keys or
/// rights of their own. They all go to the root folder as they start.
/// `systemd` is the one that runs your services, `maxd` among them.
const HIDE_ON_LINUX: [&str; 4] = ["ssh-agent", "gpg-agent", "(sd-pam)", "systemd"];

/// The same on Windows: the helper that Microsoft Defender runs as you in
/// each session. It's part of the system, and works in no folder of yours.
const HIDE_ON_WINDOWS: [&str; 1] = ["DefenderSessionHelper.exe"];

/// A process and the places it works in.
#[derive(Clone, Debug)]
pub(super) struct Process {
    pub(super) pid: u32,
    pub(super) name: String,
    pub(super) since: Timestamp,
    /// The folder it's in and the program it runs, those that could be read.
    pub(super) places: Vec<PathBuf>,
    /// Its command line, which can name a folder it isn't in.
    pub(super) args: Vec<String>,
}

impl Process {
    /// Whether it works in `folder`, runs from it or was told of it.
    pub(super) fn uses(&self, folder: &Path) -> bool {
        self.places.iter().any(|place| place.starts_with(folder))
            || (folder.to_str())
                .is_some_and(|folder| self.args.iter().any(|arg| names(arg, folder)))
    }
}

/// Whether `text` names `folder` or something in it, and not a folder whose
/// name only starts the same.
fn names(text: &str, folder: &str) -> bool {
    text.match_indices(folder).any(|(at, _)| {
        text[at + folder.len()..]
            .chars()
            .next()
            .is_none_or(|next| !(next.is_alphanumeric() || matches!(next, '-' | '_' | '.')))
    })
}

/// An agent and the folder it runs in.
#[derive(Clone, Debug)]
pub(super) struct AgentAt {
    /// None for a session that isn't shown.
    pub(super) id: Option<AgentId>,
    pub(super) title: String,
    pub(super) folder: PathBuf,
    /// Whether it still works there, or may at your next message.
    pub(super) active: bool,
    /// Whether MaxHQ runs it, so it can go on there when you write to it.
    pub(super) held: bool,
}

/// What the rest of the device is doing.
#[derive(Clone, Debug)]
pub(super) struct Around {
    pub(super) processes: Checked<Vec<Process>>,
    pub(super) agents: Checked<Vec<AgentAt>>,
    pub(super) pulls: Vec<PullLink>,
    /// The sub-agents that Claude Code made a worktree for.
    pub(super) makers: Makers,
    /// The Claude sessions that are at work or wait for an answer.
    pub(super) at_work: HashSet<String>,
    /// The agents you deleted. Nothing is heard of one that goes on.
    pub(super) deleted: HashSet<AgentId>,
}

impl Around {
    /// Reads it now. This blocks.
    pub(super) fn read(hub: &Hub, db: &Db, list: Lister, claude: &[PathBuf]) -> Self {
        // The agents come first, so a process of one that isn't listed
        // after either ended or was missed.
        let agents = agents(hub, db);
        Self {
            processes: list(&clis(hub)),
            agents,
            pulls: hub
                .leads()
                .into_iter()
                .flat_map(|agent| agent.pulls)
                .collect(),
            makers: Makers::read(claude),
            at_work: (hub.leads().into_iter())
                .filter(|agent| {
                    !matches!(
                        agent.activity,
                        Activity::Idle
                            | Activity::IdleCacheWarm { .. }
                            | Activity::DoneUnread
                            | Activity::Paused { .. }
                            | Activity::Error { .. }
                    )
                })
                .filter_map(|agent| agent.vendor_session_id)
                .collect(),
            deleted: hub.deleted(),
        }
    }

    /// Whether an agent that MaxHQ doesn't run was in `folder`, also one that
    /// ended. It can't go on without the folder, and nothing brings that back
    /// for it.
    pub(super) fn others_in(&self, folder: &Path) -> bool {
        let agents = self.agents.as_deref().unwrap_or_default();
        (agents.iter()).any(|agent| !agent.held && agent.folder.starts_with(folder))
    }

    /// What uses `folder` now, each once, and what couldn't be checked.
    pub(super) fn uses(&self, folder: &Path) -> Vec<CleanUpReason> {
        let unchecked = |what, reason: &String| {
            vec![CleanUpReason::Unchecked {
                what,
                reason: reason.clone(),
            }]
        };
        let agents = match &self.agents {
            Ok(agents) => (agents.iter())
                .filter(|agent| agent.active && agent.folder.starts_with(folder))
                .map(|agent| CleanUpReason::Agent {
                    title: agent.title.clone(),
                })
                .collect(),
            Err(reason) => unchecked(CleanUpCheck::Agents, reason),
        };
        let processes = match &self.processes {
            Ok(processes) => (processes.iter())
                .filter(|process| process.uses(folder))
                .map(|process| CleanUpReason::Process {
                    name: process.name.clone(),
                    pid: process.pid,
                    since: process.since,
                })
                .collect(),
            Err(reason) => unchecked(CleanUpCheck::Processes, reason),
        };
        let mut found: Vec<CleanUpReason> = agents;
        found.extend(processes);
        found.truncate(MAX_CLEAN_UP_NAMES);
        found
    }

    /// The agents MaxHQ runs that would go on in `folder` at your next
    /// message, though nothing does now.
    pub(super) fn settled_in(&self, folder: &Path) -> Vec<CleanUpReason> {
        let agents = self.agents.as_deref().unwrap_or_default();
        (agents.iter())
            .filter(|agent| agent.held && !agent.active && agent.folder.starts_with(folder))
            .map(|agent| CleanUpReason::Settled {
                title: agent.title.clone(),
            })
            .take(MAX_CLEAN_UP_NAMES)
            .collect()
    }

    /// The pull requests of `branch` in the repository at `repo`, the newest
    /// first.
    pub(super) fn pulls_of(&self, repo: &Path, branch: &str) -> Vec<&PullLink> {
        let remote = checkout_at(repo)
            .and_then(|checkout| checkout.remote)
            .and_then(|url| normalize_remote(&url));
        let Some(remote) = remote else {
            return Vec::new();
        };
        let mut found: Vec<&PullLink> = self
            .pulls
            .iter()
            .filter(|link| {
                let host = link.key.host.as_deref().unwrap_or("github.com");
                remote == format!("{host}/{}", link.key.repo)
                    && (link.snapshot.as_ref()).is_some_and(|read| read.head == branch)
            })
            .collect();
        found.sort_by_key(|link| std::cmp::Reverse(link.key.number));
        found.dedup_by_key(|link| link.key.number);
        found
    }
}

/// `path` with no links in it, when it's there.
pub(super) fn plain(path: PathBuf) -> PathBuf {
    fs_ext::canonicalize(&path).unwrap_or(path)
}

/// A process as the system listed it.
#[derive(Clone, Debug)]
pub(super) struct Row {
    pub(super) process: Process,
    /// Whether it's this user's. Another user's doesn't say where it is.
    pub(super) mine: bool,
    /// Whether it said which folder it's in.
    pub(super) placed: bool,
    pub(super) parent: Option<u32>,
}

/// Every process of this user, with where it works. `expected` are ones that
/// run now, so a list without them isn't whole.
pub(super) fn processes(expected: &[u32]) -> Checked<Vec<Process>> {
    let mut rows = rows(ProcessesToUpdate::All);
    let hidden = |rows: &[Row]| -> Vec<Pid> {
        (rows.iter())
            .filter(|row| row.hides())
            .map(|row| Pid::from_u32(row.process.pid))
            .collect()
    };
    let unsure = hidden(&rows);
    if !unsure.is_empty() {
        // Most of them just ended.
        std::thread::sleep(SETTLES_IN);
        rows.retain(|row| !row.hides());
        rows.extend(self::rows(ProcessesToUpdate::Some(&unsure)));
    }
    whole(rows, std::process::id(), expected)
}

impl Row {
    /// Whether it's this user's and didn't say where it is, though it could
    /// be anywhere.
    fn hides(&self) -> bool {
        self.mine && !self.placed && !excused(std::env::consts::OS, &self.process.name)
    }
}

/// Whether a program called `name` never says where it is on the system `os`
/// and is known to be in no worktree.
fn excused(os: &str, name: &str) -> bool {
    match os {
        "linux" => HIDE_ON_LINUX.contains(&name),
        "windows" => HIDE_ON_WINDOWS.contains(&name),
        _ => false,
    }
}

/// Whether a process is this user's, `me`, by the user who started it and
/// the one it runs as, where the system tells them apart. `sudo` starts as
/// you and runs as root, so it's root's. What another user runs, root and
/// the system above all, is never your agents' work, and says nothing of
/// where it is.
///
/// Windows gives one user, and none for a process that has more rights than
/// this one. That's the system's, or one you started as administrator, and
/// which of the two can't be told. It counts as another's, since the system
/// always has some, also in your session. Should it be yours and in a
/// worktree, that stays all the same: Windows doesn't let a folder move while
/// a process is in it.
fn is_mine<T: PartialEq>(me: Option<&T>, started: Option<&T>, runs_as: Option<&T>) -> bool {
    me.is_some() && started == me && (runs_as.is_none() || runs_as == me)
}

/// The processes in `rows`, once the list can be told to be whole: it has
/// this process, `me`, with its folder, the process that started it, and
/// every one of `expected` that still runs, and none of this user's hides
/// where it is. An empty list, or a part of one, is never an answer.
pub(super) fn whole(rows: Vec<Row>, me: u32, expected: &[u32]) -> Checked<Vec<Process>> {
    let listed: HashSet<u32> = rows.iter().map(|row| row.process.pid).collect();
    let own = (rows.iter())
        .find(|row| row.process.pid == me)
        .ok_or("the system's list of processes doesn't have MaxHQ in it")?;
    if !own.placed || !own.mine {
        return Err("the system doesn't say which folders processes are in".to_owned());
    }
    // The first process may not show, and is no one's.
    let parent = own.parent.filter(|parent| *parent > 1);
    let missed =
        (parent.iter().chain(expected)).find(|pid| !listed.contains(*pid) && proc::alive(**pid));
    if let Some(pid) = missed {
        return Err(format!(
            "the system's list of processes misses process {pid}"
        ));
    }
    if let Some(row) = rows.iter().find(|row| row.hides()) {
        let Process { name, pid, .. } = &row.process;
        return Err(format!(
            "{name}, process {pid}, doesn't say which folder it's in"
        ));
    }
    Ok((rows.into_iter())
        .filter(|row| row.process.pid != me)
        .map(|row| row.process)
        .collect())
}

/// What the system says of `which` processes now, without the ones that
/// ended and wait to be cleared.
fn rows(which: ProcessesToUpdate<'_>) -> Vec<Row> {
    let mut system = System::new();
    let read = ProcessRefreshKind::nothing()
        .with_cwd(UpdateKind::Always)
        .with_exe(UpdateKind::Always)
        .with_cmd(UpdateKind::Always)
        .with_user(UpdateKind::Always)
        .without_tasks();
    system.refresh_processes_specifics(which, true, read);
    let me = Pid::from_u32(std::process::id());
    if system.process(me).is_none() {
        // Whose the others are is told by whose this one is.
        system.refresh_processes_specifics(ProcessesToUpdate::Some(&[me]), false, read);
    }
    let user = system.process(me).and_then(|own| own.user_id().cloned());
    (system.processes().iter())
        .filter(|(_, process)| process.status() != ProcessStatus::Zombie)
        .map(|(pid, process)| {
            let cwd = process.cwd().filter(|cwd| !cwd.as_os_str().is_empty());
            Row {
                process: Process {
                    pid: pid.as_u32(),
                    name: process.name().to_string_lossy().into_owned(),
                    since: Timestamp(process.start_time().saturating_mul(1_000)),
                    places: (cwd.into_iter())
                        .chain(process.exe())
                        // A process in the root folder is in no worktree.
                        .filter(|place| place.parent().is_some())
                        .map(Path::to_path_buf)
                        .collect(),
                    args: (process.cmd().iter())
                        .map(|arg| arg.to_string_lossy().into_owned())
                        .collect(),
                },
                mine: is_mine(
                    user.as_ref(),
                    process.user_id(),
                    process.effective_user_id(),
                ),
                placed: cwd.is_some(),
                parent: process.parent().map(Pid::as_u32),
            }
        })
        .collect()
}

/// The folder of this device that a lead runs in: none for one in a
/// container, and an error when that isn't known.
fn folder_of(hub: &Hub, agent: &Agent) -> Checked<Option<PathBuf>> {
    let unknown = || format!("MaxHQ doesn't know which folder {} works in", agent.title);
    let Some(Entity::Workspace(workspace)) = hub.get(&EntityKey::Workspace(agent.workspace)) else {
        return Err(unknown());
    };
    let WorkspaceLocation::Folder { path } = workspace.location else {
        return Ok(None);
    };
    match fs_ext::canonicalize(&path) {
        Ok(real) => Ok(Some(real)),
        // One that's gone is in no worktree that's there.
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(Some(path.into())),
        Err(_) => Err(unknown()),
    }
}

/// The processes of the agents' CLIs in folders of this device.
fn clis(hub: &Hub) -> Vec<u32> {
    (hub.leads().iter())
        // A container's has an ID of its own in there.
        .filter(|agent| matches!(folder_of(hub, agent), Ok(Some(_))))
        .filter_map(|agent| agent.pid)
        .collect()
}

/// The agents that run in a folder of this device, once MaxHQ knows them
/// all: the observers said what they found, and each agent MaxHQ runs came
/// back after a start.
pub(super) fn agents(hub: &Hub, db: &Db) -> Checked<Vec<AgentAt>> {
    if !hub.observers_reported() {
        return Err("MaxHQ is still finding out which agents run here".to_owned());
    }
    let failed = |what: &str, err: rusqlite::Error| {
        tracing::warn!(%err, what, "couldn't check what agents use");
        format!("MaxHQ couldn't read {what}")
    };
    let held = db.held_ids().map_err(|err| failed("its agents", err))?;
    let back = |id: &String| {
        let agent = id.parse::<AgentId>().ok();
        agent.is_some_and(|agent| hub.get(&EntityKey::Agent(agent)).is_some())
    };
    if !held.iter().all(back) {
        return Err("MaxHQ hasn't loaded all of its agents yet".to_owned());
    }
    db.leases()
        .map_err(|err| failed("which test machines are in use", err))?;
    let holders = holders(hub);
    let unshown = hub
        .unshown()
        .ok_or("a Codex session that isn't shown is open, and doesn't say which folder it's in")?;
    let mut found: Vec<AgentAt> = (unshown.into_iter())
        .map(|folder| AgentAt {
            id: None,
            title: "Codex".to_owned(),
            folder: plain(folder),
            active: true,
            held: false,
        })
        .collect();
    for agent in hub.leads() {
        let active = active(&agent) || holders.contains(&agent.id);
        match folder_of(hub, &agent) {
            Ok(Some(folder)) => found.push(AgentAt {
                id: Some(agent.id),
                active,
                held: agent.control == Control::Held,
                title: agent.title,
                folder,
            }),
            Ok(None) => {}
            // One that ended and that nobody starts again uses nothing.
            Err(_) if !active => {}
            Err(reason) => return Err(reason),
        }
    }
    Ok(found)
}

/// The leads that hold a test machine, themselves or through a sub-agent.
/// What they test is likely built in their folder.
fn holders(hub: &Hub) -> HashSet<AgentId> {
    let holding = hub.pick(|entity| match entity {
        Entity::TestLease(lease) if lease.state != LeaseState::Ended => match lease.holder {
            Actor::Agent { agent } => Some(agent),
            _ => None,
        },
        _ => None,
    });
    (holding.into_iter())
        .map(|agent| match hub.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(found)) => found.parent.unwrap_or(agent),
            _ => agent,
        })
        .collect()
}

/// Whether an agent still works in its folder. One of MaxHQ's does until you
/// settle it, since your next message starts it again. One you started
/// yourself does until it's known to have ended: a session in a server that
/// runs others has no process of its own to go by.
fn active(agent: &Agent) -> bool {
    agent.pid.is_some()
        || match agent.control {
            Control::Held => agent.inbox.settled.is_none(),
            Control::Observed => !matches!(agent.link, AgentLink::Down { .. }),
        }
}

/// What a branch's pull request says about its worktree, when it isn't
/// merged.
pub(super) fn unmerged(link: &PullLink) -> Option<CleanUpReason> {
    let number = link.key.number;
    match link.snapshot.as_ref()?.state {
        PullState::Open => Some(CleanUpReason::PullOpen { number }),
        PullState::Closed => Some(CleanUpReason::PullClosed { number }),
        PullState::Merged => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn process(places: &[&str], args: &[&str]) -> Process {
        Process {
            pid: 7,
            name: "node".into(),
            since: Timestamp(1),
            places: places.iter().map(PathBuf::from).collect(),
            args: args.iter().map(|arg| (*arg).to_owned()).collect(),
        }
    }

    #[test]
    fn a_process_in_it_run_from_it_or_told_of_it_uses_a_folder() {
        let tree = Path::new("/code/app-wt/fix");
        for one in [
            process(&["/code/app-wt/fix"], &[]),
            process(&["/", "/code/app-wt/fix/target/debug/app"], &[]),
            process(&["/tmp"], &["vite", "--root=/code/app-wt/fix/web"]),
            process(&["/tmp"], &["sh", "-c", "cd '/code/app-wt/fix' && make"]),
        ] {
            assert!(one.uses(tree), "{one:?}");
        }
        for one in [
            process(&["/code/app-wt"], &[]),
            process(&["/code/app-wt/fix-2"], &[]),
            process(&["/tmp"], &["vite", "/code/app-wt/fix-2/web"]),
        ] {
            assert!(!one.uses(tree), "{one:?}");
        }
    }

    /// The names of `rows` that keep everything in use on the system `os`.
    fn hiding(os: &str, rows: &[(&str, bool)]) -> Vec<String> {
        (rows.iter())
            .filter(|(name, mine)| *mine && !excused(os, name))
            .map(|(name, _)| (*name).to_owned())
            .collect()
    }

    #[test]
    fn linux_has_sudo_and_systemd_in_every_list() {
        let me = Some(&1001);
        assert!(is_mine(me, Some(&1001), Some(&1001)));
        assert!(!is_mine(me, Some(&1001), Some(&0)), "sudo runs as root");
        assert!(!is_mine(me, Some(&0), Some(&0)));
        assert!(!is_mine(me, None, None), "nobody knows whose it is");
        let rows = [("systemd", true), ("(sd-pam)", true), ("sudo", false)];
        assert_eq!(hiding("linux", &rows), Vec::<String>::new());
        // Anything else of yours could be an agent's.
        assert_eq!(hiding("linux", &[("node", true)]), ["node"]);
    }

    #[test]
    fn windows_has_defenders_helper_and_processes_of_nobody() {
        let me = Some(&"S-1-5-21-7");
        assert!(is_mine(me, Some(&"S-1-5-21-7"), None), "it gives only one");
        assert!(!is_mine(me, Some(&"S-1-5-18"), None), "the system's");
        assert!(!is_mine(me, None, None), "it has more rights than this one");
        let rows = [("DefenderSessionHelper.exe", true), ("winlogon.exe", false)];
        assert_eq!(hiding("windows", &rows), Vec::<String>::new());
        assert_eq!(hiding("windows", &[("node.exe", true)]), ["node.exe"]);
    }

    #[test]
    fn a_mac_excuses_nothing_of_yours() {
        let me = Some(&501);
        assert!(!is_mine(me, Some(&501), Some(&0)), "sudo runs as root");
        for name in ["ssh-agent", "systemd", "DefenderSessionHelper.exe"] {
            assert_eq!(hiding("macos", &[(name, true)]), [name]);
        }
    }
}
