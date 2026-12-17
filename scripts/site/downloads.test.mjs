// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	HISTORY_DAYS,
	RETRY_DELAYS,
	classifyAsset,
	fetchReleases,
	mergeHistory,
	run,
	summarize,
} from "./downloads.mjs";

test("classifies every asset a release carries", () => {
	const table = [
		["MaxHQ_aarch64.dmg", "installer", "macos", "aarch64"],
		["MaxHQ_x64.dmg", "installer", "macos", "x64"],
		["MaxHQ_0.1.8_aarch64.app.tar.gz", "update", "macos", "aarch64"],
		["MaxHQ_0.1.8_x64.app.tar.gz", "update", "macos", "x64"],
		["MaxHQ_0.1.8_x64.app.tar.gz.sig", "other", null, null],
		["MaxHQ_x64-setup.exe", "installer", "windows", "x64"],
		["MaxHQ_aarch64-setup.exe", "installer", "windows", "aarch64"],
		["MaxHQ_x64.msi", "installer", "windows", "x64"],
		["MaxHQ_arm64.msi", "installer", "windows", "aarch64"],
		["MaxHQ_x64.AppImage", "installer", "linux", "x64"],
		["MaxHQ_aarch64.AppImage", "installer", "linux", "aarch64"],
		["MaxHQ_x64.deb", "installer", "linux", "x64"],
		["MaxHQ_aarch64.rpm", "installer", "linux", "aarch64"],
		["MaxHQ_x86_64.rpm", "installer", "linux", "x64"],
		["MaxHQ.apk", "installer", "android", null],
		["MaxHQ.aab", "other", null, null],
		["maxd-x86_64-unknown-linux-musl", "maxd", "linux", "x64"],
		["maxd-aarch64-unknown-linux-musl", "maxd", "linux", "aarch64"],
		["maxd-x86_64-pc-windows-msvc", "maxd", "windows", "x64"],
		["maxd-aarch64-pc-windows-msvc.exe", "maxd", "windows", "aarch64"],
		["maxd-aarch64-apple-darwin", "maxd", "macos", "aarch64"],
		["maxd-x86_64-apple-darwin", "maxd", "macos", "x64"],
		["maxd_aarch64.pkg", "maxd", "macos", "aarch64"],
		["maxd_x64.pkg", "maxd", "macos", "x64"],
		["maxd-release-x86_64-apple-darwin.json", "other", null, null],
		["maxd-release-x86_64-apple-darwin.json.sig", "other", null, null],
		["maxd-release.json", "other", null, null],
		["maxd-release.json.sig", "other", null, null],
		["latest.json", "update-check", null, null],
		["latest-v2.json", "update-check", null, null],
		["mobile.json", "phone-update-check", null, null],
		["SHA256SUMS", "other", null, null],
		["model-catalog.json", "other", null, null],
		["model-catalog.json.sig", "other", null, null],
		["notes.txt", "other", null, null],
	];
	for (const [name, kind, platform, arch] of table)
		assert.deepEqual(classifyAsset(name), { kind, platform, arch }, name);
});

const release = (tag, publishedAt, assets, extra = {}) => ({
	tag_name: tag,
	published_at: publishedAt,
	draft: false,
	prerelease: false,
	assets: Object.entries(assets).map(([name, download_count]) => ({ name, download_count })),
	...extra,
});

const RELEASES = [
	release("v0.1.1", "2026-11-15T20:55:56Z", {
		"MaxHQ_aarch64.dmg": 4,
		"MaxHQ_0.1.1_aarch64.app.tar.gz": 2,
		"maxd-x86_64-unknown-linux-musl": 4,
		"latest.json": 6,
		SHA256SUMS: 4,
	}),
	release("v0.2.0", null, { "MaxHQ_aarch64.dmg": 100 }, { draft: true }),
	release(
		"v0.1.2",
		"2026-11-16T09:33:19Z",
		{
			"MaxHQ_x64.dmg": 2,
			"MaxHQ_x64-setup.exe": 3,
			"MaxHQ_x64.deb": 1,
			"MaxHQ.apk": 5,
			"mobile.json": 9,
		},
		{ prerelease: true }
	),
];

test("sums downloads per kind and per platform, newest release first, without drafts", () => {
	const latest = summarize(RELEASES, {
		repo: "owner/repo",
		now: new Date("2026-12-02T03:17:00Z"),
	});
	assert.equal(latest.version, 1);
	assert.equal(latest.generatedAt, "2026-12-02T03:17:00.000Z");
	assert.equal(latest.repo, "owner/repo");
	assert.deepEqual(latest.totals, {
		installer: 15,
		update: 2,
		maxd: 4,
		updateCheck: 6,
		phoneUpdateCheck: 9,
	});
	assert.deepEqual(latest.platforms, { macos: 6, windows: 3, linux: 1, android: 5 });
	assert.deepEqual(
		latest.releases.map((entry) => [entry.tag, entry.prerelease]),
		[
			["v0.1.2", true],
			["v0.1.1", false],
		]
	);
	assert.deepEqual(latest.releases[1].totals, {
		installer: 4,
		update: 2,
		maxd: 4,
		updateCheck: 6,
		phoneUpdateCheck: 0,
	});
	assert.deepEqual(
		latest.releases[1].assets.find((asset) => asset.name === "SHA256SUMS"),
		{ name: "SHA256SUMS", kind: "other", platform: null, arch: null, count: 4 }
	);
});

test("keeps one cumulative snapshot per UTC day, oldest first", () => {
	const snapshot = (generatedAt, installer) => ({
		generatedAt,
		totals: { installer, update: 0, maxd: 0, updateCheck: 0, phoneUpdateCheck: 0 },
		platforms: { macos: installer, windows: 0, linux: 0, android: 0 },
	});
	let history = mergeHistory(null, snapshot("2026-12-02T03:17:00.000Z", 10));
	history = mergeHistory(history, snapshot("2026-12-01T03:17:00.000Z", 8));
	history = mergeHistory(history, snapshot("2026-12-02T23:59:00.000Z", 12));
	assert.deepEqual(
		history.days.map((day) => [day.date, day.totals.installer]),
		[
			["2026-12-01", 8],
			["2026-12-02", 12],
		]
	);
	assert.equal(history.version, 1);

	for (const broken of [{}, { version: 2, days: [] }, { version: 1, days: "no" }, [], "text"])
		assert.deepEqual(
			mergeHistory(broken, snapshot("2026-12-02T00:00:00.000Z", 1)).days.map(
				(day) => day.date
			),
			["2026-12-02"]
		);
});

test("keeps at most ten years of days", () => {
	const days = Array.from({ length: HISTORY_DAYS }, (_, index) => ({
		date: new Date(Date.UTC(2000, 0, 1 + index)).toISOString().slice(0, 10),
		totals: {},
		platforms: {},
	}));
	const history = mergeHistory(
		{ version: 1, days },
		{
			generatedAt: "2030-01-01T00:00:00.000Z",
			totals: {},
			platforms: {},
		}
	);
	assert.equal(history.days.length, HISTORY_DAYS);
	assert.equal(history.days[0].date, "2000-01-02");
	assert.equal(history.days.at(-1).date, "2030-01-01");
});

const response = (status, body, link) =>
	new Response(JSON.stringify(body), {
		status,
		headers: link ? { link } : {},
	});

test("follows pagination, retries 5xx and network errors, and sends the token", async () => {
	const calls = [];
	const waits = [];
	const answers = [
		() => response(502, {}),
		() =>
			response(
				200,
				[RELEASES[0]],
				'<https://api.github.com/repositories/1/releases?per_page=100&page=2>; rel="next", <https://api.github.com/repositories/1/releases?per_page=100&page=2>; rel="last"'
			),
		() => {
			throw new TypeError("fetch failed");
		},
		() => response(200, [RELEASES[2]]),
	];
	const releases = await fetchReleases({
		repo: "owner/repo",
		token: "secret",
		fetch: async (url, init) => {
			calls.push([url, init.headers.Authorization]);
			return answers.shift()();
		},
		wait: async (ms) => {
			waits.push(ms);
		},
	});
	assert.deepEqual(
		releases.map((entry) => entry.tag_name),
		["v0.1.1", "v0.1.2"]
	);
	assert.deepEqual(calls, [
		["https://api.github.com/repos/owner/repo/releases?per_page=100", "Bearer secret"],
		["https://api.github.com/repos/owner/repo/releases?per_page=100", "Bearer secret"],
		["https://api.github.com/repositories/1/releases?per_page=100&page=2", "Bearer secret"],
		["https://api.github.com/repositories/1/releases?per_page=100&page=2", "Bearer secret"],
	]);
	assert.deepEqual(waits, [RETRY_DELAYS[0], RETRY_DELAYS[0]]);
});

test("gives up after three tries, and on a 4xx at once, without the token in the error", async () => {
	let tries = 0;
	await assert.rejects(
		fetchReleases({
			repo: "owner/repo",
			token: "secret",
			fetch: async () => {
				tries++;
				throw new TypeError("fetch failed");
			},
			wait: async () => {},
		}),
		(error) =>
			!String(error.message).includes("secret") && /couldn't be reached/.test(error.message)
	);
	assert.equal(tries, RETRY_DELAYS.length + 1);

	await assert.rejects(
		fetchReleases({
			repo: "owner/repo",
			fetch: async () => response(403, { message: "rate limited" }),
			wait: async () => {},
		}),
		/answered 403/
	);
});

test("writes latest.json and adds to history.json from a fixture", async () => {
	const out = await mkdtemp(join(tmpdir(), "downloads-"));
	try {
		const fixture = join(out, "releases.json");
		await writeFile(fixture, JSON.stringify(RELEASES));
		await mkdir(join(out, "downloads"));
		await writeFile(join(out, "downloads/history.json"), "not json");
		await run({ out, repo: "owner/repo", fixture, now: new Date("2026-12-01T03:00:00Z") });
		await run({ out, repo: "owner/repo", fixture, now: new Date("2026-12-02T03:00:00Z") });
		const latest = JSON.parse(await readFile(join(out, "downloads/latest.json"), "utf8"));
		const history = JSON.parse(await readFile(join(out, "downloads/history.json"), "utf8"));
		assert.equal(latest.generatedAt, "2026-12-02T03:00:00.000Z");
		assert.equal(latest.releases.length, 2);
		assert.deepEqual(
			history.days.map((day) => [day.date, day.totals.installer]),
			[
				["2026-12-01", 15],
				["2026-12-02", 15],
			]
		);

		// One release, as the latest-release endpoint gives it, works too.
		const single = join(out, "release.json");
		await writeFile(single, JSON.stringify(RELEASES[0]));
		const { latest: one } = await run({
			out,
			repo: "Example-User/MaxHQ",
			fixture: single,
			now: new Date("2026-12-02T04:00:00Z"),
		});
		assert.equal(one.repo, "Example-User/MaxHQ");
		assert.deepEqual(
			one.releases.map((entry) => entry.tag),
			["v0.1.1"]
		);
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});
