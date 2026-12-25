// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents in git worktrees of their own on this device, which
//! `crate::worktrees` makes and removes off the loop.
//!
//! A start that asks for one answers once the worktree is there, with the
//! agent held and no CLI yet, so the agent shows while its project's setup
//! command runs. That command is a `!` run in a fresh shell, so its output
//! reads like any other's and it outlives a restart of `maxd`. Messages
//! wait as queued ones until it's over. The CLI starts then, also after
//! one that failed, which the timeline says.
//!
//! Deleting an agent can remove its worktree, and so can settling it when
//! the device's setting says to. Neither does while anything in it is
//! unsaved or something else uses it, and the branch always stays. A
//! message to a settled agent whose worktree went makes it again, in the
//! same place, since a CLI finds its conversation by its folder.
//!
//! An agent that moves to another device leaves its worktree here, under
//! the old agent, which settles: so it goes or stays as any settled
//! agent's does. The new one starts in the folder you pick there, or in a
//! worktree that its work landed in, as `move_work` says. An agent taken
//! over from a terminal runs in the folder it was in, and a worktree you
//! made yourself is never removed.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

use maxhq_core::git::{find_checkout, main_checkout};
use maxhq_protocol::ids::{AgentId, IdempotencyKey, SessionId, TerminalId, WorkspaceId};
use maxhq_protocol::message::{ActionOutcome, AgentSpec};
use maxhq_protocol::model::{Activity, PauseReason, Vendor, WorkspaceLocation};
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::terminal::{TerminalKind, TerminalStatus};
use maxhq_protocol::timeline::{AttachmentRef, NoticeLevel, TimelineEvent};
use maxhq_protocol::worktrees::{AgentWorktree, ProjectWorktrees, WorktreeSetup};
use serde::{Deserialize, Serialize};
use tracing::{info, warn};
use uuid::Uuid;

use super::agent_limits::FOR_MEMORY;
use super::agent_tools::Reply;
use super::held::{internal_key, Held, Server, ServerKey, StartInfo};
use super::idem::Outcome;
use super::move_work::Landed;
use super::requests::default_branch;
use super::{refused, Input, Manager};
use crate::clean_up::{self, hold};
use crate::drive::Message;
use crate::hub::Hub;
use crate::terminals::access::Opener;
use crate::terminals::OpenRequest;
use crate::worktrees::{self, is_in, Again, Made, Record, Removed, Tree};

/// The refusal for a container, whose agents have one each already.
const IN_GUEST: &str = "An agent in a container has a worktree of its own already.";

/// The refusal for a task that starts agents in one.
pub(super) const NOT_FOR_TASKS: &str =
    "A scheduled task can't start an agent in a worktree of its own yet.";

/// The refusal for a start in a worktree that's being removed.
const GOING: &str = "That worktree is being removed. Try again in a moment.";

/// The refusal for what needs the folder of an agent whose worktree went.
pub(super) const WENT: &str =
    "The agent's worktree was removed when it settled. Send the agent a message to make it again.";

/// Why a worktree stays when its agent has a terminal open.
const TERMINAL: &str = "A terminal is open in it.";

/// The size of the setup command's terminal, until someone sizes it.
const SETUP_SIZE: (u16, u16) = (120, 30);

/// The worktree a held agent runs in, when `maxd` made it. Stored with the
/// agent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct HeldWorktree {
    /// Its top folder.
    pub path: PathBuf,
    /// The repository it belongs to.
    pub repo: PathBuf,
    /// How the setup command stands, or none when there was none to run.
    pub setup: Option<WorktreeSetup>,
    /// The terminal the setup command runs in, once it's open.
    pub terminal: Option<TerminalId>,
    /// Set once MaxHQ removed it, until the agent has it back.
    #[serde(default)]
    pub went: bool,
}

/// What the manager keeps of the worktrees while work on them runs.
#[derive(Default)]
pub(super) struct Worktrees {
    /// The ones being removed or made again. Nothing starts in them, and
    /// their agents' messages wait.
    busy: HashSet<PathBuf>,
    /// The setup commands whose terminals are opening, by request.
    opening: HashMap<IdempotencyKey, AgentId>,
}

/// A start that waits for its worktree.
pub(super) struct TreeStart {
    agent: AgentId,
    spec: AgentSpec,
    info: StartInfo,
    /// The Claude session it runs, unused for the others.
    uuid: Uuid,
    /// The staged files of its first message.
    found: Vec<AttachmentRef>,
}

/// What comes back to the loop for a worktree.
pub(super) enum Later {
    /// A start's worktree was made, with its folder's workspace, or wasn't.
    Made {
        key: IdempotencyKey,
        start: Box<TreeStart>,
        made: Result<(Made, Option<WorkspaceId>), String>,
    },
    /// An agent's worktree is there again, or isn't.
    Again {
        lead: AgentId,
        path: PathBuf,
        made: Result<Again, String>,
    },
    /// A worktree was removed or stayed. `key` is the delete that waits
    /// for it, or none for one a settle asked for.
    Removed {
        key: Option<IdempotencyKey>,
        path: PathBuf,
        removed: Removed,
    },
}

impl Manager {
    /// Makes the worktree a new agent asks for, off the loop. The agent is
    /// held once it's there.
    pub(super) fn make_worktree(
        &mut self,
        key: IdempotencyKey,
        mut spec: AgentSpec,
        info: StartInfo,
        uuid: Uuid,
        found: Vec<AttachmentRef>,
    ) -> Option<ActionOutcome> {
        let new = *spec.worktree.take()?;
        if info.guest.is_some() {
            return Some(refused(IN_GUEST));
        }
        let agent = match spec.vendor {
            // A thread's ID isn't known until it starts, and it only starts
            // once the worktree is set up.
            Vendor::Codex => AgentId::derive(&format!("start:{key}")),
            vendor => maxhq_core::names::agent(vendor, &uuid.to_string()),
        };
        let settings = self.device_settings();
        let ask = worktrees::Ask {
            folder: info.cwd.clone(),
            new,
            branch: default_branch(agent),
            project: self.project_name(info.workspace),
            root: settings.worktrees.in_range().folder,
            kept: self.project_worktrees(info.workspace),
            fetch: settings.fetch_worktrees.then_some(worktrees::FETCH_WITHIN),
            now: self.clock.wall(),
        };
        // One that moved here has its worktree already, with its work in it.
        let landed = match self.moves.landed.remove(&key) {
            Some(Landed::Tree(tree)) => Some(tree),
            _ => None,
        };
        let from = info.cwd.clone();
        let start = Box::new(TreeStart {
            agent,
            spec,
            info,
            uuid,
            found,
        });
        let (db, hub, tx) = (self.db.clone(), self.hub.clone(), self.tx.clone());
        tokio::spawn(async move {
            let made = match landed {
                Some(tree) => Ok(Made::Ready(tree)),
                None => worktrees::make(&db, ask).await,
            };
            let made = match made {
                Ok(Made::Ready(mut tree)) => {
                    let (path, cwd) = (tree.path.clone(), tree.cwd.clone());
                    let located = move || {
                        let project = hub.made_worktree(&path, &from);
                        (project, hub.locate_folder(&cwd))
                    };
                    let located = tokio::task::spawn_blocking(located).await.ok();
                    let workspace = located.map(|(project, workspace)| {
                        tree.record.project = project;
                        workspace
                    });
                    Ok((Made::Ready(tree), workspace))
                }
                Ok(made) => Ok((made, None)),
                Err(reason) => Err(format!("Couldn't make the agent's worktree: {reason}.")),
            };
            let later = Later::Made { key, start, made };
            let _ = tx.send(Input::Worktree(Box::new(later)));
        });
        None
    }

    /// Takes in what came of work on a worktree.
    pub(super) fn worktree_later(&mut self, later: Later) {
        match later {
            Later::Made { key, start, made } => {
                let outcome = self.worktree_made(*start, made);
                self.finish(key, Outcome::Action(outcome));
            }
            Later::Again { lead, path, made } => self.made_again(lead, &path, made),
            Later::Removed { key, path, removed } => self.worktree_removed(key, &path, removed),
        }
    }

    /// Holds a new agent whose worktree is there, with its first message
    /// queued, and runs the setup command or starts it.
    fn worktree_made(
        &mut self,
        start: TreeStart,
        made: Result<(Made, Option<WorkspaceId>), String>,
    ) -> ActionOutcome {
        let TreeStart {
            agent: lead,
            mut spec,
            mut info,
            uuid,
            found,
        } = start;
        let (tree, workspace) = match made {
            Ok((Made::Ready(tree), Some(workspace))) => (*tree, workspace),
            Ok((Made::Ready(tree), None)) => {
                self.discard(*tree);
                return refused("Couldn't look the agent's worktree up.");
            }
            Ok((Made::NeedsTrust(programs), _)) => {
                return ActionOutcome::WorktreeNeedsTrust {
                    settings: programs.settings,
                    token: programs.token,
                };
            }
            Err(reason) => return refused(reason),
        };
        let into = self.attachments.agent_dir(&lead.to_string());
        let first = match spec.first.take() {
            Some(first) => match self.move_attachments(&found, &into) {
                Ok(attachments) => Some(Message {
                    text: first.text,
                    refs: first.refs,
                    attachments,
                }),
                Err(reason) => {
                    self.discard(tree);
                    return refused(reason);
                }
            },
            None => None,
        };
        let setup = self.setup_for(&tree.record, info.workspace);
        let Tree {
            path,
            cwd,
            mut record,
            missed,
            said,
        } = tree;
        info.cwd = cwd;
        info.workspace = workspace;
        info.branch = Some(record.branch.clone());
        let vendor = spec.vendor;
        let session = match vendor {
            Vendor::Claude => uuid.to_string(),
            _ => String::new(),
        };
        let shown = Some(session.clone()).filter(|session| !session.is_empty());
        let agent = self.placeholder(lead, vendor, &info, shown, Activity::Idle);
        let title = info.asked_title.clone();
        let mut held = Held::new(agent, info, session);
        held.title = title;
        held.unstarted = vendor == Vendor::Claude;
        held.worktree = Some(HeldWorktree {
            path: path.clone(),
            repo: record.repo.clone(),
            setup: None,
            terminal: None,
            went: false,
        });
        if vendor == Vendor::Codex {
            // Its thread starts with the first thing it's asked, as one
            // that moved to Codex does.
            held.adopt = true;
            let login = self.codex_login(held.account, held.config_dir.clone(), held.login);
            self.servers
                .entry(ServerKey {
                    account: held.account,
                    workspace: None,
                })
                .or_insert_with(|| Server::new(login));
        }
        self.held.insert(lead, held);
        self.timeline_mut(lead);
        if let Some(first) = first {
            let shown = self.queued_item(lead, &first, FOR_MEMORY);
            self.timeline_events(vec![(lead, TimelineEvent::Upsert { item: shown })]);
        }
        self.save(lead);
        worktrees::finished(&self.db, &path, &mut record);
        info!(agent = %lead, path = %path.display(), "made a worktree for the agent");
        if let Some(said) = said {
            self.notice_at(lead, NoticeLevel::Info, &said);
        }
        self.tree_there(lead, &missed, setup);
        ActionOutcome::Started { agent: lead }
    }

    /// An agent's worktree is there with its files: puts the project's
    /// skills in, then runs `setup`, or lets the agent go when there's none.
    fn tree_there(&mut self, lead: AgentId, missed: &[String], setup: Option<String>) {
        if let Some(held) = self.held.get(&lead) {
            let place = self.place(held);
            // An agent starts even when its skills couldn't be put in.
            if let Err(err) = crate::skills::deliver::ensure(&place) {
                warn!(%err, cwd = %place.cwd.display(), "couldn't put the project's skills in");
            }
        }
        if !missed.is_empty() {
            let message = format!(
                "These files didn't come along to the agent's worktree: {}.",
                missed.join(", ")
            );
            self.notice(lead, &message);
        }
        match setup {
            Some(command) => self.run_setup(lead, command),
            None => self.worktree_ready(lead),
        }
    }

    /// The setup command that a worktree of a project in `workspace` gets.
    /// It runs as you, outside any sandbox, and would run what's in the
    /// files, as `pnpm install` does. So one with files from another device
    /// gets none, and the agent hears that it can run it.
    fn setup_for(&self, record: &Record, workspace: WorkspaceId) -> Option<String> {
        let setup = self.project_worktrees(workspace).setup;
        setup.filter(|_| record.came.is_none())
    }

    /// Runs a worktree's setup command at its top, in a fresh shell.
    fn run_setup(&mut self, lead: AgentId, command: String) {
        let Some(worktree) = self.worktree_of(lead) else {
            return;
        };
        worktree.setup = Some(WorktreeSetup::Running);
        worktree.terminal = None;
        let cwd = worktree.path.clone();
        self.save(lead);
        self.publish(lead);
        let key = internal_key();
        self.worktrees.opening.insert(key, lead);
        self.terminals.open(OpenRequest {
            key,
            agent: lead,
            kind: TerminalKind::Run {
                command,
                private: false,
            },
            cwd,
            cols: SETUP_SIZE.0,
            rows: SETUP_SIZE.1,
            opener: Opener::App,
            conn: u64::MAX,
        });
    }

    /// Hears that a terminal opened, or why it didn't, in case it's a
    /// setup command's.
    pub(super) fn setup_opened(&mut self, key: IdempotencyKey, opened: Result<TerminalId, &str>) {
        let Some(lead) = self.worktrees.opening.remove(&key) else {
            return;
        };
        match opened {
            Ok(terminal) => {
                if let Some(worktree) = self.worktree_of(lead) {
                    worktree.terminal = Some(terminal);
                    self.save(lead);
                }
            }
            Err(reason) => {
                let why = format!("couldn't start: {reason}");
                self.setup_over(lead, WorktreeSetup::Failed, Some(&why));
            }
        }
    }

    /// Hears that a `!` run of `lead`'s ended with `code`, or without
    /// saying, in case it's its setup command.
    pub(super) fn setup_ended(&mut self, lead: AgentId, terminal: TerminalId, code: Option<i32>) {
        if self
            .worktree_of(lead)
            .is_none_or(|worktree| worktree.terminal != Some(terminal))
        {
            return;
        }
        match code {
            Some(0) => self.setup_over(lead, WorktreeSetup::Done, None),
            Some(code) => {
                let why = format!("failed with exit code {code}");
                self.setup_over(lead, WorktreeSetup::Failed, Some(&why));
            }
            None => self.setup_over(
                lead,
                WorktreeSetup::Failed,
                Some("was stopped before it finished"),
            ),
        }
    }

    /// Lets an agent go ahead before its setup command ended, as you
    /// asked. Returns false when it doesn't wait for one.
    pub(super) fn skip_setup(&mut self, lead: AgentId) -> bool {
        if !self.setting_up(lead) {
            return false;
        }
        self.setup_over(lead, WorktreeSetup::Skipped, None);
        true
    }

    /// Ends the wait for a setup command, says what went wrong, and lets
    /// the agent go. One you let go ahead keeps that.
    fn setup_over(&mut self, lead: AgentId, setup: WorktreeSetup, wrong: Option<&str>) {
        if !self.setting_up(lead) {
            return;
        }
        if let Some(worktree) = self.worktree_of(lead) {
            worktree.setup = Some(setup);
        }
        if let Some(wrong) = wrong {
            let message = format!(
                "The setup command for this agent's worktree {wrong}. The agent started without it."
            );
            self.notice(lead, &message);
        }
        self.save(lead);
        self.publish(lead);
        self.worktree_ready(lead);
    }

    /// Starts an agent whose worktree is ready, with the messages that
    /// waited. One you stopped meanwhile stays stopped.
    fn worktree_ready(&mut self, lead: AgentId) {
        if self
            .held
            .get(&lead)
            .is_some_and(|held| held.paused.is_none())
        {
            self.revive(lead);
        }
    }

    /// Whether the agent's setup command runs.
    fn setting_up(&self, lead: AgentId) -> bool {
        self.held
            .get(&lead)
            .and_then(|held| held.worktree.as_ref())
            .is_some_and(|worktree| worktree.setup == Some(WorktreeSetup::Running))
    }

    fn worktree_of(&mut self, lead: AgentId) -> Option<&mut HeldWorktree> {
        self.held.get_mut(&lead)?.worktree.as_mut()
    }

    /// Whether an agent can't start yet, since its worktree is being set
    /// up, removed or made again.
    pub(super) fn awaits_worktree(&self, lead: AgentId) -> bool {
        self.setting_up(lead)
            || self
                .held
                .get(&lead)
                .is_some_and(|held| held.guest.is_none() && self.going(&held.cwd).is_some())
    }

    /// Whether the agent's worktree went and can come back.
    pub(super) fn worktree_went(&self, lead: AgentId) -> bool {
        let held = self.held.get(&lead);
        let Some(worktree) = held.and_then(|held| held.worktree.as_ref()) else {
            return false;
        };
        // While its own is still held, one in that folder is another agent's.
        // Otherwise you brought it back yourself.
        worktrees::went(&worktree.path)
            || (worktree.went && hold::held_from(&self.db, &worktree.path, lead).is_some())
    }

    /// Whether a start of the agent's CLI has to wait. One whose worktree
    /// went gets it made again first.
    pub(super) fn holds_for_worktree(&mut self, lead: AgentId) -> bool {
        if self.awaits_worktree(lead) {
            return true;
        }
        if !self.worktree_went(lead) {
            return false;
        }
        self.make_again(lead);
        true
    }

    /// Queues your message to an agent whose worktree isn't ready, shown
    /// as a queued one until it goes. Returns false when nothing keeps it.
    pub(super) fn waits_for_worktree(
        &mut self,
        key: IdempotencyKey,
        lead: AgentId,
        message: &Message,
    ) -> bool {
        let went = self.worktree_went(lead) && !self.awaits_worktree(lead);
        if !went && !self.awaits_worktree(lead) {
            return false;
        }
        self.owner_words.reached(key, lead);
        let item = self.queued_item(lead, message, FOR_MEMORY);
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
        self.unpause(lead, false);
        self.message_sent(lead);
        if went {
            self.make_again(lead);
        }
        true
    }

    /// Makes an agent's worktree again, off the loop.
    fn make_again(&mut self, lead: AgentId) {
        let Some(worktree) = self.worktree_of(lead) else {
            return;
        };
        worktree.setup = None;
        worktree.terminal = None;
        let path = worktree.path.clone();
        if let Some(held) = self.held.get_mut(&lead) {
            held.fault = None;
        }
        self.worktrees.busy.insert(path.clone());
        self.publish(lead);
        let kept = self.worktrees_kept(lead);
        let (db, tx) = (self.db.clone(), self.tx.clone());
        tokio::spawn(async move {
            let made = worktrees::again(&db, &path, &kept, lead).await;
            let later = Later::Again { lead, path, made };
            let _ = tx.send(Input::Worktree(Box::new(later)));
        });
    }

    /// An agent's worktree is there again, or isn't. The setup command runs
    /// in one that was made again, since what it made went with the folder,
    /// and not in one that came back whole, where it could undo the agent's
    /// own changes.
    fn made_again(&mut self, lead: AgentId, path: &Path, made: Result<Again, String>) {
        self.worktrees.busy.remove(path);
        if !self.held.contains_key(&lead) {
            return;
        }
        match made {
            Ok(again) => {
                let whole = again.whole;
                info!(agent = %lead, path = %path.display(), whole, "the agent's worktree is back");
                let workspace = self.held.get(&lead).map(|held| held.agent.workspace);
                let setup = workspace
                    .filter(|_| !whole)
                    .zip(again.record.as_ref())
                    .and_then(|(workspace, record)| self.setup_for(record, workspace));
                if let Some(held) = self.held.get_mut(&lead) {
                    match again.record {
                        Some(record) => {
                            held.branch = Some(record.branch);
                            if let Some(worktree) = &mut held.worktree {
                                worktree.went = false;
                            }
                        }
                        // MaxHQ only gave it back, and has no say over it.
                        None => held.worktree = None,
                    }
                }
                if let Some(said) = again.said {
                    self.notice(lead, &said);
                }
                self.tree_there(lead, &again.missed, setup);
            }
            Err(reason) => {
                // Its messages stay queued, and another one tries again.
                if let Some(held) = self.held.get_mut(&lead) {
                    held.fault = Some(format!(
                        "couldn't make the agent's worktree again: {reason}"
                    ));
                }
                self.save(lead);
                self.publish(lead);
            }
        }
    }

    /// Deletes a lead agent, and its worktree with `worktree` when nothing
    /// would be lost with it. Without, the worktree stays until you say so,
    /// as you were told, whoever made it. Returns the outcome, or none when
    /// that comes once the worktree went or stayed.
    pub(super) fn deleted(
        &mut self,
        key: IdempotencyKey,
        lead: AgentId,
        worktree: bool,
    ) -> Option<ActionOutcome> {
        let tree = worktree.then(|| self.made_here(lead)).flatten();
        if !worktree && let Some(path) = self.checkout_of(lead) {
            clean_up::leave(&self.db, &path);
        }
        let pids = self.pids_of(lead);
        // It has none once it's gone, so its terminals are asked to end now
        // and the removal waits until they have.
        self.delete_lead(lead);
        let Some(path) = tree else {
            return Some(ActionOutcome::Done);
        };
        if let Some(reason) = self.used(&path, None) {
            return Some(ActionOutcome::WorktreeKept {
                path: path.display().to_string(),
                reason,
            });
        }
        self.remove_worktree(lead, path, pids, Some(key));
        None
    }

    /// Removes the worktree of an agent that settled and stopped, when the
    /// device's setting says to.
    pub(super) fn settled_worktree(&mut self, lead: AgentId) {
        let stopped = self
            .held
            .get(&lead)
            .is_some_and(|held| held.paused == Some(PauseReason::ByYou));
        if !stopped
            || !self.device_settings().worktrees.remove_settled
            || self.hub.inbox(lead).settled.is_none()
        {
            return;
        }
        let Some(path) = self.made_here(lead) else {
            return;
        };
        if let Some(reason) = self.used(&path, Some(lead)) {
            info!(agent = %lead, reason, "the settled agent's worktree stays");
            return;
        }
        let repo = self.db.worktree(&path).map(|record| record.repo);
        if repo.is_none_or(|repo| clean_up::is_yours(&self.db, &repo, &path)) {
            info!(agent = %lead, "the settled agent's worktree is yours to say");
            return;
        }
        // An agent started in another's worktree can come back to it too.
        let shared = self.shared_worktree(lead);
        if let Some(held) = self.held.get_mut(&lead)
            && held.worktree.is_none()
        {
            held.worktree = shared;
            self.save(lead);
        }
        let pids = self.pids_of(lead);
        self.remove_worktree(lead, path, pids, None);
    }

    /// Removes a worktree off the loop once `lead`'s terminals ended, with
    /// `key` waiting for how it went.
    fn remove_worktree(
        &mut self,
        lead: AgentId,
        path: PathBuf,
        pids: Vec<u32>,
        key: Option<IdempotencyKey>,
    ) {
        self.worktrees.busy.insert(path.clone());
        let (db, unsaved, tx) = (self.db.clone(), self.unsaved.clone(), self.tx.clone());
        let hub = self.hub.clone();
        let agents = self.agents_in(&path);
        tokio::spawn(async move {
            let ended = async {
                while has_terminal(&hub, lead) {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
            };
            let removed = match tokio::time::timeout(worktrees::END_WITHIN, ended).await {
                Ok(()) => worktrees::remove(&db, unsaved, &path, &pids, agents).await,
                Err(_) => Removed::Kept(TERMINAL.to_owned()),
            };
            let later = Later::Removed { key, path, removed };
            let _ = tx.send(Input::Worktree(Box::new(later)));
        });
    }

    /// A worktree was removed or stayed. An agent you wrote to meanwhile
    /// goes on, in the one that's there or in one made again.
    fn worktree_removed(&mut self, key: Option<IdempotencyKey>, path: &Path, removed: Removed) {
        self.worktrees.busy.remove(path);
        let inside = self.agents_in(path);
        let outcome = match removed {
            Removed::Gone => {
                info!(path = %path.display(), "removed an agent's worktree");
                for lead in &inside {
                    if let Some(worktree) = self.worktree_of(*lead) {
                        worktree.went = true;
                    }
                    self.save(*lead);
                }
                // Its record stays while an agent can come back to it.
                if inside.is_empty() {
                    if let Err(err) = self.db.remove_worktree(path) {
                        warn!(%err, path = %path.display(), "couldn't forget the worktree");
                    }
                    self.hub.forget_worktree(path);
                }
                ActionOutcome::Done
            }
            Removed::Kept(reason) => {
                info!(path = %path.display(), reason, "the agent's worktree stays");
                ActionOutcome::WorktreeKept {
                    path: path.display().to_string(),
                    reason,
                }
            }
        };
        if let Some(key) = key {
            self.finish(key, Outcome::Action(outcome));
        }
        for lead in inside {
            if self.has_queued(lead) {
                self.worktree_ready(lead);
            }
        }
    }

    /// The agents that run in the worktree at `path`, working or not.
    fn agents_in(&self, path: &Path) -> Vec<AgentId> {
        (self.held.values())
            .filter(|held| held.guest.is_none() && is_in(&held.cwd, path))
            .map(|held| held.agent.id)
            .collect()
    }

    /// Why something else uses the worktree at `path`, or none. `lead` is
    /// the agent it would go with. Any other agent in it counts, working or
    /// not, since it can come back.
    fn used(&self, path: &Path, lead: Option<AgentId>) -> Option<String> {
        if self.going(path).is_some() {
            return Some("MaxHQ is already working on it.".to_owned());
        }
        let held = self.held.values().any(|held| {
            Some(held.agent.id) != lead && held.guest.is_none() && is_in(&held.cwd, path)
        });
        let outside = self.hub.leads().iter().any(|agent| {
            let here = || match self.hub.get(&EntityKey::Workspace(agent.workspace)) {
                Some(Entity::Workspace(workspace)) => match workspace.location {
                    WorkspaceLocation::Folder { path: folder } => is_in(Path::new(&folder), path),
                    WorkspaceLocation::Container { .. } => false,
                },
                _ => false,
            };
            Some(agent.id) != lead && !self.held.contains_key(&agent.id) && here()
        });
        if held || outside {
            return Some("Another agent uses it.".to_owned());
        }
        lead.is_some_and(|lead| has_terminal(&self.hub, lead))
            .then(|| TERMINAL.to_owned())
    }

    /// The worktree `maxd` made that the agent runs in, if it does.
    fn made_here(&self, lead: AgentId) -> Option<PathBuf> {
        let held = self.held.get(&lead).filter(|held| held.guest.is_none())?;
        held.cwd
            .ancestors()
            .find(|path| self.db.worktree(path).is_some())
            .map(Path::to_path_buf)
    }

    /// The worktree the agent runs in, whoever made it, while it's there.
    fn checkout_of(&self, lead: AgentId) -> Option<PathBuf> {
        let held = self.held.get(&lead).filter(|held| held.guest.is_none())?;
        let root = find_checkout(&held.cwd)?.root;
        // A main checkout has a folder there.
        root.join(".git").is_file().then_some(root)
    }

    /// The worktree `maxd` made that the agent runs in, for an agent it
    /// wasn't made for: with no setup command of its own.
    pub(super) fn shared_worktree(&self, lead: AgentId) -> Option<HeldWorktree> {
        let path = self.made_here(lead)?;
        let repo = self.db.worktree(&path)?.repo;
        Some(HeldWorktree {
            path,
            repo,
            setup: None,
            terminal: None,
            went: false,
        })
    }

    /// The process an agent's own CLI runs as, which may still be ending.
    fn pids_of(&self, lead: AgentId) -> Vec<u32> {
        let session: Option<SessionId> = self
            .held
            .get(&lead)
            .filter(|held| held.own_process())
            .and_then(|held| held.session);
        session
            .and_then(|session| self.holds.get(&session))
            .and_then(|hold| hold.pid)
            .into_iter()
            .collect()
    }

    /// Why an agent can't start in `cwd`, when that's in a worktree being
    /// removed or made again.
    pub(super) fn going(&self, cwd: &Path) -> Option<&'static str> {
        (self.worktrees.busy.iter())
            .any(|path| is_in(cwd, path))
            .then_some(GOING)
    }

    /// Clears what a `maxd` that stopped left of worktrees, and goes on
    /// with the setup commands that hadn't started.
    pub(super) async fn restore_worktrees(&mut self) {
        let used: HashSet<PathBuf> = self
            .held
            .values()
            .filter_map(|held| Some(held.worktree.as_ref()?.path.clone()))
            .collect();
        worktrees::clean_up(&self.db, |path| used.contains(path)).await;
        // A Codex agent whose setup ended just before `maxd` did has no
        // thread yet, and nothing else starts one.
        let ready: Vec<AgentId> = self
            .held
            .values()
            .filter(|held| {
                held.vendor() == Vendor::Codex
                    && held.vendor_session.is_empty()
                    && held.worktree.is_some()
                    && held.fault.is_none()
            })
            .map(|held| held.agent.id)
            .collect();
        for lead in ready {
            if !self.setting_up(lead) && self.has_queued(lead) {
                self.worktree_ready(lead);
            }
        }
        let waiting: Vec<AgentId> = self
            .held
            .values()
            .filter(|held| {
                (held.worktree.as_ref()).is_some_and(|worktree| {
                    worktree.setup == Some(WorktreeSetup::Running) && worktree.terminal.is_none()
                })
            })
            .map(|held| held.agent.id)
            .collect();
        for lead in waiting {
            match self.worktrees_kept(lead).setup {
                Some(command) => self.run_setup(lead, command),
                None => self.setup_over(lead, WorktreeSetup::Skipped, None),
            }
        }
    }

    /// Ends the wait for each setup command whose terminal went without
    /// the manager hearing, such as one that a crash of the device took.
    pub(super) fn check_setups(&mut self) {
        let lost: Vec<(AgentId, TerminalId)> = self
            .held
            .values()
            .filter_map(|held| {
                let worktree = held.worktree.as_ref()?;
                let terminal = worktree
                    .terminal
                    .filter(|_| worktree.setup == Some(WorktreeSetup::Running))?;
                let here = self.hub.get(&EntityKey::Terminal(terminal)).is_some();
                (!here).then_some((held.agent.id, terminal))
            })
            .collect();
        for (lead, terminal) in lost {
            self.setup_ended(lead, terminal, None);
        }
    }

    /// What clients see of the worktree an agent runs in.
    pub(super) fn shown_worktree(held: &Held) -> Option<Box<AgentWorktree>> {
        let worktree = held.worktree.as_ref()?;
        Some(Box::new(AgentWorktree {
            path: worktree.path.display().to_string(),
            repo: worktree.repo.display().to_string(),
            setup: worktree.setup,
        }))
    }

    /// Removes a worktree no agent got, off the loop.
    fn discard(&self, tree: Tree) {
        let db = self.db.clone();
        tokio::spawn(async move { worktrees::discard(&db, &tree.path, &tree.record).await });
    }

    /// What a project's new worktrees get, as its settings on this device
    /// have it.
    pub(super) fn project_worktrees(&self, workspace: WorkspaceId) -> ProjectWorktrees {
        self.workspace_settings(workspace)
            .map(|settings| settings.worktrees)
            .unwrap_or_default()
    }

    /// The same for the project a held agent is in.
    pub(super) fn worktrees_kept(&self, lead: AgentId) -> ProjectWorktrees {
        self.held
            .get(&lead)
            .map(|held| self.project_worktrees(held.agent.workspace))
            .unwrap_or_default()
    }

    /// Notes that an agent is done with the worktrees at `paths`, for the
    /// list of what could be cleaned up. A container's worktrees aren't in
    /// it.
    pub(super) fn worktree_done(&self, reply: Reply, agent: Option<AgentId>, paths: Vec<String>) {
        let held = agent.and_then(|agent| self.held.get(&self.lead_of(agent)));
        let Some(held) = held.filter(|held| held.guest.is_none()) else {
            let only = "Only an agent that works in a folder of this device can say that.";
            return super::tools::shown(&self.tx, reply, Err(only.to_owned()));
        };
        let (folder, tx) = (held.cwd.clone(), self.tx.clone());
        tokio::spawn(async move {
            let noted = clean_up::done_with(folder, paths).await;
            super::tools::shown(&tx, reply, noted.map(crate::drive::ToolResult::Text));
        });
    }

    /// Reserves the worktree at `path` for a clean-up, as for a removal of
    /// the manager's own: nothing starts in it, and messages to its agents
    /// wait. Says why not when an agent works in it or could any moment.
    pub(super) fn take_folder(&mut self, path: &Path) -> Result<(), String> {
        let taken = |busy: &PathBuf| is_in(busy, path) || is_in(path, busy);
        if self.worktrees.busy.iter().any(taken) {
            return Err("MaxHQ is already working on it.".to_owned());
        }
        let inside: Vec<AgentId> = (self.held.values())
            .filter(|held| held.guest.is_none() && is_in(&held.cwd, path))
            .map(|held| held.agent.id)
            .collect();
        for lead in &inside {
            let rests = self.hub.inbox(*lead).settled.is_some()
                && !self.has_queued(*lead)
                && !self.setting_up(*lead)
                && self.pids_of(*lead).is_empty()
                && !has_terminal(&self.hub, *lead);
            if !rests {
                return Err("An agent works in it.".to_owned());
            }
        }
        // One started in another's worktree can come back to it too.
        for lead in inside {
            // One that a CLI made comes back to it for as long as it's held.
            let shared = self.shared_worktree(lead).or_else(|| {
                Some(HeldWorktree {
                    path: path.to_owned(),
                    repo: main_checkout(path)?,
                    setup: None,
                    terminal: None,
                    went: true,
                })
            });
            if let Some(held) = self.held.get_mut(&lead)
                && held.worktree.is_none()
                && shared.is_some()
            {
                held.worktree = shared;
                self.save(lead);
            }
        }
        self.worktrees.busy.insert(path.to_owned());
        Ok(())
    }

    /// Gives back a worktree that a clean-up reserved, whether it's still
    /// there or not. An agent you wrote to meanwhile goes on.
    pub(super) fn give_folder(&mut self, path: &Path) {
        self.worktrees.busy.remove(path);
        if !worktrees::went(path) {
            // It stayed, so what a CLI made there is no worktree of MaxHQ's.
            for lead in self.agents_in(path) {
                if let Some(held) = self.held.get_mut(&lead)
                    && held.worktree.as_ref().is_some_and(|one| one.went)
                    && worktrees::record_at(&self.db, path).is_none()
                {
                    held.worktree = None;
                    self.save(lead);
                }
            }
        }
        let waiting: Vec<AgentId> = (self.held.values())
            .filter(|held| held.guest.is_none() && is_in(&held.cwd, path))
            .map(|held| held.agent.id)
            .filter(|lead| self.has_queued(*lead))
            .collect();
        for lead in waiting {
            self.worktree_ready(lead);
        }
    }

    /// The name of the project a workspace belongs to.
    pub(super) fn project_name(&self, workspace: WorkspaceId) -> String {
        let project = match self.hub.get(&EntityKey::Workspace(workspace)) {
            Some(Entity::Workspace(workspace)) => workspace.project,
            _ => None,
        };
        match project.and_then(|project| self.hub.get(&EntityKey::Project(project))) {
            Some(Entity::Project(project)) => project.name,
            _ => "project".to_owned(),
        }
    }
}

/// Whether a terminal of the agent's still runs.
fn has_terminal(hub: &Hub, lead: AgentId) -> bool {
    let running = hub.pick(|entity| match entity {
        Entity::Terminal(terminal) => {
            (terminal.agent == lead && terminal.status == TerminalStatus::Running).then_some(())
        }
        _ => None,
    });
    !running.is_empty()
}
