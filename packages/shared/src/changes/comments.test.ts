// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ChangedFile, Changes } from "../bindings";
import { readMockChanges } from "../data/mock-changes";
import {
	commentsMarkdown,
	commentsOf,
	type CommentTarget,
	createComments,
	fileLinesMarkdown,
	MAX_QUOTED,
	quotedLines,
	sitsIn,
} from "./comments";

const PATCH = [
	"diff --git a/src/cache.rs b/src/cache.rs",
	"--- a/src/cache.rs",
	"+++ b/src/cache.rs",
	"@@ -12,4 +12,5 @@ impl Cache {",
	" fn get() {",
	"-    old();",
	"+    new();",
	"+    newer();",
	" }",
	"-gone",
	"+here",
].join("\n");

const target = (over: Partial<CommentTarget> = {}): CommentTarget => ({
	...quotedLines(PATCH, { side: "new", line: 13 }, { side: "new", line: 14 })!,
	path: "src/cache.rs",
	from: null,
	stamp: "s1",
	against: "h1",
	base: null,
	...over,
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

const changes = (over: Partial<ChangedFile> | null, more: Partial<Changes> = {}): Changes => {
	const read = readMockChanges({
		of: { kind: "uncommitted" },
		part: { kind: "files" },
		trusted: null,
	});
	if (read.kind !== "files") throw new Error("no files");
	const one = read.changes.files.find((file) => file.path === "src/cache.rs")!;
	const files = over ? [{ ...one, stamp: "s1", ...over }] : [];
	return { ...read.changes, against: "h1", files, files_total: files.length, ...more };
};

describe("quotedLines", () => {
	it("quotes the lines between two spots, whichever comes first", () => {
		const lines = quotedLines(PATCH, { side: "new", line: 14 }, { side: "new", line: 12 });
		expect(lines).toEqual({
			range: { start: { side: "new", line: 12 }, end: { side: "new", line: 14 } },
			quote: [" fn get() {", "-    old();", "+    new();", "+    newer();"],
			lines: "lines 12 to 14",
		});
	});

	it("says when the lines are gone from the file", () => {
		const gone = quotedLines(PATCH, { side: "old", line: 13 }, { side: "old", line: 13 });
		expect(gone).toMatchObject({ quote: ["-    old();"], lines: "removed line 13" });
	});

	it("finds an unchanged line by its number on either side", () => {
		const spot = (side: "old" | "new", line: number) =>
			quotedLines(PATCH, { side, line }, { side, line })?.quote;
		expect(spot("old", 14)).toEqual([" }"]);
		expect(spot("new", 15)).toEqual([" }"]);
	});

	it("gives nothing for a line the patch doesn't show", () => {
		expect(quotedLines(PATCH, { side: "new", line: 1 }, { side: "new", line: 13 })).toBeNull();
	});
});

describe("the comments", () => {
	it("gather by agent and outlive a restart", () => {
		const storage = memory();
		const comments = createComments(storage);
		comments.begin("a1", target());
		comments.type("a1", "  Use one call.  ");
		expect(commentsOf(comments.store.getState(), "a1")).toEqual([]);
		comments.keep("a1");
		expect(comments.store.getState().drafts).toEqual({});
		const again = createComments(storage);
		expect(commentsOf(again.store.getState(), "a1")).toMatchObject([
			{ text: "Use one call.", lines: "lines 13 to 14", changed: false },
		]);
		expect(commentsOf(again.store.getState(), "a2")).toEqual([]);
	});

	it("keeps the one you're writing through a restart, and a change to one", () => {
		const storage = memory();
		const comments = createComments(storage);
		comments.begin("a1", target());
		expect(createComments(storage).store.getState().drafts).toEqual({});
		comments.type("a1", "Half a tho");
		const again = createComments(storage);
		expect(again.store.getState().drafts.a1).toMatchObject({ text: "Half a tho", was: null });
		again.type("a1", "Half a thought");
		again.keep("a1");
		expect(createComments(storage).store.getState()).toMatchObject({
			comments: { a1: [{ text: "Half a thought" }] },
			drafts: {},
		});
		const { id } = commentsOf(again.store.getState(), "a1")[0]!;
		again.edit("a1", id);
		again.type("a1", "A whole one");
		const last = createComments(storage);
		last.cancel("a1");
		expect(commentsOf(last.store.getState(), "a1")).toMatchObject([{ text: "Half a thought" }]);
		expect(createComments(storage).store.getState().drafts).toEqual({});
	});

	it("leaves a box you just opened alone when another window writes", () => {
		const storage = memory();
		const one = createComments(storage);
		const two = createComments(storage);
		one.begin("a1", target());
		two.begin("a2", target());
		two.type("a2", "From two");
		one.reload();
		expect(one.store.getState().drafts).toMatchObject({
			a1: { text: "" },
			a2: { text: "From two" },
		});
		one.type("a1", "From one");
		two.reload();
		two.drop(["a2"]);
		expect(createComments(storage).store.getState().drafts).toMatchObject({
			a1: { text: "From one" },
		});
		expect(Object.keys(two.store.getState().drafts)).toEqual(["a1"]);
	});

	it("keeps what you wrote when you pick other lines, and drops an empty box", () => {
		const comments = createComments(memory());
		comments.begin("a1", target());
		comments.begin("a1", target());
		expect(commentsOf(comments.store.getState(), "a1")).toEqual([]);
		comments.type("a1", "First");
		comments.begin("a1", target());
		expect(commentsOf(comments.store.getState(), "a1")).toMatchObject([{ text: "First" }]);
	});

	it("changes a comment in place, and leaves it alone on cancel", () => {
		const comments = createComments(memory());
		comments.begin("a1", target());
		comments.type("a1", "First");
		comments.keep("a1");
		const { id } = commentsOf(comments.store.getState(), "a1")[0]!;
		comments.edit("a1", id);
		comments.type("a1", "Second");
		comments.cancel("a1");
		expect(commentsOf(comments.store.getState(), "a1")).toMatchObject([{ id, text: "First" }]);
		comments.edit("a1", id);
		comments.type("a1", "Second");
		comments.keep("a1");
		expect(commentsOf(comments.store.getState(), "a1")).toMatchObject([{ id, text: "Second" }]);
		comments.remove("a1", id);
		expect(commentsOf(comments.store.getState(), "a1")).toEqual([]);
	});

	it("leaves other agents' comments from another window as they are", () => {
		const storage = memory();
		const one = createComments(storage);
		const two = createComments(storage);
		one.begin("a1", target());
		one.type("a1", "From one");
		one.keep("a1");
		two.begin("a2", target());
		two.type("a2", "From two");
		two.keep("a2");
		one.reload();
		expect(Object.keys(one.store.getState().comments).sort()).toEqual(["a1", "a2"]);
		one.drop(["a2"]);
		two.reload();
		expect(Object.keys(two.store.getState().comments)).toEqual(["a1"]);
	});

	it("reads a garbled store as none, and works on with storage that throws", () => {
		expect(createComments(memory("{nope")).store.getState().comments).toEqual({});
		expect(
			createComments(memory('{"version":1,"agents":{"a1":[{"id":1}]}}')).store.getState()
				.comments
		).toEqual({});
		const full = createComments({
			read: () => {
				throw new Error("blocked");
			},
			write: () => {
				throw new Error("full");
			},
		});
		full.begin("a1", target());
		full.type("a1", "Here");
		full.keep("a1");
		expect(commentsOf(full.store.getState(), "a1")).toHaveLength(1);
	});
});

describe("comments whose lines changed", () => {
	const judged = (list: Changes, over: Partial<CommentTarget> = {}) => {
		const comments = createComments(memory());
		comments.begin("a1", target(over));
		comments.type("a1", "Why?");
		comments.keep("a1");
		comments.judge("a1", list);
		return commentsOf(comments.store.getState(), "a1")[0]!.changed;
	};

	it("go by the file's stamp and the commit it's compared with", () => {
		expect(judged(changes({}))).toBe(false);
		// The same counts don't mean the same lines.
		expect(judged(changes({ stamp: "s2" }))).toBe(true);
		expect(judged(changes({}, { against: "h2" }))).toBe(true);
		expect(judged(changes(null))).toBe(true);
	});

	it("aren't marked by a look at another comparison, unless the file itself changed", () => {
		const other = { base: "origin/main", against: "m1" };
		expect(judged(changes({}, other))).toBe(false);
		expect(judged(changes(null, other))).toBe(false);
		expect(judged(changes({ stamp: "s2" }, other))).toBe(true);
	});

	it("aren't marked when a cut list leaves their file out", () => {
		expect(judged(changes(null, { files_total: 3_000 }))).toBe(false);
	});

	it("leave their place in the diff", () => {
		const held = { from: null, stamp: "s1", against: "h1", patch: PATCH, missing: null };
		expect(sitsIn(target(), "src/cache.rs", held)).toBe(true);
		expect(sitsIn(target(), "src/cache.rs", { ...held, stamp: "s2" })).toBe(false);
		expect(sitsIn(target(), "src/other.rs", held)).toBe(false);
	});
});

describe("the message", () => {
	it("gives the path and lines, the lines as a diff, then your words, in file order", () => {
		const comments = createComments(memory());
		const add = (text: string, over: Partial<CommentTarget>) => {
			comments.begin("a1", target(over));
			comments.type("a1", text);
			comments.keep("a1");
		};
		add("Second", { path: "src/z.rs" });
		add("First", {});
		const taken = comments.take("a1");
		expect(taken).toMatchObject({ type: "snippet", title: "2 comments on 2 files" });
		expect(taken?.text).toBe(
			[
				"`src/cache.rs`, lines 13 to 14:",
				"",
				"```diff",
				"+    new();",
				"+    newer();",
				"```",
				"",
				"First",
				"",
				"`src/z.rs`, lines 13 to 14:",
				"",
				"```diff",
				"+    new();",
				"+    newer();",
				"```",
				"",
				"Second",
			].join("\n")
		);
		expect(comments.take("a1")).toBeNull();
	});

	it("takes what's still in the box along", () => {
		const comments = createComments(memory());
		comments.begin("a1", target());
		comments.type("a1", "Not kept yet");
		const taken = comments.take("a1");
		expect(taken?.title).toBe("1 comment on cache.rs");
		expect(taken?.text).toContain("Not kept yet");
		expect(comments.store.getState().drafts).toEqual({});
	});

	it("keeps a fence in the lines inside the quote, cuts a long one and says what changed", () => {
		const text = commentsMarkdown([
			{
				...target(),
				id: "c1",
				text: "Hm",
				changed: true,
				quote: ["+```js", ...Array.from({ length: 400 }, (_, i) => `+${i}`)],
			},
		]);
		expect(text).toContain("````diff\n+```js\n");
		expect(text).toContain("lines 13 to 14 (changed since):");
		expect(text.split("\n").filter((line) => line.startsWith("+"))).toHaveLength(MAX_QUOTED);
		expect(text).toContain("\n…\n````");
	});
});

it("quotes lines of a file with their numbers", () => {
	expect(fileLinesMarkdown("src/app.ts", 12, ["const a = 1;", "```"])).toBe(
		"`src/app.ts`, lines 12 to 13:\n\n````\nconst a = 1;\n```\n````"
	);
	expect(fileLinesMarkdown("src/app.ts", 1234, ["x"])).toContain("line 1234:");
});
