// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The dimmed words after a picked slash command, such as `[instructions]`
// after `/review `, which say what the command takes. The placeholder only
// shows in an empty box, so this draws its own: a widget after the text,
// shown only while the box still holds exactly the text it was set for, so
// the first key typed after the command hides it without waiting for the
// composer to catch up.

import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

/** The hint and the one line of text it belongs to. */
type Hint = { readonly text: string; readonly hint: string };

const KEY = new PluginKey<Hint | null>("commandHint");

const shown = (state: EditorState): Hint | null => {
	const hint = KEY.getState(state) ?? null;
	const { doc } = state;
	if (!hint || doc.childCount !== 1 || doc.firstChild?.textContent !== hint.text) return null;
	return hint;
};

export const CommandHint = Extension.create({
	name: "commandHint",
	addProseMirrorPlugins() {
		return [
			new Plugin<Hint | null>({
				key: KEY,
				state: {
					init: () => null,
					apply: (tr, hint) => {
						const next = tr.getMeta(KEY) as Hint | null | undefined;
						return next === undefined ? hint : next;
					},
				},
				props: {
					decorations: (state) => {
						const hint = shown(state);
						if (!hint) return null;
						const end = state.doc.content.size - 1;
						const widget = Decoration.widget(
							end,
							(view) => {
								const span = view.dom.ownerDocument.createElement("span");
								span.className = "composer-command-hint";
								span.setAttribute("aria-hidden", "true");
								span.textContent = hint.hint;
								return span;
							},
							{ side: 1, key: hint.hint, ignoreSelection: true }
						);
						return DecorationSet.create(state.doc, [widget]);
					},
				},
			}),
		];
	},
});

/** Shows `hint` after the box's text while it's still `text`, or hides it with null. */
export const setCommandHint = (view: EditorView, hint: Hint | null) => {
	const now = KEY.getState(view.state) ?? null;
	if (now?.text === hint?.text && now?.hint === hint?.hint) return;
	view.dispatch(view.state.tr.setMeta(KEY, hint).setMeta("addToHistory", false));
};
