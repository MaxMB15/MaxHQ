// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What copying, cutting and pasting as raw text work on. A text field works
// on its own selection, and a text box such as the composer or a note on
// the one it registers here. Anywhere else, the page's selection copies:
// rendered Markdown as written where it maps, see markdown.ts, and the
// selection's text otherwise. A terminal keeps its keys and menus.

import { inTerminal } from "@/agent-view/find/registry";

import { markdownAround, rawMarkdown } from "./markdown";

/** Where raw copy, cut and paste go. */
export type RawTarget = {
	/** The selection as raw text, or null when nothing is selected. */
	readonly selected: () => string | null;
	/** Whether text can be typed here now. */
	readonly editable: () => boolean;
	/** Takes the selection out. Only where editable. */
	readonly remove: () => void;
	/** Types `text` in place of the selection, exactly as it is. Only where editable. */
	readonly insert: (text: string) => void;
};

const boxes = new WeakMap<Element, RawTarget>();

/** Says what raw copy, cut and paste do in a text box, such as a TipTap editor's element. Returns the undo. */
export const registerRawTarget = (element: Element, target: RawTarget): (() => void) => {
	boxes.set(element, target);
	return () => {
		if (boxes.get(element) === target) boxes.delete(element);
	};
};

/** The registered text box `node` is in, if any. */
export const rawBoxAround = (node: Node | null): RawTarget | null => {
	for (
		let at: Node | null = node;
		at;
		at = at.parentNode instanceof Element ? at.parentNode : null
	) {
		const box = at instanceof Element ? boxes.get(at) : undefined;
		if (box) return box;
	}
	return null;
};

// The input types that hold text you can select.
const TEXT_INPUTS = new Set(["text", "search", "url", "tel", "email", "password"]);

/** Whether an element is a text field with its own selection. */
export const isTextField = (
	element: Element | null
): element is HTMLInputElement | HTMLTextAreaElement =>
	element instanceof HTMLTextAreaElement ||
	(element instanceof HTMLInputElement && TEXT_INPUTS.has(element.type));

// Types into a field the way typing does, so undo and the page's own
// handlers see it. A webview without the edit command sets the text
// directly and says so with an input event.
const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
	field.focus();
	const command = text === "" ? "delete" : "insertText";
	if (typeof document.execCommand === "function" && document.execCommand(command, false, text))
		return;
	const start = field.selectionStart ?? field.value.length;
	const end = field.selectionEnd ?? start;
	field.setRangeText(text, start, end, "end");
	field.dispatchEvent(new Event("input", { bubbles: true }));
};

/** A text field as a target. A password field gives nothing to copy, as the system's copy doesn't. */
export const fieldTarget = (field: HTMLInputElement | HTMLTextAreaElement): RawTarget => ({
	selected: () => {
		if (field instanceof HTMLInputElement && field.type === "password") return null;
		const { selectionStart: start, selectionEnd: end } = field;
		return start === null || end === null || start === end
			? null
			: field.value.slice(start, end);
	},
	editable: () => !field.readOnly && !field.disabled,
	remove: () => typeInto(field, ""),
	insert: (text) => typeInto(field, text),
});

const mappedMarkdown = (range: Range): string | null => {
	const markdown = markdownAround(range.commonAncestorContainer);
	return markdown ? rawMarkdown(markdown.root, markdown.source, range) : null;
};

/**
 * A selection's text as a raw copy takes it, or null when nothing is
 * selected. A selection in a diff is in its shadow root, and the page sees
 * that one as collapsed, but with its text.
 */
export const rawSelectionText = (selection: Selection | null): string | null => {
	if (!selection || selection.rangeCount === 0) return null;
	const mapped = selection.isCollapsed ? null : mappedMarkdown(selection.getRangeAt(0));
	const text = mapped ?? selection.toString();
	return text === "" ? null : text;
};

/** The page's selection, which copies and nothing more. */
export const selectionTarget = (doc: Document = document): RawTarget => ({
	selected: () => rawSelectionText(doc.getSelection()),
	editable: () => false,
	remove: () => {},
	insert: () => {},
});

/**
 * Where raw copy, cut and paste go from `at`, such as the focused element:
 * its text field or text box, or else the page's selection. Null in a
 * terminal, which keeps its own keys.
 */
export const rawTargetAt = (at: Element | null): RawTarget | null => {
	if (at && inTerminal(at)) return null;
	// The code editor types into a field of its own that holds only a part
	// of what's selected.
	if (at?.classList.contains("inputarea")) {
		const box = rawBoxAround(at);
		if (box) return box;
	}
	if (isTextField(at)) return fieldTarget(at);
	return rawBoxAround(at) ?? selectionTarget(at?.ownerDocument ?? document);
};
