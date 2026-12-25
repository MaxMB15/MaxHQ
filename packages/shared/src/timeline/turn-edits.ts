// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What each turn's edit tools did to files, for the line that ends the turn:
// every file once, however often it was edited, with the lines added and
// removed. It comes from the timeline's own file changes, so a file a
// command wrote isn't in it.
//
// The rows are sorted into turns once for each list of rows (turns.ts), and
// a turn's files are worked out once for each set of edits. Text streaming
// in replaces neither, so the line costs a lookup then.

import { formatNumber, t } from "../i18n";
import type { FileEdit, ItemId, TimelineItem } from "../bindings";
import { perSource } from "../lib/per-source";
import type { TimelineState } from "./apply";
import { changeTotals } from "./diff";
import { type Turn, turnsOf } from "./turns";

/** One file a turn edited. */
export type TurnFile = {
	/** The turn's edits to it as one, without a patch. */
	readonly edit: FileEdit;
	/** Each edit to it, oldest first. */
	readonly edits: readonly FileEdit[];
};

/** The files a turn edited. */
export type TurnEdits = {
	/** The same for the life of the turn, to keep what's folded open under. */
	readonly key: string;
	/** Every file once, in the order it was first edited. */
	readonly files: readonly TurnFile[];
	readonly additions: number;
	readonly deletions: number;
	/** Set while the start of the turn hasn't loaded, so there may be more. */
	readonly partial: boolean;
	/** Whether the timeline says the turn ended. If not, the agent's activity does. */
	readonly ended: boolean;
};

type FileChange = Extract<TimelineItem, { kind: "file_change" }>;

/** Where each turn with file changes has its line, and the rows with the changes. */
type Lines = ReadonlyMap<ItemId, { readonly turn: Turn; readonly changes: readonly ItemId[] }>;

// A turn's line goes at the row that sums it up, or its last one without that.
const linesOf = (state: TimelineState): Lines => {
	const at = new Map<ItemId, { turn: Turn; changes: ItemId[] }>();
	for (const turn of turnsOf(state)) {
		const changes = turn.rows.filter((id) => state.items.get(id)?.kind === "file_change");
		if (changes.length > 0) at.set(turn.summary ?? turn.last, { turn, changes });
	}
	return at;
};

// A list of rows is replaced only when an item comes or goes.
const linesIn = perSource(linesOf, ({ rows }) => rows);

// What two edits to a file come to. A file the turn made stays new however
// often it's edited after, and one it wrote again or made again after
// deleting it is an edited one.
const joinOps = (before: FileEdit["op"], after: FileEdit["op"]): FileEdit["op"] => {
	if (after === "delete") return after;
	if (before === "modify" || before === "delete") return after === "add" ? "modify" : after;
	return before;
};

/** Every file the changes touch once, with all of its edits. One that was renamed is one file. */
export const editedFiles = (changes: readonly FileEdit[]): TurnFile[] => {
	const files = new Map<string, TurnFile>();
	for (const change of changes) {
		const from = change.op === "rename" ? change.old_path : null;
		const before = (from !== null ? files.get(from) : undefined) ?? files.get(change.path);
		if (!before) {
			files.set(change.path, { edit: { ...change, patch: null }, edits: [change] });
			continue;
		}
		const edits = [...before.edits, change];
		const op = joinOps(before.edit.op, change.op);
		if (from !== null) files.delete(from);
		files.set(change.path, {
			edit: {
				path: change.path,
				old_path: op === "rename" ? (before.edit.old_path ?? from) : null,
				op,
				...changeTotals(edits),
				patch: null,
			},
			edits,
		});
	}
	return [...files.values()];
};

type Made = { readonly changes: readonly FileChange[]; readonly edits: TurnEdits };

// Under a turn's first change that landed, so it goes when the timeline does.
const made = new WeakMap<FileChange, Made>();

/**
 * What the turn whose line goes at row `id` edited, or null for any other
 * row and for a turn that edited nothing. Edits that failed or that you
 * turned down don't count. It returns the same object until that changes.
 */
export const turnEditsAt = (state: TimelineState, id: ItemId): TurnEdits | null => {
	const line = linesIn(state).get(id);
	if (!line) return null;
	const { turn } = line;
	const changes: FileChange[] = [];
	for (const at of line.changes) {
		const item = state.items.get(at);
		if (item?.kind === "file_change" && item.status === "completed") changes.push(item);
	}
	const [first] = changes;
	if (!first) return null;
	const { key, ended } = turn;
	const partial = state.hasOlder && turn === turnsOf(state)[0] && !turn.whole;
	const was = made.get(first);
	const same =
		was?.changes.length === changes.length &&
		was.changes.every((change, i) => change === changes[i]);
	if (same && was.edits.partial === partial && was.edits.ended === ended && was.edits.key === key)
		return was.edits;
	const files = same ? was.edits.files : editedFiles(changes.flatMap((item) => item.changes));
	if (files.length === 0) return null;
	const totals = changeTotals(files.map((file) => file.edit));
	const edits: TurnEdits = { key, files, ...totals, partial, ended };
	made.set(first, { changes, edits });
	return edits;
};

/** How many files the turn edited, such as "Edited 3 files". */
export const editedText = ({ files, partial }: Pick<TurnEdits, "files" | "partial">): string => {
	const count = files.length;
	const words = { count, countText: formatNumber(count) };
	return partial
		? t("Edited at least {{countText}} files", words)
		: t("Edited {{countText}} files", words);
};
