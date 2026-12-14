// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { Markdown } from "@/agent-view/markdown";
import { mockSource } from "@/data/mock-source";
import { pieceMark } from "@maxhq/shared/pills/sent";

import { rawSelectionText } from "./targets";

// Mermaid needs a real page to measure text, so the diagrams never draw.
vi.mock("@/agent-view/diagram-render", () => ({
	drawnDiagram: () => undefined,
	drawDiagram: () => new Promise(() => {}),
}));

const TEXT = [
	"Intro with *stars*, a [link](https://example.com/a) and\na line break.",
	"",
	"* first",
	"* second",
	"",
	"",
	"```ts",
	"const one = 1;",
	"const two = 2;",
	"```",
	"",
	"Last \\_kept_ as written.",
].join("\n");

const show = (text: string, plain?: (index: number) => string | null) =>
	render(
		<ServicesProvider source={mockSource({ tick: false })}>
			<Markdown
				text={text}
				// A drawn pill marks its element with its piece, as a sent message's do.
				written={
					plain
						? { plain, draw: (index) => <span data-piece={index}>pill</span> }
						: undefined
				}
			/>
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

/** Selects from the start of `from` to the end of `to`, and gives the raw copy. */
const rawBetween = (root: Node, from: string, to: string): string | null => {
	const range = document.createRange();
	const [start, at] = textAt(root, from);
	const [end, endAt] = textAt(root, to);
	range.setStart(start, at);
	range.setEnd(end, endAt + to.length);
	return rawOf(range);
};

const rawOf = (range: Range): string | null => {
	const selection = window.getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	return rawSelectionText(selection);
};

const all = (root: Node): Range => {
	const range = document.createRange();
	range.selectNodeContents(root);
	return range;
};

afterEach(() => {
	window.getSelection()?.removeAllRanges();
});

describe("a raw copy of rendered Markdown", () => {
	it("gives the whole text as written", () => {
		const root = rootOf(show(TEXT).container);
		expect(rawOf(all(root))).toBe(TEXT);
	});

	it("gives whole blocks as written, with the blank lines between them", () => {
		const root = rootOf(show(TEXT).container);
		expect(rawBetween(root, "Intro", "second")).toBe(
			[
				"Intro with *stars*, a [link](https://example.com/a) and",
				"a line break.",
				"",
				"* first",
				"* second",
			].join("\n")
		);
		expect(rawBetween(root, "first", "two = 2;")).toBe(
			"* first\n* second\n\n\n```ts\nconst one = 1;\nconst two = 2;\n```"
		);
	});

	it("gives a part of a block as the Markdown it shows, a link as [text](url)", () => {
		const root = rootOf(show(TEXT).container);
		expect(rawBetween(root, "a ", "link")).toBe("a [link](https://example.com/a)");
	});

	it("gives a part of a code block as its code", () => {
		const root = rootOf(show(TEXT).container);
		expect(rawBetween(root, "one = 1", "const two")).toBe("one = 1;\nconst two");
	});

	it("gives a part of a block, then whole ones as written", () => {
		const root = rootOf(show(TEXT).container);
		// The part reads from what shows, where a line break in a paragraph is a space.
		expect(rawBetween(root, "stars", "second")).toBe(
			"*stars*, a [link](https://example.com/a) and a line break.\n\n* first\n* second"
		);
	});

	it("gives a message you wrote with each pill as its words", () => {
		const text = `Look at ${pieceMark(0)} now.\n\nAnd **this**.`;
		const root = rootOf(show(text, (index) => (index === 0 ? "main.rs:12" : null)).container);
		expect(rawOf(all(root))).toBe("Look at main.rs:12 now.\n\nAnd **this**.");
		expect(rawBetween(root, "at", "now")).toBe("at main.rs:12 now");
	});

	it("falls back to the selection's text past the Markdown", () => {
		const { container } = show("Just *this*.");
		const outside = document.createElement("p");
		outside.textContent = "More";
		container.append(outside);
		const range = document.createRange();
		range.setStart(textAt(container, "Just")[0], 0);
		range.setEnd(outside.firstChild!, 4);
		expect(rawOf(range)).toBe(window.getSelection()!.toString());
	});
});
