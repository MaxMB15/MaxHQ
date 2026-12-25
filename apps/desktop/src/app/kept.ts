// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Reads that keep their last result while the new one is the same, so a
// part renders only when what it shows changes. A busy agent changes the
// view several times a second and the sidebar's clock ticks every few
// seconds; a part that read the whole view, or took the time as a prop,
// rendered for each of them. Most of those changes only move an agent's
// last activity time and context tokens, and working every row, group and
// entry out again for each took more time than drawing them, so the reads
// wait for another change, or for their clock's next tick.

import { useCallback, useRef, useSyncExternalStore } from "react";

import type { Agent, Timestamp } from "@maxhq/shared/bindings";
import { useI18n } from "@maxhq/shared/i18n";
import { nowOf, useFixedNow, watchNow } from "@maxhq/shared/lib/clock";
import { sameAgentPastPace, type ViewState } from "@maxhq/shared/view/replica";

import { steadyView, useServices } from "./services";

/** Whether two lists hold the same things in the same order. */
export const sameItems = <T>(a: readonly T[], b: readonly T[]): boolean =>
	a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Whether two lists hold the same agents in the same order, apart from their
 * last activity and context. A list kept by this can hold agents from before
 * those moved on, so what shows either reads the agent from the view.
 */
export const sameAgents = (a: readonly Agent[], b: readonly Agent[]): boolean =>
	a.length === b.length && a.every((agent, i) => sameAgentPastPace(agent, b[i]!));

// What `merge` makes of the last result and `next`, kept as the last.
const keep = <T>(
	last: { current: { value: T } | null },
	next: T,
	merge: (last: T, next: T) => T
): T => {
	const held = last.current;
	const value = held === null ? next : merge(held.value, next);
	if (held === null || value !== held.value) last.current = { value };
	return value;
};

// A merge that keeps the last result whole while `same` finds the new one equal.
const keepWhole =
	<T>(same: (a: T, b: T) => boolean) =>
	(last: T, next: T): T =>
		same(last, next) ? last : next;

/**
 * Reads `select` from the steady view, see `useSteadyView`, and keeps the
 * last result while `same` finds the new one equal, so a view change that
 * leaves it alone renders nothing.
 */
export const useViewKept = <T>(
	select: (view: ViewState) => T,
	same: (a: T, b: T) => boolean
): T => {
	const store = useServices().view;
	const last = useRef<{ value: T } | null>(null);
	const worked = useRef<{ select: unknown; view: ViewState } | null>(null);
	const get = () => {
		const view = steadyView(store);
		const held = last.current;
		if (held && worked.current?.view === view && worked.current.select === select)
			return held.value;
		worked.current = { select, view };
		return keep(last, select(view), keepWhole(same));
	};
	return useSyncExternalStore(store.subscribe, get, get);
};

/**
 * Like `useViewKept`, for what depends on the time as well: `select` runs
 * again when the steady view changes, the clock that moves every `every` ms
 * ticks, the language changes or one of `deps`, the other values it reads,
 * does, and the part renders only when its result changes. It gets the
 * latest view, so an agent's last activity is never older than the time.
 */
export const useViewAt = <T>(
	every: number,
	select: (view: ViewState, now: Timestamp) => T,
	same: (a: T, b: T) => boolean,
	deps: readonly unknown[]
): T => useViewMerged(every, select, keepWhole(same), deps);

/** The last result, and what it was worked out from. */
type Worked<T> = {
	readonly value: T;
	/** The steady view then. */
	readonly view: ViewState;
	readonly now: Timestamp;
	readonly inputs: readonly unknown[];
};

/**
 * Like `useViewAt`, for a result with parts: `merge` gets the last result
 * and the new one, and gives back the last one where nothing changed, or a
 * new one that keeps the parts that didn't, so the parts given to children
 * stay the same objects.
 */
export const useViewMerged = <T>(
	every: number,
	select: (view: ViewState, now: Timestamp) => T,
	merge: (last: T, next: T) => T,
	deps: readonly unknown[]
): T => {
	const store = useServices().view;
	const fixed = useFixedNow();
	// Words in the result follow the language.
	const { t } = useI18n();
	const last = useRef<Worked<T> | null>(null);
	const subscribe = useCallback(
		(onChange: () => void) => {
			const stopView = store.subscribe(onChange);
			const stopClock = fixed === null ? watchNow(every, onChange) : null;
			return () => {
				stopView();
				stopClock?.();
			};
		},
		[store, every, fixed]
	);
	// React reads the result when the store or the clock calls, and again as
	// the part renders. Working it out once for each view, time and inputs
	// keeps a costly `select`, such as the sidebar's grouping, to once a change.
	const get = () => {
		const view = steadyView(store);
		const now = fixed ?? nowOf(every);
		const inputs = [t, ...deps];
		const held = last.current;
		if (held && held.view === view && held.now === now && sameItems(held.inputs, inputs))
			return held.value;
		const next = select(store.getState().view, now);
		const value = held ? merge(held.value, next) : next;
		last.current = { value, view, now, inputs };
		return value;
	};
	return useSyncExternalStore(subscribe, get, get);
};

/**
 * Reads the time the clock that moves every `every` ms shows, or the one
 * `FixedNow` pins, when asked rather than as the part renders, for a click
 * that works something out from the time the part shows.
 */
export const useClock = (every: number): (() => Timestamp) => {
	const fixed = useFixedNow();
	return useCallback(() => fixed ?? nowOf(every), [fixed, every]);
};

/**
 * What `read` makes of the time, worked out again on each tick of the clock
 * that moves every `every` ms and kept while `same` finds it unchanged.
 */
export const useNowKept = <T>(
	every: number,
	read: (now: Timestamp) => T,
	same: (a: T, b: T) => boolean
): T => {
	const fixed = useFixedNow();
	const last = useRef<{ value: T } | null>(null);
	const subscribe = useCallback(
		(onChange: () => void) => (fixed === null ? watchNow(every, onChange) : () => {}),
		[every, fixed]
	);
	const get = () => keep(last, read(fixed ?? nowOf(every)), keepWhole(same));
	return useSyncExternalStore(subscribe, get, get);
};
