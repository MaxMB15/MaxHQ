// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import {
	buildUrl,
	commitUrl,
	fileUrl,
	guideUrl,
	releasesUrl,
	repoOfRemote,
	repoUrl,
	securityUrl,
	siteOf,
} from "./site";

describe("repoOfRemote", () => {
	it("reads the repository from each form of GitHub remote", () => {
		for (const remote of [
			"https://github.com/Example-User/MaxHQ.git",
			"https://github.com/Example-User/MaxHQ",
			"git@github.com:Example-User/MaxHQ.git",
			"ssh://git@github.com/Example-User/MaxHQ.git\n",
		]) {
			expect(repoOfRemote(remote)).toBe("Example-User/MaxHQ");
		}
	});

	it("gives null for a remote that isn't on GitHub", () => {
		expect(repoOfRemote("https://example.com/Example-User/MaxHQ.git")).toBeNull();
		expect(repoOfRemote("")).toBeNull();
	});
});

describe("siteOf", () => {
	it("takes the repository from Actions and serves the site from its Pages address", () => {
		const site = siteOf({ GITHUB_REPOSITORY: "Example-User/MaxHQ" }, () => {
			throw new Error("git isn't asked when Actions names the repository");
		});
		expect(site).toEqual({
			repo: "Example-User/MaxHQ",
			url: "https://example-user.github.io/MaxHQ/",
		});
		expect(repoUrl(site)).toBe("https://github.com/Example-User/MaxHQ");
		expect(releasesUrl(site)).toBe("https://github.com/Example-User/MaxHQ/releases");
		expect(commitUrl(site, "abc")).toBe("https://github.com/Example-User/MaxHQ/commit/abc");
		expect(guideUrl(site)).toBe("https://github.com/Example-User/MaxHQ/tree/main/guide");
		expect(guideUrl(site, "phones")).toBe(
			"https://github.com/Example-User/MaxHQ/blob/main/guide/phones.md"
		);
		expect(fileUrl(site, "LICENSE")).toBe(
			"https://github.com/Example-User/MaxHQ/blob/main/LICENSE"
		);
		expect(buildUrl(site)).toBe("https://github.com/Example-User/MaxHQ#build-from-source");
		expect(securityUrl(site)).toBe("https://github.com/Example-User/MaxHQ/security/policy");
	});

	it("falls back to the origin remote, and lets SITE_URL name another address", () => {
		const site = siteOf(
			{ SITE_URL: "https://example.com/MaxHQ" },
			() => "git@github.com:Example-User/MaxHQ.git"
		);
		expect(site).toEqual({ repo: "Example-User/MaxHQ", url: "https://example.com/MaxHQ/" });
	});

	it("fails when it can't tell the repository, or SITE_URL isn't a web address", () => {
		expect(() => siteOf({}, () => null)).toThrow(/GITHUB_REPOSITORY/);
		expect(() => siteOf({ GITHUB_REPOSITORY: "no-slash" }, () => null)).toThrow(
			/GITHUB_REPOSITORY/
		);
		expect(() =>
			siteOf({ GITHUB_REPOSITORY: "Example-User/MaxHQ", SITE_URL: "ftp://x/" }, () => null)
		).toThrow(/SITE_URL/);
	});
});
