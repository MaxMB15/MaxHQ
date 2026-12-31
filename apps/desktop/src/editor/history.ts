// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The places you were in, for Back and Forward: each file you went to, and
// each jump within one that's further than a screen's scroll or so.

import type { Services } from "@/app/services";
import type { FilesAt } from "@maxhq/shared/bindings";
import { perSource } from "@maxhq/shared/lib/per-source";

import { keyOf } from "./sessions";

/** A place in a file, its line and column counted from 1. */
export type Visit = {
	readonly at: FilesAt;
	readonly path: string;
	readonly line: number;
	readonly column: number;
};

type History = { list: readonly Visit[]; at: number };

// Moves closer than this are the same place.
const NEAR_LINES = 10;
const MOST = 50;

const historyOf = perSource<Services, History>(() => ({ list: [], at: -1 }));

const near = (a: Visit, b: Visit) =>
	a.path === b.path && keyOf(a.at) === keyOf(b.at) && Math.abs(a.line - b.line) < NEAR_LINES;

/** The history after a visit. */
export const visited = ({ list, at }: Readonly<History>, visit: Visit): History => {
	const here = list[at];
	// Where you moved to within a place is where Back brings you to.
	if (here && near(here, visit)) return { list: list.with(at, visit), at };
	const next = [...list.slice(0, at + 1), visit].slice(-MOST);
	return { list: next, at: next.length - 1 };
};

/** Records where you are. */
export const visit = (services: Services, place: Visit): void =>
	void Object.assign(historyOf(services), visited(historyOf(services), place));

/** Goes a place back or forward. Null at either end. */
export const step = (services: Services, by: 1 | -1): Visit | null => {
	const history = historyOf(services);
	const next = history.list[history.at + by];
	if (!next) return null;
	history.at += by;
	return next;
};
