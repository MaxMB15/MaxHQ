// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { registerFinder } from "@/agent-view/find/registry";
import { Markdown } from "@/agent-view/markdown";
import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { NoteEditor } from "@/notes/editor";
import { copyVisual, writeVisual } from "@/visuals/carry";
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
import { DRAFT_CLIPBOARD_MIME } from "@maxhq/shared/pills/clipboard";
import { VISUAL_MIME } from "@maxhq/shared/visuals/transfer";

const clipboard = vi.hoisted(() => ({
	text: null as string | null,
	written: [] as string[],
	/** What the page asked the webview to do itself. */
	edits: [] as string[],
	/** What the webview does then. */
	webview: (() => {}) as (edit: "copy" | "cut" | "paste") => void,
}));

vi.mock("@/native/clipboard", () => ({
	readClipboardText: async () => clipboard.text,
	writeClipboardText: async (text: string) => {
		clipboard.written.push(text);
		clipboard.text = text;
	},
	clipboardEdit: async (edit: "copy" | "cut" | "paste") => {
		clipboard.edits.push(edit);
		clipboard.webview(edit);
	},
}));

import { watchRawClipboard } from "./actions";
import { resetClipboardPrefs, setUsualForms } from "./prefs";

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
	clipboard.edits = [];
	clipboard.webview = () => {};
	// Raw text on the other keys, until a test turns it around.
	setUsualForms({ copy: "formatted", paste: "formatted" });
});

afterEach(() => {
	document.body.innerHTML = "";
	resetClipboardPrefs();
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
		recorder.setAttribute("data-key-recorder", "recording");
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
		native.native.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 2 });
		renderComposer({ native });
		const textbox = await findTextbox();
		clipboard.text = "**as is**";
		await act(async () => {
			fireEvent.contextMenu(textbox, { clientX: 10, clientY: 10 });
		});
		const [copy, cut, paste] = native.native.spellingMenu.mock.calls[0]![2]!;
		expect(copy).toEqual({
			text: "Copy as raw text",
			keys: "Control+Shift+KeyC",
			enabled: false,
		});
		expect(cut!.enabled).toBe(false);
		expect(paste!.enabled).toBe(true);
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

/** A clipboard as the webview's copy, cut and paste events carry it. */
const dataOf = (held: Readonly<Record<string, string>> = {}, files: readonly string[] = []) => {
	const kept = new Map(Object.entries(held));
	return {
		getData: (type: string) => kept.get(type) ?? "",
		setData: (type: string, text: string) => void kept.set(type, text),
		files: files.map((name) => new File(["x"], name)),
		get types() {
			return [...kept.keys(), ...(files.length > 0 ? ["Files"] : [])];
		},
	};
};

/**
 * What the usual key, the Edit menu and the right-click menu all come to:
 * the webview's copy, cut or paste event on `target`.
 */
const usual = async (edit: "copy" | "cut" | "paste", target: Element, data = dataOf()) => {
	const event = new Event(edit, { bubbles: true, cancelable: true });
	Object.defineProperty(event, "clipboardData", { value: data });
	await act(async () => {
		target.dispatchEvent(event);
	});
	return { data, taken: event.defaultPrevented };
};

/** Selects everything in an element. */
const selectAll = (node: Node) => {
	const range = document.createRange();
	range.selectNodeContents(node);
	window.getSelection()!.removeAllRanges();
	window.getSelection()!.addRange(range);
};

describe("the usual keys in a plain field", () => {
	it("are the webview's own until they're set to raw text, each pair by itself", async () => {
		const area = field("one two", 0, 3);
		expect((await usual("copy", area)).taken).toBe(false);
		expect((await usual("paste", area, dataOf({ "text/plain": "x" }))).taken).toBe(false);

		setUsualForms({ copy: "raw" });
		expect((await usual("copy", area)).taken).toBe(true);
		expect((await usual("paste", area, dataOf({ "text/plain": "x" }))).taken).toBe(false);
		setUsualForms({ copy: "formatted", paste: "raw" });
		expect((await usual("copy", area)).taken).toBe(false);
		expect((await usual("paste", area, dataOf({ "text/plain": "x" }))).taken).toBe(true);
	});

	it("copy, cut and paste plain text once they're on raw text", async () => {
		setUsualForms({ copy: "raw", paste: "raw" });
		const area = field("one two", 0, 3);
		expect((await usual("copy", area)).data.types).toEqual(["text/plain"]);
		const cut = await usual("cut", area);
		expect(cut.data.getData("text/plain")).toBe("one");
		expect(area.value).toBe(" two");
		await usual("paste", area, dataOf({ "text/plain": "**1**", "text/html": "<b>1</b>" }));
		expect(area.value).toBe("**1** two");
	});

	it("leave a read-only field, a password and an empty selection to the webview", async () => {
		setUsualForms({ copy: "raw", paste: "raw" });
		const area = field("one", 0, 3);
		area.readOnly = true;
		expect((await usual("cut", area)).taken).toBe(false);
		expect((await usual("paste", area, dataOf({ "text/plain": "x" }))).taken).toBe(false);
		expect((await usual("copy", field("one", 1))).taken).toBe(false);
		const password = document.createElement("input");
		password.type = "password";
		password.value = "secret";
		document.body.append(password);
		password.setSelectionRange(0, 6);
		expect((await usual("copy", password)).taken).toBe(false);
	});

	it("swap with the other keys, whose event goes on to the page", async () => {
		setUsualForms({ paste: "raw" });
		const area = field("ab", 1);
		const held = dataOf({ "text/plain": "x", "text/html": "<b>x</b>" });
		const heard: boolean[] = [];
		clipboard.webview = (edit) => void usual(edit, area, held).then((e) => heard.push(e.taken));
		expect((await press(area, "v")).defaultPrevented).toBe(true);
		expect(clipboard.edits).toEqual(["paste"]);
		await waitFor(() => expect(heard).toEqual([false]));
		expect(area.value).toBe("ab");

		// Only the event it asked for goes by. The next is the usual key's.
		expect((await usual("paste", area, held)).taken).toBe(true);
		expect(area.value).toBe("axb");

		// Copy still keeps formatting, so its other key is raw.
		area.setSelectionRange(0, 1);
		await press(area, "c");
		expect(clipboard.written).toEqual(["a"]);
	});

	it("don't let an edit the webview refused open the way for the next paste", async () => {
		setUsualForms({ paste: "raw" });
		const area = field("ab", 1);
		const told = vi.spyOn(console, "error").mockImplementation(() => {});
		clipboard.webview = () => {
			throw new Error("the webview closed");
		};
		await press(area, "v");
		await waitFor(() => expect(told).toHaveBeenCalled());
		expect((await usual("paste", area, dataOf({ "text/plain": "x" }))).taken).toBe(true);
		told.mockRestore();
	});

	it("stay out of a terminal on raw text too", async () => {
		setUsualForms({ copy: "raw", paste: "raw" });
		const terminal = document.createElement("div");
		const helper = document.createElement("textarea");
		terminal.append(helper);
		document.body.append(terminal);
		const unregister = registerFinder(terminal, () => {}, true);
		const data = dataOf({ "text/plain": "ls" });
		expect((await usual("paste", helper, data)).taken).toBe(false);
		unregister();
	});
});

describe("the usual keys in the composer on raw text", () => {
	const LINK = "https://github.com/owner/repo/pull/412";
	const VISUAL = { html: "<p>hi</p>", title: "Chart", from: null };

	beforeEach(() => setUsualForms({ copy: "raw", paste: "raw" }));

	it("paste a link as its text, with no pill and no lookup", async () => {
		const { source } = renderComposer();
		const textbox = await findTextbox();
		await usual("paste", textbox, dataOf({ "text/plain": LINK }));
		expect(textIn(textbox)).toBe(LINK);
		expect(source.findGitItems).not.toHaveBeenCalled();
		expect(pillsIn(textbox)).toEqual([]);
	});

	it("paste a visual copied in MaxHQ as its pill, and as its block from the menu", async () => {
		const native = fakeNative({ spelling: true });
		native.native.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 3 });
		renderComposer({ native });
		const textbox = await findTextbox();
		const copied = dataOf();
		writeVisual(copied, VISUAL, true);
		expect(copied.types).not.toContain("text/html");
		await usual("paste", textbox, copied);
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));

		clipboard.text = copied.getData("text/plain");
		await act(async () => {
			fireEvent.contextMenu(textbox, { clientX: 10, clientY: 10 });
		});
		await waitFor(() => expect(textIn(textbox)).toContain(clipboard.text));
		expect(pillsIn(textbox)).toHaveLength(1);
	});

	it("paste text too long for a message as a file", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await usual("paste", textbox, dataOf({ "text/plain": "a".repeat(40 * 1024) }));
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));
	});

	it("show pasted Markdown as it's written, and typed Markdown as it reads", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "**typed**");
		expect(textbox.querySelector(".qm-strong")).not.toBeNull();
		act(() => {
			editorOf(textbox).commands.clearContent();
		});
		await usual("paste", textbox, dataOf({ "text/plain": "# Plan\n\n- **one**\n\n`two`" }));
		expect(textIn(textbox)).toBe("# Plan\n\n- **one**\n\n`two`");
		expect(textbox.querySelector("[class*=qm-]")).toBeNull();

		// A message of its own after it reads as Markdown again.
		act(() => {
			editorOf(textbox).commands.clearContent();
		});
		await type(textbox, "**typed**");
		expect(textbox.querySelector(".qm-strong")).not.toBeNull();
	});

	it("leave a line as it reads when what's pasted in it is only words", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "**typed** ");
		await usual("paste", textbox, dataOf({ "text/plain": "words" }));
		expect(textIn(textbox)).toBe("**typed** words");
		expect(textbox.querySelector(".qm-strong")).not.toBeNull();
	});

	it("copy a visual's pill as its block and what keeps it, and with HTML with the other key", async () => {
		renderComposer();
		const textbox = await findTextbox();
		const pasted = dataOf();
		writeVisual(pasted, VISUAL);
		setUsualForms({ paste: "formatted" });
		await usual("paste", textbox, pasted);
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));
		act(() => {
			editorOf(textbox).commands.selectAll();
		});
		const { data } = await usual("copy", textbox);
		expect(data.types).toEqual(["text/plain", DRAFT_CLIPBOARD_MIME, VISUAL_MIME]);

		const whole = dataOf();
		clipboard.webview = (edit) => void usual(edit, textbox, whole);
		await press(textbox, "c");
		await waitFor(() => expect(whole.types).toContain("text/html"));
	});

	it("still paste a screenshot, and files that carry their names as text", async () => {
		const { native } = renderComposer();
		const textbox = await findTextbox();
		await usual("paste", textbox, dataOf({}, ["image.png"]));
		await waitFor(() => expect(native.readClipboardImage).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(1));

		native.readClipboardFiles.mockResolvedValueOnce(["/Users/max/report.pdf"]);
		await usual("paste", textbox, dataOf({ "text/plain": "report.pdf" }, ["report.pdf"]));
		await waitFor(() => expect(pillsIn(textbox)).toHaveLength(2));
		expect(textIn(textbox)).not.toContain("report.pdf");
	});

	it("paste the text of cells that bring a picture of themselves", async () => {
		const { native } = renderComposer();
		const textbox = await findTextbox();
		const cells = { "text/plain": "1\t2", "text/html": "<table></table>" };
		await usual("paste", textbox, dataOf(cells, ["image.png"]));
		expect(textIn(textbox)).toBe("1\t2");
		expect(native.readClipboardImage).not.toHaveBeenCalled();
	});

	it("show the other way on the right-click menu, with Paste as raw text kept", async () => {
		const native = fakeNative({ spelling: true });
		native.native.spellingMenu.mockResolvedValueOnce({ kind: "page", index: 3 });
		renderComposer({ native });
		const textbox = await findTextbox();
		clipboard.text = null;
		await act(async () => {
			fireEvent.contextMenu(textbox, { clientX: 10, clientY: 10 });
		});
		const page = native.native.spellingMenu.mock.calls[0]![2]!;
		expect(page.map((item) => [item.text, item.keys])).toEqual([
			["Copy with formatting", "Control+Shift+KeyC"],
			["Cut with formatting", "Control+Shift+KeyX"],
			["Paste with formatting", "Control+Shift+KeyV"],
			["Paste as raw text", null],
		]);
		// That one pastes nothing when there's no text, picture or not.
		expect(clipboard.edits).toEqual([]);
		expect(textIn(textbox)).toBe("");
	});

	it("copy and cut the lines as typed", async () => {
		renderComposer();
		const textbox = await findTextbox();
		await type(textbox, "first **line**");
		act(() => {
			editorOf(textbox).commands.selectAll();
		});
		const copied = await usual("copy", textbox);
		expect(copied.data.types).toEqual(["text/plain"]);
		expect(copied.data.getData("text/plain")).toBe("first **line**");
		await usual("cut", textbox);
		expect(textIn(textbox)).toBe("");
	});
});

describe("the usual keys in a note on raw text", () => {
	it("copy the lines and paste a visual as its block", async () => {
		setUsualForms({ copy: "raw", paste: "raw" });
		const onChange = vi.fn<(text: string) => void>();
		const view = render(<NoteEditor initial="# Plan" onChange={onChange} />);
		const textbox = within(view.container).getByRole("textbox", { name: "Note" });
		act(() => {
			editorOf(textbox).commands.selectAll();
		});
		const copied = await usual("copy", textbox);
		expect(copied.data.types).toEqual(["text/plain"]);
		expect(copied.data.getData("text/plain")).toBe("# Plan");

		const fence = '```html visual "Chart"\n<p>hi</p>\n```';
		await usual("paste", textbox, dataOf({ "text/plain": fence, [VISUAL_MIME]: "{}" }));
		expect(onChange).toHaveBeenLastCalledWith(fence);
	});
});

describe("the usual copy over a diff", () => {
	// What WebKit gives for a selection in a shadow root: collapsed, at the
	// host, with the text all the same.
	const inShadowRoot = (host: Element, text: string) => {
		const range = document.createRange();
		range.setStart(host, 0);
		const selection = { isCollapsed: true, rangeCount: 1, getRangeAt: () => range };
		return vi
			.spyOn(document, "getSelection")
			.mockReturnValue({ ...selection, toString: () => text } as unknown as Selection);
	};

	it("gives the selected lines and no formatted kind on raw text", async () => {
		setUsualForms({ copy: "raw" });
		const host = document.body.appendChild(document.createElement("diffs-container"));
		const spy = inShadowRoot(host, "const a = 1;\nconst b = 2;");
		try {
			const { data, taken } = await usual("copy", host);
			expect(taken).toBe(true);
			expect(data.types).toEqual(["text/plain"]);
			expect(data.getData("text/plain")).toBe("const a = 1;\nconst b = 2;");
		} finally {
			spy.mockRestore();
		}
	});

	it("leaves a caret with nothing selected alone", async () => {
		setUsualForms({ copy: "raw" });
		const host = document.body.appendChild(document.createElement("diffs-container"));
		const spy = inShadowRoot(host, "");
		try {
			expect((await usual("copy", host)).taken).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});
});

describe("the usual copy over a reply", () => {
	const reply = () => {
		const { container } = render(
			<ServicesProvider source={mockSource({ tick: false })}>
				<Markdown text="Some *bold* words" />
			</ServicesProvider>
		);
		const root = container.querySelector<HTMLElement>('[data-find="markdown"]')!;
		selectAll(root);
		return root;
	};

	it("gives the Markdown as written and no formatted kind on raw text", async () => {
		setUsualForms({ copy: "raw" });
		const { data } = await usual("copy", reply());
		expect(data.types).toEqual(["text/plain"]);
		expect(data.getData("text/plain")).toBe("Some *bold* words");
	});

	it("keeps its formatting with the other key", async () => {
		setUsualForms({ copy: "raw" });
		const root = reply();
		const data = dataOf();
		clipboard.webview = (edit) => void usual(edit, root, data);
		await press(document.body, "c");
		expect(clipboard.edits).toEqual(["copy"]);
		expect(clipboard.written).toEqual([]);
		await waitFor(() => expect(data.types).toEqual(["text/plain", "text/html"]));
	});

	it("leaves a visual's own Copy its types, with no HTML", async () => {
		setUsualForms({ copy: "raw" });
		const root = reply();
		const data = dataOf();
		document.execCommand = (edit: string) => {
			const event = new Event(edit, { bubbles: true, cancelable: true });
			Object.defineProperty(event, "clipboardData", { value: data });
			return root.dispatchEvent(event);
		};
		await copyVisual({ html: "<p>hi</p>", title: "Chart", from: null });
		Reflect.deleteProperty(document, "execCommand");
		expect(data.types).toContain(VISUAL_MIME);
		expect(data.types).not.toContain("text/html");
	});
});
