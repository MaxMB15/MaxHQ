// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! Priority lists: the accounts, models and effort levels an agent runs on,
//! first choice first. When a step's usage limit is reached the agent goes
//! on with the next one, and it goes back once a higher step has room again.
//!
//! Lists are off until you turn them on for a device. It then keeps a list,
//! a project on it can have its own, and so can an agent. The nearest one
//! counts, and an empty one means no list. New agents start on the first
//! step with room. `maxd` moves one that runs between its turns, with
//! [`crate::model::Agent::queued_switch`]. Since
//! [`crate::message::ROUTING_SINCE`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ids::AccountId;
use crate::model::Vendor;
use crate::time::Timestamp;

/// The most steps a list keeps.
pub const MAX_STEPS: usize = 12;

/// The most [`RoutingSettings::keep_percent`] takes.
pub const MAX_KEEP_PERCENT: u8 = 50;

/// The most [`RoutingSettings::room_percent`] takes.
pub const MAX_ROOM_PERCENT: u8 = 90;

/// The most [`RoutingSettings::stay_minutes`] takes, a day.
pub const MAX_STAY_MINUTES: u16 = 24 * 60;

/// The most [`RoutingSettings::moves_a_day`] takes.
pub const MAX_MOVES_A_DAY: u8 = 48;

/// One step of a priority list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteStep {
    /// The account to run under, on the list's device.
    pub account: AccountId,
    /// A [`crate::model::ModelChoice::id`] of that account's, or none for
    /// its default model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// The effort level to run at, or none for the device's default for the
    /// account's vendor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Whether agents go here only for what would go unused: while less of
    /// each limit of a day or longer is used than of its time is gone. One
    /// that's here stays until the limit is reached.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub spare: bool,
    /// Whether you put it here knowing that it costs money by use, as a
    /// cloud service's model does. No agent goes to such a step without it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub by_use: bool,
}

/// A device's priority list, and the rules every list on it goes by.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(default)]
pub struct RoutingSettings {
    /// Whether the device's agents go by priority lists at all. Off, which
    /// is the default, leaves every agent on what it runs.
    pub on: bool,
    /// The steps, first choice first, or empty for none.
    pub steps: Vec<RouteStep>,
    /// How much of each limit of a day or longer to leave unused, in
    /// percent. A step at its share counts as used up while another has
    /// more. 0 uses all of it.
    pub keep_percent: u8,
    /// How long an agent stays on a step before it goes back to a higher
    /// one, in minutes.
    pub stay_minutes: u16,
    /// How much room a higher step needs before an agent goes back to it,
    /// in percent of each of its limits. A long conversation needs more.
    pub room_percent: u8,
    /// The most moves in 24 hours an agent makes that it doesn't have to.
    /// One at its limit always moves.
    pub moves_a_day: u8,
    /// Whether you get a notification when an agent moves.
    pub notify: bool,
}

impl Default for RoutingSettings {
    fn default() -> Self {
        Self {
            on: false,
            steps: Vec::new(),
            keep_percent: 0,
            stay_minutes: 30,
            room_percent: 20,
            moves_a_day: 6,
            notify: false,
        }
    }
}

impl RoutingSettings {
    /// Whether these are the defaults, which go unsaid.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The settings with each value brought into its range.
    #[must_use]
    pub fn in_range(mut self) -> Self {
        self.steps = checked_steps(self.steps);
        self.keep_percent = self.keep_percent.min(MAX_KEEP_PERCENT);
        self.stay_minutes = self.stay_minutes.min(MAX_STAY_MINUTES);
        self.room_percent = self.room_percent.min(MAX_ROOM_PERCENT);
        self.moves_a_day = self.moves_a_day.min(MAX_MOVES_A_DAY);
        self
    }
}

/// `steps` as a list keeps them: each once, and [`MAX_STEPS`] at most.
#[must_use]
pub fn checked_steps(steps: Vec<RouteStep>) -> Vec<RouteStep> {
    let mut kept: Vec<RouteStep> = Vec::with_capacity(steps.len().min(MAX_STEPS));
    for step in steps {
        let same = |one: &RouteStep| one.account == step.account && one.model == step.model;
        if kept.len() < MAX_STEPS && !kept.iter().any(same) {
            kept.push(step);
        }
    }
    kept
}

/// Whose priority list an agent goes by.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RouteSource {
    /// Its own.
    Agent,
    /// Its project's on its device.
    Project,
    /// Its device's.
    Device,
}

/// Where an agent stands on its priority list. Unset on
/// [`crate::model::Agent::route`] for one without a list.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentRoute {
    /// Whose list it is.
    pub source: RouteSource,
    /// The steps of that list.
    pub steps: Vec<RouteStep>,
    /// The step the agent runs, counted from 0, or none when what it runs
    /// isn't on the list. It then stays where it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<u8>,
    /// Whether it stays on what it runs, since you picked that yourself or
    /// asked for it. [`crate::switching::SwitchAsk::Follow`] ends that.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub stays: bool,
    /// The move it makes with its next message, as things stand.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<RouteNext>,
    /// Why it isn't on a higher step, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub held: Option<RouteHeld>,
}

/// The move an agent makes next.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteNext {
    /// The step it goes to, counted from 0.
    pub step: u8,
    /// Why.
    pub why: RouteWhy,
}

/// Why an agent isn't on the step it would rather be on: a higher one, or
/// the next when its own is used up.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteHeld {
    /// That step, counted from 0.
    pub step: u8,
    /// What keeps it from going there.
    pub by: RouteHold,
}

/// What keeps an agent from going to the step it would rather be on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "hold", rename_all = "snake_case")]
pub enum RouteHold {
    /// The step's limit is used up, or at the share you keep of it.
    UsedUp {
        /// When it has room again, if that's known.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        until: Option<Timestamp>,
    },
    /// It has some room, but less than going back there is worth.
    LittleRoom {
        /// How much of its limits it needs free, in percent.
        needs: u8,
    },
    /// The agent moved a short while ago.
    TooSoon {
        /// When it may move again.
        until: Timestamp,
    },
    /// The agent moved as often in a day as it may.
    TooOften {
        /// When it may move again.
        until: Timestamp,
    },
    /// The agent works, waits on you, or left something running.
    Busy,
    /// The step's usage isn't known.
    Unknown,
    /// The agent never ran there. New agents go there, and this one only
    /// when you ask, since its conversation would have to move.
    NewOnly,
    /// The agent can't run there.
    Blocked {
        /// Why, for showing you.
        reason: String,
    },
}

/// One of an account's limits, as a line about a move names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteLimit {
    /// Its length in minutes, such as 300 for the 5-hour window. 0 for one
    /// that follows the billing cycle, and for one nobody named.
    pub window_minutes: u32,
    /// The model it covers, as the vendor names it, or none for the whole
    /// account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// When it resets, if that's known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<Timestamp>,
}

/// Why an agent moves to another step.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "why", rename_all = "snake_case")]
pub enum RouteWhy {
    /// The step it was on reached a usage limit.
    UsedUp {
        /// The limit that has nothing left.
        limit: RouteLimit,
    },
    /// The step it was on reached the share you keep,
    /// [`RoutingSettings::keep_percent`].
    Kept {
        /// The limit you keep some of.
        limit: RouteLimit,
        /// The share you keep, in percent.
        percent: u8,
    },
    /// The step it was to start on is only for what would go unused, and is
    /// used faster than its time goes by.
    AheadOfPace {
        /// The limit.
        limit: RouteLimit,
    },
    /// The agent can't run on the step it was to start on.
    Blocked {
        /// Why, for showing you.
        reason: String,
    },
    /// The higher step has room again.
    RoomAgain,
    /// You asked for it.
    Asked,
}

/// What an agent ran, or runs next, in a line about a move.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteEnd {
    /// The account.
    pub account: AccountId,
    /// Its vendor, which outlives the account.
    pub vendor: Vendor,
    /// Whether it's a local model, shown as Local and never as Claude.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub local: bool,
    /// Whether it costs money by use, as a cloud service's model does.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub by_use: bool,
    /// The model, as the account's list called it, if it had one set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

/// A move an agent made along its priority list, as
/// [`crate::timeline::ItemBody::Routed`] shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct RouteMove {
    /// What it ran.
    pub from: RouteEnd,
    /// What it runs now.
    pub to: RouteEnd,
    /// Why it moved.
    pub reason: RouteWhy,
    /// Whether a new agent started there in place of the step it was to
    /// start on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[specta(optional)]
    pub at_start: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(name: &str, model: Option<&str>) -> RouteStep {
        RouteStep {
            account: AccountId::derive(name),
            model: model.map(str::to_owned),
            effort: None,
            spare: false,
            by_use: false,
        }
    }

    #[test]
    fn a_list_keeps_each_step_once() {
        let steps = vec![
            step("a", None),
            step("a", Some("opus")),
            step("a", None),
            step("b", None),
        ];
        assert_eq!(
            checked_steps(steps),
            [step("a", None), step("a", Some("opus")), step("b", None)]
        );
        let many = (0..20).map(|n| step(&n.to_string(), None)).collect();
        assert_eq!(checked_steps(many).len(), MAX_STEPS);
    }

    #[test]
    fn settings_out_of_range_come_into_it() {
        let settings = RoutingSettings {
            keep_percent: 200,
            room_percent: 100,
            stay_minutes: u16::MAX,
            moves_a_day: u8::MAX,
            ..RoutingSettings::default()
        }
        .in_range();
        assert_eq!(settings.keep_percent, MAX_KEEP_PERCENT);
        assert_eq!(settings.room_percent, MAX_ROOM_PERCENT);
        assert_eq!(settings.stay_minutes, MAX_STAY_MINUTES);
        assert_eq!(settings.moves_a_day, MAX_MOVES_A_DAY);
    }

    #[test]
    fn settings_from_an_older_app_read_as_the_defaults() {
        let read: RoutingSettings = serde_json::from_str("{}").unwrap();
        assert!(read.is_default());
        assert!(read.steps.is_empty());
    }
}
