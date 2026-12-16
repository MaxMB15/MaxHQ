// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Asking a part of an agent's view to do something from outside it, such
// as its list to scroll to a card or its header to rename the agent. A part
// that isn't mounted yet takes the ask when it mounts, if that's soon.

import type { AgentId } from "@maxhq/shared/bindings";

/** How long an ask waits for the part to mount. */
export const ASK_MS = 5_000;

/** The asks of one kind, the latest for each agent. */
export type Asks<T> = {
	/** Asks, and tells whoever listens for the agent. */
	readonly ask: (agent: AgentId, what: T) => void;
	/** Takes the agent's ask, unless there's none or it's gone stale. */
	readonly take: (agent: AgentId) => { readonly what: T; readonly at: number } | null;
	/** Hears each ask for the agent. Returns the undo. */
	readonly watch: (agent: AgentId, listener: () => void) => () => void;
	/** Forgets every ask, for tests. */
	readonly clear: () => void;
};

/** A place to ask one kind of thing. */
export const createAsks = <T>(): Asks<T> => {
	const asks = new Map<AgentId, { readonly what: T; readonly at: number }>();
	const listeners = new Map<AgentId, Set<() => void>>();
	return {
		ask: (agent, what) => {
			asks.set(agent, { what, at: Date.now() });
			for (const listener of [...(listeners.get(agent) ?? [])]) listener();
		},
		take: (agent) => {
			const ask = asks.get(agent);
			asks.delete(agent);
			return ask && Date.now() - ask.at <= ASK_MS ? ask : null;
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
		clear: () => {
			asks.clear();
			listeners.clear();
		},
	};
};
