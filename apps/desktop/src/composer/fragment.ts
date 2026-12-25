// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A piece of a draft on its way into or out of a text box with files: what
// a paste, a saved draft or a sent message puts in, and what a copy or a
// save takes along. The composer and the dispatcher's field share it.

import {
	type ClipboardFile,
	type ClipboardFragment,
	encodeFragment,
} from "@maxhq/shared/pills/clipboard";
import {
	type FileFacts,
	fileKeys,
	fileMarker,
	keyedGitItems,
	markedText,
	plainText,
	type Segment,
	visualMarker,
} from "@maxhq/shared/pills/draft";
import { type GitPillsStore, shownItems } from "@maxhq/shared/pills/git-pills";
import { fitsVisual } from "@maxhq/shared/pills/visual";
import { toVisualFence } from "@maxhq/shared/visuals/fence";
import { VISUAL_MIME, writeVisualTransfer } from "@maxhq/shared/visuals/transfer";

import type { AttachmentsStore, StageContext } from "./attachments";

/** Where a piece of a draft goes: a box's files and pills, and where its files stage. */
export type Placing = {
	readonly attachments: AttachmentsStore;
	readonly gitPills: GitPillsStore;
	readonly context: StageContext;
	/** The box's name in the drafts it copies, so a paste there reuses its files. */
	readonly origin: string;
};

/** A new box's name in the drafts it copies. */
export const newOrigin = (): string => `composer-${Math.random().toString(36).slice(2)}`;

/** A pill for each file, with a space between them. */
export const filePills = (keys: readonly string[]): Segment[] =>
	keys.flatMap((key, index): Segment[] => [
		...(index > 0 ? [{ type: "text", text: " " } as const] : []),
		{ type: "pill", pill: { type: "attachment", key } },
	]);

/**
 * A piece of a draft with its pills, ready to go in the box. A file from
 * this composer keeps its place in the attachments, and one an agent
 * has, such as a file in a sent message, stages again from that agent:
 * on its device when that's this composer's, the way the `@` menu
 * stages, and through this Mac from any other, the way a file dragged
 * from a timeline does. One staged on this device comes back as it is,
 * one from this Mac stages again, and any other becomes its marker's
 * words. A visual whose page came along stages that page again, and one
 * too large for a visual goes in as its fenced block.
 */
export const placeFragment = (
	fragment: ClipboardFragment,
	{ attachments, gitPills, context, origin }: Placing
): Segment[] => {
	const { device } = context;
	const store = attachments.getState();
	const live = new Set(store.chips.map((chip) => chip.key));
	const files = new Map(fragment.files.map((file) => [file.key, file]));
	const keyFor = new Map<string, string | null>();
	for (const file of fragment.files) {
		const { found, page } = file;
		if (fragment.origin === origin && live.has(file.key)) keyFor.set(file.key, file.key);
		else if (page !== undefined)
			keyFor.set(file.key, fitsVisual(page) ? store.addPage(context, file.name, page) : null);
		else if (found && found.device === device)
			keyFor.set(
				file.key,
				store.addPaths(context, [found.path], { foundIn: found.agent })[0] ?? null
			);
		else if (found)
			keyFor.set(
				file.key,
				store.addFromAgent(context, {
					agent: found.agent,
					path: found.path,
					name: file.name,
					kind: file.kind,
					bytes: null,
					mime: null,
				})
			);
		else if (file.ref && file.device === device)
			keyFor.set(file.key, store.restore([file.ref])[0] ?? null);
		else if (file.source)
			keyFor.set(file.key, store.addPaths(context, [file.source])[0] ?? null);
		else keyFor.set(file.key, null);
	}
	const segments = fragment.segments.map((segment): Segment => {
		if (segment.type !== "pill") return segment;
		const { pill } = segment;
		if (pill.type === "visual") {
			const key = keyFor.get(pill.key);
			if (key) return { type: "pill", pill: { ...pill, key } };
			const page = files.get(pill.key)?.page;
			return {
				type: "text",
				text:
					page === undefined
						? visualMarker(pill.title)
						: `\n${toVisualFence({ html: page, title: pill.title })}\n`,
			};
		}
		if (pill.type !== "attachment") return segment;
		const key = keyFor.get(pill.key);
		if (key) return { type: "pill", pill: { type: "attachment", key } };
		const file = files.get(pill.key);
		return { type: "text", text: file ? fileMarker(file, undefined) : "" };
	});
	gitPills.getState().seed(keyedGitItems(markedText(fragment.segments), fragment.gitItems));
	return segments;
};

/**
 * A draft as a fragment that keeps its pills, as a copy or a saved draft
 * holds one. A copy carries each visual's page, so a paste anywhere stages
 * it again, and a saved draft carries it only until it stages.
 */
export const fragmentOf = (
	segments: readonly Segment[],
	{ attachments, gitPills, context, origin }: Placing,
	copy = false
): ClipboardFragment => {
	const store = attachments.getState();
	const files = fileKeys(segments).map((key): ClipboardFile => {
		const chip = store.chips.find((each) => each.key === key);
		if (!chip)
			return { key, name: "file", kind: "missing", source: null, ref: null, device: null };
		const file: ClipboardFile = {
			key,
			name: chip.name,
			kind: chip.kind,
			source: chip.source,
			ref: chip.ref,
			device: chip.ref ? context.device : null,
		};
		return chip.page !== undefined && (copy || chip.ref === null)
			? { ...file, page: chip.page }
			: file;
	});
	return {
		version: 1,
		origin,
		segments,
		files,
		gitItems: shownItems(gitPills.getState(), markedText(segments)),
	};
};

/**
 * A copy's plain form for other apps, and the fragment that keeps its
 * pills here. A copy of one visual and nothing else goes under the
 * visual's own type too, so a note takes it.
 */
export const copyOf = (segments: Segment[], from: Placing) => {
	const chipOf = (key: string) =>
		from.attachments.getState().chips.find((each) => each.key === key);
	const factsOf = (key: string): FileFacts | undefined => {
		const chip = chipOf(key);
		return chip && { name: chip.name, kind: chip.kind };
	};
	const pageOf = (key: string): string | undefined => chipOf(key)?.page;
	const kept = segments.filter((each) => each.type === "pill" || each.text.trim() !== "");
	const only = kept.length === 1 ? kept[0] : undefined;
	const visual = only?.type === "pill" && only.pill.type === "visual" ? only.pill : null;
	const html = visual ? pageOf(visual.key) : undefined;
	return {
		plain: plainText(segments, factsOf, pageOf),
		fragment: encodeFragment(fragmentOf(segments, from, true)),
		...(visual && html !== undefined
			? {
					extra: {
						[VISUAL_MIME]: writeVisualTransfer({
							html,
							title: visual.title,
							from: visual.from,
						}),
					},
				}
			: {}),
	};
};
