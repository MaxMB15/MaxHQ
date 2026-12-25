// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Numbers you type in Settings in place of a preset, the same on every
// client: the range each one takes, Custom… after a picker's presets, what
// you typed as a number, and the lists of times you add to and take from.

import {
	ATTACHMENT_MAX_DAYS,
	FINISHED_MINUTES_MAX,
	PIPELINE_DAYS_MAX,
	REMEMBER_DAYS_MAX,
	REMEMBERED_ADDRESSES_MAX,
	REPEAT_ALERT_MAX_MINUTES,
	RUN_GATE_EVERY_MAX,
	RUN_GATE_EVERY_MIN,
	WORKFLOW_QUIET_MAX_MINUTES,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { MAX_RESTART_IDLE_MINUTES } from "./cli-updates";

/** The picker value of Custom…, which opens a field instead of setting a value. */
export const CUSTOM = "custom";

/** What a typed value counts. */
export type Unit = "minutes" | "hours" | "days" | "seconds" | "addresses" | "requests" | "count";

/** The whole numbers a typed value may be, in its unit. */
export type Range = { readonly unit: Unit; readonly low: number; readonly high: number };

const WEEK = 7 * 24 * 60;

/**
 * The range each setting takes when typed, the same on every client. The
 * device's maxd brings what it gets into range anyway; these keep a typo
 * from reaching it.
 */
export const RANGES = {
	reminder: { unit: "minutes", low: 1, high: WEEK },
	fallback: { unit: "minutes", low: 1, high: 24 * 60 },
	fallbackReminder: { unit: "minutes", low: 0, high: 24 * 60 },
	expiry: { unit: "hours", low: 0, high: 30 * 24 },
	hold: { unit: "seconds", low: 0, high: 300 },
	secret: { unit: "hours", low: 1, high: 30 * 24 },
	check: { unit: "seconds", low: 2, high: 300 },
	maxOpen: { unit: "count", low: 1, high: 10 },
	remember: { unit: "hours", low: 1, high: 30 * 24 },
	pulse: { unit: "minutes", low: 0, high: 24 * 60 },
	later: { unit: "minutes", low: 1, high: WEEK },
	repeatAlert: { unit: "minutes", low: 1, high: REPEAT_ALERT_MAX_MINUTES },
	workflowQuiet: { unit: "minutes", low: 1, high: WORKFLOW_QUIET_MAX_MINUTES },
	rememberedDays: { unit: "days", low: 1, high: REMEMBER_DAYS_MAX },
	rememberedCount: { unit: "addresses", low: 1, high: REMEMBERED_ADDRESSES_MAX },
	gateEvery: { unit: "seconds", low: RUN_GATE_EVERY_MIN, high: RUN_GATE_EVERY_MAX },
	gateFinished: { unit: "minutes", low: 0, high: FINISHED_MINUTES_MAX },
	attachmentDays: { unit: "days", low: 1, high: ATTACHMENT_MAX_DAYS },
	restartIdle: { unit: "minutes", low: 1, high: MAX_RESTART_IDLE_MINUTES },
	pipelineDays: { unit: "days", low: 0, high: PIPELINE_DAYS_MAX },
} as const satisfies Record<string, Range>;

/** The most reminders a device keeps. */
export const MOST_REMINDERS = 8;

/** The most times Later offers, as the app keeps them. */
export const MOST_LATER = 6;

/** The times Later may offer, in minutes, to add from. */
export const LATER_PRESETS = [5, 10, 15, 30, 60, 120, 180, 240, 480] as const;

/**
 * What you typed as a whole number in `range`, or null when it isn't one.
 * `now`, the value the setting has, counts too: one saved before the range
 * got smaller keeps working until you change it.
 */
export const typedWhole = (text: string, range: Range, now: number): number | null => {
	const trimmed = text.trim();
	if (!/^\d{1,6}$/.test(trimmed)) return null;
	const value = Number(trimmed);
	return value === now || (value >= range.low && value <= range.high) ? value : null;
};

/** The unit after a field, such as "minutes", or nothing for a plain number. */
export const unitText = (unit: Unit): string | null => {
	switch (unit) {
		case "minutes":
			return t("minutes");
		case "hours":
			return t("hours");
		case "days":
			return t("days");
		case "seconds":
			return t("seconds");
		case "addresses":
			return t("addresses");
		case "requests":
			return t("requests");
		case "count":
			return null;
	}
};

/** The label over a field: its unit, or `count` for a plain number. */
export const unitLabel = (unit: Unit, count: string): string => {
	const text = unitText(unit);
	return text === null ? count : text.charAt(0).toLocaleUpperCase() + text.slice(1);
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
