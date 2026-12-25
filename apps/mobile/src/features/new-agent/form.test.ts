// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { SHOWN_BRANCHES, shownBranches } from "./form";

describe("the branches it suggests", () => {
	const suggestions = ["fix-login", "fix-logout", "docs", "a", "b", "c", "d", "e"].map(
		(name) => ({ name, pull: null, current: false })
	);

	it("match what's typed, without the one typed whole", () => {
		expect(shownBranches(suggestions, "fix-login").map((s) => s.name)).toEqual([]);
		expect(shownBranches(suggestions, "fix").map((s) => s.name)).toEqual([
			"fix-login",
			"fix-logout",
		]);
	});

	it("show a few at once", () => {
		expect(shownBranches(suggestions, "")).toHaveLength(SHOWN_BRANCHES);
	});
});
