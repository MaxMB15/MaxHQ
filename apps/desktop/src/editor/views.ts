// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where you were in each file: the cursor, the scroll and what was folded,
// so a tab comes back as you left it, after a restart too.

import type { FilesAt } from "@maxhq/shared/bindings";

import type { editor } from "./monaco";
import { keyOf } from "./sessions";

const KEY = "maxhq.editor.views";
// The files it remembers, the last ones you were in.
const MOST = 100;

type Views = Record<string, editor.ICodeEditorViewState>;

let held: Views | null = null;

const views = (): Views => {
	if (held) return held;
	try {
		const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
		held = typeof saved === "object" && saved !== null ? (saved as Views) : {};
	} catch {
		held = {};
	}
	return held;
};

const nameOf = (at: FilesAt, path: string) => `${keyOf(at)}\n${path}`;

/** Where you were in a file, or null when it's new. */
export const viewOf = (at: FilesAt, path: string): editor.ICodeEditorViewState | null =>
	views()[nameOf(at, path)] ?? null;

/** Keeps where you are in a file. */
export const keepView = (
	at: FilesAt,
	path: string,
	view: editor.ICodeEditorViewState | null
): void => {
	if (!view) return;
	const all = views();
	const name = nameOf(at, path);
	delete all[name];
	all[name] = view;
	for (const old of Object.keys(all).slice(0, -MOST)) delete all[old];
	try {
		localStorage.setItem(KEY, JSON.stringify(all));
	} catch {
		// It's still here until the app closes.
	}
};
