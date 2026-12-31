// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_FORMS, readForms, writeForms } from "@/raw-clipboard/forms";
import { DEFAULT_RAW_KEYS, readRawKeys } from "@/raw-clipboard/keys";
import {
	FORMS_KEY,
	RAW_KEYS_KEY,
	rawKeys,
	rawKeysStore,
	resetClipboardPrefs,
	setUsualForms,
	usualForms,
	watchClipboardPrefs,
} from "@/raw-clipboard/prefs";

import { KeyboardSettings } from "./keyboard-settings";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
	resetClipboardPrefs();
	setUsualForms({ copy: "formatted", paste: "formatted" });
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

const card = () => {
	render(<KeyboardSettings />);
	return within(screen.getByRole("region", { name: "Keyboard" }));
};

const keyButton = (card: ReturnType<typeof within>, what: string) =>
	card.getByRole("button", { name: new RegExp(`^Change the key for ${what}`) });

/** Presses keys while the recorder listens, as the window hears them. */
const press = (init: KeyboardEventInit) =>
	act(() => {
		window.dispatchEvent(
			new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })
		);
	});

describe("the Keyboard card", () => {
	it("shows the three raw text keys, Control and Shift on a Mac too", () => {
		const keys = card();
		expect(keyButton(keys, "Copy as raw text").textContent).toBe("⌃⇧C");
		expect(keyButton(keys, "Cut as raw text").textContent).toBe("⌃⇧X");
		expect(keyButton(keys, "Paste as raw text").textContent).toBe("⌃⇧V");
	});

	it("comes with the usual keys on raw text, and the others with formatting", () => {
		resetClipboardPrefs();
		const keys = card();
		expect(usualForms()).toEqual({ copy: "raw", paste: "raw" });
		expect(keyButton(keys, "Copy with formatting").textContent).toBe("⌃⇧C");
		expect(keys.getByRole("button", { name: "Reset to default" })).toHaveProperty(
			"disabled",
			true
		);
	});

	it("records a new key, saves it, and puts all three back on Reset to default", () => {
		const keys = card();
		const paste = keyButton(keys, "Paste as raw text");
		fireEvent.click(paste);
		expect(paste.textContent).toBe("Press the new keys…");
		expect(keys.getByText("Esc keeps the old one.")).toBeTruthy();

		// Modifiers alone wait for the key.
		press({ key: "Control", code: "ControlLeft", ctrlKey: true });
		expect(paste.textContent).toBe("Press the new keys…");
		press({ key: "B", code: "KeyB", ctrlKey: true, altKey: true });
		expect(paste.textContent).toBe("⌃⌥B");
		expect(rawKeys().paste).toEqual({
			code: "KeyB",
			control: true,
			alt: true,
			shift: false,
			meta: false,
		});
		expect(readRawKeys(localStorage.getItem(RAW_KEYS_KEY)).paste.code).toBe("KeyB");

		fireEvent.click(keys.getByRole("button", { name: "Reset to default" }));
		expect(rawKeys()).toEqual(DEFAULT_RAW_KEYS);
		expect(localStorage.getItem(RAW_KEYS_KEY)).toBeNull();
	});

	it("keeps the old key on Esc, and asks again for a key that only types", () => {
		const keys = card();
		const copy = keyButton(keys, "Copy as raw text");
		fireEvent.click(copy);
		press({ key: "q", code: "KeyQ", shiftKey: true });
		expect(
			keys.getByText(
				"Hold Control, Option or Command with a letter, a digit or a punctuation key."
			)
		).toBeTruthy();
		press({ key: "Escape", code: "Escape" });
		expect(copy.textContent).toBe("⌃⇧C");
		expect(rawKeys()).toEqual(DEFAULT_RAW_KEYS);
	});

	it("takes every key while it records, ahead of the page", () => {
		const keys = card();
		fireEvent.click(keyButton(keys, "Cut as raw text"));
		const page = vi.fn();
		window.addEventListener("keydown", page);
		press({ key: "Escape", code: "Escape" });
		window.removeEventListener("keydown", page);
		expect(page).not.toHaveBeenCalled();
	});

	/** What each row's warning names, by the row. */
	const warnings = (keys: ReturnType<typeof card>) =>
		Object.fromEntries(
			keys
				.queryAllByRole("note")
				.map((note) => [
					note.closest("div")!.parentElement!.querySelector("span")!.textContent,
					Array.from(note.querySelectorAll("span"), (tag) => tag.textContent),
				])
		);

	it("says what else a key does, each use as a tag", () => {
		rawKeysStore().setState({
			copy: { code: "KeyZ", control: false, alt: false, shift: false, meta: true },
			paste: { ...DEFAULT_RAW_KEYS.cut },
		});
		const keys = card();
		expect(warnings(keys)).toEqual({
			"Copy as raw text": ["Undo the last change, while its notice shows", "Undo"],
			"Cut as raw text": ["Paste as raw text"],
			"Paste as raw text": ["Cut as raw text"],
		});
		for (const note of keys.getAllByRole("note")) {
			expect(note.textContent).toMatch(/^Already used for.*This key takes it first\.$/);
		}
		expect(keys.getByRole("button", { name: "Reset to default" })).toHaveProperty(
			"disabled",
			false
		);
	});

	/** What each key's row is named and the button of it says. */
	const named = (keys: ReturnType<typeof card>) =>
		keys
			.getAllByRole("button", { name: /^Change the key for/ })
			.map((button) => button.getAttribute("aria-label"));

	const pick = (keys: ReturnType<typeof card>, row: string, form: string) =>
		fireEvent.click(
			within(keys.getByRole("group", { name: row })).getByRole("button", { name: form })
		);

	it("swaps a pair on Raw text, so each row says what its key does now", () => {
		const keys = card();
		expect(
			keys.getByText("Whether ⌘C and ⌘X keep formatting. The keys below do the opposite.")
		).toBeTruthy();
		const paste = within(keys.getByRole("group", { name: "Paste" }));
		expect(paste.getByRole("button", { name: "Formatted" })).toHaveAttribute(
			"aria-pressed",
			"true"
		);

		pick(keys, "Paste", "Raw text");
		expect(usualForms()).toEqual({ copy: "formatted", paste: "raw" });
		expect(named(keys)).toEqual([
			"Change the key for Copy as raw text, now ⌃⇧C",
			"Change the key for Cut as raw text, now ⌃⇧X",
			"Change the key for Paste with formatting, now ⌃⇧V",
		]);
		pick(keys, "Copy and cut", "Raw text");
		expect(named(keys)).toEqual([
			"Change the key for Copy with formatting, now ⌃⇧C",
			"Change the key for Cut with formatting, now ⌃⇧X",
			"Change the key for Paste with formatting, now ⌃⇧V",
		]);
		expect(readForms(localStorage.getItem(FORMS_KEY))).toEqual({ copy: "raw", paste: "raw" });
	});

	it("puts the pairs back on Reset to default, with no key changed", () => {
		const keys = card();
		const reset = keys.getByRole("button", { name: "Reset to default" });
		expect(reset).toHaveProperty("disabled", false);
		fireEvent.click(reset);
		expect(usualForms()).toEqual(DEFAULT_FORMS);
		expect(localStorage.getItem(FORMS_KEY)).toBeNull();
		expect(reset).toHaveProperty("disabled", true);
	});

	it("takes up what another window picks, and reads a broken save as the default", () => {
		const stop = watchClipboardPrefs();
		const save = (newValue: string | null) =>
			act(() => {
				window.dispatchEvent(new StorageEvent("storage", { key: FORMS_KEY, newValue }));
			});
		save(writeForms({ copy: "raw", paste: "formatted" }));
		expect(usualForms()).toEqual({ copy: "raw", paste: "formatted" });
		save('{"version":1,"copy":"loud","paste":"formatted"}');
		expect(usualForms()).toEqual({ copy: "raw", paste: "formatted" });
		save("not json");
		expect(usualForms()).toEqual(DEFAULT_FORMS);
		stop();
	});

	it("warns of a Control key a Mac's text fields use", () => {
		rawKeysStore().setState({
			copy: { code: "KeyE", control: true, alt: false, shift: false, meta: false },
		});
		expect(warnings(card())).toEqual({
			"Copy as raw text": ["Moving the cursor or editing in a text field"],
		});
	});
});
