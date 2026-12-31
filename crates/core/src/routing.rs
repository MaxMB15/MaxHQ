// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Decides where on its priority list an agent runs. [`decide`] takes the
//! list's steps, what's used of each, and how the agent stands, and says
//! whether it stays, moves or waits, and why. It reads no clock and keeps
//! nothing: `maxd` asks when something happened, such as a message for the
//! agent or a limit that cut its turn off, and carries the answer out.
//!
//! Five rules shape it. An agent leaves a step it can't go on with, but
//! never what it has running: that would end with the move, so the move
//! waits for it. Any other move has to be worth it: the agent stayed a
//! while, it didn't move often today, and the step it goes to has room to
//! spare. A conversation isn't moved to a step it never ran on just
//! to use that up, since the handoff costs the work something: new agents
//! go there. And usage nobody knows is never a reason to move.

use maxhq_protocol::model::{Account, LoginKind, ModelChoice, UsagePeriod, UsageWindow};
use maxhq_protocol::routing::{RouteHold, RouteLimit, RouteStep, RouteWhy, RoutingSettings};
use maxhq_protocol::time::Timestamp;

/// A limit at or above this percentage is used up, as the apps show it.
pub const USED_UP: f64 = 99.0;

/// The shortest window the share you keep and what would go unused count
/// for. A 5-hour one comes back too soon to save any of.
const LONG_WINDOW: u32 = 24 * 60;

/// How many tokens of a move ask for one more percent of room.
const TOKENS_PER_PERCENT: u64 = 20_000;

/// The most room the tokens of a move ask for, in percent.
const MOST_FOR_TOKENS: u64 = 30;

const MINUTE: u64 = 60 * 1000;
const DAY: u64 = 24 * 60 * MINUTE;

/// What's known of the limits a step's model runs under.
#[derive(Clone, Debug, PartialEq)]
pub enum Limits {
    /// It has none, as a local model.
    None,
    /// Nobody read them yet.
    Unknown,
    /// They read so.
    Known(Vec<UsageWindow>),
}

/// A usage limit that cut a turn on a step off. It counts before a reading
/// shows the limit used up.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cut {
    /// The limit.
    pub limit: RouteLimit,
    /// When it no longer counts.
    pub until: Timestamp,
}

/// One step of an agent's list, as it stands.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    /// Its limits.
    pub limits: Limits,
    /// The limit that cut a turn off there, while it lasts.
    pub cut: Option<Cut>,
    /// Why the agent can't run there, if it can't.
    pub blocked: Option<String>,
    /// About how many tokens a move there reads again.
    pub tokens: u64,
    /// Whether agents go there only for what would go unused.
    pub spare: bool,
    /// Whether the agent may go back there by itself: it ran there before,
    /// the session stays, or you gave this very agent the list.
    pub known: bool,
}

/// How an agent stands on its list.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Standing<'a> {
    /// The step it's on, or none when it runs something else.
    pub step: Option<usize>,
    /// Whether you want it to stay.
    pub stays: bool,
    /// Whether it does something a move would end.
    pub busy: bool,
    /// When it last moved.
    pub since: Option<Timestamp>,
    /// Its moves of late that it didn't have to make, oldest first.
    pub moves: &'a [Timestamp],
    /// Whether you asked it to move now.
    pub asked: bool,
}

/// What an agent does.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    /// It stays, with the step it would rather be on and what keeps it from
    /// there.
    Stay(Option<(usize, RouteHold)>),
    /// It moves.
    Move {
        /// The step it goes to.
        to: usize,
        /// Why.
        why: RouteWhy,
        /// When the step it leaves has room again, if that's known.
        back_at: Option<Timestamp>,
    },
    /// It can't go on, and neither can any other step.
    Wait {
        /// When the first of them has room again, if that's known.
        until: Option<Timestamp>,
    },
}

/// Where a new agent starts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Start {
    /// The step.
    pub step: usize,
    /// Why it isn't the one picked, if it isn't.
    pub why: Option<RouteWhy>,
    /// When the picked one has room again, if that's known.
    pub back_at: Option<Timestamp>,
    /// Whether the pick was yours rather than the list's, so it stays.
    pub stays: bool,
}

/// Whether a step takes an agent.
enum State {
    /// It does.
    Open,
    /// It does, but you'd rather keep what's left of it.
    Saved(Spent),
    /// It doesn't.
    Closed(Spent),
}

/// Why a step takes no agent, and until when.
struct Spent {
    why: RouteWhy,
    until: Option<Timestamp>,
}

impl Spent {
    /// Whether the agent can't run there, whatever the usage.
    fn is_blocked(&self) -> bool {
        matches!(self.why, RouteWhy::Blocked { .. })
    }
}

impl State {
    fn is_open(&self) -> bool {
        matches!(self, Self::Open)
    }

    fn is_closed(&self) -> bool {
        matches!(self, Self::Closed(_))
    }

    /// Whether it's only used up, so it takes an agent again later.
    fn resets(&self) -> bool {
        matches!(self, Self::Closed(spent) if !spent.is_blocked())
    }
}

/// Decides what an agent on `steps` does.
#[must_use]
pub fn decide(
    now: Timestamp,
    rules: &RoutingSettings,
    steps: &[Step],
    standing: &Standing<'_>,
) -> Decision {
    let states: Vec<State> = (steps.iter().enumerate())
        .map(|(at, step)| state(now, rules, step, standing.step == Some(at)))
        .collect();
    if standing.asked {
        return match first_that_goes(&states) {
            Some(to) if Some(to) == standing.step => Decision::Stay(None),
            Some(to) => Decision::Move {
                to,
                why: RouteWhy::Asked,
                back_at: None,
            },
            None => wait(&states),
        };
    }
    let Some(at) = standing.step.filter(|at| *at < states.len()) else {
        return Decision::Stay(None);
    };
    if standing.stays {
        return Decision::Stay(None);
    }
    match &states[at] {
        State::Closed(spent) => match first_that_goes(&states) {
            // What runs would end with the move.
            Some(to) if standing.busy => Decision::Stay(Some((to, RouteHold::Busy))),
            Some(to) => leave(to, spent),
            None => wait(&states),
        },
        State::Saved(spent) => match states.iter().position(State::is_open) {
            Some(to) => match holds_back(now, rules, standing, false) {
                Some(hold) => Decision::Stay(Some((to, hold))),
                None => leave(to, spent),
            },
            // What's left of every step is to be kept, and work goes on.
            None => Decision::Stay(None),
        },
        State::Open => climb(now, rules, steps, &states, at, standing),
    }
}

/// Decides where a new agent starts that was to start on `pick`. A step
/// below one that takes it was picked by hand, so it stays there.
#[must_use]
pub fn start(now: Timestamp, rules: &RoutingSettings, steps: &[Step], pick: usize) -> Start {
    let states: Vec<State> = (steps.iter())
        .map(|step| state(now, rules, step, false))
        .collect();
    let stay = |stays| Start {
        step: pick,
        why: None,
        back_at: None,
        stays,
    };
    let to = match states.get(pick) {
        // Waiting for a reset beats a step that can't run at all.
        Some(State::Closed(spent)) if spent.is_blocked() => {
            first_that_goes(&states).or_else(|| states.iter().position(State::resets))
        }
        Some(State::Closed(_)) => first_that_goes(&states),
        Some(State::Saved(_)) => states.iter().position(State::is_open),
        Some(State::Open) => return stay(states[..pick].iter().any(State::is_open)),
        None => None,
    };
    match (to, states.get(pick)) {
        (Some(to), Some(State::Closed(spent) | State::Saved(spent))) => Start {
            step: to,
            why: Some(spent.why.clone()),
            back_at: spent.until,
            stays: false,
        },
        _ => stay(false),
    }
}

/// The first step an agent can go on with: one that's open, or else one
/// you'd rather keep the rest of.
fn first_that_goes(states: &[State]) -> Option<usize> {
    (states.iter().position(State::is_open))
        .or_else(|| states.iter().position(|state| !state.is_closed()))
}

/// The move off a step to `to`.
fn leave(to: usize, spent: &Spent) -> Decision {
    Decision::Move {
        to,
        why: spent.why.clone(),
        back_at: spent.until,
    }
}

/// The wait for the first step to have room again.
fn wait(states: &[State]) -> Decision {
    let until = states.iter().filter_map(|state| match state {
        State::Closed(spent) => spent.until,
        _ => None,
    });
    Decision::Wait { until: until.min() }
}

/// Whether an agent on the open step `at` goes back to a higher one.
fn climb(
    now: Timestamp,
    rules: &RoutingSettings,
    steps: &[Step],
    states: &[State],
    at: usize,
    standing: &Standing<'_>,
) -> Decision {
    let mut held = None;
    for (to, state) in states[..at].iter().enumerate() {
        let hold = match state {
            State::Closed(Spent {
                why: RouteWhy::Blocked { reason },
                ..
            }) => RouteHold::Blocked {
                reason: reason.clone(),
            },
            State::Closed(spent) | State::Saved(spent) => RouteHold::UsedUp { until: spent.until },
            State::Open if !steps[to].known => RouteHold::NewOnly,
            State::Open => {
                let needs = room_needed(rules, steps[to].tokens);
                match room(now, rules, &steps[to].limits) {
                    None => RouteHold::Unknown,
                    Some(free) if free < f64::from(needs) => RouteHold::LittleRoom { needs },
                    Some(_) => match holds_back(now, rules, standing, true) {
                        Some(hold) => hold,
                        None => {
                            return Decision::Move {
                                to,
                                why: RouteWhy::RoomAgain,
                                back_at: None,
                            }
                        }
                    },
                }
            }
        };
        held.get_or_insert((to, hold));
    }
    Decision::Stay(held)
}

/// What keeps an agent from a move it doesn't have to make. Going `up`
/// also asks that it stayed a while.
fn holds_back(
    now: Timestamp,
    rules: &RoutingSettings,
    standing: &Standing<'_>,
    up: bool,
) -> Option<RouteHold> {
    if standing.busy {
        return Some(RouteHold::Busy);
    }
    let stay = u64::from(rules.stay_minutes) * MINUTE;
    if let Some(since) = standing.since.filter(|_| up)
        && since.0 + stay > now.0
    {
        return Some(RouteHold::TooSoon {
            until: Timestamp(since.0 + stay),
        });
    }
    let today: Vec<&Timestamp> = (standing.moves.iter())
        .filter(|at| at.0 + DAY > now.0)
        .collect();
    let most = usize::from(rules.moves_a_day);
    if today.len() < most {
        return None;
    }
    // Once enough of today's are a day old, there's one to make again.
    let frees = today.get(today.len() - most).map_or(now.0, |at| at.0);
    Some(RouteHold::TooOften {
        until: Timestamp(frees + DAY),
    })
}

/// How much room a step needs for a move there that reads `tokens` again,
/// in percent.
fn room_needed(rules: &RoutingSettings, tokens: u64) -> u8 {
    let more = (tokens / TOKENS_PER_PERCENT).min(MOST_FOR_TOKENS) as u8;
    rules.room_percent.saturating_add(more).min(95)
}

/// The least room any of a step's limits has, in percent, or none when it
/// isn't known.
fn room(now: Timestamp, rules: &RoutingSettings, limits: &Limits) -> Option<f64> {
    let windows = match limits {
        Limits::None => return Some(100.0),
        Limits::Unknown => return None,
        Limits::Known(windows) => windows,
    };
    let free = |window: &UsageWindow| {
        let kept = if is_long(window) {
            f64::from(rules.keep_percent)
        } else {
            0.0
        };
        100.0 - kept - window.used_percent
    };
    Some(live(now, windows).map(free).fold(100.0, f64::min))
}

/// The windows that still count: one past its reset time is empty again.
fn live(now: Timestamp, windows: &[UsageWindow]) -> impl Iterator<Item = &UsageWindow> {
    (windows.iter()).filter(move |window| window.resets_at.is_none_or(|at| at > now))
}

/// Whether a window is long enough to save some of.
fn is_long(window: &UsageWindow) -> bool {
    window.window_minutes >= LONG_WINDOW || window.period == UsagePeriod::BillingCycle
}

/// How much of a long window would be used by now at an even pace, in
/// percent.
fn pace(now: Timestamp, window: &UsageWindow) -> Option<f64> {
    if window.window_minutes < LONG_WINDOW {
        return None;
    }
    let length = u64::from(window.window_minutes) * MINUTE;
    let left = window.resets_at?.0.saturating_sub(now.0).min(length);
    Some((length - left) as f64 * 100.0 / length as f64)
}

/// When a window's use is back at an even pace.
fn on_pace_at(window: &UsageWindow) -> Option<Timestamp> {
    let length = u64::from(window.window_minutes) * MINUTE;
    let left = (length as f64 * (100.0 - window.used_percent).max(0.0) / 100.0) as u64;
    Some(Timestamp(window.resets_at?.0.saturating_sub(left)))
}

/// Whether `step` takes an agent now, or keeps the one that's `there`.
fn state(now: Timestamp, rules: &RoutingSettings, step: &Step, there: bool) -> State {
    if let Some(reason) = &step.blocked {
        let reason = reason.clone();
        return State::Closed(Spent {
            why: RouteWhy::Blocked { reason },
            until: None,
        });
    }
    let windows: &[UsageWindow] = match &step.limits {
        Limits::Known(windows) => windows,
        _ => &[],
    };
    // The window that comes back last is the one to wait for.
    let last = |full: &dyn Fn(&UsageWindow) -> bool| {
        live(now, windows)
            .filter(|window| full(window))
            .max_by_key(|window| window.resets_at.map_or(u64::MAX, |at| at.0))
    };
    let cut = step.cut.as_ref().filter(|cut| cut.until > now);
    let full = last(&|window| window.used_percent >= USED_UP);
    if let Some(window) = full {
        return State::Closed(Spent {
            why: RouteWhy::UsedUp {
                limit: named(window),
            },
            until: window.resets_at,
        });
    }
    if let Some(cut) = cut {
        return State::Closed(Spent {
            why: RouteWhy::UsedUp {
                limit: cut.limit.clone(),
            },
            until: Some(cut.until),
        });
    }
    let keep = rules.keep_percent;
    let kept = last(&|window| {
        keep > 0 && is_long(window) && window.used_percent >= 100.0 - f64::from(keep)
    });
    if let Some(window) = kept {
        return State::Saved(Spent {
            why: RouteWhy::Kept {
                limit: named(window),
                percent: keep,
            },
            until: window.resets_at,
        });
    }
    let ahead = last(&|window| {
        step.spare && !there && pace(now, window).is_some_and(|due| window.used_percent >= due)
    });
    match ahead {
        Some(window) => State::Saved(Spent {
            why: RouteWhy::AheadOfPace {
                limit: named(window),
            },
            until: on_pace_at(window),
        }),
        None => State::Open,
    }
}

/// A window as a line about a move names it.
fn named(window: &UsageWindow) -> RouteLimit {
    RouteLimit {
        window_minutes: window.window_minutes,
        model: window.name.clone().or_else(|| window.scope.clone()),
        resets_at: window.resets_at,
    }
}

/// The limits an agent on `model` of `account`'s runs under, or on the
/// account's default model when it's none: the account's own, and those
/// that cover that model.
#[must_use]
pub fn limits_of(account: &Account, model: Option<&str>) -> Limits {
    if account.login == LoginKind::ModelServer {
        return Limits::None;
    }
    let Some(usage) = &account.usage else {
        return Limits::Unknown;
    };
    let words = model_words(account, model);
    let counts = |window: &&UsageWindow| covers(window, &words);
    Limits::Known(usage.windows.iter().filter(counts).cloned().collect())
}

/// Which of `account`'s limits a turn on `model` ran into, for a cut
/// nobody has a reading of yet: the fullest it runs under.
#[must_use]
pub fn limit_hit(account: &Account, model: Option<&str>) -> Option<UsageWindow> {
    match limits_of(account, model) {
        Limits::Known(windows) => windows
            .into_iter()
            .max_by(|a, b| a.used_percent.total_cmp(&b.used_percent)),
        _ => None,
    }
}

/// Whether `window` covers a model `words` name.
#[must_use]
pub fn covers_model(account: &Account, window: &UsageWindow, model: Option<&str>) -> bool {
    covers(window, &model_words(account, model))
}

fn covers(window: &UsageWindow, words: &[String]) -> bool {
    let Some(scope) = &window.scope else {
        return true;
    };
    if window.period == UsagePeriod::BillingCycle {
        // Cursor's Auto has a share of its own, and the models you name
        // share the other. What runs on demand is paid for apart.
        let auto = words.iter().any(|word| word == "auto" || word == "default");
        return match scope.as_str() {
            "auto" => auto,
            "api" => !auto,
            _ => false,
        };
    }
    let all_in = |name: &str| {
        let wanted = split(name);
        !wanted.is_empty() && wanted.iter().all(|word| words.contains(word))
    };
    all_in(scope) || window.name.as_deref().is_some_and(all_in)
}

/// The words of a model's ID and name, by which a limit names it.
fn model_words(account: &Account, model: Option<&str>) -> Vec<String> {
    let listed = choice_of(account, model);
    let mut words = split(model.unwrap_or_default());
    if let Some(choice) = listed {
        words.extend(split(&choice.id));
        words.extend(split(&choice.label));
    }
    words
}

fn split(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_ascii_lowercase)
        .collect()
}

/// The model `model` names in `account`'s list, or its default for none.
fn choice_of<'a>(account: &'a Account, model: Option<&str>) -> Option<&'a ModelChoice> {
    account.models.iter().find(|choice| match model {
        Some(model) => choice.id == model,
        None => choice.default,
    })
}

/// The step of `steps` an agent on `model` of `account` runs. A step
/// without a model is the account's default one, and so is an agent that
/// names none.
#[must_use]
pub fn step_of(steps: &[RouteStep], account: &Account, model: Option<&str>) -> Option<usize> {
    let resolved = |model: Option<&str>| {
        choice_of(account, model)
            .map(|choice| choice.id.clone())
            .or_else(|| model.map(str::to_owned))
    };
    let runs = resolved(model.filter(|model| !model.is_empty()));
    steps
        .iter()
        .position(|step| step.account == account.id && resolved(step.model.as_deref()) == runs)
}

#[cfg(test)]
#[path = "routing_tests.rs"]
mod tests;
