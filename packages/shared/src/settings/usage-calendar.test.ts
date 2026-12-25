// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import type { DayUsage, Timestamp } from "../bindings";
import { mockUsageDays, noUsageDays } from "../data/mock-usage-days";
import { DEVBOX, MAC } from "../data/mock-view";
import type { Ask } from "../data/request-source";
import { i18n } from "../i18n";
import { device, entities, link, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	addDays,
	buildCalendar,
	calendarDays,
	countUsage,
	dayBounds,
	dayByKey,
	dayText,
	KEEP_MS,
	keptUsage,
	leftOutText,
	levelLimits,
	levelOf,
	streaks,
	summaryText,
	usageDayCalls,
	type UsageDayCalls,
	type UsageDevice,
	usageDevices,
	weekStart,
	WEEKS,
} from "./usage-calendar";

const DAY = 86_400_000;

const used = (turns: number, agents = 1): DayUsage => ({ turns, agents });

const live = (device: string, name = device): UsageDevice => ({ device, name, live: true });

// A device that counts `turns` into the days between `bounds`, as maxd does.
const counting = (turns: readonly Timestamp[]): UsageDayCalls => ({
	usageDays: async (_, bounds) => ({
		status: "ok",
		data: {
			status: "listed",
			days: bounds.slice(0, -1).map((start, i) => {
				const end = bounds[i + 1] ?? start;
				const n = turns.filter((at) => at >= start && at < end).length;
				return { turns: n, agents: Math.min(n, 1) };
			}),
		},
	}),
});

describe("the usage calendar", () => {
	const zone = process.env.TZ;
	afterEach(() => {
		if (zone === undefined) delete process.env.TZ;
		else process.env.TZ = zone;
	});

	it("asks the device named for the days between the bounds", async () => {
		const asked: unknown[] = [];
		const ask: Ask = async (request) => {
			asked.push(request);
			return { status: "ok", data: { status: "too_old" } } as never;
		};
		await usageDayCalls(ask).usageDays(DEVBOX, [0, DAY]);
		expect(asked).toEqual([{ kind: "usage_days", device: DEVBOX, bounds: [0, DAY] }]);
	});

	it("starts weeks where the locale does", () => {
		expect(weekStart("en-US")).toBe(0);
		expect(weekStart("nl-NL")).toBe(1);
		expect(weekStart("en-GB")).toBe(1);
		expect(weekStart("not a locale")).toBe(1);
	});

	it("shows 53 weeks from the first day of the week through today", () => {
		// Wednesday 2 December 2026, in the afternoon.
		const now = new Date(2026, 11, 2, 15, 0).getTime();
		const monday = calendarDays(now, 1);
		expect(monday).toHaveLength(52 * 7 + 3);
		expect(monday[0]?.getDay()).toBe(1);
		expect(monday.at(-1)).toEqual(new Date(2026, 11, 2));
		const sunday = calendarDays(now, 0);
		expect(sunday).toHaveLength(52 * 7 + 4);
		expect(sunday[0]?.getDay()).toBe(0);
		// Every day once, at its midnight, through any clock change.
		const dates = monday.map((d) => d.toDateString());
		expect(new Set(dates).size).toBe(monday.length);
		expect(monday.every((d) => d.getHours() === 0)).toBe(true);
		const calendar = buildCalendar(monday, []);
		expect(calendar.weeks).toHaveLength(WEEKS);
		expect(calendar.weeks.at(-1)?.map((d) => d?.date.getDate() ?? null)).toEqual([
			30,
			1,
			2,
			null,
			null,
			null,
			null,
		]);
		expect(calendar.weekdays.map((d) => d.getDay())).toEqual([1, 2, 3, 4, 5, 6, 0]);
	});

	it("names each month over its first full week", () => {
		const days = calendarDays(new Date(2026, 11, 2).getTime(), 1);
		const { months } = buildCalendar(days, []);
		const named = months.map((m) => `${m.date.getMonth()}/${m.date.getDate()}`);
		// From December 2025, whose first Monday is the 1st, to December 2026,
		// whose first Monday is the 7th, after today.
		expect(named[0]).toBe("11/1");
		expect(named).toContain("10/2");
		expect(months).toHaveLength(12);
		expect(months.every((m) => m.date.getDay() === 1 && m.date.getDate() <= 7)).toBe(true);
	});

	it("counts a turn at 23:30 UTC in the local day it fell on", async () => {
		const late = Date.UTC(2026, 11, 1, 23, 30);
		const turnDay = async () => {
			const days = calendarDays(Date.UTC(2026, 11, 3, 12), 1);
			const { days: counted } = await countUsage(
				counting([late]),
				[live(MAC)],
				dayBounds(days)
			);
			const i = counted.findIndex((d) => d.turns > 0);
			return days[i]?.getDate();
		};
		process.env.TZ = "UTC";
		expect(await turnDay()).toBe(1);
		process.env.TZ = "Europe/Amsterdam";
		expect(await turnDay()).toBe(2);
		process.env.TZ = "America/New_York";
		expect(await turnDay()).toBe(1);
	});

	it("ends each day at the next midnight, 23 hours on the day clocks go forward", () => {
		process.env.TZ = "Europe/Amsterdam";
		const days = [new Date(2026, 2, 28), new Date(2026, 2, 29)];
		const bounds = dayBounds(days);
		expect(bounds).toHaveLength(3);
		expect((bounds[1] ?? 0) - (bounds[0] ?? 0)).toBe(DAY);
		expect((bounds[2] ?? 0) - (bounds[1] ?? 0)).toBe(DAY - 3_600_000);
		expect(dayBounds([])).toEqual([]);
	});

	it("adds the devices up and leaves out the ones that can't count", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const calls: UsageDayCalls = {
			usageDays: async (device, bounds) => {
				const days = bounds.slice(0, -1).map((_, i) => used(i + 1, device === MAC ? 2 : 1));
				if (device === "dev-old") return { status: "ok", data: { status: "too_old" } };
				if (device === "dev-broken")
					return { status: "error", error: { kind: "failed", message: "no" } };
				if (device === "dev-throws") throw new Error("gone");
				return { status: "ok", data: { status: "listed", days } };
			},
		};
		const result = await countUsage(
			calls,
			[
				live(MAC, "Mac"),
				live(DEVBOX, "devbox"),
				{ device: "dev-off", name: "off", live: false },
				live("dev-old", "old"),
				live("dev-broken", "broken"),
				live("dev-throws", "throws"),
			],
			[0, DAY, 2 * DAY]
		);
		expect(result.days).toEqual([used(2, 3), used(4, 3)]);
		expect(result.left).toEqual([
			{ name: "off", why: "offline" },
			{ name: "old", why: "too_old" },
			{ name: "broken", why: "failed" },
			{ name: "throws", why: "failed" },
		]);
		expect(leftOutText(result.left)).toBe(
			"Not counted while offline: off. Not counted until maxd is updated: old. " +
				"Couldn't count: broken and throws."
		);
		expect(leftOutText([])).toBe("");
		expect(addDays(2, [])).toEqual([used(0, 0), used(0, 0)]);
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();
	});

	it("names three of many devices left out, and counts the rest", () => {
		const left = ["one", "two", "three", "four", "five"].map((name) => ({
			name,
			why: "offline" as const,
		}));
		expect(leftOutText(left)).toBe("Not counted while offline: one, two, three and 2 more.");
		expect(leftOutText(left.slice(0, 4))).toBe(
			"Not counted while offline: one, two, three and four."
		);
	});

	it("keeps a count a few minutes for the same days and devices", async () => {
		let asked = 0;
		const calls: UsageDayCalls = {
			usageDays: async (_, bounds) => {
				asked += 1;
				return {
					status: "ok",
					data: { status: "listed", days: bounds.slice(1).map(() => used(1)) },
				};
			},
		};
		const devices = [live(MAC)];
		const bounds = [NOW, NOW + DAY];
		await keptUsage(calls, devices, bounds, NOW);
		await keptUsage(calls, devices, bounds, NOW + KEEP_MS - 1);
		expect(asked).toBe(1);
		await keptUsage(calls, [live(MAC), live(DEVBOX)], bounds, NOW + KEEP_MS - 1);
		expect(asked).toBe(3);
		await keptUsage(calls, [live(MAC), live(DEVBOX)], bounds, NOW + 2 * KEEP_MS);
		expect(asked).toBe(5);
	});

	it("shades the busiest quarter of days darkest", () => {
		const limits = levelLimits([0, 1, 2, 3, 4, 5, 6, 7, 8]);
		expect(limits).toEqual([2, 4, 6]);
		expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => levelOf(n, limits))).toEqual([
			0, 1, 1, 2, 2, 3, 3, 4, 4,
		]);
		expect(levelLimits([0, 0])).toEqual([0, 0, 0]);
		expect(levelOf(3, levelLimits([3]))).toBe(1);
	});

	it("counts the streak through yesterday until today has a turn", () => {
		expect(streaks([1, 1, 0, 1, 1, 1, 0])).toEqual({ current: 3, longest: 3 });
		expect(streaks([1, 1, 1, 0, 1, 1])).toEqual({ current: 2, longest: 3 });
		expect(streaks([1, 0, 0])).toEqual({ current: 0, longest: 1 });
		expect(streaks([])).toEqual({ current: 0, longest: 0 });
	});

	it("says each day's turns and agents, and the year's under it", () => {
		const days = calendarDays(new Date(2026, 11, 2, 9).getTime(), 1);
		const usage = days.map((_, i) => (i >= days.length - 2 ? used(42, 7) : used(0, 0)));
		const calendar = buildCalendar(days, usage);
		const today = calendar.weeks.at(-1)?.[2];
		expect(today && dayText(today)).toBe("42 turns on Wednesday, December 2, 2026 · 7 agents");
		const first = calendar.weeks[0]?.[0];
		expect(first && dayText(first)).toBe("No turns on Monday, December 1, 2025");
		expect(dayText({ date: new Date(2026, 0, 5), turns: 1, agents: 1, level: 1 })).toBe(
			"1 turn on Monday, January 5, 2026 · 1 agent"
		);
		expect(summaryText(calendar)).toBe(
			"84 turns in the last year · Longest streak: 2 days · Current streak: 2 days"
		);
	});

	it("says a day the way each language writes its date", async () => {
		const busy = { date: new Date(2026, 11, 24), turns: 12, agents: 1, level: 4 } as const;
		const quiet = { ...busy, turns: 0, agents: 0, level: 0 } as const;
		const said: Record<string, readonly [string, string]> = {
			en: [
				"12 turns on Thursday, December 24, 2026 · 1 agent",
				"No turns on Thursday, December 24, 2026",
			],
			nl: [
				"12 beurten op donderdag 24 december 2026 · 1 agent",
				"Geen beurten op donderdag 24 december 2026",
			],
			de: [
				"12 Runden am Donnerstag, 24. Dezember 2026 · 1 Agent",
				"Keine Runden am Donnerstag, 24. Dezember 2026",
			],
			fr: [
				"12 tours le jeudi 24 décembre 2026 · 1 agent",
				"Aucun tour le jeudi 24 décembre 2026",
			],
			es: [
				"12 turnos el jueves, 24 de diciembre de 2026 · 1 agente",
				"Ningún turno el jueves, 24 de diciembre de 2026",
			],
		};
		try {
			for (const [language, texts] of Object.entries(said)) {
				await i18n.changeLanguage(language);
				expect([dayText(busy), dayText(quiet)]).toEqual(texts);
			}
		} finally {
			await i18n.changeLanguage("en");
		}
	});

	it("goes from day to day by key, and stays where there's no day", () => {
		const count = 370;
		const from = (index: number) => (key: string) => dayByKey(key, index, count);
		const arrows = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
		expect(arrows.map(from(100))).toEqual([99, 101, 93, 107]);
		// Out of a week's first and last day the arrows go on in the next week.
		expect(arrows.map(from(0))).toEqual([0, 1, 0, 7]);
		expect(arrows.map(from(369))).toEqual([368, 369, 362, 369]);
		expect(["Home", "End", "a", "Tab"].map(from(100))).toEqual([0, 369, null, null]);
	});

	it("lists each linked device, this Mac first, with whether it's connected", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				links: [
					link({ id: "mac", name: "Mac", device: MAC, route: { type: "local" } }),
					link({
						id: "devbox",
						device: DEVBOX,
						state: { state: "unreachable", reason: "off", last_seen: null },
					}),
				],
				devices: [device({ id: MAC, name: "Mac", os: "macos" }), device({ id: DEVBOX })],
			}),
		});
		expect(usageDevices(view, NOW)).toEqual([
			{ device: MAC, name: "Mac", live: true },
			{ device: DEVBOX, name: "devbox", live: false },
		]);
	});

	it("samples a year on the Mac and the devbox, and none from an old maxd", async () => {
		const mock = mockUsageDays();
		const bounds = dayBounds(calendarDays(NOW, 1));
		const mac = await mock.usageDays(MAC, bounds);
		expect(mac.status === "ok" && mac.data.status === "listed" && mac.data.days).toHaveLength(
			bounds.length - 1
		);
		expect(await mock.usageDays(MAC, bounds)).toEqual(mac);
		expect(await mock.usageDays("dev-other", bounds)).toEqual({
			status: "ok",
			data: { status: "too_old" },
		});
		expect(await noUsageDays.usageDays(MAC, bounds)).toEqual({
			status: "ok",
			data: { status: "too_old" },
		});
	});
});
