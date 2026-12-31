// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The text of an open file in Monaco: one model however many panes show it.
// An agent's change goes in as edits to the lines it touched, so the cursor
// stays, and what you were reading stays where it was on screen.

import type { LineEdit } from "@maxhq/shared/bindings";
import { HIGHLIGHT_BYTES, HIGHLIGHT_LINES } from "@maxhq/shared/agent-view/code-text";
import type { TextBuffer } from "@maxhq/shared/editor/documents";

import { editorLanguage } from "./languages";
import { createModel, type editor, type ModelPlace, monacoNow, PLAIN } from "./monaco";

/** A buffer with its model. */
export type ModelBuffer = TextBuffer & { readonly model: editor.ITextModel };

/** The model of an open file's buffer, which `makeBuffer` made. */
export const modelOf = (buffer: TextBuffer): editor.ITextModel => (buffer as ModelBuffer).model;

/** Line edits as Monaco's, against a text of `total` lines. */
export const modelEdits = (
	edits: readonly LineEdit[],
	total: number,
	lengthOf: (line: number) => number
): editor.IIdentifiedSingleEditOperation[] =>
	edits.map(({ from, to, lines }) => {
		// The last line has no line break after it, so one that reaches the
		// end takes the break before it instead.
		if (to < total)
			return {
				range: {
					startLineNumber: from + 1,
					startColumn: 1,
					endLineNumber: to + 1,
					endColumn: 1,
				},
				text: lines.map((line) => `${line}\n`).join(""),
			};
		const end = { endLineNumber: total, endColumn: lengthOf(total) + 1 };
		if (from === 0)
			return {
				range: { startLineNumber: 1, startColumn: 1, ...end },
				text: lines.join("\n"),
			};
		return {
			range: { startLineNumber: from, startColumn: lengthOf(from) + 1, ...end },
			text: lines.map((line) => `\n${line}`).join(""),
		};
	});

// Keeps the line at the top of an editor there while `change` moves it.
const keepingTop = (
	editor: editor.ICodeEditor,
	edits: readonly LineEdit[]
): (() => void) | null => {
	const scroll = editor.getScrollTop();
	const top = editor.getVisibleRanges()[0]?.startLineNumber;
	if (top === undefined || scroll === 0) return null;
	const into = scroll - editor.getTopForLineNumber(top);
	const moved = edits
		.filter((edit) => edit.to < top)
		.reduce((sum, edit) => sum + edit.lines.length - (edit.to - edit.from), 0);
	return () => editor.setScrollTop(editor.getTopForLineNumber(top + moved) + into, 1);
};

/** Takes a file's colors from its name, unless it's too long for them. */
export const colorModel = async (model: editor.ITextModel, path: string): Promise<void> => {
	const { monaco, loadLanguage } = monacoNow();
	const language = editorLanguage(path);
	const long = model.getValueLength() > HIGHLIGHT_BYTES || model.getLineCount() > HIGHLIGHT_LINES;
	if (language === null || long) return monaco.editor.setModelLanguage(model, PLAIN);
	const id = await loadLanguage(language);
	if (!model.isDisposed()) monaco.editor.setModelLanguage(model, id);
};

/** Makes the buffer of a file that was read. */
export const makeBuffer = (place: ModelPlace, text: string): ModelBuffer => {
	const { monaco } = monacoNow();
	const model = createModel(text, place);
	colorModel(model, place.path).catch((error: unknown) =>
		console.warn("Couldn't load the file's colors", error)
	);
	return {
		model,
		text: () => model.getValue(monaco.editor.EndOfLinePreference.LF),
		state: () => model.getAlternativeVersionId(),
		apply: (edits) => {
			const shown = monaco.editor.getEditors().filter((one) => one.getModel() === model);
			const back = shown.map((one) => keepingTop(one, edits));
			model.pushStackElement();
			model.pushEditOperations(
				null,
				modelEdits(edits, model.getLineCount(), (line) => model.getLineLength(line)),
				() => null
			);
			model.pushStackElement();
			for (const put of back) put?.();
		},
		watch: (changed) => {
			const listening = model.onDidChangeContent(changed);
			return () => listening.dispose();
		},
		dispose: () => model.dispose(),
	};
};
