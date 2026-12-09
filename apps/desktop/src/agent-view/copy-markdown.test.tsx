// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";

import { copiedMarkdown, renderedHtml } from "./copy-markdown";
import { Markdown } from "./markdown";

const hooks = vi.hoisted(() => ({
	draw: vi.fn<(source: string) => Promise<unknown>>(),
}));

// Mermaid needs a real page to measure text, so the picture is made up.
vi.mock("./diagram-render", () => {
	const drawn = new Map<string, unknown>();
	return {
		drawnDiagram: (source: string) => drawn.get(source),
		drawDiagram: async (source: string) => {
			const result = await hooks.draw(source);
			drawn.set(source, result);
			return result;
		},
	};
});

const show = (text: string) =>
	render(
		<ServicesProvider source={mockSource({ tick: false })}>
			<Markdown text={text} />
		</ServicesProvider>
	);

const rootOf = (container: HTMLElement) =>
	container.querySelector<HTMLElement>('[data-find="markdown"]')!;

/** The first text node in `root` that holds `words`, and where they start in it. */
const textAt = (root: Node, words: string): [Text, number] => {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const at = node.nodeValue!.indexOf(words);
		if (at >= 0) return [node as Text, at];
	}
	throw new Error(`No text "${words}"`);
};

/** A range from the start of `from` to the end of `to`. */
const between = (root: Node, from: string, to: string): Range => {
	const range = document.createRange();
	const [start, at] = textAt(root, from);
	const [end, endAt] = textAt(root, to);
	range.setStart(start, at);
	range.setEnd(end, endAt + to.length);
	return range;
};

const whole = (root: Node): Range => {
	const range = document.createRange();
	range.selectNodeContents(root);
	return range;
};

/** Selects `range`, copies from `root`, and gives what the clipboard got. */
const copy = (root: HTMLElement, range: Range) => {
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	const copied = new Map<string, string>();
	const browser = fireEvent.copy(root, {
		clipboardData: { setData: (type: string, value: string) => copied.set(type, value) },
	});
	return { plain: copied.get("text/plain"), html: copied.get("text/html"), browser };
};

// What plain HTML of Markdown has on its elements.
const PLAIN = new Set([
	"href",
	"src",
	"alt",
	"start",
	"align",
	"charset",
	"type",
	"checked",
	"disabled",
]);

/** The attributes in `html` that plain HTML of Markdown wouldn't have. A code block's language is one it has. */
const extraAttributes = (html: string) =>
	Array.from(new DOMParser().parseFromString(html, "text/html").querySelectorAll("*")).flatMap(
		(element) =>
			Array.from(element.attributes)
				.filter(({ name, value }) =>
					name === "class" ? !/^language-[\w-]+$/.test(value) : !PLAIN.has(name)
				)
				.map(({ name, value }) => `${element.tagName.toLowerCase()} ${name}="${value}"`)
	);

afterEach(() => {
	window.getSelection()?.removeAllRanges();
});

describe("a copied selection", () => {
	it("keeps headings, lists, bold and links as Markdown", () => {
		const { container } = show(
			[
				"# Plan",
				"Some **bold** words and a [link](https://example.com/a).",
				"- one\n- two\n  - nested",
				"3. third\n4. fourth",
			].join("\n\n")
		);
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe(
			[
				"# Plan",
				"Some **bold** words and a [link](https://example.com/a).",
				"- one\n- two\n  - nested",
				"3. third\n4. fourth",
			].join("\n\n")
		);
		expect(html).toBe(
			'<meta charset="utf-8"><h1>Plan</h1><p>Some <strong>bold</strong> words and a <a href="https://example.com/a">link</a>.</p>' +
				"<ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>" +
				'<ol start="3"><li>third</li><li>fourth</li></ol>'
		);
	});

	it("keeps a heading's level", () => {
		const { container } = show("## Second\n\n###### Sixth");
		const root = rootOf(container);
		expect(copy(root, whole(root)).plain).toBe("## Second\n\n###### Sixth");
	});

	it("copies a part of a paragraph with its marks", () => {
		const { container } = show(
			"Run **the tests** and read `notes.md` before [the guide](https://example.com/guide) today."
		);
		const root = rootOf(container);
		const { plain, html } = copy(root, between(root, "tests", "the guide"));
		expect(plain).toBe(
			"**tests** and read `notes.md` before [the guide](https://example.com/guide)"
		);
		expect(html).toBe(
			'<meta charset="utf-8"><strong>tests</strong> and read <code>notes.md</code> before <a href="https://example.com/guide">the guide</a>'
		);
	});

	it("keeps the mark around a part of one bold run", () => {
		const { container } = show("Some **very bold words** here.");
		const root = rootOf(container);
		expect(copy(root, between(root, "bold", "bold")).plain).toBe("**bold**");
	});

	it("keeps the list around a part of it, and its number", () => {
		const { container } = show("1. first\n2. second\n3. third");
		const root = rootOf(container);
		expect(copy(root, between(root, "cond", "thi")).plain).toBe("2. cond\n3. thi");
	});

	it("copies the raw code from inside one code block", () => {
		const { container } = show("Before\n\n```ts\nconst one = 1;\nconst two = 2;\n```");
		const root = rootOf(container);
		const { plain, html } = copy(root, between(root, "one = 1", "const two"));
		expect(plain).toBe("one = 1;\nconst two");
		expect(html).toBe(
			'<meta charset="utf-8"><pre><code class="language-ts">one = 1;\nconst two</code></pre>'
		);
	});

	it("copies the raw code from inside inline code", () => {
		const { container } = show("Open `src/main.ts` first.");
		const root = rootOf(container);
		expect(copy(root, between(root, "main", "main")).plain).toBe("main");
	});

	it("fences a whole code block with its language, and leaves its header out", () => {
		const { container } = show("Before\n\n```ts\nconst one = 1;\nconst two = 2;\n```\n\nAfter");
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe("Before\n\n```ts\nconst one = 1;\nconst two = 2;\n```\n\nAfter");
		expect(html).toBe(
			'<meta charset="utf-8"><p>Before</p><pre><code class="language-ts">const one = 1;\nconst two = 2;</code></pre><p>After</p>'
		);
		expect(plain).not.toMatch(/Copy/);
	});

	it("joins a highlighted block's lines", () => {
		const root = document.createElement("div");
		root.innerHTML =
			'<p>Before</p><div><div class="select-none" data-find-skip>ts<button>Copy</button></div>' +
			'<pre data-lang="ts"><code><span data-line><span style="color:red">const</span> a = 1;</span>' +
			"<span data-line>const b = 2;</span></code></pre></div>";
		document.body.append(root);
		try {
			window.getSelection()!.addRange(whole(root));
			expect(copiedMarkdown(root)?.markdown).toBe(
				"Before\n\n```ts\nconst a = 1;\nconst b = 2;\n```"
			);
			window.getSelection()!.removeAllRanges();
			window.getSelection()!.addRange(between(root, "a = 1", "const b"));
			expect(copiedMarkdown(root)?.markdown).toBe("a = 1;\nconst b");
		} finally {
			root.remove();
		}
	});

	it("copies a table as a GFM table", () => {
		const { container } = show(
			"| Name | Count |\n| :--- | ---: |\n| apples | 1 |\n| pears | 20 |"
		);
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe(
			"| Name   | Count |\n| :----- | ----: |\n| apples |     1 |\n| pears  |    20 |"
		);
		expect(html).toContain('<table><thead><tr><th align="left">Name</th>');
	});

	it("copies a formula as its TeX, inline and on its own", async () => {
		const { container } = show("Mass is $E = mc^2$ here.\n\n$$\n\\int_0^1 x\\,dx\n$$");
		await waitFor(() => expect(container.querySelector(".katex-display")).not.toBeNull());
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe("Mass is $E = mc^2$ here.\n\n$$\n\\int_0^1 x\\,dx\n$$");
		expect(html).toBe(
			'<meta charset="utf-8"><p>Mass is <code class="language-math">E = mc^2</code> here.</p>' +
				'<pre><code class="language-math">\\int_0^1 x\\,dx</code></pre>'
		);
		expect(html).not.toMatch(/katex/);
	});

	it("copies a whole formula from a part of it", async () => {
		const { container } = show("Mass is $E = mc^2$ here.");
		await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull());
		const root = rootOf(container);
		const inside = container.querySelector(".katex-html")!;
		const range = document.createRange();
		range.selectNodeContents(inside);
		expect(copy(root, range).plain).toBe("$E = mc^2$");
	});

	it("copies a Mermaid diagram as its source", async () => {
		hooks.draw.mockResolvedValue({
			state: "drawn",
			url: "data:image/svg+xml,x",
			width: 400,
			height: 200,
			whole: () => "data:image/svg+xml,whole",
		});
		const { container } = show("Flow:\n\n```mermaid\ngraph TD; A-->B\n```");
		await screen.findByAltText("graph TD; A-->B");
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe("Flow:\n\n```mermaid\ngraph TD; A-->B\n```");
		expect(html).toBe(
			'<meta charset="utf-8"><p>Flow:</p><pre><code class="language-mermaid">graph TD; A-->B</code></pre>'
		);
	});

	it("gives HTML with no classes, styles or data but a code block's language", async () => {
		const { container } = show(
			[
				"## Steps",
				"1. Read **the** [docs](https://example.com)\n2. Run `make`",
				"```sh\nmake test\n```",
				"| a | b |\n| - | - |\n| 1 | 2 |",
				"> [!WARNING]\n> Careful.",
				"- [x] done\n- [ ] not yet",
				"Inline $x^2$ math.",
			].join("\n\n")
		);
		await waitFor(() => expect(container.querySelector(".katex")).not.toBeNull());
		const root = rootOf(container);
		const { html } = copy(root, whole(root));
		expect(extraAttributes(html!)).toEqual([]);
		expect(html).not.toMatch(/<(button|svg|span|div)/);
	});

	it("keeps a callout, a task list and a footnote", () => {
		const { container } = show(
			"> [!WARNING]\n> Careful here.\n\n- [x] done\n- [ ] not yet\n\nSee this[^1].\n\n[^1]: The note."
		);
		const root = rootOf(container);
		expect(copy(root, whole(root)).plain).toBe(
			"> [!WARNING]\n> Careful here.\n\n- [x] done\n- [ ] not yet\n\nSee this[^1].\n\n[^1]: The note."
		);
	});

	it("keeps a picture's source and a link MaxHQ can't open", () => {
		const { container } = show(
			"A ![dot](data:image/png;base64,AAAA) and [a file](main.rs:12) and [chat](slack://open)."
		);
		const root = rootOf(container);
		expect(copy(root, whole(root)).plain).toBe(
			"A ![dot](data:image/png;base64,AAAA) and [a file](main.rs:12) and [chat](slack://open)."
		);
	});

	it("leaves out a target that could run code where it's pasted", () => {
		const { container } = show(
			'Click [here](javascript:alert(1)) or [there](<java\tscript:alert(2)>), not <img src="javascript:alert(3)" alt="x"> or ![y](data:text/html,hi).'
		);
		const root = rootOf(container);
		const { plain, html } = copy(root, whole(root));
		expect(plain).toBe("Click here or there, not or .");
		expect(html).not.toMatch(/script|data:/i);
		expect(container.innerHTML).not.toMatch(/script:/i);
	});

	it("leaves a collapsed selection to the browser", () => {
		const { container } = show("Some **bold** words.");
		const root = rootOf(container);
		const range = document.createRange();
		const [node] = textAt(root, "words");
		range.setStart(node, 1);
		range.collapse(true);
		const { plain, browser } = copy(root, range);
		expect(plain).toBeUndefined();
		expect(browser).toBe(true);
	});

	it("leaves a selection that runs past the message to the browser", () => {
		const { container } = render(
			<ServicesProvider source={mockSource({ tick: false })}>
				<Markdown text="Some **bold** words." />
				<p>The next row</p>
			</ServicesProvider>
		);
		const root = rootOf(container);
		const { plain, browser } = copy(root, between(container, "bold", "next"));
		expect(plain).toBeUndefined();
		expect(browser).toBe(true);
	});

	it("leaves a message you wrote to its own copy", () => {
		const { container } = render(
			<ServicesProvider source={mockSource({ tick: false })}>
				<Markdown
					text="Some **bold** words."
					written={{ draw: () => null, plain: () => "" }}
				/>
			</ServicesProvider>
		);
		const root = rootOf(container);
		expect(copy(root, whole(root)).plain).toBeUndefined();
	});
});

describe("a whole reply's HTML", () => {
	it("is what it shows, with no classes or data", () => {
		const { container } = show("# Done\n\nPushed **the fix**.\n\n```ts\nconst a = 1;\n```");
		const html = renderedHtml(rootOf(container));
		expect(html).toBe(
			'<meta charset="utf-8"><h1>Done</h1><p>Pushed <strong>the fix</strong>.</p><pre><code class="language-ts">const a = 1;</code></pre>'
		);
	});
});
