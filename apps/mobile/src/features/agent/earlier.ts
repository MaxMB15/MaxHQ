// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How a page of earlier rows goes into a feed. The scroll view keeps what's
// at the top of the screen in its place, and a list draws the rows next to
// the ones it has only a moment later. With the whole page at once, blank
// space would be at the top of the screen, and keeping that in place pushes
// the row you were at away. So the nearest earlier rows go in first, as many
// as the list always draws, and the rest once those are there.

import type { FeedRow } from "@maxhq/shared/timeline/output";

/**
 * How many rows the list starts with, and draws at its top ever after. Rows
 * are short, so a screen holds many of them.
 */
export const FIRST = 24;

/** Long enough for the list to draw the first of a page of earlier rows. */
export const DRAWN_MS = 200;

/** A feed's rows, and how many at the top the list doesn't have yet. */
export type Shown = { readonly rows: readonly FeedRow[]; readonly held: number };

/** What the list has once `rows` replace the ones it had. */
export const showRows = (was: Shown, rows: readonly FeedRow[]): Shown => {
	const first = was.rows[was.held]?.id;
	const at = first === undefined ? 0 : rows.findIndex((row) => row.id === first);
	return { rows, held: Math.max(0, was.held > 0 ? at : at - FIRST) };
};
