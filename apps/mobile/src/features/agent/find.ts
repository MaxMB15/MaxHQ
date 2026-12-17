// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Find in an agent's feed. The shared find asks maxd and steps among the
// matches, as the desktop's bar does. Each move to a match loads older
// pages until the timeline has its item, then names the feed row to go to
// and mark. Closing clears the mark and leaves the feed where it is. A
// message the search across conversations found opens its agent here and is
// gone to the same way, with a mark that fades.

import { createStore, type StoreApi } from "zustand/vanilla";

import type { AgentId, ItemId } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { createFind, type Find } from "@maxhq/shared/find/store";
import { followTimeline, timelineAsk } from "@maxhq/shared/find/timeline";
import type { MessagePlace } from "@maxhq/shared/palette/entries";
import { feedRowFor } from "@maxhq/shared/timeline/output";
import { loadItem } from "@maxhq/shared/timeline/seek";
import type { Timeline } from "@maxhq/shared/timeline/store";

/** The feed row find marks, or null, and a count that goes up each time the feed should go to it. */
export type FeedGoal = {
	readonly row: string | null;
	readonly turn: number;
	/** Where the row goes on screen, from 0 at the top to 1 at the bottom. Near the top without one. */
	readonly at?: number;
};

/** A message a search found, and where in it the words start. */
export type FoundMessage = Pick<MessagePlace, "item" | "position">;

/** Where a row the feed goes to lands on screen: near the top, with some of what came before it. */
export const NEAR_TOP = 0.3;
/** How long a message a search found stays marked, in milliseconds. */
export const MARK_MS = 4_000;
// About as many characters as fill the screen. The words of a longer message
// can be a long way from its top.
const SCREENFUL = 900;

/**
 * Where the row of a found message goes on screen. The list lines up a row
 * taller than the screen by the same share of both, so the share of the
 * text before the words brings them into view.
 */
export const foundAt = (position: number, length: number): number =>
	length <= SCREENFUL ? NEAR_TOP : Math.min(1, Math.max(0, position / length));

/** One agent screen's find. */
export type FeedFind = {
	readonly find: Find;
	readonly goal: StoreApi<FeedGoal>;
	/** Starts asking again as the timeline changes and going to each match. Returns the stop. */
	readonly follow: () => () => void;
	/** Goes to a message and marks it for a moment, or calls `missed` when it can't be reached. */
	readonly goTo: (message: FoundMessage, missed: () => void) => void;
};

export const createFeedFind = (
	source: Pick<DataSource, "findInTimeline">,
	agent: AgentId,
	timeline: Timeline
): FeedFind => {
	const find = createFind(timelineAsk(source, agent));
	const goal = createStore<FeedGoal>(() => ({ row: null, turn: 0 }));
	let stopLoad = () => {};
	let fade: ReturnType<typeof setTimeout> | undefined;
	const clear = () => {
		stopLoad();
		clearTimeout(fade);
		if (goal.getState().row !== null) goal.setState({ row: null });
	};
	const go = (item: ItemId, loaded: () => void, missed: () => void) => {
		stopLoad();
		clearTimeout(fade);
		stopLoad = loadItem(timeline, item, loaded, missed);
	};
	const mark = (item: ItemId, at?: number) =>
		goal.setState(({ turn }) => ({
			row: feedRowFor(timeline.store.getState(), item),
			turn: turn + 1,
			at,
		}));

	const follow = () => {
		const unfollow = followTimeline(find, timeline);
		const unsubscribe = find.store.subscribe((state, before) => {
			if (!state.open || !state.match) return clear();
			if (state.turn === before.turn) return;
			const { item } = state.match;
			// The bar still counts the match when its row can't be reached.
			go(item, () => mark(item), clear);
		});
		return () => {
			unsubscribe();
			unfollow();
			stopLoad();
			clearTimeout(fade);
			find.dispose();
		};
	};

	const goTo = ({ item, position }: FoundMessage, missed: () => void) =>
		go(
			item,
			() => {
				const found = timeline.store.getState().items.get(item);
				mark(item, foundAt(position, found && "text" in found ? found.text.length : 0));
				fade = setTimeout(clear, MARK_MS);
			},
			missed
		);

	return { find, goal, follow, goTo };
};
