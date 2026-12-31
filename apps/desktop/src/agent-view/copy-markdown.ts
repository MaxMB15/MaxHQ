// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Copying rendered Markdown. A selection copies as the Markdown it shows,
// which is what a composer, a terminal or an editor takes, and as plain
// HTML, which is what a document, a chat or a mail takes. The page keeps
// what the copy needs to read back on its elements: a code block's
// language, a formula's TeX, a diagram's source, a heading's level and a
// link's target. A selection inside one code block, or one piece of inline
// code, copies just its text, as code copies anywhere. A formula or a
// diagram copies whole, even from a part of it.

import type {
	Element as HastElement,
	ElementContent,
	ElementData,
	Properties,
	Root,
	Text,
} from "hast";
import { minifyWhitespace } from "hast-util-minify-whitespace";
import { toHtml } from "hast-util-to-html";
import { defaultHandlers, type Handle, toMdast } from "hast-util-to-mdast";
import type { BlockContent, Blockquote, FootnoteDefinition, Nodes } from "mdast";
import { gfmToMarkdown } from "mdast-util-gfm";
import { mathToMarkdown } from "mdast-util-math";
import { type Options, toMarkdown } from "mdast-util-to-markdown";

import { pickedText } from "./selection";

/** What a copy of rendered Markdown puts on the clipboard. */
export type MarkdownCopy = {
	/** The Markdown, for `text/plain`. */
	readonly markdown: string;
	/** Plain, semantic HTML, for `text/html`. */
	readonly html: string;
};

/**
 * The part of a selected range inside `root`, or null when the range holds
 * text outside it too. A triple click selects up to the next line, which
 * holds none, and a drag past the end of a reply takes in the buttons under
 * it, whose words can't be selected.
 */
export const within = (root: Element, range: Range): Range | null => {
	if (!range.intersectsNode(root)) return null;
	const clipped = range.cloneRange();
	if (!root.contains(clipped.startContainer)) clipped.setStart(root, 0);
	if (!root.contains(clipped.endContainer)) clipped.setEnd(root, root.childNodes.length);
	const before = range.cloneRange();
	before.setEnd(clipped.startContainer, clipped.startOffset);
	const after = range.cloneRange();
	after.setStart(clipped.endContainer, clipped.endOffset);
	return [before, after].every((past) => pickedText(past).trim() === "") ? clipped : null;
};

/**
 * A link's or a picture's target as a copy may carry it, or undefined for
 * one that could run code where it's pasted. A browser reads a scheme with
 * spaces and control characters taken out, so the check does too. A
 * picture may come from a data link, as the page shows it.
 */
export const copyableUrl = (url: string | null | undefined, picture = false) => {
	if (url === null || url === undefined) return undefined;
	const read = url.replace(/[\s\p{Cc}]+/gu, "").toLowerCase();
	if (picture && read.startsWith("data:image/")) return url;
	return /^(?:javascript|vbscript|data):/.test(read) ? undefined : url;
};

// What the walker leaves on the tree for the Markdown alone. A node's
// `data` never shows in the HTML.
type Marks = ElementData & {
	/** On a callout's quote, its kind, such as `note`. */
	readonly alert?: string;
	/** On a callout's quote, the title its first line gives, if any. */
	readonly title?: string;
	/** On a footnote's reference, or its note, the footnote's label. */
	readonly footnote?: string;
	/** On the list of a message's footnotes. */
	readonly footnotes?: boolean;
};

const marksOf = (node: HastElement): Marks => (node.data ?? {}) as Marks;

const text = (value: string): Text => ({ type: "text", value });

const element = (
	tagName: string,
	properties: Properties,
	children: ElementContent[],
	marks?: Marks
): HastElement => ({
	type: "element",
	tagName,
	properties,
	children,
	...(marks && { data: marks }),
});

const code = (lang: string | null, value: string): HastElement =>
	element("code", lang ? { className: [`language-${lang}`] } : {}, [text(value)]);

const codeBlock = (lang: string | null, value: string): HastElement =>
	element("pre", {}, [code(lang, value)]);

/** A code block's text. A highlighted block shows each line as an element, with no line break between. */
const codeText = (node: Element | DocumentFragment): string => {
	const lines = node.querySelectorAll("[data-line]");
	return lines.length === 0
		? (node.textContent ?? "")
		: Array.from(lines, (line) => line.textContent).join("\n");
};

// What only lays the page out or works it: a code block's header, a
// picture's frame, buttons, icons, and what only a screen reader hears.
export const LEFT_OUT =
	"[data-find-skip], [data-footnote-backref], [aria-hidden=true], [hidden], .select-none, .sr-only, button, svg, img, script, style, template";

// The elements that keep their tag. Every other one stands for what it holds.
const KEPT = new Set([
	"p",
	"ul",
	"li",
	"strong",
	"b",
	"em",
	"i",
	"del",
	"s",
	"table",
	"thead",
	"tbody",
	"tr",
	"blockquote",
	"br",
	"hr",
	"sup",
	"sub",
	"kbd",
	"mark",
	"details",
	"summary",
	"dl",
	"dt",
	"dd",
]);

// A footnote's id ends with `fn-` and its label, after the message's own prefix.
const FOOTNOTE = /^[^#]*?-fn-(.+)$/;

const footnoteLabel = (id: string | null): string | null => {
	const label = id === null ? null : FOOTNOTE.exec(id.replace(/^#/, ""))?.[1];
	if (!label) return null;
	try {
		return decodeURIComponent(label);
	} catch {
		return label;
	}
};

const childrenOf = (node: Node, skip?: Node | null): ElementContent[] =>
	Array.from(node.childNodes).flatMap((child) => (child === skip ? [] : convert(child)));

/** A callout, with its kind and title kept for the Markdown and shown as a bold line in the HTML. */
const alertOf = (quote: Element): ElementContent[] => {
	const head = quote.querySelector(":scope > [data-alert-title]");
	if (!head) return [element("blockquote", {}, childrenOf(quote))];
	// A callout with no title of its own shows its kind's name, which the Markdown leaves out.
	const title = head.querySelector(":scope > [data-find-skip]") ? "" : (head.textContent ?? "");
	return [
		element(
			"blockquote",
			{},
			[
				element("p", {}, [element("strong", {}, [text(head.textContent ?? "")])]),
				...childrenOf(quote, head),
			],
			{ alert: quote.getAttribute("data-alert") ?? "note", title }
		),
	];
};

const listOf = (list: Element): ElementContent[] => {
	const items = Array.from(list.children).filter((child) => child.tagName === "LI");
	const labels = items.map((item) => footnoteLabel(item.getAttribute("id")));
	if (items.length > 0 && labels.every((label) => label !== null))
		return [
			element(
				"ol",
				{},
				items.map((item, index) =>
					element("li", {}, childrenOf(item), { footnote: labels[index]! })
				),
				{ footnotes: true }
			),
		];
	const start = Number(list.getAttribute("start") ?? "1");
	return [element("ol", start === 1 ? {} : { start }, childrenOf(list))];
};

/** The clean tree for a copied node, with none of the page's classes, styles or data. */
const convert = (node: Node): ElementContent[] => {
	if (node.nodeType === Node.TEXT_NODE) return [text(node.nodeValue ?? "")];
	if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) return childrenOf(node);
	if (node.nodeType !== Node.ELEMENT_NODE) return [];
	const el = node as Element;
	const tag = el.tagName.toLowerCase();
	const diagram = el.getAttribute("data-diagram");
	if (diagram !== null) return [codeBlock("mermaid", diagram)];
	const math = el.getAttribute("data-math");
	if (math !== null) {
		const tex = el.getAttribute("aria-label") ?? el.textContent ?? "";
		return [math === "display" ? codeBlock("math", tex) : code("math", tex)];
	}
	const src = copyableUrl(el.getAttribute("data-src"), true);
	if (src !== undefined)
		return [element("img", { src, alt: el.getAttribute("data-alt") ?? "" }, [])];
	if (tag === "pre") return [codeBlock(el.getAttribute("data-lang"), codeText(el))];
	if (el.matches(LEFT_OUT)) return [];
	if (tag === "input")
		return el.getAttribute("type") === "checkbox"
			? [
					element(
						"input",
						{
							type: "checkbox",
							checked: el.hasAttribute("checked") || (el as HTMLInputElement).checked,
							disabled: true,
						},
						[]
					),
				]
			: [];
	const href = copyableUrl(
		el.getAttribute("data-href") ?? (tag === "a" ? el.getAttribute("href") : null)
	);
	if (el.hasAttribute("data-footnote-ref")) {
		const label = footnoteLabel(href ?? null);
		if (label !== null)
			return [element("span", {}, [text(el.textContent ?? label)], { footnote: label })];
	}
	if (href !== undefined) return [element("a", { href }, childrenOf(el))];
	if (tag === "blockquote" && el.hasAttribute("data-alert")) return alertOf(el);
	if (/^h[1-6]$/.test(tag)) {
		const depth = Number(el.getAttribute("data-depth") ?? tag.slice(1));
		return [element(`h${depth}`, {}, childrenOf(el))];
	}
	if (tag === "th" || tag === "td") {
		const align = (el as HTMLElement).style.textAlign || el.getAttribute("align");
		return [element(tag, align ? { align } : {}, childrenOf(el))];
	}
	if (tag === "ol") return listOf(el);
	if (tag === "code") return [code(null, el.textContent ?? "")];
	if (KEPT.has(tag)) return [element(tag, {}, childrenOf(el))];
	return childrenOf(el);
};

// What a selection keeps of the elements around it, so a part of a list
// or a table copies as one, and a part of a bold or linked run keeps its
// mark. A part of one item or one cell copies as what it holds.
const contextOf = (range: Range, root: Element): Element[] => {
	const around: Element[] = [];
	let inItem = false;
	let inCell = false;
	for (
		let el = elementOf(range.commonAncestorContainer);
		el && el !== root && root.contains(el);
		el = el.parentElement
	) {
		const tag = el.tagName;
		if (tag === "LI") inItem = true;
		else if (tag === "TD" || tag === "TH") inCell = true;
		else if (tag === "UL" || tag === "OL") {
			if (!inItem) around.push(el);
			inItem = true;
		} else if (["TABLE", "THEAD", "TBODY", "TR"].includes(tag)) {
			if (!inCell) around.push(el);
			if (tag === "TABLE") inCell = true;
		} else if (
			["STRONG", "B", "EM", "I", "DEL", "S", "A"].includes(tag) ||
			el.hasAttribute("data-href")
		)
			around.push(el);
	}
	return around;
};

const elementOf = (node: Node): Element | null =>
	node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;

// A numbered list copied from its third item on still starts at 3.
const startOf = (list: Element, range: Range): number => {
	const first = Array.from(list.children).findIndex((item) => range.intersectsNode(item));
	return Number(list.getAttribute("start") ?? "1") + Math.max(first, 0);
};

/** The selection's part of the page, with the elements around it it needs. */
const selected = (range: Range, root: Element): Node => {
	let held: Node = range.cloneContents();
	for (const around of contextOf(range, root)) {
		const shell = around.cloneNode(false) as Element;
		if (shell.tagName === "OL") shell.setAttribute("start", String(startOf(around, range)));
		shell.append(held);
		held = shell;
	}
	return held;
};

const isMath = (node: HastElement): boolean =>
	Array.isArray(node.properties.className) && node.properties.className.includes("language-math");

// How the clean tree reads as Markdown: math as `$` and `$$`, a callout
// with its `[!NOTE]` line, and footnotes as `[^1]`.
const handlers: Record<string, Handle> = {
	code: (state, node) =>
		isMath(node)
			? {
					type: "inlineMath",
					value: node.children.map((c) => ("value" in c ? c.value : "")).join(""),
				}
			: defaultHandlers.code!(state, node),
	pre: (state, node) => {
		const inner = node.children[0];
		return inner?.type === "element" && isMath(inner)
			? {
					type: "math",
					value: inner.children.map((c) => ("value" in c ? c.value : "")).join(""),
				}
			: defaultHandlers.pre!(state, node);
	},
	blockquote: (state, node) => {
		const quote = defaultHandlers.blockquote!(state, node) as Blockquote;
		const { alert, title } = marksOf(node);
		const head = quote.children[0];
		if (alert !== undefined && head?.type === "paragraph") {
			// As HTML, since Markdown would escape the brackets as text. The
			// callout's first paragraph goes on the next line, as it's written.
			const line = `[!${alert.toUpperCase()}]${title ? ` ${title}` : ""}`;
			const next = quote.children[1];
			head.children = [{ type: "html", value: line }];
			if (next?.type === "paragraph") {
				head.children.push({ type: "text", value: "\n" }, ...next.children);
				quote.children.splice(1, 1);
			}
		}
		return quote;
	},
	span: (state, node) => {
		const { footnote } = marksOf(node);
		return footnote === undefined
			? defaultHandlers.span!(state, node)
			: { type: "footnoteReference", identifier: footnote, label: footnote };
	},
	ol: (state, node) => {
		if (!marksOf(node).footnotes) return defaultHandlers.ol!(state, node);
		return node.children.flatMap((item): FootnoteDefinition[] => {
			if (item.type !== "element") return [];
			const label = marksOf(item).footnote ?? "";
			const children = state.toFlow(state.all(item)) as BlockContent[];
			return [{ type: "footnoteDefinition", identifier: label, label, children }];
		});
	},
};

// `-` for bullets and rules, as most write them.
const MARKDOWN_OPTIONS: Options = {
	extensions: [gfmToMarkdown(), mathToMarkdown()],
	bullet: "-",
	rule: "-",
};

// With words as they show, where the Markdown would put a backslash before
// a mark in them, such as the underscore of `a_b`.
const UNESCAPED: Options = { ...MARKDOWN_OPTIONS, handlers: { text: (node: Text) => node.value } };

const markdownOf = (tree: Root, options = MARKDOWN_OPTIONS): string =>
	toMarkdown(toMdast(tree, { handlers }) as Nodes, options).replace(/\n+$/, "");

// The page's line breaks between a list's items or a table's rows only lay
// out its source. Some apps read HTML without a charset as another
// encoding, as a browser's own copy knows.
const htmlOf = (tree: Root): string => {
	minifyWhitespace(tree);
	return `<meta charset="utf-8">${toHtml(tree)}`;
};

const rootOf = (children: ElementContent[]): Root => ({ type: "root", children });

/** A copy of the selection's part of `range` in `root`. */
const copyOf = (range: Range, root: Element, options = MARKDOWN_OPTIONS): MarkdownCopy => {
	const start = elementOf(range.commonAncestorContainer);
	const held = start?.closest("pre") ?? start?.closest("code:not([data-math])");
	if (held && root.contains(held)) {
		const value = codeText(range.cloneContents());
		const lang = held.closest("[data-diagram]") ? "mermaid" : held.getAttribute("data-lang");
		const shown = held.tagName === "PRE" ? codeBlock(lang, value) : code(null, value);
		return { markdown: value, html: htmlOf(rootOf([shown])) };
	}
	const whole = start?.closest("[data-math], [data-diagram]");
	const tree = rootOf(
		convert(whole && root.contains(whole) ? whole.cloneNode(true) : selected(range, root))
	);
	return { markdown: markdownOf(tree, options), html: htmlOf(tree) };
};

/**
 * The selection in `root` as Markdown and HTML. Null leaves the copy to
 * the browser: when nothing is selected, or the selection runs past
 * `root`, into another row of the conversation.
 */
export const copiedMarkdown = (root: Element): MarkdownCopy | null => {
	const selection = root.ownerDocument.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
	const range = within(root, selection.getRangeAt(0));
	return range ? copyOf(range, root) : null;
};

/**
 * The Markdown of `range`, a part of what `root` shows, such as a part of one
 * block, with its words as they show and no backslashes added to them.
 */
export const rangeMarkdown = (range: Range, root: Element): string =>
	copyOf(range, root, UNESCAPED).markdown;

/** What `root` shows, whole, as plain HTML. */
export const renderedHtml = (root: Element): string => htmlOf(rootOf(childrenOf(root)));
