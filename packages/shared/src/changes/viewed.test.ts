// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { expect, it } from "vitest";

import type { ChangedFile, ChangesOf } from "../bindings";
import { createViewed, isViewed, viewedOf } from "./viewed";

const file = (path: string, stamp: string | null = "s1"): ChangedFile => ({
	path,
	from: null,
	status: stamp === null ? "removed" : "modified",
	additions: 1,
	deletions: 1,
	binary: false,
	untracked: false,
	conflict: false,
	stamp,
});

const memory = (text: string | null = null) => {
	const held = { text };
	return {
		held,
		read: () => held.text,
		write: (next: string) => {
			held.text = next;
		},
	};
};

const LOOSE: ChangesOf = { kind: "uncommitted" };

it("holds a mark until the file changes again, through a restart", () => {
	const storage = memory();
	createViewed(storage).mark("a1", [file("a.ts"), file("gone.ts", null)], LOOSE, true);
	const again = createViewed(storage);
	const marks = viewedOf(again.store.getState(), "a1");
	expect(isViewed(marks, file("a.ts"), LOOSE)).toBe(true);
	expect(isViewed(marks, file("gone.ts", null), LOOSE)).toBe(true);
	expect(isViewed(marks, file("a.ts", "s2"), LOOSE)).toBe(false);
	// The same file in one commit is another thing to view.
	expect(isViewed(marks, file("a.ts", null), { kind: "commit", id: "c1" })).toBe(false);

	again.mark("a1", [file("a.ts")], LOOSE, false);
	expect(Object.keys(viewedOf(again.store.getState(), "a1"))).toEqual(["gone.ts"]);
	again.drop(["a1"]);
	expect(storage.held.text).toBe("{}");
});

it("keeps another window's marks, and reads a garbled store as none", () => {
	const storage = memory("not json");
	const [one, two] = [createViewed(storage), createViewed(storage)];
	expect(one.store.getState()).toEqual({});
	one.mark("a1", [file("a.ts")], LOOSE, true);
	two.mark("a2", [file("b.ts")], LOOSE, true);
	one.reload();
	expect(Object.keys(one.store.getState()).sort()).toEqual(["a1", "a2"]);
});
