// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { registerFinder } from "@/agent-view/find/registry";
import { NoteEditor } from "@/notes/editor";
import {
	editorOf,
	fakeNative,
	findTextbox,
	installBrowserFakes,
	pillsIn,
	renderComposer,
	textIn,
	type,
} from "@/composer/testing";

const clipboard = vi.hoisted(() => ({
	text: null as string | null,
	written: [] as string[],
}));

vi.mock("@/native/clipboard", () => ({
	readClipboardText: async () => clipboard.text,
	writeClipboardText: async (text: string) => {
		clipboard.written.push(text);
		clipboard.text = text;
	},
}));

import { KEY_RECORDER, watchRawClipboard } from "./actions";

/** Presses a key with Control and Shift on `target`, and lets what it started finish. */
const press = async (target: Element, key: string, init: KeyboardEventInit = {}) => {
	const event = new KeyboardEvent("keydown", {
		key: key.toUpperCase(),
		code: `Key${key.toUpperCase()}`,
		ctrlKey: true,
		shiftKey: true,
		bubbles: true,
		cancelable: true,
		...init,
	});
	await act(async () => {
		target.dispatchEvent(event);
	});
	return event;
};

let stop: () => void;

beforeAll(() => {
	installBrowserFakes();
	stop = watchRawClipboard();
});

afterAll(() => stop());

beforeEach(() => {
	clipboard.text = null;
	clipboard.written = [];
});

afterEach(() => {
	document.body.innerHTML = "";
});

const field = (value: string, start: number, end = start) => {
	const area = document.createElement("textarea");
	area.value = value;
	document.body.append(area);
	area.focus();
	area.setSelectionRange(start, end);
	return area;
};

describe("the raw text keys in a text field", () => {
	it("copy the selection as plain text, ahead of everything else", async () => {
		const area = field("one\ntwo three", 4, 7);
		const later = vi.fn();
		area.addEventListener("keydown", later);
		const event = await press(area, "c");
		expect(event.defaultPrevented).toBe(true);
		expect(later).not.toHaveBeenCalled();
		expect(clipboard.written).toEqual(["two"]);
	});

	it("leave Command and Control with C alone", async () => {
		const area = field("one two", 0, 3);
		expect((await press(area, "c", { shiftKey: false })).defaultPrevented).toBe(false);
		expect((await press(area, "c", { ctrlKey: false, metaKey: true })).defaultPrevented).toBe(
			false
		);
		expect(clipboard.written).toEqual([]);
	});

	it("cut the selection once the clipboard has it", async () => {
		const area = field("keep this out", 4, 9);
		await press(area, "x");
		expect(clipboard.written).toEqual([" this"]);
		expect(area.value).toBe("keep out");
	});

	it("paste the clipboard's text exactly as it is, at the caret", async () => {
		const area = field("ab", 1);
		clipboard.text = "x\t“y”  -- z <b>\n";
		await press(area, "v");
		expect(area.value).toBe("ax\t“y”  -- z <b>\nb");
	});

	it("paste nothing when the clipboard holds no text, or the field is read-only", async () => {
		const area = field("ab", 1);
		await press(area, "v");
		expect(area.value).toBe("ab");

		clipboard.text = "x";
		area.readOnly = true;
		await press(area, "v");
		await press(area, "x");
		expect(area.value).toBe("ab");
	});

	it("give a password field nothing to copy", async () => {
		const input = document.createElement("input");
		input.type = "password";
		input.value = "secret";
		document.body.append(input);
		input.focus();
		input.setSelectionRange(0, 6);
		await press(input, "c");
		expect(clipboard.written).toEqual([]);
	});
});

describe("the raw text keys elsewhere", () => {
	it("stay out of a terminal, which keeps its keys", async () => {
		const terminal = document.createElement("div");
		const helper = document.createElement("textarea");
		terminal.append(helper);
		document.body.append(terminal);
		const unregister = registerFinder(terminal, () => {}, true);
		helper.focus();
		const event = await press(helper, "v");
		expect(event.defaultPrevented).toBe(false);
		unregister();
	});

	it("stand down while Settings records a new key", async () => {
		const recorder = document.createElement("button");
		recorder.setAttribute(KEY_RECORDER, "recording");
		document.body.append(recorder);
		const area = field("one", 0, 3);
		expect((await press(area, "c")).defaultPrevented).toBe(false);
		expect(clipboard.written).toEqual([]);
	});

	it("copy the page's selection", async () => {
		document.body.innerHTML = "<p>Some <b>bold</b> words</p>";
		const range = document.createRange();
		range.selectNodeContents(document.body.firstChild!);
		window.getSelection()!.removeAllRanges();
		window.getSelection()!.addRange(range);
		await press(document.body, "c");
		expect(clipboard.written).toEqual(["Some bold words"]);
		window.getSelection()!.removeAllRanges();
	});
});

describe("the raw text keys in a note", () => {
	it("copy the lines as written, and paste plain lines with no visual made of them", async () => {
		const onChange = vi.fn<(text: string) => void>();
		const view = render(<NoteEditor initial={"# Plan\n\n- [ ] one"} onChange={onChange} />);
		const textbox = within(view.container).getByRole("textbox", { name: "Note" });
		const editor = editorOf(textbox);
		act(() => {
			editor.commands.selectAll();
		});
		await press(textbox, "c");
		expect(clipboard.written).toEqual(["# Plan\n\n- [ ] one"]);

		const fence = '```html visual "Chart"\n<p>hi</p>\n```';
		clipboard.text = fence;
		act(() => {
			editor.commands.setTextSelection(editor.state.doc.content.size - 1);
		});
		await press(textbox, "v");
		expect(onChange).toHaveBeenLastCalledWith(`# Plan\n\n- [ ] one${fence}`);
	});
});

describe("the raw text keys in the composer", () => {
	const LINK = "https://github.com/owner/repo/pull/412";

	it("paste a link as its text, with no pill and no lookup", async () => {
		const { source } = renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "See ");
		clipboard.text = LINK;
		await press(textbox, "v");
		expect(textIn(textbox)).toBe(`See ${LINK}`);
		expect(source.findGitItems).not.toHaveBeenCalled();
		expect(pillsIn(textbox)).toEqual([]);
	});

	it("paste long text as text, with each line on its own", async () => {
		const { native } = renderComposer();
		const textbox = await findTextbox();
		const long = `${"a".repeat(40 * 1024)}\n\nlast`;
		clipboard.text = long;
		await press(textbox, "v");
		expect(textIn(textbox)).toBe(long);
		expect(pillsIn(textbox)).toEqual([]);
		expect(native.readClipboardFiles).not.toHaveBeenCalled();
		expect(native.readClipboardImage).not.toHaveBeenCalled();
	});

	it("show on the composer's right-click menu, which does them", async () => {
		const native = fakeNative({ spelling: true });
		native.native.spellingMenu.mockResolvedValueOnce({ kind: "raw", edit: "paste" });
		renderComposer({ native });
		const textbox = await findTextbox();
		clipboard.text = "**as is**";
		await act(async () => {
			fireEvent.contextMenu(textbox, { clientX: 10, clientY: 10 });
		});
		const raw = native.native.spellingMenu.mock.calls[0]![2]!;
		expect(raw.copy).toEqual({
			text: "Copy as raw text",
			keys: "Control+Shift+KeyC",
			enabled: false,
		});
		expect(raw.cut.enabled).toBe(false);
		expect(raw.paste.enabled).toBe(true);
		await waitFor(() => expect(textIn(textbox)).toBe("**as is**"));
	});

	it("copy and cut the selected lines as typed", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "first **line**");
		const editor = editorOf(textbox);
		act(() => {
			editor.commands.splitBlock();
			editor.commands.insertContent("second");
			editor.commands.selectAll();
		});
		await press(textbox, "c");
		expect(clipboard.written).toEqual(["first **line**\nsecond"]);

		await press(textbox, "x");
		await waitFor(() => expect(textIn(textbox)).toBe(""));
	});
});
