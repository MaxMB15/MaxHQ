// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HIDDEN_LINGER_MS, shownLately } from "./shown-lately";

describe("shownLately", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("lets a hidden view go once it has stayed hidden", () => {
		const changed = vi.fn();
		const view = shownLately(changed);
		view.shown(true);
		view.shown(false);
		vi.advanceTimersByTime(HIDDEN_LINGER_MS - 1);
		expect(view.kept()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(view.kept()).toBe(false);
		expect(changed).toHaveBeenCalledTimes(1);

		view.shown(true);
		expect(view.kept()).toBe(true);
		expect(changed).toHaveBeenCalledTimes(2);
	});

	it("keeps a view shown again before the time is up", () => {
		const changed = vi.fn();
		const view = shownLately(changed, 1_000);
		view.shown(false);
		vi.advanceTimersByTime(900);
		view.shown(true);
		view.shown(false);
		vi.advanceTimersByTime(900);
		expect(view.kept()).toBe(true);
		vi.advanceTimersByTime(100);
		expect(view.kept()).toBe(false);
		expect(changed).toHaveBeenCalledTimes(1);
	});

	it("never lets go with no time, and counts a new time from the change", () => {
		const changed = vi.fn();
		const view = shownLately(changed, null);
		view.shown(false);
		vi.advanceTimersByTime(24 * 60 * 60_000);
		expect(view.kept()).toBe(true);

		// Picking a time while hidden waits that long from the pick.
		view.linger(2_000);
		vi.advanceTimersByTime(1_999);
		expect(view.kept()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(view.kept()).toBe(false);
		expect(changed).toHaveBeenCalledTimes(1);

		// Never again keeps a view hidden from now on.
		view.shown(true);
		view.linger(null);
		view.shown(false);
		vi.advanceTimersByTime(24 * 60 * 60_000);
		expect(view.kept()).toBe(true);
	});

	it("waits the shorter time once it changes while hidden", () => {
		const changed = vi.fn();
		const view = shownLately(changed);
		view.shown(false);
		vi.advanceTimersByTime(60_000);
		view.linger(5_000);
		vi.advanceTimersByTime(5_000);
		expect(view.kept()).toBe(false);
		// The same time again changes nothing.
		view.shown(true);
		view.shown(false);
		view.linger(5_000);
		vi.advanceTimersByTime(4_999);
		expect(view.kept()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(view.kept()).toBe(false);
	});

	it("starts over when a stopped view is hidden again, as a remount does", () => {
		const changed = vi.fn();
		const view = shownLately(changed, 1_000);
		view.shown(false);
		view.stop();
		view.shown(false);
		vi.advanceTimersByTime(1_000);
		expect(view.kept()).toBe(false);
	});

	it("does nothing after it stops", () => {
		const changed = vi.fn();
		const view = shownLately(changed, 1_000);
		view.shown(false);
		view.stop();
		vi.advanceTimersByTime(5_000);
		expect(view.kept()).toBe(true);
		expect(changed).not.toHaveBeenCalled();
	});
});
