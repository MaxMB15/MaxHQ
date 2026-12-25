// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A key with what you hold, such as Control, Shift and C: how one reads,
// shows, matches a press and is saved. The app's shortcuts and the raw text
// keys share it, as does the field that records a new one. A key holds at
// least one of Control, Option (Alt) and Command (the Windows or Super key
// elsewhere), so it's never one that only types.

import { onMac, onWindows } from "@/native/platform";

/** A key with what it holds, by `KeyboardEvent.code`. */
export type Chord = {
	readonly code: string;
	readonly control: boolean;
	readonly alt: boolean;
	readonly shift: boolean;
	/** Command on a Mac, the Windows or Super key elsewhere. */
	readonly meta: boolean;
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

/** Reads a saved key, or null when it doesn't check out. */
export const chordFrom = (value: unknown): Chord | null => {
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
