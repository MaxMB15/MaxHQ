// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { AT_END, type Follow, followEvent, startFollow, stopFollow, toEnd } from "./follow";

// A feed 800 tall on screen holding 2000 of rows, scrolled to its end.
const atBottom = (): Follow => {
	const follow = startFollow(true);
	followEvent(follow, { type: "layout", height: 800 });
	followEvent(follow, { type: "content", height: 2000 });
	return follow;
};

const place = (offset: number, content = 2000) => ({ offset, viewport: 800, content });

describe("following new output", () => {
	it("keeps the end in view as the content grows", () => {
		const follow = atBottom();
		expect(follow.offset).toBe(1200);
		expect(followEvent(follow, { type: "content", height: 2040 })).toBe(1240);
		expect(followEvent(follow, { type: "content", height: 2100 })).toBe(1300);
	});

	it("waits for the feed's height before it scrolls", () => {
		const follow = startFollow(true);
		expect(followEvent(follow, { type: "content", height: 2000 })).toBeNull();
		expect(followEvent(follow, { type: "layout", height: 800 })).toBe(1200);
	});

	it("stays at the end when the feed gets shorter, as the keyboard comes up", () => {
		const follow = atBottom();
		expect(followEvent(follow, { type: "layout", height: 500 })).toBe(1500);
	});

	it("doesn't scroll a feed opened at a prompt", () => {
		const follow = startFollow(false);
		followEvent(follow, { type: "layout", height: 800 });
		expect(followEvent(follow, { type: "content", height: 2000 })).toBeNull();
	});

	it("never goes above the top of a short feed", () => {
		const follow = startFollow(true);
		followEvent(follow, { type: "layout", height: 800 });
		expect(followEvent(follow, { type: "content", height: 300 })).toBe(0);
	});
});

describe("a finger on the feed", () => {
	it("stops the following while it drags, even at the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
		// Scroll reports while it drags don't take over either.
		followEvent(follow, { type: "scroll", ...place(1300, 2100) });
		expect(followEvent(follow, { type: "content", height: 2200 })).toBeNull();
	});

	it("follows again when the drag comes to rest at the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(1200 - AT_END + 10) });
		expect(followEvent(follow, { type: "content", height: 2100 })).toBe(1300);
	});

	it("stays put when the drag comes to rest further up", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(400) });
		expect(follow.following).toBe(false);
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
	});

	it("doesn't follow while a fling is still moving", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		// The finger lifts at the end, then the fling carries the feed up.
		followEvent(follow, { type: "rest", ...place(1190) });
		followEvent(follow, { type: "fling" });
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
		followEvent(follow, { type: "rest", ...place(300, 2100) });
		expect(follow.following).toBe(false);
	});
});

describe("moves without a finger", () => {
	it("follows again on reaching the end, as Latest does", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(200) });
		followEvent(follow, { type: "scroll", ...place(700) });
		expect(follow.following).toBe(false);
		followEvent(follow, { type: "scroll", ...place(1200) });
		expect(followEvent(follow, { type: "content", height: 2100 })).toBe(1300);
	});

	it("stops when something scrolls the feed up and away from the end", () => {
		const follow = atBottom();
		followEvent(follow, { type: "scroll", ...place(1200) });
		followEvent(follow, { type: "scroll", ...place(900) });
		expect(follow.following).toBe(false);
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
	});

	it("keeps following when the end moves up a little, as a row closes", () => {
		const follow = atBottom();
		followEvent(follow, { type: "scroll", ...place(1200) });
		followEvent(follow, { type: "scroll", ...place(1150, 1950) });
		expect(follow.following).toBe(true);
	});

	it("keeps following when output grew before the scroll view caught up", () => {
		const follow = atBottom();
		followEvent(follow, { type: "scroll", ...place(1200) });
		// The content grew by more than the margin and the follow is on its way.
		expect(followEvent(follow, { type: "content", height: 2300 })).toBe(1500);
		followEvent(follow, { type: "scroll", ...place(1200, 2300) });
		expect(follow.following).toBe(true);
		followEvent(follow, { type: "scroll", ...place(1500, 2300) });
		expect(followEvent(follow, { type: "content", height: 2400 })).toBe(1600);
	});

	it("stops on the status bar's tap to the top", () => {
		const follow = atBottom();
		followEvent(follow, { type: "top" });
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
	});
});

describe("a feed that loses its last rows, as when the agent is taken back", () => {
	it("stays where you read above them", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(300) });
		expect(followEvent(follow, { type: "content", height: 1400 })).toBeNull();
		expect(follow.following).toBe(false);
		// An undo brings them back, and still nothing moves.
		expect(followEvent(follow, { type: "content", height: 2000 })).toBeNull();
	});

	it("ends at the new end when you were reading what went", () => {
		const follow = atBottom();
		followEvent(follow, { type: "drag" });
		followEvent(follow, { type: "rest", ...place(1000) });
		expect(followEvent(follow, { type: "content", height: 1400 })).toBeNull();
		// The scroll view itself goes no further down than its content.
		followEvent(follow, { type: "scroll", ...place(600, 1400) });
		expect(followEvent(follow, { type: "content", height: 1500 })).toBe(700);
	});

	it("keeps to the end while it follows", () => {
		expect(followEvent(atBottom(), { type: "content", height: 1400 })).toBe(600);
	});
});

describe("jumps", () => {
	it("goes to the end and follows from there", () => {
		const follow = atBottom();
		stopFollow(follow);
		expect(toEnd(follow)).toBe(1200);
		expect(followEvent(follow, { type: "content", height: 2100 })).toBe(1300);
	});

	it("follows from the first height when the feed has none yet", () => {
		const follow = startFollow(false);
		expect(toEnd(follow)).toBeNull();
		followEvent(follow, { type: "content", height: 2000 });
		expect(followEvent(follow, { type: "layout", height: 800 })).toBe(1200);
	});

	it("stops following for a jump to a row", () => {
		const follow = atBottom();
		stopFollow(follow);
		expect(followEvent(follow, { type: "content", height: 2100 })).toBeNull();
	});
});
