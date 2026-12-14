// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { REPO } from "../test/pulls";

import {
	gitlabHostOf,
	keyRepo,
	knownHost,
	linkOf,
	pullHost,
	pullPage,
	pullUrl,
	repoOf,
	sameHost,
	sameRepo,
} from "./forges";

/** A GitLab of your own under a path, as a device signed in to it. */
const OWN = [gitlabHostOf("https://code.example.test:8443/gitlab/")!];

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

	it("is null for an unknown host, no repository or nothing", () => {
		for (const text of [
			"https://example.com/owner/repo",
			"git@code.example.test:team/app.git",
			"https://github.com/owner",
			"https://gitlab.com/project",
			"",
			null,
			undefined,
		]) {
			expect(repoOf(text), String(text)).toBeNull();
		}
	});

	it("reads gitlab.com's remotes, groups and all", () => {
		for (const text of [
			"https://gitlab.com/Group/Sub/App.git",
			"git@gitlab.com:Group/Sub/App.git",
			"ssh://git@gitlab.com:2222/Group/Sub/App",
			"gitlab.com/Group/Sub/App",
		]) {
			expect(repoOf(text), text).toEqual({
				forge: "gitlab",
				host: "gitlab.com",
				path: "Group/Sub/App",
			});
		}
	});

	it("reads a GitLab of your own once it's known, under its path from https only", () => {
		const repo = {
			forge: "gitlab",
			host: "code.example.test",
			path: "team/app",
			base: "gitlab",
		};
		expect(repoOf("https://code.example.test/gitlab/team/app.git", OWN)).toEqual(repo);
		expect(repoOf("ssh://git@code.example.test:2222/team/app.git", OWN)).toEqual(repo);
		expect(repoOf("git@code.example.test:team/app.git", OWN)).toEqual(repo);
		expect(repoOf("https://code.example.test/team/app.git", OWN)).toBeNull();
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
	});

	it("reads a merge request's or an issue's page on a known GitLab", () => {
		expect(linkOf("https://gitlab.com/group/sub/app/-/merge_requests/12/diffs")).toEqual({
			repo: { forge: "gitlab", host: "gitlab.com", path: "group/sub/app" },
			kind: "pull",
			number: 12,
		});
		expect(linkOf("https://gitlab.com/group/app/-/issues/5#note_1")?.kind).toBe("issue");
		expect(
			linkOf("https://code.example.test/gitlab/team/app/-/merge_requests/3", OWN)?.repo.path
		).toBe("team/app");
		for (const url of [
			"https://code.example.test/gitlab/team/app/-/merge_requests/3",
			"https://gitlab.com/group/app/merge_requests/3",
			"https://gitlab.com/group/app/-/issues/3/diffs",
			"https://gitlab.com/group/app/-/merge_requests/0",
			"see https://gitlab.com/group/app/-/merge_requests/3",
		]) {
			expect(linkOf(url), url).toBeNull();
		}
	});
});

describe("hosts", () => {
	it("knows github.com and gitlab.com by name and others once said", () => {
		expect(knownHost("GitLab.com")).toEqual({ forge: "gitlab", host: "gitlab.com", base: "" });
		expect(knownHost("code.example.test")).toBeNull();
		expect(knownHost("code.example.test", OWN)?.base).toBe("gitlab");
		expect(gitlabHostOf("http://insecure.example.test")).toBeNull();
	});
});

describe("sameRepo", () => {
	it("reads paths whatever their case", () => {
		expect(sameRepo("Owner/Repo", "owner/repo")).toBe(true);
		expect(sameRepo("owner/repo", "owner/repo2")).toBe(false);
	});
});

describe("keys", () => {
	it("say their host and forge, github.com for a key that names none", () => {
		const mr = { repo: "group/app", number: 4, host: "gitlab.com", forge: "gitlab" } as const;
		expect(keyRepo({ repo: REPO, number: 1 })).toEqual({
			forge: "github",
			host: "github.com",
			path: REPO,
		});
		expect(keyRepo(mr).host).toBe("gitlab.com");
		expect(pullHost(mr)).toEqual({ host: "gitlab.com", forge: "gitlab" });
		expect(pullHost({ repo: REPO, number: 1 })).toEqual({ host: null, forge: "github" });
		expect(sameHost(mr, { ...mr, host: "GitLab.com" })).toBe(true);
		expect(sameHost(mr, { repo: "group/app", number: 4 })).toBe(false);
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

	it("is a merge request's page on its GitLab", () => {
		const mr = { repo: "group/app", number: 4, host: "gitlab.com", forge: "gitlab" } as const;
		expect(pullUrl(mr)).toBe("https://gitlab.com/group/app/-/merge_requests/4");
		expect(pullUrl(mr, "files")).toBe("https://gitlab.com/group/app/-/merge_requests/4/diffs");
	});

	it("takes the page maxd read where it has one", () => {
		const mr = {
			repo: "team/app",
			number: 3,
			host: "code.example.test",
			forge: "gitlab",
		} as const;
		const url = "https://code.example.test/gitlab/team/app/-/merge_requests/3";
		expect(pullPage(mr, { url })).toBe(url);
		expect(pullPage(mr, { url }, "files")).toBe(`${url}/diffs`);
		expect(pullPage({ repo: REPO, number: 7 }, { url: null })).toBe(
			"https://github.com/owner/repo/pull/7"
		);
	});
});
