// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Time limit answer on an ask card: how long the access lasts, as the
// dialog on the desktop and the sheet on the phone pick it, and the answer
// maxd takes. maxd keeps the right in the grant until it ends, so it
// survives a restart, and drops it then.

import { t } from "../i18n";
import type { AttentionAnswer, Timestamp } from "../bindings";
import type { Parsed } from "../agent-tools/scope";
import { formatWhen, plural } from "../status/format";

const MINUTE = 60 * 1000;
const HOUR = 60;
const DAY = 24 * HOUR;

/** The shortest time limit, in minutes. */
export const MIN_TIME_LIMIT = 1;

/** The longest time limit, in minutes: 30 days. */
export const MAX_TIME_LIMIT = 30 * DAY;

/** The time limit the dialog starts at, in minutes. */
export const DEFAULT_TIME_LIMIT = HOUR;

/** The quick picks, in minutes: 15 min, 1 h, 4 h and 1 day. */
export const TIME_LIMIT_PRESETS: readonly number[] = [15, HOUR, 4 * HOUR, DAY];

/** How a card's time limit answer starts, before its minutes. */
const ALLOW_FOR = "allow_for:";

/** The option ID that answers a card with a time limit of `minutes`. */
export const allowForId = (minutes: number): string => `${ALLOW_FOR}${minutes}`;

/** The option ID a notification's For 1 hour button sends. */
export const FOR_HOUR_ID = allowForId(HOUR);

/** Whether `minutes` is a time limit maxd takes. */
export const inTimeLimitBounds = (minutes: number): boolean =>
	Number.isInteger(minutes) && minutes >= MIN_TIME_LIMIT && minutes <= MAX_TIME_LIMIT;

/** The minutes an option ID gives, or null when it isn't a time limit maxd takes. */
export const minutesOfId = (id: string): number | null => {
	if (!id.startsWith(ALLOW_FOR)) return null;
	const digits = id.slice(ALLOW_FOR.length);
	if (!/^\d+$/.test(digits)) return null;
	const minutes = Number(digits);
	return inTimeLimitBounds(minutes) ? minutes : null;
};

/** The answer that allows a card's access for `minutes`. */
export const timeLimitAnswer = (minutes: number): AttentionAnswer => ({
	type: "option",
	id: allowForId(minutes),
});

/** A time limit in words, such as "15 min", "1 h 30 min", "1 day" or "2 days 4 h". */
export const durationLabel = (minutes: number): string => {
	const days = Math.floor(minutes / DAY);
	const hours = Math.floor((minutes % DAY) / HOUR);
	const rest = minutes % HOUR;
	const parts: string[] = [];
	if (days > 0) parts.push(plural(days, "day"));
	if (hours > 0 && rest > 0 && days === 0) {
		return t("{{hours, number}} h {{minutes, number}} min", { hours, minutes: rest });
	}
	if (hours > 0) parts.push(t("{{count, number}} h", { count: hours }));
	if (rest > 0 || parts.length === 0) parts.push(t("{{count, number}} min", { count: rest }));
	return parts.join(" ");
};

/** The dialog's confirm button, such as "Allow for 1 h". */
export const allowForLabel = (minutes: number): string =>
	t("Allow for {{duration}}", { duration: durationLabel(minutes) });

/** When a time limit of `minutes` from `now` ends. */
export const timeLimitEnd = (minutes: number, now: Timestamp): Timestamp => now + minutes * MINUTE;

/** The line under the field, such as "Ends at 15:42" or "Ends at Thu 15:42". */
export const endsAtLine = (minutes: number, now: Timestamp): string =>
	t("Ends at {{time}}", { time: formatWhen(timeLimitEnd(minutes, now), now) });

/** The dialog's field, as it holds it. */
export type TimeLimitDraft = {
	readonly hours: string;
	readonly minutes: string;
};

/** The field showing `minutes`, 1 h unless another is given. */
export const timeLimitDraft = (minutes: number = DEFAULT_TIME_LIMIT): TimeLimitDraft => ({
	hours: String(Math.floor(minutes / HOUR)),
	minutes: String(minutes % HOUR),
});

// A whole number of at least 0, 0 when empty, or null when it isn't one.
const count = (text: string): number | null => {
	const trimmed = text.trim();
	if (trimmed === "") return 0;
	return /^\d+$/.test(trimmed) ? Number(trimmed) : null;
};

/** The minutes the field says, from 1 minute to 30 days. */
export const timeLimitFrom = (draft: TimeLimitDraft): Parsed<number> => {
	const hours = count(draft.hours);
	const minutes = count(draft.minutes);
	if (hours === null || minutes === null) return { error: t("Use whole numbers.") };
	const total = hours * HOUR + minutes;
	return inTimeLimitBounds(total)
		? { ok: total }
		: { error: t("Pick a time from 1 minute to 30 days.") };
};

/** The quick pick the field shows, or null when it shows another time. */
export const presetOf = (draft: TimeLimitDraft): number | null => {
	const parsed = timeLimitFrom(draft);
	return "ok" in parsed && TIME_LIMIT_PRESETS.includes(parsed.ok) ? parsed.ok : null;
};
