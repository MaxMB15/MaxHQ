// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Keeps an agent's feed at its newest rows while you read them there, as
// follow.ts decides, and says when you've scrolled away so Latest can show.

import { type RefObject, useCallback, useRef, useState } from "react";
import type {
	FlatList,
	LayoutChangeEvent,
	NativeScrollEvent,
	NativeSyntheticEvent,
} from "react-native";

import { awayAfter, type FeedAway, feedAway, type FeedRow } from "@maxhq/shared/timeline/output";

import {
	atEnd,
	type Follow,
	type FollowEvent,
	followEvent,
	startFollow,
	stopFollow,
	toEnd,
} from "./follow";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

const placeOf = ({ nativeEvent: e }: ScrollEvent) => ({
	offset: e.contentOffset.y,
	viewport: e.layoutMeasurement.height,
	content: e.contentSize.height,
});

/**
 * The follow of the feed in `list`, which starts at its end when
 * `following`. Spread `props` on the list.
 */
export const useFeedFollow = (
	list: RefObject<FlatList<FeedRow> | null>,
	rows: readonly FeedRow[],
	following: boolean
) => {
	const state = useRef<Follow | null>(null);
	if (state.current === null) state.current = startFollow(following);
	const [away, setAway] = useState<FeedAway>(null);
	const [rowsThen, setRowsThen] = useState(rows);
	if (rows !== rowsThen) {
		setRowsThen(rows);
		setAway(awayAfter(away, rows));
	}

	const apply = useCallback(
		(event: FollowEvent) => {
			const follow = state.current;
			if (follow === null) return;
			const offset = followEvent(follow, event);
			if (offset !== null) list.current?.scrollToOffset({ offset, animated: false });
		},
		[list]
	);

	/** Scrolls to the end and follows new output from there. */
	const end = useCallback(
		(animated = true) => {
			const follow = state.current;
			if (follow === null) return;
			const offset = toEnd(follow);
			// Before the feed has a height, its first layout takes it there.
			if (offset !== null) list.current?.scrollToOffset({ offset, animated });
		},
		[list]
	);

	/** Stops following, for a jump to a row away from the end. */
	const stop = useCallback(() => {
		if (state.current !== null) stopFollow(state.current);
	}, []);

	const onScroll = (event: ScrollEvent) => {
		const place = placeOf(event);
		apply({ type: "scroll", ...place });
		const follow = state.current;
		// Following, the feed is at its end or a frame away from it.
		const there =
			atEnd(place.offset, place.viewport, place.content) ||
			(follow !== null && follow.following && !follow.touching);
		// Only a change is set. React keeps one that changes nothing for a later
		// render, where it would undo what the change of rows above did.
		const now = feedAway(away, rows, there);
		if (now !== away) setAway(now);
	};

	return {
		away,
		end,
		stop,
		props: {
			onScroll,
			// Often enough that a move up stops the follow before new output lands.
			scrollEventThrottle: 50,
			onScrollBeginDrag: () => apply({ type: "drag" }),
			onScrollEndDrag: (event: ScrollEvent) => apply({ type: "rest", ...placeOf(event) }),
			onMomentumScrollBegin: () => apply({ type: "fling" }),
			onMomentumScrollEnd: (event: ScrollEvent) => apply({ type: "rest", ...placeOf(event) }),
			onScrollToTop: () => apply({ type: "top" }),
			onContentSizeChange: (_width: number, height: number) =>
				apply({ type: "content", height }),
			onLayout: (event: LayoutChangeEvent) =>
				apply({ type: "layout", height: event.nativeEvent.layout.height }),
		},
	};
};
