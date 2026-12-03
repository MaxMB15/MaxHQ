// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

/** The parts of GitHub's latest release that the site shows. */
export type Release = {
	/** The tag, such as `v0.1.8`. */
	tag: string;
	/** When the release was published, as an ISO 8601 time. */
	publishedAt: string;
	assets: ReleaseAsset[];
};

export type ReleaseAsset = {
	name: string;
	/** The file's size in bytes. */
	size: number;
	/** `uploaded` once the file is complete. */
	state: string;
	/** The link GitHub counts a download for. */
	url: string;
};

/** GitHub's API address for the repository's latest release. */
export const releaseApiUrl = (repo: string): string =>
	`https://api.github.com/repos/${repo}/releases/latest`;

/**
 * Set this to `1` to build with the made-up release in `fixtures/release.json`
 * instead of asking GitHub, or to the path of another file in the same shape.
 * Pull request builds use it, so they never reach the network.
 */
export const FIXTURE_ENV = "SITE_RELEASE_FIXTURE";

const TAG = /^v\d+\.\d+\.\d+$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The asset's download link. GitHub only counts downloads through
 * `browser_download_url`, so the site uses it as it is. A release from
 * somewhere else that lacks one gets the link GitHub would have given it.
 */
const assetUrl = (
	asset: Record<string, unknown>,
	repo: string,
	tag: string,
	name: string
): string => {
	const url = asset.browser_download_url;
	if (typeof url === "string" && url.startsWith("https://github.com/")) return url;
	return `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(name)}`;
};

const parseAsset = (asset: unknown, index: number, repo: string, tag: string): ReleaseAsset => {
	if (!isRecord(asset) || typeof asset.name !== "string") {
		throw new Error(`Release asset ${index} has no name.`);
	}
	if (!Number.isSafeInteger(asset.size)) {
		throw new Error(`Release asset ${asset.name} has no size.`);
	}
	return {
		name: asset.name,
		size: asset.size as number,
		state: typeof asset.state === "string" ? asset.state : "",
		url: assetUrl(asset, repo, tag, asset.name),
	};
};

/**
 * Checks the answer from GitHub's releases API and keeps what the site uses.
 * It throws when the tag, the date or a file's size is missing, so a deploy
 * fails rather than publish a download section without them. `repo` is the
 * repository the release belongs to, as `owner/name`.
 */
export const parseRelease = (data: unknown, repo: string): Release => {
	if (!isRecord(data)) throw new Error("The release isn't a JSON object.");
	const { tag_name: tag, published_at: publishedAt, assets } = data;
	if (typeof tag !== "string" || !TAG.test(tag)) {
		throw new Error(`The release's tag isn't a version like v1.2.3: ${String(tag)}`);
	}
	if (typeof publishedAt !== "string" || Number.isNaN(Date.parse(publishedAt))) {
		throw new Error(`Release ${tag} has no publish date.`);
	}
	if (!Array.isArray(assets)) throw new Error(`Release ${tag} has no list of files.`);
	return { tag, publishedAt, assets: assets.map((asset, i) => parseAsset(asset, i, repo, tag)) };
};

export type FetchInit = { headers: Record<string, string>; signal: AbortSignal };

export type LoadOptions = {
	env: Record<string, string | undefined>;
	/** The repository to ask about, as `owner/name`. */
	repo: string;
	fetch: (url: string, init: FetchInit) => Promise<Response>;
	/** Reads the fixture at the path given, or the default one. */
	readFixture: (path: string | null) => Promise<string>;
	/** Resolves after the given number of milliseconds. */
	wait: (ms: number) => Promise<unknown>;
};

/**
 * How long loadRelease waits before its second and third tries, in
 * milliseconds. A request to GitHub's API now and then fails to connect or
 * gets a 502 that the next one doesn't.
 */
export const RETRY_DELAYS = [2000, 5000] as const;

/**
 * How long each try waits for GitHub, in milliseconds. Node's fetch can wait
 * five minutes for an answer, so three tries could outlast the build job
 * before the build says why it failed.
 */
export const REQUEST_TIMEOUT = 30_000;

const FIXTURE_HINT = `Set ${FIXTURE_ENV}=1 to build with the made-up release in site/fixtures/release.json.`;

/**
 * Asks for the release, and asks again after each of `RETRY_DELAYS` while the
 * request doesn't reach GitHub, times out or gets a 5xx. It returns the last
 * answer, and the last try's error reaches the caller.
 */
const fetchWithRetries = async (
	{ fetch, wait, repo }: LoadOptions,
	headers: Record<string, string>
): Promise<Response> => {
	// Each try gets a signal of its own, so each has the whole timeout.
	const request = () =>
		fetch(releaseApiUrl(repo), { headers, signal: AbortSignal.timeout(REQUEST_TIMEOUT) });
	for (const delay of RETRY_DELAYS) {
		try {
			const response = await request();
			if (response.status < 500) return response;
			// Dropping the body frees the connection while the build waits.
			await response.body?.cancel();
		} catch {
			// A timeout gets another try, as a dropped connection does. The last
			// try reports the error when it happens again.
		}
		await wait(delay);
	}
	return request().catch((error: unknown) => {
		throw new Error(`GitHub's releases API couldn't be reached. ${FIXTURE_HINT}`, {
			cause: error,
		});
	});
};

/**
 * The fixture the build reads instead of asking GitHub: null for the default
 * file, a path for another one, or undefined to ask GitHub.
 */
export const fixtureOf = (env: Record<string, string | undefined>): string | null | undefined => {
	const value = env[FIXTURE_ENV];
	if (!value || value === "0") return undefined;
	return value === "1" ? null : value;
};

/**
 * Gets the latest release from GitHub, or from a fixture when `FIXTURE_ENV`
 * asks for one. It tries three times when the network or GitHub fails, then
 * throws, which fails the build: Pages then keeps the last site, which beats
 * an empty download section. A `GITHUB_TOKEN` only raises the rate limit, and
 * it never goes into an error message.
 */
export const loadRelease = async (options: LoadOptions): Promise<Release> => {
	const { env, readFixture, repo } = options;
	const fixture = fixtureOf(env);
	if (fixture !== undefined) return parseRelease(JSON.parse(await readFixture(fixture)), repo);
	const headers: Record<string, string> = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
	};
	if (env.GITHUB_TOKEN) headers.Authorization = `Bearer ${env.GITHUB_TOKEN}`;
	const response = await fetchWithRetries(options, headers);
	if (!response.ok) {
		throw new Error(`GitHub's releases API answered ${response.status}. ${FIXTURE_HINT}`);
	}
	return parseRelease(await response.json(), repo);
};

/**
 * Calls `load` the first time and hands every later caller the same promise.
 * A promise that rejects isn't kept, so the call after a failure loads again.
 */
export const keepUnlessFailed = <T>(load: () => Promise<T>): (() => Promise<T>) => {
	let kept: Promise<T> | undefined;
	return () =>
		(kept ??= load().catch((error: unknown) => {
			kept = undefined;
			throw error;
		}));
};
