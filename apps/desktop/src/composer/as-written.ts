// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Markdown pasted as raw text shows as it was written, marks and all, where
// the look would hide them and draw what they mean at once. The blocks it
// lands in keep their plain look until the box empties or opens again, since
// that's all a paste says about them: the text itself is the same either way.
//
// The look has no such switch, so its drawing is wrapped: the view asks a set
// of decorations for the ones on each line, and this one answers with none
// for a line of such a block.

import { look } from "@quietmark/core";
import { quietmarkKey } from "@quietmark/prosemirror";
import { Extension } from "@tiptap/core";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { type Decoration, DecorationSet, type DecorationSource } from "@tiptap/pm/view";

/** A document range. */
type Range = { readonly from: number; readonly to: number };

type Written = {
	/** What was pasted, where it is now. */
	readonly pasted: readonly Range[];
	/** The blocks that touch it, which are the ones shown as written. */
	readonly blocks: readonly Range[];
};

const NONE: Written = { pasted: [], blocks: [] };
const WRITTEN = new PluginKey<Written>("asWritten");

const blocksAt = (state: EditorState, pasted: readonly Range[]): Range[] =>
	(quietmarkKey.getState(state)?.blocks ?? [])
		.filter((block) => pasted.some(({ from, to }) => from < block.to && to > block.from))
		.map(({ from, to }) => ({ from, to }));

/** Whether a position is in a block that shows as written. */
export const isAsWritten = (state: EditorState, pos: number): boolean =>
	WRITTEN.getState(state)?.blocks.some(({ from, to }) => pos >= from && pos < to) ?? false;

/** Whether text reads as Markdown that would draw as something else than it says. */
const drawsMarkdown = (text: string): boolean => {
	const { markers, spans } = look(text);
	return markers.length > 0 || spans.some(({ style }) => style !== "link");
};

/**
 * Marks what `tr` puts in place of the selection from `from` on as pasted
 * raw, if it's Markdown. Any other text stays out of it, so a word pasted
 * into a line doesn't change how the line shows.
 */
export const showAsWritten = (tr: Transaction, from: number, text: string): Transaction =>
	drawsMarkdown(text) ? tr.setMeta(WRITTEN, { from, to: tr.selection.to }) : tr;

/** Keeps where raw Markdown was pasted. It goes after the look, whose blocks it reads. */
export const AsWritten = Extension.create({
	name: "asWritten",
	addProseMirrorPlugins: () => [
		new Plugin<Written>({
			key: WRITTEN,
			state: {
				init: () => NONE,
				apply: (tr, old, _before, state) => {
					const added = tr.getMeta(WRITTEN) as Range | undefined;
					if (!tr.docChanged || (!added && old.pasted.length === 0)) return old;
					const kept = old.pasted
						.map(({ from, to }) => ({
							from: tr.mapping.map(from, 1),
							to: tr.mapping.map(to, -1),
						}))
						.filter(({ from, to }) => from < to);
					const pasted = added ? [...kept, added] : kept;
					return pasted.length === 0 ? NONE : { pasted, blocks: blocksAt(state, pasted) };
				},
			},
		}),
	],
});

// What the view reads a set through, which its types keep private.
type Inner = DecorationSet & {
	localsInner: (node: ProseNode) => readonly Decoration[];
	forChild: (offset: number, child: ProseNode) => DecorationSource;
};
const InnerSet = DecorationSet as unknown as new (
	local: readonly Decoration[],
	children: readonly never[]
) => Inner;

/** The look's decorations without the ones on the lines of some blocks. */
class Undrawn extends InnerSet {
	readonly #drawn: Inner;
	readonly #blocks: readonly Range[];

	constructor(drawn: Inner, blocks: readonly Range[]) {
		super([], []);
		this.#drawn = drawn;
		this.#blocks = blocks;
	}

	#covers(pos: number): boolean {
		return this.#blocks.some(({ from, to }) => pos >= from && pos < to);
	}

	override localsInner = (node: ProseNode) =>
		// A widget is just past the line it belongs to.
		this.#drawn
			.localsInner(node)
			.filter(({ from, to }) => !this.#covers(from === to ? from - 1 : from));

	override forChild = (offset: number, child: ProseNode) =>
		this.#covers(offset) ? DecorationSet.empty : this.#drawn.forChild(offset, child);

	eq = (other: DecorationSource) => other === (this as DecorationSource);

	// The look draws from its blocks after every change, so nothing maps this.
	map = () => DecorationSet.empty;

	override find(...args: Parameters<DecorationSet["find"]>) {
		return this.#drawn
			.find(...args)
			.filter(({ from, to }) => !this.#covers(from === to ? from - 1 : from));
	}
}

/** The look's plugin, drawing nothing on the blocks that show as written. */
export const drawnAround = (plugin: Plugin): Plugin => {
	const { spec } = plugin;
	if (spec.key !== quietmarkKey) return plugin;
	let last: { readonly drawn: unknown; readonly blocks: unknown; readonly set: Undrawn } | null =
		null;
	return new Plugin({
		...spec,
		props: {
			...spec.props,
			decorations: (state) => {
				const drawn = quietmarkKey.getState(state)?.decorations;
				const blocks = WRITTEN.getState(state)?.blocks ?? NONE.blocks;
				if (!drawn || blocks.length === 0) return drawn;
				if (last?.drawn !== drawn || last.blocks !== blocks)
					last = { drawn, blocks, set: new Undrawn(drawn as unknown as Inner, blocks) };
				return last.set;
			},
		},
	});
};
