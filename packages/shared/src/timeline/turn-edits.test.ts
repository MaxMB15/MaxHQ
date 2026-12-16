// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { FileEdit, ItemBody, ItemStatus, TimelineItem } from "../bindings";
import { applyUpdate, EMPTY_TIMELINE, type TimelineState } from "./apply";
import { type ItemHead, timelineItem } from "./build";
import { editedFiles, editedText, turnEditsAt } from "./turn-edits";

const edit = (path: string, over: Partial<FileEdit> = {}): FileEdit => ({
	path,
	old_path: null,
	op: "modify",
	additions: 1,
	deletions: 0,
	patch: `@@ -1 +1 @@\n+${path}`,
	...over,
});

const change = (...changes: FileEdit[]): ItemBody => ({ kind: "file_change", changes });
const summary: ItemBody = { kind: "turn_summary", duration_ms: 80_000, context_tokens: null };
const reply = (text = "Done."): ItemBody => ({ kind: "assistant_message", text, streaming: false });
const you = (delivery: "sent" | "steer" | "queued" = "sent"): ItemBody => ({
	kind: "user_message",
	text: "Go on.",
	attachments: [],
	refs: [],
	delivery,
});

type Line = readonly [id: string, turn: string | null, body: ItemBody, over?: Partial<ItemHead>];

const itemsOf = (lines: readonly Line[], from = 0): TimelineItem[] =>
	lines.map(([id, turn, body, over], i) =>
		timelineItem(body, { id, turn, ordinal: from + i, ...over })
	);

const open = (lines: readonly Line[], has_older = false): TimelineState =>
	applyUpdate(EMPTY_TIMELINE, { type: "reset", seq: 1, items: itemsOf(lines), has_older });

const upsert = (state: TimelineState, ...items: TimelineItem[]): TimelineState =>
	applyUpdate(state, {
		type: "events",
		seq: state.seq + 1,
		events: items.map((item) => ({ type: "upsert", item })),
	});

// Every row that has a line, with the files it names.
const linesOf = (state: TimelineState) =>
	Object.fromEntries(
		state.rows.flatMap((id) => {
			const edits = turnEditsAt(state, id);
			return edits ? [[id, edits.files.map((file) => file.edit.path)]] : [];
		})
	);

describe("the files a turn edited", () => {
	it("go at its summary, each file once with its lines summed", () => {
		const state = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts", { additions: 4, deletions: 1 }), edit("b.ts"))],
			["e2", "t1", change(edit("a.ts", { additions: 2, deletions: 3 }))],
			["r1", "t1", reply()],
			["s1", "t1", summary],
		]);
		expect(linesOf(state)).toEqual({ s1: ["a.ts", "b.ts"] });
		const edits = turnEditsAt(state, "s1")!;
		expect(edits).toMatchObject({ additions: 7, deletions: 4, partial: false, ended: true });
		expect(edits.files[0]!.edit).toMatchObject({ additions: 6, deletions: 4, op: "modify" });
		expect(edits.files[0]!.edits).toHaveLength(2);
		expect(editedText(edits)).toBe("Edited 2 files");
	});

	it("leaves out edits that failed, were turned down or haven't landed", () => {
		const statuses: ItemStatus[] = ["failed", "declined", "canceled", "interrupted", "running"];
		const state = open([
			["u1", "t1", you()],
			...statuses.map((status): Line => [status, "t1", change(edit(status)), { status }]),
			["s1", "t1", summary],
		]);
		expect(linesOf(state)).toEqual({});
	});

	it("has no line for a turn that edited nothing", () => {
		const state = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["s1", "t1", summary],
			["u2", "t2", you()],
			["r2", "t2", reply()],
			["s2", "t2", summary],
		]);
		expect(linesOf(state)).toEqual({ s1: ["a.ts"] });
	});

	it("counts an edit a sub-agent made, and one that lands after the summary, for its turn", () => {
		const state = open([
			["u1", "t1", you()],
			["call", "t1", reply()],
			["e1", "t1", change(edit("sub.ts")), { parent: "call" }],
			["s1", "t1", summary],
			["u2", "t2", you()],
			["late", "t1", change(edit("late.ts")), { parent: "call" }],
			["s2", "t2", summary],
		]);
		expect(linesOf(state)).toEqual({ s1: ["sub.ts", "late.ts"] });
	});

	it("goes under the last item that shows when a turn has no summary", () => {
		const turn: Line[] = [
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["r1", "t1", reply()],
			["blank", "t1", reply("")],
		];
		// Nothing says it ended until a later turn begins.
		expect(turnEditsAt(open(turn), "r1")).toMatchObject({ ended: false });
		const next = open([...turn, ["u2", "t2", you()]]);
		expect(turnEditsAt(next, "r1")).toMatchObject({ ended: true });
		const stopped = open([...turn, ["stop", "t1", { kind: "interrupted" }]]);
		expect(turnEditsAt(stopped, "stop")).toMatchObject({ ended: true });
		expect(linesOf(stopped)).toEqual({ stop: ["a.ts"] });
	});

	it("takes a notice or a sub-agent that stopped for no end of the turn", () => {
		const state = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["stop", "t1", { kind: "interrupted" }, { parent: "call" }],
			["n1", null, { kind: "notice", level: "info", message: "Hello" }],
		]);
		expect(turnEditsAt(state, "stop")).toMatchObject({ ended: false });
	});

	it("keeps a message steered into the turn in it", () => {
		const state = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["u2", "t2", you("steer")],
			["e2", "t2", change(edit("b.ts"))],
			["s2", "t2", summary],
		]);
		expect(linesOf(state)).toEqual({ s2: ["a.ts", "b.ts"] });
		// One that stopped the turn started another.
		const cut = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["stop", "t1", { kind: "interrupted" }],
			["u2", "t2", you("steer")],
			["e2", "t2", change(edit("b.ts"))],
			["r2", "t2", reply()],
		]);
		expect(linesOf(cut)).toEqual({ stop: ["a.ts"], r2: ["b.ts"] });
	});

	it("goes by the messages where the CLI numbers no turns", () => {
		const state = open([
			["u1", null, you()],
			["e1", null, change(edit("a.ts"))],
			["r1", null, reply()],
			["u2", null, you()],
			["e2", null, change(edit("b.ts"))],
			["s2", null, summary],
			["e3", null, change(edit("c.ts"))],
		]);
		expect(linesOf(state)).toEqual({ r1: ["a.ts"], s2: ["b.ts"], e3: ["c.ts"] });
	});

	it("says there may be more until the start of the turn has loaded", () => {
		const state = open(
			[
				["e2", "t1", change(edit("b.ts"))],
				["s1", "t1", summary],
			],
			true
		);
		const edits = turnEditsAt(state, "s1")!;
		expect(edits.partial).toBe(true);
		expect(editedText(edits)).toBe("Edited at least 1 file");
		const older = applyUpdate(state, {
			type: "older",
			items: itemsOf(
				[
					["u1", "t1", you()],
					["e1", "t1", change(edit("a.ts"))],
				],
				-2
			),
			has_older: true,
		});
		expect(turnEditsAt(older, "s1")).toMatchObject({ partial: false, additions: 2 });
	});

	it("is the same object until the turn's edits change", () => {
		const state = open([
			["u1", "t1", you()],
			["e1", "t1", change(edit("a.ts"))],
			["e2", "t1", change(edit("b.ts")), { status: "running" }],
			["r1", "t1", { kind: "assistant_message", text: "", streaming: true }],
			["s1", "t1", summary],
		]);
		const edits = turnEditsAt(state, "s1");
		const typing = applyUpdate(state, {
			type: "events",
			seq: 2,
			events: [{ type: "append", id: "r1", field: "text", text: "Hi" }],
		});
		expect(turnEditsAt(typing, "s1")).toBe(edits);
		const [note] = itemsOf([["u2", "t2", you()]], 5);
		const later = upsert(typing, note!);
		expect(turnEditsAt(later, "s1")).toBe(edits);
		const landed = upsert(later, {
			...later.items.get("e2")!,
			status: "completed",
		});
		expect(turnEditsAt(landed, "s1")!.files).toHaveLength(2);
	});
});

describe("what several edits to a file come to", () => {
	const opOf = (...changes: FileEdit[]) =>
		editedFiles(changes).map(({ edit: { op, path, old_path } }) => [op, path, old_path]);

	it("keeps a new file new, and a deleted one deleted", () => {
		expect(opOf(edit("a", { op: "add" }), edit("a"))).toEqual([["add", "a", null]]);
		expect(opOf(edit("a"), edit("a", { op: "delete" }))).toEqual([["delete", "a", null]]);
		expect(opOf(edit("a", { op: "delete" }), edit("a", { op: "add" }))).toEqual([
			["modify", "a", null],
		]);
		expect(opOf(edit("a"), edit("a", { op: "add" }))).toEqual([["modify", "a", null]]);
	});

	it("follows a file through its renames", () => {
		const move = (old_path: string, path: string) => edit(path, { op: "rename", old_path });
		expect(opOf(edit("a"), move("a", "b"), edit("b"), move("b", "c"))).toEqual([
			["rename", "c", "a"],
		]);
		expect(opOf(edit("a", { op: "add" }), move("a", "b"))).toEqual([["add", "b", null]]);
		// The old name is free for another file.
		expect(opOf(move("a", "b"), edit("a", { op: "add" }))).toEqual([
			["rename", "b", "a"],
			["add", "a", null],
		]);
	});
});

describe("a long timeline", () => {
	it("sorts its rows into turns once while text streams in", () => {
		const lines: Line[] = [];
		for (let n = 0; n < 5000; n++) {
			const turn = `t${Math.floor(n / 20)}`;
			const body = n % 20 === 0 ? you() : n % 20 === 19 ? summary : change(edit(`f${n % 7}`));
			lines.push([`i${n}`, turn, body]);
		}
		let state = open([...lines, ["live", "t999", { ...reply(), streaming: true } as ItemBody]]);
		const edits = turnEditsAt(state, "i4999");
		// Reading the rows again would go through each item.
		let reads = 0;
		for (let n = 0; n < 50; n++) {
			state = applyUpdate(state, {
				type: "events",
				seq: state.seq + 1,
				events: [{ type: "append", id: "live", field: "text", text: "word " }],
			});
			const items = state.items;
			const counting = {
				...state,
				items: { get: (id: string) => (reads++, items.get(id)) },
			} as unknown as TimelineState;
			expect(turnEditsAt(counting, "i4999")).toBe(edits);
		}
		expect(reads).toBe(50 * 18);
	});
});
