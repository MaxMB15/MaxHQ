// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Copying, cutting and pasting as raw text, from the keys and the menus.
// Raw means nothing changes on the way: a copy puts plain text on the
// clipboard and no formatted kind, and a paste types the clipboard's plain
// text as it is, with no links turned into pills, no long text into a
// file, no pictures or files taken in and nothing corrected. A clipboard
// with no plain text pastes nothing.
//
// The keys are heard before anything else on the page, the text boxes and
// the webview's own key bindings included, since on a Mac Control and a
// letter moves the cursor in a text field. They stay out of a terminal and
// of the field that records a new key in Settings.

import type { RawMenu } from "@maxhq/shared/bindings";
import { t as translate } from "@maxhq/shared/i18n";

import { readClipboardText, writeClipboardText } from "@/native/clipboard";
import type { MenuEntry } from "@/native/menu";

import { chordAccelerator, editOf, type RawEdit } from "./keys";
import { rawKeys } from "./prefs";
import { type RawTarget, rawTargetAt } from "./targets";

/**
 * What marks a button that records a key in Settings. While one's value is
 * `recording`, every key press is its own.
 */
export const KEY_RECORDER = "data-key-recorder";

const recording = (): boolean => document.querySelector(`[${KEY_RECORDER}="recording"]`) !== null;

/** Copies the target's selection as raw text. Resolves with whether there was any. */
export const copyRaw = async (target: RawTarget): Promise<boolean> => {
	const text = target.selected();
	if (text === null) return false;
	await writeClipboardText(text);
	return true;
};

/** Copies the target's selection as raw text and takes it out, where you can type. */
export const cutRaw = async (target: RawTarget): Promise<boolean> => {
	if (!target.editable()) return false;
	const text = target.selected();
	if (text === null) return false;
	// The text goes only once the clipboard has it.
	await writeClipboardText(text);
	target.remove();
	return true;
};

/** Types the clipboard's plain text at the target's caret, where you can type. */
export const pasteRaw = async (target: RawTarget): Promise<boolean> => {
	if (!target.editable()) return false;
	const text = await readClipboardText();
	if (text === null || text === "" || !target.editable()) return false;
	target.insert(text);
	return true;
};

/** Does one of the three on `target`. */
export const runRaw = (edit: RawEdit, target: RawTarget): Promise<boolean> => {
	switch (edit) {
		case "copy":
			return copyRaw(target);
		case "cut":
			return cutRaw(target);
		case "paste":
			return pasteRaw(target);
	}
};

/** Each item's words. */
export const rawLabel = (edit: RawEdit): string => {
	switch (edit) {
		case "copy":
			return translate("Copy as raw text");
		case "cut":
			return translate("Cut as raw text");
		case "paste":
			return translate("Paste as raw text");
	}
};

/** The raw items for an edit menu over `target`, as the native spelling menu shows them. */
export const rawMenuOf = (target: RawTarget): RawMenu => {
	const keys = rawKeys();
	const selected = target.selected() !== null;
	const editable = target.editable();
	const item = (edit: RawEdit, enabled: boolean) => ({
		text: rawLabel(edit),
		keys: chordAccelerator(keys[edit]),
		enabled,
	});
	return {
		copy: item("copy", selected),
		cut: item("cut", selected && editable),
		paste: item("paste", editable),
	};
};

/**
 * The Copy as raw text line for a menu over selected text, which copies
 * `text`, the raw text read as the menu opened.
 */
export const rawCopyEntry = (text: string | null): MenuEntry => ({
	kind: "item",
	text: rawLabel("copy"),
	accelerator: chordAccelerator(rawKeys().copy),
	enabled: text !== null,
	action: () => {
		if (text !== null) void writeClipboardText(text).catch(console.error);
	},
});

/**
 * Listens for the raw text keys across the window, ahead of everything
 * else on the page. Returns a call that stops.
 */
export const watchRawClipboard = (): (() => void) => {
	const onKey = (event: KeyboardEvent) => {
		if (event.defaultPrevented || event.isComposing) return;
		const edit = editOf(event, rawKeys());
		if (!edit || recording()) return;
		// A key goes to what has focus, or to the page when nothing has.
		const focus = event.target instanceof Element ? event.target : document.activeElement;
		const target = rawTargetAt(focus);
		if (!target) return;
		// The key is taken even when there's nothing to do, so it never moves
		// the cursor or reaches another shortcut instead.
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat && edit !== "paste") return;
		void runRaw(edit, target).catch(console.error);
	};
	window.addEventListener("keydown", onKey, true);
	return () => window.removeEventListener("keydown", onKey, true);
};
