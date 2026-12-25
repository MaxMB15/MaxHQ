// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Find in a Changes pane. It goes through every file, whether it's folded or
// far from the view, while the reader reads the diffs that aren't here yet.
// Going to a match opens its file and waits for its diff to draw.

import { useEffect, useMemo, useRef } from "react";

import { type DiffLineKey, drawnLines, lineKey } from "@/agent-view/diff-lines";
import { createFindPainter, type FindPainter, type FindRows } from "@/agent-view/find/highlights";
import { registerFinder } from "@/agent-view/find/registry";
import { collectRowRanges, fieldRanges } from "@/agent-view/find/text";
import { followMatches } from "@/agent-view/find/use-find";
import type { FindMatch } from "@maxhq/shared/bindings";
import { changesAsk, lineMatches, nameMatches } from "@maxhq/shared/changes/find";
import type { ChangesReader } from "@maxhq/shared/changes/reader";
import { createFind, type Find } from "@maxhq/shared/find/store";

/** Names the row of a changed file, by its path. */
export const FILE_ROW = "data-changed-file";

// Frames to wait for a file's diff to draw and hold still.
const MAX_FRAMES = 240;
// Frames between looks through a diff that hasn't drawn the match yet.
const LOOK_FRAMES = 6;

/** What find asks of the pane's list. */
export type FindList = {
	readonly scroller: HTMLElement;
	/** Opens a file, its long diff too with `lines`, and scrolls to it unless it shows. */
	readonly open: (path: string, lines: boolean) => void;
	/** Scrolls so `rect` shows clear of the file's header. */
	readonly bring: (rect: DOMRect) => void;
	/** The file at the top of the view. */
	readonly top: () => string | undefined;
};

export const rowOf = (scroller: HTMLElement, path: string): HTMLElement | null =>
	scroller.querySelector<HTMLElement>(`[${FILE_ROW}="${CSS.escape(path)}"]`);

// A file's names are in its header, and its lines in its diff's shadow root.
// Find counts a line once, while side by side draws some on both sides.
const rowsOf = (reader: ChangesReader): FindRows => ({
	name: FILE_ROW,
	collect: (row, query) => {
		const names = collectRowRanges(row, query);
		const lit = [...names];
		const drawn = new Map<DiffLineKey, Range[]>();
		for (const { element, spot } of drawnLines(row)) {
			const ranges = fieldRanges(element, query);
			if (ranges.length === 0) continue;
			for (const range of ranges) lit.push(range);
			drawn.set(lineKey(spot), ranges);
		}
		const patch = reader.store.getState().patches.get(row.getAttribute(FILE_ROW) ?? "")?.patch;
		const lines = patch
			? lineMatches(patch, query).map(({ spot, nth }) => drawn.get(lineKey(spot))?.[nth])
			: [];
		return { lit, counted: [...names, ...lines] };
	},
});

// Goes to a match, and says so once its row shows it.
const goTo = (
	list: FindList,
	painter: FindPainter,
	match: FindMatch,
	shown: (row: Element) => void
) => {
	let frame = 0;
	let frames = 0;
	let last: number | null = null;
	const tick = () => {
		const row = rowOf(list.scroller, match.item);
		const range =
			row && (last !== null || frames % LOOK_FRAMES === 0)
				? painter.rangeIn(row, match)
				: null;
		const top = range?.getBoundingClientRect().top ?? null;
		if (row && top !== null && top === last) return shown(row);
		last = top;
		if (++frames < MAX_FRAMES) frame = requestAnimationFrame(tick);
	};
	tick();
	return () => cancelAnimationFrame(frame);
};

/**
 * The find of the Changes pane whose section is `pane`. The painter is there
 * once the list is, and hears from each diff that drew.
 */
export const useChangesFind = (
	reader: ChangesReader,
	pane: HTMLElement | null,
	list: FindList | null
): { readonly find: Find; readonly onDrawn: (path: string) => void } => {
	const find = useMemo(() => createFind(changesAsk(reader)), [reader]);
	useEffect(() => find.dispose, [find]);

	useEffect(() => {
		if (pane) return registerFinder(pane, find.open);
	}, [pane, find]);

	// The rest of the diffs are read only while find is open.
	useEffect(() => {
		const stop = find.store.subscribe((state, before) => {
			if (state.open !== before.open) reader.wantAll(state.open);
		});
		return () => {
			stop();
			reader.wantAll(false);
		};
	}, [find, reader]);

	useEffect(
		() =>
			reader.store.subscribe((state, before) => {
				if (state.patches === before.patches && state.shown === before.shown) return;
				const { shown } = state;
				const files = shown?.kind === "files" ? shown.changes.files : [];
				find.changed((path) => files.some((file) => file.path === path));
			}),
		[find, reader]
	);

	const painter = useRef<FindPainter | null>(null);
	useEffect(() => {
		if (!list) return;
		const lights = createFindPainter(list.scroller, rowsOf(reader));
		painter.current = lights;
		const stop = followMatches(find, lights, {
			position: () => {
				const item = list.top();
				return item === undefined ? undefined : { item, occurrence: 0 };
			},
			goTo: (match, shown) => {
				const { shown: now } = reader.store.getState();
				const files = now?.kind === "files" ? now.changes.files : [];
				const file = files.find((one) => one.path === match.item);
				const names = file ? nameMatches(file, find.store.getState().query) : 0;
				list.open(match.item, match.occurrence >= names);
				return goTo(list, lights, match, shown);
			},
			bring: list.bring,
		});
		return () => {
			painter.current = null;
			stop();
		};
	}, [find, list, reader]);

	const onDrawn = useMemo(
		() => (path: string) => {
			const row = list && rowOf(list.scroller, path);
			if (row) painter.current?.redrawn(row);
		},
		[list]
	);
	return { find, onDrawn };
};
