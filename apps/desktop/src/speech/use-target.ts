// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A rich editor as a box to dictate in: one object for as long as the
// editor is there, which reads what it needs when a recording starts or
// ends, and the live words drawn in the editor while one is on.

import type { DictationTarget } from "@maxhq/shared/speech/dictation";
import { wordsSoFar } from "@maxhq/shared/speech/session";
import type { EditorView } from "@tiptap/pm/view";
import { useEffect, useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useStore } from "zustand";

import { useServices } from "@/app/services";

import { editorTarget, showLiveWords } from "./live-words";
import { speechOf } from "./store";

/** The editor `view` gives, as a box to dictate in. */
export const useEditorTarget = (
	view: () => EditorView | null,
	{
		names = () => [],
		send,
	}: {
		/** Names from what the box is about. */
		names?: () => readonly string[];
		/** Sends what the box holds. It's there from the start or never. */
		send?: () => void;
	} = {}
): DictationTarget => {
	const { dictation } = speechOf(useServices());
	const [{ target, follow }] = useState(() => {
		let latest = { view, names, send };
		const editor = editorTarget(() => latest.view(), {
			names: () => latest.names(),
			...(send && { send: () => latest.send?.() }),
		});
		// What the box's owner sends has to hold the words by then.
		const land: DictationTarget["land"] = (text, focus) =>
			flushSync(() => editor.land(text, focus));
		return {
			target: { ...editor, land } as DictationTarget,
			follow: (next: typeof latest) => {
				latest = next;
			},
		};
	});
	useLayoutEffect(() => follow({ view, names, send }));
	useEffect(
		() =>
			dictation.view.subscribe(({ target: on, recording }) => {
				const editor = view();
				if (editor) showLiveWords(editor, on === target ? wordsSoFar(recording) : "");
			}),
		[dictation, target, view]
	);
	return target;
};

/** Whether a recording is on in this box. */
export const useDictating = (target: DictationTarget): boolean =>
	useStore(
		speechOf(useServices()).dictation.view,
		(view) => view.target === target && view.recording.at !== "idle"
	);
