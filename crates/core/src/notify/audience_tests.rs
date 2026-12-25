// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Every kind of alert against every choice of who hears it.

use maxhq_protocol::agents::{Actor, AgentAt, AgentOrigin, Moved};
use maxhq_protocol::attention::AttentionKind;
use maxhq_protocol::ids::{AgentId, DeviceId, KeyId, PermissionId, ProjectId, WorkspaceId};
use maxhq_protocol::model::{
    Activity, Agent, AgentLink, Control, HiddenProjects, Inbox, OwnProject, PauseReason,
    UpdateMark, Workspace, WorkspaceLocation,
};
use maxhq_protocol::notify::{
    AgentNotify, Counted, NotifyAsk, NotifyBy, NotifyLevel, NotifySettings,
};
use maxhq_protocol::phones::PushKind;
use maxhq_protocol::state::{Change, Entity, EntityKey};
use maxhq_protocol::time::Timestamp;

use super::audience::{self, reaches, settle, settled, Says};
use super::testing::Sent;
use super::tests::{action, agent, harness, limit, prompt_of, Harness};
use crate::store::Store;

/// Who heard an alert.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Heard {
    You,
    Starter,
    Both,
    Nobody,
}

use Heard::{Both, Nobody, Starter, You};

/// Every way an agent alerts, by what makes it happen.
#[derive(Clone, Copy, Debug)]
enum Kind {
    Prompt(AttentionKind),
    Action,
    Done,
    Limit,
    Resume,
    Update,
}

const KINDS: [Kind; 8] = [
    Kind::Prompt(AttentionKind::Permission),
    Kind::Prompt(AttentionKind::Question),
    Kind::Prompt(AttentionKind::Error),
    Kind::Action,
    Kind::Done,
    Kind::Limit,
    Kind::Resume,
    Kind::Update,
];

fn origin(notify: NotifyAsk) -> AgentOrigin {
    AgentOrigin {
        permission: PermissionId::derive("p"),
        by: Actor::Agent {
            agent: AgentId::derive("starter"),
        },
        device: DeviceId::derive("nl"),
        level: 1,
        wake: true,
        container: None,
        notify,
    }
}

/// An agent started with `asked`, for which its device settled `level`.
fn quiet(activity: Activity, level: NotifyLevel, asked: NotifyAsk) -> Agent {
    Agent {
        origin: Some(origin(asked)),
        notify: Some(AgentNotify {
            level,
            by: NotifyBy::You,
            hushed: false,
        }),
        ..agent(activity)
    }
}

/// Makes the alert happen and says who heard it.
fn heard(kind: Kind, level: NotifyLevel, asked: NotifyAsk) -> Heard {
    let mut h = harness();
    let shape = |activity| quiet(activity, level, asked);
    let before = match kind {
        Kind::Resume => limit(),
        _ => Activity::Busy,
    };
    h.set(shape(before));
    h.sender.take();
    match kind {
        Kind::Prompt(kind) => {
            let (attention, event) = prompt_of("make", kind);
            h.apply(vec![event]);
            h.set(shape(Activity::NeedsInput { attention }));
        }
        Kind::Action => {
            let now = Timestamp::now();
            let (_, event) = action("iphone", now, now);
            h.apply(vec![event]);
        }
        Kind::Done => h.set(shape(Activity::DoneUnread)),
        Kind::Limit => h.set(shape(limit())),
        Kind::Resume => h.set(shape(Activity::Busy)),
        Kind::Update => h.set(Agent {
            update: Some(Box::new(UpdateMark {
                message: "Halfway".into(),
                at: Timestamp(9),
            })),
            ..shape(Activity::Busy)
        }),
    }
    who(&h)
}

fn who(h: &Harness) -> Heard {
    let sent = h.sender.take();
    let you = sent.iter().any(|sent| matches!(sent, Sent::Deliver(_)));
    let starter = sent.iter().find_map(|sent| match sent {
        Sent::Starter(_, yours_too) => Some(*yours_too),
        _ => None,
    });
    if let Some(yours_too) = starter {
        assert_eq!(yours_too, you, "the starter hears whether you did");
    }
    match (you, starter.is_some()) {
        (true, true) => Both,
        (true, false) => You,
        (false, true) => Starter,
        (false, false) => Nobody,
    }
}

#[test]
fn every_kind_of_alert_goes_to_who_each_choice_says() {
    use NotifyLevel::{Everything, NeedsYou, Nothing};
    // The kinds in the order of KINDS: a permission, a question, an error,
    // an action, a finished turn, a limit, a resume and an update.
    let table = [
        (Everything, NotifyAsk::Owner, [You; 8]),
        (
            NeedsYou,
            NotifyAsk::Owner,
            [You, You, You, You, Nobody, Nobody, Nobody, Nobody],
        ),
        (Nothing, NotifyAsk::Owner, [Nobody; 8]),
        (
            NeedsYou,
            NotifyAsk::NeedsOwner,
            [You, You, You, You, Nobody, Nobody, Nobody, Nobody],
        ),
        (Nothing, NotifyAsk::Starter, [Starter; 8]),
        // You turned a test's agent on: you hear it, and so does the test.
        (Everything, NotifyAsk::Starter, [Both; 8]),
        (
            NeedsYou,
            NotifyAsk::Starter,
            [Both, Both, Both, Both, Starter, Starter, Starter, Starter],
        ),
        // With nobody to hear, its starter still learns that it waits.
        (
            Nothing,
            NotifyAsk::None,
            [
                Starter, Starter, Starter, Starter, Nobody, Nobody, Nobody, Nobody,
            ],
        ),
    ];
    for (level, asked, expected) in table {
        for (kind, expected) in KINDS.into_iter().zip(expected) {
            assert_eq!(
                heard(kind, level, asked),
                expected,
                "{kind:?} at {level:?}, started with {asked:?}"
            );
        }
    }
}

#[test]
fn what_a_starter_hears_is_what_you_would_have_seen() {
    let done = |level, asked| {
        let mut h = harness();
        h.set(quiet(Activity::Busy, level, asked));
        h.sender.take();
        h.set(Agent {
            ended_with: Some("The merge is clean.".into()),
            ..quiet(Activity::DoneUnread, level, asked)
        });
        h.sender.take()
    };
    let yours = done(NotifyLevel::Everything, NotifyAsk::Owner);
    let theirs = done(NotifyLevel::Nothing, NotifyAsk::Starter);
    let ([Sent::Deliver(yours)], [Sent::Starter(theirs, false)]) =
        (yours.as_slice(), theirs.as_slice())
    else {
        panic!("one alert each: {yours:?} {theirs:?}");
    };
    assert_eq!(yours, theirs);
    assert_eq!(yours.body, "Finished: The merge is clean.");
}

#[test]
fn your_pick_counts_before_the_device_heard_of_it() {
    let mut h = harness();
    let picked = |activity| Agent {
        inbox: Inbox {
            notify: Some(NotifyLevel::Everything),
            ..Inbox::default()
        },
        ..quiet(activity, NotifyLevel::Nothing, NotifyAsk::Owner)
    };
    h.set(picked(Activity::Busy));
    h.sender.take();
    h.set(picked(Activity::DoneUnread));
    assert_eq!(who(&h), You);
}

#[test]
fn the_most_particular_word_settles_it() {
    use NotifyLevel::{Everything, NeedsYou, Nothing};
    let says = Says::default;
    let settings = |agents, elsewhere, quiet_agents| NotifySettings {
        agents,
        elsewhere,
        quiet_agents,
    };
    for (what, says, level, by) in [
        ("nothing said", says(), Everything, NotifyBy::Device),
        (
            "the device's setting",
            Says {
                settings: settings(NeedsYou, NeedsYou, true),
                ..says()
            },
            NeedsYou,
            NotifyBy::Device,
        ),
        (
            "the project's setting is over the device's",
            Says {
                project: Some(Everything),
                settings: settings(Nothing, Nothing, true),
                ..says()
            },
            Everything,
            NotifyBy::Project,
        ),
        (
            "a session outside your projects",
            Says {
                elsewhere: true,
                ..says()
            },
            NeedsYou,
            NotifyBy::Elsewhere,
        ),
        (
            "one is never louder than the device's agents",
            Says {
                elsewhere: true,
                settings: settings(Nothing, NeedsYou, true),
                ..says()
            },
            Nothing,
            NotifyBy::Device,
        ),
        (
            "a test's agent",
            Says {
                asked: NotifyAsk::Starter,
                project: Some(Everything),
                ..says()
            },
            Nothing,
            NotifyBy::Starter,
        ),
        (
            "a quiet agent nobody hears",
            Says {
                asked: NotifyAsk::None,
                unheard: true,
                ..says()
            },
            NeedsYou,
            NotifyBy::Unheard,
        ),
        (
            "one nobody hears in a project you want nothing of",
            Says {
                asked: NotifyAsk::Starter,
                unheard: true,
                project: Some(Nothing),
                ..says()
            },
            Nothing,
            NotifyBy::Project,
        ),
        (
            "asking for less than you hear anyway changes nothing",
            Says {
                asked: NotifyAsk::NeedsOwner,
                project: Some(Nothing),
                ..says()
            },
            Nothing,
            NotifyBy::Project,
        ),
        (
            "agents may not start quiet ones",
            Says {
                asked: NotifyAsk::None,
                settings: settings(Everything, NeedsYou, false),
                ..says()
            },
            Everything,
            NotifyBy::Device,
        ),
        (
            "a place you ignored, whatever its project and starter say",
            Says {
                ignored: true,
                project: Some(Everything),
                asked: NotifyAsk::Starter,
                ..says()
            },
            Nothing,
            NotifyBy::Ignored,
        ),
        (
            "you turned one on in a place you ignored",
            Says {
                own: Some(NeedsYou),
                ignored: true,
                ..says()
            },
            NeedsYou,
            NotifyBy::You,
        ),
        (
            "you turned it on",
            Says {
                own: Some(Everything),
                asked: NotifyAsk::None,
                hushed: true,
                project: Some(Nothing),
                ..says()
            },
            Everything,
            NotifyBy::You,
        ),
        (
            "you turned it down",
            Says {
                own: Some(NeedsYou),
                ..says()
            },
            NeedsYou,
            NotifyBy::You,
        ),
        (
            "a script's own session",
            Says {
                hushed: true,
                project: Some(Everything),
                ..says()
            },
            Nothing,
            NotifyBy::Program,
        ),
    ] {
        let settled = settle(&says);
        assert_eq!((settled.level, settled.by), (level, by), "{what}");
        assert_eq!(settled.hushed, says.hushed, "{what}");
    }
}

#[test]
fn a_session_outside_your_projects_is_in_none_you_list() {
    let place = |name: &str, project: Option<&str>| Change::Upsert {
        value: Entity::Workspace(Workspace {
            id: WorkspaceId::derive(name),
            project: project.map(ProjectId::derive),
            device: DeviceId::derive("nl"),
            location: WorkspaceLocation::Folder {
                path: format!("/{name}"),
            },
            managed: None,
            clone: None,
            main: None,
        }),
    };
    let at = |name: &str, control| Agent {
        id: AgentId::derive(&format!("{name} {control:?}")),
        workspace: WorkspaceId::derive(name),
        control,
        ..agent(Activity::Busy)
    };
    let mut store = Store::new(0);
    store.apply([
        place("mine", Some("mine")),
        place("scratch", Some("scratch")),
        place("bare", None),
    ]);
    let hiding = |own: Option<&str>, hidden: &[&str]| Change::Upsert {
        value: Entity::HiddenProjects(HiddenProjects {
            device: DeviceId::derive("nl"),
            projects: hidden.iter().copied().map(ProjectId::derive).collect(),
            own: own.map(|name| {
                vec![OwnProject {
                    project: ProjectId::derive(name),
                    by: None,
                    at: Timestamp(1),
                }]
            }),
        }),
    };
    let lists = |own| hiding(own, &[]);
    // A device that lists every project has none outside.
    store.apply([lists(None)]);
    assert_eq!(
        settled(&at("scratch", Control::Observed), &store, false, false),
        None
    );
    store.apply([lists(Some("mine"))]);
    let by = |agent: &Agent| settled(agent, &store, false, false).map(|notify| notify.by);
    let elsewhere = Some(NotifyBy::Elsewhere);
    assert_eq!(by(&at("scratch", Control::Observed)), elsewhere);
    assert_eq!(by(&at("bare", Control::Observed)), elsewhere);
    assert_eq!(by(&at("mine", Control::Observed)), None);
    assert_eq!(by(&at("scratch", Control::Held)), None);
    // One you ignored is quiet, prompts and all, whoever started the agent.
    let ignored = |name: &str, store: &Store| {
        let notify = settled(&at(name, Control::Held), store, false, false)?;
        Some((notify.level, notify.by))
    };
    assert_eq!(ignored("scratch", &store), None);
    let mut with = store.clone();
    with.apply([hiding(Some("mine"), &["scratch", "mine"])]);
    let quiet = Some((NotifyLevel::Nothing, NotifyBy::Ignored));
    assert_eq!(ignored("scratch", &with), quiet);
    assert_eq!(ignored("mine", &with), None, "a project of yours you hid");
    let sub = Agent {
        parent: Some(AgentId::derive("lead")),
        ..at("scratch", Control::Observed)
    };
    assert_eq!(by(&sub), None);
}

/// A held agent called `name`, which `by` started with `notify`.
fn started(name: &str, by: Option<&str>, notify: NotifyAsk) -> Agent {
    Agent {
        id: AgentId::derive(name),
        control: Control::Held,
        origin: by.map(|by| AgentOrigin {
            by: Actor::Agent {
                agent: AgentId::derive(by),
            },
            ..origin(notify)
        }),
        ..agent(Activity::Idle)
    }
}

/// A store with the folder these agents run in, and `agents`.
fn holding(agents: &[Agent]) -> Store {
    let mut store = Store::new(0);
    store.apply([Change::Upsert {
        value: Entity::Workspace(Workspace {
            id: WorkspaceId::derive("w"),
            project: None,
            device: DeviceId::derive("nl"),
            location: WorkspaceLocation::Folder { path: "/w".into() },
            managed: None,
            clone: None,
            main: None,
        }),
    }]);
    store.apply(agents.iter().map(|agent| Change::Upsert {
        value: Entity::Agent(agent.clone()),
    }));
    store
}

#[test]
fn a_starter_hears_a_prompt_only_while_it_can_act_on_it() {
    use NotifyAsk::{Owner, Starter};
    let child = started("child", Some("test"), Starter);
    let test = started("test", None, Owner);
    let doing = |activity| Agent {
        activity,
        ..test.clone()
    };
    let down = AgentLink::Down {
        reason: "The agent's process isn't running".into(),
        since: None,
    };
    let left = Moved {
        to: Some(AgentAt {
            device: DeviceId::derive("mac"),
            agent: AgentId::derive("test there"),
        }),
        from: None,
        work: false,
    };
    for (what, starter, hears) in [
        ("idle", Some(test.clone()), true),
        ("working", Some(doing(Activity::Busy)), true),
        (
            "asleep, which a message wakes",
            Some(Agent {
                asleep: true,
                ..test.clone()
            }),
            true,
        ),
        (
            "coming back from a restart",
            Some(Agent {
                link: down.clone(),
                ..doing(Activity::Starting)
            }),
            true,
        ),
        ("deleted", None, false),
        (
            "ended, but still there",
            Some(Agent {
                link: down,
                ..test.clone()
            }),
            false,
        ),
        (
            "stopped by you",
            Some(doing(Activity::Paused {
                reason: PauseReason::ByYou,
            })),
            false,
        ),
        (
            "crashed",
            Some(doing(Activity::Error {
                reason: "exit 1".into(),
            })),
            false,
        ),
        ("at its usage limit", Some(doing(limit())), false),
        (
            "moved to another device",
            Some(Agent {
                moved: Some(Box::new(left)),
                ..test.clone()
            }),
            false,
        ),
        (
            "taken out of MaxHQ",
            Some(Agent {
                control: Control::Observed,
                ..test.clone()
            }),
            false,
        ),
    ] {
        let mut agents = vec![child.clone()];
        agents.extend(starter);
        assert_eq!(audience::heard(&child, &holding(&agents)), hears, "{what}");
    }
}

#[test]
fn a_chain_of_quiet_agents_needs_someone_you_hear_at_its_end() {
    use NotifyAsk::{NeedsOwner, None, Owner, Starter};
    let child = started("child", Some("middle"), Starter);
    let middle = |asked| started("middle", Some("test"), asked);
    let test = started("test", Option::None, Owner);
    for (what, agents, hears) in [
        (
            "a test that's there",
            vec![middle(Starter), test.clone()],
            true,
        ),
        ("a test that's gone", vec![middle(Starter)], false),
        (
            "a middle one nobody listens to",
            vec![middle(None), test.clone()],
            false,
        ),
        ("a middle one you hear", vec![middle(NeedsOwner)], true),
        (
            "a middle one you picked to hear nothing of",
            vec![Agent {
                inbox: Inbox {
                    notify: Some(NotifyLevel::Nothing),
                    ..Inbox::default()
                },
                ..middle(Starter)
            }],
            true,
        ),
    ] {
        let mut all = vec![child.clone()];
        all.extend(agents);
        assert_eq!(audience::heard(&child, &holding(&all)), hears, "{what}");
    }

    // One on another device counts until that device says otherwise, and an
    // access key hears nothing.
    let far = Agent {
        origin: child.origin.map(|origin| AgentOrigin {
            device: DeviceId::derive("mac"),
            ..origin
        }),
        ..child.clone()
    };
    assert!(audience::heard(&far, &holding(&[])));
    let keyed = Agent {
        origin: child.origin.map(|origin| AgentOrigin {
            by: Actor::Key {
                key: KeyId::derive("ci"),
            },
            ..origin
        }),
        ..child
    };
    assert!(!audience::heard(&keyed, &holding(&[])));
}

#[test]
fn a_prompt_already_open_alerts_you_once_when_nobody_hears_it_any_more() {
    let mut h = harness();
    let shape = |activity, by, level| Agent {
        notify: Some(AgentNotify {
            level,
            by,
            hushed: false,
        }),
        ..quiet(activity, level, NotifyAsk::Starter)
    };
    let theirs = |activity| shape(activity, NotifyBy::Starter, NotifyLevel::Nothing);
    let unheard = |activity| shape(activity, NotifyBy::Unheard, NotifyLevel::NeedsYou);
    let (attention, event) = prompt_of("make", AttentionKind::Permission);
    let asks = Activity::NeedsInput { attention };
    h.set(theirs(Activity::Busy));
    h.apply(vec![event]);
    h.set(theirs(asks.clone()));
    assert_eq!(who(&h), Starter);

    h.set(unheard(asks.clone()));
    let sent = h.sender.take();
    let [Sent::Deliver(alert)] = sent.as_slice() else {
        panic!("one alert, for you: {sent:?}");
    };
    assert_eq!(alert.body, "Run make?");
    h.set(Agent {
        last_activity_at: Timestamp(50),
        ..unheard(asks)
    });
    assert_eq!(who(&h), Nobody, "it said so already");

    // One that's answered has nothing left to say.
    let (attention, event) = prompt_of("test", AttentionKind::Permission);
    h.set(theirs(Activity::Busy));
    h.apply(vec![event]);
    h.set(theirs(Activity::NeedsInput { attention }));
    h.apply(vec![Change::Remove {
        key: EntityKey::Attention(attention),
    }]);
    h.sender.take();
    h.set(unheard(Activity::Busy));
    assert_eq!(who(&h), Nobody);
}

#[test]
fn the_apps_read_the_same_rules_and_one_that_waits_on_you_always_counts() {
    use Counted::{Failed, Finished, Update, Waiting};
    let reaches = reaches();
    assert_eq!(
        reaches.everything.counts,
        [Waiting, Finished, Update, Failed]
    );
    assert_eq!(reaches.needs_you.counts, [Waiting, Failed]);
    assert_eq!(reaches.nothing.counts, [Waiting]);
    assert_eq!(reaches.everything.alerts.len(), 6);
    assert_eq!(
        reaches.needs_you.alerts,
        [PushKind::NeedsInput, PushKind::RunGate, PushKind::Error]
    );
    assert!(reaches.nothing.alerts.is_empty());
}
