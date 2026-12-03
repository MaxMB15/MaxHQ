// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { COLORS, countAxis, type Chart, type Datum, type Series } from "./chart";
import { PLATFORMS, type DownloadsHistory, type DownloadsLatest, type Platform } from "./data";
import type { Format } from "./format";
import type { Translate } from "./i18n";

export const PLATFORM_NAMES: Record<Platform, string> = {
	macos: "macOS",
	windows: "Windows",
	linux: "Linux",
	android: "Android",
};

export const RANGES = [30, 60, 90] as const;
export type Range = (typeof RANGES)[number];

/** Installs on one UTC day, by platform. */
export type DailyInstalls = { date: string; platforms: Record<Platform, number> };

const DAY = 86_400_000;

/**
 * Installs per day from the running totals. Each day counts what the totals
 * grew by since the snapshot before it. A day the job missed folds into the
 * next snapshot, and a total that shrank, as when a file is deleted from a
 * release, counts as nothing rather than as minus downloads.
 */
export const dailyInstalls = (history: DownloadsHistory): DailyInstalls[] =>
	history.days.slice(1).map((day, i) => {
		const before = history.days[i]!;
		const platforms = Object.fromEntries(
			PLATFORMS.map((p) => [p, Math.max(0, day.platforms[p] - before.platforms[p])])
		) as Record<Platform, number>;
		return { date: day.date, platforms };
	});

/** The days that fall within the last `range` days up to `end`, inclusive. */
export const lastDays = (days: DailyInstalls[], range: number, end: string): DailyInstalls[] => {
	const from = Date.parse(`${end}T00:00:00Z`) - (range - 1) * DAY;
	return days.filter((d) => Date.parse(`${d.date}T00:00:00Z`) >= from);
};

export type Tile = { label: string; value: string; note: string };
export type PlatformRow = { name: string; file: string; count: string };

export type DownloadsModel = {
	asOf: string | null;
	tiles: Tile[] | null;
	byRelease: Chart | null;
	platforms: PlatformRow[] | null;
	/** One chart per range, null where the range has no day to show. */
	daily: Record<Range, Chart | null>;
};

/** The platforms that have counted anything, so a chart's legend lists only those. */
const platformsSeen = (latest: DownloadsLatest): Platform[] => {
	const seen = PLATFORMS.filter((p) => latest.platforms[p] > 0);
	return seen.length ? seen : ["macos"];
};

const seriesOf = (platforms: Platform[]): Series[] =>
	platforms.map((p) => ({ key: p, label: PLATFORM_NAMES[p], color: COLORS[p] }));

const installerCount = (latest: DownloadsLatest, name: string): number =>
	latest.releases.reduce(
		(sum, r) => sum + r.assets.filter((a) => a.name === name).reduce((n, a) => n + a.count, 0),
		0
	);

const hasInstallers = (latest: DownloadsLatest, platform: Platform): boolean =>
	latest.releases.some((r) =>
		r.assets.some((a) => a.kind === "installer" && a.platform === platform)
	);

/** The rows of the by-platform table: each installer that exists, and a line for the rest. */
const platformRows = (latest: DownloadsLatest, t: Translate, fmt: Format): PlatformRow[] => {
	const row = (name: string, files: string[]): PlatformRow => ({
		name,
		file: files.join(" · "),
		count: fmt.number(files.reduce((n, f) => n + installerCount(latest, f), 0)),
	});
	const none = (name: string, file: string): PlatformRow => ({ name, file, count: "—" });
	const rows: PlatformRow[] = [];
	if (hasInstallers(latest, "macos")) {
		rows.push(row(`macOS · ${t("Apple silicon")}`, ["MaxHQ_aarch64.dmg"]));
		rows.push(row("macOS · Intel", ["MaxHQ_x64.dmg"]));
	} else rows.push(none("macOS", t("from the next release")));
	if (hasInstallers(latest, "windows")) {
		rows.push(row("Windows · x64", ["MaxHQ_x64-setup.exe", "MaxHQ_x64.msi"]));
		rows.push(row("Windows · Arm64", ["MaxHQ_aarch64-setup.exe", "MaxHQ_aarch64.msi"]));
	} else rows.push(none("Windows", t("from the next release")));
	if (hasInstallers(latest, "linux")) {
		rows.push(row("Linux · x64", ["MaxHQ_x64.AppImage", "MaxHQ_x64.deb", "MaxHQ_x64.rpm"]));
		rows.push(
			row("Linux · arm64", [
				"MaxHQ_aarch64.AppImage",
				"MaxHQ_aarch64.deb",
				"MaxHQ_aarch64.rpm",
			])
		);
	} else rows.push(none("Linux", t("from the next release")));
	if (hasInstallers(latest, "android")) rows.push(row("Android", ["MaxHQ.apk"]));
	else rows.push(none("Android", t("from a coming release")));
	rows.push(none("iPhone", t("TestFlight, not counted here")));
	return rows;
};

const tiles = (latest: DownloadsLatest, t: Translate, fmt: Format): Tile[] => {
	const { totals } = latest;
	const onlyMac = PLATFORMS.every((p) => p === "macos" || latest.platforms[p] === 0);
	const installNote = onlyMac
		? t("Mac disk images: {{arm}} Apple silicon, {{intel}} Intel", {
				arm: fmt.number(installerCount(latest, "MaxHQ_aarch64.dmg")),
				intel: fmt.number(installerCount(latest, "MaxHQ_x64.dmg")),
			})
		: PLATFORMS.filter((p) => latest.platforms[p] > 0)
				.map((p) => `${PLATFORM_NAMES[p]} ${fmt.number(latest.platforms[p])}`)
				.join(" · ");
	return [
		{ label: t("Installs"), value: fmt.number(totals.installer), note: installNote },
		{
			label: t("In-app updates"),
			value: fmt.number(totals.update),
			note: t("Mac update archives the app fetched"),
		},
		{
			label: t("maxd downloads"),
			value: fmt.number(totals.maxd),
			note: t("daemon copies for Linux machines"),
		},
		{
			label: t("Update checks"),
			value: fmt.number(totals.updateCheck + totals.phoneUpdateCheck),
			note: t("{{desktop}} from the desktop app, {{phone}} from phones", {
				desktop: fmt.number(totals.updateCheck),
				phone: fmt.number(totals.phoneUpdateCheck),
			}),
		},
	];
};

/** Installer downloads per release, oldest on the left, stacked by platform. */
const byRelease = (latest: DownloadsLatest, t: Translate, fmt: Format): Chart | null => {
	const releases = latest.releases.filter((r) => !r.prerelease).reverse();
	if (!releases.length) return null;
	const platforms = platformsSeen(latest);
	const data: Datum[] = releases.map((r) => {
		const values = platforms.map((p) =>
			r.assets
				.filter((a) => a.kind === "installer" && a.platform === p)
				.reduce((n, a) => n + a.count, 0)
		);
		return {
			label: r.tag,
			title: `${r.tag} · ${fmt.shortDate(r.publishedAt)}`,
			values,
			cells: values.map(fmt.number),
			total: fmt.number(r.totals.installer),
			notes: [
				{ label: t("In-app updates"), value: fmt.number(r.totals.update) },
				{ label: "maxd", value: fmt.number(r.totals.maxd) },
			],
		};
	});
	const max = Math.max(...data.map((d) => d.values.reduce<number>((a, v) => a + (v ?? 0), 0)));
	return {
		kind: "bars",
		category: t("Release"),
		series: seriesOf(platforms),
		data,
		...countAxis(max, fmt.number),
		noteLabels: [t("In-app updates"), "maxd"],
	};
};

const dailyChart = (
	days: DailyInstalls[],
	platforms: Platform[],
	t: Translate,
	fmt: Format
): Chart | null => {
	if (!days.length) return null;
	const data: Datum[] = days.map((d) => {
		const values = platforms.map((p) => d.platforms[p]);
		const total = values.reduce((a, v) => a + v, 0);
		return {
			label: fmt.shortDate(`${d.date}T00:00:00Z`),
			title: fmt.date(`${d.date}T00:00:00Z`),
			values,
			cells: values.map(fmt.number),
			total: fmt.number(total),
		};
	});
	const max = Math.max(...days.map((d) => platforms.reduce((a, p) => a + d.platforms[p], 0)));
	return {
		kind: "bars",
		category: t("Day"),
		series: seriesOf(platforms),
		data,
		...countAxis(max, fmt.number),
	};
};

export const downloadsModel = (
	latest: DownloadsLatest | null,
	history: DownloadsHistory | null,
	t: Translate,
	fmt: Format
): DownloadsModel => {
	const days = history ? dailyInstalls(history) : [];
	const end = history?.days.at(-1)?.date;
	const platforms = latest ? platformsSeen(latest) : ["macos" as const];
	const daily = Object.fromEntries(
		RANGES.map((range) => [
			range,
			end ? dailyChart(lastDays(days, range, end), platforms, t, fmt) : null,
		])
	) as Record<Range, Chart | null>;
	return {
		asOf: latest ? fmt.date(latest.generatedAt) : null,
		tiles: latest ? tiles(latest, t, fmt) : null,
		byRelease: latest ? byRelease(latest, t, fmt) : null,
		platforms: latest ? platformRows(latest, t, fmt) : null,
		daily,
	};
};
