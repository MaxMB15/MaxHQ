// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { AT_END, type Follow, followEvent, startFollow } from "./follow";

// A feed 800 tall on screen holding 2000 of rows, scrolled to its end.
const place = (offset: number, content = 2000) => ({ offset, viewport: 800, content });
const atBottom = (): Follow => {
	const follow = startFollow(true);
	followEvent(follow, { type: "scroll", ...place(1200) });
	return follow;
};

/** Whether a new height, of the rows or of the feed, takes the feed to its end. */
const goesToEnd = (follow: Follow) => followEvent(follow, { type: "size" });

describe("following new output", () => {
	it("goes to the end as the rows or the feed get another height", () => {
		expect(goesToEnd(atBottom())).toBe(true);
	});

	it("starts there before the scroll view has said anything", () => {
		expect(goesToEnd(startFollow(true))).toBe(true);
	});

	it("doesn't scroll a feed opened at a prompt", () => {
		expect(goesToEnd(startFollow(false))).toBe(false);
	});
});

describe("a finger on the feed", () => {
	it("stops the following while it drags, even at the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		expect(goesToEnd(follow)).toBe(false);
		// Scroll reports while it drags don't take over either.
		followEvent(follow, { type: "scroll", ...place(1300, 2100) });
		expect(goesToEnd(follow)).toBe(false);
	});

	it("follows again when the drag comes to rest at the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(1200 - AT_END + 10) });
		expect(goesToEnd(follow)).toBe(true);
	});

	it("stays put when the drag comes to rest further up", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(400) });
		expect(goesToEnd(follow)).toBe(false);
	});

	it("doesn't follow while a fling is still moving", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		// The finger lifts at the end, then the fling carries the feed up.
		followEvent(follow, { type: "rest", ...place(1190) });
		followEvent(follow, { type: "fling" });
		expect(goesToEnd(follow)).toBe(false);
		followEvent(follow, { type: "rest", ...place(300, 2100) });
		expect(goesToEnd(follow)).toBe(false);
	});
});

describe("moves without a finger", () => {
	it("follows again on reaching the end, as Latest does", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(200) });
		followEvent(follow, { type: "scroll", ...place(700) });
		expect(goesToEnd(follow)).toBe(false);
		followEvent(follow, { type: "scroll", ...place(1200) });
		expect(goesToEnd(follow)).toBe(true);
	});

	it("stops when something scrolls the feed up and away from the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "scroll", ...place(900) });
		expect(goesToEnd(follow)).toBe(false);
	});

	it("stops for a screen reader's scroll up while a reply streams in", () => {
		const follow = atBottom();
		followEvent(follow, { type: "scroll", ...place(900, 2040) });
		expect(goesToEnd(follow)).toBe(false);
	});

	it("keeps following when the rows above the screen get shorter", () => {
		const follow = atBottom();
		// The scroll view kept its place, and new rows are on their way.
		followEvent(follow, { type: "scroll", ...place(500, 1500) });
		expect(goesToEnd(follow)).toBe(true);
	});

	it("keeps following when output grew before the scroll view caught up", () => {
		const follow = atBottom();
		// The content grew by more than the margin and the follow is on its way.
		followEvent(follow, { type: "scroll", ...place(1200, 2300) });
		expect(goesToEnd(follow)).toBe(true);
	});

	it("stops on the status bar's tap to the top", () => {
		const follow = atBottom();
		followEvent(follow, { type: "top" });
		expect(goesToEnd(follow)).toBe(false);
	});
});

describe("a feed that loses its last rows, as when the agent is taken back", () => {
	it("stays where you read above them", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(300) });
		expect(goesToEnd(follow)).toBe(false);
	});

	it("ends at the new end when you were reading what went", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(1000) });
		expect(goesToEnd(follow)).toBe(false);
		// The scroll view itself goes no further down than its content.
		followEvent(follow, { type: "scroll", ...place(600, 1400) });
		expect(goesToEnd(follow)).toBe(true);
	});
});
