// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A feed on React Native's own list, which has to stay still when nothing
// new comes in, and keep the row you read in place when something does.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FeedRow } from "@maxhq/shared/timeline/output";

import { nativeList, type Row } from "../../test/native-list";
import { DRAWN_MS, type Shown, showRows } from "./earlier";
import { type FollowEvent, followEvent, startFollow } from "./follow";
import { createRowHeights } from "./heights";

vi.mock("react-native", () => ({
	I18nManager: { isRTL: false },
	Platform: { OS: "ios" },
	RefreshControl: "RefreshControl",
	ScrollView: "ScrollView",
	StyleSheet: {
		create: (styles: unknown) => styles,
		compose: (a: unknown, b: unknown) => b ?? a,
	},
	View: "View",
	findNodeHandle: () => null,
}));
vi.mock("react-native/react-private-interface", () => ({
	ReactNativeFeatureFlags: {
		deferFlatListFocusChangeRenderUpdate: () => false,
		fixVirtualizeListCollapseWindowSize: () => false,
	},
}));

const row = (id: string): FeedRow => ({ id, kind: "assistant_message", gap: 0, attention: null });
const page = (name: string, count: number) =>
	Array.from({ length: count }, (_, i) => row(`${name}${i}`));

/** Many tool steps, some short replies and a few very tall ones, another mix for each `seed`. */
const heightsFrom = (seed: number) => {
	const heights = new Map<string, number>();
	let last = seed;
	const next = () => {
		last = (Math.imul(last, 1664525) + 1013904223) >>> 0;
		return last / 2 ** 32;
	};
	return {
		of: ({ id }: Row) => {
			const known = heights.get(id);
			if (known !== undefined) return known;
			const kind = next();
			const height = Math.round(
				kind < 0.6 ? 30 + 10 * next() : kind < 0.85 ? 60 + 200 * next() : 400 + 700 * next()
			);
			heights.set(id, height);
			return height;
		},
		grow: (id: string, by: number) => heights.set(id, (heights.get(id) ?? 0) + by),
	};
};

/** A feed of 200 rows as the agent screen has it, at its end, or on the bare list. */
const openFeed = (seed: number, bare = false) => {
	const drawn = heightsFrom(seed);
	const heights = createRowHeights();
	const follow = startFollow(true);
	let shown: Shown = { rows: page("r", 200), held: 0 };
	const apply = (event: FollowEvent) => {
		if (followEvent(follow, event)) list.scrollToEnd();
	};
	const list = nativeList({
		rows: shown.rows,
		heightOf: drawn.of,
		viewport: 490,
		onRow: (at, box, index) =>
			heights.note(at.id, box.height, index === 0 ? box.top : undefined),
		onSize: () => apply({ type: "size" }),
		props: bare
			? {}
			: {
					getItemLayout: (rows: readonly FeedRow[], index: number) =>
						heights.place(rows, index),
					maintainVisibleContentPosition: { minIndexForVisible: 0 },
				},
	});
	list.run(3000);
	return {
		list,
		grow: (id: string, by: number) => {
			drawn.grow(id, by);
			list.resized();
		},
		readUp: (by: number) => {
			apply({ type: "drag" });
			const to = Math.max(0, list.content() - 490 - by);
			for (let at = list.content() - 490; at > to; at -= 40) {
				list.scrollTo(Math.max(to, at - 40));
				list.run(16);
			}
			list.run(1500);
		},
		setRows: (rows: readonly FeedRow[]) => {
			shown = bare ? { rows, held: 0 } : showRows(shown, rows);
			list.setRows(shown.rows.slice(shown.held));
			if (shown.held === 0) return;
			list.run(DRAWN_MS);
			shown = { rows, held: 0 };
			list.setRows(rows);
		},
	};
};

beforeEach(() => {
	vi.useFakeTimers();
	// The list says when it finds the feed slow, which it is on purpose.
	vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => void vi.useRealTimers());

type Feed = ReturnType<typeof openFeed>;

// What left the bare list moving without end, and feeds where it did.
const CHANGES: [string, number[], (feed: Feed) => void][] = [
	["a row at the top grows", [7, 8], (feed) => feed.grow("r3", 116)],
	[
		"the oldest row goes and one comes in",
		[4, 6],
		(feed) => feed.setRows([...page("r", 200).slice(1), row("new")]),
	],
	[
		"the page starts further on after a reconnect",
		[3, 4],
		(feed) => feed.setRows(page("r", 200).slice(37)),
	],
];

describe.each(CHANGES)("when %s", (_, seeds, change) => {
	/** How often the layout changes in a second with nothing new, long after the change. */
	const changesLater = (seed: number, up: number, bare = false) => {
		const feed = openFeed(seed, bare);
		if (up > 0) feed.readUp(up);
		change(feed);
		feed.list.run(3000);
		return feed.list.run(1000);
	};

	it.each(seeds)("feed %i comes to rest, at its end and further up", (seed) => {
		expect(changesLater(seed, 0)).toBe(0);
		expect(changesLater(seed, 600)).toBe(0);
	});

	// Once this fails, React Native's list does without heights.ts.
	it.each(seeds)("feed %i shakes on the list alone", (seed) => {
		expect(changesLater(seed, 600, true)).toBeGreaterThan(5);
	});
});

describe("the row you read", () => {
	it.each([1, 2, 3, 4, 5, 6])(
		"stays where it is when the rows above it grow, in feed %i",
		(seed) => {
			const feed = openFeed(seed);
			feed.readUp(600);
			const reading = feed.list.firstRow();
			const place = feed.list.onScreen(reading);
			feed.grow("r3", 116);
			feed.grow("r150", 80);
			feed.list.run(2000);
			expect(feed.list.onScreen(reading)).toBe(place);
		}
	);

	it.each([1, 2, 3, 4, 5, 6])(
		"stays where it is when earlier rows come in above it, in feed %i",
		(seed) => {
			const feed = openFeed(seed);
			feed.readUp(Infinity);
			const reading = feed.list.firstRow();
			const place = feed.list.onScreen(reading);
			feed.setRows([...page("older", 200), ...page("r", 200)]);
			feed.list.run(2000);
			expect(reading).toBe("r0");
			expect(feed.list.onScreen(reading)).toBe(place);
		}
	);
});
