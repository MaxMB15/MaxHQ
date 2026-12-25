// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { inStyle } from "./style";

const PREFIXED = [
	"feat(api): list the orders",
	"fix(web): keep the menu open",
	"chore(deps): update marked",
	"docs: say how to install it",
];
const PLAIN = ["Add a dark theme", "Fix the crash on an empty file", "Speed up the search"];

const style = (line: string, paths: string[], recent: string[], branch: string | null = null) =>
	inStyle(line, { files: paths.map((path) => ({ path })), branch, recent });

describe("inStyle", () => {
	it("uses the kind and the part of the program the last subjects use", () => {
		expect(style("feat: list the invoices.", ["src/api/a.ts", "src/api/b.ts"], PREFIXED)).toBe(
			"feat(api): list the invoices"
		);
		expect(style("feat: list the invoices", ["src/db/a.ts"], PREFIXED)).toBe(
			"feat: list the invoices"
		);
	});

	it("goes by the files and the branch before the model", () => {
		expect(style("feat: say more", ["docs/a.md"], PREFIXED)).toBe("docs: say more");
		expect(style("feat: wait for it", ["src/a.test.ts"], PREFIXED)).toBe("test: wait for it");
		expect(style("feat: raise the limit", [".github/workflows/ci.yml"], PREFIXED)).toBe(
			"ci: raise the limit"
		);
		expect(style("feat: update marked", ["package.json", "pnpm-lock.yaml"], PREFIXED)).toBe(
			"chore: update marked"
		);
		expect(style("feat: keep it open", ["src/a.ts"], PREFIXED, "fix/menu")).toBe(
			"fix: keep it open"
		);
	});

	it("says fix once", () => {
		expect(style("feat: fix the menu", ["src/a.ts"], PREFIXED)).toBe("fix: the menu");
	});

	it("writes a plain sentence where the repository does", () => {
		expect(style("feat: list the invoices", ["src/api/a.ts"], PLAIN)).toBe("List the invoices");
		expect(style("feat: macOS opens it", ["src/api/a.ts"], PLAIN)).toBe("macOS opens it");
		expect(style("feat: list it", ["a.ts"], ["add a theme", "fix the crash"])).toBe("list it");
		expect(style("feat: list it", ["a.ts"], [])).toBe("List it");
	});

	it("gives nothing for nothing", () => {
		expect(style("fix: ", ["a.ts"], PREFIXED)).toBe("");
	});
});
