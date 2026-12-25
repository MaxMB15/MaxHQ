// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import type { ChangedFile, Changes } from "../bindings";
import { readMockChanges } from "../data/mock-changes";
import { changesAsk, changesFindNote, lineMatches } from "./find";
import type { ChangesState, HeldPatch } from "./reader";

const read = readMockChanges({
	of: { kind: "uncommitted" },
	part: { kind: "files" },
	trusted: null,
});
if (read.kind !== "files") throw new Error("no files");
const CHANGES = read.changes;

const file = (path: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
	...CHANGES.files[1]!,
	from: null,
	stamp: "s1",
	path,
	...over,
});

const held = (patch: string | null, over: Partial<HeldPatch> = {}): HeldPatch => ({
	from: null,
	stamp: "s1",
	against: "h1",
	patch,
	missing: null,
	...over,
});

const stateOf = (
	files: ChangedFile[],
	patches: Record<string, HeldPatch>,
	patchError: string | null = null
) => {
	const changes: Changes = { ...CHANGES, against: "h1", files, files_total: files.length };
	return {
		shown: { kind: "files", changes },
		patches: new Map(Object.entries(patches)),
		patchError,
	} as Pick<ChangesState, "shown" | "patches" | "patchError"> as ChangesState;
};

const PATCH = [
	"--- a/src/cache.rs",
	"+++ b/src/cache.rs",
	"@@ -12,3 +12,4 @@ impl Cache {",
	" fn get(cache) {",
	"-\tcache  .old();",
	"+\tcache.new(CACHE);",
	"+\tnewer();",
	" }",
].join("\n");

describe("find in the changes", () => {
	it("counts a file's names, then the lines of its diff, in the list's order", async () => {
		const state = stateOf(
			[
				file("src/cache.rs"),
				file("docs/usage.md", { from: "docs/cache.md" }),
				// One whose diff isn't here yet still counts its name.
				file("tests/cache.rs"),
			],
			{ "src/cache.rs": held(PATCH) }
		);
		const ask = changesAsk({ store: createStore(() => state) });
		const found = await ask("Cache", { type: "index", index: 0 });
		// The name, then one, one and two in the lines. The hunk's header doesn't show.
		expect(found).toMatchObject({ total: 7, active: 0 });
		expect(found.near).toEqual([
			{ item: "src/cache.rs", first: 0, count: 5 },
			{ item: "docs/usage.md", first: 5, count: 1 },
			{ item: "tests/cache.rs", first: 6, count: 1 },
		]);
		const next = await ask("cache", {
			type: "from",
			from: { item: "src/cache.rs", occurrence: 4 },
			offset: 1,
		});
		expect(next.found).toEqual({ item: "docs/usage.md", occurrence: 0 });
	});

	it("says which line each match is on, with runs of whitespace as one space", () => {
		expect(lineMatches(PATCH, "cache")).toEqual([
			{ spot: { side: "new", line: 12 }, nth: 0 },
			{ spot: { side: "old", line: 13 }, nth: 0 },
			{ spot: { side: "new", line: 13 }, nth: 0 },
			{ spot: { side: "new", line: 13 }, nth: 1 },
		]);
		expect(lineMatches(PATCH, "cache .old")).toHaveLength(1);
		expect(lineMatches(PATCH, "impl")).toEqual([]);
	});

	it("says what it hasn't looked through", () => {
		const files = [file("a.ts"), file("b.ts"), file("c.png", { binary: true })];
		expect(changesFindNote(stateOf(files, {}))).toBe("Reading 2 more diffs…");
		expect(changesFindNote(stateOf(files, { "a.ts": held("") }, "no answer"))).toBe(
			"1 diff can't be searched. It's too long or didn't come through."
		);
		const long = held(null, { missing: "too_long" });
		expect(changesFindNote(stateOf(files, { "a.ts": held(""), "b.ts": long }))).toBe(
			"1 diff can't be searched. It's too long or didn't come through."
		);
		expect(changesFindNote(stateOf(files, { "a.ts": held(""), "b.ts": held("") }))).toBeNull();
	});
});
