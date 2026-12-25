// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Dictating in a rich editor. While you speak, the words show at the caret
// as a widget, which isn't in the text: nothing saves, sends or undoes
// them, and they go where the caret goes. The final text goes in at the
// caret as one step to undo.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";
import { landing } from "@maxhq/shared/speech/landing";
import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import "./live-words.css";

const KEY = new PluginKey<string>("liveWords");

/** What a pill counts as in the text around the caret. */
const PILL = "\u{fffc}";

/** The text before and after the selection, in its own paragraph. */
const aroundSelection = ({ selection }: EditorState): readonly [string, string] => {
	const { $from, $to } = selection;
	return [
		$from.parent.textBetween(0, $from.parentOffset, undefined, PILL),
		$to.parent.textBetween($to.parentOffset, $to.parent.content.size, undefined, PILL),
	];
};

/** Draws the words that aren't final yet at the caret. */
export const LiveWords = Extension.create({
	name: "liveWords",
	addProseMirrorPlugins() {
		return [
			new Plugin<string>({
				key: KEY,
				state: {
					init: () => "",
					apply: (tr, words) => (tr.getMeta(KEY) as string | undefined) ?? words,
				},
				props: {
					attributes: (state) =>
						KEY.getState(state)
							? { class: "dictating" }
							: ({} as Record<string, string>),
					decorations: (state) => {
						const words = KEY.getState(state) ?? "";
						if (words === "") return null;
						const shown = landing(...aroundSelection(state), words);
						const widget = Decoration.widget(
							state.selection.to,
							(view) => {
								const span = view.dom.ownerDocument.createElement("span");
								span.className = "live-words";
								// The button says that it listens. A screen reader
								// hears the text once it's there, not each guess.
								span.setAttribute("aria-hidden", "true");
								span.textContent = shown;
								return span;
							},
							// Before the caret, which so stays after the words.
							{ side: -1, key: shown, ignoreSelection: true }
						);
						return DecorationSet.create(state.doc, [widget]);
					},
				},
			}),
		];
	},
});

/** Shows `words` at the caret, or none for an empty text. */
export const showLiveWords = (view: EditorView, words: string) => {
	if (view.isDestroyed || (KEY.getState(view.state) ?? "") === words) return;
	view.dispatch(view.state.tr.setMeta(KEY, words).setMeta("addToHistory", false));
};

/** The editor as a box to dictate in. */
export const editorTarget = (
	view: () => EditorView | null,
	{ names, send }: Pick<DictationTarget, "names" | "send">
): DictationTarget => ({
	around: () => {
		const now = view();
		return now ? aroundSelection(now.state) : ["", ""];
	},
	names,
	land: (text, focus) => {
		const now = view();
		if (!now || now.isDestroyed) return;
		const { state } = now;
		now.dispatch(closeHistory(state.tr.insertText(text).setMeta(KEY, "")).scrollIntoView());
		if (focus) now.focus();
	},
	...(send && { send }),
});
