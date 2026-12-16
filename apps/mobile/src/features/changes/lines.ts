// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A changed file's patch as the phone draws it, and how a line on screen
// and a comment find each other: which line a finger is on, where that line
// sits in the diff, and which lines have a comment.

import type { DiffSpot, LineComment } from "@maxhq/shared/changes/comments";
import { patchChunks, type PatchLine, patchLines } from "@maxhq/shared/timeline/diff";

import { shownLine, widestLine } from "../viewer/file";

/** Which of `count` lines of the same height is at `y` in a block `height` tall. */
export const lineAt = (y: number, height: number, count: number): number =>
	height > 0 ? Math.min(count - 1, Math.max(0, Math.floor((y / height) * count))) : 0;

/** A patch ready to draw: its chunks, and the columns its widest line takes with its sign. */
export type DrawnPatch = {
	readonly lines: readonly PatchLine[];
	readonly chunks: readonly (readonly PatchLine[])[];
	readonly columns: number;
};

/** A patch's lines as the phone draws them, with tabs as spaces and very long lines cut. */
export const drawnPatch = (patch: string): DrawnPatch => {
	const lines = patchLines(patch).map((line) => {
		const text = shownLine(line.text);
		return text === line.text ? line : { ...line, text };
	});
	return {
		lines,
		chunks: patchChunks(lines),
		columns: widestLine(lines.map((line) => line.text)) + 1,
	};
};

/** Where a line sits in the diff, or null for one with no number, such as a hunk's header. */
export const spotOf = (line: PatchLine): DiffSpot | null =>
	line.number === null
		? null
		: { side: line.type === "remove" ? "old" : "new", line: line.number };

const keyOf = ({ side, line }: DiffSpot): string => `${side}:${line}`;

/** The comment on each line that has one, the last one written where there are several. */
export const commentsByLine = (
	lines: readonly PatchLine[],
	comments: readonly LineComment[]
): ReadonlyMap<PatchLine, LineComment> => {
	const found = new Map<PatchLine, LineComment>();
	if (comments.length === 0) return found;
	const places = new Map(
		lines.flatMap((line, at) => {
			const spot = spotOf(line);
			return spot ? [[keyOf(spot), at] as const] : [];
		})
	);
	for (const comment of comments) {
		const start = places.get(keyOf(comment.range.start));
		const end = places.get(keyOf(comment.range.end));
		if (start === undefined || end === undefined) continue;
		for (const line of lines.slice(start, end + 1)) found.set(line, comment);
	}
	return found;
};
