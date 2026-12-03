// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import downloadsHistory from "../../fixtures/data/downloads/history.json";
import downloadsLatest from "../../fixtures/data/downloads/latest.json";
import qualityHistory from "../../fixtures/data/quality/history.json";
import qualityLatest from "../../fixtures/data/quality/latest.json";
import { DATA_FILES, loadSiteData } from "./data";
import { dailyInstalls, lastDays } from "./stats";

const FIXTURES: Record<string, unknown> = {
	[DATA_FILES.downloadsLatest.path]: downloadsLatest,
	[DATA_FILES.downloadsHistory.path]: downloadsHistory,
	[DATA_FILES.qualityLatest.path]: qualityLatest,
	[DATA_FILES.qualityHistory.path]: qualityHistory,
};

const reader = (files: Record<string, string>) => async (path: string) => {
	const text = files[path];
	if (text === undefined) throw new Error(`ENOENT ${path}`);
	return text;
};

const allFixtures = () =>
	Object.fromEntries(
		Object.entries(FIXTURES).map(([path, body]) => [path, JSON.stringify(body)])
	);

describe("loadSiteData", () => {
	it("reads all four fixture files without a warning", async () => {
		const warnings: string[] = [];
		const data = await loadSiteData(reader(allFixtures()), (w) => warnings.push(w));
		expect(warnings).toEqual([]);
		expect(data.downloadsLatest).not.toBeNull();
		expect(data.downloadsHistory?.days.length).toBeGreaterThan(0);
		expect(data.qualityLatest?.sha).toBe(qualityLatest.sha);
		expect(data.qualityHistory?.records.length).toBeGreaterThan(0);
	});

	it("gives null and a warning for a missing file", async () => {
		const files = allFixtures();
		delete files[DATA_FILES.qualityLatest.path];
		const warnings: string[] = [];
		const data = await loadSiteData(reader(files), (w) => warnings.push(w));
		expect(data.qualityLatest).toBeNull();
		expect(data.downloadsLatest).not.toBeNull();
		expect(warnings).toEqual([expect.stringMatching(/quality\/latest\.json is missing/)]);
	});

	it("gives null and a warning for a file that isn't JSON or doesn't match the contract", async () => {
		const warnings: string[] = [];
		const data = await loadSiteData(
			reader({
				...allFixtures(),
				[DATA_FILES.downloadsLatest.path]: "{ not json",
				[DATA_FILES.downloadsHistory.path]: JSON.stringify({ version: 2, days: [] }),
				[DATA_FILES.qualityLatest.path]: JSON.stringify({ sha: 4 }),
			}),
			(w) => warnings.push(w)
		);
		expect(data.downloadsLatest).toBeNull();
		expect(data.downloadsHistory).toBeNull();
		expect(data.qualityLatest).toBeNull();
		expect(data.qualityHistory).not.toBeNull();
		expect(warnings).toHaveLength(3);
	});

	it("drops the history records that don't match, and keeps the rest in date order", async () => {
		const [first, second] = qualityHistory.records;
		const data = await loadSiteData(
			reader({
				...allFixtures(),
				[DATA_FILES.qualityHistory.path]: JSON.stringify({
					version: 1,
					records: [second, { sha: 4 }, first],
				}),
			})
		);
		expect(data.qualityHistory?.records.map((r) => r.sha)).toEqual([first?.sha, second?.sha]);
	});
});

const day = (date: string, macos: number, windows = 0) => ({
	date,
	platforms: { macos, windows, linux: 0, android: 0 },
});

describe("dailyInstalls", () => {
	it("counts what the totals grew by since the snapshot before", () => {
		const history = {
			version: 1,
			days: [day("2026-01-01", 10), day("2026-01-02", 15, 2), day("2026-01-04", 21, 2)],
		};
		const days = dailyInstalls(history as never);
		expect(days).toEqual([
			{ date: "2026-01-02", platforms: { macos: 5, windows: 2, linux: 0, android: 0 } },
			{ date: "2026-01-04", platforms: { macos: 6, windows: 0, linux: 0, android: 0 } },
		]);
	});

	it("counts a shrinking total as nothing, and a single snapshot as no days", () => {
		const shrank = dailyInstalls({
			version: 1,
			days: [day("2026-01-01", 10), day("2026-01-02", 7)],
		} as never);
		expect(shrank[0]?.platforms.macos).toBe(0);
		expect(dailyInstalls({ version: 1, days: [day("2026-01-01", 10)] } as never)).toEqual([]);
	});

	it("keeps the last days of a range, the end day included", () => {
		const days = ["2026-01-01", "2026-01-15", "2026-01-30", "2026-01-31"].map((date) => ({
			date,
			platforms: { macos: 1, windows: 0, linux: 0, android: 0 },
		}));
		expect(lastDays(days, 30, "2026-01-31").map((d) => d.date)).toEqual([
			"2026-01-15",
			"2026-01-30",
			"2026-01-31",
		]);
	});

	it("turns the fixture history into one fewer day than it has snapshots", () => {
		expect(dailyInstalls(downloadsHistory as never)).toHaveLength(
			downloadsHistory.days.length - 1
		);
	});
});
