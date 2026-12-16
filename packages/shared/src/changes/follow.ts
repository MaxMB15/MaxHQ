// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When an open Changes view reads again: once the agent's turn ends, and
// when a file change lands in its timeline. Commands can change files too,
// but nothing says which did, so those show once the turn ends.

import { turnOf } from "../composer/send";
import type { Activity, AgentId, ItemId } from "../bindings";
import type { TimelineState } from "../timeline/apply";
import type { TimelineStore } from "../timeline/store";
import type { ViewStore } from "../view/store";

// How many of the newest items to look through. A turn can run a few edits
// at once, and the ones before have landed.
const NEWEST = 40;

/** Whether the agent was in a turn and isn't anymore. */
export const turnEnded = (before: Activity, after: Activity): boolean => {
	const working = (activity: Activity) => {
		const turn = turnOf(activity);
		return turn === "busy" || turn === "prompt";
	};
	return working(before) && !working(after);
};

/** Calls `ended` each time the agent's turn ends. Returns a call that stops. */
export const watchTurnEnds = (view: ViewStore, agent: AgentId, ended: () => void): (() => void) =>
	view.subscribe((state, previous) => {
		const now = state.view.tables.agent.get(agent);
		const before = previous.view.tables.agent.get(agent);
		if (now && before && now !== before && turnEnded(before.activity, now.activity)) ended();
	});

/**
 * Calls `landed` when a file change finishes in an open timeline. The ones
 * it had when it opened don't count. Returns a call that stops.
 */
export const watchFileChanges = (store: TimelineStore, landed: () => void): (() => void) => {
	const seen = new Set<ItemId>();
	const look = ({ items, order }: TimelineState): boolean => {
		let found = false;
		for (const id of order.slice(-NEWEST)) {
			if (seen.has(id)) continue;
			const item = items.get(id);
			if (item?.kind !== "file_change" || item.status !== "completed") continue;
			seen.add(id);
			found = true;
		}
		return found;
	};
	let ready = store.getState().status === "ready";
	if (ready) look(store.getState());
	return store.subscribe((state) => {
		const found = look(state);
		if (ready && found) landed();
		ready ||= state.status === "ready";
	});
};
