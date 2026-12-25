// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Who listens for something that happens to an agent, by agent, such as a
// composer for what's on its way to it.

import type { AgentId } from "../bindings";

/** The listeners for each agent. */
export type AgentListeners = {
	/** Calls whoever listens for the agent now. */
	readonly tell: (agent: AgentId) => void;
	/** Calls `listener` each time the agent is told. Returns the undo. */
	readonly watch: (agent: AgentId, listener: () => void) => () => void;
	/** Forgets every listener, for tests. */
	readonly clear: () => void;
};

/** No one listening yet. */
export const agentListeners = (): AgentListeners => {
	const listeners = new Map<AgentId, Set<() => void>>();
	return {
		// A copy, since a listener can stop listening as it's called.
		tell: (agent) => {
			for (const listener of [...(listeners.get(agent) ?? [])]) listener();
		},
		watch: (agent, listener) => {
			const set = listeners.get(agent) ?? new Set();
			set.add(listener);
			listeners.set(agent, set);
			return () => {
				set.delete(listener);
				if (set.size === 0 && listeners.get(agent) === set) listeners.delete(agent);
			};
		},
		clear: () => listeners.clear(),
	};
};
