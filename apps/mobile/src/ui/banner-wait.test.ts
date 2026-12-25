// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { BANNER_WAIT_MS, createBannerWait } from "./banner-wait";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("says nothing while the links come back in time", () => {
	const wait = createBannerWait();
	wait.without(true);
	vi.advanceTimersByTime(BANNER_WAIT_MS - 1);
	expect(wait.over.getState()).toBe(false);
	wait.without(false);
	vi.advanceTimersByTime(BANNER_WAIT_MS);
	expect(wait.over.getState()).toBe(false);
});

it("is over once the phone went without a device long enough, and stays so on every screen", () => {
	const wait = createBannerWait();
	wait.without(true);
	vi.advanceTimersByTime(BANNER_WAIT_MS);
	expect(wait.over.getState()).toBe(true);
	// The banner of the next screen says the same thing again.
	wait.without(true);
	expect(wait.over.getState()).toBe(true);
	wait.without(false);
	expect(wait.over.getState()).toBe(false);
});

it("gives the links their moment again each time the app comes back", () => {
	const wait = createBannerWait();
	// They close just after the app leaves the screen, which must not count.
	wait.onScreen(false);
	wait.without(true);
	vi.advanceTimersByTime(60_000);
	expect(wait.over.getState()).toBe(false);
	wait.onScreen(true);
	vi.advanceTimersByTime(BANNER_WAIT_MS - 1);
	expect(wait.over.getState()).toBe(false);
	vi.advanceTimersByTime(1);
	expect(wait.over.getState()).toBe(true);
});
