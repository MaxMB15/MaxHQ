// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Both kinds of box you can dictate in: a rich editor, which shows the
// words at the caret, and a plain text box.

import { fireEvent, render, screen } from "@testing-library/react";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";
import { UndoRedo } from "@tiptap/extensions";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { editorTarget, LiveWords, showLiveWords } from "./live-words";
import { textBoxTarget } from "./text-box";

const names = () => [];

describe("a rich editor", () => {
	let editor: Editor | null = null;
	afterEach(() => editor?.destroy());

	/** An editor with `text` in one paragraph, and its caret at the |. */
	const open = (text: string) => {
		const at = text.indexOf("|");
		editor = new Editor({
			element: document.createElement("div"),
			extensions: [Document, Paragraph, Text, UndoRedo, LiveWords],
			content: `<p>${text.replace("|", "")}</p>`,
			parseOptions: { preserveWhitespace: "full" },
		});
		editor.commands.setTextSelection(at + 1);
		const view = editor.view;
		return { editor, view, target: editorTarget(() => view, { names }) };
	};
	const drawn = (view: { dom: Element }) => view.dom.querySelector(".live-words");

	it("shows the words at the caret without putting them in the text", () => {
		const { editor, view } = open("Look at | before you start");
		showLiveWords(view, "The logs.");
		expect(view.dom.textContent).toBe("Look at the logs before you start");
		expect(drawn(view)?.textContent).toBe("the logs");
		expect(drawn(view)?.getAttribute("aria-hidden")).toBe("true");
		expect(editor.getText()).toBe("Look at  before you start");
		expect(editor.can().undo()).toBe(false);
		showLiveWords(view, "");
		expect(drawn(view)).toBeNull();
	});

	it("lands the text at the caret as one step to undo", () => {
		const { editor, view, target } = open("|");
		editor.commands.insertContent("Typed ");
		showLiveWords(view, "the logs");
		expect(target.around()).toEqual(["Typed ", ""]);
		target.land("the logs", true);
		expect(editor.getText()).toBe("Typed the logs");
		expect(drawn(view)).toBeNull();
		editor.commands.undo();
		expect(editor.getText()).toBe("Typed ");
	});

	it("reads only the paragraph the caret is in, and replaces what's selected", () => {
		const { editor, target } = open("one two three|");
		editor.commands.setTextSelection({ from: 5, to: 8 });
		expect(target.around()).toEqual(["one ", " three"]);
		target.land("four", true);
		expect(editor.getText()).toBe("one four three");
	});
});

describe("a plain text box", () => {
	const Field = ({ start }: { start: string }) => {
		const [text, setText] = useState(start);
		return (
			<>
				<textarea
					aria-label="Message"
					value={text}
					onChange={(event) => setText(event.target.value)}
				/>
				<output>{text}</output>
			</>
		);
	};

	it("lands the text at the caret, and the form hears of it", () => {
		render(<Field start="Fix the bar" />);
		const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
		const target = textBoxTarget(() => box, { names });
		box.setSelectionRange(4, 7);
		expect(target.around()).toEqual(["Fix ", " bar"]);
		target.land("a", true);
		expect(screen.getByRole("status").textContent).toBe("Fix a bar");
		expect(box.selectionStart).toBe(5);
		fireEvent.change(box, { target: { value: "Fix a bar now" } });
		expect(screen.getByRole("status").textContent).toBe("Fix a bar now");
	});

	it("does nothing once the box is gone", () => {
		const target = textBoxTarget(() => null, { names });
		expect(target.around()).toEqual(["", ""]);
		expect(() => target.land("late", true)).not.toThrow();
	});
});
