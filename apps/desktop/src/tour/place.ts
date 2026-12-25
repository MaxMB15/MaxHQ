// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where the tour's card goes: beside the control it's about, on the first
// side with room for all of it. With no control to point at, or no room
// around it, the card waits at the foot of the sidebar, over New agent,
// where it covers nothing you read or type in, or in the window's corner
// while the sidebar is hidden.

import type { Edges } from "@/lib/place-beside";

export type CardSide = "right" | "left" | "bottom" | "top";

export type CardPlace = {
	readonly left: number;
	readonly top: number;
	/** The side of the control it's on, or null where it waits. */
	readonly side: CardSide | null;
	/** Where the arrow points, along the card's edge from its start. */
	readonly arrow: number;
};

type Size = { readonly width: number; readonly height: number };

/** The room between the control and the card, which the arrow and the ring share. */
const GAP = 16;
/** The room kept free at the window's edges. */
const MARGIN = 12;
/** The room the window's corner leaves for the status bar. */
const FOOT = 36;
/** How near the arrow comes to the card's round corners. */
const ARROW_IN = 18;

const between = (at: number, from: number, to: number): number =>
	Math.max(from, Math.min(at, Math.max(from, to)));

/**
 * The card's place in a window of size `room`. `rest` is the part of the
 * sidebar it can wait in, or null while that's hidden.
 */
export const placeCard = (
	target: Edges | null,
	card: Size,
	room: Size,
	rest: Edges | null
): CardPlace => {
	const waits: CardPlace = {
		left: rest ? rest.left : Math.max(MARGIN, room.width - card.width - MARGIN),
		top: Math.max(MARGIN, (rest ? rest.bottom : room.height - FOOT) - card.height),
		side: null,
		arrow: 0,
	};
	if (!target) return waits;
	const middleX = (target.left + target.right) / 2;
	const middleY = (target.top + target.bottom) / 2;
	const top = between(middleY - card.height / 2, MARGIN, room.height - card.height - MARGIN);
	const left = between(middleX - card.width / 2, MARGIN, room.width - card.width - MARGIN);
	const upright = {
		top,
		arrow: between(middleY - top, ARROW_IN, card.height - ARROW_IN),
	};
	const across = {
		left,
		arrow: between(middleX - left, ARROW_IN, card.width - ARROW_IN),
	};
	const right = target.right + GAP;
	if (right + card.width <= room.width - MARGIN)
		return { ...upright, left: right, side: "right" };
	const before = target.left - GAP - card.width;
	if (before >= MARGIN) return { ...upright, left: before, side: "left" };
	const above = target.top - GAP - card.height;
	if (above >= MARGIN) return { ...across, top: above, side: "top" };
	const under = target.bottom + GAP;
	if (under + card.height <= room.height - MARGIN)
		return { ...across, top: under, side: "bottom" };
	return waits;
};
