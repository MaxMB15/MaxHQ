// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents whose message box the phone shows now, and those whose box is
// sending a message. A reply offers Quote only where a box takes the quote,
// so a quote never waits unseen for a box the phone doesn't show, such as
// the dispatcher's. An agent's screen keeps its box while a send is on its
// way, as a send that waits for its files could otherwise end after the box
// went, and a box that came back wouldn't know it had been sent.

import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId } from "@maxhq/shared/bindings";

type Counts = { readonly counts: ReadonlyMap<AgentId, number> };

const counted = () => createStore<Counts>(() => ({ counts: new Map() }));

/** How many boxes each agent has open. Exported for tests. */
export const openBoxes = counted();

/** How many sends each agent's box has on their way. Exported for tests. */
export const sendingBoxes = counted();

const count = (store: StoreApi<Counts>, agent: AgentId, by: number) =>
	store.setState(({ counts }) => {
		const next = new Map(counts);
		const now = (next.get(agent) ?? 0) + by;
		if (now > 0) next.set(agent, now);
		else next.delete(agent);
		return { counts: next };
	});

/** Counts one for the agent. Returns what takes it off again, once. */
const hold = (store: StoreApi<Counts>, agent: AgentId): (() => void) => {
	count(store, agent, 1);
	let done = false;
	return () => {
		if (done) return;
		done = true;
		count(store, agent, -1);
	};
};

/** Marks an agent's box as shown. Returns what marks it shut again. */
export const openBox = (agent: AgentId): (() => void) => hold(openBoxes, agent);

/** Whether the phone shows a box for the agent now. */
export const boxShown = (agent: AgentId): boolean => openBoxes.getState().counts.has(agent);

/** Whether the phone shows a box for the agent, as it changes. */
export const useBoxShown = (agent: AgentId): boolean =>
	useStore(openBoxes, ({ counts }) => counts.has(agent));

/** Marks a send from an agent's box as on its way. Returns what marks it done. */
export const sendFromBox = (agent: AgentId): (() => void) => hold(sendingBoxes, agent);

/** Whether a send from the agent's box is on its way now. */
export const boxSending = (agent: AgentId): boolean => sendingBoxes.getState().counts.has(agent);

/** Whether a send from the agent's box is on its way, as it changes. */
export const useBoxSending = (agent: AgentId): boolean =>
	useStore(sendingBoxes, ({ counts }) => counts.has(agent));
