// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent's lines as they come into a file you have open: they show in its
// tint and fade.

import { useEffect, useRef } from "react";

import type { TakenIn } from "@maxhq/shared/editor/documents";

import type { CodeEditor } from "./code-host";
import { monacoNow } from "./monaco";

/** How long the tint takes to fade, as editor.css has it. */
const FADE_MS = 2_000;

/** The lines a change left, counted from 1: the new ones, or the one where some went. */
export const linesTaken = (
	edits: TakenIn["edits"]
): { readonly first: number; readonly last: number; readonly gone: boolean }[] => {
	let moved = 0;
	return edits.map(({ from, to, lines }) => {
		const first = from + moved + 1;
		moved += lines.length - (to - from);
		return lines.length > 0
			? { first, last: first + lines.length - 1, gone: false }
			: { first, last: first, gone: true };
	});
};

/** Tints what was just taken in, in an editor that shows it. */
export const useTakenIn = (code: CodeEditor | null, taken: TakenIn | null): void => {
	const seen = useRef(0);
	useEffect(() => {
		// What came in while the text was out of sight isn't news anymore.
		if (!taken || taken.count === seen.current) return;
		seen.current = taken.count;
		if (!code) return;
		const { monaco } = monacoNow();
		const marks = code.createDecorationsCollection(
			linesTaken(taken.edits).map(({ first, last, gone }) => ({
				range: new monaco.Range(first, 1, last, 1),
				options: {
					isWholeLine: true,
					className: gone ? "editor-gone-here" : "editor-taken-in",
				},
			}))
		);
		const timer = setTimeout(() => marks.clear(), FADE_MS);
		return () => {
			clearTimeout(timer);
			marks.clear();
		};
	}, [code, taken]);
};
