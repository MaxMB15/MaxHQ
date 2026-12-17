// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Takes a snapshot of the download counts GitHub keeps for each release
// asset, for the website's downloads page. GitHub only keeps the running
// total, so site.yml runs this daily and history.json keeps one cumulative
// snapshot per UTC day; the page draws its trend from the differences.
//
//   node scripts/site/downloads.mjs --out <dataDir> [--repo owner/name] [--fixture <releases.json>]
//
// The repository defaults to GITHUB_REPOSITORY, which Actions sets, so the
// script follows the repository it runs in, a fork included.
//
// Writes <dataDir>/downloads/latest.json and <dataDir>/downloads/history.json.
// GITHUB_TOKEN, when set, only raises GitHub's rate limit; the releases are
// public. Without --fixture it reads every published release from the API,
// a page at a time, and writes nothing when GitHub can't be reached, so a
// failed run leaves the last snapshot in place.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const HISTORY_DAYS = 3650;
export const PLATFORMS = ["macos", "windows", "linux", "android"];

/** Waits before the second and third try, as the site's release fetch does. */
export const RETRY_DELAYS = [2000, 5000];

/**
 * How long each try waits for GitHub, in milliseconds. Node's fetch can wait
 * five minutes for an answer, which would hold the job far longer than the
 * whole snapshot takes.
 */
export const REQUEST_TIMEOUT = 30_000;

const ARCH = "(aarch64|arm64|x64|x86_64|amd64)";

const archOf = (text) => {
	if (/^(aarch64|arm64)$/.test(text)) return "aarch64";
	if (/^(x64|x86_64|amd64)$/.test(text)) return "x64";
	return null;
};

// Each rule maps an asset name to what it is. The first match wins.
const RULES = [
	[new RegExp(`^MaxHQ_${ARCH}\\.dmg$`), "installer", "macos"],
	[new RegExp(`^MaxHQ_[^_]+_${ARCH}\\.app\\.tar\\.gz$`), "update", "macos"],
	// Tauri's updater downloads these same files on Windows and Linux, so
	// their counts hold updates as well as first installs.
	[new RegExp(`^MaxHQ_${ARCH}-setup\\.exe$`), "installer", "windows"],
	[new RegExp(`^MaxHQ_${ARCH}\\.msi$`), "installer", "windows"],
	[new RegExp(`^MaxHQ_${ARCH}\\.(?:AppImage|deb|rpm)$`), "installer", "linux"],
	[/^MaxHQ\.apk$/, "installer", "android"],
	// maxd on its own, so it counts as one and not as an install of the app.
	[new RegExp(`^maxd_${ARCH}\\.pkg$`), "maxd", "macos"],
	[/^latest(?:-v\d+)?\.json$/, "update-check", null],
	[/^mobile\.json$/, "phone-update-check", null],
];

const MAXD = new RegExp(`^maxd-(${ARCH.slice(1, -1)})-([a-z0-9_]+(?:-[a-z0-9_]+)*)(?:\\.exe)?$`);

const maxdPlatform = (rest) => {
	if (/(^|-)linux(-|$)/.test(rest)) return "linux";
	if (/(^|-)windows(-|$)/.test(rest)) return "windows";
	if (/(^|-)(darwin|apple)(-|$)/.test(rest)) return "macos";
	return null;
};

/**
 * What a release asset is: { kind, platform, arch }. Signatures, checksums,
 * catalogs, the App Bundle and anything unknown are "other".
 */
export const classifyAsset = (name) => {
	for (const [pattern, kind, platform] of RULES) {
		const match = pattern.exec(name);
		if (match) return { kind, platform, arch: match[1] ? archOf(match[1]) : null };
	}
	const maxd = MAXD.exec(name);
	if (maxd) return { kind: "maxd", platform: maxdPlatform(maxd[2]), arch: archOf(maxd[1]) };
	return { kind: "other", platform: null, arch: null };
};

const TOTAL_KEYS = {
	installer: "installer",
	update: "update",
	maxd: "maxd",
	"update-check": "updateCheck",
	"phone-update-check": "phoneUpdateCheck",
};

export const emptyTotals = () => ({
	installer: 0,
	update: 0,
	maxd: 0,
	updateCheck: 0,
	phoneUpdateCheck: 0,
});

const emptyPlatforms = () => Object.fromEntries(PLATFORMS.map((platform) => [platform, 0]));

const addTotals = (into, from) => {
	for (const key of Object.keys(into)) into[key] += from[key];
};

/**
 * Builds latest.json from releases in the shape GitHub's API gives them.
 * Drafts are left out, and the newest release comes first.
 */
export const summarize = (releases, { repo, now }) => {
	const totals = emptyTotals();
	const platforms = emptyPlatforms();
	const published = releases
		.filter((release) => !release.draft)
		.map((release) => {
			const releaseTotals = emptyTotals();
			const assets = (release.assets ?? []).map((asset) => {
				const { kind, platform, arch } = classifyAsset(asset.name);
				const count = Number.isFinite(asset.download_count) ? asset.download_count : 0;
				if (TOTAL_KEYS[kind]) releaseTotals[TOTAL_KEYS[kind]] += count;
				if (kind === "installer" && platform) platforms[platform] += count;
				return { name: asset.name, kind, platform, arch, count };
			});
			addTotals(totals, releaseTotals);
			return {
				tag: release.tag_name,
				publishedAt: release.published_at ?? null,
				prerelease: Boolean(release.prerelease),
				totals: releaseTotals,
				assets: assets.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
			};
		})
		.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""));
	return {
		version: 1,
		generatedAt: now.toISOString(),
		repo,
		totals,
		platforms,
		releases: published,
	};
};

const isHistory = (value) =>
	value !== null &&
	typeof value === "object" &&
	value.version === 1 &&
	Array.isArray(value.days) &&
	value.days.every((day) => typeof day?.date === "string");

/**
 * Adds the snapshot in `latest` to `history` as its UTC day, replacing an
 * earlier snapshot of the same day, and keeps the newest HISTORY_DAYS days.
 * A history that isn't one this script wrote starts over.
 */
export const mergeHistory = (history, latest) => {
	const date = latest.generatedAt.slice(0, 10);
	const days = (isHistory(history) ? history.days : []).filter((day) => day.date !== date);
	days.push({ date, totals: latest.totals, platforms: latest.platforms });
	days.sort((a, b) => a.date.localeCompare(b.date));
	return { version: 1, days: days.slice(-HISTORY_DAYS) };
};

/**
 * Asks once, and again after each of RETRY_DELAYS while the request doesn't
 * reach GitHub, gets no answer within REQUEST_TIMEOUT or gets a 5xx.
 */
const fetchWithRetries = async (url, headers, { fetch, wait }) => {
	const request = () => fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
	for (const delay of RETRY_DELAYS) {
		try {
			const response = await request();
			if (response.status < 500) return response;
			// Dropping the body frees the connection while the job waits.
			await response.body?.cancel();
		} catch {
			// A timeout gets another try, as a dropped connection does. The
			// last try reports the error if it happens again.
		}
		await wait(delay);
	}
	return request().catch((error) => {
		throw new Error(`GitHub's releases API couldn't be reached at ${url}.`, { cause: error });
	});
};

const nextPage = (link) => /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1] ?? null;

/**
 * Reads every release of `repo`, following GitHub's pagination. The token
 * never goes into an error message.
 */
export const fetchReleases = async ({
	repo,
	token,
	fetch = globalThis.fetch,
	wait = (ms) => sleep(ms),
}) => {
	const headers = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "maxhq-site-downloads",
	};
	if (token) headers.Authorization = `Bearer ${token}`;
	const releases = [];
	let url = `https://api.github.com/repos/${repo}/releases?per_page=100`;
	while (url) {
		const response = await fetchWithRetries(url, headers, { fetch, wait });
		if (!response.ok) throw new Error(`GitHub's releases API answered ${response.status}.`);
		const page = await response.json();
		if (!Array.isArray(page))
			throw new Error("GitHub's releases API didn't answer with a list.");
		releases.push(...page);
		url = page.length ? nextPage(response.headers.get("link")) : null;
	}
	return releases;
};

const readJson = async (path) => {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch {
		return null;
	}
};

const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, "\t") + "\n");

/** Fetches (or reads the fixture), then writes both files into `out`. */
export const run = async ({
	out,
	repo = process.env.GITHUB_REPOSITORY,
	fixture,
	token,
	now = new Date(),
	fetch,
}) => {
	if (!repo) throw new Error("Name the repository with --repo owner/name or GITHUB_REPOSITORY.");
	let releases;
	if (fixture) {
		const parsed = JSON.parse(await readFile(fixture, "utf8"));
		// A fixture may hold the list the API gives, or one release as the
		// latest-release endpoint gives it.
		releases = Array.isArray(parsed) ? parsed : [parsed];
	} else releases = await fetchReleases({ repo, token, fetch });
	const latest = summarize(releases, { repo, now });
	const directory = join(out, "downloads");
	await mkdir(directory, { recursive: true });
	const history = mergeHistory(await readJson(join(directory, "history.json")), latest);
	await writeJson(join(directory, "latest.json"), latest);
	await writeJson(join(directory, "history.json"), history);
	return { latest, history };
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { values } = parseArgs({
		options: {
			out: { type: "string" },
			repo: { type: "string", default: process.env.GITHUB_REPOSITORY },
			fixture: { type: "string" },
		},
	});
	if (!values.out || !values.repo) {
		console.error(
			"Usage: node scripts/site/downloads.mjs --out <dataDir> [--repo owner/name] [--fixture <releases.json>]"
		);
		process.exit(2);
	}
	const { latest, history } = await run({
		out: resolve(values.out),
		repo: values.repo,
		fixture: values.fixture && resolve(values.fixture),
		token: process.env.GITHUB_TOKEN || undefined,
	});
	console.log(
		`${latest.releases.length} releases, ${latest.totals.installer} installer downloads; history has ${history.days.length} days.`
	);
}
