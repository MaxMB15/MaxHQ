// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";
import fixture from "../../fixtures/release.json";
import { hasFiles, pickFiles } from "./files";
import {
	fixtureOf,
	keepUnlessFailed,
	loadRelease,
	parseRelease,
	releaseApiUrl,
	RETRY_DELAYS,
	type LoadOptions,
} from "./release";

const REPO = "Example-User/MaxHQ";

/** The fixture with only the files named, as a release that ships less would be. */
const withOnly = (names: string[]) => ({
	...fixture,
	assets: fixture.assets.filter((a) => names.includes(a.name)),
});

describe("parseRelease", () => {
	it("keeps the tag, the date and each file's name, size, state and link", () => {
		const release = parseRelease(fixture, REPO);
		expect(release.tag).toBe("v1.2.3");
		expect(release.publishedAt).toBe("2026-01-02T03:04:05Z");
		expect(release.assets).toHaveLength(fixture.assets.length);
		expect(release.assets[0]).toEqual({
			name: "MaxHQ_aarch64.dmg",
			size: 114000000,
			state: "uploaded",
			url: "https://github.com/Example-User/MaxHQ/releases/download/v1.2.3/MaxHQ_aarch64.dmg",
		});
	});

	it("builds the download link from the repository when the release lacks one", () => {
		const release = parseRelease(
			{
				tag_name: "v1.0.0",
				published_at: "2026-01-01T00:00:00Z",
				assets: [{ name: "a b.dmg", size: 1 }],
			},
			REPO
		);
		expect(release.assets[0]?.url).toBe(
			"https://github.com/Example-User/MaxHQ/releases/download/v1.0.0/a%20b.dmg"
		);
	});

	it("refuses a release without a version tag, a date, a file list or a file size", () => {
		const good = { tag_name: "v1.0.0", published_at: "2026-01-01T00:00:00Z", assets: [] };
		expect(() => parseRelease(null, REPO)).toThrow();
		expect(() => parseRelease({ ...good, tag_name: "nightly" }, REPO)).toThrow(/tag/);
		expect(() => parseRelease({ ...good, published_at: "soon" }, REPO)).toThrow(/date/);
		expect(() => parseRelease({ ...good, assets: null }, REPO)).toThrow(/files/);
		expect(() => parseRelease({ ...good, assets: [{ name: "x" }] }, REPO)).toThrow(/size/);
	});
});

describe("pickFiles", () => {
	it("offers every platform's installers from a full release, and nothing it doesn't know", () => {
		const offer = pickFiles(parseRelease(fixture, REPO));
		expect(offer.files.macos.map((f) => f.name)).toEqual([
			"MaxHQ_aarch64.dmg",
			"MaxHQ_x64.dmg",
		]);
		expect(offer.files.windows).toHaveLength(4);
		expect(offer.files.linux).toHaveLength(6);
		expect(offer.files.android.map((f) => f.name)).toEqual(["MaxHQ.apk"]);
		expect(offer.daemons.map((f) => f.name)).toEqual([
			"maxd_aarch64.pkg",
			"maxd_x64.pkg",
			"maxd-x86_64-unknown-linux-musl",
			"maxd-aarch64-unknown-linux-musl",
			"maxd-x86_64-pc-windows-msvc",
			"maxd-aarch64-pc-windows-msvc",
		]);
		expect(offer.checksums?.name).toBe("SHA256SUMS");
		const named = [...Object.values(offer.files).flat(), ...offer.daemons, offer.checksums].map(
			(f) => f?.name
		);
		for (const name of [
			"latest.json",
			"MaxHQ.aab",
			"MaxHQ_1.2.3_x64.app.tar.gz",
			"mobile.json",
			"maxd-aarch64-apple-darwin",
			"maxd-release-aarch64-apple-darwin.json",
		]) {
			expect(named).not.toContain(name);
		}
	});

	it("marks the other systems as coming soon when a release has Mac files only", () => {
		const offer = pickFiles(
			parseRelease(withOnly(["MaxHQ_aarch64.dmg", "MaxHQ_x64.dmg", "SHA256SUMS"]), REPO)
		);
		expect(hasFiles(offer, "macos")).toBe(true);
		for (const system of ["windows", "linux", "android", "iphone"] as const) {
			expect(hasFiles(offer, system)).toBe(false);
		}
	});

	it("leaves out a missing checksum file and any file still uploading", () => {
		const release = parseRelease(withOnly(["MaxHQ_aarch64.dmg", "MaxHQ_x64.dmg"]), REPO);
		release.assets[1] = { ...release.assets[1]!, state: "starter" };
		const offer = pickFiles(release);
		expect(offer.checksums).toBeNull();
		expect(offer.files.macos.map((f) => f.name)).toEqual(["MaxHQ_aarch64.dmg"]);
	});
});

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const options = (fetch: LoadOptions["fetch"], env: LoadOptions["env"] = {}): LoadOptions => ({
	env,
	repo: REPO,
	fetch,
	readFixture: async () => JSON.stringify(fixture),
	wait: async () => {},
});

describe("loadRelease", () => {
	it("asks the repository's latest-release endpoint, with the token when there is one", async () => {
		const fetch = vi.fn(async () => json(fixture));
		const release = await loadRelease(options(fetch, { GITHUB_TOKEN: "secret-token" }));
		expect(release.tag).toBe("v1.2.3");
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0] as unknown as [
			string,
			{ headers: Record<string, string> },
		];
		expect(url).toBe(releaseApiUrl(REPO));
		expect(url).toBe("https://api.github.com/repos/Example-User/MaxHQ/releases/latest");
		expect(init.headers.Authorization).toBe("Bearer secret-token");
	});

	it("tries again after a 5xx or a dropped connection", async () => {
		const wait = vi.fn<(ms: number) => Promise<void>>(async () => {});
		const fetch = vi
			.fn<LoadOptions["fetch"]>()
			.mockResolvedValueOnce(json({}, 502))
			.mockRejectedValueOnce(new TypeError("fetch failed"))
			.mockResolvedValueOnce(json(fixture));
		const release = await loadRelease({ ...options(fetch), wait });
		expect(release.tag).toBe("v1.2.3");
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(wait.mock.calls.map(([ms]) => ms)).toEqual([...RETRY_DELAYS]);
	});

	it("fails after three tries without the network, and names the way out but not the token", async () => {
		const fetch = vi.fn(async () => {
			throw new TypeError("fetch failed");
		});
		const failure = loadRelease(options(fetch, { GITHUB_TOKEN: "secret-token" }));
		await expect(failure).rejects.toThrow(/SITE_RELEASE_FIXTURE=1/);
		await expect(failure).rejects.not.toThrow(/secret-token/);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it("doesn't retry a 4xx, and fails with its status", async () => {
		const fetch = vi.fn(async () => json({ message: "Not Found" }, 404));
		await expect(loadRelease(options(fetch))).rejects.toThrow(/answered 404/);
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("reads a fixture instead when the environment asks for one, and never fetches", async () => {
		const fetch = vi.fn(async () => json({}));
		const readFixture = vi.fn(async () => JSON.stringify(fixture));
		await loadRelease({ ...options(fetch, { SITE_RELEASE_FIXTURE: "1" }), readFixture });
		await loadRelease({
			...options(fetch, { SITE_RELEASE_FIXTURE: "other.json" }),
			readFixture,
		});
		expect(readFixture.mock.calls).toEqual([[null], ["other.json"]]);
		expect(fetch).not.toHaveBeenCalled();
		expect(fixtureOf({ SITE_RELEASE_FIXTURE: "0" })).toBeUndefined();
		expect(fixtureOf({ SITE_RELEASE_FIXTURE: "" })).toBeUndefined();
	});
});

describe("keepUnlessFailed", () => {
	it("shares one load, and loads again after a failure", async () => {
		const load = vi
			.fn<() => Promise<number>>()
			.mockRejectedValueOnce(new Error("down"))
			.mockResolvedValue(7);
		const kept = keepUnlessFailed(load);
		await expect(kept()).rejects.toThrow("down");
		expect(await Promise.all([kept(), kept()])).toEqual([7, 7]);
		expect(load).toHaveBeenCalledTimes(2);
	});
});
