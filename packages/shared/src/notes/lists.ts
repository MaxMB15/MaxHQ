// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A Markdown list item's line in a note's plain text, taken apart, and the
// shape of an edit a key makes to the text. Nothing here knows about an
// editor, so the desktop and the phone can share it.

import type { Replacement } from "./diff";

/** A selection as offsets into the text, `anchor` where it started. */
export type OffsetSelection = { readonly anchor: number; readonly head: number };

/** What a key does: replacements in the old text, in order, and the selection in the new one. */
export type ListEdit = {
	readonly replacements: readonly Replacement[];
	readonly selection: OffsetSelection;
};

/** A list item's line, taken apart. Offsets count from the line's start. */
export type ListLine = {
	/** Block quote markers in front of it, such as "> ", kept as written. */
	readonly quote: string;
	/** Where the indent before the marker ends. */
	readonly indentEnd: number;
	/** The indent before the marker, in columns, a tab reaching the next multiple of 4. */
	readonly indent: number;
	/** The marker and the spaces after it, such as "- " or "12. ". */
	readonly marker: string;
	/** The number of an ordered item, as written. */
	readonly number: string | null;
	/** Whether it's a task, with a box after the marker. */
	readonly task: boolean;
	/** Where the item's own text starts, after the marker and any box. */
	readonly contentStart: number;
	/** How far in a child item goes past this one's indent, so it nests. */
	readonly width: number;
};

const QUOTE = /^(?:[ \t]*>[ \t]?)*/;
const ITEM = /^([ \t]*)(?:[-*+]|(\d{1,9})[.)])([ \t]+)(\[[ xX]\](?:[ \t]+|$))?/;
const RULE = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;

const TAB_STOP = 4;

/** The columns an indent takes. */
const columnsOf = (indent: string): number => {
	let columns = 0;
	for (const char of indent)
		columns = char === "\t" ? columns - (columns % TAB_STOP) + TAB_STOP : columns + 1;
	return columns;
};

/** A line taken apart as a list item, or null when it isn't one. */
export const listLineOf = (line: string): ListLine | null => {
	const quote = QUOTE.exec(line)![0];
	const rest = line.slice(quote.length);
	if (RULE.test(rest)) return null;
	const match = ITEM.exec(rest);
	if (!match) return null;
	const [whole, indent = "", number, spaces = ""] = match;
	const box = match[4];
	const indentEnd = quote.length + indent.length;
	const markerEnd = quote.length + whole.length - (box?.length ?? 0);
	const marker = line.slice(indentEnd, markerEnd);
	// Five spaces or more after the marker start an indented code block,
	// so the item's text is one space in.
	const width = spaces.length > TAB_STOP ? marker.length - spaces.length + 1 : marker.length;
	return {
		quote,
		indentEnd,
		indent: columnsOf(indent),
		marker,
		number: number ?? null,
		task: box !== undefined,
		contentStart: quote.length + whole.length,
		width,
	};
};
