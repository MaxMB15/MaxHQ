// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! The state every observer writes to and every client connection reads.
//!
//! Observers report what they see, and the hub keeps the rules that span
//! them: it creates the project and workspace for each folder an agent runs
//! in, it turns a finished turn you haven't looked at into
//! [`Activity::DoneUnread`], and it shows each agent's inbox, which the
//! session manager keeps. Every change goes out to subscribers as one
//! numbered delta.
//!
//! The session manager writes the agents it holds through
//! [`Hub::apply_held`]. From then on the hub drops what observers report
//! about those agents, since an observer that finds a held CLI's session
//! files would otherwise report it again as one you started yourself. It
//! drops what observers report about agents you deleted for good, for the
//! same reason. It drops what they report about a held lead's sub-agent
//! that ended, too, until the sub-agent does something again: Claude Code
//! marks a sub-agent's files finished only when it completes, so one that
//! was stopped or killed would come back as running for as long as its
//! lead's CLI runs. See [`Hub::sub_ended`].
//!
//! A session you started in a terminal stays once its CLI ends there, as an
//! ended agent MaxHQ can continue, until it runs again, MaxHQ holds it, or
//! you settle or delete it. See [`Hub::replace_sessions`].

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use maxhq_core::forge::{Forge, RepoRef};
use maxhq_core::fs_ext;
use maxhq_core::git::{find_checkout, main_checkout, normalize_remote, Checkout};
use maxhq_core::names;
use maxhq_core::notify::audience;
use maxhq_core::store::Store;
use maxhq_protocol::clis::CliUpdates;
use maxhq_protocol::ids::{AccountId, AgentId, InstanceId, ProjectId, WorkspaceId};
use maxhq_protocol::model::{
    Account, Activity, Agent, AgentLink, CloneProgress, Control, Device, DeviceSettings, Inbox,
    MainFolder, PermissionMode, Project, ResetNotice, Tool, UpdateMark, Usage, Vendor, Workspace,
    WorkspaceLocation, DEFAULT_CHAT_GAP_MINUTES, DEFAULT_HISTORY_MIB, DEFAULT_IDLE_RELEASE_MINUTES,
    DEFAULT_MEMORY_ITEMS, DEFAULT_RESET_NOTICE_HOURS,
};
use maxhq_protocol::notify::{AgentNotify, NotifyLevel, StarterNote};
use maxhq_protocol::pulls::{PullKey, PullLink};
use maxhq_protocol::slash::{AgentCommands, SlashCommand};
use maxhq_protocol::state::{Change, Delta, Entity, EntityKey, Seq, Snapshot};
use maxhq_protocol::time::Timestamp;
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};

use crate::db::Db;
use crate::model_lists::ModelList;
use crate::observe::hush;

/// How many deltas the hub keeps for clients that reconnect.
pub const KEEP_DELTAS: usize = 4096;

/// How long after a sub-agent ended its files may still change from its
/// end, as when its CLI writes the note that it was interrupted just after
/// saying so. A change later than this means it runs again.
const ENDED_SLACK_MS: u64 = 10_000;

/// The most ended sub-agents the hub remembers. Past it the oldest half
/// goes, which only lets an observer show those again if their files
/// still say they run.
const MAX_ENDED_SUBS: usize = 4096;

/// What a client asked `maxd` to do, for the task that does it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    /// Check usage now, for one account or all of them.
    RefreshUsage(Option<AccountId>),
    /// Another version of a CLI is installed on this device, so ask it
    /// which models it has.
    CliChanged(Tool),
    /// A client opened its usage view, so list when banked resets expire
    /// unless that was read lately.
    UsageOpened,
}

/// A lead agent's activity changed, as its observer or the session manager
/// reported it.
#[derive(Clone, Debug, PartialEq)]
pub struct Moved {
    /// The agent.
    pub agent: AgentId,
    /// What it was doing, or none the first time this run sees it.
    pub from: Option<Activity>,
    /// What it does now.
    pub to: Activity,
    /// Its last activity, as reported with the change.
    pub at: Timestamp,
}

/// A notification for the agent that started the one it's about, which
/// asked to hear it.
#[derive(Clone, Debug, PartialEq)]
pub struct StarterAlert {
    /// The agent it's about.
    pub agent: AgentId,
    /// The notification, as you would have seen it.
    pub note: StarterNote,
}

/// An observer's promise to say once it has reported everything it
/// watches. Until every observer has, an agent missing from the hub may
/// only not be seen yet. One dropped before it's kept never counts.
pub struct FirstPass(Option<Hub>);

impl FirstPass {
    /// Says the observer has reported everything it watches. Only the
    /// first call counts.
    pub fn done(&mut self) {
        if let Some(hub) = self.0.take()
            && let Some(left) = &mut hub.lock().first_passes
        {
            *left = left.saturating_sub(1);
        }
    }
}

/// A cheap handle to the shared state. Clone it into every task.
#[derive(Clone)]
pub struct Hub {
    inner: Arc<Inner>,
}

struct Inner {
    device: Device,
    instance: InstanceId,
    state: Mutex<State>,
    deltas: broadcast::Sender<Delta>,
    commands: broadcast::Sender<Command>,
    /// The folders that hold only throwaway work, once
    /// [`Hub::scratch_folders`] named them.
    scratch: OnceLock<Vec<PathBuf>>,
}

struct State {
    store: Store,
    /// When you last looked at each agent.
    seen: HashMap<AgentId, Timestamp>,
    /// Each agent's activity as its observer reported it, before the
    /// done-unread rule.
    reported: HashMap<AgentId, Activity>,
    /// The workspace for each folder already located.
    folders: HashMap<String, WorkspaceId>,
    /// The worktrees made for agents here, each with the folder that stands
    /// for its project.
    worktrees: HashMap<PathBuf, String>,
    /// The projects only a clone from an address brought here, until one is
    /// done.
    only_cloned: HashSet<ProjectId>,
    /// Agents the session manager holds.
    held: HashSet<AgentId>,
    /// Agents you deleted, which observers never bring back.
    deleted: HashSet<AgentId>,
    /// Sub-agents of held leads that ended, with when. Observers bring one
    /// back only once it did something after that.
    ended_subs: HashMap<AgentId, Timestamp>,
    /// Sessions you started in a terminal that ended there, kept outside
    /// every observer's scope.
    ended: HashSet<AgentId>,
    /// Where those are kept across restarts, once `maxd` says. None in
    /// tests that don't need it.
    ended_db: Option<Db>,
    /// Agents whose CLI stops once its turn in your terminal ends, so
    /// MaxHQ takes them over, as the session manager keeps them.
    taking_over: HashSet<AgentId>,
    /// Each lead agent's newest update you haven't looked at, which shows
    /// on it until you do.
    updates: HashMap<AgentId, UpdateMark>,
    /// What CLIs reported about each account, and the models stored from
    /// before a restart. The usage checks report accounts without it, so
    /// the hub puts it back.
    from_clis: HashMap<AccountId, FromCli>,
    /// Each account's banked resets as last read, and when. A reading
    /// that doesn't say, such as a rollout's, shows this count.
    reset_credits: HashMap<AccountId, (Timestamp, u32)>,
    /// When each account's banked resets expire, as last listed. A reading
    /// that doesn't list them shows these while its count is the same.
    reset_expiry: HashMap<AccountId, Listed>,
    /// The last notice sent before one of each account's banked resets
    /// expires, in this run, which its account shows.
    reset_notices: HashMap<AccountId, ResetNotice>,
    /// Where each account's models are kept across restarts, once `maxd`
    /// says. None in tests that don't need it.
    models_db: Option<Db>,
    /// Each agent's inbox, as the session manager keeps it. An agent
    /// without one has the default.
    inboxes: HashMap<AgentId, Inbox>,
    /// Each agent's PR links, as the session manager keeps them.
    pulls: HashMap<AgentId, Vec<PullLink>>,
    /// The names you gave agents, as the session manager keeps them.
    names: HashMap<AgentId, Named>,
    /// Where each lead agent's change of activity goes, once the session
    /// manager watches.
    moves: Option<mpsc::UnboundedSender<Moved>>,
    /// Where notifications for the agents that started others go, once the
    /// session manager watches.
    starters: Option<mpsc::UnboundedSender<StarterAlert>>,
    /// The agents whose last prompt didn't get to the agent that started
    /// them, on another device.
    unreached: HashSet<AgentId>,
    /// Whether every agent MaxHQ holds is back since `maxd` started. Before
    /// that, one that's missing may only not be back yet.
    restored: bool,
    /// How many observers have yet to report everything they watch. None
    /// when no observer runs, and then no agent is known to be gone.
    first_passes: Option<usize>,
    /// The folders of live sessions that aren't shown, or none when that
    /// can't be told.
    unshown: Option<Vec<PathBuf>>,
}

/// A terminal session that ended, as kept across restarts.
#[derive(Serialize, Deserialize)]
struct Ended {
    agent: Agent,
    /// The folder it ran in, whose workspace shows again with it.
    folder: Option<String>,
}

/// A name you gave an agent, which stands over the title its CLI or
/// observer reports.
struct Named {
    name: String,
    /// The title last reported under the name, which shows again once you
    /// clear it. None until the agent is reported.
    reported: Option<String>,
}

/// What a CLI reported about its account.
#[derive(Default)]
struct FromCli {
    models: ModelList,
    usage: Option<Usage>,
}

/// The expiry dates of an account's banked resets, as one reading listed
/// them.
struct Listed {
    /// When that reading was made.
    at: Timestamp,
    /// How many were banked then.
    count: u32,
    /// When each expires, as [`Usage::reset_credit_expiry`] has it.
    expiry: Vec<Option<Timestamp>>,
}

/// A client's starting point: the state it lacks, then every later delta.
pub struct Subscription {
    /// Either the deltas after the client's `since`, or a snapshot.
    pub start: Start,
    /// Every delta after `start`.
    pub deltas: broadcast::Receiver<Delta>,
}

/// What a subscriber gets first.
pub enum Start {
    /// The deltas the client is missing, oldest first. May be empty.
    Deltas(Vec<Delta>),
    /// The whole state.
    Snapshot(Snapshot),
}

impl Hub {
    /// A hub holding only this device. `seen` restores when you last looked
    /// at each agent, from the previous run.
    pub fn new(device: Device, seen: HashMap<AgentId, Timestamp>) -> Self {
        let (deltas, _) = broadcast::channel(1024);
        let (commands, _) = broadcast::channel(64);
        let mut store = Store::new(KEEP_DELTAS);
        // The defaults, until `maxd` applies the settings it stored.
        let settings = default_settings(&device);
        store.apply([
            Change::Upsert {
                value: Entity::Device(device.clone()),
            },
            Change::Upsert {
                value: Entity::DeviceSettings(settings),
            },
        ]);
        Self {
            inner: Arc::new(Inner {
                device,
                instance: InstanceId::generate(),
                state: Mutex::new(State {
                    store,
                    seen,
                    reported: HashMap::new(),
                    folders: HashMap::new(),
                    worktrees: HashMap::new(),
                    only_cloned: HashSet::new(),
                    held: HashSet::new(),
                    deleted: HashSet::new(),
                    ended_subs: HashMap::new(),
                    ended: HashSet::new(),
                    ended_db: None,
                    taking_over: HashSet::new(),
                    updates: HashMap::new(),
                    from_clis: HashMap::new(),
                    reset_credits: HashMap::new(),
                    reset_expiry: HashMap::new(),
                    reset_notices: HashMap::new(),
                    models_db: None,
                    inboxes: HashMap::new(),
                    pulls: HashMap::new(),
                    names: HashMap::new(),
                    moves: None,
                    starters: None,
                    unreached: HashSet::new(),
                    restored: false,
                    first_passes: None,
                    unshown: Some(Vec::new()),
                }),
                deltas,
                commands,
                scratch: OnceLock::new(),
            }),
        }
    }

    /// The device this `maxd` runs on.
    pub fn device(&self) -> &Device {
        &self.inner.device
    }

    /// This run of `maxd`.
    pub fn instance(&self) -> InstanceId {
        self.inner.instance
    }

    /// The current version.
    #[cfg(test)]
    pub fn seq(&self) -> Seq {
        self.lock().store.seq()
    }

    /// The whole state now.
    pub fn snapshot(&self) -> Snapshot {
        self.lock().store.snapshot()
    }

    /// The entity with this key, as it is now.
    pub fn get(&self, key: &EntityKey) -> Option<Entity> {
        self.lock().store.get(key).cloned()
    }

    /// The project a workspace is in, if any.
    pub fn project_of(&self, workspace: WorkspaceId) -> Option<ProjectId> {
        match self.get(&EntityKey::Workspace(workspace)) {
            Some(Entity::Workspace(workspace)) => workspace.project,
            _ => None,
        }
    }

    /// Starts a subscriber from `since`. The start and the receiver are
    /// taken together under the lock, so no delta falls between them.
    pub fn subscribe(&self, since: Option<Seq>) -> Subscription {
        let state = self.lock();
        let deltas = self.inner.deltas.subscribe();
        let start = match since.and_then(|seq| state.store.since(seq)) {
            Some(missing) => Start::Deltas(missing),
            None => Start::Snapshot(state.store.snapshot()),
        };
        Subscription { start, deltas }
    }

    /// Applies an observer's changes in order. Changes to agents the
    /// session manager holds or you deleted, and to their attention events,
    /// are dropped.
    pub fn apply(&self, changes: impl IntoIterator<Item = Change>) {
        let mut state = self.lock();
        let mut kept = Vec::new();
        for change in changes {
            if !state.touches_held(&change) {
                kept.push(state.rewrite(change));
            }
        }
        self.apply_settled(&mut state, kept);
    }

    /// Applies changes to the store, and settles who hears each agent anew
    /// when they have a say in it.
    fn apply_settled(&self, state: &mut State, changes: Vec<Change>) {
        let settles = changes.iter().any(|change| state.settles_notify(change));
        let delta = state.store.apply(changes);
        self.publish(delta);
        if settles {
            self.settle(state);
        }
    }

    /// Settles who hears each agent anew.
    fn settle(&self, state: &mut State) {
        let changes = state.settle_notify();
        let delta = state.store.apply(changes);
        self.publish(delta);
    }

    /// Applies the session manager's changes in order. An agent upserted
    /// here is held from then on, until it's removed here.
    pub fn apply_held(&self, changes: impl IntoIterator<Item = Change>) {
        let mut state = self.lock();
        let mut changes: Vec<Change> = changes
            .into_iter()
            .map(|change| {
                match &change {
                    Change::Upsert {
                        value: Entity::Agent(agent),
                    } => {
                        state.held.insert(agent.id);
                        state.forget_ended(agent.id);
                        state.ended_subs.remove(&agent.id);
                    }
                    Change::Remove {
                        key: EntityKey::Agent(agent),
                    } => {
                        state.held.remove(agent);
                        state.unreached.remove(agent);
                    }
                    _ => {}
                }
                state.rewrite(change)
            })
            .collect();
        // An agent's commands go with it.
        let gone: Vec<Change> = changes
            .iter()
            .filter_map(|change| match change {
                Change::Remove {
                    key: EntityKey::Agent(agent),
                } => Some(Change::Remove {
                    key: EntityKey::AgentCommands(*agent),
                }),
                _ => None,
            })
            .collect();
        changes.extend(gone);
        self.apply_settled(&mut state, changes);
    }

    /// Makes the entities `scope` selects exactly `entities`, removing the
    /// rest. See [`Store::replace`]. Held agents and their attention events
    /// are outside every scope, and reports of them, and of agents you
    /// deleted, are dropped.
    pub fn replace(
        &self,
        scope: impl Fn(&Entity) -> bool,
        entities: impl IntoIterator<Item = Entity>,
    ) {
        self.replace_keeping(scope, entities, false);
    }

    /// [`Hub::replace`] for an observer of the sessions you start in a
    /// terminal. A lead session in scope that this pass doesn't report
    /// ended there, so it stays as an ended agent, without its sub-agents
    /// and attention events, until it runs again, MaxHQ holds it, or you
    /// settle or delete it. A session whose process now runs another one
    /// was only replaced, as by `/clear`, and goes.
    pub fn replace_sessions(
        &self,
        scope: impl Fn(&Entity) -> bool,
        entities: impl IntoIterator<Item = Entity>,
    ) {
        self.replace_keeping(scope, entities, true);
    }

    fn replace_keeping(
        &self,
        scope: impl Fn(&Entity) -> bool,
        entities: impl IntoIterator<Item = Entity>,
        keep_ended: bool,
    ) {
        let mut state = self.lock();
        let mut kept = Vec::new();
        for entity in entities {
            if state.drops(&entity) {
                continue;
            }
            if let Entity::Agent(agent) = &entity {
                state.forget_ended(agent.id);
            }
            kept.push(state.rewrite_entity(entity));
        }
        if keep_ended {
            for agent in state.newly_ended(&scope, &kept) {
                state.keep_ended(&agent);
                kept.push(state.rewrite_entity(Entity::Agent(agent)));
            }
        }
        let entities = kept;
        let State {
            store, held, ended, ..
        } = &mut *state;
        let delta = store.replace(
            |entity| scope(entity) && !is_held(held, entity) && !is_ended(ended, entity),
            entities,
        );
        self.publish(delta);
    }

    /// Shows the terminal sessions that ended in earlier runs, and keeps
    /// every later one in `db`. Call it after [`Hub::remember_deleted`] and
    /// before any observer reports.
    pub fn remember_ended(&self, db: Db) {
        let stored: Vec<Ended> = db.ended_outside().unwrap_or_else(|err| {
            tracing::warn!(%err, "couldn't read the ended terminal sessions");
            Vec::new()
        });
        // Its folder shows again first, as an observer would show it.
        for ended in &stored {
            if let Some(folder) = &ended.folder {
                self.locate_folder(Path::new(folder));
            }
        }
        let mut state = self.lock();
        state.ended_db = Some(db);
        let mut changes = Vec::new();
        for Ended { agent, .. } in stored {
            let settled = state
                .inboxes
                .get(&agent.id)
                .is_some_and(|inbox| inbox.settled.is_some());
            let entity = Entity::Agent(agent);
            if settled || state.drops(&entity) {
                state.forget_ended_row(entity.key());
                continue;
            }
            if let Entity::Agent(agent) = &entity {
                state.ended.insert(agent.id);
            }
            changes.push(Change::Upsert {
                value: state.rewrite_entity(entity),
            });
        }
        let delta = state.store.apply(changes);
        self.publish(delta);
    }

    /// Marks an agent as waiting for its turn in your terminal to end, so
    /// MaxHQ takes it over, or clears the mark.
    pub fn set_taking_over(&self, agent: AgentId, on: bool) {
        let mut state = self.lock();
        let changed = if on {
            state.taking_over.insert(agent)
        } else {
            state.taking_over.remove(&agent)
        };
        let current = state.store.get(&EntityKey::Agent(agent)).cloned();
        if changed && let Some(Entity::Agent(mut current)) = current {
            current.taking_over = on;
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
        }
    }

    /// Marks the agent with an update it posted, which shows on it until
    /// you look at it. A newer one takes the place of the last.
    pub fn post_update(&self, agent: AgentId, message: String) {
        let mut state = self.lock();
        let mark = UpdateMark {
            message,
            at: Timestamp::now(),
        };
        state.updates.insert(agent, mark.clone());
        let current = state.store.get(&EntityKey::Agent(agent)).cloned();
        if let Some(Entity::Agent(mut current)) = current {
            current.update = Some(Box::new(mark));
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
        }
    }

    /// Records the models an account's CLI listed, and shows them on the
    /// account once the account is known. A list that differs from the
    /// kept one is stored too. One from an older CLI than the kept one came
    /// from changes nothing: see [`ModelList::replaces`].
    pub fn set_models(&self, account: AccountId, list: ModelList) {
        let mut state = self.lock();
        let kept = &state.from_clis.entry(account).or_default().models;
        if *kept == list || !list.replaces(kept) {
            return;
        }
        if let Some(db) = &state.models_db
            && let Err(err) = db.put_models(account, &list)
        {
            tracing::warn!(%account, %err, "couldn't store the account's models");
        }
        state.from_clis.entry(account).or_default().models = list;
        // What shows now is the last list, which would stand otherwise.
        self.refresh_account_with(&mut state, account, |shown| shown.models.clear());
    }

    /// Has each of `vendor`'s accounts take the next list a CLI gives,
    /// whatever its version, once this device went back to an older CLI.
    /// The one it has stays until then.
    pub fn take_older_models(&self, vendor: Vendor) {
        let accounts = self.pick(|entity| match entity {
            Entity::Account(account) if account.vendor == vendor => Some(account.id),
            _ => None,
        });
        let state = &mut *self.lock();
        for account in accounts {
            let Some(reported) = state.from_clis.get_mut(&account) else {
                continue;
            };
            reported.models.version = None;
            if let Some(db) = &state.models_db
                && let Err(err) = db.put_models(account, &reported.models)
            {
                tracing::warn!(%account, %err, "couldn't store the account's models");
            }
        }
    }

    /// Shows the slash commands an agent's CLI offers, in place of what it
    /// offered before. Nothing shows for an agent you deleted.
    pub fn set_commands(&self, agent: AgentId, commands: Vec<SlashCommand>) {
        let mut state = self.lock();
        if state.deleted.contains(&agent) {
            return;
        }
        let delta = state.store.apply([Change::Upsert {
            value: Entity::AgentCommands(AgentCommands { agent, commands }),
        }]);
        self.publish(delta);
    }

    /// Puts back the models each account's CLI listed before `maxd`
    /// restarted, and stores every later list in `db`. Call it before any
    /// account shows.
    pub fn remember_models(&self, db: Db) {
        let stored = db.models().unwrap_or_else(|err| {
            tracing::warn!(%err, "couldn't read the stored models");
            HashMap::new()
        });
        let mut state = self.lock();
        for (account, models) in stored {
            state.from_clis.entry(account).or_default().models = models;
            self.refresh_account(&mut state, account);
        }
        state.models_db = Some(db);
    }

    /// Hides the agents you deleted in earlier runs. Call it before any
    /// observer reports.
    pub fn remember_deleted(&self, db: &Db) {
        let deleted = db.deleted().unwrap_or_else(|err| {
            tracing::warn!(%err, "couldn't read the deleted agents");
            HashSet::new()
        });
        self.hide_deleted(deleted);
    }

    /// Removes agents you deleted, with their sub-agents and attention
    /// events, and drops what observers report of them from now on. An
    /// agent whose CLI still runs or whose session files stay would
    /// otherwise come back as one you started yourself.
    pub fn hide_deleted(&self, agents: impl IntoIterator<Item = AgentId>) {
        let mut state = self.lock();
        for agent in agents {
            state.forget_ended(agent);
            state.seen.remove(&agent);
            state.reported.remove(&agent);
            state.inboxes.remove(&agent);
            state.pulls.remove(&agent);
            state.names.remove(&agent);
            state.updates.remove(&agent);
            state.deleted.insert(agent);
        }
        let shown: Vec<Change> = state
            .store
            .entities()
            .filter(|entity| is_deleted(&state.deleted, entity))
            .map(|entity| Change::Remove { key: entity.key() })
            .collect();
        let delta = state.store.apply(shown);
        self.publish(delta);
    }

    /// Notes that a held lead's sub-agent ended at `at`, as its driver
    /// says, and takes away what an observer showed of it. An observer's
    /// report of it is dropped from now on, unless the sub-agent did
    /// something since, as one sent a message again does.
    pub fn sub_ended(&self, agent: AgentId, at: Timestamp) {
        let mut state = self.lock();
        if state.held.contains(&agent) {
            return;
        }
        let at = state
            .ended_subs
            .get(&agent)
            .map_or(at, |known| at.max(*known));
        if state.ended_subs.len() >= MAX_ENDED_SUBS && !state.ended_subs.contains_key(&agent) {
            let mut times: Vec<Timestamp> = state.ended_subs.values().copied().collect();
            times.sort_unstable();
            let cut = times[times.len() / 2];
            state.ended_subs.retain(|_, ended| *ended > cut);
        }
        state.ended_subs.insert(agent, at);
        let key = EntityKey::Agent(agent);
        let shown = state
            .store
            .get(&key)
            .is_some_and(|entity| state.ended_sub(entity));
        if shown {
            let delta = state.store.apply([Change::Remove { key }]);
            self.publish(delta);
        }
    }

    /// Whether you deleted the agent.
    pub fn is_deleted(&self, agent: AgentId) -> bool {
        self.lock().deleted.contains(&agent)
    }

    /// The agents you deleted, whose observers may still see them work.
    pub fn deleted(&self) -> HashSet<AgentId> {
        self.lock().deleted.clone()
    }

    /// Forgets an account's models, once the account itself is gone.
    pub fn forget_models(&self, account: AccountId) {
        let mut state = self.lock();
        if let Some(reported) = state.from_clis.get_mut(&account) {
            reported.models = ModelList::default();
        }
        if let Some(db) = &state.models_db
            && let Err(err) = db.remove_models(account)
        {
            tracing::warn!(%account, %err, "couldn't forget the account's models");
        }
    }

    /// Records the rate limits an account's CLI reported, and shows them on
    /// the account once the account is known.
    pub fn set_usage(&self, account: AccountId, usage: Usage) {
        let mut state = self.lock();
        state.from_clis.entry(account).or_default().usage = Some(usage);
        self.refresh_account(&mut state, account);
    }

    /// When an account's CLI last reported its rate limits.
    pub fn usage_reported_at(&self, account: AccountId) -> Option<Timestamp> {
        let state = self.lock();
        let usage = state.from_clis.get(&account)?.usage.as_ref()?;
        Some(usage.checked_at)
    }

    /// Shows on the account that a notice went before one of its banked
    /// resets expires, so the app can show it too.
    pub fn reset_notice_sent(&self, account: AccountId, notice: ResetNotice) {
        let mut state = self.lock();
        state.reset_notices.insert(account, notice);
        self.refresh_account(&mut state, account);
    }

    /// How many resets an account has banked as last read, and when their
    /// expiry dates were last listed and for how many.
    pub fn banked_resets(&self, account: AccountId) -> (Option<u32>, Option<(Timestamp, u32)>) {
        let state = self.lock();
        (
            state.reset_credits.get(&account).map(|(_, count)| *count),
            state
                .reset_expiry
                .get(&account)
                .map(|listed| (listed.at, listed.count)),
        )
    }

    /// Names the folders that hold only throwaway work, such as `/tmp`. A
    /// folder under one is in no project, unless it's a checkout of a
    /// repository with a remote, which is in that one's. Until this is
    /// called no folder is one, as in a test that works in a temp folder.
    pub fn scratch_folders(&self, folders: Vec<PathBuf>) {
        let _ = self.inner.scratch.set(folders);
    }

    fn is_scratch(&self, folder: &Path) -> bool {
        let scratch = self.inner.scratch.get();
        scratch.is_some_and(|roots| roots.iter().any(|root| folder.starts_with(root)))
    }

    /// The workspace for a folder on this device, creating it and its
    /// project the first time. The project comes from the checkout that
    /// holds the folder, or is the folder itself outside any checkout. A
    /// folder MaxHQ is still cloning keeps showing its clone. A folder that
    /// isn't the main one of its checkout brings that one along, so a
    /// project shows its main folder even when agents only ever ran in its
    /// worktrees.
    pub fn locate_folder(&self, folder: &Path) -> WorkspaceId {
        self.locate(folder, false)
    }

    /// Shows a folder whose clone finished as the checkout it now is.
    pub fn cloned(&self, folder: &Path) -> WorkspaceId {
        let workspace = self.locate(folder, true);
        if let Some(project) = self.project_of(workspace) {
            self.lock().only_cloned.remove(&project);
        }
        workspace
    }

    fn locate(&self, folder: &Path, cloned: bool) -> WorkspaceId {
        let key = folder.to_string_lossy().into_owned();
        let device = self.inner.device.id;
        let location = WorkspaceLocation::Folder { path: key.clone() };
        let workspace = names::workspace(device, &location);
        {
            let state = self.lock();
            if let Some(id) = state.folders.get(&key) {
                return *id;
            }
            if !cloned && is_cloning(state.store.get(&EntityKey::Workspace(workspace))) {
                return workspace;
            }
        }
        // Read the checkout outside the lock. Two observers racing here
        // derive the same IDs, so the second upsert changes nothing.
        let checkout = find_checkout(folder);
        // With no remote, a project is its folder, and a linked worktree
        // belongs to the repository it was made from.
        let main = checkout.as_ref().map(|c| self.main_folder(c));
        let root = main.as_ref().map_or(key.clone(), |main| main.path.clone());
        let main = main.filter(|main| main.path != key);
        let remote = checkout.as_ref().and_then(|c| c.remote.as_deref());
        let project = names::project(device, &root, remote);
        let has_remote = remote.and_then(normalize_remote).is_some();
        if !has_remote && self.is_scratch(Path::new(&root)) {
            self.show_folder(key, None, main);
            return workspace;
        }
        self.apply([Change::Upsert {
            value: Entity::Project({
                let repo = checkout.and_then(|c| c.remote);
                let (forge, web_url) = forge_of(repo.as_deref());
                Project {
                    id: project.id,
                    name: project.name,
                    repo,
                    default_vendor: None,
                    default_account: None,
                    default_workspace: None,
                    forge,
                    web_url,
                }
            }),
        }]);
        let root = main.as_ref().map(|main| PathBuf::from(&main.path));
        self.show_folder(key, Some(project.id), main);
        // Its own main folder is itself, so this goes one level.
        if let Some(root) = root.filter(|root| root.is_dir()) {
            self.locate(&root, false);
        }
        workspace
    }

    /// Shows the workspace of the folder at `path`, and finds it again.
    fn show_folder(&self, path: String, project: Option<ProjectId>, main: Option<MainFolder>) {
        let device = self.inner.device.id;
        let location = WorkspaceLocation::Folder { path: path.clone() };
        let id = names::workspace(device, &location);
        self.apply([Change::Upsert {
            value: Entity::Workspace(Workspace {
                id,
                project,
                device,
                location,
                managed: None,
                clone: None,
                main,
            }),
        }]);
        self.lock().folders.insert(path, id);
    }

    /// The main folder of a checkout, which stands for its project when it
    /// has no remote: the main checkout of a linked worktree, or the
    /// checkout itself.
    fn main_folder(&self, checkout: &Checkout) -> MainFolder {
        let made = self.lock().worktrees.get(&checkout.root).cloned();
        let linked =
            made.or_else(|| main_checkout(&checkout.root).map(|main| self.path_you_know(&main)));
        MainFolder {
            worktree: linked.is_some(),
            path: linked.unwrap_or_else(|| checkout.root.to_string_lossy().into_owned()),
        }
    }

    /// `real` by the path you opened it by, when one of the folders here
    /// leads to it through a link. git knows a checkout only by its real
    /// path, and one folder is one workspace.
    fn path_you_know(&self, real: &Path) -> String {
        let real_path = real.to_string_lossy();
        let named: Vec<String> = {
            let state = self.lock();
            if state.folders.contains_key(real_path.as_ref()) {
                return real_path.into_owned();
            }
            let same_name = |path: &&String| Path::new(path).file_name() == real.file_name();
            state.folders.keys().filter(same_name).cloned().collect()
        };
        named
            .into_iter()
            .find(|path| fs_ext::canonicalize(path).is_ok_and(|path| path == real))
            .unwrap_or_else(|| real_path.into_owned())
    }

    /// Puts the worktree made at `path` in the project of the folder it was
    /// made from, under the path you opened that by, since git knows it
    /// only by its real one. Returns the project's folder, for
    /// [`Self::known_worktree`] after a restart.
    pub fn made_worktree(&self, path: &Path, from: &Path) -> String {
        let root = match find_checkout(from) {
            Some(checkout) => self.main_folder(&checkout).path,
            None => from.to_string_lossy().into_owned(),
        };
        self.known_worktree(path, root.clone());
        root
    }

    /// Says which project's folder the worktree at `path` belongs to.
    pub fn known_worktree(&self, path: &Path, root: String) {
        self.lock().worktrees.insert(path.to_owned(), root);
    }

    /// The workspace for a folder of MaxHQ's own, such as the
    /// dispatcher's. It's in no project, and a folder lookup finds it
    /// without making one.
    pub fn own_folder(&self, folder: &Path) -> WorkspaceId {
        let key = folder.to_string_lossy().into_owned();
        let device = self.inner.device.id;
        let location = WorkspaceLocation::Folder { path: key.clone() };
        self.show_folder(key, None, None);
        names::workspace(device, &location)
    }

    /// Shows a folder MaxHQ is cloning a project into, and how the clone
    /// goes. `address` names a project nothing here may have shown yet.
    pub fn show_clone(
        &self,
        folder: &Path,
        project: ProjectId,
        address: Option<&str>,
        clone: CloneProgress,
    ) {
        let device = self.inner.device.id;
        let key = folder.to_string_lossy().into_owned();
        let new = {
            let mut state = self.lock();
            // A folder cloned again shows as a checkout again once it's done.
            state.folders.remove(&key);
            let known = state.store.get(&EntityKey::Project(project)).is_some();
            let new = address.filter(|_| !known);
            if new.is_some() {
                state.only_cloned.insert(project);
            }
            new
        };
        let shown = new.map(|address| {
            let (forge, web_url) = forge_of(Some(address));
            Entity::Project(Project {
                id: project,
                name: names::project(device, "", Some(address)).name,
                repo: Some(address.to_owned()),
                default_vendor: None,
                default_account: None,
                default_workspace: None,
                forge,
                web_url,
            })
        });
        let location = WorkspaceLocation::Folder { path: key };
        let workspace = Entity::Workspace(Workspace {
            id: names::workspace(device, &location),
            project: Some(project),
            device,
            location,
            managed: None,
            clone: Some(clone),
            main: None,
        });
        let shown = shown.into_iter().chain([workspace]);
        self.apply(shown.map(|value| Change::Upsert { value }));
    }

    /// Stops showing a folder whose clone was removed, and its project when
    /// only that clone brought it here. A folder that isn't being cloned
    /// stays.
    pub fn forget_clone(&self, folder: &Path) {
        let location = WorkspaceLocation::Folder {
            path: folder.to_string_lossy().into_owned(),
        };
        let key = EntityKey::Workspace(names::workspace(self.inner.device.id, &location));
        let mut state = self.lock();
        let project = match state.store.get(&key) {
            Some(Entity::Workspace(found)) if found.clone.is_some() => found.project,
            _ => return,
        };
        state.folders.remove(folder.to_string_lossy().as_ref());
        let mut gone = vec![Change::Remove { key }];
        if let Some(project) = project
            && state.only_cloned.contains(&project)
            && !state.store.entities().any(|entity| {
                matches!(entity, Entity::Workspace(other)
                    if other.project == Some(project) && EntityKey::Workspace(other.id) != key)
            })
        {
            state.only_cloned.remove(&project);
            gone.push(Change::Remove {
                key: EntityKey::Project(project),
            });
        }
        let delta = state.store.apply(gone);
        self.publish(delta);
    }

    /// Stops showing a worktree that was removed for good, unless an agent
    /// still shows in it.
    pub fn forget_worktree(&self, path: &Path) {
        let mut state = self.lock();
        state.worktrees.remove(path);
        let used: HashSet<WorkspaceId> = state
            .store
            .entities()
            .filter_map(|entity| match entity {
                Entity::Agent(agent) => Some(agent.workspace),
                _ => None,
            })
            .collect();
        let gone: Vec<(String, WorkspaceId)> = state
            .folders
            .iter()
            .filter(|(folder, id)| Path::new(folder).starts_with(path) && !used.contains(id))
            .map(|(folder, id)| (folder.clone(), *id))
            .collect();
        for (folder, id) in gone {
            state.folders.remove(&folder);
            let key = EntityKey::Workspace(id);
            let delta = state.store.apply([Change::Remove { key }]);
            self.publish(delta);
        }
    }

    /// Whether `folder`, or a folder it's in, is still being cloned.
    pub fn in_clone(&self, folder: &Path) -> bool {
        let device = self.inner.device.id;
        let state = self.lock();
        folder.ancestors().any(|dir| {
            let location = WorkspaceLocation::Folder {
                path: dir.to_string_lossy().into_owned(),
            };
            let key = EntityKey::Workspace(names::workspace(device, &location));
            is_cloning(state.store.get(&key))
        })
    }

    /// Records that you looked at an agent now, which clears its
    /// done-unread state and its update. Returns the time recorded, for
    /// storing.
    pub fn mark_seen(&self, agent: AgentId) -> Timestamp {
        let now = Timestamp::now();
        let mut state = self.lock();
        state.seen.insert(agent, now);
        state.updates.remove(&agent);
        let current = state.store.get(&EntityKey::Agent(agent)).cloned();
        if let Some(Entity::Agent(mut current)) = current {
            current.update = None;
            if let Some(reported) = state.reported.get(&agent) {
                current.activity = reported.clone();
            }
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
        }
        now
    }

    /// The agent's inbox. An agent without one has the default.
    pub fn inbox(&self, agent: AgentId) -> Inbox {
        self.lock().inboxes.get(&agent).cloned().unwrap_or_default()
    }

    /// Puts back the inboxes the previous run stored, and shows them on the
    /// agents already known.
    pub fn restore_inboxes(&self, inboxes: HashMap<AgentId, Inbox>) {
        for (agent, inbox) in inboxes {
            self.set_inbox(agent, inbox);
        }
    }

    /// Changes an agent's inbox, and upserts the agent so it shows. A
    /// terminal session that ended goes once you settle it.
    pub fn set_inbox(&self, agent: AgentId, inbox: Inbox) {
        let mut state = self.lock();
        if inbox == Inbox::default() {
            state.inboxes.remove(&agent);
        } else {
            state.inboxes.insert(agent, inbox.clone());
        }
        if inbox.settled.is_some() && state.forget_ended(agent) {
            let gone = HashSet::from([agent]);
            let shown: Vec<Change> = state
                .store
                .entities()
                .filter(|entity| is_deleted(&gone, entity))
                .map(|entity| Change::Remove { key: entity.key() })
                .collect();
            let delta = state.store.apply(shown);
            self.publish(delta);
            return;
        }
        let current = state.store.get(&EntityKey::Agent(agent)).cloned();
        if let Some(Entity::Agent(mut current)) = current
            && current.inbox != inbox
        {
            let picked = current.inbox.notify != inbox.notify;
            current.inbox = inbox;
            current.notify = state.notify_of(&current);
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
            // Whether you hear it decides whether those it started are heard.
            if picked {
                self.settle(&mut state);
            }
        }
    }

    /// Forgets an agent's inbox, once the agent itself is gone.
    pub fn forget_inbox(&self, agent: AgentId) {
        self.lock().inboxes.remove(&agent);
    }

    /// The agent's PR links.
    pub fn pulls(&self, agent: AgentId) -> Vec<PullLink> {
        self.lock().pulls.get(&agent).cloned().unwrap_or_default()
    }

    /// The agents that link PR `key`, including those that unlinked it.
    pub fn linking(&self, key: &PullKey) -> Vec<AgentId> {
        let state = self.lock();
        let links = state.pulls.iter();
        links
            .filter(|(_, links)| links.iter().any(|link| link.key == *key))
            .map(|(agent, _)| *agent)
            .collect()
    }

    /// Changes an agent's PR links, and upserts the agent so they show.
    pub fn set_pulls(&self, agent: AgentId, pulls: Vec<PullLink>) {
        let mut state = self.lock();
        if pulls.is_empty() {
            state.pulls.remove(&agent);
        } else {
            state.pulls.insert(agent, pulls.clone());
        }
        let current = state.store.get(&EntityKey::Agent(agent)).cloned();
        if let Some(Entity::Agent(mut current)) = current
            && current.pulls != pulls
        {
            current.pulls = pulls;
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
        }
    }

    /// The name the user gave an agent, if any.
    pub fn given_name(&self, agent: AgentId) -> Option<String> {
        self.lock()
            .names
            .get(&agent)
            .map(|named| named.name.clone())
    }

    /// Shows `name` over the agent's reported title from now on, or with
    /// none, the reported title again.
    pub fn set_name(&self, agent: AgentId, name: Option<String>) {
        let mut state = self.lock();
        let State { store, names, .. } = &mut *state;
        let current = match store.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(current)) => Some(current.clone()),
            _ => None,
        };
        let reported = names
            .remove(&agent)
            .and_then(|named| named.reported)
            .or_else(|| current.as_ref().map(|current| current.title.clone()));
        let title = name.clone().or_else(|| reported.clone());
        if let Some(name) = name {
            names.insert(agent, Named { name, reported });
        }
        if let (Some(mut current), Some(title)) = (current, title)
            && current.title != title
        {
            current.title = title;
            let delta = store.apply([Change::Upsert {
                value: Entity::Agent(current),
            }]);
            self.publish(delta);
        }
    }

    /// The agents with an inbox other than the default.
    pub fn filed(&self) -> Vec<AgentId> {
        self.lock().inboxes.keys().copied().collect()
    }

    /// Counts an observer that will say when it has first reported
    /// everything it watches. Take every observer's before starting any.
    pub fn first_pass(&self) -> FirstPass {
        *self.lock().first_passes.get_or_insert(0) += 1;
        FirstPass(Some(self.clone()))
    }

    /// Whether every observer has reported everything it watches at least
    /// once, so an agent the hub doesn't know isn't there. Never true when
    /// no observer runs.
    pub fn observers_reported(&self) -> bool {
        self.lock().first_passes == Some(0)
    }

    /// Says which folders live sessions work in that aren't shown as agents,
    /// such as the ChatGPT app's when a setting hides them. None when that
    /// can't be told of one of them.
    pub fn set_unshown(&self, folders: Option<Vec<PathBuf>>) {
        self.lock().unshown = folders;
    }

    /// The folders [`Hub::set_unshown`] said last.
    pub fn unshown(&self) -> Option<Vec<PathBuf>> {
        self.lock().unshown.clone()
    }

    /// Each lead agent's change of activity from now on. A second watcher
    /// replaces the first.
    pub fn watch_moves(&self) -> mpsc::UnboundedReceiver<Moved> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.lock().moves = Some(tx);
        rx
    }

    /// The notifications for agents that started others from now on. A
    /// second watcher replaces the first.
    pub fn watch_starters(&self) -> mpsc::UnboundedReceiver<StarterAlert> {
        let (tx, rx) = mpsc::unbounded_channel();
        self.lock().starters = Some(tx);
        rx
    }

    /// Hands a notification to the session manager, for the agent that
    /// started the one it's about.
    pub fn tell_starter(&self, alert: StarterAlert) {
        let mut state = self.lock();
        if (state.starters.as_ref()).is_some_and(|starters| starters.send(alert).is_err()) {
            state.starters = None;
        }
    }

    /// Notes whether what waits on you with an agent got to the agent that
    /// started it, on another device. If it didn't, it comes to you.
    pub fn starter_reached(&self, agent: AgentId, reached: bool) {
        let mut state = self.lock();
        let changed = if reached {
            state.unreached.remove(&agent)
        } else {
            state.unreached.insert(agent)
        };
        if changed {
            self.settle(&mut state);
        }
    }

    /// Whether what the agent hears gets to you, as
    /// [`audience::passes_on`] tells.
    pub fn passes_on(&self, agent: AgentId) -> bool {
        let state = self.lock();
        match state.store.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(agent)) => audience::passes_on(agent, &state.store),
            _ => false,
        }
    }

    /// Says that every agent MaxHQ holds is back, so one that's missing is
    /// gone from now on.
    pub fn agents_restored(&self) {
        let mut state = self.lock();
        state.restored = true;
        self.settle(&mut state);
    }

    /// The agent with its activity as last reported, before the
    /// done-unread rule.
    pub fn reported(&self, agent: AgentId) -> Option<Agent> {
        let state = self.lock();
        match state.store.get(&EntityKey::Agent(agent)) {
            Some(Entity::Agent(agent)) => Some(state.as_reported(agent)),
            _ => None,
        }
    }

    /// What `pick` takes from each entity.
    pub fn pick<T>(&self, pick: impl FnMut(&Entity) -> Option<T>) -> Vec<T> {
        self.lock().store.entities().filter_map(pick).collect()
    }

    /// Shows each project's forge and page as this device reads its remote
    /// now, such as once you signed in to a GitLab of your own here.
    pub fn refresh_forges(&self) {
        let changed: Vec<Change> = self.pick(|entity| match entity {
            Entity::Project(project) => {
                let (forge, web_url) = forge_of(project.repo.as_deref());
                (project.forge != forge || project.web_url != web_url).then(|| Change::Upsert {
                    value: Entity::Project(Project {
                        forge,
                        web_url,
                        ..project.clone()
                    }),
                })
            }
            _ => None,
        });
        if !changed.is_empty() {
            self.apply(changed);
        }
    }

    /// Changes this device's own record, if `change` makes it another one.
    pub fn change_device(&self, change: impl FnOnce(&mut Device)) {
        let mut state = self.lock();
        let key = EntityKey::Device(self.inner.device.id);
        let was = match state.store.get(&key) {
            Some(Entity::Device(device)) => device.clone(),
            _ => self.inner.device.clone(),
        };
        let mut device = was.clone();
        change(&mut device);
        if device != was {
            let delta = state.store.apply([Change::Upsert {
                value: Entity::Device(device),
            }]);
            self.publish(delta);
        }
    }

    /// Every lead agent, as [`Hub::reported`] gives it.
    pub fn leads(&self) -> Vec<Agent> {
        let state = self.lock();
        state
            .store
            .entities()
            .filter_map(|entity| match entity {
                Entity::Agent(agent) if agent.parent.is_none() => Some(state.as_reported(agent)),
                _ => None,
            })
            .collect()
    }

    /// Whether another agent still in view went on in the workspace of
    /// `agent` after it, as [`maxhq_core::inbox::goes_on`] says.
    pub fn goes_on(&self, agent: &Agent) -> bool {
        self.lock()
            .store
            .entities()
            .any(|entity| matches!(entity, Entity::Agent(other) if maxhq_core::inbox::goes_on(agent, other)))
    }

    /// The sub-agents of a lead.
    pub fn subagents(&self, lead: AgentId) -> Vec<Agent> {
        self.lock()
            .store
            .entities()
            .filter_map(|entity| match entity {
                Entity::Agent(agent) if agent.parent == Some(lead) => Some(agent.clone()),
                _ => None,
            })
            .collect()
    }

    /// Asks the tasks listening on [`Hub::commands`] to do something.
    pub fn send(&self, command: Command) {
        // No receivers just means no task handles it yet.
        let _ = self.inner.commands.send(command);
    }

    /// Commands from clients.
    pub fn commands(&self) -> broadcast::Receiver<Command> {
        self.inner.commands.subscribe()
    }

    /// Upserts an account again, so what its CLIs reported shows.
    fn refresh_account(&self, state: &mut State, account: AccountId) {
        self.refresh_account_with(state, account, |_| {});
    }

    /// [`Self::refresh_account`], after `change` made room on what shows.
    fn refresh_account_with(
        &self,
        state: &mut State,
        account: AccountId,
        change: impl FnOnce(&mut Account),
    ) {
        let current = state.store.get(&EntityKey::Account(account)).cloned();
        if let Some(Entity::Account(mut current)) = current {
            change(&mut current);
            let change = state.rewrite(Change::Upsert {
                value: Entity::Account(current),
            });
            let delta = state.store.apply([change]);
            self.publish(delta);
        }
    }

    fn publish(&self, delta: Option<Delta>) {
        if let Some(delta) = delta {
            // No receivers just means no client is connected.
            let _ = self.inner.deltas.send(delta);
        }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        // A panic while holding the lock leaves the store consistent, since
        // every change is applied whole, so carry on with it.
        self.inner
            .state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }
}

/// The settings a device starts with: Auto on a Mac and Full access
/// everywhere else.
pub fn default_settings(device: &Device) -> DeviceSettings {
    let cli_updates = CliUpdates::default();
    DeviceSettings {
        device: device.id,
        default_permission: if device.os == "macos" {
            PermissionMode::Auto
        } else {
            PermissionMode::FullAccess
        },
        workspace_network: None,
        workspace_pool: None,
        auto_settle_days: 5,
        snooze_at_limit: false,
        continue_claude_at_limit: false,
        continue_codex_at_limit: false,
        claude_effort: None,
        codex_effort: None,
        claude_compact_at: maxhq_protocol::model::DEFAULT_COMPACT_AT,
        codex_compact_at: maxhq_protocol::model::DEFAULT_COMPACT_AT,
        placement: Default::default(),
        tool_updates: cli_updates.ticked(),
        cursor_usage: false,
        keep_awake: Default::default(),
        test_hosts: Default::default(),
        skill_library: None,
        network: Default::default(),
        idle_release_minutes: DEFAULT_IDLE_RELEASE_MINUTES,
        memory_items: DEFAULT_MEMORY_ITEMS,
        history_mib: DEFAULT_HISTORY_MIB,
        claude_setup_token: false,
        shell_integration: true,
        windows_shell: Default::default(),
        agent_limits: Default::default(),
        pictures: Default::default(),
        missing_access: Default::default(),
        unmarked_work: Default::default(),
        read_other_agents: true,
        every_project: false,
        dispatcher_acts: true,
        chat_gap_minutes: DEFAULT_CHAT_GAP_MINUTES,
        reset_notice_hours: DEFAULT_RESET_NOTICE_HOURS,
        local_models: Default::default(),
        claude_artifacts: true,
        actions: Default::default(),
        run_gates: Default::default(),
        gitlab: Default::default(),
        workflow_quiet_minutes: maxhq_protocol::model::DEFAULT_WORKFLOW_QUIET_MINUTES,
        worktrees: Default::default(),
        agent_guidance: true,
        remembered_addresses: Default::default(),
        move_limits: Default::default(),
        repeat_alert_minutes: maxhq_protocol::model::DEFAULT_REPEAT_ALERT_MINUTES,
        gitlab_containers: Default::default(),
        saved_files: Default::default(),
        clean_up: Default::default(),
        checkout_folder: None,
        cli_updates,
        chatgpt_sessions: true,
        attachment_days: maxhq_protocol::model::DEFAULT_ATTACHMENT_DAYS,
        reset_notes: Vec::new(),
        fetch_worktrees: true,
        routing: Default::default(),
        notify: Default::default(),
    }
}

/// Whether the entity is a workspace still being cloned.
fn is_cloning(entity: Option<&Entity>) -> bool {
    matches!(entity, Some(Entity::Workspace(workspace)) if workspace.clone.is_some())
}

/// Whether the entity is a held agent or one of its attention events. An
/// event about an agent on another device is the session manager's too, so no
/// observer makes one up or takes one away.
fn is_held(held: &HashSet<AgentId>, entity: &Entity) -> bool {
    match entity {
        Entity::Agent(agent) => held.contains(&agent.id),
        Entity::Attention(event) => event.away.is_some() || held.contains(&event.agent),
        _ => false,
    }
}

/// Whether the entity is a terminal session kept since it ended.
fn is_ended(ended: &HashSet<AgentId>, entity: &Entity) -> bool {
    matches!(entity, Entity::Agent(agent) if ended.contains(&agent.id))
}

/// The agent a terminal session shows once its CLI ended there: down, with
/// no process, and idle unless it stopped with an error.
fn as_ended(mut agent: Agent, now: Timestamp) -> Agent {
    agent.pid = None;
    agent.link = AgentLink::Down {
        reason: "exited".into(),
        since: Some(now),
    };
    if !matches!(agent.activity, Activity::Error { .. }) {
        agent.activity = Activity::Idle;
    }
    agent.taking_over = false;
    agent
}

/// Whether the entity is an agent you deleted, a sub-agent of one, or an
/// attention event of one.
fn is_deleted(deleted: &HashSet<AgentId>, entity: &Entity) -> bool {
    match entity {
        Entity::Agent(agent) => {
            deleted.contains(&agent.id) || agent.parent.is_some_and(|lead| deleted.contains(&lead))
        }
        Entity::Attention(event) => deleted.contains(&event.agent),
        Entity::AgentCommands(commands) => deleted.contains(&commands.agent),
        _ => false,
    }
}

impl State {
    /// The lead terminal sessions in `scope` that ended since the last
    /// pass, as reported: shown and running, but missing from `reported`
    /// while nothing reported runs in their process.
    fn newly_ended(&self, scope: &impl Fn(&Entity) -> bool, reported: &[Entity]) -> Vec<Agent> {
        let mut ids = HashSet::new();
        let mut pids = HashSet::new();
        for entity in reported {
            if let Entity::Agent(agent) = entity {
                ids.insert(agent.id);
                pids.extend(agent.pid);
            }
        }
        let now = Timestamp::now();
        self.store
            .entities()
            .filter(|entity| scope(entity) && !self.drops(entity))
            .filter_map(|entity| match entity {
                Entity::Agent(agent)
                    if agent.parent.is_none()
                        && agent.control == Control::Observed
                        && agent.link == AgentLink::Live
                        && !ids.contains(&agent.id)
                        && !agent.pid.is_some_and(|pid| pids.contains(&pid)) =>
                {
                    let mut agent = self.as_reported(agent);
                    if let Some(Named {
                        reported: Some(title),
                        ..
                    }) = self.names.get(&agent.id)
                    {
                        agent.title.clone_from(title);
                    }
                    Some(as_ended(agent, now))
                }
                _ => None,
            })
            .collect()
    }

    /// Keeps a terminal session that ended, here and across restarts.
    fn keep_ended(&mut self, agent: &Agent) {
        self.ended.insert(agent.id);
        let folder = match self.store.get(&EntityKey::Workspace(agent.workspace)) {
            Some(Entity::Workspace(Workspace {
                location: WorkspaceLocation::Folder { path },
                ..
            })) => Some(path.clone()),
            _ => None,
        };
        let record = Ended {
            agent: agent.clone(),
            folder,
        };
        if let Some(db) = &self.ended_db
            && let Err(err) = db.put_ended_outside(agent.id, &record)
        {
            tracing::warn!(agent = %agent.id, %err, "couldn't keep the ended terminal session");
        }
    }

    /// Stops keeping an agent as a terminal session that ended. Returns
    /// whether it was one.
    fn forget_ended(&mut self, agent: AgentId) -> bool {
        let was = self.ended.remove(&agent);
        if was {
            self.forget_ended_row(EntityKey::Agent(agent));
        }
        was
    }

    fn forget_ended_row(&self, key: EntityKey) {
        if let EntityKey::Agent(agent) = key
            && let Some(db) = &self.ended_db
            && let Err(err) = db.remove_ended_outside(agent)
        {
            tracing::warn!(%agent, %err, "couldn't forget the ended terminal session");
        }
    }

    /// An observer's entity with the rules of [`State::rewrite`] applied.
    fn rewrite_entity(&mut self, entity: Entity) -> Entity {
        match self.rewrite(Change::Upsert { value: entity }) {
            Change::Upsert { value } => value,
            Change::Remove { .. } => unreachable!("rewrite keeps the kind of change"),
        }
    }

    /// Whether observers' reports of the entity are dropped: it's a held
    /// agent or one you deleted, or an attention event of one.
    fn drops(&self, entity: &Entity) -> bool {
        is_held(&self.held, entity) || is_deleted(&self.deleted, entity) || self.ended_sub(entity)
    }

    /// Whether the entity is a sub-agent that ended and hasn't done
    /// anything since.
    fn ended_sub(&self, entity: &Entity) -> bool {
        let Entity::Agent(agent) = entity else {
            return false;
        };
        agent.parent.is_some()
            && self.ended_subs.get(&agent.id).is_some_and(|ended| {
                agent.last_activity_at.0 <= ended.0.saturating_add(ENDED_SLACK_MS)
            })
    }

    /// Whether an observer's change touches a held or deleted agent or one
    /// of its attention events.
    fn touches_held(&self, change: &Change) -> bool {
        match change {
            Change::Upsert { value } => self.drops(value),
            Change::Remove { key } => self.store.get(key).is_some_and(|entity| self.drops(entity)),
        }
    }

    /// Applies the rules that span observers to an upsert: the done-unread
    /// rule, the inbox, the PR links and the name you gave for agents, and
    /// what held CLIs reported for accounts.
    fn rewrite(&mut self, change: Change) -> Change {
        match change {
            Change::Upsert {
                value: Entity::Agent(agent),
            } => {
                self.tell_move(&agent);
                let mut agent = self.done_unread(agent);
                agent.inbox = self.inboxes.get(&agent.id).cloned().unwrap_or_default();
                agent.taking_over = self.taking_over.contains(&agent.id);
                agent.update = self.updates.get(&agent.id).cloned().map(Box::new);
                agent.pulls = self.pulls.get(&agent.id).cloned().unwrap_or_default();
                agent.notify = self.notify_of(&agent);
                if let Some(named) = self.names.get_mut(&agent.id) {
                    named.reported = Some(std::mem::replace(&mut agent.title, named.name.clone()));
                }
                Change::Upsert {
                    value: Entity::Agent(agent),
                }
            }
            Change::Upsert {
                value: Entity::Account(account),
            } => Change::Upsert {
                value: Entity::Account(self.with_cli_reports(account)),
            },
            change => change,
        }
    }

    /// Which of the agent's notifications reach you now, with what settled
    /// it, or none when they all do.
    fn notify_of(&self, agent: &Agent) -> Option<AgentNotify> {
        audience::settled(agent, &self.store, self.hushed(agent), self.unheard(agent))
    }

    /// Whether nobody hears what waits on you with an agent that was started
    /// as quiet.
    fn unheard(&self, agent: &Agent) -> bool {
        let quiet = agent
            .origin
            .is_some_and(|origin| origin.notify.level() == NotifyLevel::Nothing);
        quiet
            && (self.unreached.contains(&agent.id)
                || (self.restored && !audience::heard(agent, &self.store)))
    }

    /// Whether the change, not applied yet, may settle anew which agents
    /// reach you: a device's or a project's setting, which projects are
    /// yours, who made which task, or an agent that hears others no more or
    /// again.
    fn settles_notify(&self, change: &Change) -> bool {
        let heard = |agent: &AgentId| match self.store.get(&EntityKey::Agent(*agent)) {
            Some(Entity::Agent(agent)) => agent.parent.is_none() && audience::hears(agent),
            _ => false,
        };
        match change {
            Change::Upsert { value } => match value {
                Entity::DeviceSettings(_)
                | Entity::ProjectSettings(_)
                | Entity::HiddenProjects(_)
                | Entity::DeviceTasks(_) => true,
                Entity::Agent(agent) => {
                    agent.parent.is_none() && audience::hears(agent) != heard(&agent.id)
                }
                _ => false,
            },
            Change::Remove {
                key: EntityKey::Agent(agent),
            } => heard(agent),
            Change::Remove { .. } => false,
        }
    }

    /// Whether the program that started a terminal session asked for quiet.
    /// It's read once for each process, and a session that ended keeps it.
    fn hushed(&self, agent: &Agent) -> bool {
        if agent.control != Control::Observed || agent.parent.is_some() {
            return false;
        }
        let known = match self.store.get(&EntityKey::Agent(agent.id)) {
            Some(Entity::Agent(known)) => Some(known),
            _ => None,
        };
        let said = |agent: &Agent| agent.notify.is_some_and(|notify| notify.hushed);
        match (agent.pid, known) {
            (Some(pid), Some(known)) if known.pid == Some(pid) => said(known),
            (Some(pid), _) => hush::asked_for(pid),
            (None, known) => said(agent) || known.is_some_and(said),
        }
    }

    /// The agents whose notifications a changed setting settles anew.
    fn settle_notify(&self) -> Vec<Change> {
        (self.store.entities())
            .filter_map(|entity| {
                let Entity::Agent(agent) = entity else {
                    return None;
                };
                let notify = self.notify_of(agent);
                (notify != agent.notify).then(|| Change::Upsert {
                    value: Entity::Agent(Agent {
                        notify,
                        ..agent.clone()
                    }),
                })
            })
            .collect()
    }

    /// The agent with its activity as last reported.
    fn as_reported(&self, agent: &Agent) -> Agent {
        let mut agent = agent.clone();
        if let Some(reported) = self.reported.get(&agent.id) {
            agent.activity = reported.clone();
        }
        agent
    }

    /// Tells the session manager when a lead agent's reported activity
    /// changes, before [`State::done_unread`] records the new one.
    fn tell_move(&mut self, agent: &Agent) {
        let Some(moves) = &self.moves else {
            return;
        };
        let from = self.reported.get(&agent.id);
        if agent.parent.is_some() || from == Some(&agent.activity) {
            return;
        }
        let moved = Moved {
            agent: agent.id,
            from: from.cloned(),
            to: agent.activity.clone(),
            at: agent.last_activity_at,
        };
        if moves.send(moved).is_err() {
            self.moves = None;
        }
    }

    /// A lead agent that reports idle after a turn that ended since you last
    /// looked shows as done and unread. The first time `maxd` sees an agent
    /// counts as looking, so agents that were idle before `maxd` started
    /// aren't all marked unread.
    fn done_unread(&mut self, mut agent: Agent) -> Agent {
        self.reported.insert(agent.id, agent.activity.clone());
        let seen = *self.seen.entry(agent.id).or_insert(agent.last_activity_at);
        let idle = matches!(
            agent.activity,
            Activity::Idle | Activity::IdleCacheWarm { .. }
        );
        if agent.parent.is_none() && idle && agent.last_activity_at > seen {
            agent.activity = Activity::DoneUnread;
        }
        agent
    }

    /// An account reported without models keeps the ones its CLI reported,
    /// and keeps its CLI's usage while that's the newer reading. Its usage
    /// shows the banked resets last read from either, and when they expire
    /// as last listed while the count is the same.
    fn with_cli_reports(&mut self, mut account: Account) -> Account {
        let id = account.id;
        let reported = self.from_clis.get(&id);
        let cli_usage = reported.and_then(|reported| reported.usage.as_ref());
        // A count or list moves only when it changes, so one this shows on
        // a later reading never outweighs one read after it.
        for usage in account.usage.iter().chain(cli_usage) {
            if let Some(count) = usage.reset_credits {
                let last = self
                    .reset_credits
                    .entry(id)
                    .or_insert((usage.checked_at, count));
                if last.1 != count && last.0 <= usage.checked_at {
                    *last = (usage.checked_at, count);
                }
                if let Some(expiry) = &usage.reset_credit_expiry {
                    let changed = self.reset_expiry.get(&id).is_none_or(|listed| {
                        listed.at <= usage.checked_at
                            && (listed.count != count || listed.expiry != *expiry)
                    });
                    if changed {
                        let listed = Listed {
                            at: usage.checked_at,
                            count,
                            expiry: expiry.clone(),
                        };
                        self.reset_expiry.insert(id, listed);
                    }
                }
            }
        }
        if let Some(reported) = reported {
            if account.models.is_empty() {
                account.models.clone_from(&reported.models.models);
                account.models_version.clone_from(&reported.models.version);
            }
            if let Some(usage) = &reported.usage {
                let older = account
                    .usage
                    .as_ref()
                    .is_none_or(|current| current.checked_at < usage.checked_at);
                if older {
                    account.usage = Some(usage.clone());
                    account.usage_failure = None;
                }
            }
        }
        if let Some(usage) = &mut account.usage {
            if let Some((_, count)) = self.reset_credits.get(&id) {
                usage.reset_credits = Some(*count);
            }
            // A list read for another count no longer says which are left.
            usage.reset_credit_expiry = self
                .reset_expiry
                .get(&id)
                .filter(|listed| usage.reset_credits == Some(listed.count))
                .map(|listed| listed.expiry.clone());
        }
        if let Some(notice) = self.reset_notices.get(&id) {
            account.reset_notice = Some(*notice);
        }
        account
    }
}

/// The forge a project's remote is on and its page there, as this device
/// reads it, or none for a host it doesn't read.
fn forge_of(repo: Option<&str>) -> (Option<Forge>, Option<String>) {
    match repo.and_then(RepoRef::parse) {
        Some(repo) => (Some(repo.forge()), Some(repo.web_url())),
        None => (None, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::TempDir;
    use maxhq_protocol::notify::NotifyBy;

    #[test]
    fn a_project_names_its_forge_once_its_host_is_known() {
        assert_eq!(
            forge_of(Some("git@gitlab.com:group/app.git")),
            (
                Some(Forge::Gitlab),
                Some("https://gitlab.com/group/app".to_owned())
            )
        );
        assert_eq!(
            forge_of(Some("https://github.com/octo/app.git")).0,
            Some(Forge::Github)
        );
        let own = "git@code.hub-forges.test:team/app.git";
        assert_eq!(forge_of(Some(own)), (None, None));
        let hub = hub();
        let project = ProjectId::derive("app");
        hub.apply([Change::Upsert {
            value: Entity::Project(Project {
                id: project,
                name: "app".into(),
                repo: Some(own.into()),
                default_vendor: None,
                default_account: None,
                default_workspace: None,
                forge: None,
                web_url: None,
            }),
        }]);
        let known = maxhq_core::forge::Known::new();
        known.set([
            maxhq_core::forge::KnownHost::gitlab("https://code.hub-forges.test/gitlab").unwrap(),
        ]);
        hub.refresh_forges();
        let Some(Entity::Project(project)) = hub.get(&EntityKey::Project(project)) else {
            panic!("the project went");
        };
        assert_eq!(project.forge, Some(Forge::Gitlab));
        assert_eq!(
            project.web_url.as_deref(),
            Some("https://code.hub-forges.test/gitlab/team/app")
        );
    }
    use crate::model_lists::tests::listed;
    use maxhq_protocol::attention::{AttentionEvent, AttentionKind};
    use maxhq_protocol::ids::{AttentionId, BootId, DeviceId};
    use maxhq_protocol::model::{AgentLink, Control, ModelChoice};
    use maxhq_protocol::processes::AgentWait;

    fn hub() -> Hub {
        Hub::new(
            Device {
                id: DeviceId::derive("test"),
                name: "mac".into(),
                os: "macos".into(),
                boot_id: BootId("b".into()),
                maxd_version: "0.1.0".into(),
                winding_down_until: None,
                restart: None,
                workspace_host: None,
                build: None,
                target: None,
                wsl: None,
                mac_service: None,
                low_disks: Vec::new(),
                limits: None,
            },
            HashMap::new(),
        )
    }

    fn agent(activity: Activity, at: u64) -> Entity {
        Entity::Agent(Agent {
            id: AgentId::derive("a"),
            workspace: WorkspaceId::derive("w"),
            parent: None,
            vendor: Vendor::Claude,
            account: None,
            model: None,
            permission: None,
            session: None,
            vendor_session_id: Some("s".into()),
            control: Control::Observed,
            pid: Some(42),
            link: AgentLink::Live,
            title: "maxhq".into(),
            activity,
            context: None,
            started_at: Timestamp(1),
            last_activity_at: Timestamp(at),
            branch: None,
            inbox: Default::default(),
            origin: None,
            pulls: Vec::new(),
            taking_over: false,
            asleep: false,
            effort: None,
            running: None,
            moved: None,
            local: None,
            usage: None,
            update: None,
            worktree: None,
            ended_with: None,
            cli: None,
            queued_switch: None,
            mcp: None,
            notify: None,
            takes_messages: false,
            route: None,
        })
    }

    fn activity(hub: &Hub) -> Activity {
        let key = EntityKey::Agent(AgentId::derive("a"));
        match hub.get(&key) {
            Some(Entity::Agent(agent)) => agent.activity.clone(),
            other => panic!("no agent: {other:?}"),
        }
    }

    #[test]
    fn a_turn_that_ends_after_you_looked_is_unread_until_you_look_again() {
        let hub = hub();
        let only_agents = |e: &Entity| matches!(e, Entity::Agent(_));
        hub.replace(only_agents, [agent(Activity::Idle, 10)]);
        assert_eq!(activity(&hub), Activity::Idle, "first sight counts as seen");

        hub.replace(only_agents, [agent(Activity::Busy, 20)]);
        hub.replace(only_agents, [agent(Activity::Idle, 30)]);
        assert_eq!(activity(&hub), Activity::DoneUnread);

        hub.mark_seen(AgentId::derive("a"));
        assert_eq!(activity(&hub), Activity::Idle);
    }

    #[test]
    fn a_waiting_agent_is_never_done_and_unread() {
        let hub = hub();
        let only_agents = |e: &Entity| matches!(e, Entity::Agent(_));
        let waiting = Activity::Waiting {
            on: AgentWait::Agents { count: 2 },
        };
        hub.replace(only_agents, [agent(Activity::Busy, 10)]);
        hub.replace(only_agents, [agent(waiting.clone(), 20)]);
        assert_eq!(activity(&hub), waiting, "its turn ended, but it isn't done");

        // Once nothing is left to wait for, it's done.
        hub.replace(only_agents, [agent(Activity::Busy, 30)]);
        hub.replace(only_agents, [agent(Activity::Idle, 40)]);
        assert_eq!(activity(&hub), Activity::DoneUnread);
    }

    #[test]
    fn an_update_shows_on_its_agent_until_you_look() {
        let hub = hub();
        let only_agents = |e: &Entity| matches!(e, Entity::Agent(_));
        let id = AgentId::derive("a");
        let update = |hub: &Hub| match hub.get(&EntityKey::Agent(id)) {
            Some(Entity::Agent(agent)) => agent.update.map(|update| update.message),
            other => panic!("no agent: {other:?}"),
        };
        hub.replace(only_agents, [agent(Activity::Busy, 10)]);
        hub.post_update(id, "iOS passes".into());
        assert_eq!(update(&hub).as_deref(), Some("iOS passes"));

        // The observer's next report keeps it, and a newer one replaces it.
        hub.replace(only_agents, [agent(Activity::Busy, 20)]);
        assert_eq!(update(&hub).as_deref(), Some("iOS passes"));
        hub.post_update(id, "Android passes".into());
        assert_eq!(update(&hub).as_deref(), Some("Android passes"));

        hub.mark_seen(id);
        assert_eq!(update(&hub), None);
        hub.replace(only_agents, [agent(Activity::Busy, 30)]);
        assert_eq!(update(&hub), None, "it doesn't come back");
    }

    #[test]
    fn subscribers_start_from_what_they_have() {
        let hub = hub();
        let start = hub.seq();
        hub.apply([Change::Upsert {
            value: agent(Activity::Busy, 5),
        }]);
        let Subscription { start: first, .. } = hub.subscribe(Some(start));
        assert!(matches!(first, Start::Deltas(d) if d.len() == 1));
        let Subscription { start: fresh, .. } = hub.subscribe(None);
        assert!(matches!(fresh, Start::Snapshot(s) if s.entities.len() == 3));
    }

    #[test]
    fn new_agents_default_to_auto_on_a_mac() {
        let key = EntityKey::DeviceSettings(DeviceId::derive("test"));
        match hub().get(&key) {
            Some(Entity::DeviceSettings(settings)) => {
                assert_eq!(settings.default_permission, PermissionMode::Auto);
            }
            other => panic!("no settings: {other:?}"),
        }
    }

    #[test]
    fn folders_become_workspaces_with_a_project() {
        let hub = hub();
        let dir = std::env::temp_dir();
        let first = hub.locate_folder(&dir);
        assert_eq!(hub.locate_folder(&dir), first);
        let snapshot = hub.snapshot();
        assert!(snapshot
            .entities
            .iter()
            .any(|e| matches!(e, Entity::Project(_))));
        assert!(snapshot
            .entities
            .iter()
            .any(|e| matches!(e, Entity::Workspace(w) if w.id == first)));
    }

    fn place(hub: &Hub, folder: &Path) -> Workspace {
        let id = hub.locate_folder(folder);
        match hub.get(&EntityKey::Workspace(id)) {
            Some(Entity::Workspace(workspace)) => workspace,
            other => panic!("no workspace: {other:?}"),
        }
    }

    /// A repository at `root`, with a remote when `remote` names one.
    fn repository(root: &Path, remote: Option<&str>) {
        std::fs::create_dir_all(root.join(".git")).unwrap();
        let config = remote.map_or(String::new(), |url| {
            format!("[remote \"origin\"]\n\turl = {url}\n")
        });
        std::fs::write(root.join(".git/config"), config).unwrap();
    }

    #[test]
    fn a_scratch_folder_is_in_no_project_unless_its_repository_has_a_remote() {
        let dir = TempDir::new();
        let hub = hub();
        hub.scratch_folders(vec![dir.path().join("tmp")]);
        let scratch = dir.path().join("tmp/probe");
        std::fs::create_dir_all(&scratch).unwrap();
        assert_eq!(place(&hub, &scratch).project, None);
        // One git made there with no remote is as throwaway.
        repository(&dir.path().join("tmp/fixture"), None);
        assert_eq!(place(&hub, &dir.path().join("tmp/fixture")).project, None);

        let url = "git@github.com:example-user/comet.git";
        let (kept, clone) = (dir.path().join("comet"), dir.path().join("tmp/comet"));
        repository(&kept, Some(url));
        repository(&clone, Some(url));
        let project = place(&hub, &kept).project;
        assert!(project.is_some());
        assert_eq!(place(&hub, &clone).project, project);
    }

    #[test]
    fn a_worktree_and_an_inner_folder_name_their_main_folder_and_bring_it_along() {
        let dir = TempDir::new();
        let root = maxhq_core::fs_ext::canonicalize(dir.path()).unwrap();
        let (main, tree) = (root.join("comet"), root.join("comet-fix"));
        repository(&main, Some("git@github.com:example-user/comet.git"));
        let git_dir = main.join(".git/worktrees/comet-fix");
        std::fs::create_dir_all(&git_dir).unwrap();
        std::fs::write(git_dir.join("commondir"), "../..").unwrap();
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}", git_dir.display())).unwrap();
        std::fs::create_dir_all(main.join("apps/web")).unwrap();

        let hub = hub();
        let named = |worktree| {
            Some(MainFolder {
                path: main.to_string_lossy().into_owned(),
                worktree,
            })
        };
        let found = place(&hub, &tree);
        assert_eq!(found.main, named(true));
        // The main folder shows though nothing ever ran in it.
        let folders = hub.snapshot().entities.into_iter().filter_map(|e| match e {
            Entity::Workspace(w) => Some((w.location, w.project, w.main)),
            _ => None,
        });
        let of_main = WorkspaceLocation::Folder {
            path: main.to_string_lossy().into_owned(),
        };
        assert!(folders.into_iter().any(|(at, project, main)| at == of_main
            && project == found.project
            && main.is_none()));
        assert_eq!(place(&hub, &main.join("apps/web")).main, named(false));
    }

    #[test]
    fn an_own_folder_is_in_no_project() {
        let hub = hub();
        let dir = std::env::temp_dir().join("dispatcher");
        let own = hub.own_folder(&dir);
        assert_eq!(hub.locate_folder(&dir), own);
        let snapshot = hub.snapshot();
        assert!(!snapshot
            .entities
            .iter()
            .any(|e| matches!(e, Entity::Project(_))));
        assert!(snapshot
            .entities
            .iter()
            .any(|e| matches!(e, Entity::Workspace(w) if w.id == own && w.project.is_none())));
    }

    #[test]
    fn observers_cant_overwrite_or_remove_held_agents() {
        let hub = hub();
        let observed = |e: &Entity| matches!(e, Entity::Agent(_) | Entity::Attention(_));
        let Entity::Agent(mut held) = agent(Activity::Busy, 5) else {
            unreachable!()
        };
        held.control = Control::Held;
        hub.apply_held([Change::Upsert {
            value: Entity::Agent(held),
        }]);
        let question = AttentionEvent {
            id: AttentionId::derive("q"),
            agent: AgentId::derive("a"),
            kind: AttentionKind::Question,
            summary: "which?".into(),
            options: vec![],
            accepts_text: true,
            created_at: Timestamp(5),
            expires_at: None,
            action: None,
            away: None,
        };
        hub.replace(
            observed,
            [agent(Activity::Idle, 9), Entity::Attention(question)],
        );
        assert_eq!(activity(&hub), Activity::Busy);
        hub.replace(observed, []);
        assert_eq!(activity(&hub), Activity::Busy);
        assert!(hub
            .get(&EntityKey::Attention(AttentionId::derive("q")))
            .is_none());

        hub.apply_held([Change::Remove {
            key: EntityKey::Agent(AgentId::derive("a")),
        }]);
        hub.replace(observed, [agent(Activity::Idle, 9)]);
        let observed_again = hub.get(&EntityKey::Agent(AgentId::derive("a")));
        assert!(
            matches!(observed_again, Some(Entity::Agent(a)) if a.control == Control::Observed),
            "released agents are observed again"
        );
    }

    /// A sub-agent of the lead `a`, last active at `at`, as `control`
    /// reports it.
    fn sub(control: Control, at: u64) -> Entity {
        let Entity::Agent(mut sub) = agent(Activity::Busy, at) else {
            unreachable!()
        };
        sub.id = AgentId::derive("sub");
        sub.parent = Some(AgentId::derive("a"));
        sub.control = control;
        Entity::Agent(sub)
    }

    #[test]
    fn observers_dont_bring_back_a_held_sub_agent_that_ended_until_it_runs_again() {
        // Claude Code leaves a stopped sub-agent's files reading as
        // running, so an observer reports it after its driver ended it.
        let hub = hub();
        let observed = |e: &Entity| matches!(e, Entity::Agent(_) | Entity::Attention(_));
        let key = EntityKey::Agent(AgentId::derive("sub"));
        hub.apply_held([Change::Upsert {
            value: sub(Control::Held, 1_000),
        }]);
        hub.apply_held([Change::Remove { key }]);
        hub.sub_ended(AgentId::derive("sub"), Timestamp(2_000));
        hub.replace(observed, [sub(Control::Observed, 1_500)]);
        assert!(hub.get(&key).is_none(), "an ended sub-agent stays ended");
        // Its CLI notes the interruption a moment after the end.
        hub.replace(observed, [sub(Control::Observed, 2_100)]);
        assert!(hub.get(&key).is_none());

        // Sent a message again, it writes long after it ended.
        hub.replace(observed, [sub(Control::Observed, 60_000)]);
        assert!(matches!(hub.get(&key), Some(Entity::Agent(a)) if a.control == Control::Observed));
    }

    #[test]
    fn an_end_told_after_a_restart_takes_away_what_an_observer_showed() {
        let hub = hub();
        let observed = |e: &Entity| matches!(e, Entity::Agent(_) | Entity::Attention(_));
        let key = EntityKey::Agent(AgentId::derive("sub"));
        hub.replace(observed, [sub(Control::Observed, 1_500)]);
        assert!(hub.get(&key).is_some());
        hub.sub_ended(AgentId::derive("sub"), Timestamp(2_000));
        assert!(hub.get(&key).is_none(), "the stale row goes at once");
        hub.replace(observed, [sub(Control::Observed, 1_500)]);
        assert!(hub.get(&key).is_none());

        // Shown by its driver again, it's held, and no end applies.
        hub.apply_held([Change::Upsert {
            value: sub(Control::Held, 3_000),
        }]);
        assert!(hub.get(&key).is_some());
        hub.apply_held([Change::Remove { key }]);
        hub.replace(observed, [sub(Control::Observed, 1_500)]);
        assert!(
            hub.get(&key).is_some(),
            "an end it outlived no longer applies"
        );
    }

    #[test]
    fn observers_never_bring_back_a_deleted_agent() {
        let db = Db::open_in_memory().unwrap();
        let shown = hub();
        let observed = |e: &Entity| matches!(e, Entity::Agent(_) | Entity::Attention(_));
        let lead = AgentId::derive("a");
        let Entity::Agent(mut sub) = agent(Activity::Busy, 5) else {
            unreachable!()
        };
        sub.id = AgentId::derive("sub");
        sub.parent = Some(lead);
        let question = AttentionEvent {
            id: AttentionId::derive("q"),
            agent: lead,
            kind: AttentionKind::Question,
            summary: "which?".into(),
            options: vec![],
            accepts_text: true,
            created_at: Timestamp(5),
            expires_at: None,
            action: None,
            away: None,
        };
        let reports = || {
            [
                agent(Activity::Idle, 9),
                Entity::Agent(sub.clone()),
                Entity::Attention(question.clone()),
            ]
        };
        shown.replace(observed, reports());
        assert!(shown.get(&EntityKey::Agent(lead)).is_some());

        db.mark_deleted(&[lead], Timestamp(10)).unwrap();
        shown.hide_deleted([lead]);
        assert!(shown.is_deleted(lead));
        let gone = |hub: &Hub| hub.snapshot().entities.iter().all(|e| !observed(e));
        assert!(gone(&shown), "what was shown goes");
        shown.replace(observed, reports());
        shown.apply(reports().map(|value| Change::Upsert { value }));
        assert!(gone(&shown), "new reports are dropped");

        let restarted = hub();
        restarted.remember_deleted(&db);
        restarted.replace(observed, reports());
        assert!(gone(&restarted), "and stay dropped after a restart");
    }

    fn models(hub: &Hub, account: AccountId) -> Vec<ModelChoice> {
        match hub.get(&EntityKey::Account(account)) {
            Some(Entity::Account(account)) => account.models,
            other => panic!("no account: {other:?}"),
        }
    }

    #[test]
    fn an_accounts_models_come_back_after_a_restart_until_its_forgotten() {
        let dir = crate::testing::TempDir::new();
        let path = dir.path().join(crate::db::FILE);
        let id = AccountId::derive("codex");
        let account = Entity::Account(Account {
            id,
            device: DeviceId::derive("test"),
            vendor: Vendor::Codex,
            label: "Codex".into(),
            config_dir: "/home/dev/.codex".into(),
            email: None,
            organization: None,
            plan: None,
            models: Vec::new(),
            usage: None,
            usage_failure: None,
            acp: None,
            login: Default::default(),
            origin: None,
            model_server: None,
            reset_notice: None,
            models_version: None,
            by_use: None,
        });
        let list = listed(None, &["GPT-6.1 Sol"]);

        let first = hub();
        first.remember_models(Db::open(&path).unwrap());
        first.set_models(id, list.clone());
        drop(first);

        let second = hub();
        second.remember_models(Db::open(&path).unwrap());
        second.apply([Change::Upsert {
            value: account.clone(),
        }]);
        assert_eq!(models(&second, id), list.models, "a usage check shows them");

        let seq = second.seq();
        second.set_models(id, list.clone());
        assert_eq!(second.seq(), seq, "the same list changes nothing");

        second.forget_models(id);
        let third = hub();
        third.remember_models(Db::open(&path).unwrap());
        third.apply([Change::Upsert { value: account }]);
        assert!(models(&third, id).is_empty());
    }

    #[test]
    fn an_old_cli_that_answers_last_doesnt_bring_its_models_back() {
        let dir = crate::testing::TempDir::new();
        let path = dir.path().join(crate::db::FILE);
        let hub = hub();
        hub.remember_models(Db::open(&path).unwrap());
        let id = AccountId::derive("codex");
        let account = codex_account(id, codex_usage(1, None));
        hub.apply([account.clone()]);
        let shown = |hub: &Hub| match hub.get(&EntityKey::Account(id)) {
            Some(Entity::Account(account)) => (account.models, account.models_version),
            other => panic!("no account: {other:?}"),
        };
        let old = listed(Some("2.1.341"), &["Opus 5.5"]);
        let new = listed(Some("2.1.358"), &["Opus 5.6", "Opus 5.5"]);
        hub.set_models(id, old.clone());
        assert_eq!(shown(&hub), (old.models.clone(), old.version.clone()));

        // The newer list shows at once, before the next usage check.
        hub.set_models(id, new.clone());
        assert_eq!(shown(&hub), (new.models.clone(), new.version.clone()));

        // An agent on the old CLI answers after it, and so does one that
        // doesn't say its version.
        hub.set_models(id, old.clone());
        hub.set_models(id, listed(None, &["Opus 5.5"]));
        assert_eq!(shown(&hub), (new.models.clone(), new.version.clone()));

        // So it goes after a restart, whose usage check names no models.
        let restarted = self::hub();
        restarted.remember_models(Db::open(&path).unwrap());
        restarted.apply([account]);
        restarted.set_models(id, old.clone());
        assert_eq!(shown(&restarted), (new.models, new.version));

        // Once you roll the CLI back, the older one's list is right.
        restarted.take_older_models(Vendor::Claude);
        restarted.set_models(id, old.clone());
        assert_ne!(
            shown(&restarted).0,
            old.models,
            "another vendor's went back"
        );
        restarted.take_older_models(Vendor::Codex);
        restarted.set_models(id, old.clone());
        assert_eq!(shown(&restarted), (old.models, old.version));
    }

    fn shown_usage(hub: &Hub, account: AccountId) -> Option<Usage> {
        match hub.get(&EntityKey::Account(account)) {
            Some(Entity::Account(account)) => account.usage,
            other => panic!("no account: {other:?}"),
        }
    }

    fn reset_credits(hub: &Hub, account: AccountId) -> Option<u32> {
        shown_usage(hub, account)?.reset_credits
    }

    fn reset_expiry(hub: &Hub, account: AccountId) -> Option<Vec<Option<Timestamp>>> {
        shown_usage(hub, account)?.reset_credit_expiry
    }

    fn codex_usage(at: u64, count: Option<u32>) -> Usage {
        Usage {
            checked_at: Timestamp(at),
            source: maxhq_protocol::model::UsageSource::CodexAppServer,
            windows: Vec::new(),
            reset_credits: count,
            reset_credit_expiry: None,
        }
    }

    fn codex_account(id: AccountId, usage: Usage) -> Change {
        Change::Upsert {
            value: Entity::Account(Account {
                id,
                device: DeviceId::derive("test"),
                vendor: Vendor::Codex,
                label: "Codex".into(),
                config_dir: "/home/dev/.codex".into(),
                email: None,
                organization: None,
                plan: None,
                models: Vec::new(),
                usage: Some(usage),
                usage_failure: None,
                acp: None,
                login: Default::default(),
                origin: None,
                model_server: None,
                reset_notice: None,
                models_version: None,
                by_use: None,
            }),
        }
    }

    #[test]
    fn a_reading_that_doesnt_say_shows_the_last_banked_resets() {
        let hub = hub();
        let id = AccountId::derive("codex");
        let usage = codex_usage;
        let account = |usage: Usage| codex_account(id, usage);
        hub.apply([account(usage(10, Some(2)))]);
        assert_eq!(reset_credits(&hub, id), Some(2));

        // A rollout says nothing, and the count stays.
        hub.apply([account(usage(20, None))]);
        assert_eq!(reset_credits(&hub, id), Some(2));

        // The reading after a reset is spent wins, and an agent's reading
        // after it that doesn't say keeps it.
        hub.set_usage(id, usage(30, Some(1)));
        assert_eq!(reset_credits(&hub, id), Some(1));
        hub.set_usage(id, usage(40, None));
        assert_eq!(reset_credits(&hub, id), Some(1));

        // An older reading with another count changes nothing.
        hub.apply([account(usage(25, Some(2)))]);
        assert_eq!(reset_credits(&hub, id), Some(1));

        // A newer one does.
        hub.apply([account(usage(50, Some(0)))]);
        assert_eq!(reset_credits(&hub, id), Some(0));
    }

    #[test]
    fn the_listed_expiry_dates_last_while_the_count_does() {
        let hub = hub();
        let id = AccountId::derive("codex");
        let account = |usage: Usage| codex_account(id, usage);
        let listed = |at: u64, count: u32, expiry: Vec<Option<Timestamp>>| Usage {
            reset_credit_expiry: Some(expiry),
            ..codex_usage(at, Some(count))
        };
        let two = vec![Some(Timestamp(5_000)), None];
        hub.apply([account(listed(10, 2, two.clone()))]);
        assert_eq!(reset_expiry(&hub, id), Some(two.clone()));
        assert_eq!(hub.banked_resets(id), (Some(2), Some((Timestamp(10), 2))));

        // Reads that only count, or a rollout that says nothing, keep them.
        hub.apply([account(codex_usage(20, Some(2)))]);
        assert_eq!(reset_expiry(&hub, id), Some(two.clone()));
        hub.set_usage(id, codex_usage(30, None));
        assert_eq!(reset_expiry(&hub, id), Some(two.clone()));
        // The same list again doesn't count as a new one.
        hub.apply([account(listed(35, 2, two.clone()))]);
        assert_eq!(hub.banked_resets(id), (Some(2), Some((Timestamp(10), 2))));

        // Once a reset is spent the old list no longer says which is left.
        hub.set_usage(id, codex_usage(40, Some(1)));
        assert_eq!(reset_expiry(&hub, id), None);
        assert_eq!(hub.banked_resets(id), (Some(1), Some((Timestamp(10), 2))));

        // A list for the new count shows, and an older one changes nothing.
        let one = vec![None];
        hub.set_usage(id, listed(50, 1, one.clone()));
        assert_eq!(reset_expiry(&hub, id), Some(one.clone()));
        hub.apply([account(listed(38, 2, two.clone()))]);
        assert_eq!(reset_expiry(&hub, id), Some(one));
        assert_eq!(hub.banked_resets(id), (Some(1), Some((Timestamp(50), 1))));

        // None left shows no dates.
        hub.apply([account(codex_usage(60, Some(0)))]);
        assert_eq!(reset_expiry(&hub, id), None);
    }

    fn inbox(hub: &Hub) -> Inbox {
        match hub.get(&EntityKey::Agent(AgentId::derive("a"))) {
            Some(Entity::Agent(agent)) => agent.inbox,
            other => panic!("no agent: {other:?}"),
        }
    }

    #[test]
    fn every_upsert_shows_the_kept_inbox() {
        let hub = hub();
        let settled = Inbox {
            settled: Some(maxhq_protocol::model::Settled {
                at: Timestamp(3),
                by: maxhq_protocol::model::Settler::You,
            }),
            ..Inbox::default()
        };
        hub.set_inbox(AgentId::derive("a"), settled.clone());
        hub.apply([Change::Upsert {
            value: agent(Activity::Idle, 5),
        }]);
        assert_eq!(inbox(&hub), settled, "an agent seen later shows it");
        assert_eq!(hub.filed(), [AgentId::derive("a")]);

        let seq = hub.seq();
        hub.set_inbox(AgentId::derive("a"), Inbox::default());
        assert_eq!(inbox(&hub), Inbox::default());
        assert!(hub.seq() > seq, "the change goes out as a delta");
        assert!(hub.filed().is_empty(), "the default isn't kept");

        hub.restore_inboxes(HashMap::from([(AgentId::derive("a"), settled.clone())]));
        hub.apply([Change::Upsert {
            value: agent(Activity::Busy, 6),
        }]);
        assert_eq!(
            inbox(&hub),
            settled,
            "an observer's report doesn't clear it"
        );
    }

    #[test]
    fn every_upsert_shows_the_kept_pr_links() {
        let hub = hub();
        let link = PullLink {
            key: maxhq_core::pulls::key("owner/repo", 12),
            source: maxhq_protocol::pulls::LinkSource::Created,
            at: Timestamp(3),
            snapshot: None,
            watch: None,
        };
        let pulls = |hub: &Hub| match hub.get(&EntityKey::Agent(AgentId::derive("a"))) {
            Some(Entity::Agent(agent)) => agent.pulls,
            other => panic!("no agent: {other:?}"),
        };
        hub.set_pulls(AgentId::derive("a"), vec![link.clone()]);
        hub.apply([Change::Upsert {
            value: agent(Activity::Idle, 5),
        }]);
        assert_eq!(
            pulls(&hub),
            [link],
            "an observer's report doesn't clear them"
        );

        let seq = hub.seq();
        hub.set_pulls(AgentId::derive("a"), Vec::new());
        assert!(pulls(&hub).is_empty());
        assert!(hub.seq() > seq, "the change goes out as a delta");
    }

    #[test]
    fn a_name_stands_over_every_reported_title_until_you_clear_it() {
        let hub = hub();
        let id = AgentId::derive("a");
        let title = |hub: &Hub| match hub.get(&EntityKey::Agent(id)) {
            Some(Entity::Agent(agent)) => agent.title,
            other => panic!("no agent: {other:?}"),
        };
        let reported = |title: &str| match agent(Activity::Idle, 5) {
            Entity::Agent(agent) => Change::Upsert {
                value: Entity::Agent(Agent {
                    title: title.into(),
                    ..agent
                }),
            },
            _ => unreachable!(),
        };
        hub.set_name(id, Some("Kept".into()));
        hub.apply([reported("first")]);
        assert_eq!(title(&hub), "Kept", "an agent seen later shows it");
        hub.set_name(id, None);
        assert_eq!(title(&hub), "first");

        let seq = hub.seq();
        hub.set_name(id, Some("Mine".into()));
        assert_eq!(title(&hub), "Mine");
        assert!(hub.seq() > seq, "the change goes out as a delta");
        hub.apply_held([reported("second")]);
        assert_eq!(title(&hub), "Mine", "a later title doesn't replace it");
        hub.set_name(id, Some("Mine again".into()));
        hub.set_name(id, None);
        assert_eq!(title(&hub), "second", "the last reported title comes back");

        hub.set_name(id, Some("Mine".into()));
        hub.hide_deleted([id]);
        assert!(hub.lock().names.is_empty(), "deleting forgets the name");
    }

    #[test]
    fn the_observers_have_reported_once_each_says_so() {
        let both = hub();
        assert!(!both.observers_reported(), "not while none runs");
        let mut claude = both.first_pass();
        let mut codex = both.first_pass();
        claude.done();
        claude.done();
        assert!(!both.observers_reported(), "a second call doesn't count");
        codex.done();
        assert!(both.observers_reported());

        let one = hub();
        let mut claude = one.first_pass();
        let crashed = one.first_pass();
        drop(crashed);
        claude.done();
        assert!(
            !one.observers_reported(),
            "an observer that stopped short never counts"
        );
    }

    #[test]
    fn the_watcher_hears_each_change_of_a_lead_agents_activity() {
        let hub = hub();
        let mut moves = hub.watch_moves();
        hub.apply([Change::Upsert {
            value: agent(Activity::Busy, 5),
        }]);
        hub.apply([Change::Upsert {
            value: agent(Activity::Busy, 6),
        }]);
        hub.apply([Change::Upsert {
            value: agent(Activity::Idle, 7),
        }]);
        let Entity::Agent(mut sub) = agent(Activity::Busy, 8) else {
            unreachable!()
        };
        sub.id = AgentId::derive("sub");
        sub.parent = Some(AgentId::derive("a"));
        hub.apply([Change::Upsert {
            value: Entity::Agent(sub),
        }]);

        let first = moves.try_recv().unwrap();
        assert_eq!((first.from, first.to), (None, Activity::Busy));
        let second = moves.try_recv().unwrap();
        assert_eq!(
            (second.from, second.to, second.at),
            (Some(Activity::Busy), Activity::Idle, Timestamp(7))
        );
        assert!(
            moves.try_recv().is_err(),
            "sub-agents and repeats aren't told"
        );
        let leads = hub.leads();
        assert_eq!(leads.len(), 1);
        assert_eq!(
            hub.subagents(AgentId::derive("a"))[0].id,
            AgentId::derive("sub")
        );
        assert_eq!(
            hub.reported(AgentId::derive("a"))
                .map(|agent| agent.activity),
            Some(Activity::Idle)
        );
    }

    fn shown(hub: &Hub) -> Vec<Agent> {
        hub.pick(|entity| match entity {
            Entity::Agent(agent) => Some(agent.clone()),
            _ => None,
        })
    }

    fn sessions(hub: &Hub, entities: Vec<Entity>) {
        hub.replace_sessions(|entity| matches!(entity, Entity::Agent(_)), entities);
    }

    #[test]
    fn an_ended_session_stays_across_restarts_until_maxhq_holds_it() {
        let db = Db::open_in_memory().unwrap();
        let first = hub();
        first.remember_ended(db.clone());
        sessions(&first, vec![agent(Activity::Busy, 2)]);
        sessions(&first, Vec::new());
        let ended = shown(&first);
        assert_eq!(ended.len(), 1);
        assert!(matches!(ended[0].link, AgentLink::Down { .. }));
        assert_eq!((ended[0].pid, &ended[0].activity), (None, &Activity::Idle));

        // After a restart it shows again before any observer reports.
        let second = hub();
        second.remember_ended(db.clone());
        assert_eq!(shown(&second), ended);

        // Held by MaxHQ, it shows once, and no longer as ended.
        let Entity::Agent(mut held) = agent(Activity::Idle, 3) else {
            unreachable!()
        };
        held.control = Control::Held;
        second.apply_held([Change::Upsert {
            value: Entity::Agent(held),
        }]);
        sessions(&second, Vec::new());
        let now = shown(&second);
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].control, Control::Held);
        let third = hub();
        third.remember_ended(db);
        assert!(shown(&third).is_empty());
    }

    /// What the hub settled for the one agent it shows.
    fn notify(hub: &Hub) -> Option<(NotifyLevel, NotifyBy)> {
        let shown = shown(hub).remove(0);
        shown.notify.map(|notify| (notify.level, notify.by))
    }

    /// The folder [`agent`] runs in, which is in no project of yours.
    fn folder(hub: &Hub) -> Change {
        Change::Upsert {
            value: Entity::Workspace(Workspace {
                id: WorkspaceId::derive("w"),
                project: Some(ProjectId::derive("scratch")),
                device: hub.device().id,
                location: WorkspaceLocation::Folder {
                    path: "/scratch".into(),
                },
                managed: None,
                clone: None,
                main: None,
            }),
        }
    }

    #[test]
    fn a_changed_setting_settles_every_agent_anew() {
        let hub = hub();
        hub.apply([folder(&hub)]);
        sessions(&hub, vec![agent(Activity::Busy, 2)]);
        assert_eq!(
            notify(&hub),
            None,
            "the device lists no projects of yours yet"
        );
        hub.apply([Change::Upsert {
            value: Entity::HiddenProjects(maxhq_protocol::model::HiddenProjects {
                device: hub.device().id,
                projects: Vec::new(),
                own: Some(Vec::new()),
            }),
        }]);
        let elsewhere = Some((NotifyLevel::NeedsYou, NotifyBy::Elsewhere));
        assert_eq!(notify(&hub), elsewhere);

        let mut settings = default_settings(hub.device());
        settings.notify.agents = NotifyLevel::Nothing;
        hub.apply([Change::Upsert {
            value: Entity::DeviceSettings(settings),
        }]);
        assert_eq!(
            notify(&hub),
            Some((NotifyLevel::Nothing, NotifyBy::Device)),
            "without waiting for the next report"
        );

        // Your pick for the agent is over all of it, until you clear it.
        let picked = Inbox {
            notify: Some(NotifyLevel::Everything),
            ..Inbox::default()
        };
        hub.set_inbox(AgentId::derive("a"), picked);
        assert_eq!(notify(&hub), None);
        hub.set_inbox(AgentId::derive("a"), Inbox::default());
        assert_eq!(notify(&hub), Some((NotifyLevel::Nothing, NotifyBy::Device)));
    }

    #[test]
    fn a_session_a_program_wanted_quiet_stays_quiet_once_it_ended() {
        let db = Db::open_in_memory().unwrap();
        let first = hub();
        first.remember_ended(db.clone());
        let Entity::Agent(mut hushed) = agent(Activity::Busy, 2) else {
            unreachable!()
        };
        // As the variable in its environment would have it, which a test
        // can't give a process it doesn't start.
        hushed.pid = None;
        hushed.notify = Some(AgentNotify {
            level: NotifyLevel::Nothing,
            by: NotifyBy::Program,
            hushed: true,
        });
        let quiet = Some((NotifyLevel::Nothing, NotifyBy::Program));
        sessions(&first, vec![Entity::Agent(hushed)]);
        assert_eq!(notify(&first), quiet);
        sessions(&first, Vec::new());
        assert_eq!(notify(&first), quiet, "it ended");
        let second = hub();
        second.remember_ended(db);
        assert_eq!(notify(&second), quiet, "after a restart");
    }

    #[test]
    fn a_session_replaced_in_its_process_goes() {
        let hub = hub();
        sessions(&hub, vec![agent(Activity::Idle, 2)]);
        let Entity::Agent(mut cleared) = agent(Activity::Idle, 3) else {
            unreachable!()
        };
        cleared.id = AgentId::derive("b");
        sessions(&hub, vec![Entity::Agent(cleared)]);
        let now = shown(&hub);
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].id, AgentId::derive("b"));
    }
}
