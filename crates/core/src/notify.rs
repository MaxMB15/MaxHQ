// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Which changes to an agent alert you, shared by the desktop's
//! notifications and `maxd`'s pushes to phones. The app owns every alert,
//! and the CLIs' own alerts stay off.
//!
//! An agent that needs input alerts at once, unless its pane has focus. A
//! finished turn, an update, a usage limit and a resume after the limit
//! alert only when no pane shows the agent, in any window. Each alert shows
//! once per prompt or per state, and goes away when the state it was about
//! clears. An agent that waits on its own work has not finished, so it
//! never alerts. Updates from one agent within [`UPDATE_QUIET`] alert once,
//! and each later one quietly takes the notification's place. `maxd` has
//! no panes, so for it nothing covers an alert.
//!
//! An agent coming back from a restart shows as starting, then as it was.
//! A finished turn or a limit it had before it went down isn't new, so it
//! doesn't alert again: those alert only out of a turn, or with activity
//! newer than what the app last saw.
//!
//! An account's device says when it sent a notice before one of the
//! account's banked resets expires, and the app shows that notice too.
//!
//! A device names the agents its restart cut off, the ones that were working
//! or waiting on you, and they get one notification between them, whose
//! click opens the list of them. It shows once, even when the app itself
//! starts again soon after: the app remembers the reports it showed.
//!
//! An action an agent asked you to do alerts by its own clock, which its
//! device keeps: once when it's asked and once for each reminder, while
//! that moment is fresh, so a restart or an app that starts late doesn't
//! alert again for one it had. An agent shown as needing you because it
//! waits on an action doesn't alert for that, and isn't news once the
//! action closes. An action you put off with Later leaves the screen until
//! it comes back.
//!
//! A prompt, an action or a run that waits on your review that you dismiss,
//! on any device, leaves the screen and doesn't alert or remind again,
//! while the next thing its agent asks does.
//!
//! A run that waits on your review, as a release at its signing step,
//! alerts once for each environment it waits on, when the device that
//! watches first shows it. Gates a device already showed when the app
//! first heard from it went out before, unless they're fresh, so a
//! restart doesn't alert again. A gate that goes and comes back, as a run
//! that asks again at a later job, alerts again.
//!
//! A finished turn says what it ended with, in the reply's own first
//! sentence or heading, and names what it left running by the CLI's own
//! words for it, never by a command line. An alert about an agent that
//! says just what its last alert said, within its device's
//! [`maxhq_protocol::model::DeviceSettings::repeat_alert_minutes`], doesn't
//! show again, so an agent that ends turn after turn the same way alerts
//! once. A prompt always shows, since it waits on you.
//!
//! Each agent alerts you about everything, only when it needs you or not at
//! all, and an agent that starts another one may ask to hear its alerts
//! instead. [`audience`] decides that for each alert, and an alert that
//! isn't for you goes no further, so a phone, the Mac and the bell agree. A
//! prompt that went to such an agent alerts you after all once that agent
//! can't hear it any more.
//!
//! The rules live in [`Notifier`], and a [`NotificationSender`] puts the
//! result on screen or on its way to a phone, so tests check the rules
//! with a fake sender.

use std::collections::{BTreeMap, HashMap, HashSet};

use maxhq_protocol::actions::{ActionMark, ActionNeed};
use maxhq_protocol::attention::{show_hidden, AttentionEvent, AttentionKind};
use maxhq_protocol::clis::CliUpdateNotice;
use maxhq_protocol::disks::{DiskLevel, LowDisk};
use maxhq_protocol::forge::Forge;
use maxhq_protocol::ids::{AccountId, AgentId, AttentionId, DeviceId, MergeWaitId, RunGateId};
use maxhq_protocol::model::{
    Account, Activity, Agent, Device, DeviceRestart, ResetNotice, Tool, Vendor,
    DEFAULT_REPEAT_ALERT_MINUTES,
};
use maxhq_protocol::notify::NotifyBy;
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::pulls::{MergeWait, MergeWaitState};
use maxhq_protocol::run_gates::RunGate;
use maxhq_protocol::state::{Change, Delta, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;

use crate::inbox::is_cleared;
use crate::store::Store;

pub mod audience;
pub mod gist;
#[cfg(any(test, feature = "testing"))]
pub mod testing;

/// One notification to show.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notification {
    /// Stable for what it's about, so showing it again replaces it.
    pub id: String,
    /// The agent it's about, for the click.
    pub agent: AgentId,
    /// The agent's title.
    pub title: String,
    /// Where the agent runs, such as `maxhq on devbox`.
    pub subtitle: Option<String>,
    /// What happened.
    pub body: String,
    /// Whether it plays a sound, which only prompts do.
    pub sound: bool,
}

/// What a notification's Dismiss puts away.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Dismissal {
    /// A prompt or an action an agent waits on you with.
    Prompt(AttentionId),
    /// A run that waits on your review.
    RunGate(RunGateId),
}

impl Dismissal {
    /// What the notification with this ID waits on you with, if it does.
    /// Only those have a Dismiss, as the rest say what's over.
    pub fn of(id: &str) -> Option<Self> {
        let (kind, about) = id.split_once(':')?;
        match kind {
            NEEDS_INPUT | ACTION => about.parse().ok().map(Self::Prompt),
            RUN_GATE => about.parse().ok().map(Self::RunGate),
            _ => None,
        }
    }
}

/// What the IDs of the notifications that wait on you start with.
const NEEDS_INPUT: &str = "needs-input";
const ACTION: &str = "action";
const RUN_GATE: &str = "run-gate";

/// Puts notifications on screen and takes them off.
pub trait NotificationSender: Send {
    /// Shows a notification, replacing any with the same ID.
    fn deliver(&self, notification: &Notification);
    /// Shows an alert about an agent's state. A sender that needs to know
    /// what the alert is about, as `maxd`'s pushes and the desktop's
    /// settings do, reads `alert` and its `kind`, and the rest just deliver
    /// it.
    fn alert(&self, notification: &Notification, alert: Alert, kind: PushKind) {
        let _ = (alert, kind);
        self.deliver(notification);
    }
    /// Shows a notice that isn't about an agent, such as one before a
    /// banked reset expires, which the `kind` switch turns off. A sender
    /// that only takes alerts about agents, as `maxd`'s do, drops it.
    fn notice(&self, notification: &Notification, kind: PushKind) {
        let _ = kind;
        self.deliver(notification);
    }
    /// Puts a newer alert in the place of one about the same thing, without
    /// alerting again, as for an update soon after another. A sender that
    /// can't do that quietly shows it as it shows the first.
    fn replace(&self, notification: &Notification, alert: Alert, kind: PushKind) {
        self.alert(notification, alert, kind);
    }
    /// Hands an alert to the agent that started the one it's about, which
    /// asked to hear it. `yours_too` says whether it reached you as well.
    /// Only `maxd`, which can message that agent, passes it on.
    fn starter(&self, notification: &Notification, alert: Alert, kind: PushKind, yours_too: bool) {
        let _ = (notification, alert, kind, yours_too);
    }
    /// Takes these notifications off screen, if they're still there.
    fn remove(&self, ids: &[String]);
    /// Takes every notification from this app off screen.
    fn remove_all(&self);
}

/// What an alert is about. Each kind holds while one state does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Alert {
    /// The agent is waiting on this prompt.
    NeedsInput(AttentionId),
    /// The agent finished a turn you haven't looked at.
    Done,
    /// The agent hit a usage limit.
    Limit,
    /// The agent is working again after a usage limit.
    Resume,
    /// The agent posted an update you haven't looked at.
    Update,
    /// The agent asked you to do something, or that action reminded you.
    Action(AttentionId),
}

/// How long after an update's alert a later one from the same agent takes
/// its place quietly, in milliseconds.
pub const UPDATE_QUIET: u64 = 2 * 60 * 1000;

/// How old an action's newest alert may be, in milliseconds, and still
/// show: one older went out when it was new, before a restart or before
/// the app started.
pub const ACTION_FRESH: u64 = 5 * 60 * 1000;

/// How long a run may have waited, in milliseconds, and still alert the
/// first time the app hears from the device that watches it. One older
/// went out before the app started, and the bell and the badge hold it.
pub const RUN_GATE_FRESH: u64 = 10 * 60 * 1000;

/// How old a restart's report may be, in milliseconds, and still show the
/// first time the app sees its device. The app starts with the Mac, so it
/// often first sees the Mac's report just after `maxd` makes it.
pub const RESTART_FRESH: u64 = 10 * 60 * 1000;

impl Alert {
    /// Which switch, on the phone or on the Mac, turns this alert off. A
    /// prompt that's an error is an error, and a resume is about a limit.
    pub fn kind(self, attention: Option<AttentionKind>) -> PushKind {
        match (self, attention) {
            (Self::NeedsInput(_), Some(AttentionKind::Error)) => PushKind::Error,
            (Self::NeedsInput(_) | Self::Action(_), _) => PushKind::NeedsInput,
            (Self::Done, _) => PushKind::Finished,
            (Self::Limit | Self::Resume, _) => PushKind::Limit,
            (Self::Update, _) => PushKind::Update,
        }
    }

    /// The notification ID. A prompt has its own, and the other kinds have
    /// one per agent.
    fn id(self, agent: AgentId) -> String {
        match self {
            Self::NeedsInput(attention) => format!("{NEEDS_INPUT}:{attention}"),
            Self::Done => format!("done:{agent}"),
            Self::Limit => format!("limit:{agent}"),
            Self::Resume => format!("resume:{agent}"),
            Self::Update => format!("update:{agent}"),
            Self::Action(attention) => format!("{ACTION}:{attention}"),
        }
    }

    /// Whether the state this alert is about still holds.
    fn holds(self, agent: &Agent) -> bool {
        let activity = &agent.activity;
        match self {
            Self::NeedsInput(id) => {
                matches!(activity, Activity::NeedsInput { attention } if *attention == id)
            }
            Self::Done => *activity == Activity::DoneUnread,
            Self::Limit => matches!(activity, Activity::WaitingForLimitReset { .. }),
            Self::Resume => working(activity),
            Self::Update => agent.update.is_some(),
            // Its event's removal or a Later takes it off.
            Self::Action(_) => true,
        }
    }
}

/// What the app's panes show, across every window.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Panes {
    /// The agent whose pane has focus, in the window that has focus.
    pub focused: Option<AgentId>,
    /// Every agent whose pane shows in a window on screen.
    pub visible: HashSet<AgentId>,
}

impl Panes {
    /// Whether the panes already tell you what an alert would. A prompt
    /// waits on you, so it still alerts unless its pane has focus.
    fn cover(&self, agent: AgentId, alert: Alert) -> bool {
        self.focused == Some(agent)
            || (!matches!(alert, Alert::NeedsInput(_) | Alert::Action(_))
                && self.visible.contains(&agent))
    }
}

/// Remembers which restart reports the app put on screen, across its own
/// runs, so one it showed isn't shown again when the app starts again
/// while the report is still fresh.
pub trait RestartsShown: Send {
    /// Whether the report whose notification has this ID showed before.
    fn shown(&self, id: &str) -> bool;
    /// Notes that it showed.
    fn note(&self, id: &str);
}

/// An alert about something that waits on you, which didn't reach you.
struct Unsaid {
    agent: AgentId,
    notification: Notification,
    alert: Alert,
    kind: PushKind,
}

/// Decides which notifications to show and clear as the view changes.
pub struct Notifier {
    sender: Box<dyn NotificationSender>,
    /// Each agent's last activity the app could see, with its last activity
    /// time then. An agent on a link that's down keeps the one from
    /// before, so its alerts neither clear nor repeat while the link is
    /// down.
    seen: HashMap<AgentId, (Activity, Timestamp)>,
    /// What's on screen now, by ID.
    shown: BTreeMap<String, (AgentId, Alert)>,
    /// The last reset notice each account the app could see had.
    resets: HashMap<AccountId, Option<ResetNotice>>,
    /// The last restart report each device the app could see had.
    restarts: HashMap<DeviceId, Option<DeviceRestart>>,
    /// The disks that ran short of room on each device, as last seen.
    low_disks: HashMap<DeviceId, Vec<LowDisk>>,
    /// The restart reports earlier runs of the app showed, when it keeps
    /// them.
    restarts_shown: Option<Box<dyn RestartsShown>>,
    /// When each agent's newest update the app could see came, if it has
    /// one, and when the last one that alerted came.
    updates: HashMap<AgentId, (Option<Timestamp>, Option<Timestamp>)>,
    /// The agents last seen waiting for a usage limit to reset, until they
    /// work again or do something else.
    limited: HashSet<AgentId>,
    /// Each open action the app could see, with the newest moment it
    /// alerted for then.
    actions: HashMap<AttentionId, Timestamp>,
    /// Actions that closed while their agent may still show it waits on
    /// them, until it shows something else.
    closed: HashSet<AttentionId>,
    /// The run gates the app knows of, so each alerts once.
    gates: HashSet<RunGateId>,
    /// What came of each PR that merges by itself, once it was stopped.
    merge_waits: HashMap<MergeWaitId, MergeWaitState>,
    /// The devices the app has heard of gates from, so those in a device's
    /// first report count as known unless they're fresh.
    gate_devices: HashSet<DeviceId>,
    /// What waits on you and went only to the agent that started the one
    /// that asks, until it closes. Once nobody hears it there, it alerts.
    unsaid: HashMap<AttentionId, Unsaid>,
    /// What each agent's last alert said, and when it went out, so one
    /// that says it again soon after stays quiet.
    said: HashMap<AgentId, (String, Timestamp)>,
    /// The time now, which tests set.
    clock: Box<dyn Fn() -> Timestamp + Send>,
}

impl Notifier {
    /// Starts with nothing on screen. Notifications left from an earlier
    /// run are taken off, since this run doesn't know what they were for.
    pub fn new(sender: Box<dyn NotificationSender>) -> Self {
        sender.remove_all();
        Self {
            sender,
            seen: HashMap::new(),
            shown: BTreeMap::new(),
            resets: HashMap::new(),
            restarts: HashMap::new(),
            low_disks: HashMap::new(),
            restarts_shown: None,
            updates: HashMap::new(),
            limited: HashSet::new(),
            actions: HashMap::new(),
            closed: HashSet::new(),
            gates: HashSet::new(),
            merge_waits: HashMap::new(),
            gate_devices: HashSet::new(),
            unsaid: HashMap::new(),
            said: HashMap::new(),
            clock: Box::new(Timestamp::now),
        }
    }

    /// Keeps the restart reports it shows in `shown`, and shows none that
    /// an earlier run showed, so starting the app again soon after a
    /// device restarted doesn't show its report twice.
    pub fn remember_restarts(&mut self, shown: Box<dyn RestartsShown>) {
        self.restarts_shown = Some(shown);
    }

    /// Reads the time from `clock` rather than the system's, for tests.
    #[must_use]
    pub fn with_clock(mut self, clock: impl Fn() -> Timestamp + Send + 'static) -> Self {
        self.clock = Box::new(clock);
        self
    }

    /// Shows and clears notifications for a change to the view. `store` is
    /// the view after the change, and `panes` what the panes show.
    pub fn observe(&mut self, delta: &Delta, store: &Store, panes: &Panes) {
        let mut gate_devices = Vec::new();
        for change in &delta.changes {
            match change {
                Change::Upsert {
                    value: Entity::Agent(agent),
                } => self.agent(agent, store, panes),
                Change::Remove {
                    key: EntityKey::Agent(agent),
                } => {
                    if let Some((Activity::NeedsInput { attention }, _)) = self.seen.remove(agent) {
                        self.closed.remove(&attention);
                    }
                    self.updates.remove(agent);
                    self.limited.remove(agent);
                    self.said.remove(agent);
                    self.unsaid.retain(|_, unsaid| unsaid.agent != *agent);
                    self.clear(|id, _| id == *agent);
                }
                Change::Remove {
                    key: EntityKey::Attention(attention),
                } => {
                    self.unsaid.remove(attention);
                    if self.actions.remove(attention).is_some() {
                        self.closed.insert(*attention);
                    }
                    self.clear(|_, alert| {
                        alert == Alert::NeedsInput(*attention) || alert == Alert::Action(*attention)
                    });
                }
                Change::Upsert {
                    value: Entity::Attention(event),
                } if event.is_action() => self.action(event, store, panes),
                Change::Upsert {
                    value: Entity::Account(account),
                } => self.account(account, store),
                Change::Remove {
                    key: EntityKey::Account(account),
                } => {
                    self.resets.remove(account);
                }
                Change::Upsert {
                    value: Entity::Device(device),
                } => {
                    self.device(device);
                    self.disks(device);
                }
                Change::Remove {
                    key: EntityKey::Device(device),
                } => {
                    self.restarts.remove(device);
                    self.low_disks.remove(device);
                }
                Change::Upsert {
                    value: Entity::RunGate(gate),
                } => {
                    self.gate(gate, store);
                    gate_devices.push(gate.device);
                }
                Change::Upsert {
                    value: Entity::RunGateWatch(watch),
                } => gate_devices.push(watch.device),
                // Reviewed or gone, so its notification goes, and a run that
                // asks again later alerts again.
                Change::Remove {
                    key: EntityKey::RunGate(gate),
                } if self.gates.remove(gate) => {
                    self.sender.remove(&[gate_notice_id(*gate)]);
                }
                Change::Upsert {
                    value: Entity::MergeWait(wait),
                } => self.merge_wait(wait),
                Change::Remove {
                    key: EntityKey::MergeWait(wait),
                } if self.merge_waits.remove(wait).is_some() => {
                    self.sender.remove(&[merge_wait_target(*wait)]);
                }
                _ => {}
            }
        }
        self.gate_devices.extend(gate_devices);
    }

    /// Shows a gate the device that watches published, once. One in the
    /// first report the app has from that device alerts only while it's
    /// fresh.
    fn gate(&mut self, gate: &RunGate, store: &Store) {
        let known = !self.gates.insert(gate.id);
        if gate.dismissed {
            self.sender.remove(&[gate_notice_id(gate.id)]);
        }
        if known || gate.dismissed {
            return;
        }
        let heard = self.gate_devices.contains(&gate.device);
        let fresh = Timestamp::now().0.saturating_sub(gate.since.0) <= RUN_GATE_FRESH;
        if !heard && !fresh {
            return;
        }
        let device = match store.get(&EntityKey::Device(gate.device)) {
            Some(Entity::Device(device)) => Some(device.name.clone()),
            _ => None,
        };
        let notification = run_gate_notice(gate, device.as_deref());
        self.sender.notice(&notification, PushKind::RunGate);
    }

    /// Shows that new commits arrived on a PR you had its forge merge by
    /// itself, once for each thing that came of it, while it's fresh news.
    /// Another yes takes the notification away again.
    fn merge_wait(&mut self, wait: &MergeWait) {
        let Some(notification) = merge_wait_notice(wait) else {
            // It waits, as after another yes.
            if self.merge_waits.remove(&wait.id).is_some() {
                self.sender.remove(&[merge_wait_target(wait.id)]);
            }
            return;
        };
        let fresh = Timestamp::now().0.saturating_sub(wait.changed_at.0) <= RUN_GATE_FRESH;
        let was = self.merge_waits.insert(wait.id, wait.now.clone());
        if fresh && was.as_ref() != Some(&wait.now) {
            self.sender.notice(&notification, PushKind::RunGate);
        }
    }

    /// Takes notifications off screen once the panes show what they were
    /// about. A pane that gains focus takes all of its agent's, and one
    /// that only shows takes all but a prompt. They don't come back.
    pub fn look(&mut self, panes: &Panes) {
        self.clear(|agent, alert| panes.cover(agent, alert));
    }

    /// Shows and clears notifications for an agent's new state.
    fn agent(&mut self, agent: &Agent, store: &Store, panes: &Panes) {
        // Only lead agents have panes. A sub-agent's prompt and limit show
        // on its lead too, so alerting for both would say it twice.
        if agent.parent.is_some() || agent.activity == Activity::NotAccessible {
            return;
        }
        let now = &agent.activity;
        let was = self
            .seen
            .insert(agent.id, (now.clone(), agent.last_activity_at));
        // An agent waits on an action you do, which alerts by its own
        // clock, so it neither alerts for the wait nor ends a turn when the
        // action closes.
        let waits_on_action = |activity: &Activity| {
            matches!(activity, Activity::NeedsInput { attention }
                if self.actions.contains_key(attention)
                    || self.closed.contains(attention)
                    || is_action(store, *attention))
        };
        let was_action = was.as_ref().is_some_and(|(was, _)| waits_on_action(was));
        let now_action = waits_on_action(now);
        if let Some((Activity::NeedsInput { attention }, _)) = &was
            && now
                != &(Activity::NeedsInput {
                    attention: *attention,
                })
        {
            self.closed.remove(attention);
        }
        let over = |alert: Alert| !alert.holds(agent) || dismissed(alert, agent, store);
        self.clear(|id, alert| id == agent.id && over(alert));
        (self.unsaid).retain(|_, unsaid| unsaid.agent != agent.id || !over(unsaid.alert));
        self.update(agent, store, panes);

        // A turn ended, or a limit stopped one, only when the agent was in a
        // turn or did something since. One that comes back from a restart,
        // a resume or a reconnect, and shows the state it had before it
        // went down, has nothing new to say, however long ago that state
        // came.
        let news = |was: &Activity, at: Timestamp| {
            (in_turn(was) && !was_action) || agent.last_activity_at > at
        };
        // A limit's wait ends once the agent works again, which may follow a
        // start when its CLI stopped meanwhile. A start alone isn't the end,
        // since a restart shows one before the agent waits again.
        let resumed = match now {
            Activity::WaitingForLimitReset { .. } => {
                self.limited.insert(agent.id);
                false
            }
            Activity::Starting => false,
            Activity::Busy | Activity::BusyInSubagents => self.limited.remove(&agent.id),
            _ => {
                self.limited.remove(&agent.id);
                false
            }
        };
        let alert = match (was.as_ref(), now) {
            // A prompt alerts even the first time the app sees it, such as
            // one already waiting when the app starts.
            (was, Activity::NeedsInput { attention })
                if was.map(|(was, _)| was) != Some(now) && !now_action =>
            {
                Some(Alert::NeedsInput(*attention))
            }
            // The rest are changes, so an agent the app has only just seen
            // never alerts for them.
            (Some((was, at)), Activity::DoneUnread)
                if *was != Activity::DoneUnread && news(was, *at) =>
            {
                Some(Alert::Done)
            }
            (Some((was, at)), Activity::WaitingForLimitReset { .. })
                if !matches!(was, Activity::WaitingForLimitReset { .. }) && news(was, *at) =>
            {
                Some(Alert::Limit)
            }
            _ if resumed => Some(Alert::Resume),
            _ => None,
        };
        if let Some(alert) = alert
            && !panes.cover(agent.id, alert)
            && !dismissed(alert, agent, store)
        {
            self.show(alert, agent, store, false);
        }
        self.speak_up(agent, panes);
    }

    /// Alerts for what `agent` already waits on you with, once nobody hears
    /// it where that went.
    fn speak_up(&mut self, agent: &Agent, panes: &Panes) {
        if agent.notify.map(|notify| notify.by) != Some(NotifyBy::Unheard) {
            return;
        }
        let waiting: Vec<AttentionId> = (self.unsaid.iter())
            .filter(|(_, unsaid)| unsaid.agent == agent.id && !panes.cover(agent.id, unsaid.alert))
            .map(|(attention, _)| *attention)
            .collect();
        for unsaid in waiting {
            let Some(Unsaid {
                notification,
                alert,
                kind,
                ..
            }) = self.unsaid.remove(&unsaid)
            else {
                continue;
            };
            if alert.holds(agent) {
                self.sender.alert(&notification, alert, kind);
                self.shown.insert(notification.id, (agent.id, alert));
            }
        }
    }

    /// Alerts for an update newer than the last the app saw. One within
    /// [`UPDATE_QUIET`] of the last that alerted takes its place quietly.
    /// An agent the app has only just seen doesn't alert for one.
    fn update(&mut self, agent: &Agent, store: &Store, panes: &Panes) {
        let at = agent.update.as_ref().map(|update| update.at);
        let had = self.updates.get(&agent.id).copied();
        let alerted = had.and_then(|(_, alerted)| alerted);
        let new = matches!((had, at), (Some((was, _)), Some(at)) if was != Some(at));
        let quiet = new
            && alerted.is_some_and(|alerted| {
                at.is_some_and(|at| at.0.saturating_sub(alerted.0) < UPDATE_QUIET)
            });
        let alerted = if new && !quiet { at } else { alerted };
        self.updates.insert(agent.id, (at, alerted));
        if new && !panes.cover(agent.id, Alert::Update) {
            self.show(Alert::Update, agent, store, quiet);
        }
    }

    /// Alerts for an action whose newest alert moment the app hasn't seen,
    /// while that moment is fresh. One you put off or dismissed leaves the
    /// screen.
    fn action(&mut self, event: &AttentionEvent, store: &Store, panes: &Panes) {
        let Some(mark) = event.action.as_deref() else {
            return;
        };
        let stamp = mark.clock.alerted_at;
        let was = self.actions.insert(event.id, stamp);
        let now = Timestamp::now();
        let alert = Alert::Action(event.id);
        let agent = match store.get(&EntityKey::Agent(event.agent)) {
            Some(Entity::Agent(agent)) => Some(agent),
            _ => None,
        };
        if mark.clock.later_until.is_some_and(|until| until > now)
            || agent.is_some_and(|agent| dismissed(alert, agent, store))
        {
            self.unsaid.remove(&event.id);
            self.clear(|_, shown| shown == alert);
            return;
        }
        let fresh = now.0.saturating_sub(stamp.0) <= ACTION_FRESH;
        if was == Some(stamp) || !fresh || panes.cover(event.agent, alert) {
            return;
        }
        let Some(agent) = agent else {
            return;
        };
        let notification = Notification {
            id: alert.id(agent.id),
            agent: agent.id,
            title: show_hidden(mark.ask.title.trim()),
            subtitle: place(agent, store).as_deref().map(show_hidden),
            body: show_hidden(&action_body(agent, mark)),
            sound: true,
        };
        self.says_new(alert, agent, store, &notification.body);
        self.tell(
            &notification,
            alert,
            alert.kind(Some(event.kind)),
            agent,
            false,
        );
    }

    /// Shows the notice an account's device sent before one of its banked
    /// resets expires. A notice the account already had when the app first
    /// saw it went while the app wasn't looking, so it doesn't show.
    fn account(&mut self, account: &Account, store: &Store) {
        let now = account.reset_notice;
        let was = self.resets.insert(account.id, now);
        if let (Some(was), Some(notice)) = (was, now)
            && was != Some(notice)
        {
            let device = match store.get(&EntityKey::Device(account.device)) {
                Some(Entity::Device(device)) => Some(device.name.clone()),
                _ => None,
            };
            let notification = reset_notice(account, notice, device.as_deref(), Timestamp::now());
            self.sender.notice(&notification, PushKind::Limit);
        }
    }

    /// Shows the one notification for the agents a device's restart cut
    /// off, when the device names them anew. A report the device already
    /// had when the app first saw it shows only while it's fresh, and only
    /// if no earlier run of the app showed it: the app starts with the
    /// Mac, often just before the Mac's `maxd` makes one, but one from long
    /// ago went while the app wasn't looking, and one the app showed before
    /// you quit and opened it again went already.
    fn device(&mut self, device: &Device) {
        let now = device.restart.clone();
        let was = self.restarts.insert(device.id, now.clone());
        let Some(restart) = now else {
            return;
        };
        let Some(notification) = restart_notice(device, &restart) else {
            return;
        };
        let new = match was {
            Some(was) => was.as_ref() != Some(&restart),
            None => {
                Timestamp::now().0.saturating_sub(restart.at.0) <= RESTART_FRESH
                    && !(self.restarts_shown.as_ref())
                        .is_some_and(|shown| shown.shown(&notification.id))
            }
        };
        if new {
            self.sender.notice(&notification, PushKind::Error);
            if let Some(shown) = &self.restarts_shown {
                shown.note(&notification.id);
            }
        }
    }

    /// Shows a notification for each disk of a device that runs short of
    /// room, when the device alerts about it anew, and takes it off once
    /// there's room again. An alert the device already had when the app
    /// first saw it shows only while it's fresh.
    fn disks(&mut self, device: &Device) {
        if device.low_disks.is_empty() && !self.low_disks.contains_key(&device.id) {
            return;
        }
        let now = device.low_disks.clone();
        let was = (self.low_disks.insert(device.id, now)).unwrap_or_default();
        for disk in &device.low_disks {
            let known =
                (was.iter()).any(|old| old.at == disk.at && old.alerted_at == disk.alerted_at);
            let fresh = Timestamp::now().0.saturating_sub(disk.alerted_at.0) <= RESTART_FRESH;
            if fresh && !known {
                self.sender
                    .notice(&low_disk_notice(device, disk), PushKind::Limit);
            }
        }
        let gone: Vec<String> = (was.iter())
            .filter(|old| !device.low_disks.iter().any(|disk| disk.at == old.at))
            .map(|old| low_disk_id(device.id, old))
            .collect();
        if !gone.is_empty() {
            self.sender.remove(&gone);
        }
    }

    /// Puts an alert about an agent on screen, in place of one about the
    /// same thing without alerting again when `quiet`.
    fn show(&mut self, alert: Alert, agent: &Agent, store: &Store, quiet: bool) {
        let notification = Notification {
            id: alert.id(agent.id),
            agent: agent.id,
            title: show_hidden(&title(agent)),
            subtitle: place(agent, store).as_deref().map(show_hidden),
            body: show_hidden(&body(alert, agent, store)),
            sound: matches!(alert, Alert::NeedsInput(_)),
        };
        if !self.says_new(alert, agent, store, &notification.body) {
            return;
        }
        let attention = match alert {
            Alert::NeedsInput(id) => match store.get(&EntityKey::Attention(id)) {
                Some(Entity::Attention(event)) => Some(event.kind),
                _ => None,
            },
            _ => None,
        };
        self.tell(&notification, alert, alert.kind(attention), agent, quiet);
    }

    /// Hands an alert about `agent` to everyone who's to hear it: you, the
    /// agent that started it, both or nobody. One `quiet` takes the place
    /// of the one on screen without alerting.
    fn tell(
        &mut self,
        notification: &Notification,
        alert: Alert,
        kind: PushKind,
        agent: &Agent,
        quiet: bool,
    ) {
        let yours = audience::reaches_you(audience::level_of(agent), kind);
        let asked = agent.origin.map(|origin| origin.notify).unwrap_or_default();
        if !quiet && audience::reaches_starter(asked, alert) {
            self.sender.starter(notification, alert, kind, yours);
        }
        let waits = match alert {
            Alert::NeedsInput(id) | Alert::Action(id) => Some(id),
            _ => None,
        };
        if !yours {
            if let Some(attention) = waits {
                let unsaid = Unsaid {
                    agent: agent.id,
                    notification: notification.clone(),
                    alert,
                    kind,
                };
                self.unsaid.insert(attention, unsaid);
            }
            return;
        }
        if let Some(attention) = waits {
            self.unsaid.remove(&attention);
        }
        // Taken from the screen since, it alerts as the first did.
        if quiet && self.shown.contains_key(&notification.id) {
            self.sender.replace(notification, alert, kind);
        } else {
            self.sender.alert(notification, alert, kind);
        }
        self.shown
            .insert(notification.id.clone(), (agent.id, alert));
    }

    /// Whether an alert about `agent` that says `body` goes out, and notes
    /// it when it does. One that says just what the agent's last alert
    /// said, within its device's window, stays quiet. A prompt always goes,
    /// since it waits on you, and counts as the last alert.
    fn says_new(&mut self, alert: Alert, agent: &Agent, store: &Store, body: &str) -> bool {
        let now = (self.clock)();
        let prompt = matches!(alert, Alert::NeedsInput(_) | Alert::Action(_));
        let repeat = self.said.get(&agent.id).is_some_and(|(said, at)| {
            said == body
                && repeat_window(agent, store)
                    .is_some_and(|window| now.0.saturating_sub(at.0) < window)
        });
        if repeat && !prompt {
            return false;
        }
        self.said.insert(agent.id, (body.to_owned(), now));
        true
    }

    /// Shows a notification that isn't about an agent's state, so nothing
    /// clears it but you.
    pub fn deliver(&self, notification: &Notification) {
        self.sender.deliver(notification);
    }

    /// Takes alerts off screen because you cleared them from the bell: the
    /// ones about `agent`, or with none every notification from the app,
    /// those that aren't about an agent's state too. Like a pane that takes
    /// them, they don't come back while their state holds.
    pub fn dismiss(&mut self, agent: Option<AgentId>) {
        match agent {
            Some(agent) => self.clear(|id, _| id == agent),
            None => {
                self.shown.clear();
                self.sender.remove_all();
            }
        }
    }

    /// Takes every shown alert that `gone` picks off screen.
    fn clear(&mut self, gone: impl Fn(AgentId, Alert) -> bool) {
        let ids: Vec<String> = self
            .shown
            .iter()
            .filter(|(_, (agent, alert))| gone(*agent, *alert))
            .map(|(id, _)| id.clone())
            .collect();
        if ids.is_empty() {
            return;
        }
        for id in &ids {
            self.shown.remove(id);
        }
        self.sender.remove(&ids);
    }
}

/// How long an alert about `agent` that repeats its last one stays quiet,
/// in milliseconds, from its device's settings, or none when every one
/// shows. A device the view has no settings for keeps the default.
fn repeat_window(agent: &Agent, store: &Store) -> Option<u64> {
    let device = match store.get(&EntityKey::Workspace(agent.workspace)) {
        Some(Entity::Workspace(workspace)) => Some(workspace.device),
        _ => None,
    };
    match device.and_then(|device| store.get(&EntityKey::DeviceSettings(device))) {
        Some(Entity::DeviceSettings(settings)) => settings.repeat_alert_ms(),
        _ => Some(u64::from(DEFAULT_REPEAT_ALERT_MINUTES) * 60 * 1000),
    }
}

/// Whether you dismissed what `alert` is about, by clearing `agent` since it
/// asked.
fn dismissed(alert: Alert, agent: &Agent, store: &Store) -> bool {
    let (Alert::NeedsInput(id) | Alert::Action(id)) = alert else {
        return false;
    };
    agent.inbox.cleared.is_some()
        && matches!(
            store.get(&EntityKey::Attention(id)),
            Some(Entity::Attention(event)) if is_cleared(&agent.inbox, event.created_at)
        )
}

/// Whether `attention` is an action an agent asked you to do, as far as
/// the view knows it.
fn is_action(store: &Store, attention: AttentionId) -> bool {
    matches!(
        store.get(&EntityKey::Attention(attention)),
        Some(Entity::Attention(event)) if event.is_action()
    )
}

/// What an action's notification says under its title: the agent, the
/// device to act on, and whether the agent waits for it.
pub fn action_body(agent: &Agent, mark: &ActionMark) -> String {
    let need = match mark.ask.need {
        ActionNeed::Required => "Required".to_owned(),
        ActionNeed::Optional => match mark.ask.fallback.as_deref() {
            Some(fallback) => format!("Optional, else {}", fallback.trim()),
            None => "Optional".to_owned(),
        },
    };
    format!(
        "{} · {} · {need}",
        title(agent),
        mark.ask.device_name.trim()
    )
}

/// Whether the agent is working on a turn.
fn working(activity: &Activity) -> bool {
    matches!(
        activity,
        Activity::Starting | Activity::Busy | Activity::BusyInSubagents
    )
}

/// Whether a turn runs or holds: working, asking you, waiting on its own
/// work or on a limit. Starting doesn't count, since an agent coming back
/// shows it before it shows the state it had.
fn in_turn(activity: &Activity) -> bool {
    matches!(
        activity,
        Activity::Busy
            | Activity::BusyInSubagents
            | Activity::NeedsInput { .. }
            | Activity::Waiting { .. }
            | Activity::WaitingForLimitReset { .. }
    )
}

/// The agent's title, or its CLI's name while it has none.
pub fn title(agent: &Agent) -> String {
    let title = agent.title.trim();
    if !title.is_empty() {
        return title.to_owned();
    }
    match agent.vendor {
        Vendor::Claude => "Claude Code".to_owned(),
        Vendor::Codex => "Codex".to_owned(),
        Vendor::Cursor => "Cursor".to_owned(),
        Vendor::Acp => "ACP agent".to_owned(),
    }
}

/// The name of the agent's project, as far as the view knows it.
pub fn project_name(agent: &Agent, store: &Store) -> Option<String> {
    let Some(Entity::Workspace(workspace)) = store.get(&EntityKey::Workspace(agent.workspace))
    else {
        return None;
    };
    match store.get(&EntityKey::Project(workspace.project?)) {
        Some(Entity::Project(project)) => Some(project.name.clone()),
        _ => None,
    }
}

/// The agent's project and device, as far as the view knows them.
pub fn place(agent: &Agent, store: &Store) -> Option<String> {
    let Some(Entity::Workspace(workspace)) = store.get(&EntityKey::Workspace(agent.workspace))
    else {
        return None;
    };
    let project = project_name(agent, store);
    let device = match store.get(&EntityKey::Device(workspace.device)) {
        Some(Entity::Device(device)) => Some(device.name.clone()),
        _ => None,
    };
    match (project, device) {
        (Some(project), Some(device)) => Some(format!("{project} on {device}")),
        (project, device) => project.or(device),
    }
}

/// The notification that one of `account`'s banked resets expires soon,
/// on `device`, at `now`. It's about no agent, so its agent is one no agent
/// has, and a click on it opens nothing.
pub fn reset_notice(
    account: &Account,
    notice: ResetNotice,
    device: Option<&str>,
    now: Timestamp,
) -> Notification {
    let id = format!(
        "reset:{}:{}:{}",
        account.id, notice.expires_at.0, notice.hours
    );
    let label = account.label.trim();
    let title = if label.is_empty() {
        account.vendor.name()
    } else {
        label
    };
    let left = notice.expires_at.0.saturating_sub(now.0);
    Notification {
        agent: AgentId::derive(&id),
        id,
        title: show_hidden(title),
        subtitle: device.map(show_hidden),
        body: format!(
            "A banked {} reset expires in {}",
            account.vendor.name(),
            time_left(left)
        ),
        sound: false,
    }
}

/// What stands for a run gate where a notification names an agent: an ID
/// no agent has, the gate's own, so a click can tell it's about the gate.
pub fn gate_agent(gate: RunGateId) -> AgentId {
    AgentId(gate.0)
}

/// The ID of a merge wait's notification, and what a push about it names
/// where an agent's ID would be, so a tap on the phone opens the PR. It
/// leaves out which PR that is, since only a push's content is sealed.
pub fn merge_wait_target(wait: MergeWaitId) -> String {
    format!("merge-wait:{wait}")
}

/// The notification that new commits arrived on a PR you had its forge
/// merge by itself, or none while it still waits. Its click opens the PR,
/// which the wait's ID names in an agent's place.
pub fn merge_wait_notice(wait: &MergeWait) -> Option<Notification> {
    let (mark, name) = match wait.pull.forge {
        Forge::Github => ("PR #", "GitHub"),
        Forge::Gitlab => ("MR !", "GitLab"),
    };
    let body = match &wait.now {
        MergeWaitState::Waiting => return None,
        MergeWaitState::TurnedOff { by_forge } => {
            let who = if *by_forge { name } else { "MaxHQ" };
            format!("New commits arrived, so {who} turned merging off. Turn it on again?")
        }
        MergeWaitState::StillOn { reason } => format!(
            "New commits arrived, and MaxHQ couldn't turn merging off. {name} may merge them. {reason}"
        ),
        MergeWaitState::MergedUnseen => {
            format!("{name} merged it with new commits before MaxHQ could turn merging off.")
        }
    };
    Some(Notification {
        id: merge_wait_target(wait.id),
        agent: AgentId(wait.id.0),
        title: show_hidden(&format!("{mark}{}: {}", wait.pull.number, wait.title)),
        subtitle: None,
        body: show_hidden(&body),
        sound: false,
    })
}

/// The notification that an agent on another device asks you something this
/// device decides about: `title` is the agent's name, as the card shows it,
/// and `from` the name of its device. A click opens the agent.
pub fn away_notice(event: &AttentionEvent, title: &str, from: &str) -> Notification {
    Notification {
        id: Alert::NeedsInput(event.id).id(event.agent),
        agent: event.agent,
        title: show_hidden(title),
        subtitle: Some(show_hidden(from)),
        body: show_hidden(event.summary.trim()),
        sound: true,
    }
}

/// The ID of a gate's notification.
fn gate_notice_id(gate: RunGateId) -> String {
    format!("{RUN_GATE}:{gate}")
}

/// The notification that a run waits on your review at `gate`'s
/// environment, from `device`, the one that watches. Its click opens the
/// gate's card, which [`gate_agent`] names. A GitLab run is a pipeline,
/// and a manual job waits for you to run it.
pub fn run_gate_notice(gate: &RunGate, device: Option<&str>) -> Notification {
    use maxhq_protocol::run_gates::GateKind;
    let name = gate.repo.rsplit('/').next().unwrap_or(&gate.repo);
    let what = match gate.run.ref_name.as_deref().map(str::trim) {
        Some(reference) if !reference.is_empty() => format!("{name} {reference}"),
        _ => name.to_owned(),
    };
    let jobs = match gate.job_count {
        _ if gate.kind == GateKind::ManualJob => String::new(),
        0 => String::new(),
        1 => "1 job · ".to_owned(),
        count => format!("{count} jobs · "),
    };
    let by = match gate.run.actor.as_deref() {
        Some(actor) if !actor.trim().is_empty() => format!(" · started by {}", actor.trim()),
        _ => String::new(),
    };
    let run = match gate.run.workflow.trim() {
        "" if gate.forge == Forge::Gitlab => "Pipeline",
        "" => "Run",
        workflow => workflow,
    };
    let title = match gate.kind {
        GateKind::ManualJob => format!("{what} waits for you to run {}", gate.environment),
        _ => format!("{what} waits for {}", gate.environment),
    };
    Notification {
        id: gate_notice_id(gate.id),
        agent: gate_agent(gate.id),
        title: show_hidden(&title),
        subtitle: device.map(show_hidden),
        body: show_hidden(&format!("{jobs}{run} #{}{by}", gate.run.number)),
        sound: true,
    }
}

/// What stands for a device where a notification names an agent: an ID no
/// agent has, the device's own. A click can tell by it that the notification
/// is about the device, so about its restart or a disk that runs short.
pub fn device_agent(device: DeviceId) -> AgentId {
    AgentId(device.0)
}

/// What a push about a device's restart names where an agent's ID would
/// be, so a tap on the phone opens the list of the agents it cut off.
pub fn restart_target(device: DeviceId) -> String {
    format!("restart:{device}")
}

/// The one notification for the agents `restart` names, which were
/// working or waiting on you when `device` restarted, or none when it names
/// none. A click opens the list of them, which [`device_agent`] names.
pub fn restart_notice(device: &Device, restart: &DeviceRestart) -> Option<Notification> {
    if restart.stopped.is_empty() && restart.resumed.is_empty() {
        return None;
    }
    Some(Notification {
        id: format!("restart:{}:{}", device.id, restart.boot_id.0),
        agent: device_agent(device.id),
        title: show_hidden(&device.name),
        subtitle: None,
        body: restart_body(restart.resumed.len(), restart.stopped.len()),
        sound: false,
    })
}

/// What a push about a disk that runs short names where an agent's ID would
/// be, so a tap on the phone opens the device.
pub fn low_disk_target(device: DeviceId) -> String {
    format!("low-disk:{device}")
}

/// The ID of the notification about `disk`, whatever its level is, so the
/// worse one takes the place of the other.
fn low_disk_id(device: DeviceId, disk: &LowDisk) -> String {
    let at = disk.at.as_deref().unwrap_or_default();
    format!("low-disk:{device}:{at}")
}

/// The notification that `disk` of `device` runs short of room: how much is
/// left, what that means and what helps. A phone shows it too, away from the
/// device, so it names both and says where to go. A click opens the device's
/// finished work.
pub fn low_disk_notice(device: &Device, disk: &LowDisk) -> Notification {
    let name = match &disk.at {
        Some(at) => format!("{at} on {}", device.name),
        None => device.name.clone(),
    };
    let (title, means) = match disk.level {
        DiskLevel::Low => (
            format!("{name} is getting low on disk space"),
            "The next large build or update may not fit.",
        ),
        DiskLevel::Full => (
            format!("{name} is nearly out of disk space"),
            "Builds and agents there fail once it's full.",
        ),
    };
    Notification {
        id: low_disk_id(device.id, disk),
        agent: device_agent(device.id),
        title: show_hidden(&title),
        subtitle: None,
        body: format!(
            "{} is free. {means} Finished work, in its settings on your computer, shows what \
             can go.",
            gigabytes(disk.free)
        ),
        sound: disk.level == DiskLevel::Full,
    }
}

/// `bytes` as a disk's room is told, in the decimal gigabytes that macOS
/// and the apps show, such as `3.2 GB`.
fn gigabytes(bytes: u64) -> String {
    let tenths = bytes / 100_000_000;
    match (tenths / 10, tenths % 10) {
        (0, 0) => "Less than 0.1 GB".to_owned(),
        (whole, 0) => format!("{whole} GB"),
        (whole, tenth) => format!("{whole}.{tenth} GB"),
    }
}

/// What a push about an agent CLI's update names where an agent's ID would
/// be, so a tap on the phone opens the device's CLIs.
pub fn cli_update_target(device: DeviceId) -> String {
    format!("cli-update:{device}")
}

/// The one notification for an `update` of an agent CLI on `device`: the
/// models it brought, or why it couldn't install by itself.
pub fn cli_update_notice(device: &Device, update: &CliUpdateNotice) -> Notification {
    let CliUpdateNotice {
        tool,
        version,
        new_models,
        failed,
    } = update;
    let name = match tool {
        Tool::Claude => "Claude",
        Tool::Codex => "Codex",
        Tool::Cursor => "Cursor",
    };
    let body = match (failed, listing(new_models)) {
        (Some(reason), _) => format!("Couldn't update to {version}: {reason}"),
        (None, Some(models)) => format!("Updated to {version}, with {models}."),
        (None, None) => format!("Updated to {version}."),
    };
    let id = format!("cli-update:{}:{name}:{version}", device.id);
    Notification {
        agent: AgentId::derive(&id),
        id,
        title: show_hidden(&format!("{name} on {}", device.name)),
        subtitle: None,
        body: show_hidden(&body),
        sound: false,
    }
}

/// `names` in a sentence, such as "Opus 5.6 and Sonnet 5.6", or none when
/// there are none.
fn listing(names: &[String]) -> Option<String> {
    match names {
        [] => None,
        [one] => Some(one.clone()),
        [most @ .., last] => Some(format!("{} and {last}", most.join(", "))),
    }
}

/// What a restart's notification says, for `resumed` agents that carry on
/// and `stopped` ones that wait for you.
fn restart_body(resumed: usize, stopped: usize) -> String {
    let total = resumed + stopped;
    let busy = if total == 1 {
        "an agent was".to_owned()
    } else {
        format!("{total} agents were")
    };
    let then = match (resumed, stopped) {
        (_, 0) if total == 1 => "It carries on.".to_owned(),
        (_, 0) => "They carry on.".to_owned(),
        (0, 1) => "It waits for you.".to_owned(),
        (0, _) => "They wait for you.".to_owned(),
        (_, 1) => "1 waits for you.".to_owned(),
        (_, stopped) => format!("{stopped} wait for you."),
    };
    format!("Restarted while {busy} busy. {then}")
}

/// `ms` in words, to the hour, or to the day from a day on.
fn time_left(ms: u64) -> String {
    const HOUR: u64 = 60 * 60 * 1000;
    let hours = (ms + HOUR / 2) / HOUR;
    let (count, unit) = match hours {
        0 => return "less than an hour".to_owned(),
        1..24 => (hours, "hour"),
        _ => ((hours + 12) / 24, "day"),
    };
    let plural = if count == 1 { "" } else { "s" };
    format!("{count} {unit}{plural}")
}

/// What the notification says happened.
fn body(alert: Alert, agent: &Agent, store: &Store) -> String {
    match alert {
        Alert::NeedsInput(id) => match store.get(&EntityKey::Attention(id)) {
            Some(Entity::Attention(event)) if !event.summary.trim().is_empty() => {
                event.summary.trim().to_owned()
            }
            Some(Entity::Attention(event)) if event.kind == AttentionKind::Permission => {
                "Wants your permission to go on".to_owned()
            }
            Some(Entity::Attention(event)) if event.kind == AttentionKind::Question => {
                "Has a question for you".to_owned()
            }
            _ => "Needs your input".to_owned(),
        },
        Alert::Done => finished(agent),
        Alert::Limit => "Hit a usage limit, and carries on when it resets".to_owned(),
        Alert::Resume => "The usage limit reset, so it's working again".to_owned(),
        Alert::Update => match &agent.update {
            Some(update) => format!(
                "Update: {}",
                gist::plain_line(&update.message, gist::LINE_CHARS)
            ),
            None => "Posted an update".to_owned(),
        },
        Alert::Action(id) => match store.get(&EntityKey::Attention(id)) {
            Some(Entity::Attention(AttentionEvent {
                action: Some(mark), ..
            })) => action_body(agent, mark),
            _ => "Asks you to do something".to_owned(),
        },
    }
}

/// What a finished turn says: what the turn ended with, in the reply's
/// own words, and what it left running for you, by the CLI's own words for
/// it, with where it listens. A command line isn't named, since it can be
/// any program a command started, such as a stray `git` call, and says
/// little anyway; a server with none of the CLI's words shows by its port.
fn finished(agent: &Agent) -> String {
    let line = agent
        .ended_with
        .as_deref()
        .map(|line| gist::plain_line(line, gist::LINE_CHARS))
        .filter(|line| !line.is_empty());
    let mut body = match line {
        Some(line) if line.ends_with(['.', '!', '?', '…', ':']) => format!("Finished: {line}"),
        Some(line) => format!("Finished: {line}."),
        None => "Finished.".to_owned(),
    };
    if let Some(left) = left_running(agent) {
        body.push(' ');
        body.push_str(&left);
    }
    body
}

/// What a finished turn left running, in a sentence, or none when the CLI
/// named nothing and nothing listens.
fn left_running(agent: &Agent) -> Option<String> {
    let running = agent.running.as_ref()?;
    let port = running.ports.first();
    let tasks: Vec<String> = (running.tasks.iter())
        .map(|task| gist::plain_line(task, TASK_CHARS))
        .filter(|task| !task.is_empty())
        .collect();
    let at = port
        .map(|port| format!(" (localhost:{port})"))
        .unwrap_or_default();
    match tasks.as_slice() {
        [] => port.map(|port| format!("A server it started listens on localhost:{port}.")),
        [one] => Some(format!("Still running: {one}{at}.")),
        [first, rest @ ..] => Some(format!(
            "Still running: {first} and {} more{at}.",
            rest.len()
        )),
    }
}

/// The most characters a background command's name takes in a
/// notification.
const TASK_CHARS: usize = 60;

#[cfg(test)]
mod audience_tests;

#[cfg(test)]
mod tests {
    use super::testing::{FakeSender, Sent};
    use super::*;

    use maxhq_protocol::attention::AttentionEvent;
    use maxhq_protocol::ids::{BootId, DeviceId, ProjectId, WorkspaceId};
    use maxhq_protocol::model::{
        AgentLink, Control, Device, DeviceRestart, DeviceSettings, PauseReason, Project,
        UpdateMark, Workspace, WorkspaceLocation,
    };
    use maxhq_protocol::processes::{AgentRunning, AgentWait};
    use maxhq_protocol::time::Timestamp;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    pub(super) struct Harness {
        store: Store,
        notifier: Notifier,
        pub(super) sender: FakeSender,
        panes: Panes,
        /// The notifier's time, in milliseconds.
        clock: Arc<AtomicU64>,
    }

    pub(super) fn harness() -> Harness {
        let sender = FakeSender::default();
        let clock = Arc::new(AtomicU64::new(1_000_000));
        let read = clock.clone();
        let notifier = Notifier::new(Box::new(sender.clone()))
            .with_clock(move || Timestamp(read.load(Ordering::SeqCst)));
        assert_eq!(sender.take(), [Sent::RemoveAll]);
        let mut store = Store::new(0);
        store.apply([
            Change::Upsert {
                value: Entity::Device(Device {
                    id: DeviceId::derive("nl"),
                    name: "devbox".into(),
                    os: "linux".into(),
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
                }),
            },
            Change::Upsert {
                value: Entity::Project(Project {
                    id: ProjectId::derive("maxhq"),
                    name: "maxhq".into(),
                    repo: None,
                    default_vendor: None,
                    default_account: None,
                    default_workspace: None,
                    forge: None,
                    web_url: None,
                }),
            },
            Change::Upsert {
                value: Entity::Workspace(Workspace {
                    id: WorkspaceId::derive("w"),
                    project: Some(ProjectId::derive("maxhq")),
                    device: DeviceId::derive("nl"),
                    location: WorkspaceLocation::Folder {
                        path: "/src/maxhq".into(),
                    },
                    managed: None,
                    clone: None,
                    main: None,
                }),
            },
        ]);
        Harness {
            store,
            notifier,
            sender,
            panes: Panes::default(),
            clock,
        }
    }

    fn id() -> AgentId {
        AgentId::derive("a")
    }

    pub(super) fn agent(activity: Activity) -> Agent {
        Agent {
            id: id(),
            workspace: WorkspaceId::derive("w"),
            parent: None,
            vendor: Vendor::Claude,
            account: None,
            model: None,
            permission: None,
            session: None,
            vendor_session_id: None,
            control: Control::Observed,
            pid: None,
            link: AgentLink::Live,
            title: "Fix the merge".into(),
            activity,
            context: None,
            started_at: Timestamp(1),
            last_activity_at: Timestamp(2),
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
        }
    }

    fn prompt(name: &str) -> (AttentionId, Change) {
        prompt_of(name, AttentionKind::Permission)
    }

    pub(super) fn prompt_of(name: &str, kind: AttentionKind) -> (AttentionId, Change) {
        let id = AttentionId::derive(name);
        let event = AttentionEvent {
            id,
            agent: AgentId::derive("a"),
            kind,
            summary: format!("Run {name}?"),
            options: Vec::new(),
            accepts_text: false,
            created_at: Timestamp(3),
            expires_at: None,
            action: None,
            away: None,
        };
        (
            id,
            Change::Upsert {
                value: Entity::Attention(event),
            },
        )
    }

    /// Another lead agent, with its own ID.
    fn other(activity: Activity) -> Agent {
        Agent {
            id: AgentId::derive("b"),
            ..agent(activity)
        }
    }

    fn needs(attention: AttentionId) -> Activity {
        Activity::NeedsInput { attention }
    }

    pub(super) fn limit() -> Activity {
        Activity::WaitingForLimitReset { resets_at: None }
    }

    impl Harness {
        pub(super) fn apply(&mut self, changes: Vec<Change>) {
            if let Some(delta) = self.store.apply(changes) {
                self.notifier.observe(&delta, &self.store, &self.panes);
            }
        }

        pub(super) fn set(&mut self, agent: Agent) {
            self.apply(vec![Change::Upsert {
                value: Entity::Agent(agent),
            }]);
        }

        fn to(&mut self, activity: Activity) {
            self.set(agent(activity));
        }

        /// Says which pane has focus and which panes show.
        fn look(&mut self, focused: Option<AgentId>, visible: &[AgentId]) {
            self.panes = Panes {
                focused,
                visible: visible.iter().copied().collect(),
            };
            self.notifier.look(&self.panes);
        }

        /// Focuses one pane, which shows too, or none.
        fn focus(&mut self, agent: Option<AgentId>) {
            self.look(agent, agent.as_slice());
        }

        /// Moves the notifier's time on by `minutes`.
        fn pass(&self, minutes: u64) {
            self.clock.fetch_add(minutes * 60 * 1000, Ordering::SeqCst);
        }

        /// Ends a turn that said `line`.
        fn end_turn(&mut self, line: &str) {
            self.to(Activity::Busy);
            self.set(Agent {
                ended_with: Some(line.into()),
                ..agent(Activity::DoneUnread)
            });
        }
    }

    /// An action `name` asked at `asked`, alerting last at `alerted`.
    pub(super) fn action(
        name: &str,
        asked: Timestamp,
        alerted: Timestamp,
    ) -> (AttentionId, Change) {
        use maxhq_protocol::actions::{ActionAsk, ActionClock, ActionMark};
        use maxhq_protocol::timeline::ItemId;
        let id = AttentionId::derive(name);
        let event = AttentionEvent {
            id,
            agent: id_of_a(),
            kind: AttentionKind::Action,
            summary: format!("Plug in {name}"),
            options: Vec::new(),
            accepts_text: false,
            created_at: asked,
            expires_at: None,
            action: Some(Box::new(ActionMark {
                ask: ActionAsk {
                    title: format!("Plug in {name}"),
                    why: "To test".into(),
                    steps: String::new(),
                    need: ActionNeed::Required,
                    fallback: None,
                    device: DeviceId::derive("nl"),
                    device_name: "devbox".into(),
                    value: None,
                    check: None,
                    asked_by: None,
                    key: None,
                },
                clock: ActionClock {
                    fallback_at: None,
                    expires_at: None,
                    later_until: None,
                    alerted_at: alerted,
                    reminded_at: None,
                },
                item: ItemId(format!("maxhq-action-{name}")),
                checking: None,
            })),
            away: None,
        };
        (
            id,
            Change::Upsert {
                value: Entity::Attention(event),
            },
        )
    }

    fn id_of_a() -> AgentId {
        AgentId::derive("a")
    }

    /// The agent waiting on `attention`, cleared from the bell at `cleared`.
    fn cleared(attention: AttentionId, cleared: Timestamp) -> Agent {
        let mut agent = agent(Activity::NeedsInput { attention });
        agent.inbox.cleared = Some(cleared);
        agent
    }

    /// `change` with its prompt asked at `at`.
    fn asked_at(mut change: Change, at: Timestamp) -> Change {
        if let Change::Upsert {
            value: Entity::Attention(event),
        } = &mut change
        {
            event.created_at = at;
        }
        change
    }

    #[test]
    fn a_prompt_you_dismiss_goes_and_only_the_next_one_alerts() {
        let mut h = harness();
        let (first, change) = prompt("first");
        h.apply(vec![asked_at(change.clone(), Timestamp(10))]);
        h.to(Activity::NeedsInput { attention: first });
        let shown = h.sender.delivered();
        assert_eq!(shown, [format!("needs-input:{first}")]);
        assert_eq!(Dismissal::of(&shown[0]), Some(Dismissal::Prompt(first)));
        assert_eq!(Dismissal::of(&format!("done:{}", id())), None);

        // Dismissed on any device, it leaves this screen.
        h.set(cleared(first, Timestamp(10)));
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{first}")])]
        );
        // It says nothing more, even to an app that has just started.
        let mut started = harness();
        started.apply(vec![asked_at(change, Timestamp(10))]);
        started.set(cleared(first, Timestamp(10)));
        assert!(started.sender.take().is_empty());

        let (second, change) = prompt("second");
        h.apply(vec![asked_at(change, Timestamp(11))]);
        h.set(cleared(second, Timestamp(10)));
        assert_eq!(h.sender.delivered(), [format!("needs-input:{second}")]);
    }

    #[test]
    fn an_action_you_dismiss_reminds_you_no_more() {
        let mut h = harness();
        let now = Timestamp::now();
        let (card, asked) = action("the phone", now, now);
        h.to(Activity::Busy);
        h.apply(vec![asked]);
        h.to(Activity::NeedsInput { attention: card });
        assert_eq!(h.sender.delivered(), [format!("action:{card}")]);
        h.set(cleared(card, now));
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("action:{card}")])]
        );
        let reminded = Timestamp(now.0 + 1);
        h.apply(vec![action("the phone", now, reminded).1]);
        assert!(h.sender.take().is_empty());

        // Once you put it back, its next reminder alerts.
        h.to(Activity::NeedsInput { attention: card });
        assert!(h.sender.take().is_empty());
        h.apply(vec![action("the phone", now, Timestamp(now.0 + 2)).1]);
        assert_eq!(h.sender.delivered(), [format!("action:{card}")]);
    }

    #[test]
    fn an_action_alerts_when_asked_and_at_each_reminder_but_not_for_its_wait() {
        let mut h = harness();
        h.to(Activity::Busy);
        let now = Timestamp::now();
        let (attention, asked) = action("phone", now, now);
        h.apply(vec![asked]);
        let sent = h.sender.take();
        let [Sent::Deliver(shown)] = sent.as_slice() else {
            panic!("one alert: {sent:?}");
        };
        assert_eq!(shown.id, format!("action:{attention}"));
        assert_eq!(shown.title, "Plug in phone");
        assert_eq!(shown.body, "Fix the merge · devbox · Required");
        assert!(shown.sound);

        // Ending its turn waiting on it, the agent alerts for nothing, and
        // once the action closes its turn isn't news.
        h.to(needs(attention));
        assert_eq!(h.sender.delivered(), Vec::<String>::new());
        h.apply(vec![Change::Remove {
            key: EntityKey::Attention(attention),
        }]);
        h.to(Activity::DoneUnread);
        assert_eq!(h.sender.delivered(), Vec::<String>::new());

        // The same moment reported again doesn't alert; a reminder does.
        let (_, again) = action("phone", now, now);
        h.apply(vec![again]);
        assert_eq!(h.sender.delivered(), vec![format!("action:{attention}")]);
        let (_, same) = action("phone", now, now);
        h.apply(vec![same]);
        assert_eq!(h.sender.delivered(), Vec::<String>::new());
        let later = Timestamp(now.0 + 1);
        let (_, reminded) = action("phone", now, later);
        h.apply(vec![reminded]);
        assert_eq!(h.sender.delivered(), vec![format!("action:{attention}")]);
    }

    #[test]
    fn an_action_from_long_ago_doesnt_alert_at_startup() {
        let mut h = harness();
        let old = Timestamp(Timestamp::now().0 - ACTION_FRESH - 1);
        let (attention, asked) = action("phone", old, old);
        h.apply(vec![
            asked,
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
        ]);
        assert_eq!(h.sender.take(), Vec::<Sent>::new());
    }

    #[test]
    fn a_prompt_alerts_at_once_with_a_sound_even_at_startup() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        assert_eq!(
            h.sender.take(),
            [Sent::Deliver(Notification {
                id: format!("needs-input:{attention}"),
                agent: id(),
                title: "Fix the merge".into(),
                subtitle: Some("maxhq on devbox".into()),
                body: "Run tests?".into(),
                sound: true,
            })]
        );
    }

    #[test]
    fn an_alert_spells_out_what_its_text_would_hide() {
        let mut h = harness();
        let (attention, event) = prompt("rm -rf ~\u{202e}\u{200b}");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        let sent = h.sender.take();
        let [Sent::Deliver(note)] = sent.as_slice() else {
            panic!("expected one alert, got {sent:?}");
        };
        assert_eq!(note.body, "Run rm -rf ~[U+202E][U+200B]?");
    }

    #[test]
    fn a_prompt_alerts_once_however_often_it_is_reported() {
        let mut h = harness();
        let (first, _) = prompt("first");
        let (second, _) = prompt("second");
        h.to(Activity::Busy);
        h.to(needs(first));
        assert_eq!(h.sender.delivered().len(), 1);

        let mut renamed = agent(needs(first));
        renamed.title = "Renamed".into();
        h.set(renamed);
        assert!(h.sender.take().is_empty(), "same prompt, no new alert");

        h.to(needs(second));
        assert_eq!(
            h.sender.take(),
            [
                Sent::Remove(vec![format!("needs-input:{first}")]),
                Sent::Deliver(Notification {
                    id: format!("needs-input:{second}"),
                    agent: id(),
                    title: "Fix the merge".into(),
                    subtitle: Some("maxhq on devbox".into()),
                    body: "Needs your input".into(),
                    sound: true,
                }),
            ]
        );
    }

    #[test]
    fn done_limit_and_resume_alert_only_when_no_pane_shows_the_agent() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.to(Activity::Busy);
        h.to(limit());
        h.to(Activity::Busy);
        h.to(Activity::Idle);
        assert_eq!(
            h.sender.take(),
            [
                Sent::Deliver(Notification {
                    id: format!("done:{}", id()),
                    agent: id(),
                    title: "Fix the merge".into(),
                    subtitle: Some("maxhq on devbox".into()),
                    body: "Finished.".into(),
                    sound: false,
                }),
                Sent::Remove(vec![format!("done:{}", id())]),
                Sent::Deliver(Notification {
                    id: format!("limit:{}", id()),
                    agent: id(),
                    title: "Fix the merge".into(),
                    subtitle: Some("maxhq on devbox".into()),
                    body: "Hit a usage limit, and carries on when it resets".into(),
                    sound: false,
                }),
                Sent::Remove(vec![format!("limit:{}", id())]),
                Sent::Deliver(Notification {
                    id: format!("resume:{}", id()),
                    agent: id(),
                    title: "Fix the merge".into(),
                    subtitle: Some("maxhq on devbox".into()),
                    body: "The usage limit reset, so it's working again".into(),
                    sound: false,
                }),
                Sent::Remove(vec![format!("resume:{}", id())]),
            ]
        );

        h.focus(Some(id()));
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.to(Activity::Busy);
        h.to(limit());
        h.to(Activity::Starting);
        assert!(h.sender.take().is_empty(), "the focused pane stays quiet");

        // A pane that shows without focus is just as quiet.
        h.look(
            Some(AgentId::derive("other")),
            &[AgentId::derive("other"), id()],
        );
        h.to(Activity::DoneUnread);
        h.to(Activity::Busy);
        h.to(limit());
        h.to(Activity::Busy);
        assert!(h.sender.take().is_empty(), "a visible pane stays quiet");

        // Focus on another agent, or on none, doesn't mute this one.
        h.focus(Some(AgentId::derive("other")));
        h.to(Activity::DoneUnread);
        h.focus(None);
        h.to(Activity::Busy);
        h.to(limit());
        assert_eq!(
            h.sender.delivered(),
            [format!("done:{}", id()), format!("limit:{}", id())]
        );
    }

    #[test]
    fn a_prompt_alerts_for_a_pane_that_shows_without_focus() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.look(
            Some(AgentId::derive("other")),
            &[AgentId::derive("other"), id()],
        );
        h.to(Activity::Busy);
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        assert_eq!(h.sender.delivered(), [format!("needs-input:{attention}")]);
    }

    /// Waiting on its sub-agents, which wake it.
    fn waiting() -> Activity {
        Activity::Waiting {
            on: AgentWait::Agents { count: 2 },
        }
    }

    /// The agent with an update it posted at `at`.
    fn posted(message: &str, at: u64) -> Agent {
        Agent {
            update: Some(Box::new(UpdateMark {
                message: message.into(),
                at: Timestamp(at),
            })),
            ..agent(Activity::Busy)
        }
    }

    /// What the agent left running: `names`, and one port if any.
    fn left(names: &[&str], count: u32, port: Option<u16>) -> Option<AgentRunning> {
        Some(AgentRunning {
            count,
            names: names.iter().map(|name| (*name).to_owned()).collect(),
            waiting: None,
            ports: port.into_iter().collect(),
            tasks: Vec::new(),
        })
    }

    #[test]
    fn a_waiting_agent_alerts_only_once_it_has_nothing_left() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(waiting());
        h.to(Activity::BusyInSubagents);
        h.to(waiting());
        assert!(h.sender.take().is_empty(), "waiting never alerts");
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.to(Activity::DoneUnread);
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    /// What the CLI said of the background commands it left running, and
    /// one port if any.
    fn described(tasks: &[&str], port: Option<u16>) -> Option<AgentRunning> {
        Some(AgentRunning {
            tasks: tasks.iter().map(|task| (*task).to_owned()).collect(),
            ..left(&["sh -c npm run dev"], 1, port)?
        })
    }

    #[test]
    fn a_finished_turn_says_what_it_ended_with_and_what_it_left_running() {
        let body = |ended_with: Option<&str>, running| {
            let mut h = harness();
            h.to(Activity::Busy);
            h.set(Agent {
                ended_with: ended_with.map(Into::into),
                running,
                ..agent(Activity::DoneUnread)
            });
            match h.sender.take().as_slice() {
                [Sent::Deliver(notification)] => notification.body.clone(),
                sent => panic!("{sent:?}"),
            }
        };
        assert_eq!(body(None, None), "Finished.");
        assert_eq!(
            body(Some("Fixed the login bug, and the tests pass."), None),
            "Finished: Fixed the login bug, and the tests pass."
        );
        assert_eq!(
            body(Some("Release v0.1.12 is out"), None),
            "Finished: Release v0.1.12 is out."
        );
        // A command line it left running says nothing of what it is, and
        // can be anything a command started.
        assert_eq!(
            body(None, left(&["git -c protocol.ext.allow=never -c"], 1, None)),
            "Finished."
        );
        assert_eq!(body(None, left(&[], 2, None)), "Finished.");
        assert_eq!(
            body(
                Some("The site is up."),
                left(&["npm run dev"], 1, Some(5173))
            ),
            "Finished: The site is up. A server it started listens on localhost:5173."
        );
        // The CLI's own words name it.
        assert_eq!(
            body(
                Some("The site is up."),
                described(&["Dev server"], Some(5173))
            ),
            "Finished: The site is up. Still running: Dev server (localhost:5173)."
        );
        assert_eq!(
            body(
                None,
                described(&["Build the app", " ", "Watch the tests"], None)
            ),
            "Finished. Still running: Build the app and 1 more."
        );
    }

    #[test]
    fn a_card_of_maxds_own_alerts_once_with_what_it_asks_until_its_answered() {
        let mut h = harness();
        let card = AttentionId::derive("reach");
        let asks = "Fix the merge wants to message Release notes. Release notes runs in Auto, \
                    so a message can make it change files. Hold to answer.";
        h.to(Activity::Busy);
        h.apply(vec![Change::Upsert {
            value: Entity::Attention(AttentionEvent {
                id: card,
                agent: id(),
                kind: AttentionKind::Permission,
                summary: asks.into(),
                options: Vec::new(),
                accepts_text: false,
                created_at: Timestamp(3),
                expires_at: Some(Timestamp(600_003)),
                action: None,
                away: None,
            }),
        }]);
        // maxd shows the agent needing you while the card holds its call.
        h.to(needs(card));
        h.to(needs(card));
        assert_eq!(
            h.sender.take(),
            [Sent::Deliver(Notification {
                id: format!("needs-input:{card}"),
                agent: id(),
                title: "Fix the merge".into(),
                subtitle: Some("maxhq on devbox".into()),
                body: asks.into(),
                sound: true,
            })]
        );
        // Answered, the card goes, and so does its alert.
        h.apply(vec![Change::Remove {
            key: EntityKey::Attention(card),
        }]);
        h.to(Activity::Busy);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{card}")])]
        );
    }

    #[test]
    fn a_turn_that_waits_on_its_own_work_never_says_it_finished() {
        let mut h = harness();
        let task = Activity::Waiting {
            on: AgentWait::Task {
                name: "Wait for CI".into(),
            },
        };
        for _ in 0..3 {
            h.to(Activity::Busy);
            h.to(task.clone());
        }
        assert!(h.sender.take().is_empty(), "a wait_on wait never alerts");
        h.end_turn("CI passed.");
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    #[test]
    fn an_alert_that_repeats_the_last_one_stays_quiet_for_the_devices_window() {
        let mut h = harness();
        h.end_turn("Still waiting on CI.");
        h.end_turn("Still waiting on CI.");
        h.pass(9);
        h.end_turn("Still waiting on CI.");
        assert_eq!(
            h.sender.delivered(),
            [format!("done:{}", id())],
            "the same words within 10 minutes stay quiet"
        );
        // The window counts from the last one that went out.
        h.pass(2);
        h.end_turn("Still waiting on CI.");
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
        // Other words go at once.
        h.end_turn("CI passed.");
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
        // A prompt between them breaks the run, and always alerts itself.
        let (first, event) = prompt("tests");
        h.apply(vec![event]);
        h.to(needs(first));
        h.end_turn("CI passed.");
        assert_eq!(
            h.sender.delivered(),
            [format!("needs-input:{first}"), format!("done:{}", id())]
        );

        // A device set to show every one does.
        let mut every: DeviceSettings = serde_json::from_value(serde_json::json!({
            "device": DeviceId::derive("nl"),
            "default_permission": "ask",
            "workspace_network": null,
            "workspace_pool": null,
        }))
        .expect("settings");
        assert_eq!(every.repeat_alert_minutes, 10);
        every.repeat_alert_minutes = 0;
        h.apply(vec![Change::Upsert {
            value: Entity::DeviceSettings(every),
        }]);
        h.end_turn("CI passed.");
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    #[test]
    fn updates_close_together_alert_once_and_each_takes_the_last_ones_place() {
        let mut h = harness();
        // One the app finds when it first sees the agent came while it
        // wasn't looking.
        h.set(posted("Old news", 1_000));
        assert!(h.sender.take().is_empty());

        h.set(posted("iOS passes", 10_000));
        let first = Notification {
            id: format!("update:{}", id()),
            agent: id(),
            title: "Fix the merge".into(),
            subtitle: Some("maxhq on devbox".into()),
            body: "Update: iOS passes".into(),
            sound: false,
        };
        assert_eq!(h.sender.take(), [Sent::Deliver(first.clone())]);

        // The same update again, as when another field changes, says
        // nothing.
        h.set(posted("iOS passes", 10_000));
        assert!(h.sender.take().is_empty());

        h.set(posted("Android starts", 10_000 + UPDATE_QUIET - 1));
        assert_eq!(
            h.sender.take(),
            [Sent::Replace(Notification {
                body: "Update: Android starts".into(),
                ..first.clone()
            })]
        );

        // Quiet ones count from the last that alerted, not the last one.
        h.set(posted("Android passes", 10_000 + UPDATE_QUIET));
        assert_eq!(
            h.sender.take(),
            [Sent::Deliver(Notification {
                body: "Update: Android passes".into(),
                ..first.clone()
            })]
        );

        // Opening the agent clears the mark, and with it the alert.
        h.to(Activity::Busy);
        assert_eq!(h.sender.take(), [Sent::Remove(vec![first.id.clone()])]);

        // One soon after that has nothing left on screen to replace, so
        // it alerts as the first did.
        h.set(posted("Done soon", 10_000 + UPDATE_QUIET + 1));
        assert_eq!(h.sender.delivered(), std::slice::from_ref(&first.id));
    }

    #[test]
    fn an_update_stays_quiet_while_its_pane_shows() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.look(
            Some(AgentId::derive("other")),
            &[AgentId::derive("other"), id()],
        );
        h.set(posted("iOS passes", 10_000));
        assert!(h.sender.take().is_empty());
        h.look(None, &[]);
        h.set(posted("Android passes", 20_000));
        assert_eq!(h.sender.delivered(), [format!("update:{}", id())]);
    }

    #[test]
    fn done_alerts_for_an_agent_no_pane_shows() {
        let mut h = harness();
        h.look(Some(AgentId::derive("other")), &[AgentId::derive("other")]);
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    #[test]
    fn a_pane_that_shows_takes_all_but_a_prompt_off_screen() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.to(Activity::Busy);
        h.set(other(Activity::Busy));
        h.set(other(Activity::DoneUnread));
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        let b = AgentId::derive("b");
        assert_eq!(
            h.sender.delivered(),
            [format!("done:{b}"), format!("needs-input:{attention}")]
        );

        h.look(None, &[id(), b]);
        assert_eq!(h.sender.take(), [Sent::Remove(vec![format!("done:{b}")])]);
        h.look(None, &[id(), b]);
        assert!(h.sender.take().is_empty(), "the prompt stays");

        h.look(Some(id()), &[id(), b]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{attention}")])]
        );
    }

    #[test]
    fn a_pane_that_shows_takes_a_limit_and_a_resume_off_screen() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(limit());
        h.sender.take();
        h.look(None, &[id()]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("limit:{}", id())])]
        );

        h.look(None, &[]);
        h.to(Activity::Busy);
        assert_eq!(h.sender.delivered(), [format!("resume:{}", id())]);
        h.look(None, &[id()]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("resume:{}", id())])]
        );
    }

    #[test]
    fn the_focused_agent_doesnt_alert_for_a_prompt_either() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.focus(Some(id()));
        h.to(Activity::Busy);
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        assert!(h.sender.take().is_empty());
        // You saw it in the pane, so moving away doesn't alert for it.
        h.focus(None);
        h.to(needs(attention));
        assert!(h.sender.take().is_empty());
    }

    #[test]
    fn changes_only_alert_once_the_agent_has_been_seen() {
        let mut h = harness();
        h.to(Activity::DoneUnread);
        assert!(h.sender.take().is_empty(), "done at startup is old news");
        let mut other = agent(limit());
        other.id = AgentId::derive("b");
        h.set(other);
        assert!(h.sender.take().is_empty(), "so is a limit");
    }

    #[test]
    fn alerts_clear_when_their_state_clears() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        h.sender.take();
        h.to(Activity::Busy);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{attention}")])]
        );

        // Marking it seen turns done-unread into idle, which clears it.
        h.to(Activity::DoneUnread);
        h.sender.take();
        h.to(Activity::Idle);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("done:{}", id())])]
        );

        // A prompt that goes away clears with it, even before the agent's
        // own state catches up.
        let (attention, event) = prompt("again");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        h.sender.take();
        h.apply(vec![Change::Remove {
            key: EntityKey::Attention(attention),
        }]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{attention}")])]
        );
    }

    #[test]
    fn an_agent_that_goes_away_takes_its_alerts_with_it() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.sender.take();
        h.apply(vec![Change::Remove {
            key: EntityKey::Agent(id()),
        }]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("done:{}", id())])]
        );
        h.to(Activity::DoneUnread);
        assert!(h.sender.take().is_empty(), "back again counts as new");
    }

    #[test]
    fn a_link_that_drops_neither_clears_nor_repeats_alerts() {
        let mut h = harness();
        let (attention, _) = prompt("tests");
        h.to(needs(attention));
        h.sender.take();
        h.to(Activity::NotAccessible);
        h.to(needs(attention));
        assert!(h.sender.take().is_empty());

        // A turn that ends while the link is down alerts when it's back.
        h.to(Activity::Busy);
        h.sender.take();
        h.to(Activity::NotAccessible);
        h.to(Activity::DoneUnread);
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    /// `agent` with its last activity at `at`.
    fn active(mut agent: Agent, at: u64) -> Agent {
        agent.last_activity_at = Timestamp(at);
        agent
    }

    #[test]
    fn agents_back_from_a_restart_dont_alert_again_for_what_they_had() {
        let mut h = harness();
        let b = AgentId::derive("b");
        // Before the restart, one finished a turn nobody looked at and the
        // other hit a limit.
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.set(other(Activity::Busy));
        h.set(other(limit()));
        assert_eq!(
            h.sender.delivered(),
            [format!("done:{}", id()), format!("limit:{b}")]
        );

        // Each shows as starting while its CLI comes back, then as it was,
        // with the same last activity.
        h.to(Activity::Starting);
        h.set(other(Activity::Starting));
        h.to(Activity::DoneUnread);
        h.set(other(limit()));
        assert!(h.sender.delivered().is_empty(), "nothing new happened");

        // A turn after that is news, even when the pace hides its start,
        // once the same words may alert again.
        h.pass(11);
        h.set(active(agent(Activity::Starting), 5));
        h.set(active(agent(Activity::DoneUnread), 7));
        assert_eq!(h.sender.delivered(), [format!("done:{}", id())]);
    }

    #[test]
    fn an_app_that_starts_with_its_agents_coming_back_stays_quiet() {
        let mut h = harness();
        let b = AgentId::derive("b");
        // The app starts with the Mac and first sees them starting.
        h.to(Activity::Starting);
        h.set(other(Activity::Starting));
        h.to(Activity::DoneUnread);
        h.set(other(limit()));
        assert!(h.sender.delivered().is_empty(), "old news");

        // What they do from there alerts as ever: a question, the limit
        // resetting and the turn after it finishing.
        let (attention, event) = prompt("tests");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(active(agent(needs(attention)), 4)),
            },
            event,
        ]);
        h.set(active(other(Activity::Busy), 5));
        h.set(active(other(Activity::DoneUnread), 6));
        assert_eq!(
            h.sender.delivered(),
            [
                format!("needs-input:{attention}"),
                format!("resume:{b}"),
                format!("done:{b}")
            ]
        );
    }

    #[test]
    fn a_turn_that_ends_with_no_newer_activity_still_alerts() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        // Past the window in which the same words stay quiet.
        h.pass(11);
        h.to(waiting());
        h.to(Activity::DoneUnread);
        let (attention, _) = prompt("tests");
        h.to(needs(attention));
        h.to(Activity::DoneUnread);
        assert_eq!(
            h.sender.delivered(),
            [
                format!("done:{}", id()),
                format!("done:{}", id()),
                format!("needs-input:{attention}"),
                format!("done:{}", id()),
            ]
        );
    }

    /// The test device with `restart` on its record.
    fn restarted(restart: Option<DeviceRestart>) -> Change {
        Change::Upsert {
            value: Entity::Device(Device {
                id: DeviceId::derive("nl"),
                name: "devbox".into(),
                os: "linux".into(),
                boot_id: BootId("b2".into()),
                maxd_version: "0.1.0".into(),
                winding_down_until: None,
                restart,
                workspace_host: None,
                build: None,
                target: None,
                wsl: None,
                mac_service: None,
                low_disks: Vec::new(),
                limits: None,
            }),
        }
    }

    /// A restart report from just now.
    fn report(resumed: &[&str], stopped: &[&str]) -> DeviceRestart {
        let ids = |names: &[&str]| names.iter().map(|name| AgentId::derive(name)).collect();
        DeviceRestart {
            boot_id: BootId("b2".into()),
            at: Timestamp::now(),
            resumed: ids(resumed),
            stopped: ids(stopped),
        }
    }

    /// `agent` under the ID `name` gives.
    fn named(name: &str, agent: Agent) -> Agent {
        Agent {
            id: AgentId::derive(name),
            ..agent
        }
    }

    #[test]
    fn a_restart_with_agents_in_every_state_notifies_once() {
        let mut h = harness();
        let names = ["a", "b", "c", "d", "e", "f"];
        let (attention, event) = prompt("tests");
        h.apply(vec![event]);
        let paused = Activity::Paused {
            reason: PauseReason::ByYou,
        };
        // What the app saw before: one asking you, one at work, one
        // finished and unread, one at a limit, one idle for weeks, one
        // paused.
        let before = [
            needs(attention),
            Activity::Busy,
            Activity::DoneUnread,
            limit(),
            Activity::Idle,
            paused.clone(),
        ];
        for (name, activity) in names.iter().zip(before) {
            h.set(named(name, agent(activity)));
        }
        h.sender.take();

        // The device restarts: the prompt goes with the CLI, each agent
        // shows as starting, then as it was, and the device names the two
        // that were busy. The one that asked you waits for you now.
        h.apply(vec![Change::Remove {
            key: EntityKey::Attention(attention),
        }]);
        for name in names {
            h.set(named(name, agent(Activity::Starting)));
        }
        let after = [
            paused.clone(),
            Activity::Starting,
            Activity::DoneUnread,
            limit(),
            Activity::Idle,
            paused,
        ];
        for (name, activity) in names.iter().zip(after) {
            h.set(named(name, agent(activity)));
        }
        let report = report(&["b"], &["a"]);
        h.apply(vec![restarted(Some(report.clone()))]);
        // The same report again, as the device's record changes for other
        // reasons, says nothing more.
        h.apply(vec![restarted(Some(report))]);
        let shown: Vec<Sent> = h
            .sender
            .take()
            .into_iter()
            .filter(|sent| matches!(sent, Sent::Deliver(_)))
            .collect();
        assert_eq!(
            shown,
            [Sent::Deliver(Notification {
                id: format!("restart:{}:b2", DeviceId::derive("nl")),
                agent: device_agent(DeviceId::derive("nl")),
                title: "devbox".into(),
                subtitle: None,
                body: "Restarted while 2 agents were busy. 1 waits for you.".into(),
                sound: false,
            })]
        );

        // Real events after it alert as before.
        h.set(named("b", active(agent(Activity::Busy), 9)));
        h.set(named("b", active(agent(Activity::DoneUnread), 10)));
        assert_eq!(
            h.sender.delivered(),
            [format!("done:{}", AgentId::derive("b"))]
        );
    }

    #[test]
    fn a_restart_report_from_long_ago_doesnt_show_when_the_app_starts() {
        let mut h = harness();
        let old = DeviceRestart {
            at: Timestamp(Timestamp::now().0 - RESTART_FRESH - 1),
            ..report(&["a"], &[])
        };
        h.apply(vec![restarted(Some(old.clone()))]);
        assert!(h.sender.delivered().is_empty());

        // One that comes while the app looks shows, and so does one just
        // made the first time the app sees it.
        h.apply(vec![restarted(None)]);
        h.apply(vec![restarted(Some(old))]);
        assert_eq!(
            h.sender.delivered(),
            [format!("restart:{}:b2", DeviceId::derive("nl"))]
        );
        let mut h = harness();
        h.apply(vec![restarted(Some(report(&["a"], &[])))]);
        assert_eq!(h.sender.delivered().len(), 1);
    }

    /// A memory of shown restart reports that lasts across harnesses, as
    /// the app's file lasts across its runs.
    #[derive(Clone, Default)]
    struct Shown(std::sync::Arc<std::sync::Mutex<Vec<String>>>);

    impl RestartsShown for Shown {
        fn shown(&self, id: &str) -> bool {
            self.0.lock().unwrap().iter().any(|kept| kept == id)
        }

        fn note(&self, id: &str) {
            self.0.lock().unwrap().push(id.to_owned());
        }
    }

    #[test]
    fn an_app_started_again_soon_after_a_restart_doesnt_show_its_report_twice() {
        let shown = Shown::default();
        let mut h = harness();
        h.notifier.remember_restarts(Box::new(shown.clone()));
        h.apply(vec![restarted(Some(report(&["a"], &["b"])))]);
        assert_eq!(h.sender.delivered().len(), 1);
        assert_eq!(
            *shown.0.lock().unwrap(),
            [format!("restart:{}:b2", DeviceId::derive("nl"))]
        );

        // You quit the app and open it again a minute later: the same
        // fresh report shows nothing.
        let mut h = harness();
        h.notifier.remember_restarts(Box::new(shown.clone()));
        h.apply(vec![restarted(Some(report(&["a"], &["b"])))]);
        assert!(h.sender.delivered().is_empty());

        // A later restart of the device is a new report, which shows.
        let next = DeviceRestart {
            boot_id: BootId("b3".into()),
            ..report(&["a"], &[])
        };
        h.apply(vec![restarted(Some(next))]);
        assert_eq!(
            h.sender.delivered(),
            [format!("restart:{}:b3", DeviceId::derive("nl"))]
        );
    }

    #[test]
    fn a_restart_notice_names_the_device_for_its_click_and_push() {
        let Change::Upsert {
            value: Entity::Device(device),
        } = restarted(None)
        else {
            unreachable!("the device is an upsert");
        };
        let notice = restart_notice(&device, &report(&["a"], &[])).unwrap();
        assert_eq!(notice.agent, device_agent(device.id));
        assert_eq!(notice.agent.0, device.id.0);
        assert_eq!(restart_target(device.id), format!("restart:{}", device.id));
    }

    #[test]
    fn a_cli_updates_notice_names_its_models_or_what_went_wrong() {
        let Change::Upsert {
            value: Entity::Device(device),
        } = restarted(None)
        else {
            unreachable!("the device is an upsert");
        };
        let said = |new_models: &[&str], failed: Option<&str>| {
            let update = CliUpdateNotice {
                tool: Tool::Claude,
                version: "2.1.358".into(),
                new_models: new_models.iter().map(|name| (*name).to_owned()).collect(),
                failed: failed.map(str::to_owned),
            };
            cli_update_notice(&device, &update)
        };
        let notice = said(&["Opus 5.6", "Sonnet 5.6", "Haiku 5.5"], None);
        assert_eq!(notice.title, format!("Claude on {}", device.name));
        assert_eq!(
            notice.body,
            "Updated to 2.1.358, with Opus 5.6, Sonnet 5.6 and Haiku 5.5."
        );
        assert_eq!(
            said(&["Opus 5.6"], None).body,
            "Updated to 2.1.358, with Opus 5.6."
        );
        assert_eq!(
            said(&[], Some("Update timed out.")).body,
            "Couldn't update to 2.1.358: Update timed out."
        );
        // What the phone routes a tap by.
        assert_eq!(
            cli_update_target(device.id),
            format!("cli-update:{}", device.id)
        );
    }

    /// The device with these disks short of room.
    fn short(disks: Vec<LowDisk>) -> Change {
        let Change::Upsert {
            value: Entity::Device(device),
        } = restarted(None)
        else {
            unreachable!("the device is an upsert");
        };
        Change::Upsert {
            value: Entity::Device(Device {
                low_disks: disks,
                ..device
            }),
        }
    }

    fn low_disk(level: DiskLevel, alerted_at: Timestamp) -> LowDisk {
        LowDisk {
            at: None,
            level,
            free: 3_240_000_000,
            total: 494_000_000_000,
            alerted_at,
        }
    }

    #[test]
    fn a_low_disk_shows_once_for_each_alert_and_goes_when_theres_room() {
        let mut h = harness();
        let now = Timestamp::now();
        let id = format!("low-disk:{}:", DeviceId::derive("nl"));
        h.apply(vec![short(Vec::new())]);
        h.apply(vec![short(vec![low_disk(DiskLevel::Low, now)])]);
        assert_eq!(h.sender.delivered(), std::slice::from_ref(&id));
        h.sender.take();

        // Less room at the same level is no news, and a worse level is.
        let less = LowDisk {
            free: 1,
            ..low_disk(DiskLevel::Low, now)
        };
        h.apply(vec![short(vec![less])]);
        assert!(h.sender.take().is_empty());
        let worse = low_disk(DiskLevel::Full, Timestamp(now.0 + 1));
        h.apply(vec![short(vec![worse.clone()])]);
        assert_eq!(h.sender.delivered(), std::slice::from_ref(&id));
        h.sender.take();

        h.apply(vec![short(Vec::new())]);
        assert_eq!(h.sender.take(), [Sent::Remove(vec![id])]);
        // One that filled up again within the day keeps its old alert.
        let quiet = low_disk(DiskLevel::Low, Timestamp(now.0 - RESTART_FRESH - 1000));
        h.apply(vec![short(vec![quiet.clone()])]);
        assert!(h.sender.take().is_empty());

        // An app that opens on one from hours ago says nothing either.
        let mut h = harness();
        h.apply(vec![short(vec![quiet])]);
        assert!(h.sender.delivered().is_empty());
        let mut h = harness();
        h.apply(vec![short(vec![worse])]);
        assert_eq!(h.sender.delivered().len(), 1);
    }

    #[test]
    fn a_low_disks_notice_names_the_device_how_much_is_left_and_what_helps() {
        let Change::Upsert {
            value: Entity::Device(device),
        } = short(Vec::new())
        else {
            unreachable!("the device is an upsert");
        };
        let said = |disk: &LowDisk| {
            let notice = low_disk_notice(&device, disk);
            assert_eq!(notice.agent, device_agent(device.id));
            (notice.title, notice.body)
        };
        let full = low_disk(DiskLevel::Full, Timestamp(1));
        assert_eq!(
            said(&full),
            (
                format!("{} is nearly out of disk space", device.name),
                "3.2 GB is free. Builds and agents there fail once it's full. Finished work, in \
                 its settings on your computer, shows what can go."
                    .to_owned()
            )
        );
        let low = LowDisk {
            at: Some("/Volumes/Work".into()),
            free: 18_000_000_000,
            ..low_disk(DiskLevel::Low, Timestamp(1))
        };
        assert_eq!(
            said(&low),
            (
                format!(
                    "/Volumes/Work on {} is getting low on disk space",
                    device.name
                ),
                "18 GB is free. The next large build or update may not fit. Finished work, in \
                 its settings on your computer, shows what can go."
                    .to_owned()
            )
        );
        assert_eq!(gigabytes(40_000_000), "Less than 0.1 GB");
        assert_eq!(gigabytes(900_000_000), "0.9 GB");
        // What the phone routes a tap by.
        assert_eq!(
            low_disk_target(device.id),
            format!("low-disk:{}", device.id)
        );
    }

    #[test]
    fn a_restart_notice_says_what_became_of_the_agents() {
        let Change::Upsert {
            value: Entity::Device(device),
        } = restarted(None)
        else {
            unreachable!("the device is an upsert");
        };
        let body = |resumed: &[&str], stopped: &[&str]| {
            restart_notice(&device, &report(resumed, stopped)).map(|notice| notice.body)
        };
        assert_eq!(body(&[], &[]), None);
        assert_eq!(
            body(&["a"], &[]).as_deref(),
            Some("Restarted while an agent was busy. It carries on.")
        );
        assert_eq!(
            body(&["a", "b"], &[]).as_deref(),
            Some("Restarted while 2 agents were busy. They carry on.")
        );
        assert_eq!(
            body(&[], &["a"]).as_deref(),
            Some("Restarted while an agent was busy. It waits for you.")
        );
        assert_eq!(
            body(&[], &["a", "b"]).as_deref(),
            Some("Restarted while 2 agents were busy. They wait for you.")
        );
        assert_eq!(
            body(&["a"], &["b", "c"]).as_deref(),
            Some("Restarted while 3 agents were busy. 2 wait for you.")
        );
    }

    #[test]
    fn focusing_a_pane_takes_its_alerts_off_screen() {
        let mut h = harness();
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        h.sender.take();
        h.focus(Some(id()));
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("done:{}", id())])]
        );
        h.focus(None);
        h.to(Activity::DoneUnread);
        assert!(h.sender.take().is_empty(), "it doesn't come back");
    }

    #[test]
    fn clearing_from_the_bell_takes_alerts_off_screen_for_good() {
        let mut h = harness();
        let (attention, event) = prompt("tests");
        h.to(Activity::Busy);
        h.set(other(Activity::Busy));
        h.set(other(Activity::DoneUnread));
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(attention))),
            },
            event,
        ]);
        h.sender.take();

        // Dismissing one agent's row takes only its alerts.
        h.notifier.dismiss(Some(id()));
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("needs-input:{attention}")])]
        );
        h.to(needs(attention));
        assert!(h.sender.take().is_empty(), "the same prompt stays away");

        // Clear and Mark all as read take every notification, the ones
        // the notifier doesn't track too.
        h.notifier.dismiss(None);
        assert_eq!(h.sender.take(), [Sent::RemoveAll]);
        h.set(other(Activity::DoneUnread));
        h.look(None, &[]);
        assert!(h.sender.take().is_empty(), "nothing is left to take");

        // What comes next alerts again.
        let (again, event) = prompt("again");
        h.apply(vec![
            Change::Upsert {
                value: Entity::Agent(agent(needs(again))),
            },
            event,
        ]);
        assert_eq!(h.sender.delivered(), [format!("needs-input:{again}")]);
    }

    fn codex_account(notice: Option<ResetNotice>) -> Change {
        Change::Upsert {
            value: Entity::Account(Account {
                id: AccountId::derive("codex"),
                device: DeviceId::derive("nl"),
                vendor: Vendor::Codex,
                label: "Work".into(),
                login: maxhq_protocol::model::LoginKind::ConfigDir,
                origin: None,
                config_dir: "/home/me/.codex".into(),
                email: None,
                organization: None,
                plan: None,
                models: Vec::new(),
                usage: None,
                usage_failure: None,
                acp: None,
                model_server: None,
                reset_notice: notice,
                models_version: None,
                by_use: None,
            }),
        }
    }

    #[test]
    fn a_reset_notice_shows_once_when_the_device_sends_it() {
        const HOUR: u64 = 60 * 60 * 1000;
        let mut h = harness();
        let expires_at = Timestamp(Timestamp::now().0 + 24 * HOUR + 60_000);
        let day = ResetNotice {
            expires_at,
            hours: 24,
        };

        // One the account had when the app first saw it already went.
        h.apply(vec![codex_account(Some(day))]);
        assert!(h.sender.take().is_empty());
        h.apply(vec![codex_account(None)]);

        h.apply(vec![codex_account(Some(day))]);
        let sent = h.sender.take();
        let [Sent::Deliver(note)] = sent.as_slice() else {
            panic!("one notice: {sent:?}");
        };
        let id = format!("reset:{}:{}:24", AccountId::derive("codex"), expires_at.0);
        assert_eq!(note.id, id);
        assert_eq!(note.title, "Work");
        assert_eq!(note.subtitle.as_deref(), Some("devbox"));
        assert_eq!(note.body, "A banked Codex reset expires in 1 day");
        assert!(!note.sound);

        // The same notice again, or the account again, says nothing.
        h.apply(vec![codex_account(Some(day))]);
        assert!(h.sender.take().is_empty());

        // The next lead time for the same reset is its own notice.
        let hour = ResetNotice {
            expires_at,
            hours: 1,
        };
        h.apply(vec![codex_account(Some(hour))]);
        assert_eq!(
            h.sender.delivered(),
            [format!(
                "reset:{}:{}:1",
                AccountId::derive("codex"),
                expires_at.0
            )]
        );
    }

    #[test]
    fn a_reset_notice_says_how_long_is_left() {
        const HOUR: u64 = 60 * 60 * 1000;
        let at = |hours: u64, extra: u64| {
            let mut account = match codex_account(None) {
                Change::Upsert {
                    value: Entity::Account(account),
                } => account,
                _ => unreachable!(),
            };
            account.label = String::new();
            let notice = ResetNotice {
                expires_at: Timestamp(1_000 + hours * HOUR + extra),
                hours: 0,
            };
            reset_notice(&account, notice, None, Timestamp(1_000))
        };
        let note = at(1, 0);
        assert_eq!(note.title, "Codex", "no label");
        assert_eq!(note.subtitle, None);
        assert_eq!(note.body, "A banked Codex reset expires in 1 hour");
        assert_eq!(
            at(0, 10 * 60_000).body,
            "A banked Codex reset expires in less than an hour"
        );
        assert_eq!(at(5, 0).body, "A banked Codex reset expires in 5 hours");
        assert_eq!(at(72, 0).body, "A banked Codex reset expires in 3 days");
        assert_eq!(
            at(0, 0).body,
            "A banked Codex reset expires in less than an hour"
        );
    }

    /// A gate on the test device, waiting since `since`.
    fn run_gate(environment: &str, since: Timestamp) -> RunGate {
        use maxhq_protocol::forge::Forge;
        use maxhq_protocol::run_gates::{GateKind, GateRun};
        let device = DeviceId::derive("nl");
        RunGate {
            id: RunGate::id_for(device, "github.com", "octo/app", 42, 1, environment),
            device,
            forge: Forge::Github,
            host: "github.com".into(),
            repo: "octo/app".into(),
            kind: GateKind::EnvironmentReview,
            environment: environment.into(),
            run: GateRun {
                id: 42,
                attempt: 1,
                number: 58,
                workflow: "Release".into(),
                path: None,
                title: "chore(release): v0.1.12".into(),
                sha: "4f1c2a9".into(),
                ref_name: Some("v0.1.12".into()),
                event: "push".into(),
                actor: Some("octo".into()),
                url: "https://github.com/octo/app/actions/runs/42".into(),
            },
            jobs: vec!["sign".into()],
            job_count: 6,
            since,
            you_may_review: true,
            reviewers: vec!["octo".into()],
            url: "https://github.com/octo/app/actions/runs/42".into(),
            held_back: None,
            dismissed: false,
        }
    }

    #[test]
    fn a_gitlab_pipeline_and_its_manual_job_are_named_in_gitlab_s_words() {
        use maxhq_protocol::forge::Forge;
        use maxhq_protocol::run_gates::GateKind;
        let mut gate = run_gate("deploy-staging", Timestamp(1));
        gate.forge = Forge::Gitlab;
        gate.host = "gitlab.com".into();
        gate.kind = GateKind::ManualJob;
        gate.run.workflow = String::new();
        gate.run.number = 12;
        gate.job_count = 1;
        let note = run_gate_notice(&gate, None);
        assert_eq!(
            note.title,
            "app v0.1.12 waits for you to run deploy-staging"
        );
        assert_eq!(note.body, "Pipeline #12 · started by octo");
        gate.kind = GateKind::EnvironmentReview;
        gate.environment = "production".into();
        let note = run_gate_notice(&gate, None);
        assert_eq!(note.title, "app v0.1.12 waits for production");
        assert_eq!(note.body, "1 job · Pipeline #12 · started by octo");
    }

    fn gate_change(gate: &RunGate) -> Change {
        Change::Upsert {
            value: Entity::RunGate(gate.clone()),
        }
    }

    #[test]
    fn a_run_gate_alerts_once_and_goes_when_its_run_moves_on() {
        let mut h = harness();
        let gate = run_gate("macos-signing", Timestamp::now());
        h.apply(vec![gate_change(&gate)]);
        let sent = h.sender.take();
        let [Sent::Deliver(note)] = sent.as_slice() else {
            panic!("one notice: {sent:?}");
        };
        assert_eq!(note.id, format!("run-gate:{}", gate.id));
        assert_eq!(note.agent, gate_agent(gate.id));
        assert_eq!(note.title, "app v0.1.12 waits for macos-signing");
        assert_eq!(note.subtitle.as_deref(), Some("devbox"));
        assert_eq!(note.body, "6 jobs · Release #58 · started by octo");
        assert!(note.sound);

        // The same gate again says nothing.
        let mut later = gate.clone();
        later.job_count = 7;
        h.apply(vec![gate_change(&later)]);
        assert!(h.sender.take().is_empty());

        // Once its run moves on, its notification goes, and the run asking
        // again at a later job alerts again.
        h.apply(vec![Change::Remove {
            key: EntityKey::RunGate(gate.id),
        }]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("run-gate:{}", gate.id)])]
        );
        h.apply(vec![gate_change(&gate)]);
        assert_eq!(h.sender.delivered(), [format!("run-gate:{}", gate.id)]);
    }

    #[test]
    fn a_run_gate_you_dismiss_goes_and_stays_quiet() {
        let mut h = harness();
        let gate = run_gate("macos-signing", Timestamp::now());
        assert_eq!(
            Dismissal::of(&gate_notice_id(gate.id)),
            Some(Dismissal::RunGate(gate.id))
        );
        let dismissed = RunGate {
            dismissed: true,
            ..gate.clone()
        };
        h.apply(vec![gate_change(&gate)]);
        h.sender.take();
        h.apply(vec![gate_change(&dismissed)]);
        assert_eq!(
            h.sender.take(),
            [Sent::Remove(vec![format!("run-gate:{}", gate.id)])]
        );
        // Put back, it's in the bell again without another alert.
        h.apply(vec![gate_change(&gate)]);
        assert!(h.sender.take().is_empty());

        // An app that starts later doesn't alert for it either.
        let mut h = harness();
        h.apply(vec![gate_change(&dismissed)]);
        assert!(h.sender.delivered().is_empty());
    }

    #[test]
    fn a_gate_that_waited_long_before_the_app_heard_doesnt_alert() {
        let mut h = harness();
        let old = Timestamp(Timestamp::now().0 - RUN_GATE_FRESH - 60_000);
        // The first report from the device that watches: the old gate went
        // out before, and a fresh one alerts.
        let fresh = run_gate("production", Timestamp::now());
        h.apply(vec![
            gate_change(&run_gate("macos-signing", old)),
            gate_change(&fresh),
        ]);
        assert_eq!(h.sender.delivered(), [format!("run-gate:{}", fresh.id)]);

        // Once the app has heard from the device, a new gate alerts however
        // long its run waited before it showed.
        h.apply(vec![gate_change(&run_gate("staging", old))]);
        assert_eq!(h.sender.delivered().len(), 1);
    }

    #[test]
    fn a_run_gate_notice_leaves_out_what_its_run_doesnt_say() {
        let mut gate = run_gate("signing", Timestamp(1));
        gate.run.ref_name = None;
        gate.run.actor = None;
        gate.job_count = 1;
        let note = run_gate_notice(&gate, None);
        assert_eq!(note.title, "app waits for signing");
        assert_eq!(note.body, "1 job · Release #58");
        assert_eq!(note.subtitle, None);
    }

    #[test]
    fn new_commits_on_a_pr_that_merges_by_itself_alert_once_until_another_yes() {
        use maxhq_protocol::pulls::PullKey;
        let device = DeviceId::derive("mac");
        let pull = PullKey {
            repo: "octo/app".into(),
            number: 12,
            host: None,
            forge: Forge::Github,
        };
        let wait = |now: MergeWaitState| MergeWait {
            id: MergeWait::id_for(device, &pull),
            device,
            pull: pull.clone(),
            title: "Fix the build".into(),
            head_sha: "abc".into(),
            at: Timestamp(1),
            now,
            changed_at: Timestamp::now(),
        };
        let change = |now| Change::Upsert {
            value: Entity::MergeWait(wait(now)),
        };
        let id = merge_wait_target(wait(MergeWaitState::Waiting).id);
        let off = || MergeWaitState::TurnedOff { by_forge: false };
        let mut h = harness();
        h.apply(vec![change(MergeWaitState::Waiting)]);
        assert!(h.sender.take().is_empty());

        h.apply(vec![change(off())]);
        h.apply(vec![change(off())]);
        assert_eq!(h.sender.delivered(), std::slice::from_ref(&id));
        let note = merge_wait_notice(&wait(off())).unwrap();
        assert_eq!(note.title, "PR #12: Fix the build");
        assert_eq!(
            note.body,
            "New commits arrived, so MaxHQ turned merging off. Turn it on again?"
        );

        // Another yes takes it off screen.
        h.sender.take();
        h.apply(vec![change(MergeWaitState::Waiting)]);
        assert_eq!(h.sender.take(), [Sent::Remove(vec![id])]);
    }

    #[test]
    fn sub_agents_leave_alerts_to_their_lead() {
        let mut h = harness();
        let (attention, _) = prompt("tests");
        let mut sub = agent(Activity::Busy);
        sub.parent = Some(AgentId::derive("lead"));
        h.set(sub.clone());
        sub.activity = needs(attention);
        h.set(sub.clone());
        sub.activity = limit();
        h.set(sub);
        assert!(h.sender.take().is_empty());
    }

    #[test]
    fn titles_and_places_fall_back_to_what_is_known() {
        let mut nameless = agent(Activity::Idle);
        nameless.title = "  ".into();
        assert_eq!(title(&nameless), "Claude Code");
        nameless.vendor = Vendor::Codex;
        assert_eq!(title(&nameless), "Codex");
        assert_eq!(place(&nameless, &Store::new(0)), None);
    }

    /// Records the kind each alert came with.
    #[derive(Clone, Default)]
    struct Kinds(std::sync::Arc<std::sync::Mutex<Vec<(String, PushKind)>>>);

    impl NotificationSender for Kinds {
        fn deliver(&self, _: &Notification) {}

        fn alert(&self, notification: &Notification, _: Alert, kind: PushKind) {
            self.0.lock().unwrap().push((notification.id.clone(), kind));
        }

        fn remove(&self, _: &[String]) {}

        fn remove_all(&self) {}
    }

    #[test]
    fn each_alert_comes_with_the_switch_that_turns_it_off() {
        let attention = AttentionId::derive("x");
        let prompt = Alert::NeedsInput(attention);
        assert_eq!(prompt.kind(None), PushKind::NeedsInput);
        assert_eq!(
            prompt.kind(Some(AttentionKind::Question)),
            PushKind::NeedsInput
        );
        assert_eq!(prompt.kind(Some(AttentionKind::Error)), PushKind::Error);
        assert_eq!(Alert::Done.kind(None), PushKind::Finished);
        assert_eq!(Alert::Limit.kind(None), PushKind::Limit);
        assert_eq!(Alert::Resume.kind(None), PushKind::Limit);

        // The notifier reads the prompt's kind from the view.
        let mut h = harness();
        let kinds = Kinds::default();
        h.notifier = Notifier::new(Box::new(kinds.clone()));
        let (id, change) = prompt_of("broke", AttentionKind::Error);
        h.apply(vec![change]);
        h.to(needs(id));
        h.to(Activity::Busy);
        h.to(Activity::DoneUnread);
        assert_eq!(
            *kinds.0.lock().unwrap(),
            [
                (format!("needs-input:{id}"), PushKind::Error),
                (format!("done:{}", AgentId::derive("a")), PushKind::Finished),
            ]
        );
    }
}
