// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Copying, cutting and pasting as raw text or with formatting, from the
// keys and the menus. Raw means nothing changes on the way: a copy puts
// plain text on the clipboard and no formatted kind, and a paste types the
// clipboard's plain text as it is, with no links turned into pills, no long
// text into a file, no pictures or files taken in and nothing corrected. A
// clipboard with no plain text pastes nothing.
//
// The usual keys on raw text keep what isn't formatting: a pill or a visual
// copied in MaxHQ stays one in MaxHQ, in a clipboard type no other app
// reads, a screenshot and files go in as they are, and text too long for a
// message as a file. The other key and its menu item type the text alone.
//
// Two things bring it here. The keys set in Settings are heard before
// anything else on the page, the text boxes and the webview's own key
// bindings included, since on a Mac Control and a letter moves the cursor
// in a text field. The usual keys, the Edit menu and the right-click
// menu's Cut, Copy and Paste all reach the page as the webview's copy, cut
// and paste events, on every system, so with the usual keys on raw text
// this takes the event, and a key and its menu item can't disagree.
//
// With the usual keys on raw text the other keys keep formatting. Those ask
// the webview for its own copy, cut or paste, and the event it sends is let
// through to whatever handles it on the page.
//
// Both stay out of a terminal and of the field that records a new key in
// Settings.

import type { PageItem } from "@maxhq/shared/bindings";

import { chordAccelerator } from "@/keys/chord";
import { recordingKey } from "@/keys/recorder";
import { clipboardEdit, readClipboardText, writeClipboardText } from "@/native/clipboard";
import type { MenuEntry } from "@/native/menu";

import { editLabel, type Form, otherForm, usualForm } from "./forms";
import { type ClipboardEdit, editOf, RAW_EDITS } from "./keys";
import { rawKeys, usualForms } from "./prefs";
import { type RawTarget, rawTargetAt } from "./targets";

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

const runRaw = (edit: ClipboardEdit, target: RawTarget): Promise<boolean> => {
	switch (edit) {
		case "copy":
			return copyRaw(target);
		case "cut":
			return cutRaw(target);
		case "paste":
			return pasteRaw(target);
	}
};

// How long the webview has to send the event an edit asked for. It takes a
// few milliseconds, so past this the next event is one of your own.
const ASKED_MS = 2000;

// The edit the webview was asked to do with its formatting.
let asked: { readonly edit: ClipboardEdit; readonly until: number } | null = null;

/** Whether an event is the one asked for, which it then no longer is. */
const takeAsked = (edit: ClipboardEdit): boolean => {
	if (asked?.edit !== edit) return false;
	const { until } = asked;
	asked = null;
	return performance.now() < until;
};

/** Has the webview copy, cut or paste in the focused text, formatting and all. */
const runFormatted = async (edit: ClipboardEdit): Promise<boolean> => {
	asked = { edit, until: performance.now() + ASKED_MS };
	try {
		await clipboardEdit(edit);
	} catch (error) {
		asked = null;
		throw error;
	}
	return true;
};

/** Does one of the three on `target`, in a form. */
const runEdit = async (edit: ClipboardEdit, form: Form, target: RawTarget): Promise<boolean> => {
	if (form === "raw") return runRaw(edit, target);
	return (edit === "copy" || target.editable()) && runFormatted(edit);
};

/** An item for an edit menu, with what picking it does. */
export type EditItem = PageItem & { readonly run: () => Promise<boolean> };

/**
 * The items an edit menu over `target` adds under Cut, Copy and Paste,
 * which do what the usual keys do: the same three as the other keys do
 * them. With Paste on raw text there's one more, since the usual paste
 * still takes a picture or files and Paste as raw text never does.
 */
export const editItems = (target: RawTarget): readonly EditItem[] => {
	const keys = rawKeys();
	const forms = usualForms();
	const selected = target.selected() !== null;
	const editable = target.editable();
	const enabled = { copy: selected, cut: selected && editable, paste: editable };
	const item = (edit: ClipboardEdit, form: Form, shown: string | null): EditItem => ({
		text: editLabel(edit, form),
		keys: shown,
		enabled: enabled[edit],
		run: () => runEdit(edit, form, target),
	});
	return [
		...RAW_EDITS.map((edit) =>
			item(edit, otherForm(edit, forms), chordAccelerator(keys[edit]))
		),
		...(forms.paste === "raw" ? [item("paste", "raw", null)] : []),
	];
};

/** What a native menu shows of the items. */
export const shownItems = (items: readonly EditItem[]): PageItem[] =>
	items.map(({ text, keys, enabled }) => ({ text, keys, enabled }));

/**
 * Copy, which does what the usual key does, and the line under it that does
 * the other one, for a menu over selected text. `text` is what's selected
 * and `raw` its raw text, both read as the menu opened.
 */
export const copyEntries = (text: string, raw: string | null): readonly MenuEntry[] => {
	const form = otherForm("copy", usualForms());
	const copy = (): Promise<unknown> =>
		form === "raw" ? writeClipboardText(raw ?? "") : runFormatted("copy");
	return [
		{ kind: "copy", text: form === "raw" ? text : (raw ?? text) },
		{
			kind: "item",
			text: editLabel("copy", form),
			accelerator: chordAccelerator(rawKeys().copy),
			enabled: form === "formatted" || raw !== null,
			action: () => void copy().catch(console.error),
		},
	];
};

/**
 * The text a paste types with Paste on raw text, or null when it goes in as
 * it always does. That's a clipboard with no plain text, such as a
 * screenshot, and files, which can carry their names as text. Text copied
 * from a page or a sheet can bring a picture of itself along, and has its
 * HTML next to it, which files never do.
 */
const pastedText = (data: DataTransfer): string | null => {
	const text = data.getData("text/plain");
	if (text === "") return null;
	const types = Array.from(data.types);
	const files = data.files.length > 0 || types.includes("Files");
	return files && !types.includes("text/html") ? null : text;
};

/** Does an edit the webview asks the page about as raw text. Returns whether it did. */
const takeEvent = (edit: ClipboardEdit, data: DataTransfer, target: RawTarget): boolean => {
	if (edit !== "copy" && !target.editable()) return false;
	if (edit === "paste" && target.takes?.(data)) return false;
	const text = edit === "paste" ? pastedText(data) : target.selected();
	if (text === null) return false;
	if (edit === "paste") target.insert(text);
	else {
		data.setData("text/plain", text);
		for (const [type, held] of Object.entries(target.carried?.() ?? {}))
			data.setData(type, held);
	}
	if (edit === "cut") target.remove();
	return true;
};

/** Where an event goes: what it came to, or what has focus when that's the page itself. */
const targetOf = (event: Event): RawTarget | null =>
	rawTargetAt(event.target instanceof Element ? event.target : document.activeElement);

/**
 * Listens across the window for the keys set in Settings, and for the
 * webview's copy, cut and paste while the usual keys work as raw text,
 * ahead of everything else on the page. Returns a call that stops.
 */
export const watchRawClipboard = (): (() => void) => {
	const onKey = (event: KeyboardEvent) => {
		if (event.defaultPrevented || event.isComposing) return;
		const edit = editOf(event, rawKeys());
		if (!edit || recordingKey()) return;
		const target = targetOf(event);
		if (!target) return;
		// The key is taken even when there's nothing to do, so it never moves
		// the cursor or reaches another shortcut instead.
		event.preventDefault();
		event.stopPropagation();
		if (event.repeat && edit !== "paste") return;
		void runEdit(edit, otherForm(edit, usualForms()), target).catch(console.error);
	};
	const onEvent = (event: ClipboardEvent) => {
		const edit = event.type as ClipboardEdit;
		// A card's own Copy has filled in its event by now, see visuals/carry.ts.
		if (event.defaultPrevented || !event.clipboardData) return;
		if (takeAsked(edit) || usualForm(edit, usualForms()) === "formatted") return;
		const target = targetOf(event);
		if (!target || !takeEvent(edit, event.clipboardData, target)) return;
		event.preventDefault();
		event.stopPropagation();
	};
	window.addEventListener("keydown", onKey, true);
	// The root element hears them right after the document, where a card's
	// own Copy listens, and before anything drawn in the page.
	const root = document.documentElement;
	for (const edit of RAW_EDITS) root.addEventListener(edit, onEvent, true);
	return () => {
		window.removeEventListener("keydown", onKey, true);
		for (const edit of RAW_EDITS) root.removeEventListener(edit, onEvent, true);
	};
};
