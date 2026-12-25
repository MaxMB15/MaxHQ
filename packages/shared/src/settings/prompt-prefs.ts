// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the Prompts settings work out on every client: a typed color,
// whether a group still has its defaults, so Reset to default has something
// to do only when it doesn't, and the hours of a morning to pick from.

import { DEFAULT_PROMPT_PREFS, type PromptColor, type PromptPrefs } from "../actions/settings";
import type { Option } from "../new-agent/spec";
import { formatClock } from "../status/format";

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
