// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { FeedRow } from "@maxhq/shared/timeline/output";

import { createRowHeights, UNSEEN } from "./heights";

const rowsOf = (...ids: string[]): FeedRow[] =>
	ids.map((id) => ({ id, kind: "assistant_message", gap: 0, attention: null }));

describe("where the feed's rows sit", () => {
	it("counts a row it hasn't seen as a short one", () => {
		const heights = createRowHeights();
		const rows = rowsOf("a", "b", "c");
		heights.note("a", 100, 40);
		expect(heights.place(rows, 0)).toEqual({ index: 0, offset: 40, length: 100 });
		expect(heights.place(rows, 2)).toEqual({ index: 2, offset: 140 + UNSEEN, length: UNSEEN });
		expect(heights.knows("a")).toBe(true);
		expect(heights.knows("b")).toBe(false);
	});

	it("moves every row below one that grows, drawn or not", () => {
		const heights = createRowHeights();
		const rows = rowsOf("a", "b", "c");
		for (const id of ["a", "b", "c"]) heights.note(id, 50);
		expect(heights.place(rows, 2).offset).toBe(100);
		heights.note("a", 166);
		expect(heights.place(rows, 2)).toEqual({ index: 2, offset: 216, length: 50 });
	});

	it("keeps each row's height when earlier rows come in above it", () => {
		const heights = createRowHeights();
		heights.note("a", 300);
		heights.note("b", 70);
		const rows = rowsOf("x", "y", "a", "b");
		expect(heights.place(rows, 3)).toEqual({ index: 3, offset: 2 * UNSEEN + 300, length: 70 });
	});
});
