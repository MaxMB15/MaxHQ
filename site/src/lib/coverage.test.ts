// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import qualityFiles from "../../fixtures/data/quality/files.json";
import qualityHistory from "../../fixtures/data/quality/history.json";
import qualityLatest from "../../fixtures/data/quality/latest.json";
import release from "../../fixtures/release.json";
import { DICTS, renderPage } from "../entry-server";
import type { Inputs } from "../model";
import {
	buildTree,
	coverageModel,
	folderPaths,
	leastCovered,
	shareOf,
	sortPackages,
	treeRows,
	type PackageRow,
} from "./coverage";
import {
	parseCoverageFiles,
	parseQualityHistory,
	parseQualityRecord,
	type Count,
	type FileCoverage,
	type PackageFiles,
	type SiteData,
} from "./data";
import { formatFor } from "./format";
import { MISSING, translator } from "./i18n";
import { parseRelease } from "./release";
import type { Site } from "./site";

const SITE: Site = { repo: "Example-User/MaxHQ", url: "https://example-user.github.io/MaxHQ/" };
const t = translator(DICTS.en);
const fmt = formatFor("en");

const DATA: SiteData = {
	downloadsLatest: null,
	downloadsHistory: null,
	qualityLatest: parseQualityRecord(qualityLatest),
	qualityHistory: parseQualityHistory(qualityHistory),
	qualityFiles: parseCoverageFiles(qualityFiles),
};

const EMPTY: SiteData = {
	downloadsLatest: null,
	downloadsHistory: null,
	qualityLatest: null,
	qualityHistory: null,
};

const count = (covered: number, total: number): Count => ({ covered, total });

const file = (path: string, covered: number, total: number): FileCoverage => ({
	path,
	lines: count(covered, total),
	functions: count(1, 2),
	branches: count(covered, total),
	statements: count(covered, total),
	regions: null,
});

const pkg = (files: FileCoverage[], name = "apps/desktop"): PackageFiles => ({
	name,
	language: "typescript",
	report: "typescript/desktop",
	files,
});

describe("coverageModel", () => {
	it("is empty all through without data", () => {
		expect(coverageModel(EMPTY, SITE, t, fmt)).toEqual({
			latest: null,
			summary: null,
			tests: null,
			trend: [],
			packages: [],
			files: null,
		});
	});

	it("sums up each language, with the change since the version before", () => {
		const model = coverageModel(DATA, SITE, t, fmt);
		const [typescript, rust] = model.summary ?? [];
		expect(typescript?.lines?.text).toBe("75.9%");
		expect(typescript?.meters.map((m) => m.key)).toEqual([
			"statements",
			"functions",
			"branches",
		]);
		expect(typescript?.note).toBe("+1.4 pts since v0.1.7");
		expect(typescript?.counts).toMatch(/^[\d,]+ of [\d,]+ lines$/);
		expect(rust?.meters.map((m) => m.key)).toEqual(["functions", "regions"]);
		expect(model.latest?.commitUrl).toBe(
			`https://github.com/Example-User/MaxHQ/commit/${qualityLatest.sha}`
		);
	});

	it("counts tests by suite, and by language for an older record", () => {
		const model = coverageModel(DATA, SITE, t, fmt);
		expect(model.tests?.bySuite).toBe(true);
		expect(model.tests?.rows.map((r) => [r.name, r.tool])).toEqual([
			["apps/desktop", "vitest"],
			["apps/mobile", "vitest"],
			["packages/shared", "vitest"],
			["Rust", "cargo test"],
			["Scripts", "node --test"],
		]);
		const old = parseQualityRecord(qualityHistory.records[0])!;
		const older = coverageModel({ ...EMPTY, qualityLatest: old }, SITE, t, fmt);
		expect(older.tests?.bySuite).toBe(false);
		expect(older.tests?.rows.map((r) => [r.name, r.passed, r.failed])).toEqual([
			["TypeScript", "3,601", null],
			["Rust", "4,306", null],
			["Scripts", "18", null],
		]);
		expect(older.summary?.[0]?.lines).toBeNull();
		expect(older.trend).toEqual([]);
	});

	it("charts each measure for the languages that have it", () => {
		const { trend } = coverageModel(DATA, SITE, t, fmt);
		expect(trend.map((o) => [o.key, o.chart.series.map((s) => s.key)])).toEqual([
			["lines", ["typescript", "rust"]],
			["functions", ["typescript", "rust"]],
			["statements", ["typescript"]],
			["branches", ["typescript"]],
			["regions", ["rust"]],
		]);
		// One point per release, from the first one with coverage.
		expect(trend[0]?.chart.data.map((d) => d.label)).toEqual([
			"v0.1.5",
			"v0.1.6",
			"v0.1.7",
			"v0.1.8",
		]);
	});

	it("lists every package lowest first, with its change and history", () => {
		const { packages } = coverageModel(DATA, SITE, t, fmt);
		const shares = packages.map((p) => p.share.value);
		expect(shares).toEqual([...shares].sort((a, b) => a - b));
		expect(packages).toHaveLength(qualityLatest.coverage.packages.length);
		const mobile = packages.find((p) => p.name === "apps/mobile")!;
		expect(mobile.change?.text).toMatch(/^\+\d+(\.\d)? pts$/);
		// Records from before coverage was measured have no point.
		expect(mobile.spark.slice(0, 3)).toEqual([null, null, null]);
		expect(mobile.spark.at(-1)).toBe(mobile.share.value);
		expect(mobile.sparkText).toMatch(/^from .+ to .+$/);
		expect(mobile.functions?.text).toMatch(/%$/);
		expect(mobile.report).toBe("quality/reports/typescript/mobile/index.html");
	});

	it("links reports only when the site data holds them", () => {
		const model = coverageModel(DATA, SITE, t, fmt, () => false);
		expect(model.packages.every((p) => p.report === null)).toBe(true);
		expect(model.files?.reports).toEqual({});
		expect(model.files?.least.every((f) => f.report === null)).toBe(true);
		const linked = coverageModel(DATA, SITE, t, fmt);
		expect(linked.files?.reports["apps/desktop"]).toBe("quality/reports/typescript/desktop");
		const first = linked.files?.least.find((f) => f.package === "crates/daemon");
		expect(first?.report).toMatch(
			/^quality\/reports\/rust\/coverage\/.+\/crates\/daemon\/.+\.rs\.html$/
		);
	});

	it("treats a files.json without files as none", () => {
		const files = {
			version: 1 as const,
			sha: "abcdef12",
			date: qualityLatest.date,
			packages: [],
		};
		expect(coverageModel({ ...DATA, qualityFiles: files }, SITE, t, fmt).files).toBeNull();
	});
});

describe("least covered files", () => {
	it("puts the most uncovered lines first, then the lower share, and skips full files", () => {
		const list = leastCovered(
			[
				pkg([file("a.ts", 90, 100), file("b.ts", 0, 10), file("full.ts", 5, 5)]),
				pkg([file("c.ts", 0, 10), file("d.ts", 80, 100)], "apps/mobile"),
			],
			4
		);
		expect(list.map(({ pkg: p, file: f }) => `${p.name}/${f.path}`)).toEqual([
			"apps/mobile/d.ts",
			// Ten lines each: the lower share first, then by path.
			"apps/desktop/b.ts",
			"apps/mobile/c.ts",
			"apps/desktop/a.ts",
		]);
	});

	it("rounds a share down, so 100% means every line", () => {
		expect(shareOf(count(9999, 10000))).toBe(99.9);
		expect(shareOf(count(1, 3))).toBe(33.3);
		expect(shareOf(count(0, 0))).toBe(100);
	});
});

describe("the file tree", () => {
	const files = pkg([
		file("src/a/x.ts", 1, 10),
		file("src/a/y.ts", 5, 10),
		file("src/b/deep/only/z.ts", 10, 10),
		file("src/main.ts", 2, 4),
	]);

	it("starts below the folders every file shares, and adds up each folder", () => {
		const { base, root, total, shown } = buildTree(files);
		expect([base, total, shown]).toEqual(["src", 4, 4]);
		expect(root.children.map((c) => c.name)).toEqual(["a", "b/deep/only", "main.ts"]);
		const a = root.children[0]!;
		expect([a.files, a.lines, a.branches]).toEqual([2, count(6, 20), count(6, 20)]);
		expect(a.functions).toEqual(count(2, 4));
		expect(root.lines).toEqual(count(18, 34));
		expect(folderPaths(root)).toEqual(["src/a", "src/b/deep/only"]);
	});

	it("keeps the files whose path has every part of the filter", () => {
		const { base, root, shown, total } = buildTree(files, "A  X");
		expect([base, shown, total]).toEqual(["src/a", 1, 4]);
		expect(root.children.map((c) => c.path)).toEqual(["src/a/x.ts"]);
		expect(buildTree(files, "nothing").shown).toBe(0);
	});

	it("shows the open folders' files, sorted within each folder", () => {
		const { root } = buildTree(files);
		const byName = treeRows(root, new Set(["src/a"]), { key: "name", dir: "asc" });
		expect(byName.map((r) => [r.node.name, r.depth, r.open])).toEqual([
			["a", 0, true],
			["x.ts", 1, false],
			["y.ts", 1, false],
			["b/deep/only", 0, false],
			["main.ts", 0, false],
		]);
		const byGap = treeRows(root, new Set(), { key: "uncovered", dir: "desc" });
		expect(byGap.map((r) => r.node.name)).toEqual(["a", "main.ts", "b/deep/only"]);
		const byShare = treeRows(root, new Set(), { key: "share", dir: "asc" });
		expect(byShare.map((r) => r.node.name)).toEqual(["a", "main.ts", "b/deep/only"]);
	});
});

describe("sortPackages", () => {
	const row = (name: string, share: number, functions: number | null): PackageRow => ({
		name,
		language: "typescript",
		lines: "",
		totalLines: share * 10,
		share: { value: share, text: "" },
		functions: functions === null ? null : { value: functions, text: "" },
		branches: null,
		change: null,
		spark: [],
		sparkText: null,
		report: null,
	});
	const rows = [row("b", 50, null), row("a", 90, 10), row("c", 10, 70)];

	it("sorts by a column either way, with rows lacking the number last", () => {
		const names = (key: Parameters<typeof sortPackages>[1]) =>
			sortPackages(rows, key).map((r) => r.name);
		expect(names({ key: "share", dir: "asc" })).toEqual(["c", "b", "a"]);
		expect(names({ key: "name", dir: "desc" })).toEqual(["c", "b", "a"]);
		expect(names({ key: "functions", dir: "asc" })).toEqual(["a", "c", "b"]);
		expect(names({ key: "functions", dir: "desc" })).toEqual(["c", "a", "b"]);
		expect(names({ key: "lines", dir: "desc" })).toEqual(["a", "b", "c"]);
	});
});

describe("the coverage page", () => {
	const inputs: Inputs = {
		release: parseRelease(release, SITE.repo),
		data: DATA,
		site: SITE,
		hasReport: () => true,
	};

	it("carries the least covered files, and leaves the rest to the browser", () => {
		const page = renderPage("coverage", "en", inputs);
		const [top] = coverageModel(DATA, SITE, t, fmt).files?.least ?? [];
		expect(page.html).toContain(top!.path);
		expect(page.html).toContain("The file explorer needs JavaScript.");
		expect(page.html).not.toContain(MISSING);
		// The page data is in every page of every language, so it stays small.
		expect(page.data.length).toBeLessThan(40_000);
	});

	it("says plainly what's missing without data", () => {
		const page = renderPage("coverage", "nl", { ...inputs, data: EMPTY });
		expect(page.html).toContain(DICTS.nl["Not measured yet"]);
		expect(page.html).toContain(DICTS.nl["No per-file numbers yet"]);
		expect(page.html).not.toContain(MISSING);
		const noFiles = renderPage("coverage", "en", {
			...inputs,
			data: { ...DATA, qualityFiles: null },
		});
		expect(noFiles.html).toContain("No per-file numbers yet");
		expect(noFiles.html).not.toContain("quality/files.json");
	});
});
