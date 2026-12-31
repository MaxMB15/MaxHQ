// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Rendered Markdown as raw text: the source as it was written, wherever the
// selection maps to it. The Markdown component keeps its text and its
// blocks on its element, and puts an empty, hidden mark before each block,
// so a selection can tell which blocks it covers. A block covered whole
// copies as written, a run of whole blocks with the blank lines between
// them. A part of a block copies as the Markdown it shows, from
// copy-markdown.ts: a part of a code block as its code, a link as
// `[text](url)`. In a message you wrote, each pill copies as its words.

import { BLOCK_SELECTOR } from "@/agent-view/selection";
import { LEFT_OUT, rangeMarkdown, within } from "@/agent-view/copy-markdown";
import { plainCode, type PiecePlain } from "@/agent-view/written";

/** The attribute on the mark before each block, with the block's index. */
export const BLOCK_MARK = "data-md-block";

/** What a Markdown element keeps for a raw copy. */
export type MarkdownSource = {
	/** The text as written. */
	readonly text: string;
	/** Its top-level blocks, each as its source, in order. */
	readonly blocks: readonly string[];
	/** In a message you wrote, each pill's words by its index. */
	readonly plain?: PiecePlain;
};

const sources = new WeakMap<Element, MarkdownSource>();

/** Keeps what `root`, a Markdown element, was drawn from. */
export const keepMarkdownSource = (root: Element, source: MarkdownSource): void => {
	sources.set(root, source);
};

/** The Markdown element around `node` and what it was drawn from, if any. */
export const markdownAround = (
	node: Node | null
): { readonly root: Element; readonly source: MarkdownSource } | null => {
	for (
		let at: Node | null = node;
		at;
		at = at.parentNode instanceof Element ? at.parentNode : null
	) {
		const source = at instanceof Element ? sources.get(at) : undefined;
		if (source && at instanceof Element) return { root: at, source };
	}
	return null;
};

// Where each block starts in the text, found in order. Null when one isn't
// there as it is, as after the text's carriage returns were read as
// newlines.
const offsets = new WeakMap<MarkdownSource, readonly number[] | null>();

const blockStarts = (source: MarkdownSource): readonly number[] | null => {
	if (offsets.has(source)) return offsets.get(source)!;
	let at = 0;
	let starts: number[] | null = [];
	for (const block of source.blocks) {
		const start = source.text.indexOf(block, at);
		if (start < 0) {
			starts = null;
			break;
		}
		starts.push(start);
		at = start + block.length;
	}
	offsets.set(source, starts);
	return starts;
};

const written = (source: MarkdownSource, text: string): string =>
	source.plain ? plainCode(text, source.plain) : text;

/** The source from block `first` to block `last`, with what lies between them as written. */
const sourceSpan = (source: MarkdownSource, first: number, last: number): string => {
	const starts = blockStarts(source);
	const text =
		starts === null
			? source.blocks.slice(first, last + 1).join("\n\n")
			: source.text.slice(starts[first], starts[last]! + source.blocks[last]!.length);
	return written(source, text.replace(/\n+$/, ""));
};

// A point in the page, for comparing where ranges start and end.
type Point = { readonly node: Node; readonly offset: number };

const startOf = (range: Range): Point => ({
	node: range.startContainer,
	offset: range.startOffset,
});
const endOf = (range: Range): Point => ({ node: range.endContainer, offset: range.endOffset });

const rangeOf = (from: Point, to: Point): Range => {
	const range = from.node.ownerDocument!.createRange();
	range.setStart(from.node, from.offset);
	range.setEnd(to.node, to.offset);
	return range;
};

const before = (a: Point, b: Point): boolean => rangeOf(a, a).comparePoint(b.node, b.offset) > 0;

/** Where two ranges overlap, or null when they don't. */
const overlap = (a: Range, b: Range): Range | null => {
	const from = before(startOf(a), startOf(b)) ? startOf(b) : startOf(a);
	const to = before(endOf(a), endOf(b)) ? endOf(a) : endOf(b);
	return before(from, to) ? rangeOf(from, to) : null;
};

/** Whether a part of the page shows anything a copy would take: words, a picture, a formula. */
const shows = (range: Range): boolean => {
	if (range.collapsed) return false;
	const part = range.cloneContents();
	if (part.querySelector("[data-src], [data-math], [data-diagram]")) return true;
	for (const left of Array.from(part.querySelectorAll(LEFT_OUT))) left.remove();
	return (part.textContent ?? "").trim() !== "";
};

/** A part of a message you wrote as its words, each pill as its own, one line per block. */
const writtenText = (range: Range, plain: PiecePlain): string => {
	let text = "";
	const visit = (node: Node) => {
		if (node.nodeType === Node.TEXT_NODE) {
			// A line break alone in a text node only lays out the rendered Markdown.
			if (node.nodeValue !== "\n") text += node.nodeValue ?? "";
			return;
		}
		if (!(node instanceof Element) && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
		if (node instanceof Element) {
			const piece = node.getAttribute("data-piece");
			if (piece !== null) {
				text += plain(Number(piece)) ?? "";
				return;
			}
			if (node.matches(LEFT_OUT)) return;
			if (node.tagName === "BR") {
				text += "\n";
				return;
			}
		}
		node.childNodes.forEach(visit);
		if (node instanceof Element && node.matches(BLOCK_SELECTOR) && !text.endsWith("\n"))
			text += "\n";
	};
	visit(range.cloneContents());
	return text.replace(/\n+$/, "");
};

/** A part of one block as raw text. */
const partOf = (range: Range, root: Element, source: MarkdownSource): string =>
	source.plain ? writtenText(range, source.plain) : rangeMarkdown(range, root);

/**
 * The selected part of a Markdown element as raw text. Null when the range
 * runs past the element, or its blocks can't be told apart, which leaves
 * the copy to the selection's text.
 */
export const rawMarkdown = (root: Element, source: MarkdownSource, range: Range): string | null => {
	const inside = within(root, range);
	if (!inside) return null;
	const marks = Array.from(root.children).filter((child) => child.hasAttribute(BLOCK_MARK));
	if (marks.length === 0 || marks.length !== source.blocks.length) return null;
	const end: Point = { node: root, offset: root.childNodes.length };
	const picked: { readonly index: number; readonly whole: boolean; readonly part: Range }[] = [];
	marks.forEach((mark, index) => {
		const next = marks[index + 1];
		const from: Point = { node: root, offset: Array.from(root.childNodes).indexOf(mark) + 1 };
		const to: Point = next
			? { node: root, offset: Array.from(root.childNodes).indexOf(next) }
			: end;
		const block = rangeOf(from, to);
		const part = overlap(inside, block);
		if (!part || !shows(part)) return;
		const whole = !shows(rangeOf(from, startOf(part))) && !shows(rangeOf(endOf(part), to));
		picked.push({ index, whole, part });
	});
	if (picked.length === 0) return null;
	if (picked.every((each) => each.whole))
		return sourceSpan(source, picked[0]!.index, picked.at(-1)!.index);
	return picked
		.map((each) =>
			each.whole
				? sourceSpan(source, each.index, each.index)
				: partOf(each.part, root, source)
		)
		.join("\n\n");
};

/** The part of `range` in `element` as raw text, or null when it isn't Markdown kept here. */
export const markdownIn = (element: Element, range: Range): string | null => {
	const source = sources.get(element);
	if (!source) return null;
	const inside = range.cloneRange();
	if (!element.contains(inside.startContainer)) inside.setStart(element, 0);
	if (!element.contains(inside.endContainer)) inside.setEnd(element, element.childNodes.length);
	return shows(inside) ? rawMarkdown(element, source, inside) : null;
};
