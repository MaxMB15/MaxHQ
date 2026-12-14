// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { REPO } from "../test/pulls";

import { linkOf, pullUrl, repoOf, sameRepo } from "./forges";

describe("repoOf", () => {
	it("reads every GitHub remote form as one repository on github.com", () => {
		for (const text of [
			"https://github.com/Owner/Repo.git",
			"git@github.com:Owner/Repo.git",
			"ssh://git@github.com/Owner/Repo",
			"github.com/Owner/Repo",
			" Owner/Repo\n",
		]) {
			expect(repoOf(text), text).toEqual({
				forge: "github",
				host: "github.com",
				path: "Owner/Repo",
			});
		}
	});

	it("is null for another host, no repository or nothing", () => {
		for (const text of [
			"https://gitlab.com/owner/repo",
			"https://github.com/owner",
			"",
			null,
			undefined,
		]) {
			expect(repoOf(text), String(text)).toBeNull();
		}
	});
});

describe("linkOf", () => {
	it("says what a link points at", () => {
		expect(linkOf("https://github.com/owner/repo/pull/12/files")).toEqual({
			repo: { forge: "github", host: "github.com", path: "owner/repo" },
			kind: "pull",
			number: 12,
		});
		expect(linkOf("https://github.com/owner/repo/issues/7")?.kind).toBe("issue");
		expect(linkOf("https://gitlab.com/owner/repo/-/merge_requests/1")).toBeNull();
	});
});

describe("sameRepo", () => {
	it("reads paths whatever their case", () => {
		expect(sameRepo("Owner/Repo", "owner/repo")).toBe(true);
		expect(sameRepo("owner/repo", "owner/repo2")).toBe(false);
	});
});

describe("pullUrl", () => {
	it("is the PR's page on GitHub", () => {
		expect(pullUrl({ repo: REPO, number: 7 })).toBe("https://github.com/owner/repo/pull/7");
	});

	it("opens a part of the page", () => {
		expect(pullUrl({ repo: REPO, number: 7 }, "files")).toBe(
			"https://github.com/owner/repo/pull/7/files"
		);
	});
});
