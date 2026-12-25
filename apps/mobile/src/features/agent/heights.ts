// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How tall each row of a feed is, so the list knows where every row sits
// whether it's drawn or not. A FlatList left to itself notes where a row was
// when it last drew it. A row above that has grown since then, or a page of
// older rows, makes those notes wrong, and the blank space it keeps for the
// rows it isn't drawing gets another height each time a row joins or leaves
// that space. That moves the feed, which changes the rows it draws, which
// moves the feed back, without end. Here a row has one height, the last it
// was laid out with, and its place is the sum of those before it.

import type { FeedRow } from "@maxhq/shared/timeline/output";

/**
 * What a row counts for until it's laid out: about a tool step, the shortest
 * and most common row, so what's above the screen grows as it's laid out and
 * hardly ever shrinks.
 */
export const UNSEEN = 30;

/** Where a row sits, as a FlatList's getItemLayout says it. */
type Place = { readonly index: number; readonly offset: number; readonly length: number };

/** The heights of one feed's rows. */
export type RowHeights = {
	/** Whether the row has been laid out, so its place is exact while it's drawn. */
	readonly knows: (id: string) => boolean;
	/** Notes how tall a row was laid out, and for the first row where it starts. */
	readonly note: (id: string, height: number, top?: number) => void;
	/** Where the row at `index` of `rows` sits. */
	readonly place: (rows: readonly FeedRow[], index: number) => Place;
	/** Calls `listener` with each row that's laid out. One listener at a time. */
	readonly watch: (listener: (id: string) => void) => void;
};

export const createRowHeights = (): RowHeights => {
	const heights = new Map<string, number>();
	// What's over the first row: the list's padding and its header.
	let above = 0;
	// Where each row of `placed` ends, worked out again after a change.
	let ends: number[] = [];
	let placed: readonly FeedRow[] | null = null;
	let noted: (id: string) => void = () => {};

	const work = (rows: readonly FeedRow[]) => {
		let end = 0;
		ends = rows.map((row) => (end += heights.get(row.id) ?? UNSEEN));
		placed = rows;
	};

	return {
		knows: (id) => heights.has(id),
		note: (id, height, top) => {
			if (top !== undefined) above = top;
			if (heights.get(id) !== height) {
				heights.set(id, height);
				placed = null;
			}
			noted(id);
		},
		place: (rows, index) => {
			if (rows !== placed) work(rows);
			const start = index > 0 ? (ends[index - 1] ?? 0) : 0;
			return { index, offset: above + start, length: (ends[index] ?? start) - start };
		},
		watch: (listener) => {
			noted = listener;
		},
	};
};
