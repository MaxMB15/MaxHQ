// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

//! What `maxd` does about memory, from the device's mode, its pressure,
//! the agents' cap and what each agent uses. It never stops a running turn
//! and never stops a process on its own: it releases idle CLIs, restarts
//! big ones between turns and makes new turns wait.

use std::collections::HashSet;

use maxhq_protocol::ids::AgentId;
use maxhq_protocol::limits::{MemoryLimit, MemoryMode, Pressure, AUTO_RESTART_BYTES};

/// How long an agent is idle before low memory releases it, rather than
/// the time the settings give.
pub const SOONER_MS: u64 = 10 * 60 * 1000;

/// The device as one decision sees it.
#[derive(Clone, Copy, Debug)]
pub struct Device {
    /// The settings' mode.
    pub mode: MemoryMode,
    /// The agents' memory cap in bytes, if there is one.
    pub cap: Option<u64>,
    /// How short of memory the device is.
    pub pressure: Pressure,
    /// What all agents use together, in bytes.
    pub agents: u64,
}

/// One lead agent as a decision sees it.
#[derive(Clone, Debug)]
pub struct Agent {
    /// Which agent.
    pub agent: AgentId,
    /// What its whole tree uses, in bytes.
    pub memory: u64,
    /// What its CLI uses itself, in bytes.
    pub cli: u64,
    /// Its own memory limit.
    pub limit: MemoryLimit,
    /// Its Keep loaded switch.
    pub keep_loaded: bool,
    /// Whether its CLI runs and has nothing to do, so it may stop now.
    pub idle: bool,
    /// Since when it's been idle, in milliseconds since 1970, for one an
    /// open pane doesn't keep.
    pub idle_since: Option<u64>,
}

/// Why an agent's CLI stops.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    /// It was idle the shorter time low memory allows.
    Idle,
    /// It's bigger than its limit, or than [`AUTO_RESTART_BYTES`].
    Big,
}

/// What one look decided.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Decision {
    /// The idle CLIs to stop, which their next message starts again.
    pub release: Vec<(AgentId, Why)>,
    /// Whether test leases idle for [`SOONER_MS`] close too.
    pub close_leases: bool,
    /// Whether every new turn waits in line.
    pub line: bool,
    /// The agents whose new turns wait, past their own limit, whether or
    /// not the line is on.
    pub hold: HashSet<AgentId>,
    /// About how much has to free up before the line moves, in bytes, when
    /// it can be told.
    pub frees: Option<u64>,
}

/// Decides what to do now. `now_ms` is the wall clock in milliseconds.
pub fn decide(device: &Device, agents: &[Agent], now_ms: u64) -> Decision {
    let over = device
        .cap
        .and_then(|cap| device.agents.checked_sub(cap))
        .filter(|over| *over > 0);
    let steps = match (device.mode, device.pressure) {
        _ if over.is_some() => 3,
        (MemoryMode::Off, _) | (_, Pressure::Normal) => 0,
        (MemoryMode::Gentle, Pressure::Warning) => 2,
        (MemoryMode::Gentle, Pressure::Critical) | (MemoryMode::Firm, _) => 3,
    };
    let mut decision = Decision {
        close_leases: steps >= 1,
        line: steps >= 3,
        frees: over,
        ..Decision::default()
    };
    // An agent past a limit of its own restarts and waits, whatever the
    // device's state.
    for agent in agents {
        let Some(limit) = agent.limit.bytes() else {
            continue;
        };
        if agent.memory <= limit {
            continue;
        }
        decision.hold.insert(agent.agent);
        if agent.idle && !agent.keep_loaded {
            decision.release.push((agent.agent, Why::Big));
        }
    }
    if steps >= 2 {
        for agent in agents {
            let big = agent.limit == MemoryLimit::Auto && agent.cli > AUTO_RESTART_BYTES;
            if big && agent.idle && !agent.keep_loaded {
                decision.release.push((agent.agent, Why::Big));
            }
        }
    }
    if steps >= 1 {
        release_sooner(&mut decision, agents, over, now_ms);
    }
    decision
}

/// Picks the agents idle for [`SOONER_MS`], longest idle first: enough to
/// get back under the cap, else one a look until the pressure clears.
fn release_sooner(decision: &mut Decision, agents: &[Agent], over: Option<u64>, now_ms: u64) {
    let mut idle: Vec<&Agent> = agents
        .iter()
        .filter(|agent| agent.idle && !agent.keep_loaded)
        .filter(|agent| {
            agent
                .idle_since
                .is_some_and(|since| since.saturating_add(SOONER_MS) <= now_ms)
        })
        .collect();
    idle.sort_by_key(|agent| agent.idle_since);
    let mut freed: u64 = decision
        .release
        .iter()
        .filter_map(|(id, _)| agents.iter().find(|agent| agent.agent == *id))
        .map(|agent| agent.memory)
        .sum();
    for agent in idle {
        let enough = match over {
            Some(over) => freed >= over,
            None => decision.release.iter().any(|(_, why)| *why == Why::Idle),
        };
        if enough {
            break;
        }
        if decision.release.iter().any(|(id, _)| *id == agent.agent) {
            continue;
        }
        decision.release.push((agent.agent, Why::Idle));
        freed = freed.saturating_add(agent.memory);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GIB: u64 = 1 << 30;
    const NOW: u64 = 100 * 60 * 1000;
    const MINUTE: u64 = 60 * 1000;

    fn id(n: u8) -> AgentId {
        AgentId::derive(&format!("agent-{n}"))
    }

    /// An idle agent of `memory` GiB, idle for `minutes`.
    fn idle(n: u8, memory: u64, minutes: u64) -> Agent {
        Agent {
            agent: id(n),
            memory: memory * GIB,
            cli: GIB / 2,
            limit: MemoryLimit::Auto,
            keep_loaded: false,
            idle: true,
            idle_since: Some(NOW - minutes * MINUTE),
        }
    }

    fn busy(n: u8, memory: u64) -> Agent {
        Agent {
            idle: false,
            idle_since: None,
            ..idle(n, memory, 0)
        }
    }

    fn device(mode: MemoryMode, pressure: Pressure) -> Device {
        Device {
            mode,
            cap: None,
            pressure,
            agents: 0,
        }
    }

    fn released(decision: &Decision) -> Vec<(AgentId, Why)> {
        decision.release.clone()
    }

    #[test]
    fn each_mode_takes_the_steps_its_pressure_calls_for() {
        use MemoryMode::{Firm, Gentle, Off};
        use Pressure::{Critical, Normal, Warning};
        // (mode, pressure, releases sooner, line)
        let table = [
            (Off, Normal, false, false),
            (Off, Warning, false, false),
            (Off, Critical, false, false),
            (Gentle, Normal, false, false),
            (Gentle, Warning, true, false),
            (Gentle, Critical, true, true),
            (Firm, Normal, false, false),
            (Firm, Warning, true, true),
            (Firm, Critical, true, true),
        ];
        let agents = [idle(1, 1, 30)];
        for (mode, pressure, sooner, line) in table {
            let decision = decide(&device(mode, pressure), &agents, NOW);
            assert_eq!(
                !decision.release.is_empty(),
                sooner,
                "{mode:?} at {pressure:?} releases"
            );
            assert_eq!(decision.close_leases, sooner, "{mode:?} at {pressure:?}");
            assert_eq!(decision.line, line, "{mode:?} at {pressure:?} lines up");
        }
    }

    #[test]
    fn a_big_cli_restarts_once_its_turn_ends_from_a_warning_on() {
        let mut big = idle(1, 2, 0);
        big.cli = 2 * GIB;
        let mut turning = busy(2, 2);
        turning.cli = 2 * GIB;
        let agents = [big, turning, idle(3, 1, 0)];
        let gentle = decide(&device(MemoryMode::Gentle, Pressure::Warning), &agents, NOW);
        assert_eq!(
            released(&gentle),
            [(id(1), Why::Big)],
            "never a running turn"
        );
        let normal = decide(&device(MemoryMode::Gentle, Pressure::Normal), &agents, NOW);
        assert!(normal.release.is_empty());
        let off = decide(&device(MemoryMode::Off, Pressure::Critical), &agents, NOW);
        assert!(off.release.is_empty());
    }

    #[test]
    fn idle_agents_go_longest_idle_first_one_a_look() {
        let agents = [idle(1, 1, 12), idle(2, 1, 40), idle(3, 1, 5), busy(4, 1)];
        let decision = decide(&device(MemoryMode::Gentle, Pressure::Warning), &agents, NOW);
        assert_eq!(released(&decision), [(id(2), Why::Idle)]);
    }

    #[test]
    fn past_the_cap_enough_go_to_get_under_it_whatever_the_mode() {
        let agents = [idle(1, 2, 12), idle(2, 3, 40), idle(3, 4, 20), busy(4, 6)];
        let device = Device {
            mode: MemoryMode::Off,
            cap: Some(12 * GIB),
            pressure: Pressure::Normal,
            agents: 15 * GIB,
        };
        let decision = decide(&device, &agents, NOW);
        // 3 GiB over: the one idle longest frees enough.
        assert_eq!(released(&decision), [(id(2), Why::Idle)]);
        assert!(decision.line);
        assert_eq!(decision.frees, Some(3 * GIB));
        let further = Device {
            agents: 17 * GIB,
            ..device
        };
        let decision = decide(&further, &agents, NOW);
        assert_eq!(
            released(&decision),
            [(id(2), Why::Idle), (id(3), Why::Idle)]
        );
        let under = Device {
            agents: 12 * GIB,
            ..device
        };
        assert_eq!(decide(&under, &agents, NOW), Decision::default());
    }

    #[test]
    fn an_agent_past_its_own_limit_restarts_and_waits_in_any_mode() {
        let mut own = idle(1, 3, 0);
        own.limit = MemoryLimit::Gib { gib: 2 };
        let mut running = busy(2, 3);
        running.limit = MemoryLimit::Gib { gib: 2 };
        let mut under = idle(3, 1, 0);
        under.limit = MemoryLimit::Gib { gib: 2 };
        let agents = [own, running, under];
        let decision = decide(&device(MemoryMode::Off, Pressure::Normal), &agents, NOW);
        assert_eq!(released(&decision), [(id(1), Why::Big)]);
        assert_eq!(decision.hold, HashSet::from([id(1), id(2)]));
        assert!(!decision.line);
    }

    #[test]
    fn keep_loaded_skips_release_and_restart_but_not_the_wait() {
        let mut kept = idle(1, 3, 60);
        kept.keep_loaded = true;
        kept.cli = 2 * GIB;
        kept.limit = MemoryLimit::Gib { gib: 2 };
        let agents = [kept];
        let decision = decide(&device(MemoryMode::Firm, Pressure::Critical), &agents, NOW);
        assert!(decision.release.is_empty());
        assert_eq!(decision.hold, HashSet::from([id(1)]));
    }

    #[test]
    fn no_limit_never_restarts_for_size() {
        let mut free = idle(1, 9, 0);
        free.cli = 4 * GIB;
        free.limit = MemoryLimit::NoLimit;
        let decision = decide(&device(MemoryMode::Firm, Pressure::Critical), &[free], NOW);
        assert!(decision.release.is_empty());
        assert!(decision.hold.is_empty());
    }

    #[test]
    fn a_restarted_agent_is_not_released_twice() {
        let mut big = idle(1, 2, 30);
        big.cli = 2 * GIB;
        let agents = [big, idle(2, 1, 20)];
        let decision = decide(
            &device(MemoryMode::Gentle, Pressure::Critical),
            &agents,
            NOW,
        );
        assert_eq!(released(&decision), [(id(1), Why::Big), (id(2), Why::Idle)]);
    }
}
