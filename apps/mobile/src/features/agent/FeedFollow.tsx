// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where an agent's feed is scrolled to. It stays at its newest rows while
// you read them there, as follow.ts decides, and says when you've scrolled
// away so Latest can show. Further up it stays on the rows you read,
// whatever happens above or below them: the list knows how tall each row
// is, as heights.ts keeps it, and the scroll view makes up for what changes
// above the screen. That holds for a page of earlier rows too, which goes in
// above the row you were at.

import {
	type ComponentProps,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	type FlatList,
	type LayoutChangeEvent,
	type NativeScrollEvent,
	type NativeSyntheticEvent,
	View,
} from "react-native";

import type { Folding } from "@maxhq/shared/timeline/folding";
import { awayAfter, type FeedAway, feedAway, type FeedRow } from "@maxhq/shared/timeline/output";

import { DRAWN_MS, FIRST, type Shown, showRows } from "./earlier";
import { atEnd, type FollowEvent, followEvent, followsNow, startFollow } from "./follow";
import { createRowHeights, type RowHeights } from "./heights";

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;

const placeOf = ({ nativeEvent: e }: ScrollEvent) => ({
	offset: e.contentOffset.y,
	viewport: e.layoutMeasurement.height,
	content: e.contentSize.height,
});

// The first thing on screen keeps its place there.
const KEEP_PLACE = { minIndexForVisible: 0 };

type CellProps = ComponentProps<typeof View> & {
	readonly item: FeedRow;
	readonly index: number;
	readonly children?: ReactNode;
};

/** The list's frame around each row, which notes the row's height, its gap included. */
const cellOf = (heights: RowHeights) => {
	const Cell = ({ item, index, style, onFocusCapture, children }: CellProps) => (
		<View
			style={style}
			onFocusCapture={onFocusCapture}
			onLayout={({ nativeEvent: { layout } }: LayoutChangeEvent) =>
				heights.note(item.id, layout.height, index === 0 ? layout.y : undefined)
			}
		>
			{children}
		</View>
	);
	return Cell;
};

/** Moves a feed: to its end, to one of its rows, or no further. */
export type FeedFollow = ReturnType<typeof useFeedFollow>;

/**
 * The scrolling of the feed of `all`, which starts at its end when
 * `following`. Spread `props` on the list. With `folding`, a turn that ends
 * while you read further up folds once you're back at the end.
 */
export const useFeedFollow = (all: readonly FeedRow[], following: boolean, folding?: Folding) => {
	const list = useRef<FlatList<FeedRow>>(null);
	const follow = useRef(startFollow(following));
	const [heights] = useState(createRowHeights);
	const [Cell] = useState(() => cellOf(heights));
	const [away, setAway] = useState<FeedAway>(null);
	const [shown, setShown] = useState<Shown>({ rows: all, held: 0 });
	if (all !== shown.rows) {
		setShown(showRows(shown, all));
		setAway(awayAfter(away, all));
	}
	const { held } = shown;
	const rows = useMemo(() => (held > 0 ? all.slice(held) : all), [all, held]);
	useEffect(() => {
		if (held === 0) return;
		const timer = setTimeout(() => setShown((now) => ({ ...now, held: 0 })), DRAWN_MS);
		return () => clearTimeout(timer);
	}, [held]);
	useEffect(() => {
		folding?.watchUse(() => !followsNow(follow.current));
	}, [folding]);

	const scrollToEnd = useCallback(
		(animated: boolean) => list.current?.getScrollResponder()?.scrollToEnd({ animated }),
		[]
	);

	// The row the feed goes to, until the list has it and it's been laid out.
	const aim = useRef<{ readonly row: string; readonly at: number } | null>(null);
	const inList = useRef(rows);
	const seek = useCallback(
		(animated: boolean) => {
			if (!aim.current) return;
			const { row, at } = aim.current;
			const index = inList.current.findIndex(({ id }) => id === row);
			if (index < 0) return;
			// One that hasn't been laid out has a guessed place, and is gone to
			// again once it is.
			const known = heights.knows(row);
			if (known) aim.current = null;
			follow.current.following = false;
			list.current?.scrollToIndex({ index, viewPosition: at, animated: animated && known });
		},
		[heights]
	);
	useEffect(() => {
		inList.current = rows;
		seek(false);
	}, [rows, seek]);
	useEffect(() => {
		heights.watch((row) => {
			if (aim.current?.row === row) seek(false);
		});
	}, [heights, seek]);

	const apply = useCallback(
		(event: FollowEvent) => {
			const before = followsNow(follow.current);
			const go = followEvent(follow.current, event);
			if (follow.current.touching || event.type === "top") aim.current = null;
			if (!before && followsNow(follow.current)) folding?.settle();
			if (go) scrollToEnd(false);
		},
		[folding, scrollToEnd]
	);

	/** Scrolls to the end and follows new output from there. */
	const end = useCallback(
		(animated = true) => {
			aim.current = null;
			const before = followsNow(follow.current);
			follow.current.following = true;
			if (!before) folding?.settle();
			scrollToEnd(animated);
		},
		[folding, scrollToEnd]
	);

	/** Stops following, so what opens in the feed leaves it where it is. */
	const stop = useCallback(() => {
		follow.current.following = false;
	}, []);

	/**
	 * Goes to a row, `at` of the way down the screen, from 0 at the top to 1
	 * at the bottom, and stops following.
	 */
	const goTo = useCallback(
		(row: string, at: number, animated = false) => {
			aim.current = { row, at };
			seek(animated);
		},
		[seek]
	);

	const onScroll = (event: ScrollEvent) => {
		const place = placeOf(event);
		apply({ type: "scroll", ...place });
		// Only a change is set. React keeps one that changes nothing for a later
		// render, where it would undo what the change of rows above did.
		const now = feedAway(away, all, atEnd(place) || followsNow(follow.current));
		if (now !== away) setAway(now);
	};

	return {
		away,
		end,
		stop,
		goTo,
		props: {
			ref: list,
			data: rows,
			keyExtractor: (row: FeedRow) => row.id,
			initialNumToRender: FIRST,
			CellRendererComponent: Cell,
			getItemLayout: (_: unknown, index: number) => heights.place(rows, index),
			maintainVisibleContentPosition: KEEP_PLACE,
			onScroll,
			// Often enough that a move up stops the follow before new output lands.
			scrollEventThrottle: 50,
			onScrollBeginDrag: () => apply({ type: "drag" }),
			onScrollEndDrag: (event: ScrollEvent) => apply({ type: "rest", ...placeOf(event) }),
			onMomentumScrollBegin: () => apply({ type: "fling" }),
			onMomentumScrollEnd: (event: ScrollEvent) => apply({ type: "rest", ...placeOf(event) }),
			onScrollToTop: () => apply({ type: "top" }),
			onContentSizeChange: () => apply({ type: "size" }),
			onLayout: () => apply({ type: "size" }),
		},
	};
};
