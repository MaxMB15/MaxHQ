// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The editor's parts that work on plain values, apart from Monaco.

import { describe, expect, it } from "vitest";

import type { FilesRoot, TimelineItem } from "@maxhq/shared/bindings";
import { applyEdits, editsBetween, linesOf } from "@maxhq/shared/editor/lines";

import { editsOf, placesOf } from "./agent-edits";
import { modelEdits } from "./buffer";
import { changesBetween, undoChange } from "./changed-lines";
import { nameProblem } from "./explorer-actions";
import { type Visit, visited } from "./history";
import { editorLanguage, languageId } from "./languages";
import { pathIn } from "./paths";
import { foundRows, patternsOf } from "./search-view";
import { linesTaken } from "./taken-in";

describe("a path an agent named", () => {
	const root: FilesRoot = {
		path: "/home/me/app",
		folder: "crates/web",
		git: true,
		ignores_case: false,
	};

	it("starts at the agent's own folder, or at the disk's", () => {
		expect(pathIn(root, "src/main.rs")).toBe("crates/web/src/main.rs");
		expect(pathIn(root, "../core/lib.rs")).toBe("crates/core/lib.rs");
		expect(pathIn(root, "/home/me/app/README.md")).toBe("README.md");
	});

	it("is none of the checkout's when it's outside", () => {
		expect(pathIn(root, "/home/me/application/x.ts")).toBeNull();
		expect(pathIn(root, "../../../x.ts")).toBeNull();
		expect(pathIn(root, "/home/me/app")).toBeNull();
		expect(pathIn(root, "/HOME/me/app/x.ts")).toBeNull();
	});

	it("reads as Windows writes it", () => {
		const windows = { ...root, path: "C:\\code\\app", folder: "", ignores_case: true };
		expect(pathIn(windows, "c:\\Code\\app\\src\\a.ts")).toBe("src/a.ts");
		expect(pathIn(windows, "src\\a.ts")).toBe("src/a.ts");
	});
});

describe("edits as Monaco takes them", () => {
	// Makes Monaco's edits to a text, as its model does.
	const made = (before: string, after: string): string => {
		const lines = linesOf(before);
		const edits = modelEdits(
			editsBetween(before, after),
			lines.length,
			(line) => lines[line - 1]!.length
		);
		const offset = (line: number, column: number) =>
			lines.slice(0, line - 1).reduce((sum, one) => sum + one.length + 1, 0) + column - 1;
		return [...edits].reverse().reduce((text, { range, text: put }) => {
			const from = offset(range.startLineNumber, range.startColumn);
			const to = offset(range.endLineNumber, range.endColumn);
			return text.slice(0, from) + put + text.slice(to);
		}, before);
	};

	it.each([
		["a line in the middle", "a\nb\nc\n", "a\nB\nc\n"],
		["lines at the end of a file with no last break", "a\nb", "a\nb\nc\nd"],
		["the last line gone", "a\nb\nc", "a\nb"],
		["the only line", "a", "b"],
		["everything", "a\nb\nc", ""],
		["a new first line", "a\nb", "x\na\nb"],
		["two places at once", "a\nb\nc\nd\ne", "A\nb\nc\nD\nD2\ne"],
	])("%s", (_name, before, after) => {
		expect(made(before, after)).toBe(after);
	});
});

describe("the margin", () => {
	const before = "a\nb\nc\nd\n";

	it("tells new, changed and gone lines apart", () => {
		const changes = changesBetween(before, "a\nnew\nb\nC\n");
		expect(changes).toEqual([
			{ first: 2, last: 2, before: [], kind: "added" },
			{ first: 4, last: 4, before: ["c", "d"], kind: "changed" },
		]);
		expect(changesBetween(before, "a\nd\n")).toEqual([
			{ first: 2, last: 2, before: ["b", "c"], kind: "removed" },
		]);
	});

	it("puts each back by itself", () => {
		for (const now of ["a\nnew\nb\nC\n", "a\nd\n", "x\na\nb\nc\nd\n", "a\nb\nc\nd\ne"]) {
			const changes = changesBetween(before, now);
			expect(applyEdits(now, changes.map(undoChange))).toBe(before);
		}
	});
});

it("names the lines a change left", () => {
	expect(
		linesTaken([
			{ from: 0, to: 0, lines: ["x", "y"] },
			{ from: 2, to: 4, lines: [] },
			{ from: 5, to: 6, lines: ["z"] },
		])
	).toEqual([
		{ first: 1, last: 2, gone: false },
		{ first: 5, last: 5, gone: true },
		{ first: 6, last: 6, gone: false },
	]);
});

describe("an agent's edits", () => {
	const change = (id: string, path: string, patch: string): TimelineItem =>
		({
			id,
			kind: "file_change",
			status: "completed",
			changes: [{ path, old_path: null, op: "edit", additions: 1, deletions: 0, patch }],
		}) as unknown as TimelineItem;
	const items = [
		change("i1", "a.ts", "@@ -1,2 +1,4 @@\n one\n+const a = 1;\n+const b = 2;\n two\n+}\n"),
		change("i2", "other.ts", "@@ -1 +1,2 @@\n+const c = 3;\n"),
		change("i3", "a.ts", "@@ -9 +9 @@\n-old\n+const d = 4;\n"),
	];
	const state = {
		items: new Map(items.map((item) => [item.id, item])),
		order: items.map((item) => item.id),
	};

	it("are the lines it added to this file", () => {
		expect(editsOf(state, (path) => path === "a.ts")).toEqual([
			{ item: "i1", lines: ["const a = 1;", "const b = 2;"] },
			{ item: "i3", lines: ["const d = 4;"] },
		]);
	});

	it("are found where they are now, and left out once they're gone", () => {
		const edits = editsOf(state, (path) => path === "a.ts");
		const text = ["const d = 4;", "x", "const a = 1;", "y", "const a = 1;", "const b = 2;"];
		expect(placesOf(edits, text)).toEqual([
			{ line: 1, item: "i3" },
			{ line: 5, item: "i1" },
		]);
		expect(placesOf(edits, ["nothing"])).toEqual([]);
	});
});

describe("a name in the Explorer", () => {
	const taken = new Set(["a.ts", "lib"]);

	it("may bring folders along when it's new", () => {
		expect(nameProblem("x/y/z.ts", { fresh: true, taken })).toBeNull();
		expect(nameProblem("x/y.ts", { fresh: false, taken })).not.toBeNull();
	});

	it("can't be taken, empty or a way up", () => {
		expect(nameProblem("a.ts", { fresh: true, taken })).toBe("a.ts is there already.");
		for (const name of ["", "x/", "/x", "../x", "."])
			expect(nameProblem(name, { fresh: true, taken })).not.toBeNull();
	});
});

describe("the places you were in", () => {
	const at = { kind: "agent", agent: "a1" } as const;
	const spot = (path: string, line: number): Visit => ({ at, path, line, column: 1 });

	it("keeps one for each file and each far jump", () => {
		let history = { list: [] as readonly Visit[], at: -1 };
		for (const one of [spot("a", 1), spot("a", 4), spot("a", 90), spot("b", 2)])
			history = visited(history, one);
		expect(history.list.map(({ path, line }) => [path, line])).toEqual([
			["a", 4],
			["a", 90],
			["b", 2],
		]);
	});

	it("drops what was ahead once you go somewhere else", () => {
		const history = { list: [spot("a", 1), spot("b", 1), spot("c", 1)], at: 0 };
		expect(visited(history, spot("d", 1)).list.map((one) => one.path)).toEqual(["a", "d"]);
	});
});

it("folds a file's matches under its name", () => {
	const line = { line: 1, text: "x", before: 0, spans: [{ from: 0, to: 1 }] };
	const files = [
		{ path: "a", lines: [line, { ...line, line: 2 }] },
		{ path: "b", lines: [line] },
	];
	expect(foundRows(files, new Set(["a"])).map((row) => row.kind)).toEqual([
		"file",
		"file",
		"line",
	]);
	expect(patternsOf(" ./src/**, *.ts ,, ")).toEqual(["src/**", "*.ts"]);
});

it("knows a file's language by its name, under the ID extensions use", () => {
	expect(editorLanguage("a/Dockerfile")).toBe("dockerfile");
	expect(editorLanguage("README.md")).toBe("markdown");
	expect(editorLanguage("x.rs")).toBe("rust");
	expect(editorLanguage("LICENSE")).toBeNull();
	expect(languageId("tsx")).toBe("typescriptreact");
	expect(languageId("rust")).toBe("rust");
});
