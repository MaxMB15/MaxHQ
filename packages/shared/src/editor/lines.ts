// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A file's text as lines, and the edits that take one text to another. A
// save sends only these, and a change on disk goes into an open file as
// these, so the cursor, the folds and the undo of every other line stay.

import { diffArrays } from "diff";

import type { LineEdit } from "../bindings";

// Past this many lines of difference, or this long, the changed part goes as
// one edit. It's as right, and only touches more lines.
const MOST_DIFFERENT = 2_000;
const LONGEST_MS = 200;

/** A text's lines without their endings. One that ends in `\n` has an empty last line. */
export const linesOf = (text: string): string[] => text.split("\n");

/** The edits that turn `before` into `after`, from the top down. Both end their lines with `\n`. */
export const editsBetween = (before: string, after: string): LineEdit[] => {
	if (before === after) return [];
	const old = linesOf(before);
	const now = linesOf(after);
	let top = 0;
	while (top < old.length && top < now.length && old[top] === now[top]) top += 1;
	let end = 0;
	while (
		end < old.length - top &&
		end < now.length - top &&
		old[old.length - 1 - end] === now[now.length - 1 - end]
	)
		end += 1;
	const gone = old.slice(top, old.length - end);
	const come = now.slice(top, now.length - end);
	const whole: LineEdit[] = [{ from: top, to: top + gone.length, lines: come }];
	if (gone.length === 0 || come.length === 0) return whole;
	const parts = diffArrays(gone, come, { maxEditLength: MOST_DIFFERENT, timeout: LONGEST_MS });
	if (!parts) return whole;
	const edits: LineEdit[] = [];
	let at = top;
	let open: LineEdit | null = null;
	for (const { added, removed, value } of parts) {
		if (!added && !removed) {
			at += value.length;
			open = null;
			continue;
		}
		if (!open) edits.push((open = { from: at, to: at, lines: [] }));
		if (added) open.lines.push(...value);
		else open.to = at += value.length;
	}
	return edits;
};

/** `text` with `edits` made to it. */
export const applyEdits = (text: string, edits: readonly LineEdit[]): string => {
	const old = linesOf(text);
	const out: string[] = [];
	let at = 0;
	for (const { from, to, lines } of edits) {
		for (; at < from; at += 1) out.push(old[at]!);
		for (const line of lines) out.push(line);
		at = to;
	}
	for (; at < old.length; at += 1) out.push(old[at]!);
	return out.join("\n");
};

/**
 * `theirs` as edits to the text that `mine` made, when both started from the
 * same text. Null when they touch the same lines, or lines next to each
 * other, where only you can say what's right.
 */
export const editsOnTop = (
	theirs: readonly LineEdit[],
	mine: readonly LineEdit[]
): LineEdit[] | null => {
	const out: LineEdit[] = [];
	let i = 0;
	let moved = 0;
	for (const edit of theirs) {
		for (let own = mine[i]; own && own.to < edit.from; own = mine[(i += 1)])
			moved += own.lines.length - (own.to - own.from);
		const next = mine[i];
		if (next && next.from <= edit.to) return null;
		out.push({ from: edit.from + moved, to: edit.to + moved, lines: edit.lines });
	}
	return out;
};
