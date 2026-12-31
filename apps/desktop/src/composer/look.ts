// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The text box and the note editor draw their Markdown with Quietmark,
// which hides each marker until the selection reaches it and never changes
// the text. This sets it up for each: what it draws, and the blocks the app
// draws itself, which use the feed's own views so a diagram, a formula or a
// callout looks as it will once sent. A note also draws each visual's fence
// as the visual's card.
//
// The wasm core loads before the app renders (main.tsx), so the presets can
// be read when an editor is made.

import type { EditorState } from "@tiptap/pm/state";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { type DrawnBlock, messageOptions, noteOptions, type Options } from "@quietmark/core";
import { posAt, quietmarkKey } from "@quietmark/prosemirror";
import { Quietmark } from "@quietmark/tiptap";

import { resolveMediaSource } from "@maxhq/shared/agent-view/media-source";
import { type Visual, visualFence } from "@maxhq/shared/visuals/fence";

import { drawnAround } from "./as-written";
import { blockPreview, formulaPreview, removeBlockPreview } from "./previews";

/** What a visual's card can do to its block. */
export type VisualControls = {
	/** Selects the whole block, so Delete, Copy and Cut take all of it. */
	readonly select: () => void;
	/** Puts the caret in the block, which shows its fenced text to edit. */
	readonly showSource: () => void;
};

/** Draws visuals' cards into the nodes the editor places, and lets them go. */
export type VisualHost = {
	readonly draw: (dom: HTMLElement, visual: Visual, controls: VisualControls) => void;
	readonly remove: (dom: HTMLElement) => void;
};

/** A document range. */
export type Range = { readonly from: number; readonly to: number };

// The longest block, in characters, that reads as Markdown.
const MAX_BLOCK = 50_000;

/** The visual a drawn fence holds, or null. */
const visualOf = (block: DrawnBlock): Visual | null => {
	if (block.kind !== "fence") return null;
	const [lang = "", ...meta] = block.info.split(/\s+/);
	const named = visualFence(lang, meta.join(" "));
	return named ? { html: block.source, title: named.title } : null;
};

// Each visual's outer node, with the node its card is drawn in.
const cards = new WeakMap<HTMLElement, HTMLElement>();

/** The document lines a drawn block takes, from the node drawn just past them. */
const linesOf = (view: EditorView, dom: HTMLElement, block: DrawnBlock): Range | null => {
	if (!dom.isConnected) return null;
	const { doc } = view.state;
	const last = doc.resolve(view.posAtDOM(dom, 0)).index(0) - 1;
	const first = last - (block.last - block.first);
	if (first < 0 || last >= doc.childCount) return null;
	const start = doc.resolve(0).posAtIndex(first) + 1;
	const end = doc.resolve(0).posAtIndex(last) + doc.child(last).nodeSize - 1;
	return { from: start, to: end };
};

/** A visual's card. A press in it is its own, never the editor's. */
const visualCard = (
	view: EditorView,
	block: DrawnBlock,
	visual: Visual,
	host: VisualHost
): HTMLElement => {
	const dom = document.createElement("div");
	dom.className = "qm-visual";
	const card = document.createElement("div");
	dom.append(card);
	cards.set(dom, card);
	// The card's own handlers run on `card`, before this, which keeps the
	// press from moving the caret into the block.
	dom.addEventListener("mousedown", (event) => event.stopImmediatePropagation());
	host.draw(card, visual, {
		select: () => {
			const lines = linesOf(view, dom, block);
			if (!lines) return;
			const { doc } = view.state;
			view.dispatch(
				view.state.tr.setSelection(TextSelection.create(doc, lines.from, lines.to))
			);
			view.focus();
		},
		showSource: () => {
			const lines = linesOf(view, dom, block);
			if (!lines || !view.editable) return;
			const { doc } = view.state;
			// The line after the opening fence.
			const caret = doc.resolve(lines.from).after(1) + 1;
			view.dispatch(
				view.state.tr
					.setSelection(TextSelection.create(doc, Math.min(caret, lines.to)))
					.scrollIntoView()
			);
			view.focus();
		},
	});
	return dom;
};

/** A picture's line as plain text, for one only an agent's device can show. */
const asText = (source: string): HTMLElement => {
	const dom = document.createElement("div");
	dom.className = "qm-block-source";
	dom.textContent = source;
	return dom;
};

/** Draws the blocks the app has views for. Anything else draws Quietmark's way. */
const drawBlock =
	(note: boolean, visuals: VisualHost | null) =>
	(block: DrawnBlock, view: EditorView): HTMLElement | null => {
		switch (block.kind) {
			case "math":
				return blockPreview("math", block.source);
			// A note draws a callout as a reply would, and the composer as a
			// message you send.
			case "callout":
				return blockPreview("callout", block.source, note);
			// A picture on an agent's device stays as text, since a note has no
			// agent to ask.
			case "image": {
				const media = resolveMediaSource(block.url, { imageEmbed: true });
				return !media || media.access === "device"
					? asText(block.source)
					: blockPreview("image", block.source);
			}
			case "html":
				return blockPreview("html", block.source);
			case "fence": {
				if (block.info.split(/\s+/)[0] === "mermaid")
					return blockPreview("mermaid", block.source);
				const visual = visuals ? visualOf(block) : null;
				return visual && visuals ? visualCard(view, block, visual, visuals) : null;
			}
			default:
				return null;
		}
	};

const letGo = (visuals: VisualHost | null) => (dom: HTMLElement) => {
	const card = cards.get(dom);
	if (card) visuals?.remove(card);
	else removeBlockPreview(dom);
};

const Look = Quietmark.extend({
	addProseMirrorPlugins() {
		return (this.parent?.() ?? []).map(drawnAround);
	},
});

const formula = (source: string) => formulaPreview(source);

/**
 * The composer's look: a message's Markdown, with dashes drawn as bullets.
 * Tab leaves the box, and a link only opens once sent.
 */
export const composerLook = () => {
	const options: Options = { ...messageOptions(), bullets: true, maxBlock: MAX_BLOCK };
	return Look.configure({
		options,
		tab: false,
		// A click puts the caret in a link, as it did before Quietmark 0.3
		// made a plain click open it.
		linkClick: "edit",
		onLinkClick: () => false,
		renderBlock: drawBlock(false, null),
		destroyBlock: letGo(null),
		renderFormula: formula,
	});
};

/** A note's look: everything, and each visual as its card. */
export const noteLook = (visuals: VisualHost) => {
	const preset = noteOptions();
	const options: Options = {
		...preset,
		blocks: [...preset.blocks, { fence: "html visual" }],
		maxBlock: MAX_BLOCK,
	};
	return Look.configure({
		options,
		tab: false,
		// A plain click puts the caret in a link and Command-click, or
		// Control-click off a Mac, opens it, as before Quietmark 0.3 made a
		// plain click open it.
		linkClick: "edit",
		renderBlock: drawBlock(true, visuals),
		destroyBlock: letGo(visuals),
		renderFormula: formula,
	});
};

/** Whether the caret's line is in a fence, where Enter adds a line. */
export const enterAddsLine = (state: EditorState): boolean => {
	const blocks = quietmarkKey.getState(state)?.blocks ?? [];
	const line = state.selection.$head.index(0);
	for (const block of blocks) {
		const first = block.look.line;
		if (line < first || line >= first + block.starts.length) continue;
		const at = line - first;
		return block.look.look.fences.some((fence) => at >= fence.first && at <= fence.last);
	}
	return false;
};

/** A fence's code as written, with where it is in the document. */
export type FenceCode = {
	readonly lang: string;
	readonly from: number;
	readonly to: number;
	readonly text: string;
};

/** The code of every fence that holds it as written, in the order of the text. */
export const fenceCodes = (state: EditorState): FenceCode[] => {
	const { doc } = state;
	const found: FenceCode[] = [];
	for (const block of quietmarkKey.getState(state)?.blocks ?? []) {
		const start = block.look.range.from;
		for (const code of block.look.look.code) {
			const from = posAt(doc, start + code.range.from);
			const to = posAt(doc, start + code.range.to);
			found.push({ lang: code.lang, from, to, text: doc.textBetween(from, to, "\n", "￼") });
		}
	}
	return found;
};

/** The lines of the visual whose fence holds `pos`, as a document range, or null. */
export const visualLinesAt = (state: EditorState, pos: number): Range | null => {
	const { doc } = state;
	const line = doc.resolve(pos).index(0);
	for (const block of quietmarkKey.getState(state)?.blocks ?? []) {
		const first = block.look.line;
		if (line < first || line >= first + block.starts.length) continue;
		const at = line - first;
		for (const marker of block.look.look.markers) {
			const glyph = marker.glyph;
			if (glyph?.kind !== "block") continue;
			const drawn = glyph.block;
			if (at < drawn.first || at > drawn.last || !visualOf(drawn)) continue;
			const top = doc.resolve(0);
			const end = first + drawn.last;
			return {
				from: top.posAtIndex(first + drawn.first) + 1,
				to: top.posAtIndex(end) + doc.child(end).nodeSize - 1,
			};
		}
		return null;
	}
	return null;
};
