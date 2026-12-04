// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { timeLimitDraft } from "@maxhq/shared/agent-access/time-limit";

import { timeLimitShown } from "./time-limit";

const NOW = new Date(2026, 11, 4, 14, 12).getTime();

describe("timeLimitShown", () => {
	it("opens at an hour, with its quick pick marked and when it ends", () => {
		const shown = timeLimitShown(timeLimitDraft(), NOW);
		expect(shown.picks.map((p) => [p.minutes, p.label, p.picked])).toEqual([
			[15, "15 min", false],
			[60, "1 h", true],
			[240, "4 h", false],
			[1440, "1 day", false],
		]);
		expect(shown.confirm).toBe("Allow for 1 h");
		expect(shown.ends).toMatch(/^Ends at /);
		expect(shown.error).toBeNull();
		expect(shown.answer).toEqual({ type: "option", id: "allow_for:60" });
	});

	it("answers with the time typed in hours and minutes", () => {
		const shown = timeLimitShown({ hours: "1", minutes: "30" }, NOW);
		expect(shown.picks.some((p) => p.picked)).toBe(false);
		expect(shown.confirm).toBe("Allow for 1 h 30 min");
		expect(shown.answer).toEqual({ type: "option", id: "allow_for:90" });
		expect(timeLimitShown(timeLimitDraft(15), NOW).answer).toEqual({
			type: "option",
			id: "allow_for:15",
		});
	});

	it("says why it can't confirm a time maxd won't take", () => {
		const none = timeLimitShown({ hours: "0", minutes: "0" }, NOW);
		expect(none).toMatchObject({
			answer: null,
			confirm: null,
			ends: null,
			error: "Pick a time from 1 minute to 30 days.",
		});
		expect(timeLimitShown({ hours: "721", minutes: "" }, NOW).error).toBe(
			"Pick a time from 1 minute to 30 days."
		);
		expect(timeLimitShown({ hours: "1.5", minutes: "" }, NOW)).toMatchObject({
			answer: null,
			error: "Use whole numbers.",
		});
	});
});
