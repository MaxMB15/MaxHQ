// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent view's find: asking maxd, lighting the matches on screen and
// going to the active one. Going there loads older pages until the item is
// in the timeline, scrolls its row into view, and then the match within
// the row and any box it scrolls in. A changing timeline asks again while
// the bar is open.

import { useEffect, useMemo } from "react";

import type { AgentId, FindMatch } from "@maxhq/shared/bindings";
import { createFind, type Find, type FindPosition, type FindState } from "@maxhq/shared/find/store";
import { followTimeline, timelineAsk } from "@maxhq/shared/find/timeline";
import type { Timeline } from "@maxhq/shared/timeline/store";

import { useServices } from "@/app/services";

import { bringIntoView, type JumpTarget, seekItem, showsIn } from "../jump";
import { createFindPainter, type FindPainter } from "./highlights";
import { registerFinder } from "./registry";
import { readFindPosition } from "./text";

// How far from a scrolling box's side a match it scrolls to sits, in pixels.
const MARGIN = 16;

/**
 * Scrolls what a match sits in so the match shows: a code block, a tool's
 * output, or a line a row cuts short, such as a long path. Returns what it
 * scrolled in.
 */
const scrollWithin = (range: Range): HTMLElement | null => {
	const box = range.startContainer.parentElement?.closest<HTMLElement>(
		"[data-code], pre, .truncate"
	);
	if (!box) return null;
	const rect = range.getBoundingClientRect();
	const frame = box.getBoundingClientRect();
	if (box.scrollWidth > box.clientWidth) {
		if (rect.left < frame.left + MARGIN) box.scrollLeft += rect.left - frame.left - MARGIN;
		else if (rect.right > frame.right - MARGIN)
			box.scrollLeft += rect.right - frame.right + MARGIN;
	}
	if (box.scrollHeight > box.clientHeight && (rect.top < frame.top || rect.bottom > frame.bottom))
		box.scrollTop += rect.top - frame.top - Math.max(0, (frame.height - rect.height) / 2);
	return box;
};

/** How a view goes to a match and says when its row shows. Returns the call that stops it. */
export type GoToMatch = (match: FindMatch, shown: (row: Element) => void) => () => void;

/**
 * Lights find's matches with `painter`, and has the view go to each match
 * find moves to and `bring` it into sight. `position` says where the view
 * is. Returns the undo.
 */
export const followMatches = (
	find: Find,
	painter: FindPainter,
	{
		position,
		goTo,
		bring,
	}: {
		readonly position: FindPosition;
		readonly goTo: GoToMatch;
		readonly bring: (rect: DOMRect) => void;
	}
): (() => void) => {
	const unread = find.readFrom(position);
	let stopSeek: (() => void) | null = null;
	// A cut-short line has no scroll bar, so it goes back to its start itself.
	let slid: HTMLElement | null = null;
	const stop = () => {
		stopSeek?.();
		stopSeek = null;
		if (slid) slid.scrollLeft = 0;
		slid = null;
	};

	const go = (query: string, match: FindMatch) => {
		stop();
		stopSeek = goTo(match, (row) => {
			stopSeek = null;
			const range = painter.rangeIn(row, match);
			const within = range && scrollWithin(range);
			if (within?.matches(".truncate")) slid = within;
			bring((range ?? row).getBoundingClientRect());
			painter.paint(query, match);
		});
	};

	const apply = (state: FindState, before: FindState | null) => {
		const query = state.open ? state.query : "";
		if (!before || query !== (before.open ? before.query : "") || state.match !== before.match)
			painter.paint(query, state.match);
		if (!state.open) return stop();
		if (before && state.turn !== before.turn && state.match) go(query, state.match);
	};

	apply(find.store.getState(), null);
	const unsubscribe = find.store.subscribe(apply);
	return () => {
		unsubscribe();
		unread();
		stop();
		painter.dispose();
	};
};

/** Lights the matches in `target`'s rows and goes to each match find moves to. Returns the undo. */
export const followFind = (find: Find, target: JumpTarget): (() => void) =>
	followMatches(find, createFindPainter(target.scroller), {
		position: (query) => readFindPosition(target.scroller, query),
		// The bar still says where the match is when its row can't be reached,
		// and a match in a row on screen scrolls only as far as it needs.
		goTo: (match, shown) => seekItem(target, match.item, shown, () => {}, { center: false }),
		bring: (rect) => {
			if (showsIn(target.scroller, rect)) return;
			target.hold();
			bringIntoView(target.scroller, rect);
		},
	});

/**
 * The find of an agent view whose section is `pane`, going to matches in
 * the list `target` names.
 */
export const useFind = (
	agent: AgentId,
	timeline: Timeline,
	pane: HTMLElement | null,
	target: JumpTarget | null
): Find => {
	const { source } = useServices();
	const find = useMemo(() => createFind(timelineAsk(source, agent)), [source, agent]);
	useEffect(() => find.dispose, [find]);

	useEffect(() => {
		if (pane) return registerFinder(pane, find.open);
	}, [pane, find]);

	useEffect(() => followTimeline(find, timeline), [timeline, find]);

	useEffect(() => {
		if (target) return followFind(find, target);
	}, [find, target]);

	return find;
};
