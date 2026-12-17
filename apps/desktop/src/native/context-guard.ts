// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Keeps the webview's own context menu, with Reload and Inspect Element,
// out of the app. A right-click on a text field gets the app's edit menu,
// the native spelling menu without a word: Cut, Copy and Paste, then the
// same three as raw text, or with formatting once the usual keys are set
// to raw text. A field the webview checks the spelling of keeps the
// webview's menu, for its guesses. One on selected text gets a native Copy
// and the line that copies the other way, and one a component answered
// already, such as a MaxHQ menu or the composer's spelling menu, is left
// alone. Anywhere else nothing shows. In a development build, holding
// Option on the right-click lets the webview's menu through, for Inspect
// Element.
//
// Its reload keys stay out too: off a Mac, F5 and Control-R would reload
// the page and drop the whole app. A development build keeps them, where
// they reload the frontend.

import { copyEntries, editItems, shownItems } from "@/raw-clipboard/actions";
import { rawSelectionText, rawTargetAt } from "@/raw-clipboard/targets";

import { contextMenu } from "./menu";
import { inApp, onMac } from "./platform";
import { spellingMenu } from "./spelling";

/** Whether a point lands on a range's text. */
export const onText = (range: Range, x: number, y: number): boolean =>
	Array.from(range.getClientRects()).some(
		(line) => x >= line.left && x <= line.right && y >= line.top && y <= line.bottom
	);

/** What you type into that a right-click lands on, if any. */
const editableAt = (target: EventTarget | null): HTMLElement | null =>
	target instanceof Element
		? target.closest<HTMLElement>(
				"input, textarea, select, [contenteditable]:not([contenteditable='false'])"
			)
		: null;

/**
 * Shows the edit menu over a field: Cut, Copy and Paste, which go to the
 * focused field as the system's do, and the items the page carries out on
 * `field`. Returns false where it can't show, as a picker or a field the
 * webview checks the spelling of, whose own menu stays.
 */
const editMenu = (field: HTMLElement, at: { readonly x: number; readonly y: number }): boolean => {
	if (field instanceof HTMLSelectElement || field.spellcheck) return false;
	const target = rawTargetAt(field);
	if (!target) return false;
	const items = editItems(target);
	spellingMenu(null, at, shownItems(items)).then((choice) => {
		if (choice.kind === "page") void items[choice.index]?.run().catch(console.error);
	}, console.error);
	return true;
};

/** The selected text under a point, if the point lands on it. */
const selectedAt = (x: number, y: number): string | null => {
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
	const text = selection.toString();
	if (text.trim() === "") return null;
	for (let i = 0; i < selection.rangeCount; i++) {
		if (onText(selection.getRangeAt(i), x, y)) return text;
	}
	return null;
};

/** Answers a right-click no component answered. */
export const guardContextMenu = (event: MouseEvent, dev: boolean): void => {
	if (event.defaultPrevented) return;
	if (dev && event.altKey) return;
	const at = { x: event.clientX, y: event.clientY };
	const field = editableAt(event.target);
	if (field) {
		if (editMenu(field, at)) event.preventDefault();
		return;
	}
	const text = selectedAt(event.clientX, event.clientY);
	if (
		text !== null &&
		!contextMenu(copyEntries(text, rawSelectionText(window.getSelection())), at)
	)
		return;
	event.preventDefault();
};

/**
 * Starts guarding right-clicks in the window, inside the app only. It
 * listens last, as the event bubbles to the window, so a component's own
 * menu has had its turn. Returns the call that stops it.
 */
export const watchContextMenu = (dev = import.meta.env.DEV): (() => void) => {
	if (!inApp()) return () => {};
	const listener = (event: MouseEvent) => guardContextMenu(event, dev);
	window.addEventListener("contextmenu", listener);
	return () => window.removeEventListener("contextmenu", listener);
};

/** Whether a key reloads the webview's page, as F5 and Control-R do off a Mac. */
export const reloadsPage = (event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey">) =>
	!onMac() && (event.key === "F5" || (event.ctrlKey && !event.metaKey && event.code === "KeyR"));

/**
 * Keeps a reload key from reloading the page. A key something already
 * took, such as Control-R in a terminal's shell, is left alone.
 */
export const guardReloadKey = (event: KeyboardEvent): void => {
	if (!event.defaultPrevented && reloadsPage(event)) event.preventDefault();
};

/**
 * Starts guarding the reload keys in a release build, inside the app only.
 * Returns the call that stops it.
 */
export const watchReloadKeys = (dev = import.meta.env.DEV): (() => void) => {
	if (!inApp() || dev) return () => {};
	window.addEventListener("keydown", guardReloadKey);
	return () => window.removeEventListener("keydown", guardReloadKey);
};
