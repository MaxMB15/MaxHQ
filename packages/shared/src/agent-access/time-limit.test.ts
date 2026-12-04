// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { formatClock } from "../status/format";

import {
	allowForId,
	allowForLabel,
	DEFAULT_TIME_LIMIT,
	durationLabel,
	endsAtLine,
	FOR_HOUR_ID,
	inTimeLimitBounds,
	MAX_TIME_LIMIT,
	MIN_TIME_LIMIT,
	minutesOfId,
	presetOf,
	TIME_LIMIT_PRESETS,
	timeLimitAnswer,
	timeLimitDraft,
	timeLimitEnd,
	timeLimitFrom,
} from "./time-limit";

const NOW = new Date(2026, 11, 4, 14, 42).getTime();

describe("time limit presets and bounds", () => {
	it("offers 15 min, 1 h, 4 h and 1 day, and starts at 1 h", () => {
		expect(TIME_LIMIT_PRESETS).toEqual([15, 60, 240, 1440]);
		expect(DEFAULT_TIME_LIMIT).toBe(60);
		expect(TIME_LIMIT_PRESETS.map(durationLabel)).toEqual(["15 min", "1 h", "4 h", "1 day"]);
	});

	it("takes 1 minute to 30 days, in whole minutes", () => {
		expect(MIN_TIME_LIMIT).toBe(1);
		expect(MAX_TIME_LIMIT).toBe(30 * 24 * 60);
		expect(inTimeLimitBounds(1)).toBe(true);
		expect(inTimeLimitBounds(MAX_TIME_LIMIT)).toBe(true);
		expect(inTimeLimitBounds(0)).toBe(false);
		expect(inTimeLimitBounds(MAX_TIME_LIMIT + 1)).toBe(false);
		expect(inTimeLimitBounds(1.5)).toBe(false);
	});
});

describe("time limit answers", () => {
	it("answers with allow_for and the minutes, as maxd takes it", () => {
		expect(allowForId(90)).toBe("allow_for:90");
		expect(FOR_HOUR_ID).toBe("allow_for:60");
		expect(timeLimitAnswer(15)).toEqual({ type: "option", id: "allow_for:15" });
	});

	it("reads the minutes back only within the bounds", () => {
		expect(minutesOfId("allow_for:60")).toBe(60);
		expect(minutesOfId("allow_for:0")).toBeNull();
		expect(minutesOfId(`allow_for:${MAX_TIME_LIMIT + 1}`)).toBeNull();
		expect(minutesOfId("allow_for:1e3")).toBeNull();
		expect(minutesOfId("allow_once")).toBeNull();
	});
});

describe("time limit labels", () => {
	it("words a time in days, hours and minutes", () => {
		expect(durationLabel(1)).toBe("1 min");
		expect(durationLabel(90)).toBe("1 h 30 min");
		expect(durationLabel(2 * 1440 + 4 * 60)).toBe("2 days 4 h");
		expect(durationLabel(1440 + 5)).toBe("1 day 5 min");
		expect(durationLabel(MAX_TIME_LIMIT)).toBe("30 days");
	});

	it("labels the confirm button by the choice", () => {
		expect(allowForLabel(60)).toBe("Allow for 1 h");
		expect(allowForLabel(15)).toBe("Allow for 15 min");
		expect(allowForLabel(1440)).toBe("Allow for 1 day");
	});

	it("says when it ends", () => {
		expect(timeLimitEnd(60, NOW)).toBe(NOW + 60 * 60_000);
		expect(endsAtLine(60, NOW)).toBe(`Ends at ${formatClock(NOW + 60 * 60_000)}`);
	});
});

describe("time limit field", () => {
	it("starts at 1 h and shows a preset in hours and minutes", () => {
		expect(timeLimitDraft()).toEqual({ hours: "1", minutes: "0" });
		expect(timeLimitDraft(15)).toEqual({ hours: "0", minutes: "15" });
		expect(timeLimitDraft(1440)).toEqual({ hours: "24", minutes: "0" });
	});

	it("reads the field within the bounds", () => {
		expect(timeLimitFrom({ hours: "1", minutes: "30" })).toEqual({ ok: 90 });
		expect(timeLimitFrom({ hours: "", minutes: "5" })).toEqual({ ok: 5 });
		expect(timeLimitFrom({ hours: "0", minutes: "0" })).toEqual({
			error: "Pick a time from 1 minute to 30 days.",
		});
		expect(timeLimitFrom({ hours: "721", minutes: "0" })).toEqual({
			error: "Pick a time from 1 minute to 30 days.",
		});
		expect(timeLimitFrom({ hours: "1.5", minutes: "" })).toEqual({
			error: "Use whole numbers.",
		});
		expect(timeLimitFrom({ hours: "-1", minutes: "" })).toEqual({
			error: "Use whole numbers.",
		});
	});

	it("knows which quick pick the field shows", () => {
		expect(presetOf(timeLimitDraft(240))).toBe(240);
		expect(presetOf({ hours: "0", minutes: "60" })).toBe(60);
		expect(presetOf({ hours: "2", minutes: "0" })).toBeNull();
		expect(presetOf({ hours: "x", minutes: "0" })).toBeNull();
	});
});
