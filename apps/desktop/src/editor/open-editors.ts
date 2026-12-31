// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The text editor of each open pane, by the pane's ID, for what reaches one
// from outside it, such as a shortcut.

import type { CodeEditor } from "./code-host";

const editors = new Map<string, CodeEditor>();

/** Hands over a pane's editor, or takes it back with null. */
export const keepCode = (pane: string, code: CodeEditor | null): void => {
	if (code) editors.set(pane, code);
	else editors.delete(pane);
};

/** The pane's editor, while it's up. */
export const codeOf = (pane: string): CodeEditor | null => editors.get(pane) ?? null;
