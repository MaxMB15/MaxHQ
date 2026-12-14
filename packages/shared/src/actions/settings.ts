// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The settings for actions agents ask you to do. The clocks maxd acts on
// live with each device's settings, as the other per-device defaults do:
// the reminders, an optional action's fallback, a required one's expiry,
// the hold for a quick answer, a secret's life, how often a check looks,
// how many may be open and how long a keyed one is remembered. A `maxd`
// from before actions keeps none, and each reads as its default here.
// What only shows, the prompt colors, how long a row pulses and what
// Later offers, are the app's own, kept as the theme is.

import {
	ACTION_DEFAULTS,
	ACTIONS_SINCE,
	type ActionSettings,
	type DeviceId,
	type DeviceSettingChange,
} from "../bindings";
import { t } from "../i18n";
import type { Option } from "../new-agent/spec";
import { minuteOptions, minutesText } from "../settings/minutes";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether the maxd on `device` serves actions, so their answers and settings reach it. */
export const takesActions = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= ACTIONS_SINCE;
};

/** What maxd does with actions, with its defaults filled in. */
export type ActionFields = Required<ActionSettings>;

/** The defaults, as maxd has them. */
export const DEFAULT_ACTION_SETTINGS: ActionFields = {
	...ACTION_DEFAULTS,
	reminders: [...ACTION_DEFAULTS.reminders],
};

/** The device's settings for actions, with the defaults for any it leaves out. */
export const actionSettingsOf = (view: ViewState, device: DeviceId): ActionFields =>
	filledActionSettings(view.tables.device_settings.get(device)?.actions);

/** Settings as a device sent them, with the defaults for what's missing. */
export const filledActionSettings = (kept: ActionSettings | null | undefined): ActionFields => ({
	...DEFAULT_ACTION_SETTINGS,
	...(kept ?? {}),
	reminders: [...(kept?.reminders ?? DEFAULT_ACTION_SETTINGS.reminders)],
});

/** Whether a device's `maxd` keeps settings for actions. */
export const keepsActionSettings = (view: ViewState, device: DeviceId): boolean =>
	takesActions(view, device);

/** Whether two sets say the same. */
export const sameActionSettings = (a: ActionFields, b: ActionFields): boolean =>
	a.fallback_minutes === b.fallback_minutes &&
	a.fallback_reminder_minutes === b.fallback_reminder_minutes &&
	a.expiry_hours === b.expiry_hours &&
	a.hold_seconds === b.hold_seconds &&
	a.secret_hours === b.secret_hours &&
	a.check_seconds === b.check_seconds &&
	a.max_open === b.max_open &&
	a.remember_hours === b.remember_hours &&
	a.reminders.length === b.reminders.length &&
	a.reminders.every((minutes, at) => b.reminders[at] === minutes);

/** Whether they're the defaults, so Reset to default has nothing to do. */
export const isDefaultActionSettings = (settings: ActionFields): boolean =>
	sameActionSettings(settings, DEFAULT_ACTION_SETTINGS);

/** The change that sends `settings` to a device. */
export const actionSettingsChange = (settings: ActionFields): DeviceSettingChange => ({
	field: "actions",
	value: settings,
});

// What each setting offers, as presets with a custom value beside them.

/** The reminder times Settings offers, in minutes after an action is asked. */
export const REMINDER_PRESETS = [15, 30, 60, 120, 240, 480, 1440] as const;

/** The waits before an optional action's fallback, in minutes. */
export const FALLBACK_PRESETS = [10, 15, 30, 60, 120] as const;

/** The reminders before a fallback, in minutes, with 0 for none. */
export const FALLBACK_REMINDER_PRESETS = [0, 2, 5, 10] as const;

/** How long a required action stays open, in hours, with 0 for never. */
export const EXPIRY_PRESETS = [0, 24, 72, 168] as const;

/** How long a call waits for a quick answer, in seconds, with 0 for not at all. */
export const HOLD_PRESETS = [0, 30, 60, 120, 300] as const;

/** How long a secret's file lasts, in hours. */
export const SECRET_PRESETS = [1, 4, 24, 72] as const;

/** How often a check looks, in seconds. */
export const CHECK_PRESETS = [2, 5, 10, 30, 60] as const;

/** How many actions one agent may have open. */
export const MAX_OPEN_PRESETS = [1, 3, 5, 10] as const;

/** How long a keyed action is remembered, in hours. */
export const REMEMBER_PRESETS = [1, 4, 12, 24, 72] as const;

/** Reminders in words, such as "After 30 minutes and 4 hours", or "None". */
export const remindersText = (reminders: readonly number[]): string => {
	if (reminders.length === 0) return t("None");
	const times = reminders.map(minutesText);
	const last = times.pop() ?? "";
	return times.length === 0
		? t("After {{time}}", { time: last })
		: t("After {{times}} and {{last}}", { times: times.join(", "), last });
};

/** Hours in words, such as "3 days" or "24 hours", or "Never" for 0. */
export const hoursText = (hours: number): string => {
	if (hours === 0) return t("Never");
	return hours % 24 === 0 && hours >= 48
		? t("{{count, number}} day", { count: hours / 24 })
		: t("{{count, number}} hour", { count: hours });
};

/** Seconds in words, such as "1 minute" or "30 seconds", or "Don't wait" for 0. */
export const secondsText = (seconds: number): string => {
	if (seconds === 0) return t("Don't wait");
	return seconds % 60 === 0
		? minutesText(seconds / 60)
		: t("{{count, number}} second", { count: seconds });
};

/** The presets and a value set elsewhere, as options, in order. */
const optionsOf = (
	offered: readonly number[],
	current: number,
	text: (value: number) => string
): Option[] =>
	(offered.includes(current) ? [...offered] : [...offered, current])
		.sort((a, b) => a - b)
		.map((value) => ({ value: String(value), label: text(value) }));

/** The waits before a fallback to pick from. */
export const fallbackOptions = (current: number): Option[] =>
	minuteOptions(FALLBACK_PRESETS, current);

/** The reminders before a fallback to pick from, None first. */
export const fallbackReminderOptions = (current: number): Option[] =>
	optionsOf(FALLBACK_REMINDER_PRESETS, current, (minutes) =>
		minutes === 0 ? t("None") : minutesText(minutes)
	);

/** How long a required action stays open, Never first. */
export const expiryOptions = (current: number): Option[] =>
	optionsOf(EXPIRY_PRESETS, current, hoursText);

/** The holds to pick from. */
export const holdOptions = (current: number): Option[] =>
	optionsOf(HOLD_PRESETS, current, secondsText);

/** How long a secret's file lasts. */
export const secretOptions = (current: number): Option[] =>
	optionsOf(SECRET_PRESETS, current, hoursText);

/** How often a check looks. */
export const checkOptions = (current: number): Option[] =>
	optionsOf(CHECK_PRESETS, current, secondsText);

/** How many may be open. */
export const maxOpenOptions = (current: number): Option[] =>
	optionsOf(MAX_OPEN_PRESETS, current, (count) => String(count));

/** How long a keyed action is remembered. */
export const rememberOptions = (current: number): Option[] =>
	optionsOf(REMEMBER_PRESETS, current, hoursText);

/** The labels and one-line hints for each setting, in the interface's language. */
export const ACTION_SETTING_WORDS = {
	get group() {
		return t("Actions");
	},
	get groupHint() {
		return t("What happens when an agent asks you to do something, such as plug a phone in.");
	},
	get reminders() {
		return t("Remind me");
	},
	get remindersHint() {
		return t("While a required action waits, after it was asked. Later holds them.");
	},
	get fallback() {
		return t("Optional actions wait");
	},
	get fallbackHint() {
		return t("Before the agent takes its fallback, when it doesn't say.");
	},
	get fallbackReminder() {
		return t("Remind me before the fallback");
	},
	get fallbackReminderHint() {
		return t("Once, when the wait is at least three times as long.");
	},
	get expiry() {
		return t("Close required actions after");
	},
	get expiryHint() {
		return t("Quietly, without waking the agent. It hears with your next message.");
	},
	get hold() {
		return t("Wait for a quick answer");
	},
	get holdHint() {
		return t("When an agent asks for a value, so it lands in the same turn.");
	},
	get secret() {
		return t("Keep a secret's file");
	},
	get secretHint() {
		return t("It goes sooner when the agent stops.");
	},
	get check() {
		return t("Check every");
	},
	get checkHint() {
		return t("While an action MaxHQ can check by itself is open.");
	},
	get maxOpen() {
		return t("Open actions per agent");
	},
	get maxOpenHint() {
		return t("An agent asking for more is told to combine them.");
	},
	get remember() {
		return t("Remember answers for");
	},
	get rememberHint() {
		return t("An agent asking again for the same thing gets the earlier answer.");
	},
	get reset() {
		return t("Reset to default");
	},
};

// What only shows, kept with the app as the theme is.

/** A swatch of the app's palette, by its name, with its color in each theme. */
export type Swatch = {
	readonly name: PromptSwatch;
	readonly dark: string;
	readonly light: string;
};

/** The swatches a prompt color picks from. */
export type PromptSwatch =
	"green" | "orange" | "violet" | "blue" | "amber" | "red" | "cyan" | "pink";

/** The app's palette for prompts, as its themes have it. */
export const PROMPT_SWATCHES: readonly Swatch[] = [
	{ name: "green", dark: "#3fb37f", light: "#1a7f4b" },
	{ name: "orange", dark: "#f27b35", light: "#c25100" },
	{ name: "violet", dark: "#a07cf0", light: "#7c4fd6" },
	{ name: "blue", dark: "#4692f6", light: "#0b67d6" },
	{ name: "amber", dark: "#e8c547", light: "#9a6700" },
	{ name: "red", dark: "#f0616d", light: "#cf222e" },
	{ name: "cyan", dark: "#3fc1c9", light: "#0b7189" },
	{ name: "pink", dark: "#d55181", light: "#b4305f" },
];

/** A prompt's color: a swatch by name, or a custom `#rrggbb` used in both themes. */
export type PromptColor = PromptSwatch | `#${string}`;

/** The app's choices for prompts. */
export type PromptPrefs = {
	/** A question's or a permission's card and row. */
	readonly question: PromptColor;
	/** An action's card and row. */
	readonly action: PromptColor;
	/** Minutes a required action's row pulses before it shows its age, 0 for never. */
	readonly pulseMinutes: number;
	/** What Later offers, in minutes, before tomorrow morning. */
	readonly laterMinutes: readonly number[];
	/** The hour tomorrow morning Later offers. */
	readonly morningHour: number;
};

/** Today's green for questions, orange for actions. */
export const DEFAULT_PROMPT_PREFS: PromptPrefs = {
	question: "green",
	action: "orange",
	pulseMinutes: 30,
	laterMinutes: [15, 60, 180],
	morningHour: 9,
};

/** Where the app keeps its choices, beside the theme. */
export const PROMPT_PREFS_KEY = "maxhq.prompts";

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A stored color, or `fallback` for anything else. */
const colorOf = (stored: unknown, fallback: PromptColor): PromptColor => {
	if (typeof stored !== "string") return fallback;
	if (PROMPT_SWATCHES.some((swatch) => swatch.name === stored)) return stored as PromptSwatch;
	return HEX.test(stored) ? (stored.toLowerCase() as PromptColor) : fallback;
};

/** A whole number from `low` to `high`, or `fallback`. */
const whole = (stored: unknown, low: number, high: number, fallback: number): number =>
	typeof stored === "number" && Number.isInteger(stored) && stored >= low && stored <= high
		? stored
		: fallback;

/** The choices as stored, with the defaults for anything missing or wrong. */
export const promptPrefsOf = (stored: unknown): PromptPrefs => {
	const kept =
		typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
	const later = Array.isArray(kept.laterMinutes)
		? kept.laterMinutes.filter(
				(minutes): minutes is number =>
					typeof minutes === "number" && Number.isInteger(minutes) && minutes > 0
			)
		: [];
	return {
		question: colorOf(kept.question, DEFAULT_PROMPT_PREFS.question),
		action: colorOf(kept.action, DEFAULT_PROMPT_PREFS.action),
		pulseMinutes: whole(kept.pulseMinutes, 0, 24 * 60, DEFAULT_PROMPT_PREFS.pulseMinutes),
		laterMinutes: later.length
			? [...new Set(later)].sort((a, b) => a - b).slice(0, 6)
			: DEFAULT_PROMPT_PREFS.laterMinutes,
		morningHour: whole(kept.morningHour, 0, 23, DEFAULT_PROMPT_PREFS.morningHour),
	};
};

/** The color a choice shows in `theme`. */
export const promptColorIn = (color: PromptColor, theme: "light" | "dark"): string =>
	PROMPT_SWATCHES.find((swatch) => swatch.name === color)?.[theme] ?? color;

/** The CSS variables a page sets for its prompt colors in `theme`. */
export const promptColorVars = (
	prefs: PromptPrefs,
	theme: "light" | "dark"
): Readonly<Record<"--prompt-question" | "--prompt-action", string>> => ({
	"--prompt-question": promptColorIn(prefs.question, theme),
	"--prompt-action": promptColorIn(prefs.action, theme),
});

/** A swatch's name in words, for its button's label. */
export const swatchText = (name: PromptSwatch): string => {
	switch (name) {
		case "green":
			return t("Green");
		case "orange":
			return t("Orange");
		case "violet":
			return t("Violet");
		case "blue":
			return t("Blue");
		case "amber":
			return t("Amber");
		case "red":
			return t("Red");
		case "cyan":
			return t("Cyan");
		case "pink":
			return t("Pink");
	}
};

/** The labels and hints for the app's prompt choices. */
export const PROMPT_PREF_WORDS = {
	get group() {
		return t("Prompts");
	},
	get questionColor() {
		return t("Questions");
	},
	get questionColorHint() {
		return t("Cards and rows that wait for your answer.");
	},
	get actionColor() {
		return t("Actions");
	},
	get actionColorHint() {
		return t("Cards and rows that ask you to do something.");
	},
	get custom() {
		return t("Custom…");
	},
	get pulse() {
		return t("Pulse a new action for");
	},
	get pulseHint() {
		return t("Then its row stays still and shows how long it has waited.");
	},
	get later() {
		return t("Later offers");
	},
	get laterHint() {
		return t("The times Later puts an action off by, then tomorrow morning.");
	},
	get morning() {
		return t("Tomorrow morning at");
	},
};

/** How long a row pulses, to pick from. */
export const pulseOptions = (current: number): Option[] =>
	minuteOptions([0, 5, 15, 30, 60], current);
