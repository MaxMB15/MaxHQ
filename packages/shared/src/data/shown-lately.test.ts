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
