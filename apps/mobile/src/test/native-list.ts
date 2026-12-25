// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// React Native's own list on a made-up scroll view, for tests of how a feed
// scrolls. The list decides which rows it draws and how much blank space it
// keeps for the others, as on a phone. This stands in for the native side:
// it lays the rows out with the heights the test gives them, keeps the top
// of the screen in place when the list asks for that, and reports sizes and
// scrolls a few milliseconds later. Run it on fake timers.

import VirtualizedList from "@react-native/virtualized-lists/Lists/VirtualizedList";
import { createElement, type ReactElement } from "react";
import { vi } from "vitest";

/** How long the native side takes to report a layout or a scroll. */
const REPORT_MS = 8;

export type Row = { readonly id: string };
type Box = { readonly top: number; readonly height: number };
type Drawn = ReactElement<{
	readonly style?: { readonly height: number };
	readonly item?: Row;
	readonly index?: number;
}>;

export type NativeListOptions = {
	readonly rows: readonly Row[];
	/** How tall a row is drawn. */
	readonly heightOf: (row: Row) => number;
	readonly viewport: number;
	/** Where the first row starts, under the list's header. */
	readonly top?: number;
	/** What the feed gives the list beside its rows. */
	readonly props?: Record<string, unknown>;
	/** A row was laid out. */
	readonly onRow?: (row: Row, box: Box, index: number) => void;
	readonly onSize?: () => void;
};

export const nativeList = (options: NativeListOptions) => {
	const { heightOf, viewport, top = 26, onRow, onSize } = options;
	let rows = options.rows;
	let boxes = new Map<string, Box>();
	let content = 0;
	let offset = 0;
	let changes = 0;

	const propsOf = () => ({
		data: rows,
		getItem: (data: readonly Row[], index: number) => data[index],
		getItemCount: (data: readonly Row[]) => data.length,
		keyExtractor: (row: Row) => row.id,
		renderItem: () => null,
		initialNumToRender: 24,
		ListHeaderComponent: createElement("header"),
		...options.props,
	});
	const list = new VirtualizedList(propsOf());
	const keeps = "maintainVisibleContentPosition" in propsOf();

	const scrolled = () => {
		const event = {
			timeStamp: Date.now(),
			nativeEvent: {
				contentOffset: { x: 0, y: offset },
				contentSize: { width: 390, height: content },
				layoutMeasurement: { width: 390, height: viewport },
				zoomScale: 1,
			},
		};
		setTimeout(() => list._onScroll(event), REPORT_MS / 2);
	};
	const scrollTo = (to: number) => {
		const next = Math.max(0, Math.min(to, content - viewport));
		if (next === offset) return;
		offset = next;
		scrolled();
	};

	const lay = (cells: readonly Drawn[]) => {
		const before = boxes;
		const drawn: [Row, Box, number][] = [];
		boxes = new Map();
		let y = top;
		for (const cell of cells) {
			const key = String(cell.key);
			if (key.startsWith("$header") || key.startsWith("$footer")) continue;
			const { style, item, index } = cell.props;
			const box = { top: y, height: item ? heightOf(item) : (style?.height ?? 0) };
			boxes.set(key, box);
			y += box.height;
			const was = before.get(key);
			if (item && (was?.top !== box.top || was.height !== box.height))
				drawn.push([item, box, index ?? 0]);
		}
		for (const key of before.keys()) if (!boxes.has(key)) list._onCellUnmount(key);
		const grew = y !== content;
		content = y;
		if (!grew && drawn.length === 0) return;
		changes++;
		// As the scroll view does, the first thing on screen, blank space
		// included, keeps its place there.
		const held = [...before].find(([, box]) => box.top + box.height > offset);
		const now = held && boxes.get(held[0]);
		const moved = keeps && held && now ? now.top - held[1].top : 0;
		const to = Math.max(0, Math.min(offset + moved, content - viewport));
		if (to !== offset) {
			offset = to;
			scrolled();
		}
		setTimeout(() => {
			for (const [row, box, index] of drawn) {
				onRow?.(row, box, index);
				const layout = { x: 0, y: box.top, width: 362, height: box.height };
				if (!list.props.getItemLayout)
					list._onCellLayout({ nativeEvent: { layout } }, row.id, index);
			}
			if (!grew) return;
			list._onContentSizeChange(390, content);
			onSize?.();
		}, REPORT_MS);
	};

	// What React does for the list: one render for the changes that came in together.
	type State = VirtualizedList["state"];
	let waiting: ((state: State, props: VirtualizedList["props"]) => State | null)[] = [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	const draw = (first = false) => {
		timer = undefined;
		const props = propsOf();
		const was = { props: list.props, state: list.state };
		let state = was.state;
		for (const change of waiting) state = { ...state, ...change(state, props) };
		waiting = [];
		state = VirtualizedList.getDerivedStateFromProps(props, state);
		const same = Object.entries(state).every(([key, value]) => was.state[key] === value);
		if (!first && same && was.props.data === props.data) return;
		list.state = state;
		list.props = props;
		const scroller = list.render().props.children as ReactElement<{ children: Drawn[] }>;
		lay(scroller.props.children.flat());
		if (!first) list.componentDidUpdate(was.props);
	};
	const soon = () => (timer ??= setTimeout(() => draw(), 0));
	list.updater = {
		enqueueSetState: (_: unknown, change: State | (typeof waiting)[number]) => {
			waiting.push(typeof change === "function" ? change : () => change);
			soon();
		},
	};
	list.context = null;
	draw(true);
	list._captureScrollRef({ scrollTo: ({ y }: { y: number }) => scrollTo(y) });
	list._onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: viewport } } });

	return {
		scrollTo,
		scrollToEnd: () => scrollTo(content),
		/** The height of everything in the list. */
		content: () => content,
		/** Where a row is on screen, from the top, or null while it isn't drawn. */
		onScreen: (id: string) => {
			const box = boxes.get(id);
			return box ? box.top - offset : null;
		},
		/** The first row whose top is on screen. */
		firstRow: () =>
			[...boxes].find(([id, box]) => !id.startsWith("$") && box.top >= offset)?.[0] ?? "",
		setRows: (next: readonly Row[]) => {
			rows = next;
			soon();
		},
		/** Lays out again after a row got another height. */
		resized: () => {
			const scroller = list.render().props.children as ReactElement<{ children: Drawn[] }>;
			lay(scroller.props.children.flat());
		},
		/** Runs `ms` and says how often the layout changed meanwhile. */
		run: (ms: number) => {
			const before = changes;
			vi.advanceTimersByTime(ms);
			return changes - before;
		},
	};
};
