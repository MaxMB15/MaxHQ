// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { applyEdits, editsBetween, editsOnTop } from "./lines";

const text = (...lines: string[]) => lines.join("\n");

describe("editsBetween", () => {
	it("names only the lines that differ", () => {
		expect(editsBetween(text("a", "b", "c", "d", ""), text("a", "x", "c", "d", ""))).toEqual([
			{ from: 1, to: 2, lines: ["x"] },
		]);
		expect(editsBetween("a\n", "a\n")).toEqual([]);
	});

	it("keeps changes that are apart in edits of their own", () => {
		const before = text("a", "b", "c", "d", "e", "");
		const after = text("a", "B", "c", "d", "new", "e", "");
		expect(editsBetween(before, after)).toEqual([
			{ from: 1, to: 2, lines: ["B"] },
			{ from: 4, to: 4, lines: ["new"] },
		]);
	});

	it("adds and takes a last line ending", () => {
		expect(editsBetween("a", "a\n")).toEqual([{ from: 1, to: 1, lines: [""] }]);
		expect(editsBetween("a\n", "a")).toEqual([{ from: 1, to: 2, lines: [] }]);
	});

	it("gives edits that make the other text, whatever the two are", () => {
		const texts = [
			"",
			"\n",
			"a",
			"a\nb\n",
			"b\na\nb",
			"x\n\n\ny\n",
			"a\nb\nc\nd\ne\nf\n",
			"f\ne\nd\nb",
		];
		for (const before of texts)
			for (const after of texts)
				expect(applyEdits(before, editsBetween(before, after))).toBe(after);
	});

	it("gives one edit for a long file that was written anew", () => {
		const lines = (word: string) => Array.from({ length: 9_000 }, (_, i) => `${word} ${i}`);
		const after = text("top", ...lines("new"), "end");
		const edits = editsBetween(text("top", ...lines("old"), "end"), after);
		expect(edits).toHaveLength(1);
		expect(edits[0]).toMatchObject({ from: 1, to: 9_001 });
	});
});

describe("editsOnTop", () => {
	const base = text("a", "b", "c", "d", "e", "f", "");
	const both = (mine: string, theirs: string) => {
		const own = editsBetween(base, mine);
		const edits = editsOnTop(editsBetween(base, theirs), own);
		return edits && applyEdits(mine, edits);
	};

	it("puts a change on top of one that's elsewhere", () => {
		expect(
			both(
				text("a", "b2", "b3", "c", "d", "e", "f", ""),
				text("a", "b", "c", "d", "E", "f", "")
			)
		).toBe(text("a", "b2", "b3", "c", "d", "E", "f", ""));
		expect(
			both(text("a", "b", "c", "d", "F", ""), text("A", "b", "c", "d", "e", "f", ""))
		).toBe(text("A", "b", "c", "d", "F", ""));
	});

	it("gives nothing for the same lines, or lines side by side", () => {
		expect(
			both(text("a", "x", "c", "d", "e", "f", ""), text("a", "y", "c", "d", "e", "f", ""))
		).toBeNull();
		expect(
			both(text("a", "x", "c", "d", "e", "f", ""), text("a", "b", "y", "d", "e", "f", ""))
		).toBeNull();
	});
});
