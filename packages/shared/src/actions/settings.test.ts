// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { ACTION_DEFAULTS } from "../bindings";

import {
	actionSettingsChange,
	DEFAULT_ACTION_SETTINGS,
	DEFAULT_PROMPT_PREFS,
	expiryOptions,
	filledActionSettings,
	holdOptions,
	isDefaultActionSettings,
	promptColorIn,
	promptColorVars,
	promptPrefsOf,
	remindersText,
	sameActionSettings,
} from "./settings";

describe("action settings", () => {
	it("default to what maxd does", () => {
		expect(DEFAULT_ACTION_SETTINGS).toEqual({
			reminders: [30, 240],
			fallback_minutes: 30,
			fallback_reminder_minutes: 5,
			expiry_hours: 72,
			hold_seconds: 60,
			secret_hours: 24,
			check_seconds: 5,
			max_open: 3,
			remember_hours: 12,
		});
		expect(ACTION_DEFAULTS.reminders).toEqual([30, 240]);
		expect(filledActionSettings(undefined)).toEqual(DEFAULT_ACTION_SETTINGS);
		expect(isDefaultActionSettings(filledActionSettings({ reminders: [30, 240] }))).toBe(true);
	});

	it("fill in what a device leaves out, and compare", () => {
		const kept = filledActionSettings({ reminders: [], expiry_hours: 0 });
		expect(kept.reminders).toEqual([]);
		expect(kept.expiry_hours).toBe(0);
		expect(kept.hold_seconds).toBe(60);
		expect(sameActionSettings(kept, DEFAULT_ACTION_SETTINGS)).toBe(false);
		expect(actionSettingsChange(kept)).toEqual({ field: "actions", value: kept });
	});

	it("word reminders and offer presets with the value set elsewhere", () => {
		expect(remindersText([30, 240])).toBe("After 30 minutes and 4 hours");
		expect(remindersText([60])).toBe("After 1 hour");
		expect(remindersText([])).toBe("None");
		expect(expiryOptions(72).map((option) => option.label)).toEqual([
			"Never",
			"24 hours",
			"3 days",
			"7 days",
		]);
		expect(holdOptions(45).map((option) => option.value)).toEqual([
			"0",
			"30",
			"45",
			"60",
			"120",
			"300",
		]);
	});
});

describe("prompt colors", () => {
	it("default to today's green for questions and orange for actions", () => {
		expect(promptPrefsOf(undefined)).toEqual(DEFAULT_PROMPT_PREFS);
		expect(promptColorVars(DEFAULT_PROMPT_PREFS, "dark")).toEqual({
			"--prompt-question": "#3fb37f",
			"--prompt-action": "#f27b35",
		});
		expect(promptColorVars(DEFAULT_PROMPT_PREFS, "light")["--prompt-action"]).toBe("#c25100");
	});

	it("read a stored choice and keep a custom color in both themes", () => {
		const prefs = promptPrefsOf({
			question: "blue",
			action: "#AA33CC",
			pulseMinutes: 5,
			laterMinutes: [60, 15, 15, -1],
			morningHour: 8,
		});
		expect(prefs.question).toBe("blue");
		expect(prefs.action).toBe("#aa33cc");
		expect(prefs.laterMinutes).toEqual([15, 60]);
		expect(promptColorIn(prefs.action, "light")).toBe("#aa33cc");
		expect(promptPrefsOf({ question: "plaid", pulseMinutes: -3 })).toEqual(
			DEFAULT_PROMPT_PREFS
		);
	});
});
