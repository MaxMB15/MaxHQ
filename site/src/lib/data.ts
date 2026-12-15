// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The data files the site reads, written by scripts/site/downloads.mjs and
// scripts/site/quality.mjs onto the site-data branch. Each guard checks the
// shape by hand and keeps what matches, so one bad record drops out instead
// of taking a whole chart with it, and a bad file shows an empty state.

export const PLATFORMS = ["macos", "windows", "linux", "android"] as const;
export type Platform = (typeof PLATFORMS)[number];

export type Totals = {
	installer: number;
	update: number;
	maxd: number;
	updateCheck: number;
	phoneUpdateCheck: number;
};

export type AssetKind =
	"installer" | "update" | "maxd" | "update-check" | "phone-update-check" | "other";

export type ReleaseAssetCount = {
	name: string;
	kind: AssetKind;
	platform: Platform | null;
	arch: "aarch64" | "x64" | null;
	count: number;
};

export type ReleaseCounts = {
	tag: string;
	publishedAt: string;
	prerelease: boolean;
	totals: Totals;
	assets: ReleaseAssetCount[];
};

export type DownloadsLatest = {
	version: 1;
	generatedAt: string;
	repo: string;
	totals: Totals;
	platforms: Record<Platform, number>;
	/** Newest first. */
	releases: ReleaseCounts[];
};

export type DownloadsDay = {
	/** YYYY-MM-DD in UTC. */
	date: string;
	totals: Totals;
	platforms: Record<Platform, number>;
};

/** Running totals at each day's snapshot, oldest first. */
export type DownloadsHistory = { version: 1; days: DownloadsDay[] };

export type TypeScriptCoverage = {
	lines: number;
	statements: number;
	functions: number;
	branches: number;
};
export type RustCoverage = { lines: number; functions: number; regions: number };

/** A coverage metric as counts: how many of the total the tests reach. */
export type Count = { covered: number; total: number };

export type PackageCoverage = {
	name: string;
	language: "typescript" | "rust";
	lines: number;
	coveredLines: number;
	totalLines: number;
	/** Null in records from before they were kept, and for a run that missed them. */
	functions: Count | null;
	/** TypeScript only. */
	branches: Count | null;
	/** Rust only. */
	regions: Count | null;
};

export type TestRunner = "vitest" | "cargo" | "node";

/** One test suite's counts, null when the run has no report from it. */
export type TestSuite = {
	/** The package for vitest, `workspace` for cargo and `scripts` for node. */
	name: string;
	runner: TestRunner;
	passed: number | null;
	failed: number | null;
	skipped: number | null;
};

export type QualityRecord = {
	version: 1;
	sha: string;
	date: string;
	runUrl: string | null;
	appVersion: string | null;
	coverage: {
		typescript: TypeScriptCoverage | null;
		rust: RustCoverage | null;
		packages: PackageCoverage[];
	};
	tests: {
		rust: number | null;
		typescript: number | null;
		scripts: number | null;
		failed: number;
		skipped: number;
		/** Null in records from before suites were counted. */
		suites: TestSuite[] | null;
	};
	lint: {
		clippyWarnings: number | null;
		eslintErrors: number | null;
		eslintWarnings: number | null;
	};
	typecheckErrors: number | null;
	advisories: { rust: number | null; npm: number | null };
	size: {
		linesOfCode: Record<string, number>;
		files: number;
		desktopBundleBytes: number | null;
		desktopBundleGzipBytes: number | null;
	};
	dependencies: { cargo: number | null; npm: number | null };
};

/** Oldest first. */
export type QualityHistory = { version: 1; records: QualityRecord[] };

/** One file's coverage, by its path inside its package's folder. */
export type FileCoverage = {
	path: string;
	lines: Count;
	functions: Count;
	/** TypeScript only. */
	branches: Count | null;
	/** TypeScript only. */
	statements: Count | null;
	/** Rust only. */
	regions: Count | null;
};

export type PackageFiles = {
	/** The package's folder in the repository. */
	name: string;
	language: "typescript" | "rust";
	/** The folder under quality/reports/ with a page per file, or null. */
	report: string | null;
	files: FileCoverage[];
};

/** quality/files.json: coverage per file, from the latest run only. */
export type CoverageFiles = {
	version: 1;
	sha: string;
	date: string;
	packages: PackageFiles[];
};

export type SiteData = {
	downloadsLatest: DownloadsLatest | null;
	downloadsHistory: DownloadsHistory | null;
	qualityLatest: QualityRecord | null;
	qualityHistory: QualityHistory | null;
	/** Optional, so a test can leave it out; missing means no file data. */
	qualityFiles?: CoverageFiles | null;
};

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isPct = (v: unknown): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
const isTime = (v: unknown): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v));
const isDay = (v: unknown): v is string =>
	typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && isTime(`${v}T00:00:00Z`);
const countOrNull = (v: unknown): v is number | null => v === null || isCount(v);
const textOrNull = (v: unknown): v is string | null => v === null || typeof v === "string";

const isTotals = (v: unknown): v is Totals =>
	isObj(v) &&
	isCount(v.installer) &&
	isCount(v.update) &&
	isCount(v.maxd) &&
	isCount(v.updateCheck) &&
	isCount(v.phoneUpdateCheck);

const isPlatforms = (v: unknown): v is Record<Platform, number> =>
	isObj(v) && PLATFORMS.every((p) => isCount(v[p]));

const KINDS: readonly AssetKind[] = [
	"installer",
	"update",
	"maxd",
	"update-check",
	"phone-update-check",
	"other",
];

const isAssetCount = (v: unknown): v is ReleaseAssetCount =>
	isObj(v) &&
	typeof v.name === "string" &&
	KINDS.includes(v.kind as AssetKind) &&
	(v.platform === null || PLATFORMS.includes(v.platform as Platform)) &&
	(v.arch === null || v.arch === "aarch64" || v.arch === "x64") &&
	isCount(v.count);

const releaseCounts = (v: unknown): ReleaseCounts | null => {
	if (
		!isObj(v) ||
		typeof v.tag !== "string" ||
		!isTime(v.publishedAt) ||
		typeof v.prerelease !== "boolean" ||
		!isTotals(v.totals) ||
		!Array.isArray(v.assets)
	) {
		return null;
	}
	return {
		tag: v.tag,
		publishedAt: v.publishedAt,
		prerelease: v.prerelease,
		totals: v.totals,
		assets: v.assets.filter(isAssetCount),
	};
};

/** Reads downloads/latest.json, or null when its top level doesn't match. */
export const parseDownloadsLatest = (v: unknown): DownloadsLatest | null => {
	if (
		!isObj(v) ||
		v.version !== 1 ||
		!isTime(v.generatedAt) ||
		typeof v.repo !== "string" ||
		!isTotals(v.totals) ||
		!isPlatforms(v.platforms) ||
		!Array.isArray(v.releases)
	) {
		return null;
	}
	return {
		version: 1,
		generatedAt: v.generatedAt,
		repo: v.repo,
		totals: v.totals,
		platforms: v.platforms,
		releases: v.releases.flatMap((r) => releaseCounts(r) ?? []),
	};
};

const isDownloadsDay = (v: unknown): v is DownloadsDay =>
	isObj(v) && isDay(v.date) && isTotals(v.totals) && isPlatforms(v.platforms);

/**
 * Reads downloads/history.json. Days out of order or repeated are dropped
 * rather than trusted, since the daily chart subtracts each day from the next.
 */
export const parseDownloadsHistory = (v: unknown): DownloadsHistory | null => {
	if (!isObj(v) || v.version !== 1 || !Array.isArray(v.days)) return null;
	const days: DownloadsDay[] = [];
	for (const day of v.days) {
		if (!isDownloadsDay(day)) continue;
		const last = days.at(-1);
		if (last && last.date >= day.date) continue;
		days.push({ date: day.date, totals: day.totals, platforms: day.platforms });
	}
	return { version: 1, days };
};

const tsCoverage = (v: unknown): TypeScriptCoverage | null | undefined => {
	if (v === null) return null;
	if (
		isObj(v) &&
		isPct(v.lines) &&
		isPct(v.statements) &&
		isPct(v.functions) &&
		isPct(v.branches)
	) {
		return {
			lines: v.lines,
			statements: v.statements,
			functions: v.functions,
			branches: v.branches,
		};
	}
	return undefined;
};

const rustCoverage = (v: unknown): RustCoverage | null | undefined => {
	if (v === null) return null;
	if (isObj(v) && isPct(v.lines) && isPct(v.functions) && isPct(v.regions)) {
		return { lines: v.lines, functions: v.functions, regions: v.regions };
	}
	return undefined;
};

/** Counts whose covered part fits in the total, or null for anything else. */
const countOf = (covered: unknown, total: unknown): Count | null =>
	isCount(covered) && isCount(total) && covered <= total ? { covered, total } : null;

const countIn = (v: unknown): Count | null => (isObj(v) ? countOf(v.covered, v.total) : null);

/**
 * One coverage package. The counts added after the first records are read
 * when they're there and well formed, and are null otherwise, so the line
 * coverage of an older record still shows.
 */
const coveragePackage = (v: unknown): PackageCoverage | null => {
	if (
		!isObj(v) ||
		typeof v.name !== "string" ||
		(v.language !== "typescript" && v.language !== "rust") ||
		!isPct(v.lines) ||
		!isCount(v.coveredLines) ||
		!isCount(v.totalLines)
	)
		return null;
	const typescript = v.language === "typescript";
	return {
		name: v.name,
		language: v.language,
		lines: v.lines,
		coveredLines: v.coveredLines,
		totalLines: v.totalLines,
		functions: countIn(v.functions),
		branches: typescript ? countIn(v.branches) : null,
		regions: typescript ? null : countIn(v.regions),
	};
};

const RUNNERS: readonly TestRunner[] = ["vitest", "cargo", "node"];

const testSuite = (v: unknown): TestSuite | null =>
	isObj(v) &&
	typeof v.name === "string" &&
	RUNNERS.includes(v.runner as TestRunner) &&
	countOrNull(v.passed) &&
	countOrNull(v.failed) &&
	countOrNull(v.skipped)
		? {
				name: v.name,
				runner: v.runner as TestRunner,
				passed: v.passed,
				failed: v.failed,
				skipped: v.skipped,
			}
		: null;

const linesOfCode = (v: unknown): Record<string, number> | undefined => {
	if (!isObj(v)) return undefined;
	const out: Record<string, number> = {};
	for (const [lang, n] of Object.entries(v)) {
		if (!isCount(n)) return undefined;
		out[lang] = n;
	}
	return out;
};

/** Reads one quality record, or null when any part doesn't match the contract. */
export const parseQualityRecord = (v: unknown): QualityRecord | null => {
	if (
		!isObj(v) ||
		v.version !== 1 ||
		typeof v.sha !== "string" ||
		!/^[0-9a-f]{7,40}$/.test(v.sha)
	)
		return null;
	if (!isTime(v.date) || !textOrNull(v.runUrl) || !textOrNull(v.appVersion)) return null;
	const { coverage, tests, lint, advisories, size, dependencies } = v;
	if (!isObj(coverage) || !Array.isArray(coverage.packages)) return null;
	const typescript = tsCoverage(coverage.typescript);
	const rust = rustCoverage(coverage.rust);
	if (typescript === undefined || rust === undefined) return null;
	if (
		!isObj(tests) ||
		!countOrNull(tests.rust) ||
		!countOrNull(tests.typescript) ||
		!countOrNull(tests.scripts) ||
		!isCount(tests.failed) ||
		!isCount(tests.skipped)
	)
		return null;
	if (
		!isObj(lint) ||
		!countOrNull(lint.clippyWarnings) ||
		!countOrNull(lint.eslintErrors) ||
		!countOrNull(lint.eslintWarnings)
	)
		return null;
	if (!countOrNull(v.typecheckErrors)) return null;
	if (!isObj(advisories) || !countOrNull(advisories.rust) || !countOrNull(advisories.npm))
		return null;
	if (
		!isObj(size) ||
		!isCount(size.files) ||
		!countOrNull(size.desktopBundleBytes) ||
		!countOrNull(size.desktopBundleGzipBytes)
	)
		return null;
	const loc = linesOfCode(size.linesOfCode);
	if (!loc) return null;
	if (!isObj(dependencies) || !countOrNull(dependencies.cargo) || !countOrNull(dependencies.npm))
		return null;
	// A runUrl that isn't a web link never becomes one on the page.
	const runUrl =
		typeof v.runUrl === "string" && v.runUrl.startsWith("https://") ? v.runUrl : null;
	return {
		version: 1,
		sha: v.sha,
		date: v.date,
		runUrl,
		appVersion: v.appVersion,
		coverage: {
			typescript,
			rust,
			packages: coverage.packages.flatMap((p) => coveragePackage(p) ?? []),
		},
		tests: {
			rust: tests.rust,
			typescript: tests.typescript,
			scripts: tests.scripts,
			failed: tests.failed,
			skipped: tests.skipped,
			suites: Array.isArray(tests.suites)
				? tests.suites.flatMap((s) => testSuite(s) ?? [])
				: null,
		},
		lint: {
			clippyWarnings: lint.clippyWarnings,
			eslintErrors: lint.eslintErrors,
			eslintWarnings: lint.eslintWarnings,
		},
		typecheckErrors: v.typecheckErrors,
		advisories: { rust: advisories.rust, npm: advisories.npm },
		size: {
			linesOfCode: loc,
			files: size.files,
			desktopBundleBytes: size.desktopBundleBytes,
			desktopBundleGzipBytes: size.desktopBundleGzipBytes,
		},
		dependencies: { cargo: dependencies.cargo, npm: dependencies.npm },
	};
};

/** Reads quality/history.json, keeping the records that match, oldest first. */
export const parseQualityHistory = (v: unknown): QualityHistory | null => {
	if (!isObj(v) || v.version !== 1 || !Array.isArray(v.records)) return null;
	const records = v.records.flatMap((r) => parseQualityRecord(r) ?? []);
	records.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
	return { version: 1, records };
};

/**
 * A relative path the page can put in a link: no leading slash, no
 * backslash, and no empty, `.` or `..` part.
 */
const isRelativePath = (v: unknown): v is string =>
	typeof v === "string" &&
	v.length > 0 &&
	!v.includes("\\") &&
	v.split("/").every((part) => part !== "" && part !== "." && part !== "..");

/**
 * One file from files.json: its path, then covered and total counts in
 * pairs, for lines, functions, and branches and statements (TypeScript) or
 * regions (Rust).
 */
const coverageFile = (v: unknown, language: "typescript" | "rust"): FileCoverage | null => {
	if (!Array.isArray(v) || v.length !== (language === "typescript" ? 9 : 7)) return null;
	const [path, ...numbers] = v as unknown[];
	if (!isRelativePath(path)) return null;
	const pairs: Count[] = [];
	for (let i = 0; i < numbers.length; i += 2) {
		const count = countOf(numbers[i], numbers[i + 1]);
		if (!count) return null;
		pairs.push(count);
	}
	const [lines, functions, third, statements] = pairs as [Count, Count, Count, Count?];
	return language === "typescript"
		? { path, lines, functions, branches: third, statements: statements ?? null, regions: null }
		: { path, lines, functions, branches: null, statements: null, regions: third };
};

const packageFiles = (v: unknown): PackageFiles | null => {
	if (
		!isObj(v) ||
		!isRelativePath(v.name) ||
		(v.language !== "typescript" && v.language !== "rust") ||
		!(v.report === null || isRelativePath(v.report)) ||
		!Array.isArray(v.files)
	)
		return null;
	const language = v.language;
	return {
		name: v.name,
		language,
		report: v.report,
		files: v.files.flatMap((f) => coverageFile(f, language) ?? []),
	};
};

/**
 * Reads quality/files.json, keeping the packages and files that match. The
 * browser reads it too, for the file explorer, so it never throws.
 */
export const parseCoverageFiles = (v: unknown): CoverageFiles | null => {
	if (
		!isObj(v) ||
		v.version !== 1 ||
		typeof v.sha !== "string" ||
		!/^[0-9a-f]{7,40}$/.test(v.sha) ||
		!isTime(v.date) ||
		!Array.isArray(v.packages)
	)
		return null;
	return {
		version: 1,
		sha: v.sha,
		date: v.date,
		packages: v.packages.flatMap((p) => packageFiles(p) ?? []),
	};
};

/** Where each file sits under the data directory, and how to read it. */
export const DATA_FILES = {
	downloadsLatest: { path: "downloads/latest.json", parse: parseDownloadsLatest },
	downloadsHistory: { path: "downloads/history.json", parse: parseDownloadsHistory },
	qualityLatest: { path: "quality/latest.json", parse: parseQualityRecord },
	qualityHistory: { path: "quality/history.json", parse: parseQualityHistory },
	qualityFiles: { path: "quality/files.json", parse: parseCoverageFiles },
} as const;

/**
 * Reads the data files. A file that's missing, isn't JSON or doesn't match
 * comes back as null, and `warn` hears why, so the page shows an empty state
 * and the build log says what happened.
 */
export const loadSiteData = async (
	read: (path: string) => Promise<string>,
	warn: (message: string) => void = () => {}
): Promise<SiteData> => {
	const one = async <K extends keyof SiteData>(key: K): Promise<SiteData[K]> => {
		const { path, parse } = DATA_FILES[key];
		let raw: string;
		try {
			raw = await read(path);
		} catch {
			warn(`${path} is missing, so its part of the site shows an empty state.`);
			return null;
		}
		try {
			const parsed = (parse as (v: unknown) => SiteData[K])(JSON.parse(raw));
			if (parsed === null) warn(`${path} doesn't match the data contract.`);
			return parsed;
		} catch {
			warn(`${path} isn't JSON.`);
			return null;
		}
	};
	const [downloadsLatest, downloadsHistory, qualityLatest, qualityHistory, qualityFiles] =
		await Promise.all([
			one("downloadsLatest"),
			one("downloadsHistory"),
			one("qualityLatest"),
			one("qualityHistory"),
			one("qualityFiles"),
		]);
	return { downloadsLatest, downloadsHistory, qualityLatest, qualityHistory, qualityFiles };
};
