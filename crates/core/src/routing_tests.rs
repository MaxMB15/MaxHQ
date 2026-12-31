// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

use maxhq_protocol::ids::{AccountId, DeviceId};
use maxhq_protocol::model::{Usage, UsageSource, Vendor};

use super::*;

const HOUR: u64 = 60 * MINUTE;
const NOW: Timestamp = Timestamp(100 * DAY);
const WEEK: u32 = 7 * 24 * 60;

fn at(ahead: u64) -> Option<Timestamp> {
    Some(Timestamp(NOW.0 + ahead))
}

fn window(minutes: u32, used_percent: f64, resets_at: Option<Timestamp>) -> UsageWindow {
    UsageWindow {
        scope: None,
        name: None,
        window_minutes: minutes,
        period: UsagePeriod::Rolling,
        used_percent,
        resets_at,
        spend: None,
    }
}

fn scoped(scope: &str, name: Option<&str>, used_percent: f64) -> UsageWindow {
    UsageWindow {
        scope: Some(scope.into()),
        name: name.map(str::to_owned),
        ..window(WEEK, used_percent, at(DAY))
    }
}

/// A step with a 5-hour and a weekly limit used so far.
fn used(short: f64, week: f64) -> Step {
    Step {
        limits: Limits::Known(vec![
            window(300, short, at(2 * HOUR)),
            window(WEEK, week, at(3 * DAY)),
        ]),
        cut: None,
        blocked: None,
        tokens: 0,
        spare: false,
        known: true,
    }
}

fn with(limits: Limits) -> Step {
    Step {
        limits,
        ..used(0.0, 0.0)
    }
}

fn blocked() -> Step {
    Step {
        blocked: Some("signed out".into()),
        ..used(0.0, 0.0)
    }
}

fn cut(until: u64) -> Step {
    Step {
        cut: Some(Cut {
            limit: named(&window(300, 0.0, None)),
            until: Timestamp(NOW.0 + until),
        }),
        ..used(90.0, 10.0)
    }
}

fn on(step: usize) -> Standing<'static> {
    Standing {
        step: Some(step),
        ..Standing::default()
    }
}

/// A decision in short, so a table of them reads at a glance.
fn short(decision: &Decision) -> String {
    match decision {
        Decision::Stay(None) => "stay".into(),
        Decision::Stay(Some((step, hold))) => {
            let hold = match hold {
                RouteHold::UsedUp { .. } => "used up".into(),
                RouteHold::LittleRoom { needs } => format!("needs {needs}%"),
                RouteHold::TooSoon { .. } => "too soon".into(),
                RouteHold::TooOften { .. } => "too often".into(),
                RouteHold::Busy => "busy".into(),
                RouteHold::Unknown => "unknown".into(),
                RouteHold::NewOnly => "new only".into(),
                RouteHold::Blocked { .. } => "blocked".to_owned(),
            };
            format!("stay, {step} {hold}")
        }
        Decision::Move { to, why, .. } => {
            let why = match why {
                RouteWhy::UsedUp { .. } => "used up",
                RouteWhy::Kept { .. } => "kept",
                RouteWhy::AheadOfPace { .. } => "ahead",
                RouteWhy::Blocked { .. } => "blocked",
                RouteWhy::RoomAgain => "room again",
                RouteWhy::Asked => "asked",
            };
            format!("to {to}, {why}")
        }
        Decision::Wait { until } => match until {
            Some(until) => format!("wait {} h", (until.0 - NOW.0) / HOUR),
            None => "wait".into(),
        },
    }
}

fn decided(rules: &RoutingSettings, steps: &[Step], standing: &Standing<'_>) -> String {
    short(&decide(NOW, rules, steps, standing))
}

#[test]
fn an_agent_leaves_a_step_only_once_its_limit_is_used_up() {
    let rules = RoutingSettings::default();
    let unknown = || with(Limits::Unknown);
    let free = || with(Limits::None);
    let past = || {
        with(Limits::Known(vec![window(
            300,
            100.0,
            Some(Timestamp(NOW.0 - 1)),
        )]))
    };
    let cases: Vec<(&str, Vec<Step>, usize, &str)> = vec![
        (
            "room left",
            vec![used(98.0, 50.0), used(0.0, 0.0)],
            0,
            "stay",
        ),
        (
            "5 hours",
            vec![used(99.0, 50.0), used(0.0, 0.0)],
            0,
            "to 1, used up",
        ),
        (
            "the week",
            vec![used(3.0, 100.0), used(0.0, 0.0)],
            0,
            "to 1, used up",
        ),
        (
            "cut before the reading",
            vec![cut(HOUR), used(0.0, 0.0)],
            0,
            "to 1, used up",
        ),
        ("a cut that's over", vec![cut(0), used(0.0, 0.0)], 0, "stay"),
        ("nobody read it", vec![unknown(), used(0.0, 0.0)], 0, "stay"),
        (
            "reset since the reading",
            vec![past(), used(0.0, 0.0)],
            0,
            "stay",
        ),
        (
            "the next one is used up",
            vec![used(99.0, 0.0), used(0.0, 99.0), free()],
            0,
            "to 2, used up",
        ),
        (
            "the next one can't",
            vec![used(99.0, 0.0), blocked(), free()],
            0,
            "to 2, used up",
        ),
        (
            "the next one is unknown",
            vec![used(99.0, 0.0), unknown()],
            0,
            "to 1, used up",
        ),
        (
            "a higher one has room",
            vec![used(0.0, 0.0), used(99.0, 0.0), free()],
            1,
            "to 0, used up",
        ),
        (
            "all of them",
            vec![used(100.0, 0.0), used(0.0, 100.0)],
            0,
            "wait 2 h",
        ),
        (
            "all, no reset known",
            vec![with(Limits::Known(vec![window(300, 100.0, None)]))],
            0,
            "wait",
        ),
        (
            "alone and blocked",
            vec![used(100.0, 0.0), blocked()],
            0,
            "wait 2 h",
        ),
    ];
    for (name, steps, step, wanted) in cases {
        assert_eq!(decided(&rules, &steps, &on(step)), wanted, "{name}");
    }
}

#[test]
fn a_limit_moves_an_agent_whatever_else_holds() {
    let rules = RoutingSettings {
        moves_a_day: 0,
        ..RoutingSettings::default()
    };
    let steps = [used(100.0, 0.0), used(0.0, 0.0)];
    let standing = Standing {
        since: Some(NOW),
        ..on(0)
    };
    assert_eq!(decided(&rules, &steps, &standing), "to 1, used up");
}

#[test]
fn what_an_agent_runs_goes_before_any_move_but_the_one_you_ask_for() {
    let rules = RoutingSettings::default();
    let busy = Standing {
        busy: true,
        ..on(0)
    };
    let asked = Standing {
        asked: true,
        ..busy.clone()
    };
    for (name, step) in [("read", used(99.0, 0.0)), ("cut", cut(HOUR))] {
        let steps = [step, used(0.0, 0.0)];
        assert_eq!(decided(&rules, &steps, &busy), "stay, 1 busy", "{name}");
        assert_eq!(decided(&rules, &steps, &asked), "to 1, asked", "{name}");
    }
    let steps = [used(100.0, 0.0), used(100.0, 0.0)];
    assert_eq!(decided(&rules, &steps, &busy), "wait 2 h");
}

#[test]
fn an_agent_goes_back_up_only_when_its_worth_it() {
    let rules = RoutingSettings::default();
    let long = |used: Step| Step {
        tokens: 200_000,
        ..used
    };
    let quiet = on(1);
    let ago = |minutes: u64| Standing {
        since: Some(Timestamp(NOW.0 - minutes * MINUTE)),
        ..on(1)
    };
    let busy = Standing {
        busy: true,
        ..on(1)
    };
    let cases: Vec<(&str, Step, Standing<'_>, &str)> = vec![
        ("room", used(10.0, 40.0), quiet.clone(), "to 0, room again"),
        (
            "just enough",
            used(80.0, 40.0),
            quiet.clone(),
            "to 0, room again",
        ),
        (
            "2% left",
            used(98.0, 40.0),
            quiet.clone(),
            "stay, 0 needs 20%",
        ),
        (
            "a long conversation",
            long(used(75.0, 40.0)),
            quiet.clone(),
            "stay, 0 needs 30%",
        ),
        (
            "used up still",
            used(100.0, 40.0),
            quiet.clone(),
            "stay, 0 used up",
        ),
        (
            "not known",
            with(Limits::Unknown),
            quiet.clone(),
            "stay, 0 unknown",
        ),
        (
            "no limits",
            with(Limits::None),
            quiet.clone(),
            "to 0, room again",
        ),
        ("signed out", blocked(), quiet, "stay, 0 blocked"),
        (
            "moved 29 minutes ago",
            used(0.0, 0.0),
            ago(29),
            "stay, 0 too soon",
        ),
        (
            "moved 30 minutes ago",
            used(0.0, 0.0),
            ago(30),
            "to 0, room again",
        ),
        ("something runs", used(0.0, 0.0), busy, "stay, 0 busy"),
    ];
    for (name, first, standing, wanted) in cases {
        let steps = [first, used(0.0, 0.0)];
        assert_eq!(decided(&rules, &steps, &standing), wanted, "{name}");
    }
}

#[test]
fn an_agent_goes_to_the_highest_step_that_takes_it() {
    let rules = RoutingSettings::default();
    let steps = [used(100.0, 0.0), used(0.0, 0.0), used(0.0, 0.0)];
    assert_eq!(decided(&rules, &steps, &on(2)), "to 1, room again");
}

#[test]
fn an_agent_moves_only_so_often_a_day() {
    let rules = RoutingSettings {
        moves_a_day: 2,
        ..RoutingSettings::default()
    };
    let steps = [used(0.0, 0.0), used(0.0, 0.0)];
    let hours_ago = |hours: u64| Timestamp(NOW.0 - hours * HOUR);
    let moves = [hours_ago(30), hours_ago(20), hours_ago(5)];
    let standing = Standing {
        moves: &moves,
        ..on(1)
    };
    assert_eq!(
        decide(NOW, &rules, &steps, &standing),
        Decision::Stay(Some((
            0,
            RouteHold::TooOften {
                until: Timestamp(NOW.0 + 4 * HOUR)
            }
        )))
    );
    let standing = Standing {
        moves: &moves[..2],
        ..on(1)
    };
    assert_eq!(decided(&rules, &steps, &standing), "to 0, room again");
}

#[test]
fn the_share_you_keep_moves_an_agent_while_another_step_has_more() {
    let rules = RoutingSettings {
        keep_percent: 10,
        ..RoutingSettings::default()
    };
    let cases: Vec<(&str, Vec<Step>, usize, &str)> = vec![
        (
            "the week",
            vec![used(0.0, 90.0), used(0.0, 0.0)],
            0,
            "to 1, kept",
        ),
        (
            "not the 5 hours",
            vec![used(95.0, 0.0), used(0.0, 0.0)],
            0,
            "stay",
        ),
        (
            "both at their share",
            vec![used(0.0, 90.0), used(0.0, 95.0)],
            0,
            "stay",
        ),
        (
            "only the rest is left",
            vec![used(0.0, 99.0), used(0.0, 95.0)],
            0,
            "to 1, used up",
        ),
        (
            "back needs room above it",
            vec![used(0.0, 71.0), used(0.0, 0.0)],
            1,
            "stay, 0 needs 20%",
        ),
        (
            "back",
            vec![used(0.0, 70.0), used(0.0, 0.0)],
            1,
            "to 0, room again",
        ),
    ];
    for (name, steps, step, wanted) in cases {
        assert_eq!(decided(&rules, &steps, &on(step)), wanted, "{name}");
    }
    let busy = Standing {
        busy: true,
        ..on(0)
    };
    let steps = [used(0.0, 90.0), used(0.0, 0.0)];
    assert_eq!(decided(&rules, &steps, &busy), "stay, 1 busy");
}

/// A step for what would go unused. Four of its week's seven days are gone,
/// so 57% would be on pace.
fn spare(week: f64) -> Step {
    Step {
        spare: true,
        ..used(0.0, week)
    }
}

#[test]
fn a_step_for_what_would_go_unused_takes_agents_while_its_behind() {
    let rules = RoutingSettings::default();
    let begin = |week| start(NOW, &rules, &[spare(week), used(0.0, 0.0)], 0);
    assert_eq!(begin(50.0).step, 0, "it would leave some of the week");
    let over = begin(75.0);
    assert_eq!(over.step, 1);
    assert!(matches!(over.why, Some(RouteWhy::AheadOfPace { .. })));
    // 75% of a week is on pace 5.25 days in, 1.25 days from now.
    let back = over.back_at.expect("the week's end is known").0 - NOW.0;
    assert_eq!(back / HOUR, 30);

    let steps = |week| [spare(week), used(0.0, 0.0)];
    let cases = [
        ("the one that's there goes on", 98.0, 0, "stay"),
        ("until the limit", 99.0, 0, "to 1, used up"),
        ("back while it's behind", 50.0, 1, "to 0, room again"),
        ("not back while it's ahead", 60.0, 1, "stay, 0 used up"),
    ];
    for (name, week, step, wanted) in cases {
        assert_eq!(decided(&rules, &steps(week), &on(step)), wanted, "{name}");
    }
    let unknown = Step {
        spare: true,
        ..with(Limits::Unknown)
    };
    assert_eq!(start(NOW, &rules, &[unknown, used(0.0, 0.0)], 0).step, 0);
}

#[test]
fn a_conversation_goes_to_a_step_it_never_ran_on_only_when_it_must_or_you_ask() {
    let rules = RoutingSettings::default();
    let strange = |step: Step| Step {
        known: false,
        ..step
    };
    let steps = [strange(used(0.0, 0.0)), used(0.0, 0.0)];
    assert_eq!(decided(&rules, &steps, &on(1)), "stay, 0 new only");
    let asked = Standing {
        asked: true,
        ..on(1)
    };
    assert_eq!(decided(&rules, &steps, &asked), "to 0, asked");
    let steps = [strange(used(0.0, 0.0)), used(100.0, 0.0)];
    assert_eq!(decided(&rules, &steps, &on(1)), "to 0, used up");
}

#[test]
fn a_pick_of_yours_holds_until_you_ask() {
    let rules = RoutingSettings::default();
    let steps = [used(0.0, 0.0), used(100.0, 0.0)];
    let stays = Standing {
        stays: true,
        since: Some(NOW),
        ..on(1)
    };
    assert_eq!(decided(&rules, &steps, &stays), "stay");
    let asked = Standing {
        asked: true,
        ..stays
    };
    assert_eq!(decided(&rules, &steps, &asked), "to 0, asked");
    let off = Standing::default();
    assert_eq!(decided(&rules, &steps, &off), "stay", "not on the list");
    let asked = Standing { asked: true, ..off };
    assert_eq!(decided(&rules, &steps, &asked), "to 0, asked");
    assert_eq!(decided(&rules, &[used(100.0, 0.0)], &asked), "wait 2 h");
}

#[test]
fn a_new_agent_starts_on_the_first_step_with_room() {
    let rules = RoutingSettings::default();
    let begin = |steps: &[Step], pick| {
        let start = start(NOW, &rules, steps, pick);
        (start.step, start.why.is_some(), start.stays)
    };
    let (room, full) = (used(0.0, 0.0), used(100.0, 0.0));
    let cases = [
        (
            "the first",
            vec![room.clone(), room.clone()],
            0,
            (0, false, false),
        ),
        (
            "the first is full",
            vec![full.clone(), room.clone()],
            0,
            (1, true, false),
        ),
        (
            "the first can't",
            vec![blocked(), room.clone()],
            0,
            (1, true, false),
        ),
        (
            "a lower one by hand",
            vec![room.clone(), room.clone()],
            1,
            (1, false, true),
        ),
        (
            "a lower one, as the first is full",
            vec![full.clone(), room.clone()],
            1,
            (1, false, false),
        ),
        (
            "a lower one that's full",
            vec![room.clone(), full.clone()],
            1,
            (0, true, false),
        ),
        (
            "the first can't and the rest is full",
            vec![blocked(), full.clone()],
            0,
            (1, true, false),
        ),
        ("none can", vec![blocked(), blocked()], 0, (0, false, false)),
        (
            "all full",
            vec![full.clone(), full.clone()],
            0,
            (0, false, false),
        ),
    ];
    for (name, steps, pick, wanted) in cases {
        assert_eq!(begin(&steps, pick), wanted, "{name}");
    }
}

fn account(windows: Vec<UsageWindow>) -> Account {
    let choice = |id: &str, label: &str, default| ModelChoice {
        id: id.into(),
        label: label.into(),
        default,
        efforts: Vec::new(),
        default_effort: None,
        no_images: false,
    };
    Account {
        id: AccountId::derive("a"),
        device: DeviceId::derive("d"),
        vendor: Vendor::Claude,
        label: "Claude".into(),
        login: LoginKind::ConfigDir,
        origin: None,
        config_dir: String::new(),
        email: None,
        organization: None,
        plan: None,
        models: vec![
            choice("opus", "Opus 5.6", true),
            choice("sonnet", "Sonnet 5.6", false),
            choice("gpt-5.3-codex-spark", "Spark", false),
            choice("auto", "Auto", false),
        ],
        usage: Some(Usage {
            checked_at: NOW,
            source: UsageSource::ClaudeProbe,
            windows,
            reset_credits: None,
            reset_credit_expiry: None,
        }),
        usage_failure: None,
        acp: None,
        model_server: None,
        reset_notice: None,
        models_version: None,
        by_use: None,
    }
}

#[test]
fn a_models_limit_counts_for_that_model_alone() {
    let cycle = |scope: &str| UsageWindow {
        period: UsagePeriod::BillingCycle,
        window_minutes: 0,
        ..scoped(scope, None, 1.0)
    };
    let account = account(vec![
        window(WEEK, 10.0, at(DAY)),
        scoped("opus", Some("Opus"), 100.0),
        scoped("codex_bengalfox", Some("GPT-5.3-Codex-Spark"), 50.0),
        cycle("auto"),
        cycle("api"),
        cycle("on_demand"),
    ]);
    let scopes = |model| match limits_of(&account, model) {
        Limits::Known(windows) => windows
            .iter()
            .filter_map(|window| window.scope.clone())
            .collect::<Vec<_>>(),
        _ => Vec::new(),
    };
    assert_eq!(scopes(None), ["opus", "api"], "the default is Opus");
    assert_eq!(scopes(Some("sonnet")), ["api"]);
    assert_eq!(
        scopes(Some("gpt-5.3-codex-spark")),
        ["codex_bengalfox", "api"]
    );
    assert_eq!(scopes(Some("auto")), ["auto"]);
    let hit = limit_hit(&account, None).expect("it has limits");
    assert_eq!(hit.scope.as_deref(), Some("opus"));
}

#[test]
fn an_account_without_a_reading_is_unknown_and_a_local_one_has_no_limits() {
    let mut one = account(Vec::new());
    one.usage = None;
    assert_eq!(limits_of(&one, None), Limits::Unknown);
    one.login = LoginKind::ModelServer;
    assert_eq!(limits_of(&one, None), Limits::None);
}

#[test]
fn an_agent_is_on_the_step_with_its_account_and_model() {
    let account = account(Vec::new());
    let step = |account, model: Option<&str>| RouteStep {
        account,
        model: model.map(str::to_owned),
        effort: None,
        spare: false,
        by_use: false,
    };
    let steps = [
        step(AccountId::derive("b"), None),
        step(account.id, Some("sonnet")),
        step(account.id, None),
    ];
    assert_eq!(step_of(&steps, &account, Some("sonnet")), Some(1));
    assert_eq!(step_of(&steps, &account, None), Some(2));
    assert_eq!(
        step_of(&steps, &account, Some("opus")),
        Some(2),
        "the default by name"
    );
    assert_eq!(step_of(&steps, &account, Some("haiku")), None);
}
