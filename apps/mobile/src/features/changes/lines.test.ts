// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import type { LineComment } from "@maxhq/shared/changes/comments";
import { quotedLines } from "@maxhq/shared/changes/comments";
import { describe, expect, it } from "vitest";

import { commentsByLine, drawnPatch, lineAt, spotOf } from "./lines";

const PATCH = [
	"diff --git a/src/cache.rs b/src/cache.rs",
	"--- a/src/cache.rs",
	"+++ b/src/cache.rs",
	"@@ -12,3 +12,4 @@ impl Cache {",
	" fn get() {",
	"-\told();",
	"+\tnew();",
	"+\tnewer();",
	" }",
].join("\n");

const comment = (id: string, side: "old" | "new", from: number, to = from): LineComment => ({
	...quotedLines(PATCH, { side, line: from }, { side, line: to })!,
	id,
	text: id,
	path: "src/cache.rs",
	from: null,
	stamp: "s1",
	against: "h1",
	base: null,
	changed: false,
});

describe("lineAt", () => {
	it("finds the line under a finger, and stays inside the run", () => {
		expect(lineAt(0, 51, 3)).toBe(0);
		expect(lineAt(17.5, 51, 3)).toBe(1);
		expect(lineAt(50.9, 51, 3)).toBe(2);
		expect(lineAt(51, 51, 3)).toBe(2);
		expect(lineAt(-1, 51, 3)).toBe(0);
		expect(lineAt(20, 0, 3)).toBe(0);
	});
});

describe("drawnPatch", () => {
	it("draws tabs as spaces, keeps the numbers and counts the widest line with its sign", () => {
		const { lines, chunks, columns } = drawnPatch(PATCH);
		expect(lines.map(({ text, number }) => [text, number])).toEqual([
			["@@ -12,3 +12,4 @@ impl Cache {", null],
			["fn get() {", 12],
			["    old();", 13],
			["    new();", 13],
			["    newer();", 14],
			["}", 15],
		]);
		expect(chunks).toHaveLength(1);
		expect(columns).toBe("@@ -12,3 +12,4 @@ impl Cache {".length + 1);
	});
});

describe("a line and its comment", () => {
	const { lines } = drawnPatch(PATCH);

	it("name the same place on either side", () => {
		expect(lines.map(spotOf)).toEqual([
			null,
			{ side: "new", line: 12 },
			{ side: "old", line: 13 },
			{ side: "new", line: 13 },
			{ side: "new", line: 14 },
			{ side: "new", line: 15 },
		]);
	});

	it("find each other, over every line of a range", () => {
		const gone = comment("gone", "old", 13);
		const both = comment("both", "new", 13, 14);
		const found = commentsByLine(lines, [gone, both]);
		expect(lines.map((line) => found.get(line)?.id ?? null)).toEqual([
			null,
			null,
			"gone",
			"both",
			"both",
			null,
		]);
		const elsewhere = {
			...gone,
			range: { start: { side: "new", line: 90 }, end: { side: "new", line: 90 } },
		} as const;
		expect(commentsByLine(lines, [elsewhere]).size).toBe(0);
	});
});
