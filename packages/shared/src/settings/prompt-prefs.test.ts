// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEFAULT_PROMPT_PREFS, promptPrefsOf } from "../actions/settings";
import {
	COLORS_RESET,
	defaultColors,
	defaultTiming,
	hourOptions,
	isCustomColor,
	TIMING_RESET,
	typedColor,
} from "./prompt-prefs";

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
