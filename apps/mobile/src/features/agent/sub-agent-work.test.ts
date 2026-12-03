// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { clearKept } from "@maxhq/shared/agent-view/kept";

import { keepWork, lastWork, readsOwnTimeline } from "./sub-agent-work";

afterEach(() => clearKept());

describe("readsOwnTimeline", () => {
	it("reads the timeline while the sub-agent runs", () => {
		expect(readsOwnTimeline("running", false)).toBe(true);
		expect(readsOwnTimeline("waiting", false)).toBe(true);
		expect(readsOwnTimeline("pending", false)).toBe(true);
	});

	it("leaves a finished sub-agent's timeline shut until its report shows", () => {
		expect(readsOwnTimeline("completed", false)).toBe(false);
		expect(readsOwnTimeline("failed", false)).toBe(false);
		expect(readsOwnTimeline("completed", true)).toBe(true);
	});
});

describe("lastWork", () => {
	it("counts nothing for a card that never read its timeline", () => {
		expect(lastWork("card")).toEqual({ tools: null, partial: false, now: null });
	});

	it("gives back what the card last counted, without the step it was on", () => {
		keepWork("card", { tools: 3, partial: false, now: "src/main.rs" });
		expect(lastWork("card")).toEqual({ tools: 3, partial: false, now: null });
		keepWork("card", { tools: 5, partial: true, now: null });
		expect(lastWork("card")).toEqual({ tools: 5, partial: true, now: null });
		expect(lastWork("other")).toEqual({ tools: null, partial: false, now: null });
	});

	it("keeps an earlier count when the timeline opens again without its items yet", () => {
		keepWork("card", { tools: 4, partial: false, now: null });
		keepWork("card", { tools: null, partial: false, now: null });
		expect(lastWork("card").tools).toBe(4);
	});
});
