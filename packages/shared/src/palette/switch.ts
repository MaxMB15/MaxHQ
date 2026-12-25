// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Going round the agents you opened last while you hold a key, as an editor
// goes round its files: the first press picks the one you were on before,
// each next one goes further back, and letting go opens it. The newest is
// the agent you're on, when you're on one.

import type { AgentId } from "../bindings";

/** The agents to go round, newest first, and the one picked. */
export type Switch = {
	readonly agents: readonly AgentId[];
	readonly at: number;
};

/** One further back, or with -1 one closer, going round. */
export const stepSwitch = ({ agents, at }: Switch, step: 1 | -1): Switch => ({
	agents,
	at: (at + step + agents.length) % agents.length,
});

/**
 * The first press: `recent` with the agent you're on first, and the one
 * before it picked, or with -1 the oldest. Null when there's none to go to.
 */
export const startSwitch = (
	recent: readonly AgentId[],
	current: AgentId | null,
	step: 1 | -1
): Switch | null => {
	const others = recent.filter((id) => id !== current);
	if (others.length === 0) return null;
	if (current === null) return { agents: others, at: step === 1 ? 0 : others.length - 1 };
	return stepSwitch({ agents: [current, ...others], at: 0 }, step);
};
