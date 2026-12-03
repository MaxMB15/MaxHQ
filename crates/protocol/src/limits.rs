// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What agents use of their device's memory and CPU, and what `maxd` does
//! when memory runs short, since [`crate::message::AGENT_LIMITS_SINCE`].
//! Each agent's usage rides on [`crate::model::Agent::usage`] and the
//! device's memory state on [`crate::model::Device::limits`]. The device's
//! choices are [`AgentLimits`] in its settings, and each agent's are in its
//! [`crate::model::Inbox`]. Running turns are never stopped, and no process
//! is stopped without you.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::time::Timestamp;

/// How `maxd` answers when its device runs short of memory.
#[derive(
    Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum MemoryMode {
    /// Leaves memory to the system. Idle agents still stop after the idle
    /// time the settings give.
    Off,
    /// When the system warns, releases idle agents sooner and restarts big
    /// CLIs between turns. At a critical level new turns also wait in line.
    #[default]
    Gentle,
    /// Starts at the first warning and also makes new turns wait in a fair
    /// line until memory frees up.
    Firm,
}

/// The device's choices for agent memory and CPU, kept in
/// [`crate::model::DeviceSettings::agent_limits`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentLimits {
    /// How `maxd` answers low memory.
    #[serde(default)]
    pub memory_mode: MemoryMode,
    /// The most memory all agents together may use, in GiB, or none for
    /// no cap. Past it `maxd` acts as at a critical warning, whatever the
    /// mode. On Linux it's also the agents' cgroup `memory.high`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_cap_gib: Option<u16>,
    /// How many CPU cores all agents together may use, or none for no cap.
    /// Only Linux applies it, through the agents' cgroup `cpu.max`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cores: Option<u16>,
}

impl AgentLimits {
    /// Whether every choice is the default, which the settings leave out.
    #[must_use]
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// The memory cap in bytes, if there is one.
    #[must_use]
    pub fn memory_cap(&self) -> Option<u64> {
        self.memory_cap_gib
            .filter(|gib| *gib > 0)
            .map(|gib| u64::from(gib) << 30)
    }
}

/// The memory caps the settings offer, in GiB.
pub const MEMORY_CAPS_GIB: [u16; 4] = [8, 12, 16, 24];

/// The most memory one agent may use before `maxd` restarts its CLI
/// between turns and makes its new turns wait.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MemoryLimit {
    /// `maxd` picks: a CLI past [`AUTO_RESTART_BYTES`] restarts between
    /// turns while memory is short.
    #[default]
    Auto,
    /// A limit of its own, in GiB, which counts whether or not memory is
    /// short.
    Gib {
        /// How many GiB.
        gib: u16,
    },
    /// No limit. Its CLI never restarts for its size.
    NoLimit,
}

impl MemoryLimit {
    /// Whether it's [`MemoryLimit::Auto`], which the inbox leaves out.
    #[must_use]
    pub fn is_auto(&self) -> bool {
        *self == Self::Auto
    }

    /// The limit in bytes, for one set in GiB.
    #[must_use]
    pub fn bytes(&self) -> Option<u64> {
        match self {
            Self::Gib { gib } if *gib > 0 => Some(u64::from(*gib) << 30),
            _ => None,
        }
    }
}

/// The per-agent memory limits the settings offer, in GiB.
pub const MEMORY_LIMITS_GIB: [u16; 3] = [2, 4, 8];

/// A CLI bigger than this restarts once its turn ends while memory is
/// short, unless its agent has a limit of its own: 1.5 GiB.
pub const AUTO_RESTART_BYTES: u64 = 3 << 29;

/// How short of memory a device is, as its system says.
#[derive(
    Clone,
    Copy,
    Debug,
    Default,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Hash,
    Serialize,
    Deserialize,
    Type,
    JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub enum Pressure {
    /// Enough memory.
    #[default]
    Normal,
    /// The system warns that memory runs short.
    Warning,
    /// Memory is critically short.
    Critical,
}

/// One process in an agent's tree, among those that use the most.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct UsageProcess {
    /// Its command name, such as `vitest` or `node`.
    pub name: String,
    /// Its process ID.
    pub pid: u32,
    /// When it started, in its device's own units, as
    /// [`crate::processes::AgentProcess::start`] gives it. With `pid` it
    /// names the process to [`crate::ClientMessage::StopProcess`].
    #[specta(type = specta_typescript::Number)]
    pub start: u64,
    /// Its CPU, in percent of one core.
    pub cpu: f32,
    /// Its memory, in bytes.
    #[specta(type = specta_typescript::Number)]
    pub memory: u64,
    /// Whether it runs after its agent's turn ended, as a server a command
    /// left behind does.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub after_turn: bool,
    /// Whether it's the agent's CLI itself, which stops with its agent
    /// rather than on its own.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cli: bool,
}

// The CPU reading is never NaN: `maxd` sends 0 for one it couldn't read.
impl Eq for UsageProcess {}

/// Where a waiting turn is in the line for memory.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct MemoryWait {
    /// Its place in the line, 1 for next.
    pub place: u32,
    /// About how much memory has to free up before the line moves, in
    /// bytes, when `maxd` can tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(type = Option<specta_typescript::Number>)]
    pub frees: Option<u64>,
}

/// What made an agent a runaway.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, Type, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum RunawayKind {
    /// Its tree uses more than a quarter of the device's memory while
    /// memory is short.
    Memory,
    /// It used more than 4 cores for 5 minutes.
    Cpu,
    /// A process it started runs after its turn ended, above half a core
    /// for 5 minutes.
    Leftover,
}

/// A process that runs away with memory or CPU, which you may stop or let
/// run.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct Runaway {
    /// What it does.
    pub kind: RunawayKind,
    /// The process, the agent tree's biggest for a memory runaway.
    pub process: UsageProcess,
    /// Since when: the turn's end for a leftover, and when the use began
    /// otherwise.
    pub since: Timestamp,
    /// Its average CPU since then, in percent of one core.
    pub cpu: f32,
    /// Whether someone cleared it from the bell, on any device, through
    /// [`crate::ClientMessage::ClearRunaway`]. The agent's card still shows
    /// it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cleared: bool,
}

impl Eq for Runaway {}

/// What an agent uses of its device, sent on
/// [`crate::model::Agent::usage`] at most every 5 seconds and only once it
/// moved past a small step.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, Type, JsonSchema)]
pub struct AgentUsage {
    /// The memory its whole tree uses, in bytes: what macOS calls the
    /// footprint, else what's resident.
    #[specta(type = specta_typescript::Number)]
    pub memory: u64,
    /// The part of that its CLI uses itself. The rest is the tools it
    /// started.
    #[specta(type = specta_typescript::Number)]
    pub cli: u64,
    /// Its tree's CPU, in percent of one core.
    pub cpu: f32,
    /// Whether its memory keeps growing.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub growing: bool,
    /// Whether its CPU stayed past one core for a minute.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub cpu_busy: bool,
    /// The processes that use the most, biggest first.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub top: Vec<UsageProcess>,
    /// Set while its next turn waits in line for memory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<MemoryWait>,
    /// What runs away, which a card and the bell show.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runaways: Vec<Runaway>,
}

impl Eq for AgentUsage {}

/// The device's memory as `maxd` sees it, on
/// [`crate::model::Device::limits`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, Type, JsonSchema)]
pub struct DeviceLimits {
    /// How short of memory the device is.
    pub pressure: Pressure,
    /// The device's memory, in bytes.
    #[specta(type = specta_typescript::Number)]
    pub total: u64,
    /// What `maxd` and its holders use themselves, not the agents under
    /// them, in bytes.
    #[specta(type = specta_typescript::Number)]
    pub maxd: u64,
    /// What all agents use together, in bytes.
    #[specta(type = specta_typescript::Number)]
    pub agents: u64,
    /// How many turns wait in line for memory.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub waiting: u32,
    /// Why the caps can't apply here, such as a service without cgroup
    /// delegation. Unset when they apply or none is set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caps_unavailable: Option<String>,
    /// How many CPU cores the device has, so the cores cap stops there. 0
    /// from a `maxd` before [`crate::message::CLEAR_RUNAWAY_SINCE`].
    #[serde(default, skip_serializing_if = "is_zero")]
    pub cores: u32,
}

#[allow(clippy::trivially_copy_pass_by_ref)] // serde passes a reference
fn is_zero(value: &u32) -> bool {
    *value == 0
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn defaults_stay_off_the_wire() {
        assert!(AgentLimits::default().is_default());
        assert_eq!(AgentLimits::default().memory_mode, MemoryMode::Gentle);
        assert_eq!(
            serde_json::to_value(AgentLimits::default()).unwrap(),
            json!({"memory_mode": "gentle"})
        );
        assert_eq!(
            serde_json::from_value::<AgentLimits>(json!({})).unwrap(),
            AgentLimits::default()
        );
        let usage = AgentUsage {
            memory: 1,
            cli: 1,
            cpu: 0.0,
            ..AgentUsage::default()
        };
        assert_eq!(
            serde_json::to_value(&usage).unwrap(),
            json!({"memory": 1, "cli": 1, "cpu": 0.0})
        );
    }

    #[test]
    fn limits_read_back() {
        for (limit, wire) in [
            (MemoryLimit::Auto, json!({"kind": "auto"})),
            (
                MemoryLimit::Gib { gib: 4 },
                json!({"kind": "gib", "gib": 4}),
            ),
            (MemoryLimit::NoLimit, json!({"kind": "no_limit"})),
        ] {
            assert_eq!(serde_json::to_value(limit).unwrap(), wire);
            assert_eq!(serde_json::from_value::<MemoryLimit>(wire).unwrap(), limit);
        }
        assert_eq!(MemoryLimit::Gib { gib: 2 }.bytes(), Some(2 << 30));
        assert_eq!(MemoryLimit::Auto.bytes(), None);
        let limits = AgentLimits {
            memory_cap_gib: Some(16),
            ..AgentLimits::default()
        };
        assert_eq!(limits.memory_cap(), Some(16 << 30));
        assert_eq!(AUTO_RESTART_BYTES, 1_610_612_736);
    }

    #[test]
    fn pressure_orders_by_how_short_memory_is() {
        assert!(Pressure::Normal < Pressure::Warning);
        assert!(Pressure::Warning < Pressure::Critical);
    }
}
