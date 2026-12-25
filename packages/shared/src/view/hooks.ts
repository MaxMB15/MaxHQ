// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Reads of the view that keep their last result while what they read is the
// same, so a part draws again only when something it shows changes. A
// streaming agent's manager sends the agent up to four times a second with
// only its last activity time and context tokens changed, and a part that
// reads the whole view would draw for each of them. Each hook takes the view
// store, which an app's own wrapper hands it.
//
// Which one to use: `useSteadyView` for a part that needs the whole view and
// shows neither of those two, `useViewOf` for one that reads a few tables,
// and `useViewKept` for one that shows something worked out from the view,
// such as an agent's "4m".

import { useRef, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { type EntityKind, samePastPace, type ViewState } from "./replica";
import type { ViewStore } from "./store";

// Each store keeps one steady view for every part that reads it, so a send
// is compared once rather than once per part. `seen` is the last view looked
// at and `shown` the one handed out. Each view is compared with the one just
// before it, so drift adds up only in the paced fields.
const steadyViews = new WeakMap<ViewStore, { seen: ViewState; shown: ViewState }>();

const steadyView = (store: ViewStore): ViewState => {
	const now = store.getState().view;
	const held = steadyViews.get(store);
	if (held && held.seen === now) return held.shown;
	if (held && samePastPace(held.seen, now)) {
		held.seen = now;
		return held.shown;
	}
	steadyViews.set(store, { seen: now, shown: now });
	return now;
};

/**
 * The view, kept the same while the only changes are agents' last activity
 * time and context tokens. Only for parts that show neither, for any agent
 * they read from the view: a part that shows them reads its agent on its own.
 */
export const useSteadyView = (store: ViewStore): ViewState => {
	const get = () => steadyView(store);
	return useSyncExternalStore(store.subscribe, get, get);
};

/**
 * The view, kept the same until one of `kinds` changes, so a part that
 * reads only those tables skips the changes to every other. `kinds` is a
 * list that stays the same from render to render.
 */
export const useViewOf = (store: ViewStore, kinds: readonly EntityKind[]): ViewState => {
	const last = useRef<ViewState | null>(null);
	const get = () => {
		const now = store.getState().view;
		const held = last.current;
		if (held && kinds.every((kind) => held.tables[kind] === now.tables[kind])) return held;
		last.current = now;
		return now;
	};
	return useSyncExternalStore(store.subscribe, get, get);
};

/**
 * Reads `select` from the view and keeps the last result while `same` finds
 * the new one equal, so a change that leaves it alone draws nothing.
 */
export const useViewKept = <T>(
	store: ViewStore,
	select: (view: ViewState) => T,
	same: (a: T, b: T) => boolean
): T => {
	const last = useRef<{ readonly value: T } | null>(null);
	return useStore(store, (state) => {
		const next = select(state.view);
		if (last.current === null || !same(last.current.value, next))
			last.current = { value: next };
		return last.current.value;
	});
};
