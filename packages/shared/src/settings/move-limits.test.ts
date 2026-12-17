// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEFAULT_MOVE_LIMITS, moveLimitRows, sameMoveLimits } from "./move-limits";

describe("the room a moved agent needs", () => {
	it("offers Off, the usual choices and one set elsewhere", () => {
		const rows = moveLimitRows({ ...DEFAULT_MOVE_LIMITS, memory_gb: 3, cpu_percent: 0 }, true);
		const labels = rows.map((row) => row.options.map((option) => option.label));
		expect(labels[0]).toEqual([
			"Off",
			"At least 1 GB free",
			"At least 2 GB free",
			"At least 3 GB free",
			"At least 4 GB free",
			"At least 8 GB free",
			"At least 16 GB free",
		]);
		expect(labels[2]).toEqual([
			"Off",
			"At most 50% busy",
			"At most 70% busy",
			"At most 80% busy",
			"At most 90% busy",
		]);
		expect(labels[3]).toEqual([
			"As much as fits",
			"At most 100 MB",
			"At most 500 MB",
			"At most 1 GB",
			"At most 2 GB",
		]);
	});

	it("leaves the work out for a device that takes none along", () => {
		const keys = moveLimitRows(DEFAULT_MOVE_LIMITS, false).map((row) => row.key);
		expect(keys).toEqual(["memory_gb", "disk_gb", "cpu_percent"]);
	});

	it("tells two devices' limits apart by each of them", () => {
		expect(sameMoveLimits(DEFAULT_MOVE_LIMITS, { ...DEFAULT_MOVE_LIMITS })).toBe(true);
		const changes = [{ memory_gb: 4 }, { disk_gb: 1 }, { cpu_percent: 50 }, { work_mb: 100 }];
		for (const change of changes) {
			expect(sameMoveLimits(DEFAULT_MOVE_LIMITS, { ...DEFAULT_MOVE_LIMITS, ...change })).toBe(
				false
			);
		}
	});
});
