// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The other keys for copy, cut and paste, and how they're saved. They keep
// formatting while the usual keys work as raw text, as they come, and work
// as raw text once those are set to keep formatting, see forms.ts. A key is
// taken as it's set on every system: the defaults hold Control and Shift on
// a Mac too, where Command and C stays the usual copy.

import type { ClipboardEdit } from "@maxhq/shared/bindings";

import { type Chord, chordFrom, type KeyPress, pressMatches } from "@/keys/chord";

export type { ClipboardEdit };

/** The key for each of the three. */
export type RawKeys = Readonly<Record<ClipboardEdit, Chord>>;

export const RAW_EDITS: readonly ClipboardEdit[] = ["copy", "cut", "paste"];

const controlShift = (code: string): Chord => ({
	code,
	control: true,
	alt: false,
	shift: true,
	meta: false,
});

export const DEFAULT_RAW_KEYS: RawKeys = {
	copy: controlShift("KeyC"),
	cut: controlShift("KeyX"),
	paste: controlShift("KeyV"),
};

/** Which of the three a key press is, if any. */
export const editOf = (press: KeyPress, keys: RawKeys): ClipboardEdit | null =>
	RAW_EDITS.find((edit) => pressMatches(press, keys[edit])) ?? null;

// Bump when the saved shape changes, so old settings read as the defaults.
const VERSION = 1;

/** Saves the keys as text. */
export const writeRawKeys = (keys: RawKeys): string =>
	JSON.stringify({ version: VERSION, ...keys });

/** Reads saved keys, each one that doesn't check out as its default. */
export const readRawKeys = (raw: string | null): RawKeys => {
	if (raw === null) return DEFAULT_RAW_KEYS;
	let saved: unknown;
	try {
		saved = JSON.parse(raw);
	} catch {
		return DEFAULT_RAW_KEYS;
	}
	if (typeof saved !== "object" || saved === null) return DEFAULT_RAW_KEYS;
	const fields = saved as Record<string, unknown>;
	if (fields.version !== VERSION) return DEFAULT_RAW_KEYS;
	return {
		copy: chordFrom(fields.copy) ?? DEFAULT_RAW_KEYS.copy,
		cut: chordFrom(fields.cut) ?? DEFAULT_RAW_KEYS.cut,
		paste: chordFrom(fields.paste) ?? DEFAULT_RAW_KEYS.paste,
	};
};
