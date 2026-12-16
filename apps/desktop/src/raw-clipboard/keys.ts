// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The keys that copy, cut and paste as raw text, and how they read, show
// and match. Set the usual keys to raw text and these keep formatting
// instead, see forms.ts. A key is taken as it's set on every system: the defaults hold
// Control and Shift on a Mac too, where Command and C stays the usual
// copy. A key holds at least one of Control, Option (Alt) and Command (the
// Windows or Super key elsewhere), with a letter, a digit or a punctuation
// key, so it's never one that only types.

import type { ClipboardEdit } from "@maxhq/shared/bindings";

import { onMac, onWindows } from "@/native/platform";

export type { ClipboardEdit };

/** A key with what it holds, by `KeyboardEvent.code`. */
export type Chord = {
	readonly code: string;
	readonly control: boolean;
	readonly alt: boolean;
	readonly shift: boolean;
	/** Command on a Mac, the Windows or Super key elsewhere. */
	readonly meta: boolean;
};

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

const PUNCTUATION: Readonly<Record<string, string>> = {
	Backquote: "`",
	Backslash: "\\",
	BracketLeft: "[",
	BracketRight: "]",
	Comma: ",",
	Equal: "=",
	Minus: "-",
	Period: ".",
	Quote: "'",
	Semicolon: ";",
	Slash: "/",
};

/** What a key shows as, such as C for `KeyC`, or null for a key a shortcut can't use. */
export const keyLabel = (code: string): string | null =>
	/^Key([A-Z])$/.exec(code)?.[1] ?? /^Digit([0-9])$/.exec(code)?.[1] ?? PUNCTUATION[code] ?? null;

/** Whether a key can be a shortcut: one it can use, held with Control, Option or Command. */
export const validChord = (chord: Chord): boolean =>
	keyLabel(chord.code) !== null && (chord.control || chord.alt || chord.meta);

export const sameChord = (a: Chord, b: Chord): boolean =>
	a.code === b.code &&
	a.control === b.control &&
	a.alt === b.alt &&
	a.shift === b.shift &&
	a.meta === b.meta;

/** How a hint writes a key: ⌃⇧C on a Mac, in the order its menus use, and Ctrl+Shift+C elsewhere. */
export const chordHint = (chord: Chord): string => {
	const key = keyLabel(chord.code) ?? chord.code;
	if (onMac())
		return `${chord.control ? "⌃" : ""}${chord.alt ? "⌥" : ""}${chord.shift ? "⇧" : ""}${chord.meta ? "⌘" : ""}${key}`;
	return [
		chord.control && "Ctrl",
		chord.alt && "Alt",
		chord.shift && "Shift",
		chord.meta && (onWindows() ? "Win" : "Super"),
		key,
	]
		.filter(Boolean)
		.join("+");
};

/** A key as a native menu's accelerator, such as `Control+Shift+KeyC`. */
export const chordAccelerator = (chord: Chord): string =>
	[
		chord.control && "Control",
		chord.alt && "Alt",
		chord.shift && "Shift",
		chord.meta && "Super",
		chord.code,
	]
		.filter(Boolean)
		.join("+");

/** What a key press holds, as matching reads it. */
export type KeyPress = Pick<
	KeyboardEvent,
	"key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

// A letter goes by the letter it types, so the key marked C counts on any
// Latin layout, as the app's other shortcuts do. A layout that types no
// Latin letter goes by where the key sits, and so do the other keys.
const typedLetter = (press: KeyPress): string | null => {
	const typed = press.key.toLowerCase();
	return /^[a-z]$/.test(typed) ? typed : null;
};

/** Whether a key press is `chord`, holding nothing more. */
export const pressMatches = (press: KeyPress, chord: Chord): boolean => {
	if (
		press.ctrlKey !== chord.control ||
		press.altKey !== chord.alt ||
		press.shiftKey !== chord.shift ||
		press.metaKey !== chord.meta
	)
		return false;
	const letter = typedLetter(press);
	if (chord.code.startsWith("Key") && letter !== null)
		return letter === chord.code.slice(3).toLowerCase();
	return press.code === chord.code;
};

/** Which of the three a key press is, if any. */
export const editOf = (press: KeyPress, keys: RawKeys): ClipboardEdit | null =>
	RAW_EDITS.find((edit) => pressMatches(press, keys[edit])) ?? null;

const MODIFIERS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);

/** The key a press makes, for a recorder, or null while only modifiers are down. */
export const chordOf = (press: KeyPress): Chord | null => {
	if (MODIFIERS.has(press.key)) return null;
	const letter = typedLetter(press);
	return {
		code: letter !== null ? `Key${letter.toUpperCase()}` : press.code,
		control: press.ctrlKey,
		alt: press.altKey,
		shift: press.shiftKey,
		meta: press.metaKey,
	};
};

// Bump when the saved shape changes, so old settings read as the defaults.
const VERSION = 1;

/** Saves the keys as text. */
export const writeRawKeys = (keys: RawKeys): string =>
	JSON.stringify({ version: VERSION, ...keys });

const chordFrom = (value: unknown): Chord | null => {
	if (typeof value !== "object" || value === null) return null;
	const { code, control, alt, shift, meta } = value as Record<string, unknown>;
	if (
		typeof code !== "string" ||
		typeof control !== "boolean" ||
		typeof alt !== "boolean" ||
		typeof shift !== "boolean" ||
		typeof meta !== "boolean"
	)
		return null;
	const chord = { code, control, alt, shift, meta };
	return validChord(chord) ? chord : null;
};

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
