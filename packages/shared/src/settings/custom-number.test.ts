// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { expiryOptions, fallbackOptions, promptPrefsOf } from "../actions/settings";
import {
	addTime,
	CUSTOM,
	LATER_PRESETS,
	MOST_LATER,
	RANGES,
	rangeHint,
	removeTime,
	timesToAdd,
	typedWhole,
	unitLabel,
	withCustom,
} from "./custom-number";

describe("typed values", () => {
	it("takes a whole number in range and nothing else", () => {
		expect(typedWhole(" 45 ", RANGES.fallback, 5)).toBe(45);
		expect(typedWhole("0", RANGES.fallback, 5)).toBeNull();
		expect(typedWhole("1441", RANGES.fallback, 5)).toBeNull();
		expect(typedWhole("1.5", RANGES.fallback, 5)).toBeNull();
		expect(typedWhole("-3", RANGES.expiry, 5)).toBeNull();
		expect(typedWhole("", RANGES.hold, 5)).toBeNull();
		expect(typedWhole("0", RANGES.expiry, 5)).toBe(0);
		expect(typedWhole("1", RANGES.check, 5)).toBeNull();
		expect(typedWhole("301", RANGES.check, 5)).toBeNull();
		expect(typedWhole("10", RANGES.maxOpen, 5)).toBe(10);
		expect(typedWhole("11", RANGES.maxOpen, 5)).toBeNull();
	});

	it("closes an action after a month at most, and keeps a longer time saved before", () => {
		expect(RANGES.expiry.high).toBe(720);
		expect(typedWhole("8760", RANGES.expiry, 72)).toBeNull();
		expect(typedWhole("8760", RANGES.expiry, 8760)).toBe(8760);
		// It shows as what it is, among the presets.
		expect(expiryOptions(8760).map((option) => option.label)).toContain("365 days");
	});

	it("keeps each range inside what maxd takes", () => {
		expect(RANGES.fallback.high).toBe(1440);
		expect(RANGES.hold.high).toBe(300);
		expect([RANGES.check.low, RANGES.check.high]).toEqual([2, 300]);
		expect([RANGES.maxOpen.low, RANGES.maxOpen.high]).toEqual([1, 10]);
		expect(RANGES.secret.low).toBe(1);
		expect(RANGES.remember.low).toBe(1);
		expect(RANGES.reminder.low).toBe(1);
		// The app keeps a pulse of up to a day and Later's times past 0.
		expect(RANGES.pulse).toMatchObject({ low: 0, high: 1440 });
		expect(RANGES.later.low).toBe(1);
	});

	it("labels the field by its unit and says its range", () => {
		expect(unitLabel("minutes", "Pulse")).toBe("Minutes");
		expect(unitLabel("seconds", "Check")).toBe("Seconds");
		expect(unitLabel("count", "Open actions per agent")).toBe("Open actions per agent");
		expect(rangeHint(RANGES.hold)).toBe("A whole number from 0 to 300.");
	});

	it("offers Custom… after the presets", () => {
		const options = withCustom(fallbackOptions(30));
		expect(options.at(-1)).toEqual({ value: CUSTOM, label: "Custom…" });
		expect(options.slice(0, -1).map((option) => option.value)).toEqual([
			"10",
			"15",
			"30",
			"60",
			"120",
		]);
	});
});

describe("lists of times", () => {
	it("adds a time in order, once, up to the most it holds", () => {
		expect(addTime([30, 240], 60, 8)).toEqual([30, 60, 240]);
		expect(addTime([30, 240], 30, 8)).toEqual([30, 240]);
		expect(addTime([15, 60], 5, 2)).toEqual([15, 60]);
	});

	it("removes a time and offers only the presets it doesn't have", () => {
		expect(removeTime([15, 60, 180], 60)).toEqual([15, 180]);
		expect(timesToAdd(LATER_PRESETS, [15, 60, 180])).toEqual([5, 10, 30, 120, 240, 480]);
	});

	it("holds as many Later times as the app keeps", () => {
		const full = [5, 15, 30, 60, 120, 180];
		expect(full).toHaveLength(MOST_LATER);
		expect(addTime(full, 240, MOST_LATER)).toEqual(full);
		expect(promptPrefsOf({ laterMinutes: full }).laterMinutes).toEqual(full);
	});
});
