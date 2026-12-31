// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PageItem, SpellingChoice } from "@maxhq/shared/bindings";

const menu = vi.hoisted(() => ({ contextMenu: vi.fn(() => true) }));
vi.mock("./menu", () => menu);

const spelling = vi.hoisted(() => ({
	spellingMenu: vi.fn<(word: unknown, at: unknown, page?: PageItem[]) => Promise<SpellingChoice>>(
		async () => ({ kind: "none" })
	),
}));
vi.mock("./spelling", () => spelling);

const clipboard = vi.hoisted(() => ({
	readClipboardText: vi.fn(async (): Promise<string | null> => "pasted"),
	writeClipboardText: vi.fn<(text: string) => Promise<void>>(async () => {}),
	clipboardEdit: vi.fn<(edit: string) => Promise<void>>(async () => {}),
}));
vi.mock("./clipboard", () => clipboard);

import { resetClipboardPrefs, setUsualForms } from "@/raw-clipboard/prefs";

import { guardContextMenu, guardReloadKey, watchReloadKeys } from "./context-guard";

const rightClick = (target: Element, init: MouseEventInit = {}) => {
	const event = new MouseEvent("contextmenu", {
		bubbles: true,
		cancelable: true,
		clientX: 5,
		clientY: 5,
		...init,
	});
	target.dispatchEvent(event);
	return event;
};

describe("the right-click guard", () => {
	const listener = (event: MouseEvent) => guardContextMenu(event, false);

	beforeEach(() => {
		document.body.innerHTML =
			'<p id="text">Some words</p><input id="field" /><div contenteditable="true"><span id="note">x</span></div>';
		window.addEventListener("contextmenu", listener);
		setUsualForms({ copy: "formatted", paste: "formatted" });
	});

	afterEach(() => {
		window.removeEventListener("contextmenu", listener);
		window.getSelection()?.removeAllRanges();
		menu.contextMenu.mockClear();
		spelling.spellingMenu.mockClear();
		clipboard.writeClipboardText.mockClear();
		clipboard.clipboardEdit.mockClear();
		resetClipboardPrefs();
		vi.restoreAllMocks();
	});

	it("keeps the webview's menu off plain parts of the page", () => {
		expect(rightClick(document.getElementById("text")!).defaultPrevented).toBe(true);
		expect(menu.contextMenu).not.toHaveBeenCalled();
	});

	it("gives a text field the edit menu, with the raw text items and their keys", async () => {
		const field = document.getElementById("field") as HTMLInputElement;
		field.value = "one two";
		field.setSelectionRange(0, 3);
		spelling.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 1 });
		expect(rightClick(field).defaultPrevented).toBe(true);
		const [word, at, page] = spelling.spellingMenu.mock.calls[0]!;
		expect(word).toBeNull();
		expect(at).toEqual({ x: 5, y: 5 });
		expect(page).toEqual([
			{ text: "Copy as raw text", keys: "Control+Shift+KeyC", enabled: true },
			{ text: "Cut as raw text", keys: "Control+Shift+KeyX", enabled: true },
			{ text: "Paste as raw text", keys: "Control+Shift+KeyV", enabled: true },
		]);
		await vi.waitFor(() => expect(field.value).toBe(" two"));
		expect(clipboard.writeClipboardText).toHaveBeenCalledWith("one");
	});

	it("dims the items that can't apply, and leaves the system's Cut, Copy and Paste to it", () => {
		const field = document.getElementById("field") as HTMLInputElement;
		field.readOnly = true;
		rightClick(field);
		const page = spelling.spellingMenu.mock.calls[0]![2]!;
		expect(page.map((item) => item.enabled)).toEqual([false, false, false]);
		// An editor that isn't one of the app's can only copy.
		rightClick(document.getElementById("note")!);
		const other = spelling.spellingMenu.mock.calls[1]![2]!;
		expect(other[2]!.enabled).toBe(false);
	});

	it("offers the other way once the usual keys are on raw text, and keeps Paste as raw text", async () => {
		setUsualForms({ copy: "raw", paste: "raw" });
		const field = document.getElementById("field") as HTMLInputElement;
		field.value = "one two";
		field.setSelectionRange(0, 3);
		spelling.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 2 });
		rightClick(field);
		expect(spelling.spellingMenu.mock.calls[0]![2]).toEqual([
			{ text: "Copy with formatting", keys: "Control+Shift+KeyC", enabled: true },
			{ text: "Cut with formatting", keys: "Control+Shift+KeyX", enabled: true },
			{ text: "Paste with formatting", keys: "Control+Shift+KeyV", enabled: true },
			{ text: "Paste as raw text", keys: null, enabled: true },
		]);
		await vi.waitFor(() => expect(clipboard.clipboardEdit).toHaveBeenCalledWith("paste"));
		expect(field.value).toBe("one two");

		spelling.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 3 });
		rightClick(field);
		await vi.waitFor(() => expect(field.value).toBe("pasted two"));
		expect(clipboard.clipboardEdit).toHaveBeenCalledTimes(1);
	});

	it("leaves the webview's menu on a field it checks the spelling of, for its guesses", () => {
		const field = document.getElementById("field") as HTMLInputElement;
		field.spellcheck = true;
		expect(rightClick(field).defaultPrevented).toBe(false);
		expect(spelling.spellingMenu).not.toHaveBeenCalled();
	});

	it("leaves a menu a component showed alone", () => {
		const text = document.getElementById("text")!;
		text.addEventListener("contextmenu", (event) => event.preventDefault(), { once: true });
		rightClick(text);
		expect(menu.contextMenu).not.toHaveBeenCalled();
	});

	it("offers Copy and Copy as raw text on selected text under the click", () => {
		const text = document.getElementById("text")!;
		const range = document.createRange();
		range.selectNodeContents(text);
		window.getSelection()!.addRange(range);
		vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([
			{ left: 0, right: 10, top: 0, bottom: 10 },
		] as unknown as DOMRectList);
		expect(rightClick(text).defaultPrevented).toBe(true);
		expect(menu.contextMenu).toHaveBeenCalledWith(
			[
				{ kind: "copy", text: "Some words" },
				expect.objectContaining({
					kind: "item",
					text: "Copy as raw text",
					accelerator: "Control+Shift+KeyC",
					enabled: true,
				}),
			],
			{ x: 5, y: 5 }
		);
	});

	it("lets the webview's menu through with Option held in a development build", () => {
		const event = new MouseEvent("contextmenu", { cancelable: true, altKey: true });
		guardContextMenu(event, true);
		expect(event.defaultPrevented).toBe(false);
	});
});

describe("the reload keys", () => {
	const press = (init: KeyboardEventInit) => {
		const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
		document.body.dispatchEvent(event);
		return event;
	};

	beforeEach(() => {
		window.addEventListener("keydown", guardReloadKey);
	});

	afterEach(() => {
		window.removeEventListener("keydown", guardReloadKey);
		vi.restoreAllMocks();
	});

	it("keeps F5 and Control-R from reloading the page off a Mac", () => {
		expect(press({ key: "F5", code: "F5" }).defaultPrevented).toBe(true);
		expect(press({ key: "r", code: "KeyR", ctrlKey: true }).defaultPrevented).toBe(true);
		expect(
			press({ key: "R", code: "KeyR", ctrlKey: true, shiftKey: true }).defaultPrevented
		).toBe(true);
		expect(press({ key: "r", code: "KeyR" }).defaultPrevented).toBe(false);
	});

	it("leaves a key something took, and a Mac's keys, alone", () => {
		const took = (event: KeyboardEvent) => event.preventDefault();
		document.body.addEventListener("keydown", took);
		const event = new KeyboardEvent("keydown", { key: "F5", bubbles: true, cancelable: true });
		vi.spyOn(event, "preventDefault");
		document.body.dispatchEvent(event);
		expect(event.preventDefault).toHaveBeenCalledTimes(1);
		document.body.removeEventListener("keydown", took);

		vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
		);
		expect(press({ key: "F5", code: "F5" }).defaultPrevented).toBe(false);
	});

	it("keeps them in a development build and outside the app", () => {
		const add = vi.spyOn(window, "addEventListener");
		watchReloadKeys(true)();
		watchReloadKeys(false)();
		expect(add).not.toHaveBeenCalledWith("keydown", guardReloadKey);
	});
});
