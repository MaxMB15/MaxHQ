// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Code draws as several texts, a run of lines each, rather than one text for
// the whole block. iOS draws each text into one picture of its whole size,
// and a picture too large comes out blank while the text keeps its place: a
// long code block showed as a tall, empty card. A block's width is its
// widest line, as it scrolls sideways, so a few hundred lines with one very
// long line are as large as thousands of short ones. Each run is kept small
// both ways: a number of lines, and lines times the widest one's characters.
//
// A run never ends on an empty line: a text that ends in a line break may not
// count the empty line after it, which would close up the gap between runs.
// Empty lines stay inside a run, as they were inside the one text.

import type { Lines } from "@maxhq/shared/agent-view/highlight";

/** The most lines one text holds. */
export const CHUNK_LINES = 100;

/**
 * The most lines times characters one text holds: 100 lines of 80. At the
 * code's size that's a picture of about 36 MB on a 3x screen, where one
 * many times that size came out blank.
 */
export const CHUNK_CELLS = 8000;

/**
 * `lines` in runs, each drawn as one text. `widthOf` gives a line's length in
 * characters, 0 for an empty line.
 */
export const codeChunks = <T>(lines: readonly T[], widthOf: (line: T) => number): T[][] => {
	const chunks: T[][] = [];
	let chunk: T[] = [];
	let widest = 0;
	let lastWidth = 0;
	for (const line of lines) {
		const width = widthOf(line);
		const full =
			chunk.length >= CHUNK_LINES ||
			(chunk.length + 1) * Math.max(widest, width) > CHUNK_CELLS;
		if (chunk.length > 0 && lastWidth > 0 && full) {
			chunks.push(chunk);
			chunk = [];
			widest = 0;
		}
		chunk.push(line);
		widest = Math.max(widest, width);
		lastWidth = width;
	}
	if (chunk.length > 0) chunks.push(chunk);
	return chunks;
};

/** Plain code in runs of lines, each the text of one run. */
export const plainChunks = (code: string): string[] =>
	codeChunks(code.split("\n"), (line) => line.length).map((chunk) => chunk.join("\n"));

/** Colored code in runs of lines. */
export const coloredChunks = (lines: Lines): Lines[] =>
	codeChunks(lines, (line) => line.reduce((sum, token) => sum + token.content.length, 0));
