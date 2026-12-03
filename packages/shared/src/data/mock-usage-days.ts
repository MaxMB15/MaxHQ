// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The usage calendar's calls of the sample data and of tests. The Mac and
// the devbox count a made-up year of turns, lighter on weekends and with
// some days off, the same numbers for the same day each time.

import type { DayUsage, DeviceId, Timestamp, UsageDayList } from "../bindings";
import type { Result } from "./request-source";
import type { UsageDayCalls } from "../settings/usage-calendar";
import { DEVBOX, MAC } from "./mock-view";

const TOO_OLD: Result<UsageDayList> = { status: "ok", data: { status: "too_old" } };

/** The usage calendar's calls of a `maxd` from before it counted turns. */
export const noUsageDays: UsageDayCalls = {
	usageDays: async () => TOO_OLD,
};

// How busy each device is, as the most turns a day may have.
const BUSIEST = new Map<DeviceId, number>([
	[MAC, 60],
	[DEVBOX, 25],
]);

// A number from 0 to 1 for a day, the same each time.
const dice = (seed: number): number => {
	const x = Math.sin(seed) * 10_000;
	return x - Math.floor(x);
};

// A sample day's turns and agents on a device that has up to `busiest`.
const sampleDay = (start: Timestamp, busiest: number): DayUsage => {
	const day = Math.floor(start / 86_400_000);
	const roll = dice(day * 7 + busiest);
	const weekend = new Date(start).getDay() % 6 === 0;
	if (roll < (weekend ? 0.55 : 0.12)) return { turns: 0, agents: 0 };
	const turns = Math.max(1, Math.round(busiest * roll * (weekend ? 0.3 : 1)));
	return { turns, agents: Math.max(1, Math.round(turns / 6)) };
};

/** The usage calendar's calls over the sample year. */
export const mockUsageDays = (): UsageDayCalls => ({
	usageDays: async (device, bounds) => {
		const busiest = BUSIEST.get(device);
		if (busiest === undefined) return TOO_OLD;
		const days = bounds.slice(0, -1).map((start) => sampleDay(start, busiest));
		return { status: "ok", data: { status: "listed", days } };
	},
});
