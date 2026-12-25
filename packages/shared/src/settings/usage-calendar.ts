// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar at the top of Settings: a square for each day of the
// last 53 weeks, darker the more turns your agents started that day, like a
// contribution graph. A turn starts each time a lead agent goes from
// waiting to working. Each connected device counts its own agents' turns
// in your local days, since the app sends where each day starts, and the
// app adds the devices up. A device that's offline or whose maxd is too old
// to count is left out, and the calendar says so under it. The counts stay
// a few minutes, so opening Settings again doesn't ask every device again.

import { dateFormatter, formatList, t } from "../i18n";

import type { DayUsage, DeviceId, Timestamp, UsageDayList } from "../bindings";
import type { Ask, Result } from "../data/request-source";
import type { ViewState } from "../view/replica";
import { isLive } from "../workspaces/state";

import { accountDevices, type AccountDevice } from "./accounts";

/** The usage calendar's calls of a data source. */
export type UsageDayCalls = {
	/**
	 * Counts the turns `device`'s agents started in each day between
	 * `bounds`: where each day starts, then where the last one ends.
	 * Answers `too_old` from a `maxd` that can't count them.
	 */
	readonly usageDays: (
		device: DeviceId,
		bounds: readonly Timestamp[]
	) => Promise<Result<UsageDayList>>;
};

/** The usage calendar's calls, each one request over `ask`. */
export const usageDayCalls = (ask: Ask): UsageDayCalls => ({
	usageDays: (device, bounds) => ask({ kind: "usage_days", device, bounds: [...bounds] }),
});

/** How many weeks the calendar shows, this one last. */
export const WEEKS = 53;

const WEEK = 7;

/** How long counts stay before Settings asks the devices again. */
export const KEEP_MS = 5 * 60_000;

// The regions whose weeks start on Sunday, for an engine that can't say.
// The rest start on Monday, as most of the world's do.
const SUNDAY_FIRST = new Set(
	(
		"AG AS BD BR BS BT BW BZ CA CN CO DM DO ET GT GU HK HN ID IL IN JM JP KE KH KR LA MH " +
		"MM MO MT MX MZ NI NP PA PE PH PK PR PY SA SG SV TH TT TW UM US VE VI WS YE ZA ZW"
	).split(" ")
);

type WeekInfo = { readonly firstDay: number };
type LocaleWithWeeks = Intl.Locale & {
	readonly getWeekInfo?: () => WeekInfo;
	readonly weekInfo?: WeekInfo;
};

/**
 * The day weeks start on in `locale`, such as "en-US" or "nl-NL", from 0
 * for Sunday to 6 for Saturday.
 */
export const weekStart = (locale: string): number => {
	let region: string | undefined;
	try {
		const parsed = new Intl.Locale(locale) as LocaleWithWeeks;
		// Intl counts 1 for Monday to 7 for Sunday.
		const info = parsed.getWeekInfo?.() ?? parsed.weekInfo;
		if (info) return info.firstDay % WEEK;
		region = parsed.maximize().region;
	} catch {
		// An engine without Intl.Locale, or a tag it can't read.
	}
	region ??= /[-_]([A-Za-z]{2})\b/.exec(locale)?.[1]?.toUpperCase();
	return region && SUNDAY_FIRST.has(region) ? 0 : 1;
};

// A day `days` after `date`'s, at its midnight. Counting days through the
// date keeps a day whole across a clock change.
const dayAfter = (date: Date, days: number): Date =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);

/**
 * The calendar's days, oldest first: from the start of the week 52 weeks
 * before this one, through today, each at its local midnight.
 */
export const calendarDays = (now: Timestamp, firstDay: number): Date[] => {
	const today = dayAfter(new Date(now), 0);
	const intoWeek = (today.getDay() - firstDay + WEEK) % WEEK;
	const start = dayAfter(today, -intoWeek - (WEEKS - 1) * WEEK);
	return Array.from({ length: (WEEKS - 1) * WEEK + intoWeek + 1 }, (_, i) => dayAfter(start, i));
};

/** Where each day starts, then where the last one ends, for a device to count in. */
export const dayBounds = (days: readonly Date[]): Timestamp[] => {
	const last = days.at(-1);
	return last ? [...days.map((day) => day.getTime()), dayAfter(last, 1).getTime()] : [];
};

/** Why a device's turns aren't in the calendar. */
export type LeftOutWhy = "offline" | "too_old" | "failed";

/** A device the calendar leaves out. */
export type LeftOut = { readonly name: string; readonly why: LeftOutWhy };

/** The calendar's device: a linked one, and whether it's connected. */
export type UsageDevice = AccountDevice & { readonly live: boolean };

/** What the devices counted, added up, and those left out. */
export type UsageCount = {
	/** Each day's turns and agents across the devices, oldest first. */
	readonly days: readonly DayUsage[];
	readonly left: readonly LeftOut[];
};

/** Each linked device, this Mac first, and whether it's connected. */
export const usageDevices = (view: ViewState, now: Timestamp): UsageDevice[] =>
	accountDevices(view).map((d) => ({ ...d, live: isLive(view, d.device, now) }));

/**
 * Adds up the days each device counted. An agent runs on one device, so
 * the agents add up too.
 */
export const addDays = (count: number, each: readonly (readonly DayUsage[])[]): DayUsage[] =>
	Array.from({ length: count }, (_, day) =>
		each.reduce(
			(sum, days) => ({
				turns: sum.turns + (days[day]?.turns ?? 0),
				agents: sum.agents + (days[day]?.agents ?? 0),
			}),
			{ turns: 0, agents: 0 }
		)
	);

// What one device counted, or why it's left out.
const countOn = async (
	calls: UsageDayCalls,
	device: UsageDevice,
	bounds: readonly Timestamp[]
): Promise<readonly DayUsage[] | LeftOutWhy> => {
	if (!device.live) return "offline";
	try {
		const result = await calls.usageDays(device.device, bounds);
		if (result.status === "error") return "failed";
		return result.data.status === "listed" ? result.data.days : "too_old";
	} catch (error) {
		console.warn("Couldn't count a device's turns", error);
		return "failed";
	}
};

/** Asks each connected device for its days at once, and adds them up. */
export const countUsage = async (
	calls: UsageDayCalls,
	devices: readonly UsageDevice[],
	bounds: readonly Timestamp[]
): Promise<UsageCount> => {
	const answers = await Promise.all(devices.map((d) => countOn(calls, d, bounds)));
	const counted = answers.filter((a): a is readonly DayUsage[] => typeof a !== "string");
	const left = devices.flatMap((d, i) => {
		const why = answers[i];
		return typeof why === "string" ? [{ name: d.name, why }] : [];
	});
	return { days: addDays(Math.max(bounds.length - 1, 0), counted), left };
};

type Kept = { readonly key: string; readonly at: Timestamp; readonly count: Promise<UsageCount> };

// The last count of each data source, so Settings opened again soon after
// shows it without asking every device again.
const kept = new WeakMap<UsageDayCalls, Kept>();

/**
 * The count for these days and devices, from the last few minutes when
 * the same days and devices were asked for, or asked for now.
 */
export const keptUsage = (
	calls: UsageDayCalls,
	devices: readonly UsageDevice[],
	bounds: readonly Timestamp[],
	now: Timestamp
): Promise<UsageCount> => {
	const key = JSON.stringify([devices.map((d) => [d.device, d.live]), bounds[0], bounds.length]);
	const held = kept.get(calls);
	if (held && held.key === key && now - held.at < KEEP_MS) return held.count;
	const count = countUsage(calls, devices, bounds);
	kept.set(calls, { key, at: now, count });
	return count;
};

/** How dark a day's square is, from 0 for no turns to 4 for the busiest. */
export type Level = 0 | 1 | 2 | 3 | 4;

/**
 * The most turns a day may have for levels 1 to 3: the quarters of the
 * days with any. A day with more than the last is level 4.
 */
export const levelLimits = (turns: readonly number[]): readonly [number, number, number] => {
	const busy = turns.filter((n) => n > 0).sort((a, b) => a - b);
	const at = (part: number) => busy[Math.ceil(part * busy.length) - 1] ?? 0;
	return [at(0.25), at(0.5), at(0.75)];
};

/** A day's level, given the limits [`levelLimits`] found. */
export const levelOf = (turns: number, limits: readonly [number, number, number]): Level => {
	if (turns <= 0) return 0;
	const below = limits.findIndex((limit) => turns <= limit);
	return below === -1 ? 4 : ((below + 1) as Level);
};

/**
 * The days in a row with turns: the longest run, and the one that reaches
 * today. Today without turns yet doesn't end it, as the day isn't over.
 */
export const streaks = (turns: readonly number[]): { current: number; longest: number } => {
	let run = 0;
	let longest = 0;
	for (const n of turns) {
		run = n > 0 ? run + 1 : 0;
		longest = Math.max(longest, run);
	}
	const end = turns.length > 0 && turns[turns.length - 1] === 0 ? turns.length - 1 : turns.length;
	let current = 0;
	while (current < end && (turns[end - 1 - current] ?? 0) > 0) current += 1;
	return { current, longest };
};

/** A square of the calendar. */
export type CalendarDay = {
	readonly date: Date;
	readonly turns: number;
	readonly agents: number;
	readonly level: Level;
};

/** A month's name over the week it starts in. */
export type MonthLabel = { readonly week: number; readonly date: Date };

/** What the calendar shows. */
export type UsageCalendar = {
	/** Every day through today, oldest first. */
	readonly days: readonly CalendarDay[];
	/** Each week's seven days from the first day of the week, null past today. */
	readonly weeks: readonly (readonly (CalendarDay | null)[])[];
	readonly months: readonly MonthLabel[];
	/** The days the weekday labels name, one for each row. */
	readonly weekdays: readonly Date[];
	readonly total: number;
	readonly current: number;
	readonly longest: number;
};

/** The calendar of `days`, from [`calendarDays`], with what each counted. */
export const buildCalendar = (days: readonly Date[], usage: readonly DayUsage[]): UsageCalendar => {
	const turns = days.map((_, i) => usage[i]?.turns ?? 0);
	const limits = levelLimits(turns);
	const squares = days.map((date, i): CalendarDay => ({
		date,
		turns: turns[i] ?? 0,
		agents: usage[i]?.agents ?? 0,
		level: levelOf(turns[i] ?? 0, limits),
	}));
	const weeks = Array.from({ length: Math.ceil(squares.length / WEEK) }, (_, w) =>
		Array.from({ length: WEEK }, (_, d) => squares[w * WEEK + d] ?? null)
	);
	// A month's name goes over its first full week, as long as the week
	// starts in its first seven days, so two names never crowd.
	const months = weeks.flatMap((week, w) => {
		const date = week[0]?.date;
		return date && date.getDate() <= WEEK ? [{ week: w, date }] : [];
	});
	return {
		days: squares,
		weeks,
		months,
		weekdays: days.slice(0, WEEK),
		total: turns.reduce((sum, n) => sum + n, 0),
		...streaks(turns),
	};
};

/**
 * The day a key goes to from the one at `index` of `count`, or null for a key
 * that doesn't move. The arrows go a day up or down a week and a week to
 * either side, and stay where there's no such day. Home is the first day and
 * End is today.
 */
export const dayByKey = (key: string, index: number, count: number): number | null => {
	const go = (to: number) => (to >= 0 && to < count ? to : index);
	switch (key) {
		case "ArrowUp":
			return go(index - 1);
		case "ArrowDown":
			return go(index + 1);
		case "ArrowLeft":
			return go(index - WEEK);
		case "ArrowRight":
			return go(index + WEEK);
		case "Home":
			return go(0);
		case "End":
			return go(count - 1);
		default:
			return null;
	}
};

/**
 * How a square names its day. Make one for the whole calendar and pass it
 * to `dayText`: making a formatter takes far longer than using one.
 */
export const dayFormat = (): Intl.DateTimeFormat =>
	dateFormatter({ weekday: "long", month: "long", day: "numeric", year: "numeric" });

/**
 * What a square says when you point at it or tap it, such as "42 turns on
 * Tuesday, December 1, 2026 · 7 agents".
 */
export const dayText = (day: CalendarDay, format = dayFormat()): string => {
	const date = format.format(day.date);
	if (day.turns === 0) return t("No turns on {{date}}", { date });
	return [
		t("{{count, number}} turns on {{date}}", { count: day.turns, date }),
		t("{{count, number}} agent", { count: day.agents }),
	].join(" · ");
};

/** The line under the calendar: the year's turns and the streaks. */
export const summaryText = (calendar: UsageCalendar): string =>
	[
		t("{{count, number}} turns in the last year", { count: calendar.total }),
		t("Longest streak: {{days}}", {
			days: t("{{count, number}} day", { count: calendar.longest }),
		}),
		t("Current streak: {{days}}", {
			days: t("{{count, number}} day", { count: calendar.current }),
		}),
	].join(" · ");

const LEFT_OUT: Record<LeftOutWhy, (names: string) => string> = {
	offline: (names) => t("Not counted while offline: {{names}}.", { names }),
	too_old: (names) => t("Not counted until maxd is updated: {{names}}.", { names }),
	failed: (names) => t("Couldn't count: {{names}}.", { names }),
};

/** How many devices a sentence names before it counts the rest. */
const NAMED = 3;

/** The small note on the devices left out, one sentence for each reason. */
export const leftOutText = (left: readonly LeftOut[]): string =>
	(Object.keys(LEFT_OUT) as LeftOutWhy[])
		.flatMap((why) => {
			const names = left.filter((l) => l.why === why).map((l) => l.name);
			const more = names.length - NAMED;
			const said =
				more > 1
					? [...names.slice(0, NAMED), t("{{count, number}} more", { count: more })]
					: names;
			return names.length > 0 ? [LEFT_OUT[why](formatList(said))] : [];
		})
		.join(" ");
