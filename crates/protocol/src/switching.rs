// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! A change to an agent that waits for its turn to end: another model, one
//! of another account's, another effort level, or a restart of its CLI.
//!
//! `maxd` keeps it on the agent, so it shows on every client and outlives
//! a restart. Once the turn ends `maxd` makes the change, and only then
//! sends the agent the messages that wait for it. Since
//! [`crate::message::QUEUED_SWITCH_SINCE`].

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::ids::AccountId;

/// What waits for an agent's turn to end, as
/// [`crate::model::Agent::queued_switch`] shows it. Each part is left out
/// when it doesn't change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct QueuedSwitch {
    /// The model it runs next, as a [`crate::model::ModelChoice::id`]. An
    /// empty one is the default of the account it moves to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// What the account's list called that model when you picked it. The
    /// same ID can name a newer model once the CLI is updated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_label: Option<String>,
    /// The account it moves to, when the model is another account's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<AccountId>,
    /// The effort level it runs at next.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    /// Whether you asked for its CLI to restart. A restart that the model
    /// needs, since the CLI that runs is too old to know it, isn't one.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub restart: bool,
    /// Whether [`SwitchAsk::Now`] would stop the turn that runs. A CLI that
    /// takes a new model partway through a turn goes on with it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stops_turn: bool,
    /// Where it is.
    pub stage: SwitchStage,
}

/// Where a [`QueuedSwitch`] is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "stage", rename_all = "snake_case")]
pub enum SwitchStage {
    /// It waits for the turn that runs to end.
    Turn,
    /// The turn ended. It needs a new CLI, and waits for what the agent
    /// left running, such as a sub-agent or a dev server, which would end
    /// with the old one.
    Work,
    /// The turn ended. It needs a new Codex app-server, and waits for the
    /// account's other agents on that one to finish their turns.
    Others,
    /// `maxd` is making the change.
    Applying,
    /// It didn't work. The agent's messages wait until you try again, pick
    /// something else or take the change back.
    Failed {
        /// Why, for showing you.
        reason: String,
    },
}

/// One change to queue.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "change", rename_all = "snake_case")]
pub enum SwitchChange {
    /// Another model, in place of one already queued.
    Model {
        /// A [`crate::model::ModelChoice::id`] from the agent's account, or
        /// from `account` when it's set. None keeps the model it runs,
        /// which takes back the one queued.
        #[serde(default)]
        model: Option<String>,
        /// Another account on the agent's device, such as one of another
        /// vendor. The agent moves to it with its conversation, as with
        /// [`crate::ClientMessage::SetModel`].
        #[serde(default, skip_serializing_if = "Option::is_none")]
        account: Option<AccountId>,
    },
    /// Another effort level, in place of one already queued.
    Effort {
        /// One of [`crate::model::ModelChoice::efforts`]. None keeps the
        /// level it runs at, which takes back the one queued.
        #[serde(default)]
        effort: Option<String>,
    },
    /// A restart of its CLI, on the same session.
    Restart {
        /// Whether it restarts. False takes a restart back.
        on: bool,
    },
}

/// What to do with an agent's queued switch.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "ask", rename_all = "snake_case")]
pub enum SwitchAsk {
    /// Adds a change to it, made once the turn ends, or at once when none
    /// runs.
    Queue {
        /// The change.
        change: SwitchChange,
    },
    /// Takes it back. The messages that waited for it go to the agent as it
    /// is.
    Cancel,
    /// Makes it now, or tries one that failed again. It stops the turn when
    /// [`QueuedSwitch::stops_turn`] says so, and ends what the agent left
    /// running when it needs a new CLI.
    Now {
        /// Whether the agent then goes on with the turn this stopped.
        go_on: bool,
    },
    /// Keeps the agent on what it runs now, whatever its priority list
    /// says, and takes back a move along the list that waits. Since
    /// [`crate::message::ROUTING_SINCE`].
    Stay,
    /// Has the agent go by its priority list again. Since
    /// [`crate::message::ROUTING_SINCE`].
    Follow {
        /// Whether it goes to the first step with room now, once its turn
        /// ends, rather than when the list would move it by itself.
        now: bool,
    },
}
