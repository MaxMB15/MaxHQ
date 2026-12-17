// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { codeFile, codeFilesIn, FILES_PER_MESSAGE, NO_FILES } from "./code-files";

describe("the file inline code names", () => {
	it.each([
		["src/main.rs", { path: "src/main.rs" }],
		["src/main.rs:12", { path: "src/main.rs", line: 12 }],
		["src/main.rs:12:5", { path: "src/main.rs", line: 12 }],
		["src/main.rs#L12-L20", { path: "src/main.rs", line: 12 }],
		["README.md", { path: "README.md" }],
		[" ./docs/plan.md ", { path: "./docs/plan.md" }],
		["/srv/app/config.toml", { path: "/srv/app/config.toml" }],
		["app/(tabs)/[id].tsx", { path: "app/(tabs)/[id].tsx" }],
		["docs/My plan.md", { path: "docs/My plan.md" }],
		["C:\\work\\app.ts:3", { path: "C:\\work\\app.ts", line: 3 }],
		["node_modules/@scope/a/index.js", { path: "node_modules/@scope/a/index.js" }],
	])("is %s's", (code, file) => {
		expect(codeFile(code)).toEqual(file);
	});

	it.each([
		// Not paths to a file, though some have a slash or a dot.
		"feat/forge-gates",
		"owner/repo",
		"and/or",
		"origin/main",
		"@scope/package",
		"application/json",
		"v0.1.13",
		"192.0.2.7:8080",
		"localhost:3000",
		"read()",
		"src",
		"src/",
		"docs/plans",
		// Outside what the viewer opens, or what the agent's device may read.
		".env",
		"config/.env",
		"server.pem",
		"id_rsa",
		"Makefile",
		"../other/a.ts",
		"~/notes.md",
		"//server/share/a.md",
		"\\\\server\\share\\a.md",
		"https://example.com/a.md",
		"maxhq://settings/a.md",
		// Commands, globs, variables and settings that end in a path.
		"pnpm vitest run src/a.test.ts",
		"src/**/*.ts",
		"src/a.{ts,tsx}",
		"$HOME/a.md",
		"--config=a.json",
		"-c a.json",
		"cat a.md | less",
		"import a from './a.ts'",
		"path = a/b.ts",
		"src/.../a.ts",
		"",
		`${"a/".repeat(300)}a.ts`,
	])("isn't anything for %s", (code) => {
		expect(codeFile(code)).toBeNull();
	});
});

describe("the files a message names", () => {
	it("keeps each piece of code once, with its file", () => {
		const text =
			"See `src/a.ts:4` and ``src/b.ts``, then `src/a.ts` on `feat/a`.\n\n- `src/a.ts:4`";
		expect([...codeFilesIn(text)]).toEqual([
			["src/a.ts:4", { path: "src/a.ts", line: 4 }],
			["src/b.ts", { path: "src/b.ts" }],
			["src/a.ts", { path: "src/a.ts" }],
		]);
	});

	it("leaves code blocks out, in a list and a quote too", () => {
		const text = [
			"```ts",
			"// `src/a.ts`",
			"```",
			"1. ~~~",
			"   `src/b.ts`",
			"   ~~~",
			"> ````",
			"> ```",
			"> `src/c.ts`",
			"> ````",
			"`src/d.ts`",
		].join("\n");
		expect([...codeFilesIn(text).keys()]).toEqual(["src/d.ts"]);
	});

	it("stops at the most one message may ask about", () => {
		const text = Array.from({ length: 60 }, (_, n) => `\`src/${n}.ts\``).join(" ");
		expect(codeFilesIn(text).size).toBe(FILES_PER_MESSAGE);
	});

	it("gives the same empty map for a message that names none", () => {
		expect(codeFilesIn("no code")).toBe(NO_FILES);
		expect(codeFilesIn("only `code`")).toBe(NO_FILES);
	});
});
