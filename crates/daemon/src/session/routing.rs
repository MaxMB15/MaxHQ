// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Agents on a priority list. [`maxhq_core::routing`] decides where on its
//! list an agent runs. This gathers what that needs, carries the answer out
//! as a queued switch, and shows where each agent stands.
//!
//! It works on what happens, never on a timer that looks around: a message
//! for the agent, a limit that cut its turn off, a new usage reading, a
//! refill, your asking. The one timer is for an agent that was cut off with
//! every step used up, and goes off when the first has room again. An idle
//! agent moves with its next message, so going back costs nothing until
//! then. With lists off none of this runs.
//!
//! Moving is a convenience, so where it could cost work the agent stays.
//! What it left running goes on before a limit moves it, a mode the other
//! CLI lacks keeps it here, and it only goes back into a session with room
//! for what happened since. A message on its way that doesn't make it is
//! back in the queue.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use maxhq_core::handoff;
use maxhq_core::routing::{self, Cut, Decision, Limits, Standing, Step};
use maxhq_protocol::agents::{Actor, AgentOrigin, Permission};
use maxhq_protocol::ids::{AccountId, AgentId, WorkspaceId};
use maxhq_protocol::message::{ActionOutcome, AgentSpec};
use maxhq_protocol::model::{Account, Activity, LoginKind, PermissionMode, UsageWindow, Vendor};
use maxhq_protocol::routing::{
    AgentRoute, RouteEnd, RouteHeld, RouteHold, RouteLimit, RouteMove, RouteNext, RouteSource,
    RouteStep, RouteWhy,
};
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::tasks::Maker;
use maxhq_protocol::time::Timestamp;
use maxhq_protocol::timeline::{ItemBody, ItemId, ItemStatus, TimelineEvent, TimelineItem};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;
use tracing::info;
use uuid::Uuid;

use super::held::{is_busy, Handoff, Held, Native, Reaching};
use super::recovery::routed_message;
use super::{refused, Input, Manager};
use crate::drive::Action;
use crate::hub::{Hub, Moved};

/// How long a step an agent couldn't move to is left out.
const SKIP_FOR: u64 = 60 * 60 * 1000;

/// How long a limit that cut a turn off counts when nobody says when it
/// resets.
const CUT_FOR: u64 = 60 * 60 * 1000;

/// How far below used up a reading has to be, and how long after the cut,
/// before it says the limit that cut a turn off has lifted. One made at the
/// cut can still lag behind it.
const LIFTED_BELOW: f64 = 90.0;
const LIFTED_AFTER: u64 = 2 * 60 * 1000;

/// How long after `maxd` starts an agent that was cut off waits for a
/// reading of the accounts it could go to.
const READ_WITHIN: u64 = 2 * 60 * 1000;

const DAY: u64 = 24 * 60 * 60 * 1000;

/// What an agent that can't move hears you say.
/// Why no agent goes to a step that costs money you didn't agree to.
const BY_USE: &str = "It costs money by use. Remove the step and add it again to allow that.";

const NO_LIST: &str = "This agent has no priority list to follow.";
const ALL_USED_UP: &str = "Every step of the priority list is used up. The agent goes on with the \
                           first one that has room again.";

/// What's kept with an agent about its list.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Route {
    /// Whether it stays on what it runs, as you picked that.
    stays: bool,
    /// When it last moved.
    since: Option<Timestamp>,
    /// Its moves of the last day that it didn't have to make.
    moves: Vec<Timestamp>,
    /// The limit that cut it off last, while it lasts, so a restart of
    /// `maxd` doesn't send it back there.
    cut: Option<AccountCut>,
    /// The line about its last move, until its timeline has it.
    line: Option<Line>,
    /// Set from a move to another account until the agent gets something
    /// done there, so one whose CLI doesn't come up, or keeps ending, goes
    /// on elsewhere.
    unproven: bool,
    /// The conversation the first message there took along, until then. A
    /// message that comes back takes it again.
    handed: Option<Handoff>,
}

impl Route {
    pub(super) fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// Whether the agent moved to another account and got nothing done
    /// there yet.
    pub(super) fn is_unproven(&self) -> bool {
        self.unproven
    }

    /// The agent got something done where it runs now.
    pub(super) fn proven(&mut self) {
        self.unproven = false;
        self.handed = None;
    }

    /// Keeps the conversation a message takes along, for when it comes
    /// back.
    pub(super) fn handing(&mut self, handed: Option<Handoff>) {
        self.handed = handed.filter(|_| self.unproven);
    }

    /// The conversation a message that came back took along.
    pub(super) fn take_handed(&mut self) -> Option<Handoff> {
        self.handed.take()
    }

    /// What a fork of the agent takes along: whether it stays.
    pub(super) fn of_fork(&self) -> Self {
        Self::starting(self.stays, None)
    }

    /// How a new agent's list has it start.
    pub(super) fn starting(stays: bool, line: Option<Line>) -> Self {
        Self {
            stays,
            line,
            ..Self::default()
        }
    }
}

/// The line about a move on a timeline.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Line {
    moved: RouteMove,
    back_at: Option<Timestamp>,
}

/// A move along a list that's queued as a switch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Routed {
    pub(super) line: Line,
    /// Whether the agent could have stayed.
    by_choice: bool,
    /// What tells an agent whose turn was cut off to go on there. It's only
    /// for where the move goes, so it goes with a move that isn't made.
    pub(super) go_on: Option<String>,
}

impl Routed {
    /// Whether you asked for the move.
    pub(super) fn is_asked(&self) -> bool {
        self.line.moved.reason == RouteWhy::Asked
    }
}

/// A limit that cut a turn off, for every agent on its account.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct AccountCut {
    account: AccountId,
    /// The model the limit covers, as a usage window names it, or none for
    /// the whole account.
    scope: Option<String>,
    limit: RouteLimit,
    at: Timestamp,
    until: Timestamp,
}

/// What the manager keeps of priority lists beside the agents themselves.
#[derive(Default)]
pub(super) struct Routes {
    /// Whether this device's agents go by lists. Off, nothing here is
    /// looked at or kept.
    on: bool,
    /// Where each agent with a list stands, as clients see it.
    shown: HashMap<AgentId, AgentRoute>,
    /// The limits that cut turns off, while they last.
    cuts: Vec<AccountCut>,
    /// The accounts an agent couldn't move to, until when and why.
    skipped: HashMap<(AgentId, AccountId), (Timestamp, String)>,
    /// The agents that were cut off with every step used up, and when the
    /// first step has room again.
    waits: HashMap<AgentId, Timestamp>,
    /// The agents that were cut off and can't move yet, since something
    /// they started still runs or a switch of theirs is under way.
    held_up: HashSet<AgentId>,
    /// Until when an account nobody read the usage of since `maxd` started
    /// takes no agent that was cut off, as it may be used up too.
    read_by: Option<Timestamp>,
    /// What tells the manager when something lists go by changed.
    watch: Option<Watch>,
}

/// A task that ends with it.
struct Watch(tokio::task::JoinHandle<()>);

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl Routes {
    /// Forgets an agent that's gone.
    pub(super) fn forget(&mut self, lead: AgentId) {
        self.shown.remove(&lead);
        self.waits.remove(&lead);
        self.held_up.remove(&lead);
        self.skipped.retain(|(agent, _), _| *agent != lead);
    }

    /// Where an agent stands on its list.
    pub(super) fn shown(&self, lead: AgentId) -> Option<&AgentRoute> {
        self.shown.get(&lead)
    }
}

/// Who a step is weighed for.
struct Runner {
    /// The agent, or none for one that starts.
    lead: Option<AgentId>,
    guest: Option<WorkspaceId>,
    /// Who had it started, if an agent, a key or a task did.
    origin: Option<AgentOrigin>,
    /// The permission mode it runs in.
    mode: PermissionMode,
    /// Whether you gave this very agent its list, so it may go anywhere on
    /// it.
    asked: bool,
}

/// What of an entity priority lists go by. The device's own list and rules
/// come with the request that changes them.
#[derive(PartialEq)]
enum Part {
    Usage(Vec<UsageWindow>, Option<String>),
    Steps(Option<Vec<RouteStep>>),
}

/// The part of an entity lists go by, if it has one. A reading that says
/// the same as the last is the same.
fn part(entity: &Entity) -> Option<Part> {
    match entity {
        Entity::Account(account) => {
            let usage = account.usage.as_ref();
            let failed = account.usage_failure.as_ref();
            Some(Part::Usage(
                usage.map_or_else(Vec::new, |usage| usage.windows.clone()),
                failed.map(|failure| failure.reason.clone()),
            ))
        }
        Entity::ProjectSettings(settings) => Some(Part::Steps(settings.routing.clone())),
        _ => None,
    }
}

/// Tells the manager when something lists go by changed.
async fn watch(hub: Hub, tx: mpsc::UnboundedSender<Input>) {
    let mut deltas = hub.subscribe(None).deltas;
    let mut last: HashMap<EntityKey, Part> = HashMap::new();
    loop {
        let parts: Vec<(EntityKey, Part)> = match deltas.recv().await {
            Ok(delta) => (delta.changes.iter())
                .filter_map(|change| match change {
                    Change::Upsert { value } => Some((value.key(), part(value)?)),
                    Change::Remove { .. } => None,
                })
                .collect(),
            // Changes went missing, and what's there now covers them.
            Err(RecvError::Lagged(_)) => hub.pick(|entity| Some((entity.key(), part(entity)?))),
            Err(RecvError::Closed) => return,
        };
        let mut stale = false;
        for (key, part) in parts {
            if last.get(&key) != Some(&part) {
                last.insert(key, part);
                stale = true;
            }
        }
        if stale && tx.send(Input::RoutesStale).is_err() {
            return;
        }
    }
}

impl Manager {
    /// Takes up the limits that cut the held agents off before a restart,
    /// and the waits for one to lift.
    pub(super) fn restore_routes(&mut self) {
        if !self.device_settings().routing.on {
            return;
        }
        self.routes_on();
        let now = self.clock.wall();
        let cuts: Vec<AccountCut> = self
            .held
            .values()
            .filter_map(|held| held.route.cut.clone())
            .filter(|cut| cut.until > now)
            .collect();
        for cut in cuts {
            self.keep_cut(cut);
        }
        // The agents that were cut off are looked at once the accounts they
        // could go to have been read.
        self.routes.read_by = Some(Timestamp(now.0 + READ_WITHIN));
        for lead in self.cut_leads() {
            self.routes.waits.insert(lead, now);
        }
        self.show_routes();
    }

    /// Has this device's agents go by lists.
    fn routes_on(&mut self) {
        self.routes.on = true;
        let task = tokio::spawn(watch(self.hub.clone(), self.tx.clone()));
        self.routes.watch = Some(Watch(task));
    }

    /// The agents a usage limit cut off that didn't go on since.
    fn cut_leads(&self) -> Vec<AgentId> {
        (self.held.iter())
            .filter(|(_, held)| is_cut(held))
            .map(|(lead, _)| *lead)
            .collect()
    }

    /// An account by its ID.
    fn account(&self, id: AccountId) -> Option<Account> {
        match self.hub.get(&EntityKey::Account(id)) {
            Some(Entity::Account(account)) => Some(account),
            _ => None,
        }
    }

    /// The list an agent goes by, and whose it is: its own, its project's
    /// or its device's. An empty one means none.
    fn list_of(&self, lead: AgentId) -> Option<(RouteSource, Vec<RouteStep>)> {
        // You pick the dispatcher's account in its bar, and it goes by that.
        // Its folder tells it from the start, before it's the dispatcher.
        if !self.routes.on || self.in_home(lead) {
            return None;
        }
        let own = self.hub.inbox(lead).routing;
        match own {
            Some(steps) => listed(RouteSource::Agent, steps),
            None => self.list_at(self.held.get(&lead)?.agent.workspace),
        }
    }

    /// The list a new agent in `workspace` goes by.
    fn list_at(&self, workspace: WorkspaceId) -> Option<(RouteSource, Vec<RouteStep>)> {
        if !self.routes.on {
            return None;
        }
        let project = self
            .workspace_settings(workspace)
            .and_then(|settings| settings.routing);
        match project {
            Some(steps) => listed(RouteSource::Project, steps),
            None => listed(RouteSource::Device, self.device_settings().routing.steps),
        }
    }

    /// Each step of a list as it stands for `who`.
    fn weighed(&self, who: &Runner, steps: &[RouteStep]) -> Vec<Step> {
        let held = who.lead.and_then(|lead| self.held.get(&lead));
        steps
            .iter()
            .map(|step| {
                let Some(account) = self.account(step.account) else {
                    return Step {
                        limits: Limits::Unknown,
                        cut: None,
                        blocked: Some("The account isn't on this device any more.".to_owned()),
                        tokens: 0,
                        spare: step.spare,
                        known: false,
                    };
                };
                let unpaid = !step.by_use && costs_by_use(&account);
                Step {
                    limits: routing::limits_of(&account, step.model.as_deref()),
                    cut: self.cut_on(&account, step.model.as_deref()),
                    blocked: match unpaid {
                        true => Some(BY_USE.to_owned()),
                        false => self.kept_off(who, &account),
                    },
                    tokens: held.map_or(0, |held| move_tokens(held, step)),
                    spare: step.spare,
                    known: who.asked || held.is_some_and(|held| self.may_return(held, step)),
                }
            })
            .collect()
    }

    /// Whether an agent goes back to `step` by itself: it runs on that
    /// account, left a session there with room for what happened since, or
    /// would start clean there, as with a task that starts fresh each run.
    fn may_return(&self, held: &Held, step: &RouteStep) -> bool {
        if held.account == step.account {
            return true;
        }
        match held.natives.iter().find(|one| one.account == step.account) {
            Some(native) => native.has_room("", &[]),
            None if self.loading.unread(held.agent.id) => false,
            None => (self.timelines.get(&held.agent.id))
                .is_some_and(|timeline| handoff::starts_clean(timeline.items())),
        }
    }

    /// Whether the grant an agent was started under keeps it off
    /// `account`: that of the agent or key that had it started, and one
    /// that was taken back allows nothing. A task of yours names one
    /// account only to say what it runs on, so your list goes before it.
    fn grant_bars(&self, origin: Option<AgentOrigin>, account: &Account) -> bool {
        let of_mine = |origin: &AgentOrigin| match origin.by {
            Actor::Task { task } => self.task_maker(task) == Some(Maker::User),
            _ => false,
        };
        let Some(origin) = origin.filter(|origin| !of_mine(origin)) else {
            return false;
        };
        let grant = self.agent_tools.permissions.get(&origin.permission);
        !grant.is_some_and(|grant| lets(grant, account))
    }

    /// Why an agent can't run under `account`, if it can't.
    fn kept_off(&self, who: &Runner, account: &Account) -> Option<String> {
        if let Some(lead) = who.lead
            && let Some((until, reason)) = self.routes.skipped.get(&(lead, account.id))
            && *until > self.clock.wall()
        {
            return Some(reason.clone());
        }
        let held = who.lead.and_then(|lead| self.held.get(&lead));
        // It runs there now, whatever a look around says.
        if held.is_some_and(|held| held.account == account.id) {
            return None;
        }
        if self.grant_bars(who.origin, account) {
            return Some("The agent that started it may not use this account.".to_owned());
        }
        // A plan never turns into work on the way.
        if !maxhq_core::agents::offers(account.vendor, who.mode) {
            return Some(format!("{} has no plan mode.", account.vendor.name()));
        }
        if (who.guest).is_some_and(|guest| self.guest_lacks(account.vendor, guest)) {
            return Some(format!(
                "{}'s CLI isn't installed in this container.",
                account.vendor.name()
            ));
        }
        if let Err(reason) = self.tools_here(account, who.guest) {
            return Some(reason);
        }
        let may = match who.lead {
            Some(lead) => self.account_to(lead, account.id).map(|_| ()),
            None => {
                let dir = std::path::PathBuf::from(&account.config_dir);
                self.login_for(
                    account.vendor,
                    account.id,
                    dir,
                    account.login,
                    who.guest.is_some(),
                )
                .and_then(|login| self.check_sign_in(&login, who.guest.is_some()))
            }
        };
        may.err()
    }

    /// The limit that cut a turn on `model` of `account`'s off, while it
    /// lasts.
    fn cut_on(&self, account: &Account, model: Option<&str>) -> Option<Cut> {
        let now = self.clock.wall();
        self.routes
            .cuts
            .iter()
            .filter(|cut| cut.account == account.id && cut.until > now)
            .find(|cut| match &cut.scope {
                None => true,
                Some(scope) => {
                    let windows = account.usage.iter().flat_map(|usage| &usage.windows);
                    windows
                        .filter(|window| window.scope.as_ref() == Some(scope))
                        .any(|window| routing::covers_model(account, window, model))
                }
            })
            .map(|cut| Cut {
                limit: cut.limit.clone(),
                until: cut.until,
            })
    }

    /// What an agent's list has it do now, with whose list it is and its
    /// steps. None without a list.
    fn routed(&self, lead: AgentId, asked: bool) -> Option<(RouteSource, Vec<RouteStep>, Look)> {
        let held = self.held.get(&lead)?;
        let (source, steps) = self.list_of(lead)?;
        let who = Runner {
            lead: Some(lead),
            guest: held.guest,
            origin: held.origin,
            mode: held.mode,
            asked: source == RouteSource::Agent,
        };
        let step = self.step_in(&steps, held);
        let weighed = self.weighed(&who, &steps);
        let decision = routing::decide(
            self.clock.wall(),
            &self.device_settings().routing,
            &weighed,
            &Standing {
                step,
                stays: held.route.stays,
                busy: self.works(lead),
                since: held.route.since,
                moves: &held.route.moves,
                asked,
            },
        );
        Some((source, steps, Look { step, decision }))
    }

    /// Whether an agent has something running that a move would end: a
    /// turn, a prompt, a sub-agent, a command it left in the background, or
    /// a wakeup it set. A CLI that's still being read may have any of them.
    /// What waits in its queue goes along. This is the one place that says
    /// so for priority lists.
    pub(super) fn works(&self, lead: AgentId) -> bool {
        if self.mid_turn(lead) || self.adopting.contains_key(&lead) {
            return true;
        }
        let session = self.held.get(&lead).and_then(|held| self.session_of(held));
        let Some(hold) = session.and_then(|session| self.holds.get(&session)) else {
            return false;
        };
        let read_again = matches!(hold.reaching, Some(Reaching::Again | Reaching::Restored));
        let mut agents = self.subs_of(lead);
        agents.push(lead);
        read_again
            || (self.attention.values()).any(|open| agents.contains(&open.agent))
            // The driver is asked itself, since a message on its way hides
            // what it would say.
            || hold.driver.keeper(lead).is_some_and(|keeper| keeper.is_work())
    }

    /// Whether an agent's list may move it now at all.
    fn may_route(&self, lead: AgentId) -> bool {
        self.held.get(&lead).is_some_and(|held| {
            held.switch.is_none() && held.paused.is_none() && held.fault.is_none()
        }) && !self.has_left(lead)
            && !self.is_stopping(lead)
            && !self.mid_turn(lead)
            && !self.loading.waits(lead)
    }

    /// Moves an agent along its list before `action`, when that's a message
    /// that starts a turn and the list says so. The message then waits
    /// behind the switch.
    pub(super) fn route_before(&mut self, lead: AgentId, action: &Action) {
        let Action::Send {
            agent,
            text,
            attachments,
            ..
        } = action
        else {
            return;
        };
        if *agent != lead || !self.may_route(lead) {
            return;
        }
        let Some((_, steps, look)) = self.routed(lead, false) else {
            return;
        };
        let Decision::Move { to, why, back_at } = look.decision else {
            return;
        };
        // A message so long that the conversation wouldn't fit beside it
        // goes to the agent as it is, unless it can't go on there anyway.
        // A session it left there takes both, or a fresh one does.
        let kinds: Vec<_> = attachments
            .iter()
            .map(|staged| staged.attachment.kind)
            .collect();
        let forced = matches!(why, RouteWhy::UsedUp { .. });
        let left = self.held.get(&lead).and_then(|held| {
            let there = |native: &&Native| native.account == steps[to].account;
            held.natives.iter().find(there)
        });
        let fits = match left {
            Some(native) => native.has_room(text, &kinds),
            None => handoff::has_room(text, &kinds, handoff::Usage::default()),
        };
        if fits || forced {
            self.route_to(lead, &steps, to, (why, back_at), None);
        }
    }

    /// Queues the move of an agent to step `to`, telling it to go on after
    /// with `go_on`.
    fn route_to(
        &mut self,
        lead: AgentId,
        steps: &[RouteStep],
        to: usize,
        (why, back_at): (RouteWhy, Option<Timestamp>),
        go_on: Option<String>,
    ) {
        let (Some(step), Some(held)) = (steps.get(to), self.held.get(&lead)) else {
            return;
        };
        let Some(account) = self.account(step.account) else {
            return;
        };
        let from = self.route_end(
            held.account,
            held.vendor(),
            held.login,
            held.model.as_deref(),
        );
        let line = Line {
            moved: RouteMove {
                from,
                to: self.route_end(
                    account.id,
                    account.vendor,
                    account.login,
                    step.model.as_deref(),
                ),
                reason: why.clone(),
                at_start: false,
            },
            back_at,
        };
        let effort = self.start_effort(
            account.vendor,
            account.id,
            step.model.as_deref(),
            step.effort.clone(),
        );
        info!(%lead, step = to, ?why, "the agent moves along its priority list");
        let routed = Routed {
            line,
            by_choice: matches!(
                why,
                RouteWhy::RoomAgain | RouteWhy::Kept { .. } | RouteWhy::AheadOfPace { .. }
            ),
            go_on,
        };
        self.routes.waits.remove(&lead);
        self.queue_route(lead, step, effort, routed);
    }

    /// What a line about a move says of one end of it.
    fn route_end(
        &self,
        account: AccountId,
        vendor: Vendor,
        login: LoginKind,
        model: Option<&str>,
    ) -> RouteEnd {
        let paid = (self.account(account)).is_some_and(|account| costs_by_use(&account));
        RouteEnd {
            account,
            vendor,
            local: login == LoginKind::ModelServer,
            by_use: paid,
            model: model.filter(|model| !model.is_empty()).map(|model| {
                self.label_of(account, model)
                    .unwrap_or_else(|| model.to_owned())
            }),
        }
    }

    /// Where a new agent starts, by the list its workspace has: on the step
    /// `spec` names, or on the first with room when that one has none. An
    /// agent that names an account without a model gets its step's.
    pub(super) fn route_start(
        &self,
        mut spec: AgentSpec,
        workspace: WorkspaceId,
    ) -> (AgentSpec, Route) {
        let plain = Route::default();
        let guest = (self.workspaces.container(workspace)).map(|_| workspace);
        let Some((_, steps)) = self.list_at(workspace) else {
            return (spec, plain);
        };
        let Some(account) = self.account(spec.account) else {
            return (spec, plain);
        };
        let pick = routing::step_of(&steps, &account, spec.model.as_deref()).or_else(|| {
            // Only the account was named, so its first step says the rest.
            let first = || steps.iter().position(|step| step.account == account.id);
            spec.model.is_none().then(first).flatten()
        });
        let Some(pick) = pick else {
            return (spec, plain);
        };
        let who = Runner {
            lead: None,
            guest,
            origin: spec.origin.as_deref().copied(),
            mode: spec.permission.unwrap_or_else(|| self.default_mode()),
            asked: false,
        };
        let weighed = self.weighed(&who, &steps);
        let rules = self.device_settings().routing;
        let start = routing::start(self.clock.wall(), &rules, &weighed, pick);
        let step = &steps[start.step];
        let Some(to) = self.account(step.account) else {
            return (spec, plain);
        };
        let line = start.why.map(|reason| Line {
            moved: RouteMove {
                from: self.route_end(
                    account.id,
                    account.vendor,
                    account.login,
                    steps[pick].model.as_deref(),
                ),
                to: self.route_end(to.id, to.vendor, to.login, step.model.as_deref()),
                reason,
                at_start: true,
            },
            back_at: start.back_at,
        });
        if start.step != pick || spec.effort.is_none() {
            spec.effort.clone_from(&step.effort);
        }
        spec.vendor = to.vendor;
        spec.account = to.id;
        spec.model.clone_from(&step.model);
        (spec, Route::starting(start.stays, line))
    }

    /// What a caller that starts agents hears of the list `workspace` has:
    /// the step a new one goes to now, or none without a list.
    pub(super) fn preferred(&self, workspace: Option<WorkspaceId>) -> Option<Value> {
        let (_, steps) = match workspace {
            Some(workspace) => self.list_at(workspace)?,
            None if self.routes.on => {
                listed(RouteSource::Device, self.device_settings().routing.steps)?
            }
            None => return None,
        };
        let who = Runner {
            lead: None,
            guest: workspace.filter(|at| self.workspaces.container(*at).is_some()),
            origin: None,
            mode: self.default_mode(),
            asked: false,
        };
        let rules = self.device_settings().routing;
        let weighed = self.weighed(&who, &steps);
        let to = routing::start(self.clock.wall(), &rules, &weighed, 0).step;
        if weighed[to].blocked.is_some() {
            return None;
        }
        let step = &steps[to];
        Some(json!({
            "vendor": self.account(step.account)?.vendor,
            "account": step.account,
            "model": step.model,
            "note": "The user's priority list has new agents start here now. Do so unless the \
                     user named a vendor or model, or the work needs another.",
        }))
    }

    /// An agent does something else now. When its turn ran into a usage
    /// limit, that limit counts for every agent on the account from then on,
    /// and this one goes on with the next step, if its list has one with
    /// room.
    pub(super) fn route_moved(&mut self, moved: &Moved) {
        let lead = moved.agent;
        if !self.routes.on || !self.held.contains_key(&lead) {
            return;
        }
        if let Activity::WaitingForLimitReset { resets_at } = &moved.to
            && moved.from.as_ref().is_some_and(is_busy)
        {
            self.note_cut(lead, *resets_at);
            self.route_cut(lead);
            self.show_routes();
        } else {
            self.show_route(lead);
        }
    }

    /// Keeps the limit that cut `lead`'s turn off.
    fn note_cut(&mut self, lead: AgentId, resets_at: Option<Timestamp>) {
        let now = self.clock.wall();
        let Some(held) = self.held.get(&lead) else {
            return;
        };
        let Some(account) = self.account(held.account) else {
            return;
        };
        let hit = routing::limit_hit(&account, held.model.as_deref());
        let resets_at = resets_at
            .or_else(|| hit.as_ref().and_then(|window| window.resets_at))
            .filter(|at| *at > now);
        let cut = AccountCut {
            account: account.id,
            scope: hit.as_ref().and_then(|window| window.scope.clone()),
            limit: RouteLimit {
                window_minutes: hit.as_ref().map_or(0, |window| window.window_minutes),
                model: hit.and_then(|window| window.name.or(window.scope)),
                resets_at,
            },
            at: now,
            until: resets_at.unwrap_or(Timestamp(now.0 + CUT_FOR)),
        };
        if let Some(held) = self.held.get_mut(&lead) {
            held.route.cut = Some(cut.clone());
        }
        self.keep_cut(cut);
        self.mark_dirty(lead);
    }

    fn keep_cut(&mut self, cut: AccountCut) {
        let now = self.clock.wall();
        self.routes.cuts.retain(|kept| {
            kept.until > now && (kept.account != cut.account || kept.scope != cut.scope)
        });
        self.routes.cuts.push(cut);
    }

    /// Moves an agent a limit cut off on to a step with room, or has it
    /// wait for the first one. While something it started still runs, or a
    /// switch of its is under way, it's looked at again once that's over.
    pub(super) fn route_cut(&mut self, lead: AgentId) {
        self.routes.waits.remove(&lead);
        self.routes.held_up.remove(&lead);
        let gone = !self.routes.on || self.has_left(lead);
        // One you paused, or that couldn't be brought back, waits for you.
        let waits = self.held.get(&lead).is_some_and(|held| {
            is_cut(held) && !gone && held.paused.is_none() && held.fault.is_none()
        });
        if !waits || !self.goes_on(lead) || !self.follows_list(lead) {
            return;
        }
        if !self.may_route(lead) {
            self.routes.held_up.insert(lead);
            return;
        }
        let Some((_, steps, look)) = self.routed(lead, false) else {
            return;
        };
        match look.decision {
            Decision::Move { to, why, back_at } => match self.unread_until(lead, &steps) {
                Some(until) => {
                    self.routes.waits.insert(lead, until);
                }
                None => {
                    let go_on = routed_message(&self.cut(lead).items);
                    self.route_to(lead, &steps, to, (why, back_at), Some(go_on));
                }
            },
            Decision::Stay(Some((_, RouteHold::Busy))) => {
                self.routes.held_up.insert(lead);
            }
            Decision::Wait { until: Some(until) } => {
                self.routes.waits.insert(lead, until);
            }
            // Its own account has room again, so what carries it on there
            // does.
            _ => {}
        }
    }

    /// Whether an agent a limit cut off goes on by itself, unless you
    /// turned that off for it.
    fn goes_on(&self, lead: AgentId) -> bool {
        self.hub.inbox(lead).continue_at_limit != Some(false)
    }

    /// Whether a held lead goes by a list: what it runs is one of the
    /// steps, and you didn't pick it to stay there.
    pub(super) fn follows_list(&self, lead: AgentId) -> bool {
        let Some(held) = self.held.get(&lead).filter(|held| !held.route.stays) else {
            return false;
        };
        self.list_of(lead)
            .is_some_and(|(_, steps)| self.step_in(&steps, held).is_some())
    }

    /// The step of `steps` an agent runs, if it's one of them.
    fn step_in(&self, steps: &[RouteStep], held: &Held) -> Option<usize> {
        let account = self.account(held.account)?;
        routing::step_of(steps, &account, held.model.as_deref())
    }

    /// Until when an agent that was cut off waits for a reading of the
    /// accounts on `steps`, right after `maxd` started, if it does.
    fn unread_until(&self, lead: AgentId, steps: &[RouteStep]) -> Option<Timestamp> {
        let until = self.routes.read_by.filter(|at| *at > self.clock.wall())?;
        let own = self.held.get(&lead)?.account;
        (steps.iter())
            .any(|step| step.account != own && self.is_unread(step.account))
            .then_some(until)
    }

    /// Whether nobody knows yet how an account stands: it isn't there, or
    /// its usage wasn't read. This is the one place that says so for
    /// priority lists.
    fn is_unread(&self, account: AccountId) -> bool {
        self.account(account).is_none_or(|account| {
            account.login != LoginKind::ModelServer
                && account.usage.is_none()
                && account.usage_failure.is_none()
        })
    }

    /// Looks again at the agents that were cut off and had something under
    /// way, once it's over.
    pub(super) fn routes_held_up(&mut self) {
        let free: Vec<AgentId> = (self.routes.held_up.iter().copied())
            .filter(|lead| self.may_route(*lead) && !self.works(*lead))
            .collect();
        for lead in free {
            self.route_cut(lead);
            self.show_route(lead);
        }
    }

    /// When the first step of an agent that was cut off has room again.
    pub(super) fn routes_deadline(&self) -> Option<Instant> {
        let wall = self.clock.wall();
        let at = self.routes.waits.values().min()?;
        Some(self.clock.now() + Duration::from_millis(at.0.saturating_sub(wall.0)))
    }

    /// Looks at the agents whose first step has room again.
    pub(super) fn routes_due(&mut self) {
        let now = self.clock.wall();
        let due: Vec<AgentId> = self
            .routes
            .waits
            .iter()
            .filter(|(_, at)| **at <= now)
            .map(|(lead, _)| *lead)
            .collect();
        for lead in due {
            self.route_cut(lead);
            self.show_route(lead);
        }
    }

    /// Something lists go by changed. A limit a new reading shows lifted
    /// holds nobody any more, and an agent that waited for a step with room
    /// goes there.
    pub(super) fn routes_stale(&mut self) {
        match (self.routes.on, self.device_settings().routing.on) {
            (false, false) => return,
            (true, false) => return self.routes_off(),
            (false, true) => {
                self.routes_on();
                self.note_cuts();
            }
            (true, true) => {}
        }
        let hub = self.hub.clone();
        self.routes.cuts.retain(|cut| {
            let Some(Entity::Account(account)) = hub.get(&EntityKey::Account(cut.account)) else {
                return false;
            };
            let lifted = account.usage.is_some_and(|usage| {
                usage.checked_at.0 >= cut.at.0 + LIFTED_AFTER
                    && (usage.windows.iter())
                        .filter(|window| window.scope.is_none() || window.scope == cut.scope)
                        .all(|window| window.used_percent < LIFTED_BELOW)
            });
            !lifted
        });
        self.route_waiting();
    }

    /// You turned lists off. Every agent stays on what it runs now, and a
    /// move that waited is taken back.
    fn routes_off(&mut self) {
        self.routes = Routes::default();
        let leads: Vec<AgentId> = self.held.keys().copied().collect();
        for lead in leads {
            self.cancel_route(lead);
            self.publish(lead);
        }
    }

    /// Forgets the limits that cut turns off on `account`, whose usage a
    /// reset refilled.
    pub(super) fn limits_lifted(&mut self, account: AccountId) {
        if !self.routes.on {
            return;
        }
        self.routes.cuts.retain(|cut| cut.account != account);
        for held in self.held.values_mut() {
            held.route.cut.take_if(|cut| cut.account == account);
        }
        self.route_waiting();
    }

    /// Looks again at the agents a limit cut off, and shows where each
    /// agent stands.
    fn route_waiting(&mut self) {
        for lead in self.cut_leads() {
            self.route_cut(lead);
        }
        self.show_routes();
    }

    /// Takes up the limits that cut agents off while lists were off, so
    /// they go on with a step that has room.
    fn note_cuts(&mut self) {
        let now = self.clock.wall();
        for lead in self.cut_leads() {
            let resets_at = (self.held.get(&lead)).and_then(|held| match &held.agent.activity {
                Activity::WaitingForLimitReset { resets_at } => *resets_at,
                _ => held.limit_resets_at,
            });
            if resets_at.is_none_or(|at| at > now) {
                self.note_cut(lead, resets_at);
            }
        }
    }

    /// Notes a pick of yours that `outcome` says went through, and hands
    /// the outcome on.
    pub(super) fn picked_if(
        &mut self,
        agent: AgentId,
        picks: bool,
        outcome: ActionOutcome,
    ) -> ActionOutcome {
        if picks && outcome == ActionOutcome::Done {
            self.picked(agent);
        }
        outcome
    }

    /// You picked what an agent runs, so its list leaves it there.
    pub(super) fn picked(&mut self, agent: AgentId) {
        if !self.routes.on {
            return;
        }
        if let Some(held) = self.held.get_mut(&agent)
            && !held.route.stays
        {
            held.route.stays = true;
            self.save(agent);
            self.show_route(agent);
        }
    }

    /// Keeps an agent where it is, and takes back a move along its list
    /// that waits.
    pub(super) fn route_stay(&mut self, lead: AgentId) -> ActionOutcome {
        self.picked(lead);
        self.routes.waits.remove(&lead);
        self.routes.held_up.remove(&lead);
        self.cancel_route(lead);
        self.show_route(lead);
        ActionOutcome::Done
    }

    /// Has an agent go by its list again, and with `now` moves it to the
    /// first step with room.
    pub(super) fn route_follow(&mut self, lead: AgentId, now: bool) -> ActionOutcome {
        let Some((_, steps, look)) = self.routed(lead, true) else {
            return refused(NO_LIST);
        };
        if let Some(held) = self.held.get_mut(&lead) {
            held.route.stays = false;
        }
        self.save(lead);
        // One that runs something the list doesn't have only gets back on
        // it by a move.
        if !now && look.step.is_some() {
            self.route_cut(lead);
            self.show_route(lead);
            return ActionOutcome::Done;
        }
        let outcome = match look.decision {
            Decision::Move { to, why, back_at } => {
                let cut = self.held.get(&lead).is_some_and(is_cut);
                let go_on = cut.then(|| routed_message(&self.cut(lead).items));
                self.route_to(lead, &steps, to, (why, back_at), go_on);
                ActionOutcome::Done
            }
            Decision::Stay(_) => ActionOutcome::Done,
            Decision::Wait { .. } => refused(ALL_USED_UP),
        };
        self.show_route(lead);
        outcome
    }

    /// Puts the line about an agent's move on its timeline.
    pub(super) fn route_line(&mut self, lead: AgentId, line: Line) {
        let now = self.clock.wall();
        let item = TimelineItem {
            id: ItemId(format!("maxhq-routed-{}", Uuid::now_v7())),
            agent: lead,
            turn: None,
            parent: None,
            ordinal: 0,
            status: ItemStatus::Completed,
            started_at: Some(now),
            completed_at: Some(now),
            body: ItemBody::Routed {
                moved: Box::new(line.moved),
                back_at: line.back_at,
            },
        };
        self.timeline_events(vec![(lead, TimelineEvent::Upsert { item })]);
    }

    /// An agent's move along its list was made.
    pub(super) fn route_made(&mut self, lead: AgentId, routed: &Routed) {
        // It goes on here now, so nothing is owed at the old limit's reset.
        self.drop_carry_on(lead);
        let now = self.clock.wall();
        let moved = &routed.line.moved;
        let Some(held) = self.held.get_mut(&lead) else {
            return;
        };
        let route = &mut held.route;
        route.since = Some(now);
        route.moves.retain(|at| at.0 + DAY > now.0);
        if routed.by_choice {
            route.moves.push(now);
        }
        route.stays = false;
        route.unproven = moved.from.account != moved.to.account;
        route.handed = None;
        self.save(lead);
        if self.device_settings().routing.notify {
            self.hub.post_update(lead, told(&routed.line.moved));
        }
        self.show_route(lead);
    }

    /// An agent couldn't move along its list. It says so, leaves the step
    /// out for a while, and goes on where it is, or with the next step when
    /// it can't.
    pub(super) fn route_failed(&mut self, lead: AgentId, routed: &Routed, reason: &str) {
        let moved = &routed.line.moved;
        let reason = reason.trim_end_matches('.');
        self.notice(
            lead,
            &format!(
                "MaxHQ couldn't move this agent to {}: {reason}.",
                name(&moved.to)
            ),
        );
        let until = Timestamp(self.clock.wall().0 + SKIP_FOR);
        (self.routes.skipped).insert((lead, moved.to.account), (until, reason.to_owned()));
    }

    /// An agent's CLI didn't come up, or keeps ending. When it got nothing
    /// done since a move along its list, it goes on with another step, which
    /// can be the one it left. Returns whether it does.
    pub(super) fn route_fault(&mut self, lead: AgentId) -> bool {
        let Some(held) = self.held.get_mut(&lead) else {
            return false;
        };
        if !std::mem::take(&mut held.route.unproven) || held.switch.is_some() {
            return false;
        }
        // What it was to go on with goes along, wherever it goes.
        let go_on = held.owed.clone();
        let account = held.account;
        let fault = held.fault.clone();
        self.take_back(lead);
        let Some(reason) = fault else {
            return false;
        };
        let until = Timestamp(self.clock.wall().0 + SKIP_FOR);
        (self.routes.skipped).insert((lead, account), (until, reason.clone()));
        let Some((_, steps, look)) = self.routed(lead, false) else {
            return false;
        };
        let (to, back_at) = match look.decision {
            Decision::Move { to, back_at, .. } => (to, back_at),
            // With nowhere to go on, it waits where it came from, unless
            // that didn't come up either.
            _ => {
                let from = (self.held.get(&lead))
                    .and_then(|held| held.natives.last())
                    .map(|native| native.account)
                    .filter(|from| !self.routes.skipped.contains_key(&(lead, *from)));
                match steps.iter().position(|step| Some(step.account) == from) {
                    Some(to) => (to, None),
                    None => return false,
                }
            }
        };
        if let Some(held) = self.held.get_mut(&lead) {
            held.fault = None;
        }
        self.route_to(
            lead,
            &steps,
            to,
            (RouteWhy::Blocked { reason }, back_at),
            go_on,
        );
        true
    }

    /// Shows where every agent stands.
    pub(super) fn show_routes(&mut self) {
        let leads: Vec<AgentId> = self.held.keys().copied().collect();
        for lead in leads {
            self.show_route(lead);
        }
    }

    /// Shows where an agent stands on its list, when that changed.
    pub(super) fn show_route(&mut self, lead: AgentId) {
        if let Some(held) = self.held.get_mut(&lead)
            && let Some(line) = held.route.line.take()
        {
            self.mark_dirty(lead);
            self.route_line(lead, line);
        }
        if !self.routes.on {
            return;
        }
        let shown = self.routed(lead, false).map(|(source, steps, look)| {
            let (mut next, mut held) = (None, None);
            match look.decision {
                Decision::Move { to, why, .. } => next = Some(RouteNext { step: at(to), why }),
                Decision::Stay(Some((step, by))) => held = Some(RouteHeld { step: at(step), by }),
                Decision::Stay(None) | Decision::Wait { .. } => {}
            }
            AgentRoute {
                source,
                steps,
                step: look.step.map(at),
                stays: self.held.get(&lead).is_some_and(|held| held.route.stays),
                next,
                held,
            }
        });
        if self.routes.shown.get(&lead) == shown.as_ref() {
            return;
        }
        match shown {
            Some(shown) => self.routes.shown.insert(lead, shown),
            None => self.routes.shown.remove(&lead),
        };
        self.publish(lead);
    }
}

/// Where an agent is on its list, and what the list has it do.
struct Look {
    step: Option<usize>,
    decision: Decision,
}

/// A list with its owner, unless it's empty.
fn listed(source: RouteSource, steps: Vec<RouteStep>) -> Option<(RouteSource, Vec<RouteStep>)> {
    (!steps.is_empty()).then_some((source, steps))
}

/// A step's place, as clients count it. A list has at most
/// [`maxhq_protocol::routing::MAX_STEPS`].
fn at(step: usize) -> u8 {
    u8::try_from(step).unwrap_or(u8::MAX)
}

/// About how many tokens a move of `held` to `step` reads again: its whole
/// context on the same account, whose cache is cold for another model. On
/// another one it's the conversation MaxHQ hands over, after the session it
/// left there before, if there's one.
fn move_tokens(held: &Held, step: &RouteStep) -> u64 {
    let used = |context: Option<maxhq_protocol::model::ContextUsage>| {
        context.map_or(0, |context| u64::from(context.used_tokens))
    };
    let context = used(held.agent.context);
    if step.account == held.account {
        return context;
    }
    let left = held
        .natives
        .iter()
        .find(|native| native.account == step.account)
        .map_or(0, |native| used(native.context));
    left + context.min(handoff::TOKEN_CAP)
}

/// Whether an account costs money by use, as an API key or a cloud service
/// does. A model server that doesn't say may.
fn costs_by_use(account: &Account) -> bool {
    (account.by_use).unwrap_or(account.login == LoginKind::ModelServer)
}

/// Whether a grant lets agents run under `account`.
fn lets(grant: &Permission, account: &Account) -> bool {
    grant.vendors.contains(&account.vendor)
        && (grant.accounts.as_ref()).is_none_or(|allowed| allowed.contains(&account.id))
}

/// Whether a usage limit cut an agent off and it didn't go on since.
fn is_cut(held: &Held) -> bool {
    held.cut_at_limit || matches!(held.agent.activity, Activity::WaitingForLimitReset { .. })
}

/// How a line from MaxHQ names one end of a move.
fn name(end: &RouteEnd) -> String {
    let vendor = match end.local {
        true if end.by_use => "a cloud service",
        true => "Local",
        false => end.vendor.name(),
    };
    match &end.model {
        Some(model) => format!("{vendor} ({model})"),
        None => vendor.to_owned(),
    }
}

/// What a notification about a move says.
fn told(moved: &RouteMove) -> String {
    let (from, to) = (name(&moved.from), name(&moved.to));
    match &moved.reason {
        RouteWhy::RoomAgain => format!("Back on {to}, which has room again."),
        RouteWhy::Asked => format!("Goes on with {to}."),
        RouteWhy::UsedUp { .. } => format!("{from} is used up, so {to} goes on."),
        RouteWhy::Kept { .. } | RouteWhy::AheadOfPace { .. } => {
            format!("Goes on with {to} to save some of {from}.")
        }
        RouteWhy::Blocked { .. } => format!("Can't run on {from}, so {to} goes on."),
    }
}
