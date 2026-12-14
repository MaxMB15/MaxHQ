// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { forgeTerms, termsFor } from "./terms";

describe("forge terms", () => {
	it("say pull request on GitHub and merge request on GitLab", () => {
		const github = forgeTerms("github");
		expect([github.noun, github.short, github.list, github.open]).toEqual([
			"pull request",
			"PR",
			"Pull requests",
			"Open on GitHub",
		]);
		expect(github.numbered(12)).toBe("PR #12");
		const gitlab = termsFor({ forge: "gitlab" });
		expect([gitlab.name, gitlab.noun, gitlab.short, gitlab.list, gitlab.open]).toEqual([
			"GitLab",
			"merge request",
			"MR",
			"Merge requests",
			"Open on GitLab",
		]);
		expect(gitlab.numbered(12)).toBe("MR !12");
		expect(gitlab.mark(12)).toBe("!12");
		expect(forgeTerms(undefined)).toBe(github);
	});
});
