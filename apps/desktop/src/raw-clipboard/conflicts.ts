// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What else a key would do, for the field that records one to warn about: a
// raw text key, one of the app's shortcuts, the system's edit keys, or on a
// Mac a Control key that moves the cursor or edits in a text field. The raw
// text keys are heard first, and then the keys you gave a shortcut, so the
// other one loses the key.

import { t as translate } from "@maxhq/shared/i18n";

import {
	keyHint,
	SHORTCUTS,
	type Shortcut,
	type ShortcutId,
	terminalFind,
	terminalPalette,
} from "@/layout/shortcuts";
import { type Chord, sameChord } from "@/keys/chord";
import { onMac } from "@/native/platform";
import { shortcutRows } from "@/shortcut-list/rows";

import { otherLabel, usualKey, type UsualForms } from "./forms";
import { type ClipboardEdit, RAW_EDITS, type RawKeys } from "./keys";

/** A key the app or the system already uses, with what it does. */
type Taken = {
	readonly chord: Chord;
	readonly what: string;
	/** The shortcut it is, for one of the app's. */
	readonly id?: ShortcutId;
};

const NONE: Omit<Chord, "code"> = { control: false, alt: false, shift: false, meta: false };

// Command and a key, or Control and the key off a Mac.
const command = (code: string, shift = false): Chord => ({
	...NONE,
	code,
	control: !onMac(),
	meta: onMac(),
	shift,
});

const shortcutChord = (s: Shortcut): Chord =>
	s.chord ?? {
		code: s.code,
		control: !onMac() || !!s.control,
		meta: onMac() && !s.control,
		alt: !!s.alt,
		shift: !!s.shift,
	};

// The keys a Mac text field moves the cursor or edits with, Control and a
// letter: to the line's start or end, back, forward, up and down a line,
// deleting, cutting to the line's end and pasting it back, and the rest.
const MAC_TEXT_KEYS = "ABDEFHKLNOPTVY";

/** The app's shortcuts and the system's keys, each with what it does. */
export const takenKeys = (): readonly Taken[] => {
	const rows = shortcutRows();
	const named = rows.flatMap(({ id, what }): Taken[] =>
		id ? [{ chord: shortcutChord(SHORTCUTS[id]), what, id }] : []
	);
	const inTerminal = [terminalFind(), terminalPalette()].flatMap((s): Taken[] => {
		const row = rows.find((each) => each.keys.includes(keyHint(s)));
		return row ? [{ chord: shortcutChord(s), what: row.what, id: row.id }] : [];
	});
	const app = [...named, ...inTerminal];
	const tabs = Array.from({ length: 9 }, (_, at) => ({
		chord: command(`Digit${at + 1}`),
		what: translate("Show the tab at that place, 9 for the last"),
	}));
	const edits: Taken[] = [
		{ chord: usualKey("copy"), what: translate("Copy") },
		{ chord: usualKey("cut"), what: translate("Cut") },
		{ chord: usualKey("paste"), what: translate("Paste") },
		{ chord: command("KeyA"), what: translate("Select all") },
		{ chord: command("KeyZ"), what: translate("Undo") },
		{ chord: command("KeyZ", true), what: translate("Redo") },
		...(onMac() ? [] : [{ chord: command("KeyY"), what: translate("Redo") }]),
		{ chord: command("KeyU"), what: translate("Attach files") },
	];
	const text: Taken[] = onMac()
		? Array.from(MAC_TEXT_KEYS, (letter) => ({
				chord: { ...NONE, code: `Key${letter}`, control: true },
				what: translate("Moving the cursor or editing in a text field"),
			}))
		: [];
	return [...app, ...tabs, ...edits, ...text];
};

/** What else `edit`'s key does, in words, or nothing when it's free. */
export const conflictsOf = (edit: ClipboardEdit, keys: RawKeys, forms: UsualForms): string[] => {
	const chord = keys[edit];
	const others = RAW_EDITS.filter((other) => other !== edit && sameChord(keys[other], chord)).map(
		(other) => otherLabel(other, forms)
	);
	const taken = takenKeys()
		.filter((each) => sameChord(each.chord, chord))
		.map((each) => each.what);
	return [...new Set([...others, ...taken])];
};

/**
 * What else a key you gave the shortcut `id` does, in words, or nothing
 * while it's free. `raw` and `forms` are the raw text keys as they're set.
 * No `id` is for a key that's none of the app's shortcuts, such as a
 * project command's.
 */
export const shortcutConflicts = (
	id: ShortcutId | null,
	chord: Chord,
	raw: RawKeys,
	forms: UsualForms
): string[] => [
	...new Set([
		...RAW_EDITS.filter((edit) => sameChord(raw[edit], chord)).map((edit) =>
			otherLabel(edit, forms)
		),
		...takenKeys()
			.filter((each) => each.id !== id && sameChord(each.chord, chord))
			.map((each) => each.what),
	]),
];
