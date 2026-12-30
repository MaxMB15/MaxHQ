// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Activity, Agent, Counting, Request } from "../bindings";

import { mockCounting, NO_COUNTING } from "../data/mock-counting";
import { mockSource } from "../data/mock-source";
import { noticesOf } from "../ui/inbox-notice";
import { all } from "../view/replica";
import { connectView, createViewStore } from "../view/store";

import {
	answerCounting,
	countingCalls,
	type CountingCalls,
	dueToday,
	lastSent,
	turnFinished,
	watchCounting,
	whyOff,
} from "./counting";

const NOW = Date.UTC(2027, 0, 6, 9);
const DAY = 86_400_000;
const OPEN: Counting = { ...NO_COUNTING, off: null };
const YES: Counting = { ...OPEN, allowed: true };

beforeEach(() => {
	vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
	vi.useRealTimers();
});

/** An app on the sample data, whose counting calls are watched. */
const app = async (start: Counting, calls: Partial<CountingCalls> = {}) => {
	const base = mockSource({ tick: false, now: () => Date.now() });
	const counting = { ...mockCounting(() => Date.now(), start), ...calls };
	const source = {
		...base,
		counting: vi.fn(counting.counting),
		allowCounting: vi.fn(counting.allowCounting),
		countToday: vi.fn(counting.countToday),
	};
	const view = createViewStore();
	const disconnect = connectView(view, source);
	await vi.advanceTimersByTimeAsync(0);
	let front = () => {};
	const stop = watchCounting({ source, view }, (look) => {
		front = look;
		look();
		return () => {
			front = () => {};
		};
	});
	await vi.advanceTimersByTimeAsync(0);
	return {
		source,
		view,
		notices: noticesOf({ source, view }),
		toFront: async () => {
			front();
			await vi.advanceTimersByTimeAsync(0);
		},
		stop: () => {
			stop();
			disconnect();
		},
	};
};

describe("counting", () => {
	it("asks the core for each call", async () => {
		const asked: Request[] = [];
		const calls = countingCalls((request) => {
			asked.push(request);
			return Promise.resolve({ status: "ok", data: YES as never });
		});
		await calls.counting();
		await calls.allowCounting(false);
		await calls.countToday();
		expect(asked).toEqual([
			{ kind: "counting" },
			{ kind: "allow_counting", allowed: false },
			{ kind: "count_today" },
		]);
	});

	it.each([
		["nobody answered", OPEN],
		["the answer was no", { ...OPEN, allowed: false }],
		["this copy never counts", { ...YES, off: { kind: "build" as const } }],
	])("has nothing counted while %s", async (_, start) => {
		const { source, toFront, stop } = await app(start);
		await toFront();
		expect(source.counting).toHaveBeenCalledTimes(2);
		expect(source.countToday).not.toHaveBeenCalled();
		stop();
	});

	it("counts once a day as the app comes to the front, and never from a timer", async () => {
		const { source, toFront, stop } = await app(YES);
		await toFront();
		expect(source.countToday).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(DAY);
		expect(source.countToday).toHaveBeenCalledTimes(1);
		await toFront();
		expect(source.countToday).toHaveBeenCalledTimes(2);
		stop();
		await toFront();
		expect(source.counting).toHaveBeenCalledTimes(3);
	});

	it("counts today right after a yes, and nothing after a no", async () => {
		const { source, notices, stop } = await app(OPEN);
		await answerCounting(source, notices, false);
		await vi.advanceTimersByTimeAsync(0);
		expect(source.countToday).not.toHaveBeenCalled();
		await answerCounting(source, notices, true);
		await vi.advanceTimersByTimeAsync(0);
		expect(source.countToday).toHaveBeenCalledTimes(1);
		stop();
	});

	it.each([
		["refuses", async () => ({ status: "error", error: { kind: "failed", message: "" } })],
		["breaks", () => Promise.reject(new Error("no handler"))],
	] as [string, CountingCalls["allowCounting"]][])(
		"says so when the app %s to save the answer",
		async (_, allowCounting) => {
			vi.spyOn(console, "warn").mockImplementation(() => {});
			const { source, notices, stop } = await app(OPEN, { allowCounting });
			await answerCounting(source, notices, true);
			expect(notices.store.getState().failures).toEqual([
				"Couldn't save your answer. Try again.",
			]);
			expect(source.countToday).not.toHaveBeenCalled();
			stop();
		}
	);

	it("keeps a count that fails to itself", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const { notices, stop } = await app(YES, {
			countToday: () => Promise.reject(new Error("offline")),
		});
		expect(notices.store.getState().failures).toEqual([]);
		stop();
	});

	it("goes by days in UTC", () => {
		const last = (at: number) => ({ ...YES, last: { at, message: "" } });
		expect(dueToday(YES, NOW)).toBe(true);
		expect(dueToday(last(Date.UTC(2027, 0, 6)), NOW)).toBe(false);
		expect(dueToday(last(Date.UTC(2027, 0, 5, 23, 59)), NOW)).toBe(true);
	});

	it("sees a turn finish, but not one that waits on you or isn't MaxHQ's", async () => {
		const { view, stop } = await app(OPEN);
		const sample = all(view.getState().view, "agent").find(
			(agent) => agent.control === "held" && agent.parent === null
		)!;
		const at = (state: Activity["state"], more: Partial<Agent> = {}) =>
			new Map([["a", { ...sample, ...more, activity: { state } as Activity }]]);
		expect(turnFinished(at("busy"), at("done_unread"))).toBe(true);
		expect(turnFinished(at("busy"), at("idle"))).toBe(true);
		expect(turnFinished(at("busy"), at("needs_input"))).toBe(false);
		expect(turnFinished(at("busy"), at("waiting"))).toBe(false);
		expect(turnFinished(at("idle"), at("done_unread"))).toBe(false);
		expect(turnFinished(new Map(), at("idle"))).toBe(false);
		const outside = { control: "observed" } as const;
		expect(turnFinished(at("busy", outside), at("idle", outside))).toBe(false);
		stop();
	});

	it("says why a copy never counts, and what was sent last", () => {
		expect(whyOff(YES)).toBeNull();
		expect(whyOff(NO_COUNTING)).toContain("nowhere to send");
		const off = { kind: "variable", name: "DO_NOT_TRACK" } as const;
		expect(whyOff({ ...YES, off })).toContain("DO_NOT_TRACK is set on this computer");
		expect(lastSent(YES)).toBe("Nothing has been sent from this device.");
		expect(lastSent({ ...YES, last: { at: NOW, message: "" } })).toContain("2027");
	});
});
