// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_RAW_KEYS, readRawKeys } from "@/raw-clipboard/keys";
import { RAW_KEYS_KEY, rawKeys, rawKeysStore, resetRawKeys } from "@/raw-clipboard/prefs";

import { KeyboardSettings } from "./keyboard-settings";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
	resetRawKeys();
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
			expect(note.textContent).toMatch(
				/^Already used for.*The raw text key takes it first\.$/
			);
		}
		expect(keys.getByRole("button", { name: "Reset to default" })).toHaveProperty(
			"disabled",
			false
		);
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
