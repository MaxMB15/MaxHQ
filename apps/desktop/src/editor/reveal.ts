// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What an open file was last asked to show: where to put the cursor, and
// whether to take your keys. An ask waits here until its editor is up, and
// each has a number, so the same line asked for twice shows twice.

import { createStore } from "zustand/vanilla";

import type { FilesAt } from "@maxhq/shared/bindings";

import { keyOf } from "./sessions";

/** A place in a file, counted from 1, and what to select from there. */
export type Spot = {
	readonly line: number;
	readonly column?: number;
	/** How many characters to select. */
	readonly length?: number;
};

export type Ask = {
	/** Where to go, or null to stay. */
	readonly spot: Spot | null;
	readonly focus: boolean;
	readonly count: number;
};

const store = createStore<{ readonly asks: ReadonlyMap<string, Ask> }>(() => ({
	asks: new Map(),
}));

const nameOf = (at: FilesAt, path: string) => `${keyOf(at)}\n${path}`;

let count = 0;

/** Asks the editor that shows the file next. */
export const askReveal = (at: FilesAt, path: string, ask: Omit<Ask, "count">): void => {
	count += 1;
	const next: Ask = { ...ask, count };
	store.setState(({ asks }) => ({ asks: new Map(asks).set(nameOf(at, path), next) }));
};

/** Takes the ask that waits for a file, if one does. */
export const takeReveal = (at: FilesAt, path: string): Ask | null => {
	const { asks } = store.getState();
	const ask = asks.get(nameOf(at, path));
	if (!ask) return null;
	const left = new Map(asks);
	left.delete(nameOf(at, path));
	store.setState({ asks: left });
	return ask;
};

/** Hears each ask. Returns a call that stops. */
export const watchReveals = (heard: () => void): (() => void) => store.subscribe(heard);
