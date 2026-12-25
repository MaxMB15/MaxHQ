// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The lines a highlighted diff has drawn. They sit in the diff's shadow
// root, so find and the keys that move by line read them through here, in
// one column or side by side.

import type { DiffSpot } from "@maxhq/shared/changes/comments";

/** A line of a diff in the page. */
export type DrawnLine = {
	readonly spot: DiffSpot;
	readonly element: HTMLElement;
	/** Whether the line was added, removed or neither. */
	readonly change: "added" | "removed" | null;
	/** Its place from the top. Side by side, both halves of a line share one. */
	readonly place: number;
};

// A long diff has thousands of lines and each key press reads them, so what
// was read holds while the diff has the same first and last line in the page.
type Read = { readonly first: Element; readonly last: Element; readonly lines: DrawnLine[] };
const reads = new WeakMap<Element, Read>();

// The lines in one column: the only one, or one side of two.
const linesIn = (column: Element): readonly DrawnLine[] => {
	const elements = column.querySelectorAll<HTMLElement>("[data-line]");
	const first = elements[0];
	const last = elements[elements.length - 1];
	if (!first || !last) return [];
	const held = reads.get(column);
	if (held && held.first === first && held.last === last && held.lines.length === elements.length)
		return held.lines;
	const oldSide = column.hasAttribute("data-deletions");
	const lines = Array.from(elements, (element): DrawnLine => {
		const { line, lineType, lineIndex } = element.dataset;
		const removed = lineType === "change-deletion";
		return {
			spot: { side: removed || oldSide ? "old" : "new", line: Number(line) },
			element,
			change: removed ? "removed" : lineType === "change-addition" ? "added" : null,
			place: Number.parseInt(lineIndex ?? "0", 10),
		};
	});
	reads.set(column, { first, last, lines });
	return lines;
};

/** The lines of the diff in `within`, or none before it has drawn. */
export const drawnLines = (within: Element): readonly DrawnLine[] => {
	const root = within.querySelector("diffs-container")?.shadowRoot;
	const columns = [...(root?.querySelectorAll("[data-code]") ?? [])];
	return columns.length === 1 ? linesIn(columns[0]!) : columns.flatMap(linesIn);
};

/**
 * The lines from the top down, each once: side by side, a line both files
 * have is the new file's.
 */
export const linesInOrder = (within: Element): DrawnLine[] => {
	const lines = new Map<number, DrawnLine>();
	for (const line of drawnLines(within)) {
		if (line.spot.side === "new" || !lines.has(line.place)) lines.set(line.place, line);
	}
	return [...lines.values()].sort((a, b) => a.place - b.place);
};

/** A line's side and number as one value, to look it up by. */
export type DiffLineKey = `${DiffSpot["side"]}:${number}`;

export const lineKey = ({ side, line }: DiffSpot): DiffLineKey => `${side}:${line}`;
