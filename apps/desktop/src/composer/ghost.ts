// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The suggested reply, dimmed after the caret with a small Tab key beside
// it. It's drawn over the text and never part of it, so a send, a copy and
// a saved draft don't see it. Taking it types the words, as one undo step.
// It shows only while the box still holds the words it goes on from, so
// the next key hides it without waiting for the composer to catch up.

import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { nextWord } from "@maxhq/shared/suggest/fit";

/** What's left of a suggestion, and the one line of text it goes on from. */
export type Ghost = { readonly after: string; readonly text: string };

const KEY = new PluginKey<Ghost | null>("suggestedReply");

const shown = (state: EditorState): Ghost | null => {
	const ghost = KEY.getState(state) ?? null;
	const { doc, selection } = state;
	const fits =
		doc.childCount === 1 &&
		doc.firstChild?.textContent === ghost?.after &&
		selection.empty &&
		selection.head === doc.content.size - 1;
	return fits ? ghost : null;
};

const draw =
	({ text }: Ghost) =>
	(view: EditorView) => {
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
			new Plugin<Ghost | null>({
				key: KEY,
				state: {
					init: () => null,
					apply: (tr, ghost) => {
						const next = tr.getMeta(KEY) as Ghost | null | undefined;
						return next === undefined ? ghost : next;
					},
				},
				props: {
					decorations: (state) => {
						const ghost = shown(state);
						if (!ghost) return null;
						const widget = Decoration.widget(state.selection.head, draw(ghost), {
							side: 1,
							key: ghost.text,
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
export const setGhost = (view: EditorView, ghost: Ghost | null) => {
	const now = KEY.getState(view.state) ?? null;
	if (now?.after === ghost?.after && now?.text === ghost?.text) return;
	view.dispatch(view.state.tr.setMeta(KEY, ghost).setMeta("addToHistory", false));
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

/** Types the suggestion that shows, whole or its next word. Returns whether one showed. */
export const takeGhost = (view: EditorView, all: boolean): boolean => {
	const ghost = shown(view.state);
	if (!ghost) return false;
	const words = all ? ghost.text : nextWord(ghost.text);
	const rest = ghost.text.slice(words.length);
	const tr = closeHistory(view.state.tr.insertText(words)).scrollIntoView();
	view.dispatch(tr.setMeta(KEY, rest === "" ? null : { after: ghost.after + words, text: rest }));
	return true;
};

/** Whether a suggestion shows. */
export const hasGhost = (view: EditorView): boolean => shown(view.state) !== null;
