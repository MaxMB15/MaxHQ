// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where buttons that float by picked text go: beside the text, whole, and
// inside the pane the text is in. The conversation's Add to chat and the
// terminal's Send to agent share it. Everything is in window coordinates,
// in CSS pixels. Menus, popovers and tooltips have a trigger to open from,
// and get their place from the component library instead.

import { type RefObject, useLayoutEffect } from "react";

/** A box by its edges. */
export type Edges = {
	readonly left: number;
	readonly top: number;
	readonly right: number;
	readonly bottom: number;
};

/** The line to sit beside, and how far along it to start. */
export type Anchor = { readonly x: number; readonly top: number; readonly bottom: number };

/** What a floating box sits beside, what it stays inside and how far off the line it is. */
export type Place = { readonly anchor: Anchor; readonly bounds: Edges; readonly gap: number };

/** The room kept free between a floating box and the edge of its bounds. */
const MARGIN = 8;

/** The part of `box` inside every other box. With none, it ends before it starts. */
export const overlap = (box: Edges, others: readonly Edges[]): Edges => {
	let { left, top, right, bottom } = box;
	for (const other of others) {
		left = Math.max(left, other.left);
		top = Math.max(top, other.top);
		right = Math.min(right, other.right);
		bottom = Math.min(bottom, other.bottom);
	}
	return { left, top, right, bottom };
};

/** What's inside an element's borders and scroll bars. */
export const insideOf = (element: Element): Edges => {
	const box = element.getBoundingClientRect();
	const left = box.left + element.clientLeft;
	const top = box.top + element.clientTop;
	return { left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
};

/**
 * What's inside a scroller that nothing floats over, such as the cards over
 * a conversation. Its scroll padding says how far they reach.
 */
export const clearInside = (scroller: Element): Edges => {
	const { left, top, right, bottom } = insideOf(scroller);
	const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(scroller);
	// Without any it reads as "auto".
	return {
		left,
		top: top + (parseFloat(scrollPaddingTop) || 0),
		right,
		bottom: bottom - (parseFloat(scrollPaddingBottom) || 0),
	};
};

/** What's clear inside a scroller and in the window too. */
export const visibleInside = (scroller: Element): Edges =>
	overlap(clearInside(scroller), [
		{ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight },
	]);

// With no room for `size`, the start wins, so a label is cut at its end.
const clamp = (at: number, size: number, from: number, to: number): number =>
	Math.max(from + MARGIN, Math.min(at, to - MARGIN - size));

/**
 * Where a box of `size` goes: under the anchor, or over it where there's no
 * room under it, and moved left when it would pass the right edge.
 */
export const placeBeside = (
	{ anchor, bounds, gap }: Place,
	size: { readonly width: number; readonly height: number }
): { left: number; top: number } => {
	const under = anchor.bottom + gap;
	const over = anchor.top - gap - size.height;
	const noRoomUnder = under + size.height > bounds.bottom - MARGIN;
	const top = noRoomUnder && over >= bounds.top + MARGIN ? over : under;
	return {
		left: clamp(anchor.x, size.width, bounds.left, bounds.right),
		top: clamp(top, size.height, bounds.top, bounds.bottom),
	};
};

/** Puts a fixed or absolute element at `place` before it paints. */
export const usePlaceBeside = (ref: RefObject<HTMLElement | null>, place: Place | null): void => {
	useLayoutEffect(() => {
		const element = ref.current;
		if (!element || !place) return;
		const { style } = element;
		// Left to itself, a box this close to an edge shrinks to the room beside
		// it and breaks its label over lines, so its width comes from its label.
		style.width = "max-content";
		style.maxWidth = `${place.bounds.right - place.bounds.left - 2 * MARGIN}px`;
		const { left, top } = placeBeside(place, element.getBoundingClientRect());
		// A fixed element has no offset parent and counts from the window.
		const from = element.offsetParent?.getBoundingClientRect();
		style.left = `${left - (from?.left ?? 0)}px`;
		style.top = `${top - (from?.top ?? 0)}px`;
	}, [ref, place]);
};
