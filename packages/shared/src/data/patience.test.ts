// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LINK_PATIENCE_MS, RETRY_MS, withPatience } from "./patience";
import type { ActionResult } from "./source";

const DONE: ActionResult = { status: "ok", data: { status: "done" } };
const DOWN: ActionResult = { status: "error", error: { kind: "not_connected", device: "devbox" } };

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("withPatience", () => {
	it("sends once the link is up, and only once", async () => {
		let up = false;
		const send = vi.fn(async () => (up ? DONE : DOWN));
		const sent = withPatience(send);
		await vi.advanceTimersByTimeAsync(3 * RETRY_MS);
		expect(send).toHaveBeenCalledTimes(4);
		up = true;
		await vi.advanceTimersByTimeAsync(RETRY_MS);
		expect(await sent).toEqual(DONE);
		await vi.advanceTimersByTimeAsync(LINK_PATIENCE_MS);
		expect(send).toHaveBeenCalledTimes(5);
	});

	it("never sends again what may have arrived", async () => {
		const quiet: ActionResult = {
			status: "error",
			error: { kind: "failed", message: "devbox didn't answer in time" },
		};
		const send = vi.fn(async () => quiet);
		expect(await withPatience(send)).toEqual(quiet);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("gives up after a while, with why", async () => {
		const sent = withPatience(async () => DOWN);
		await vi.advanceTimersByTimeAsync(LINK_PATIENCE_MS);
		expect(await sent).toEqual(DOWN);
	});

	it("doesn't send any more once the phone slept through the wait", async () => {
		let wake!: () => void;
		const send = vi.fn(async (): Promise<ActionResult> => DOWN);
		const sent = withPatience(send, { wait: () => new Promise((done) => (wake = done)) });
		await vi.advanceTimersByTimeAsync(0);
		vi.setSystemTime(Date.now() + 3_600_000);
		send.mockResolvedValue(DONE);
		wake();
		expect(await sent).toEqual(DOWN);
		expect(send).toHaveBeenCalledTimes(1);
	});
});
