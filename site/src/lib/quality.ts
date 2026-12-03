// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS, countAxis, percentAxis, type Chart, type Datum, type Series } from "./chart";
import type { QualityHistory, QualityRecord } from "./data";
import type { Format } from "./format";
import type { Translate } from "./i18n";
import { commitUrl, type Site } from "./site";

/** How many versions the charts show, so the bars keep a readable width. */
export const MAX_POINTS = 12;

export type LatestRun = {
	sha: string;
	version: string | null;
	date: string;
	commitUrl: string;
	runUrl: string | null;
};

export type QualityTile = {
	label: string;
	/** Null when the latest run didn't measure it. */
	value: string | null;
	note: string;
};

export type PackageRow = {
	name: string;
	language: "typescript" | "rust";
	lines: string;
	pct: string;
	/** 0–100, for the meter's width. */
	share: number;
	/** The HTML report, or null when the run didn't keep one. */
	report: string | null;
};

export type LocPart = { key: string; label: string; color: string; lines: number; text: string };

export type CheckState = "ok" | "warn" | "bad" | "info" | "none";
export type CheckRow = { name: string; value: string; state: CheckState };

export type QualityModel = {
	latest: LatestRun | null;
	tiles: QualityTile[] | null;
	coverage: Chart | null;
	tests: Chart | null;
	packages: PackageRow[];
	loc: { parts: LocPart[]; note: string } | null;
	checks: CheckRow[] | null;
};

const short = (sha: string) => sha.slice(0, 8);

/** The record's name on a chart: its app version, or its commit when it has none. */
const nameOf = (r: QualityRecord) => (r.appVersion ? `v${r.appVersion}` : short(r.sha));

/**
 * One record per app version, the last one measured before the next version,
 * so each point on a chart is a release rather than every merge.
 */
export const perVersion = (records: QualityRecord[]): QualityRecord[] => {
	const out: QualityRecord[] = [];
	for (const record of records) {
		const last = out.at(-1);
		if (last && record.appVersion !== null && last.appVersion === record.appVersion) {
			out[out.length - 1] = record;
		} else out.push(record);
	}
	return out.slice(-MAX_POINTS);
};

/** The record to compare the latest with: the last one from an earlier version. */
export const previousVersion = (
	records: QualityRecord[],
	latest: QualityRecord
): QualityRecord | null => {
	for (let i = records.length - 1; i >= 0; i--) {
		const r = records[i]!;
		if (r.sha !== latest.sha && r.appVersion !== latest.appVersion) return r;
	}
	return null;
};

const testTotal = (r: QualityRecord): number | null => {
	const { rust, typescript, scripts } = r.tests;
	if (rust === null && typescript === null && scripts === null) return null;
	return (rust ?? 0) + (typescript ?? 0) + (scripts ?? 0);
};

const locTotal = (r: QualityRecord): number =>
	Object.values(r.size.linesOfCode).reduce((a, n) => a + n, 0);

const advisories = (r: QualityRecord): number | null =>
	r.advisories.rust === null && r.advisories.npm === null
		? null
		: (r.advisories.rust ?? 0) + (r.advisories.npm ?? 0);

const tiles = (
	latest: QualityRecord,
	before: QualityRecord | null,
	t: Translate,
	fmt: Format
): QualityTile[] => {
	const since = before ? nameOf(before) : null;
	const change = (now: number | null, then: number | null, show: (n: number) => string) => {
		if (now === null || then === null || !since) return "";
		if (now === then) return t("same as {{version}}", { version: since });
		return t("{{change}} since {{version}}", { change: show(now - then), version: since });
	};
	const points = (n: number) => t("{{n}} pts", { n: fmt.signed(Math.round(n * 10) / 10) });
	const ts = latest.coverage.typescript?.lines ?? null;
	const rs = latest.coverage.rust?.lines ?? null;
	const tests = testTotal(latest);
	const advice = advisories(latest);
	return [
		{
			label: t("TypeScript coverage"),
			value: ts === null ? null : fmt.percent(ts),
			note: change(ts, before?.coverage.typescript?.lines ?? null, points),
		},
		{
			label: t("Rust coverage"),
			value: rs === null ? null : fmt.percent(rs),
			note: change(rs, before?.coverage.rust?.lines ?? null, points),
		},
		{
			label: t("Tests"),
			value: tests === null ? null : fmt.number(tests),
			note: change(tests, before ? testTotal(before) : null, fmt.signed),
		},
		{
			label: t("Clippy warnings"),
			value:
				latest.lint.clippyWarnings === null ? null : fmt.number(latest.lint.clippyWarnings),
			note: t("CI fails on any"),
		},
		{
			label: t("Known advisories"),
			value: advice === null ? null : fmt.number(advice),
			note: change(advice, before ? advisories(before) : null, fmt.signed),
		},
		{
			label: t("Lines of code"),
			value: fmt.compact(locTotal(latest)),
			note: change(locTotal(latest), before ? locTotal(before) : null, fmt.signed),
		},
	];
};

const coverageChart = (records: QualityRecord[], t: Translate, fmt: Format): Chart | null => {
	const points = records.filter((r) => r.coverage.typescript || r.coverage.rust);
	if (!points.length) return null;
	const series: Series[] = [
		{ key: "typescript", label: "TypeScript", color: COLORS.typescript },
		{ key: "rust", label: "Rust", color: COLORS.rust },
	];
	const data: Datum[] = points.map((r) => {
		const values = [r.coverage.typescript?.lines ?? null, r.coverage.rust?.lines ?? null];
		return {
			label: nameOf(r),
			title: `${nameOf(r)} · ${fmt.date(r.date)} · ${short(r.sha)}`,
			values,
			cells: values.map((v) => (v === null ? "—" : fmt.percent(v))),
		};
	});
	const all = data.flatMap((d) => d.values.filter((v): v is number => v !== null));
	return {
		kind: "line",
		category: t("Release"),
		series,
		data,
		...percentAxis(all, fmt.wholePercent),
	};
};

const testsChart = (records: QualityRecord[], t: Translate, fmt: Format): Chart | null => {
	const points = records.filter((r) => testTotal(r) !== null);
	if (!points.length) return null;
	const withScripts = points.some((r) => r.tests.scripts !== null);
	const series: Series[] = [
		{ key: "typescript", label: "TypeScript", color: COLORS.typescript },
		{ key: "rust", label: "Rust", color: COLORS.rust },
		...(withScripts ? [{ key: "scripts", label: t("Scripts"), color: COLORS.other }] : []),
	];
	const data: Datum[] = points.map((r) => {
		const values = [
			r.tests.typescript,
			r.tests.rust,
			...(withScripts ? [r.tests.scripts] : []),
		];
		return {
			label: nameOf(r),
			title: `${nameOf(r)} · ${fmt.date(r.date)} · ${short(r.sha)}`,
			values,
			cells: values.map((v) => (v === null ? "—" : fmt.number(v))),
			total: fmt.number(testTotal(r) ?? 0),
		};
	});
	const max = Math.max(...points.map((r) => testTotal(r) ?? 0));
	return { kind: "bars", category: t("Release"), series, data, ...countAxis(max, fmt.compact) };
};

/** The coverage report a package's numbers came from, as quality.yml publishes them. */
export const reportOf = (latest: QualityRecord, name: string, language: string): string | null => {
	if (language === "typescript" && latest.coverage.typescript) {
		return `quality/reports/typescript/${name.split("/").at(-1)}/index.html`;
	}
	if (language === "rust" && latest.coverage.rust) return "quality/reports/rust/index.html";
	return null;
};

const packages = (
	latest: QualityRecord,
	fmt: Format,
	hasReport: (path: string) => boolean
): PackageRow[] =>
	[...latest.coverage.packages]
		.sort((a, b) => a.lines - b.lines)
		.map((p) => {
			const report = reportOf(latest, p.name, p.language);
			return {
				name: p.name,
				language: p.language,
				lines: fmt.number(p.totalLines),
				pct: fmt.percent(p.lines),
				share: p.lines,
				report: report && hasReport(report) ? report : null,
			};
		});

const loc = (
	latest: QualityRecord,
	first: QualityRecord | null,
	t: Translate,
	fmt: Format
): { parts: LocPart[]; note: string } => {
	const lines = latest.size.linesOfCode;
	const rust = lines.rust ?? 0;
	const typescript = lines.typescript ?? 0;
	const other = locTotal(latest) - rust - typescript;
	const parts: LocPart[] = [
		{ key: "rust", label: "Rust", color: COLORS.rust, lines: rust, text: fmt.number(rust) },
		{
			key: "typescript",
			label: "TypeScript",
			color: COLORS.typescript,
			lines: typescript,
			text: fmt.number(typescript),
		},
		{
			key: "other",
			label: t("Other"),
			color: COLORS.other,
			lines: other,
			text: fmt.number(other),
		},
	];
	const at = nameOf(latest);
	const total = locTotal(latest);
	const then = first ? locTotal(first) : null;
	const args = {
		version: at,
		count: then === null ? "" : fmt.number(then),
		first: first ? nameOf(first) : "",
	};
	// Each sentence is its own literal so the translation test can find it.
	const note =
		!first || then === null || then === total
			? t("Tracked source lines at {{version}}.", { version: at })
			: then < total
				? t("Tracked source lines at {{version}}. Up from {{count}} at {{first}}.", args)
				: t("Tracked source lines at {{version}}. Down from {{count}} at {{first}}.", args);
	return { parts, note };
};

/** A count that must stay at zero: clean at zero, failing above it. */
const strict = (n: number | null): CheckState => (n === null ? "none" : n === 0 ? "ok" : "bad");
/** A count worth a look above zero, such as an advisory with no fix yet. */
const review = (n: number | null): CheckState => (n === null ? "none" : n === 0 ? "ok" : "warn");

const checks = (latest: QualityRecord, t: Translate, fmt: Format): CheckRow[] => {
	const n = (v: number | null) => (v === null ? "—" : fmt.number(v));
	const { lint, advisories: adv, dependencies: deps, size } = latest;
	const eslint =
		lint.eslintErrors === null ? "none" : lint.eslintErrors === 0 ? "ok" : ("bad" as const);
	const bundle =
		size.desktopBundleBytes === null
			? "—"
			: `${fmt.size(size.desktopBundleBytes)} · ${
					size.desktopBundleGzipBytes === null
						? "—"
						: fmt.size(size.desktopBundleGzipBytes)
				}`;
	return [
		{
			name: t("Type errors"),
			value: n(latest.typecheckErrors),
			state: strict(latest.typecheckErrors),
		},
		{
			name: t("ESLint errors · warnings"),
			value:
				lint.eslintErrors === null
					? "—"
					: `${n(lint.eslintErrors)} · ${n(lint.eslintWarnings)}`,
			state: eslint,
		},
		{
			name: t("Clippy warnings"),
			value: n(lint.clippyWarnings),
			state: strict(lint.clippyWarnings),
		},
		{ name: t("Rust advisories (cargo deny)"), value: n(adv.rust), state: review(adv.rust) },
		{ name: t("npm advisories (pnpm audit)"), value: n(adv.npm), state: review(adv.npm) },
		{
			name: t("Dependencies · Cargo · npm"),
			value: `${n(deps.cargo)} · ${n(deps.npm)}`,
			state: deps.cargo === null && deps.npm === null ? "none" : "info",
		},
		{
			name: t("Desktop bundle · gzip"),
			value: bundle,
			state: size.desktopBundleBytes === null ? "none" : "info",
		},
	];
};

export const qualityModel = (
	latest: QualityRecord | null,
	history: QualityHistory | null,
	site: Site,
	t: Translate,
	fmt: Format,
	/** Whether the site data holds this report; a row without one shows no link. */
	hasReport: (path: string) => boolean = () => true
): QualityModel => {
	const records = history?.records ?? (latest ? [latest] : []);
	const points = perVersion(records);
	return {
		latest: latest && {
			sha: short(latest.sha),
			version: latest.appVersion ? `v${latest.appVersion}` : null,
			date: fmt.date(latest.date),
			commitUrl: commitUrl(site, latest.sha),
			runUrl: latest.runUrl,
		},
		tiles: latest && tiles(latest, previousVersion(records, latest), t, fmt),
		coverage: coverageChart(points, t, fmt),
		tests: testsChart(points, t, fmt),
		packages: latest ? packages(latest, fmt, hasReport) : [],
		loc: latest && loc(latest, records[0] ?? null, t, fmt),
		checks: latest && checks(latest, t, fmt),
	};
};
