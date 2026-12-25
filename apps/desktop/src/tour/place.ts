// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Where the tour's card goes: beside the control it's about, on the first
// side with room for all of it that covers no field you can type in. With no
// control to point at, or no such side, the card waits at the foot of the
// sidebar, over New agent and as wide, or in the window's corner while the
// sidebar is hidden. A side that covers a field comes last.

import { type Edges, overlap } from "@/lib/place-beside";

/** The sides of a control, in the order the card tries them. */
const SIDES = ["right", "left", "top", "bottom"] as const;

export type CardSide = (typeof SIDES)[number];

export type CardPlace = {
	readonly left: number;
	readonly top: number;
	readonly width: number;
	/** The side of the control it's on, or null where it waits. */
	readonly side: CardSide | null;
	/** Where the arrow points, along the card's edge from its start. */
	readonly arrow: number;
};

type Size = { readonly width: number; readonly height: number };

/** The card's size beside a control, and where it waits. */
export type CardSizes = { readonly beside: Size; readonly waiting: Size };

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

const covers = (card: Edges, field: Edges): boolean => {
	const { left, top, right, bottom } = overlap(card, [field]);
	return right > left && bottom > top;
};

// The card on one side of the control, or null without room for all of it.
const onSide = (side: CardSide, target: Edges, card: Size, room: Size): CardPlace | null => {
	const upright = side === "right" || side === "left";
	const middle = upright ? (target.top + target.bottom) / 2 : (target.left + target.right) / 2;
	const across = {
		right: target.right + GAP,
		left: target.left - GAP - card.width,
		top: target.top - GAP - card.height,
		bottom: target.bottom + GAP,
	}[side];
	const [size, deep] = upright ? [card.height, card.width] : [card.width, card.height];
	const [length, depth] = upright ? [room.height, room.width] : [room.width, room.height];
	if (across < MARGIN || across + deep > depth - MARGIN) return null;
	const along = between(middle - size / 2, MARGIN, length - size - MARGIN);
	return {
		...(upright ? { left: across, top: along } : { left: along, top: across }),
		width: card.width,
		side,
		arrow: between(middle - along, ARROW_IN, size - ARROW_IN),
	};
};

/**
 * The card's place in a window of size `room`, which covers none of `fields`
 * if it can. `rest` is the part of the sidebar it can wait in, or null while
 * that's hidden.
 */
export const placeCard = (
	target: Edges | null,
	{ beside, waiting }: CardSizes,
	room: Size,
	rest: Edges | null,
	fields: readonly Edges[] = []
): CardPlace => {
	const waits: CardPlace = {
		left: rest ? rest.left : Math.max(MARGIN, room.width - waiting.width - MARGIN),
		top: Math.max(MARGIN, (rest ? rest.bottom : room.height - FOOT) - waiting.height),
		width: waiting.width,
		side: null,
		arrow: 0,
	};
	const sides = target ? SIDES.flatMap((side) => onSide(side, target, beside, room) ?? []) : [];
	const clear = ({ left, top, width, side }: CardPlace): boolean => {
		const { height } = side ? beside : waiting;
		const card = { left, top, right: left + width, bottom: top + height };
		return !fields.some((field) => covers(card, field));
	};
	return [...sides, waits].find(clear) ?? sides[0] ?? waits;
};
