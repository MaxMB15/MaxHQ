// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Prompts page and a device's Actions card work out without React
// Native: the range each typed value takes, Custom… beside each picker's
// presets, the lists of times you add to and take from, a typed color, and
// whether a group still has its defaults, so Reset to default shows only
// when it has something to do.

import { t } from "@maxhq/shared/i18n";

import {
	DEFAULT_PROMPT_PREFS,
	type PromptColor,
	type PromptPrefs,
} from "@maxhq/shared/actions/settings";
import type { Option } from "@maxhq/shared/new-agent/spec";
import { formatClock } from "@maxhq/shared/status/format";

/** The picker value of Custom…, which opens a field instead of setting a value. */
export const CUSTOM = "custom";

/** What a typed value counts. */
export type Unit = "minutes" | "hours" | "days" | "seconds" | "count";

/** The whole numbers a typed value may be, in its unit. */
export type Range = { readonly unit: Unit; readonly low: number; readonly high: number };

/**
 * The range each setting takes when typed. The device's maxd brings what it
 * gets into range anyway; these keep a typo from reaching it, and stop
 * where a longer time stops making sense, such as a reminder after the
 * action closed.
 */
export const RANGES = {
	reminder: { unit: "minutes", low: 1, high: 7 * 24 * 60 },
	fallback: { unit: "minutes", low: 1, high: 24 * 60 },
	fallbackReminder: { unit: "minutes", low: 0, high: 120 },
	expiry: { unit: "hours", low: 0, high: 30 * 24 },
	hold: { unit: "seconds", low: 0, high: 300 },
	secret: { unit: "hours", low: 1, high: 30 * 24 },
	check: { unit: "seconds", low: 2, high: 300 },
	maxOpen: { unit: "count", low: 1, high: 10 },
	remember: { unit: "hours", low: 1, high: 30 * 24 },
	pulse: { unit: "minutes", low: 0, high: 24 * 60 },
	later: { unit: "minutes", low: 1, high: 24 * 60 },
} as const satisfies Record<string, Range>;

/** The most reminders a device keeps. */
export const MOST_REMINDERS = 8;

/** The most times Later offers, as the app keeps them. */
export const MOST_LATER = 6;

/** The times Later may offer, in minutes, to add from. */
export const LATER_PRESETS = [5, 15, 30, 60, 120, 180, 240, 480] as const;

/** What you typed as a whole number in `range`, or null when it isn't one. */
export const typedWhole = (text: string, range: Range): number | null => {
	const trimmed = text.trim();
	if (!/^\d{1,6}$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return value >= range.low && value <= range.high ? value : null;
};

/** The label over a Custom… field: its unit, or `count` for a plain number. */
export const unitLabel = (unit: Unit, count: string): string => {
	switch (unit) {
		case "minutes":
			return t("Minutes");
		case "hours":
			return t("Hours");
		case "days":
			return t("Days");
		case "seconds":
			return t("Seconds");
		case "count":
			return count;
	}
};

/** What a Custom… field says under it, the same whether or not what you typed fits. */
export const rangeHint = (range: Range): string =>
	t("A whole number from {{low, number}} to {{high, number}}.", {
		low: range.low,
		high: range.high,
	});

/** A picker's options with Custom… at the end. */
export const withCustom = (options: readonly Option[]): Option[] => [
	...options,
	{ value: CUSTOM, label: t("Custom…") },
];

/** A list of minutes with `minutes` in it, shortest first, at most `most` long. */
export const addTime = (times: readonly number[], minutes: number, most: number): number[] =>
	times.includes(minutes) || times.length >= most
		? [...times]
		: [...times, minutes].sort((a, b) => a - b);

/** A list of minutes without `minutes`. */
export const removeTime = (times: readonly number[], minutes: number): number[] =>
	times.filter((each) => each !== minutes);

/** The presets a list doesn't have yet, to add from. */
export const timesToAdd = (presets: readonly number[], times: readonly number[]): number[] =>
	presets.filter((minutes) => !times.includes(minutes));

/** Whether a picked color is one you typed rather than a swatch. */
export const isCustomColor = (picked: PromptColor): picked is `#${string}` =>
	picked.startsWith("#");

/** A color you typed as `#rrggbb`, with or without the `#`, or null for anything else. */
export const typedColor = (text: string): PromptColor | null => {
	const trimmed = text.trim();
	const hex = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
	return /^#[0-9a-fA-F]{6}$/.test(hex) ? (hex.toLowerCase() as PromptColor) : null;
};

/** Whether both colors are the defaults. */
export const defaultColors = (prefs: PromptPrefs): boolean =>
	prefs.question === DEFAULT_PROMPT_PREFS.question &&
	prefs.action === DEFAULT_PROMPT_PREFS.action;

/** Whether the pulse, Later's times and the morning hour are the defaults. */
export const defaultTiming = (prefs: PromptPrefs): boolean =>
	prefs.pulseMinutes === DEFAULT_PROMPT_PREFS.pulseMinutes &&
	prefs.morningHour === DEFAULT_PROMPT_PREFS.morningHour &&
	prefs.laterMinutes.length === DEFAULT_PROMPT_PREFS.laterMinutes.length &&
	prefs.laterMinutes.every((minutes, at) => DEFAULT_PROMPT_PREFS.laterMinutes[at] === minutes);

/** The change that puts the colors back. */
export const COLORS_RESET: Partial<PromptPrefs> = {
	question: DEFAULT_PROMPT_PREFS.question,
	action: DEFAULT_PROMPT_PREFS.action,
};

/** The change that puts the timing back. */
export const TIMING_RESET: Partial<PromptPrefs> = {
	pulseMinutes: DEFAULT_PROMPT_PREFS.pulseMinutes,
	laterMinutes: DEFAULT_PROMPT_PREFS.laterMinutes,
	morningHour: DEFAULT_PROMPT_PREFS.morningHour,
};

/** The hours of a morning to pick from, each as a clock in the interface's language. */
export const hourOptions = (): Option[] =>
	Array.from({ length: 24 }, (_, hour) => ({
		value: String(hour),
		label: formatClock(new Date(2026, 0, 1, hour).getTime()),
	}));
