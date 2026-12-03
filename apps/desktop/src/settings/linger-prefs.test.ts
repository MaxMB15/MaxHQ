// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The module as a fresh start of the app loads it. */
const start = () => import("./linger-prefs");

beforeEach(() => {
	localStorage.clear();
	vi.resetModules();
});

describe("the hidden conversations setting on this computer", () => {
	it("waits ten minutes until you pick", async () => {
		const { useLingerMinutes, useLingerMs } = await start();
		expect(renderHook(() => useLingerMinutes()).result.current).toBe(10);
		expect(renderHook(() => useLingerMs()).result.current).toBe(600_000);
	});

	it("keeps a pick, and reads it back after a restart", async () => {
		const { LINGER_KEY, setLinger, useLingerMs } = await start();
		const hook = renderHook(() => useLingerMs());
		act(() => setLinger(2));
		expect(hook.result.current).toBe(120_000);
		expect(localStorage.getItem(LINGER_KEY)).toBe("2");

		vi.resetModules();
		const again = await start();
		expect(renderHook(() => again.useLingerMinutes()).result.current).toBe(2);
	});

	it("keeps hidden panes for good with Never", async () => {
		const { setLinger, useLingerMs } = await start();
		const hook = renderHook(() => useLingerMs());
		act(() => setLinger(0));
		expect(hook.result.current).toBeNull();
	});

	it("takes up the pick another window saves, until it stops", async () => {
		const { LINGER_KEY, useLingerMinutes, watchLinger } = await start();
		const hook = renderHook(() => useLingerMinutes());
		const saved = (newValue: string) =>
			act(() => {
				window.dispatchEvent(new StorageEvent("storage", { key: LINGER_KEY, newValue }));
			});
		const stop = watchLinger();
		saved("30");
		expect(hook.result.current).toBe(30);
		stop();
		saved("5");
		expect(hook.result.current).toBe(30);
	});
});
