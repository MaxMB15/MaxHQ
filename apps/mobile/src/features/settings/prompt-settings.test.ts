// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPT_PREFS, promptPrefsOf } from "@maxhq/shared/actions/settings";
import { fallbackOptions } from "@maxhq/shared/actions/settings";

import {
	addTime,
	COLORS_RESET,
	CUSTOM,
	defaultColors,
	defaultTiming,
	hourOptions,
	isCustomColor,
	LATER_PRESETS,
	MOST_LATER,
	RANGES,
	rangeHint,
	removeTime,
	TIMING_RESET,
	timesToAdd,
	typedColor,
	typedWhole,
	unitLabel,
	withCustom,
} from "./prompt-settings";

describe("typed values", () => {
	it("takes a whole number in range and nothing else", () => {
		expect(typedWhole(" 45 ", RANGES.fallback)).toBe(45);
		expect(typedWhole("0", RANGES.fallback)).toBeNull();
		expect(typedWhole("1441", RANGES.fallback)).toBeNull();
		expect(typedWhole("1.5", RANGES.fallback)).toBeNull();
		expect(typedWhole("-3", RANGES.expiry)).toBeNull();
		expect(typedWhole("", RANGES.hold)).toBeNull();
		expect(typedWhole("0", RANGES.expiry)).toBe(0);
		expect(typedWhole("1", RANGES.check)).toBeNull();
		expect(typedWhole("301", RANGES.check)).toBeNull();
		expect(typedWhole("10", RANGES.maxOpen)).toBe(10);
		expect(typedWhole("11", RANGES.maxOpen)).toBeNull();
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
		expect(timesToAdd(LATER_PRESETS, [15, 60, 180])).toEqual([5, 30, 120, 240, 480]);
	});

	it("holds as many Later times as the app keeps", () => {
		const full = [5, 15, 30, 60, 120, 180];
		expect(full).toHaveLength(MOST_LATER);
		expect(addTime(full, 240, MOST_LATER)).toEqual(full);
		expect(promptPrefsOf({ laterMinutes: full }).laterMinutes).toEqual(full);
	});
});

describe("colors", () => {
	it("takes a typed #rrggbb with or without its #", () => {
		expect(typedColor("#A07CF0")).toBe("#a07cf0");
		expect(typedColor(" 3fb37f ")).toBe("#3fb37f");
		expect(typedColor("#abc")).toBeNull();
		expect(typedColor("orange")).toBeNull();
		expect(typedColor("#12345g")).toBeNull();
	});

	it("tells a typed color from a swatch", () => {
		expect(isCustomColor("#a07cf0")).toBe(true);
		expect(isCustomColor("orange")).toBe(false);
	});
});

describe("defaults", () => {
	it("knows when each card has its defaults, and resets to them", () => {
		expect(defaultColors(DEFAULT_PROMPT_PREFS)).toBe(true);
		expect(defaultTiming(DEFAULT_PROMPT_PREFS)).toBe(true);
		const changed = promptPrefsOf({
			question: "blue",
			action: "#123456",
			pulseMinutes: 5,
			laterMinutes: [10],
			morningHour: 7,
		});
		expect(defaultColors(changed)).toBe(false);
		expect(defaultTiming(changed)).toBe(false);
		// Each reset puts back only its own card.
		const colorsBack = { ...changed, ...COLORS_RESET };
		expect(defaultColors(colorsBack)).toBe(true);
		expect(defaultTiming(colorsBack)).toBe(false);
		const timingBack = { ...changed, ...TIMING_RESET };
		expect(defaultTiming(timingBack)).toBe(true);
		expect(defaultColors(timingBack)).toBe(false);
	});

	it("offers each hour of the day as a clock", () => {
		const hours = hourOptions();
		expect(hours).toHaveLength(24);
		expect(hours[0]!.value).toBe("0");
		expect(hours[9]!.value).toBe("9");
		expect(hours[9]!.label).toMatch(/9/);
	});
});
