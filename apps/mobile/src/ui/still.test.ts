// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createStill, STILL_MS } from "./still";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const card = () => {
	const state = { still: false };
	const still = createStill((now) => {
		state.still = now;
	});
	return { state, ...still };
};

it("takes taps once a new card has stood for half a second", () => {
	const { state, laid } = card();
	laid(120);
	vi.advanceTimersByTime(STILL_MS - 1);
	expect(state.still).toBe(false);
	vi.advanceTimersByTime(1);
	expect(state.still).toBe(true);
});

it("takes none for half a second after the card above it goes", () => {
	const { state, laid } = card();
	laid(260);
	vi.advanceTimersByTime(STILL_MS);
	laid(40);
	expect(state.still).toBe(false);
	// Moving on, as when the one above first gets shorter and then goes.
	vi.advanceTimersByTime(STILL_MS - 100);
	laid(0);
	vi.advanceTimersByTime(STILL_MS - 100);
	expect(state.still).toBe(false);
	vi.advanceTimersByTime(100);
	expect(state.still).toBe(true);
});

it("keeps taking taps when only its height changes or it moves a hair", () => {
	const { state, laid } = card();
	laid(40);
	vi.advanceTimersByTime(STILL_MS);
	laid(40);
	laid(43);
	expect(state.still).toBe(true);
});

it("says nothing once the card is gone", () => {
	const { state, laid, stop } = card();
	laid(0);
	stop();
	vi.advanceTimersByTime(STILL_MS);
	expect(state.still).toBe(false);
});
