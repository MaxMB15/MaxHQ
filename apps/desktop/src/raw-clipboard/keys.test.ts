// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	type Chord,
	chordAccelerator,
	chordHint,
	chordOf,
	type KeyPress,
	pressMatches,
	validChord,
} from "@/keys/chord";

import { DEFAULT_RAW_KEYS, editOf, readRawKeys, writeRawKeys } from "./keys";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

const press = (over: Partial<KeyPress>): KeyPress => ({
	key: "c",
	code: "KeyC",
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	metaKey: false,
	...over,
});

const onSystem = (agent: string) => vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);

afterEach(() => {
	vi.restoreAllMocks();
});

describe("the raw text keys", () => {
	it("are Control and Shift with C, X and V, on every system", () => {
		const control = press({ key: "C", ctrlKey: true, shiftKey: true });
		expect(editOf(control, DEFAULT_RAW_KEYS)).toBe("copy");
		expect(
			editOf(
				press({ key: "X", code: "KeyX", ctrlKey: true, shiftKey: true }),
				DEFAULT_RAW_KEYS
			)
		).toBe("cut");
		expect(
			editOf(
				press({ key: "V", code: "KeyV", ctrlKey: true, shiftKey: true }),
				DEFAULT_RAW_KEYS
			)
		).toBe("paste");
	});

	it("leave the usual copy, cut and paste alone", () => {
		expect(editOf(press({ metaKey: true }), DEFAULT_RAW_KEYS)).toBeNull();
		expect(editOf(press({ ctrlKey: true }), DEFAULT_RAW_KEYS)).toBeNull();
		expect(
			editOf(press({ key: "C", metaKey: true, shiftKey: true }), DEFAULT_RAW_KEYS)
		).toBeNull();
		expect(
			editOf(
				press({ key: "C", ctrlKey: true, shiftKey: true, metaKey: true }),
				DEFAULT_RAW_KEYS
			)
		).toBeNull();
	});

	it("go by the letter a Latin layout types, and by the key's place otherwise", () => {
		const chord = DEFAULT_RAW_KEYS.copy;
		// On Dvorak, C sits where QWERTY has I, and QWERTY's C types J.
		expect(
			pressMatches(press({ key: "C", code: "KeyI", ctrlKey: true, shiftKey: true }), chord)
		).toBe(true);
		expect(
			pressMatches(press({ key: "J", code: "KeyC", ctrlKey: true, shiftKey: true }), chord)
		).toBe(false);
		// A layout that types no Latin letter goes by the place.
		expect(
			pressMatches(press({ key: "С", code: "KeyC", ctrlKey: true, shiftKey: true }), chord)
		).toBe(true);
	});

	it("show as a Mac's menus write them, and spelled out elsewhere", () => {
		onSystem(MAC);
		expect(chordHint(DEFAULT_RAW_KEYS.copy)).toBe("⌃⇧C");
		expect(chordHint({ ...DEFAULT_RAW_KEYS.paste, alt: true, meta: true })).toBe("⌃⌥⇧⌘V");
		onSystem(WINDOWS);
		expect(chordHint(DEFAULT_RAW_KEYS.copy)).toBe("Ctrl+Shift+C");
		expect(chordHint({ ...DEFAULT_RAW_KEYS.copy, meta: true })).toBe("Ctrl+Shift+Win+C");
	});

	it("go to a native menu as an accelerator with the key's code", () => {
		expect(chordAccelerator(DEFAULT_RAW_KEYS.cut)).toBe("Control+Shift+KeyX");
		const slash: Chord = { code: "Slash", control: false, alt: true, shift: false, meta: true };
		expect(chordAccelerator(slash)).toBe("Alt+Super+Slash");
	});

	it("record what a press holds, and wait while only modifiers are down", () => {
		expect(chordOf(press({ key: "Control", code: "ControlLeft", ctrlKey: true }))).toBeNull();
		expect(chordOf(press({ key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }))).toEqual({
			code: "KeyK",
			control: true,
			alt: false,
			shift: true,
			meta: false,
		});
		// Option changes the character a Mac types, so the key's place counts.
		expect(chordOf(press({ key: "ç", code: "KeyC", altKey: true }))?.code).toBe("KeyC");
	});

	it("need Control, Option or Command, with a letter, a digit or a punctuation key", () => {
		const chord = (over: Partial<Chord>): Chord => ({ ...DEFAULT_RAW_KEYS.copy, ...over });
		expect(validChord(chord({}))).toBe(true);
		expect(validChord(chord({ control: false }))).toBe(false);
		expect(validChord(chord({ control: false, alt: true }))).toBe(true);
		expect(validChord(chord({ code: "Digit4" }))).toBe(true);
		expect(validChord(chord({ code: "Comma" }))).toBe(true);
		expect(validChord(chord({ code: "F5" }))).toBe(false);
		expect(validChord(chord({ code: "Enter" }))).toBe(false);
	});

	it("save and read back, each one that doesn't check out as its default", () => {
		const keys = { ...DEFAULT_RAW_KEYS, paste: { ...DEFAULT_RAW_KEYS.paste, code: "KeyB" } };
		expect(readRawKeys(writeRawKeys(keys))).toEqual(keys);
		expect(readRawKeys(null)).toBe(DEFAULT_RAW_KEYS);
		expect(readRawKeys("not json")).toBe(DEFAULT_RAW_KEYS);
		expect(readRawKeys(JSON.stringify({ version: 99, ...keys }))).toBe(DEFAULT_RAW_KEYS);
		const broken = JSON.stringify({
			version: 1,
			copy: { code: "KeyQ", control: false, alt: false, shift: false, meta: false },
			cut: "x",
			paste: keys.paste,
		});
		expect(readRawKeys(broken)).toEqual({ ...DEFAULT_RAW_KEYS, paste: keys.paste });
	});
});
