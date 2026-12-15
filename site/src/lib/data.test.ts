// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import downloadsHistory from "../../fixtures/data/downloads/history.json";
import downloadsLatest from "../../fixtures/data/downloads/latest.json";
import qualityFiles from "../../fixtures/data/quality/files.json";
import qualityHistory from "../../fixtures/data/quality/history.json";
import qualityLatest from "../../fixtures/data/quality/latest.json";
import { DATA_FILES, loadSiteData, parseCoverageFiles, parseQualityRecord } from "./data";
import { dailyInstalls, lastDays } from "./stats";

const FIXTURES: Record<string, unknown> = {
	[DATA_FILES.downloadsLatest.path]: downloadsLatest,
	[DATA_FILES.downloadsHistory.path]: downloadsHistory,
	[DATA_FILES.qualityLatest.path]: qualityLatest,
	[DATA_FILES.qualityHistory.path]: qualityHistory,
	[DATA_FILES.qualityFiles.path]: qualityFiles,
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
	it("reads every fixture file without a warning", async () => {
		const warnings: string[] = [];
		const data = await loadSiteData(reader(allFixtures()), (w) => warnings.push(w));
		expect(warnings).toEqual([]);
		expect(data.downloadsLatest).not.toBeNull();
		expect(data.downloadsHistory?.days.length).toBeGreaterThan(0);
		expect(data.qualityLatest?.sha).toBe(qualityLatest.sha);
		expect(data.qualityHistory?.records.length).toBeGreaterThan(0);
		expect(data.qualityFiles?.sha).toBe(qualityLatest.sha);
		expect(data.qualityFiles?.packages.length).toBeGreaterThan(0);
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

	it("leaves files.json out with a warning, and keeps everything else", async () => {
		const files = allFixtures();
		delete files[DATA_FILES.qualityFiles.path];
		const warnings: string[] = [];
		const data = await loadSiteData(reader(files), (w) => warnings.push(w));
		expect(data.qualityFiles).toBeNull();
		expect(data.qualityLatest).not.toBeNull();
		expect(warnings).toEqual([expect.stringMatching(/quality\/files\.json is missing/)]);
	});
});

describe("quality records", () => {
	const base = qualityLatest as unknown as Record<string, unknown> & {
		coverage: { packages: Record<string, unknown>[] };
		tests: Record<string, unknown>;
	};
	const withPackages = (packages: unknown[], tests: Record<string, unknown> = base.tests) =>
		parseQualityRecord({ ...base, coverage: { ...base.coverage, packages }, tests });

	it("reads a record from before functions, branches, regions and suites were kept", () => {
		const record = parseQualityRecord(qualityHistory.records[0]);
		expect(record?.tests.suites).toBeNull();
		const old = withPackages(
			[
				{
					name: "apps/desktop",
					language: "typescript",
					lines: 90,
					coveredLines: 9,
					totalLines: 10,
				},
			],
			{ rust: 1, typescript: 2, scripts: null, failed: 0, skipped: 0 }
		);
		expect(old?.coverage.packages).toEqual([
			{
				name: "apps/desktop",
				language: "typescript",
				lines: 90,
				coveredLines: 9,
				totalLines: 10,
				functions: null,
				branches: null,
				regions: null,
			},
		]);
		expect(old?.tests.suites).toBeNull();
	});

	it("reads the newer counts, and makes a bad one null without losing the package", () => {
		const record = withPackages([
			{
				name: "crates/core",
				language: "rust",
				lines: 50,
				coveredLines: 5,
				totalLines: 10,
				functions: { covered: 3, total: 4 },
				regions: { covered: 9, total: 8 },
				// Rust has no branches here, so this is ignored.
				branches: { covered: 1, total: 1 },
			},
			{
				name: "apps/mobile",
				language: "typescript",
				lines: 50,
				coveredLines: 5,
				totalLines: 10,
				functions: "3 of 4",
				branches: { covered: 1, total: 2 },
			},
		]);
		expect(record?.coverage.packages.map((p) => [p.functions, p.branches, p.regions])).toEqual([
			[{ covered: 3, total: 4 }, null, null],
			[null, { covered: 1, total: 2 }, null],
		]);
	});

	it("keeps the suites that match, and drops the rest", () => {
		const suite = { name: "apps/desktop", runner: "vitest", passed: 3, failed: 0, skipped: 1 };
		const record = withPackages(base.coverage.packages, {
			...base.tests,
			suites: [
				suite,
				{
					...suite,
					name: "scripts",
					runner: "node",
					passed: null,
					failed: null,
					skipped: null,
				},
				{ ...suite, runner: "jest" },
				{ ...suite, passed: -1 },
				"cargo",
			],
		});
		expect(record?.tests.suites).toEqual([
			suite,
			{ name: "scripts", runner: "node", passed: null, failed: null, skipped: null },
		]);
		const odd = withPackages(base.coverage.packages, { ...base.tests, suites: "none" });
		expect(odd?.tests.suites).toBeNull();
	});
});

describe("files.json", () => {
	const head = { version: 1, sha: "abcdef12", date: "2026-12-01T00:00:00.000Z" };

	it("reads the fixture, with each file's counts by name", () => {
		const files = parseCoverageFiles(qualityFiles);
		expect(files?.packages.map((p) => p.language)).toContain("rust");
		const ts = files?.packages.find((p) => p.language === "typescript");
		const raw = qualityFiles.packages.find((p) => p.name === ts?.name);
		expect(ts?.files).toHaveLength(raw?.files.length ?? -1);
		const [first] = ts?.files ?? [];
		expect(first?.statements).not.toBeNull();
		expect(first?.regions).toBeNull();
		const rust = files?.packages.find((p) => p.language === "rust");
		expect(rust?.files[0]?.regions).not.toBeNull();
		expect(rust?.files[0]?.branches).toBeNull();
	});

	it("drops files, packages and whole files that don't match", () => {
		const files = parseCoverageFiles({
			...head,
			packages: [
				{
					name: "apps/desktop",
					language: "typescript",
					report: "typescript/desktop",
					files: [
						["src/a.ts", 1, 2, 1, 1, 0, 0, 3, 4],
						// Too short, more covered than there is, and paths that leave the package.
						["src/b.ts", 1, 2, 1, 1, 0, 0],
						["src/c.ts", 3, 2, 1, 1, 0, 0, 3, 4],
						["../d.ts", 1, 2, 1, 1, 0, 0, 3, 4],
						["/e.ts", 1, 2, 1, 1, 0, 0, 3, 4],
						["src//f.ts", 1, 2, 1, 1, 0, 0, 3, 4],
						["src\\g.ts", 1, 2, 1, 1, 0, 0, 3, 4],
					],
				},
				{
					name: "crates/core",
					language: "rust",
					report: null,
					files: [["src/lib.rs", 5, 10, 1, 2, 7, 9]],
				},
				{ name: "crates/os", language: "rust", report: "../../x", files: [] },
				{ name: "crates/vm", language: "go", report: null, files: [] },
			],
		});
		expect(files?.packages).toEqual([
			{
				name: "apps/desktop",
				language: "typescript",
				report: "typescript/desktop",
				files: [
					{
						path: "src/a.ts",
						lines: { covered: 1, total: 2 },
						functions: { covered: 1, total: 1 },
						branches: { covered: 0, total: 0 },
						statements: { covered: 3, total: 4 },
						regions: null,
					},
				],
			},
			{
				name: "crates/core",
				language: "rust",
				report: null,
				files: [
					{
						path: "src/lib.rs",
						lines: { covered: 5, total: 10 },
						functions: { covered: 1, total: 2 },
						branches: null,
						statements: null,
						regions: { covered: 7, total: 9 },
					},
				],
			},
		]);
		expect(parseCoverageFiles({ ...head, version: 2, packages: [] })).toBeNull();
		expect(parseCoverageFiles({ ...head, sha: "main", packages: [] })).toBeNull();
		expect(parseCoverageFiles({ ...head, packages: {} })).toBeNull();
		expect(parseCoverageFiles([])).toBeNull();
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
