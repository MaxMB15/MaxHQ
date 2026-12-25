// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The suggested reply, dimmed after the caret with a small Tab key beside
// it. It's drawn over the text and never part of it, so a send, a copy and
// a saved draft don't see it. Taking it types the words, as one undo step.
// The box works out what's left of it from its own text, so it follows
// each key at once, without waiting for the composer to catch up.
// One that just appeared can't be taken yet: a Tab on its way out of the
// box then leaves the box, rather than take words nobody has read.

import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { nextWord, restOf, type Suggestion } from "@maxhq/shared/suggest/fit";

import { markedTextOf } from "./doc";

/** How long a suggestion shows before a key can take it, in milliseconds. */
export const READ_MS = 300;

/** A suggestion, and when it first showed. */
type Kept = Suggestion & { readonly since: number };

const KEY = new PluginKey<Kept | null>("suggestedReply");

/** What's left of the suggestion after the box's one line, with the caret at its end. */
const shown = (state: EditorState): string | null => {
	const kept = KEY.getState(state);
	const { doc, selection } = state;
	const atEnd =
		doc.childCount === 1 && selection.empty && selection.head === doc.content.size - 1;
	return kept && atEnd ? restOf(kept, markedTextOf(doc)) : null;
};

const draw = (text: string) => (view: EditorView) => {
	const { ownerDocument } = view.dom;
	const span = ownerDocument.createElement("span");
	span.className = "composer-suggestion";
	// The composer says it aloud, since a reader can't tell it from your text.
	span.setAttribute("aria-hidden", "true");
	const key = ownerDocument.createElement("kbd");
	key.textContent = "Tab";
	span.append(text, key);
	return span;
};

export const SuggestedReply = Extension.create({
	name: "suggestedReply",
	addProseMirrorPlugins() {
		return [
			new Plugin<Kept | null>({
				key: KEY,
				state: {
					init: () => null,
					apply: (tr, kept) => {
						const next = tr.getMeta(KEY) as Kept | null | undefined;
						return next === undefined ? kept : next;
					},
				},
				props: {
					decorations: (state) => {
						const text = shown(state);
						if (text === null) return null;
						const widget = Decoration.widget(state.selection.head, draw(text), {
							side: 1,
							key: text,
							ignoreSelection: true,
						});
						return DecorationSet.create(state.doc, [widget]);
					},
				},
			}),
		];
	},
});

/** Shows a suggestion, or hides it with null. */
export const setGhost = (view: EditorView, suggestion: Suggestion | null) => {
	const now = KEY.getState(view.state) ?? null;
	if (now?.typed === suggestion?.typed && now?.text === suggestion?.text) return;
	const next: Kept | null = suggestion && { ...suggestion, since: Date.now() };
	view.dispatch(view.state.tr.setMeta(KEY, next).setMeta("addToHistory", false));
};

/** What a key does to the suggestion that shows. */
export type GhostKey = "take" | "word" | "hide";

/** The keys that act on a suggestion, which only count while one shows. */
export const ghostKeyOf = (event: KeyboardEvent): GhostKey | null => {
	if (event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey) return null;
	if (event.key === "ArrowRight") return "word";
	if (event.altKey) return null;
	return event.key === "Tab" ? "take" : event.key === "Escape" ? "hide" : null;
};

/** Types the suggestion that shows, whole or its next word. */
export const takeGhost = (view: EditorView, all: boolean): void => {
	const text = shown(view.state);
	if (text === null) return;
	const words = all ? text : nextWord(text);
	view.dispatch(closeHistory(view.state.tr.insertText(words)).scrollIntoView());
};

/** Whether `key` acts on a suggestion now: one shows, and to take it you had time to read it. */
export const ghostTakes = (view: EditorView, key: GhostKey): boolean => {
	const kept = KEY.getState(view.state);
	if (!kept || shown(view.state) === null) return false;
	return key === "hide" || Date.now() - kept.since >= READ_MS;
};
