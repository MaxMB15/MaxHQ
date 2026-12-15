// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS, percentAxis, type Chart, type Datum, type Series } from "./chart";
import type {
	Count,
	CoverageFiles,
	FileCoverage,
	PackageCoverage,
	PackageFiles,
	QualityRecord,
	SiteData,
	TestSuite,
} from "./data";
import type { Format } from "./format";
import type { Translate } from "./i18n";
import { perVersion, previousVersion, reportOf, type LatestRun } from "./quality";
import { commitUrl, type Site } from "./site";

export type Language = "typescript" | "rust";

export const LANGUAGE_NAMES: Record<Language, string> = { typescript: "TypeScript", rust: "Rust" };

export type Metric = "lines" | "statements" | "functions" | "branches" | "regions";

/** What each language measures, in the order the page shows them. */
export const METRICS: Record<Language, Metric[]> = {
	typescript: ["lines", "statements", "functions", "branches"],
	rust: ["lines", "functions", "regions"],
};

/** How many runs a package's sparkline goes back. */
export const SPARK_POINTS = 20;

/** How many files the least covered list shows. */
export const LEAST_FILES = 20;

/** A share as a number from 0 to 100 and as the page shows it. */
export type Share = { value: number; text: string };

export type MeterRow = { key: Metric; label: string; share: Share };

export type LanguageSummary = {
	language: Language;
	/** Line coverage, or null when the latest run didn't measure the language. */
	lines: Share | null;
	/** Covered lines out of the total, when the packages add up. */
	counts: string | null;
	/** The change since the previous version, or "". */
	note: string;
	/** The other metrics, after lines. */
	meters: MeterRow[];
};

export type SuiteRow = {
	key: string;
	name: string;
	/** A package path, set in the monospace face. */
	mono: boolean;
	tool: string;
	color: string;
	passed: string | null;
	failed: string | null;
	skipped: string | null;
	failing: boolean;
};

export type TestsSummary = {
	passed: string | null;
	failed: string;
	skipped: string;
	failing: boolean;
	rows: SuiteRow[];
	/** Whether the rows are suites, or only languages in an older record. */
	bySuite: boolean;
};

export type TrendOption = { key: Metric; label: string; chart: Chart };

export type PackageRow = {
	name: string;
	language: Language;
	/** Covered and total lines, such as 18,747 / 20,220. */
	lines: string;
	totalLines: number;
	share: Share;
	functions: Share | null;
	/** Branches for TypeScript, regions for Rust. */
	branches: Share | null;
	/** The change in line coverage since the run before, in points. */
	change: Share | null;
	/** Line coverage at each of the last runs, oldest first. */
	spark: (number | null)[];
	sparkText: string | null;
	/** The HTML report, or null when the run didn't keep one. */
	report: string | null;
};

export type FileRow = {
	package: string;
	path: string;
	language: Language;
	lines: string;
	share: Share;
	uncovered: string;
	report: string | null;
};

export type FilesSummary = {
	sha: string;
	/** Each package's folder of per-file report pages, when its report is there. */
	reports: Record<string, string>;
	least: FileRow[];
};

/** Everything the test coverage page shows, formatted for its language. */
export type CoverageModel = {
	latest: LatestRun | null;
	summary: LanguageSummary[] | null;
	tests: TestsSummary | null;
	trend: TrendOption[];
	packages: PackageRow[];
	/** Null when there's no files.json yet. */
	files: FilesSummary | null;
};

const short = (sha: string) => sha.slice(0, 8);
const nameOf = (r: QualityRecord) => (r.appVersion ? `v${r.appVersion}` : short(r.sha));

/**
 * A share of counts, rounded down to one decimal so 100 % means every line.
 * Nothing to cover counts as fully covered, as in the reports.
 */
export const shareOf = ({ covered, total }: Count): number =>
	total > 0 ? Math.floor((covered / total) * 1000) / 10 : 100;

export const share = (value: number, fmt: Format): Share => ({ value, text: fmt.percent(value) });

const counted = (count: Count, fmt: Format): Share => share(shareOf(count), fmt);

export const metricLabel = (metric: Metric, t: Translate): string => {
	switch (metric) {
		case "lines":
			return t("Lines");
		case "statements":
			return t("Statements");
		case "functions":
			return t("Functions");
		case "branches":
			return t("Branches");
		case "regions":
			return t("Regions");
	}
};

const valueOf = (r: QualityRecord, language: Language, metric: Metric): number | null => {
	const totals = r.coverage[language] as Partial<Record<Metric, number>> | null;
	return totals?.[metric] ?? null;
};

const latestRun = (latest: QualityRecord, site: Site, fmt: Format): LatestRun => ({
	sha: short(latest.sha),
	version: latest.appVersion ? `v${latest.appVersion}` : null,
	date: fmt.date(latest.date),
	commitUrl: commitUrl(site, latest.sha),
	runUrl: latest.runUrl,
});

const sum = (counts: Count[]): Count =>
	counts.reduce((a, c) => ({ covered: a.covered + c.covered, total: a.total + c.total }), {
		covered: 0,
		total: 0,
	});

const summary = (
	latest: QualityRecord,
	before: QualityRecord | null,
	t: Translate,
	fmt: Format
): LanguageSummary[] =>
	(["typescript", "rust"] as const).map((language) => {
		const lines = valueOf(latest, language, "lines");
		const then = before ? valueOf(before, language, "lines") : null;
		const since = before ? nameOf(before) : "";
		const points = (n: number) => t("{{n}} pts", { n: fmt.signed(Math.round(n * 10) / 10) });
		const note =
			lines === null || then === null
				? ""
				: lines === then
					? t("same as {{version}}", { version: since })
					: t("{{change}} since {{version}}", {
							change: points(lines - then),
							version: since,
						});
		const packages = latest.coverage.packages.filter((p) => p.language === language);
		const total = sum(packages.map((p) => ({ covered: p.coveredLines, total: p.totalLines })));
		return {
			language,
			lines: lines === null ? null : share(lines, fmt),
			counts:
				lines === null || total.total === 0
					? null
					: t("{{covered}} of {{total}} lines", {
							covered: fmt.number(total.covered),
							total: fmt.number(total.total),
						}),
			note,
			meters:
				lines === null
					? []
					: METRICS[language].slice(1).flatMap((key) => {
							const value = valueOf(latest, language, key);
							return value === null
								? []
								: [{ key, label: metricLabel(key, t), share: share(value, fmt) }];
						}),
		};
	});

const SUITE_TOOLS: Record<TestSuite["runner"], string> = {
	vitest: "vitest",
	cargo: "cargo test",
	node: "node --test",
};

const SUITE_COLORS: Record<TestSuite["runner"], string> = {
	vitest: COLORS.typescript,
	cargo: COLORS.rust,
	node: COLORS.other,
};

const tests = (latest: QualityRecord, t: Translate, fmt: Format): TestsSummary => {
	const { rust, typescript, scripts, failed, skipped, suites } = latest.tests;
	const n = (v: number | null) => (v === null ? null : fmt.number(v));
	const passed =
		rust === null && typescript === null && scripts === null
			? null
			: (rust ?? 0) + (typescript ?? 0) + (scripts ?? 0);
	const rows: SuiteRow[] = suites
		? suites.map((s) => ({
				key: `${s.runner}:${s.name}`,
				name: s.runner === "cargo" ? "Rust" : s.runner === "node" ? t("Scripts") : s.name,
				mono: s.runner === "vitest",
				tool: SUITE_TOOLS[s.runner],
				color: SUITE_COLORS[s.runner],
				passed: n(s.passed),
				failed: n(s.failed),
				skipped: n(s.skipped),
				failing: (s.failed ?? 0) > 0,
			}))
		: // An older record only counts what passed, per language.
			[
				{ runner: "vitest" as const, name: "TypeScript", value: typescript },
				{ runner: "cargo" as const, name: "Rust", value: rust },
				{ runner: "node" as const, name: t("Scripts"), value: scripts },
			].map(({ runner, name, value }) => ({
				key: runner,
				name,
				mono: false,
				tool: SUITE_TOOLS[runner],
				color: SUITE_COLORS[runner],
				passed: n(value),
				failed: null,
				skipped: null,
				failing: false,
			}));
	return {
		passed: n(passed),
		failed: fmt.number(failed),
		skipped: fmt.number(skipped),
		failing: failed > 0,
		rows,
		bySuite: suites !== null,
	};
};

const trend = (records: QualityRecord[], t: Translate, fmt: Format): TrendOption[] => {
	const points = perVersion(records).filter((r) => r.coverage.typescript || r.coverage.rust);
	if (!points.length) return [];
	const metrics: Metric[] = ["lines", "functions", "statements", "branches", "regions"];
	return metrics.flatMap((metric) => {
		const languages = (["typescript", "rust"] as const).filter(
			(language) =>
				METRICS[language].includes(metric) &&
				points.some((r) => valueOf(r, language, metric) !== null)
		);
		if (!languages.length) return [];
		const series: Series[] = languages.map((language) => ({
			key: language,
			label: LANGUAGE_NAMES[language],
			color: COLORS[language],
		}));
		const data: Datum[] = points.map((r) => {
			const values = languages.map((language) => valueOf(r, language, metric));
			return {
				label: nameOf(r),
				title: `${nameOf(r)} · ${fmt.date(r.date)} · ${short(r.sha)}`,
				values,
				cells: values.map((v) => (v === null ? "—" : fmt.percent(v))),
			};
		});
		const all = data.flatMap((d) => d.values.filter((v): v is number => v !== null));
		const chart: Chart = {
			kind: "line",
			category: t("Release"),
			series,
			data,
			...percentAxis(all, fmt.wholePercent),
		};
		return [{ key: metric, label: metricLabel(metric, t), chart }];
	});
};

const packageRow = (
	p: PackageCoverage,
	latest: QualityRecord,
	records: QualityRecord[],
	fmt: Format,
	t: Translate,
	hasReport: (path: string) => boolean
): PackageRow => {
	const index = records.findIndex((r) => r.sha === latest.sha);
	const before = index > 0 ? records[index - 1] : index < 0 ? records.at(-1) : undefined;
	const then = before?.coverage.packages.find((q) => q.name === p.name);
	const diff = then ? Math.round((p.lines - then.lines) * 10) / 10 : null;
	const upTo = index < 0 ? [...records, latest] : records.slice(0, index + 1);
	const spark = upTo
		.slice(-SPARK_POINTS)
		.map((r) => r.coverage.packages.find((q) => q.name === p.name)?.lines ?? null);
	const measured = spark.filter((v): v is number => v !== null);
	const report = reportOf(latest, p.name, p.language);
	const third = p.language === "typescript" ? p.branches : p.regions;
	return {
		name: p.name,
		language: p.language,
		lines: `${fmt.number(p.coveredLines)} / ${fmt.number(p.totalLines)}`,
		totalLines: p.totalLines,
		share: share(p.lines, fmt),
		functions: p.functions && counted(p.functions, fmt),
		branches: third && counted(third, fmt),
		change:
			diff === null ? null : { value: diff, text: t("{{n}} pts", { n: fmt.signed(diff) }) },
		spark,
		sparkText:
			measured.length > 1
				? t("from {{first}} to {{last}}", {
						first: fmt.percent(measured[0]!),
						last: fmt.percent(measured.at(-1)!),
					})
				: null,
		report: report && hasReport(report) ? report : null,
	};
};

const uncoveredOf = (f: FileCoverage) => f.lines.total - f.lines.covered;

/** Where a file's page sits in its package's HTML report. */
export const fileReport = (folder: string | undefined, path: string): string | null =>
	folder ? `${folder}/${path}.html` : null;

/**
 * The files with the most uncovered lines across every package, the lower
 * coverage first among equals.
 */
export const leastCovered = (
	packages: PackageFiles[],
	count = LEAST_FILES
): { pkg: PackageFiles; file: FileCoverage }[] =>
	packages
		.flatMap((pkg) => pkg.files.map((file) => ({ pkg, file })))
		.filter(({ file }) => uncoveredOf(file) > 0)
		.sort(
			(a, b) =>
				uncoveredOf(b.file) - uncoveredOf(a.file) ||
				shareOf(a.file.lines) - shareOf(b.file.lines) ||
				`${a.pkg.name}/${a.file.path}`.localeCompare(`${b.pkg.name}/${b.file.path}`)
		)
		.slice(0, count);

const filesSummary = (
	files: CoverageFiles,
	latest: QualityRecord | null,
	fmt: Format,
	hasReport: (path: string) => boolean
): FilesSummary => {
	// A file's page is linked when its package's report made it to the site.
	const reports: Record<string, string> = {};
	for (const pkg of files.packages) {
		const index = latest ? reportOf(latest, pkg.name, pkg.language) : null;
		if (pkg.report && index && hasReport(index))
			reports[pkg.name] = `quality/reports/${pkg.report}`;
	}
	return {
		sha: short(files.sha),
		reports,
		least: leastCovered(files.packages).map(({ pkg, file }) => ({
			package: pkg.name,
			path: file.path,
			language: pkg.language,
			lines: `${fmt.number(file.lines.covered)} / ${fmt.number(file.lines.total)}`,
			share: counted(file.lines, fmt),
			uncovered: fmt.number(uncoveredOf(file)),
			report: fileReport(reports[pkg.name], file.path),
		})),
	};
};

export const coverageModel = (
	data: SiteData,
	site: Site,
	t: Translate,
	fmt: Format,
	/** Whether the site data holds this report; a row without one shows no link. */
	hasReport: (path: string) => boolean = () => true
): CoverageModel => {
	const latest = data.qualityLatest;
	const records = data.qualityHistory?.records ?? (latest ? [latest] : []);
	const files = data.qualityFiles ?? null;
	return {
		latest: latest && latestRun(latest, site, fmt),
		summary: latest && summary(latest, previousVersion(records, latest), t, fmt),
		tests: latest && tests(latest, t, fmt),
		trend: trend(records, t, fmt),
		packages: latest
			? [...latest.coverage.packages]
					.sort((a, b) => a.lines - b.lines || a.name.localeCompare(b.name))
					.map((p) => packageRow(p, latest, records, fmt, t, hasReport))
			: [],
		// A run that measured no files reads the same as no files.json.
		files:
			files && files.packages.some((p) => p.files.length > 0)
				? filesSummary(files, latest, fmt, hasReport)
				: null,
	};
};

// The file explorer, which runs in the browser on files.json.

/** A folder or a file in the explorer, with its counts summed from the files under it. */
export type TreeNode = {
	/** The row's label: one path part, or several for a folder with only one folder in it. */
	name: string;
	/** The path inside the package, without a trailing slash. */
	path: string;
	file: FileCoverage | null;
	children: TreeNode[];
	/** Files under a folder; 1 for a file. */
	files: number;
	lines: Count;
	functions: Count;
	/** Branches for TypeScript, regions for Rust. */
	branches: Count;
};

const zero = (): Count => ({ covered: 0, total: 0 });

const add = (a: Count, b: Count) => {
	a.covered += b.covered;
	a.total += b.total;
};

const folder = (name: string, path: string): TreeNode => ({
	name,
	path,
	file: null,
	children: [],
	files: 0,
	lines: zero(),
	functions: zero(),
	branches: zero(),
});

/** Every part of `filter`, split on spaces, is somewhere in the path, ignoring case. */
export const matches = (path: string, filter: string): boolean => {
	const parts = filter.toLowerCase().split(/\s+/).filter(Boolean);
	const lower = path.toLowerCase();
	return parts.every((part) => lower.includes(part));
};

/**
 * The package's files as a folder tree, keeping those that match the filter.
 * A folder holding nothing but one folder joins it on one row, and the tree
 * starts below the folders every file shares, which `base` names.
 */
export const buildTree = (
	pkg: PackageFiles,
	filter = ""
): { base: string; root: TreeNode; total: number; shown: number } => {
	const root = folder("", "");
	for (const file of pkg.files) {
		if (!matches(file.path, filter)) continue;
		const parts = file.path.split("/");
		let node = root;
		const third = file.branches ?? file.regions ?? zero();
		const chain = [root];
		parts.slice(0, -1).forEach((part, i) => {
			const path = parts.slice(0, i + 1).join("/");
			let next = node.children.find((c) => c.file === null && c.path === path);
			if (!next) {
				next = folder(part, path);
				node.children.push(next);
			}
			node = next;
			chain.push(node);
		});
		node.children.push({
			name: parts.at(-1)!,
			path: file.path,
			file,
			children: [],
			files: 1,
			lines: { ...file.lines },
			functions: { ...file.functions },
			branches: { ...third },
		});
		for (const n of chain) {
			n.files += 1;
			add(n.lines, file.lines);
			add(n.functions, file.functions);
			add(n.branches, third);
		}
	}
	const join = (node: TreeNode): TreeNode => {
		let current = node;
		while (current.file === null && current.children.length === 1) {
			const only = current.children[0]!;
			if (only.file !== null) break;
			current = { ...only, name: `${current.name}/${only.name}` };
		}
		return { ...current, children: current.children.map(join) };
	};
	let top = root;
	while (top.children.length === 1 && top.children[0]!.file === null) top = top.children[0]!;
	return {
		base: top.path,
		root: { ...top, children: top.children.map(join) },
		total: pkg.files.length,
		shown: root.files,
	};
};

export type SortKey = "name" | "share" | "uncovered";
export type Sort = { key: SortKey; dir: "asc" | "desc" };

const uncovered = (n: TreeNode) => n.lines.total - n.lines.covered;

const compare = (sort: Sort) => (a: TreeNode, b: TreeNode) => {
	const sign = sort.dir === "asc" ? 1 : -1;
	if (sort.key === "name") {
		// Folders first, as a file browser lists them.
		if ((a.file === null) !== (b.file === null)) return a.file === null ? -1 : 1;
		return sign * a.name.localeCompare(b.name);
	}
	const by =
		sort.key === "share" ? shareOf(a.lines) - shareOf(b.lines) : uncovered(a) - uncovered(b);
	return sign * by || a.name.localeCompare(b.name);
};

export type TreeRow = { node: TreeNode; depth: number; open: boolean };

/** The rows a reader sees: each folder's children, sorted, under the open folders. */
export const treeRows = (root: TreeNode, open: ReadonlySet<string>, sort: Sort): TreeRow[] => {
	const rows: TreeRow[] = [];
	const walk = (node: TreeNode, depth: number) => {
		for (const child of [...node.children].sort(compare(sort))) {
			const isOpen = child.file === null && open.has(child.path);
			rows.push({ node: child, depth, open: isOpen });
			if (isOpen) walk(child, depth + 1);
		}
	};
	walk(root, 0);
	return rows;
};

/** Every folder's path, to open them all. */
export const folderPaths = (root: TreeNode): string[] =>
	root.children.flatMap((child) =>
		child.file === null ? [child.path, ...folderPaths(child)] : []
	);

/** The first press of each explorer column: names A to Z, coverage lowest first, gaps biggest first. */
export const TREE_SORT_FIRST: Record<SortKey, Sort["dir"]> = {
	name: "asc",
	share: "asc",
	uncovered: "desc",
};

export type PackageSortKey = "name" | "lines" | "share" | "functions" | "branches" | "change";
export type PackageSort = { key: PackageSortKey; dir: "asc" | "desc" };

/** The first press of each package column: names A to Z, sizes biggest first, coverage lowest first. */
export const PACKAGE_SORT_FIRST: Record<PackageSortKey, PackageSort["dir"]> = {
	name: "asc",
	lines: "desc",
	share: "asc",
	functions: "asc",
	branches: "asc",
	change: "asc",
};

const packageValue = (row: PackageRow, key: PackageSortKey): number | null => {
	switch (key) {
		case "name":
			return null;
		case "lines":
			return row.totalLines;
		case "share":
			return row.share.value;
		case "functions":
			return row.functions?.value ?? null;
		case "branches":
			return row.branches?.value ?? null;
		case "change":
			return row.change?.value ?? null;
	}
};

/** The package rows in a column's order. A row without that number goes last either way. */
export const sortPackages = (rows: PackageRow[], sort: PackageSort): PackageRow[] => {
	const sign = sort.dir === "asc" ? 1 : -1;
	return [...rows].sort((a, b) => {
		if (sort.key === "name") return sign * a.name.localeCompare(b.name);
		const x = packageValue(a, sort.key);
		const y = packageValue(b, sort.key);
		if (x === null || y === null) {
			if (x !== y) return x === null ? 1 : -1;
			return a.name.localeCompare(b.name);
		}
		return sign * (x - y) || a.name.localeCompare(b.name);
	});
};
