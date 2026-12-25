// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Who hears an agent: which of its alerts reach you, which go to the agent
//! that started it, and what counts on the badge. Everything that alerts
//! asks here, so the bell, the badges, the Mac's notifications and the
//! phones can't disagree.
//!
//! The device an agent runs on settles it with [`settle`], from the most
//! particular word to the least: your pick for the agent, what the agent
//! that started it asked for, your setting for the project, the one for
//! sessions outside your projects, and the device's own. A place outside
//! your projects that you ignored is quiet whatever the rest says.
//!
//! A prompt always reaches somebody who can act on it. An agent that asked
//! to hear another one's prompts may be deleted, stopped, at its limit or on
//! a device that sleeps, or be quiet itself with nobody listening. Then the
//! prompts come to you, by [`heard`]. A quiet agent is
//! in the sidebar like any other, a prompt of its still counts, and no agent
//! can change your pick. What a device says by itself, about resets, runs,
//! restarts, updates and runaways, isn't an agent's to turn down.

use maxhq_protocol::agents::Actor;
use maxhq_protocol::model::{Activity, Agent, AgentLink, Control, Workspace};
use maxhq_protocol::notify::{
    AgentNotify, Counted, NotifyAsk, NotifyBy, NotifyLevel, NotifySettings, Reach, Reaches,
};
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::state::{Entity, EntityKey};
use maxhq_protocol::tasks::Maker;

use super::Alert;
use crate::store::Store;

/// Everything that has a say in who hears an agent.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Says {
    /// Your pick for the agent.
    pub own: Option<NotifyLevel>,
    /// What the agent that started it asked for.
    pub asked: NotifyAsk,
    /// Whether nobody hears what it asked them to, as [`heard`] tells.
    pub unheard: bool,
    /// Whether the program that started the session asked for quiet.
    pub hushed: bool,
    /// Your setting for its project.
    pub project: Option<NotifyLevel>,
    /// Whether it's a session nobody started through MaxHQ, in a folder
    /// that's no project of yours.
    pub elsewhere: bool,
    /// Whether it runs in a place outside your projects that you ignored,
    /// whoever started it.
    pub ignored: bool,
    /// Its device's settings.
    pub settings: NotifySettings,
}

/// Which of an agent's notifications reach you, and what settled it.
#[must_use]
pub fn settle(says: &Says) -> AgentNotify {
    let settings = &says.settings;
    let (level, by) = if let Some(own) = says.own {
        (own, NotifyBy::You)
    } else if says.ignored {
        (NotifyLevel::Nothing, NotifyBy::Ignored)
    } else {
        // Your settings stand unless something asks for less.
        let (level, by) = match says.project {
            Some(level) => (level, NotifyBy::Project),
            None if says.elsewhere && settings.elsewhere > settings.agents => {
                (settings.elsewhere, NotifyBy::Elsewhere)
            }
            None => (settings.agents, NotifyBy::Device),
        };
        let asked = says.asked.level();
        if says.hushed && level < NotifyLevel::Nothing {
            (NotifyLevel::Nothing, NotifyBy::Program)
        } else if settings.quiet_agents && asked > level {
            if says.unheard && asked == NotifyLevel::Nothing {
                (NotifyLevel::NeedsYou, NotifyBy::Unheard)
            } else {
                (asked, NotifyBy::Starter)
            }
        } else {
            (level, by)
        }
    };
    AgentNotify {
        level,
        by,
        hushed: says.hushed,
    }
}

/// [`settle`] for `agent` among what `store` holds, or none when every
/// notification reaches you, which goes unsaid. Sub-agents never alert.
#[must_use]
pub fn settled(agent: &Agent, store: &Store, hushed: bool, unheard: bool) -> Option<AgentNotify> {
    if agent.parent.is_some() {
        return None;
    }
    let workspace = match store.get(&EntityKey::Workspace(agent.workspace)) {
        Some(Entity::Workspace(workspace)) => Some(workspace),
        _ => None,
    };
    let device = workspace.map(|workspace| workspace.device);
    let project = workspace.and_then(|workspace| workspace.project);
    let settings = match device.map(|device| store.get(&EntityKey::DeviceSettings(device))) {
        Some(Some(Entity::DeviceSettings(settings))) => settings.notify.clone(),
        _ => NotifySettings::default(),
    };
    let project_says = project.zip(device).and_then(|(project, device)| {
        match store.get(&EntityKey::ProjectSettings { project, device }) {
            Some(Entity::ProjectSettings(settings)) => settings.notify,
            _ => None,
        }
    });
    let outside = workspace.and_then(|place| outside(place, store));
    let by_itself = agent.control == Control::Observed && agent.origin.is_none();
    let notify = settle(&Says {
        own: agent.inbox.notify,
        asked: agent.origin.map(|origin| origin.notify).unwrap_or_default(),
        unheard,
        hushed,
        project: project_says,
        elsewhere: by_itself && outside.is_some(),
        ignored: outside == Some(Outside::Ignored),
        settings,
    });
    (!notify.level.is_everything() || hushed).then_some(notify)
}

/// Whether what waits on you with `agent` gets to you through the agent that
/// started it, so nothing is lost when only that one hears it. One on
/// another device counts as hearing it until its device says otherwise.
#[must_use]
pub fn heard(agent: &Agent, store: &Store) -> bool {
    match starter_of(agent, store) {
        Starter::Here(starter) => passes_on(starter, store),
        Starter::Elsewhere => true,
        Starter::Gone => false,
    }
}

/// Whether what `agent` hears gets to you: it can hear now, and what it says
/// itself reaches you, or the agent that started it in turn, up to one you
/// hear.
#[must_use]
pub fn passes_on(agent: &Agent, store: &Store) -> bool {
    let mut agent = agent;
    // No real chain is longer than a level counts.
    for _ in 0..=u8::MAX {
        if !hears(agent) {
            return false;
        }
        // Your pick for it stands, also when that's to hear nothing of it.
        if agent.inbox.notify.is_some() {
            return true;
        }
        match agent.origin.map(|origin| origin.notify).unwrap_or_default() {
            NotifyAsk::Owner | NotifyAsk::NeedsOwner => return true,
            NotifyAsk::None => return false,
            NotifyAsk::Starter => match starter_of(agent, store) {
                Starter::Here(starter) => agent = starter,
                Starter::Elsewhere => return true,
                Starter::Gone => return false,
            },
        }
    }
    false
}

/// Whether a message of MaxHQ's own gets to the agent soon. It starts the
/// CLI of one that's asleep, but not of one that stopped, and one at its
/// usage limit reads it only once that resets.
#[must_use]
pub fn hears(agent: &Agent) -> bool {
    let left = agent.moved.as_ref().is_some_and(|moved| moved.to.is_some());
    agent.control == Control::Held
        && !left
        && match agent.activity {
            Activity::Starting => true,
            Activity::Paused { .. }
            | Activity::Error { .. }
            | Activity::WaitingForLimitReset { .. }
            | Activity::NotAccessible => false,
            _ => !matches!(agent.link, AgentLink::Down { .. }),
        }
}

/// Where the agent that started another one is.
enum Starter<'a> {
    /// On this device.
    Here(&'a Agent),
    /// On another one, or this device can't tell.
    Elsewhere,
    /// Nowhere: it's deleted, or it was an access key.
    Gone,
}

/// The agent that started `agent`, or that made the task whose run did.
fn starter_of<'a>(agent: &Agent, store: &'a Store) -> Starter<'a> {
    let here = match store.get(&EntityKey::Workspace(agent.workspace)) {
        Some(Entity::Workspace(workspace)) => workspace.device,
        _ => return Starter::Elsewhere,
    };
    let Some(mut origin) = agent.origin else {
        return Starter::Gone;
    };
    if let Actor::Task { task } = origin.by {
        let tasks = match store.get(&EntityKey::DeviceTasks(origin.device)) {
            Some(Entity::DeviceTasks(kept)) => &kept.tasks,
            _ => return Starter::Elsewhere,
        };
        match tasks.iter().find(|kept| kept.id == task) {
            Some(kept) => match kept.made_by {
                Maker::Tools { origin: maker } => origin = maker,
                Maker::User => return Starter::Gone,
            },
            None => return Starter::Gone,
        }
    }
    let Actor::Agent { agent: starter } = origin.by else {
        return Starter::Gone;
    };
    if origin.device != here {
        return Starter::Elsewhere;
    }
    match store.get(&EntityKey::Agent(starter)) {
        Some(Entity::Agent(starter)) => Starter::Here(starter),
        _ => Starter::Gone,
    }
}

/// How a place outside your projects stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Outside {
    /// It's listed under Other places.
    Listed,
    /// You ignored it.
    Ignored,
}

/// Whether `place` is outside your projects, and how it stands, by the lists
/// its device keeps. A device that lists every project has none outside.
fn outside(place: &Workspace, store: &Store) -> Option<Outside> {
    let Some(Entity::HiddenProjects(lists)) = store.get(&EntityKey::HiddenProjects(place.device))
    else {
        return None;
    };
    let own = lists.own.as_ref()?;
    let Some(project) = place.project else {
        return Some(Outside::Listed);
    };
    if own.iter().any(|one| one.project == project) {
        return None;
    }
    Some(if lists.projects.contains(&project) {
        Outside::Ignored
    } else {
        Outside::Listed
    })
}

/// Which of an agent's notifications reach you: your pick at once, even
/// before its device heard of it, and else what its device settled. One from
/// before there was a choice says nothing, and all of them do.
#[must_use]
pub fn level_of(agent: &Agent) -> NotifyLevel {
    let settled = agent.notify.map(|notify| notify.level);
    agent.inbox.notify.or(settled).unwrap_or_default()
}

/// What a fork of `agent`, or the agent it goes on as elsewhere, keeps: a
/// choice made for this agent, by you or whoever started it. A setting it
/// only follows stays behind, as the new one follows its own.
#[must_use]
pub fn taken_along(agent: &Agent) -> Option<NotifyLevel> {
    let settled = agent.notify.filter(|notify| match notify.by {
        NotifyBy::You | NotifyBy::Starter | NotifyBy::Unheard | NotifyBy::Program => true,
        NotifyBy::Ignored | NotifyBy::Project | NotifyBy::Elsewhere | NotifyBy::Device => false,
    });
    (agent.inbox.notify).or(settled.map(|notify| notify.level))
}

/// Whether an alert of `kind` reaches you at `level`.
#[must_use]
pub fn reaches_you(level: NotifyLevel, kind: PushKind) -> bool {
    match level {
        NotifyLevel::Everything => true,
        NotifyLevel::NeedsYou => match kind {
            PushKind::NeedsInput | PushKind::Error | PushKind::RunGate => true,
            PushKind::Finished | PushKind::Update | PushKind::Limit => false,
        },
        NotifyLevel::Nothing => false,
    }
}

/// Whether the agent that started another one with `asked` hears `alert`:
/// all of them when it asked for them, and with nobody to hear only that it
/// waits on you, so it can tell you.
#[must_use]
pub fn reaches_starter(asked: NotifyAsk, alert: Alert) -> bool {
    match asked {
        NotifyAsk::Starter => true,
        NotifyAsk::None => matches!(alert, Alert::NeedsInput(_) | Alert::Action(_)),
        NotifyAsk::Owner | NotifyAsk::NeedsOwner => false,
    }
}

/// Whether an agent that wants you for this counts on the badge and in the
/// bell at `level`.
fn counts(level: NotifyLevel, why: Counted) -> bool {
    match why {
        Counted::Waiting => true,
        Counted::Failed => level < NotifyLevel::Nothing,
        Counted::Finished | Counted::Update => level.is_everything(),
    }
}

/// The same rules as lists, which the apps read, as they count and buzz
/// from the view.
#[must_use]
pub fn reaches() -> Reaches {
    const ALERTS: [PushKind; 6] = [
        PushKind::NeedsInput,
        PushKind::RunGate,
        PushKind::Error,
        PushKind::Finished,
        PushKind::Update,
        PushKind::Limit,
    ];
    const COUNTED: [Counted; 4] = [
        Counted::Waiting,
        Counted::Finished,
        Counted::Update,
        Counted::Failed,
    ];
    let at = |level| Reach {
        alerts: ALERTS
            .into_iter()
            .filter(|kind| reaches_you(level, *kind))
            .collect(),
        counts: COUNTED
            .into_iter()
            .filter(|why| counts(level, *why))
            .collect(),
    };
    Reaches {
        everything: at(NotifyLevel::Everything),
        needs_you: at(NotifyLevel::NeedsYou),
        nothing: at(NotifyLevel::Nothing),
    }
}
