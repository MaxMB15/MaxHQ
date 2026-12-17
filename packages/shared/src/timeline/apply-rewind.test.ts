// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { TimelineItem, TimelineUpdate } from "../bindings";
import { fakeTimeline, reply } from "../test/timeline";
import { applyUpdate, EMPTY_TIMELINE, type TimelineState } from "./apply";
import { timelineItem, wentBack } from "./build";
import { loadItem } from "./seek";

const marker = (id: string, ordinal: number): TimelineItem =>
	timelineItem(wentBack("copy"), { id, ordinal });

const page = (from: number, to: number, ordinal = from): TimelineItem[] =>
	Array.from({ length: to - from }, (_, i) => reply(`m${from + i}`, ordinal + i));

const reset = (items: TimelineItem[], has_older: boolean, seq = 2): TimelineUpdate => ({
	type: "reset",
	seq,
	items,
	has_older,
});

// Thirty items, the newest ten opened and the ten before them loaded.
const opened = (): TimelineState => {
	const open = applyUpdate(EMPTY_TIMELINE, reset(page(20, 30), true, 1));
	return applyUpdate(open, { type: "older", items: page(10, 20), has_older: true });
};

const ids = (from: number, to: number) => page(from, to).map((item) => item.id);

describe("a timeline whose agent is taken back", () => {
	it("keeps the pages above the cut, numbered as maxd numbers them now", () => {
		// maxd keeps m0 to m24, numbers them from 100 and sends the newest ten.
		const cut = applyUpdate(opened(), reset([...page(16, 25, 116), marker("k", 125)], true));
		expect(cut.rows).toEqual([...ids(10, 25), "k"]);
		expect(cut.items.get("m10")?.ordinal).toBe(110);
		expect(cut.hasOlder).toBe(true);
		expect([...cut.went.keys()]).toEqual(ids(25, 30));

		// So the page before them still fits in front.
		const whole = applyUpdate(cut, {
			type: "older",
			items: page(0, 10, 100),
			has_older: false,
		});
		expect(whole.rows).toEqual([...ids(0, 25), "k"]);
		expect(whole.went).toBe(cut.went);
	});

	it("stops what still ran above the cut, as maxd does, but not your own commands", () => {
		const runs = timelineItem(
			{ kind: "subagent", subagent: null, agent_type: null, description: "", result: null },
			{ id: "m12", ordinal: 12, status: "running" }
		);
		const yours = { ...runs, kind: "user_run", id: "m13", ordinal: 13 } as TimelineItem;
		const open = applyUpdate(opened(), {
			type: "events",
			seq: 2,
			events: [runs, yours].map((item) => ({ type: "upsert", item })),
		});
		const cut = applyUpdate(open, reset([...page(16, 25, 116), marker("k", 125)], true, 3));
		expect(cut.items.get("m12")?.status).toBe("interrupted");
		expect(cut.items.get("m13")?.status).toBe("running");
	});

	it("takes the whole page when the cut is above what's loaded", () => {
		const cut = applyUpdate(opened(), reset([...page(2, 11, 102), marker("k", 111)], true));
		expect(cut.rows).toEqual([...ids(2, 11), "k"]);
		expect([...cut.went.keys()]).toEqual(ids(11, 30));
		expect(cut.hasOlder).toBe(true);
	});

	it("gets back what went once it's undone, with the pages above still there", () => {
		const cut = applyUpdate(opened(), reset([...page(16, 25, 116), marker("k", 125)], true));
		const undone = applyUpdate(cut, reset(page(20, 30, 220), true, 3));
		expect(undone.rows).toEqual(ids(10, 30));
		expect(undone.items.get("m10")?.ordinal).toBe(210);
		expect(undone.went.size).toBe(0);
	});

	it("counts nothing as gone when it can't tell what came between", () => {
		// The app was away while the conversation grew past a page.
		const away = applyUpdate(opened(), reset([marker("k", 90), ...page(91, 100)], true));
		expect(away.rows).toEqual(["k", ...ids(91, 100)]);
		expect(away.went.size).toBe(0);
	});

	it("starts over after any other reset", () => {
		const again = applyUpdate(opened(), reset(page(20, 30), true));
		expect(again.rows).toEqual(ids(20, 30));
		expect(again.hasOlder).toBe(true);
	});

	it("loads no page to look for an item that went", () => {
		const { timeline, push, loads } = fakeTimeline([page(0, 10)]);
		push(reset(page(20, 30), true, 1));
		push(reset([...page(16, 25, 116), marker("k", 125)], true));
		const failed = vi.fn();
		loadItem(timeline, "m27", vi.fn(), failed);
		expect(failed).toHaveBeenCalledWith("gone");
		expect(loads()).toBe(0);
	});
});
