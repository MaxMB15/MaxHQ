// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When an agent's feed follows new output. The feed follows while you're
// at its end and stops the moment your finger moves it, so a reply that
// streams in never pulls the list out from under you. It follows again
// once a drag or fling comes to rest at the end, or you press Latest. The
// end comes from the sizes the scroll view itself reports, padding
// included, not from the rows the list has measured so far, which lag
// behind while a reply grows.

/** How close to the bottom counts as reading the newest rows. */
export const AT_END = 80;

/** What the feed's scroll view last said, and what the feed does with new output. */
export type Follow = {
	/** Whether new output keeps the feed at its end. */
	following: boolean;
	/** Whether a finger, or the fling after it, is moving the feed. */
	touching: boolean;
	/** How far down the feed is, as last reported or last sent there. */
	offset: number;
	/** How far down the scroll view last said it was, to tell a move up. */
	seen: number;
	/** The height of everything in the feed. */
	content: number;
	/** The height of the feed on screen. */
	viewport: number;
};

export const startFollow = (following: boolean): Follow => ({
	following,
	touching: false,
	offset: 0,
	seen: 0,
	content: 0,
	viewport: 0,
});

/** Whether a place in the feed is close enough to its end to count as there. */
export const atEnd = (offset: number, viewport: number, content: number): boolean =>
	offset + viewport >= content - AT_END;

/** Where the scroll view says it is, with the sizes it measured then. */
export type FollowPlace = {
	readonly offset: number;
	readonly viewport: number;
	readonly content: number;
};

/** What the scroll view says, in the order it says it. */
export type FollowEvent =
	| { readonly type: "drag" }
	| { readonly type: "fling" }
	| ({ readonly type: "rest" | "scroll" } & FollowPlace)
	| { readonly type: "content"; readonly height: number }
	| { readonly type: "layout"; readonly height: number }
	| { readonly type: "top" };

/**
 * Applies one event, and says where to scroll the feed so it stays at its
 * end, or null to leave it.
 */
export const followEvent = (follow: Follow, event: FollowEvent): number | null => {
	switch (event.type) {
		case "drag":
		case "fling":
			// Whatever the finger does wins over new output.
			follow.touching = true;
			follow.following = false;
			return null;
		case "rest":
			follow.touching = false;
			follow.offset = event.offset;
			follow.seen = event.offset;
			follow.following = atEnd(event.offset, event.viewport, event.content);
			return null;
		case "scroll": {
			const up = event.offset < follow.seen - 1;
			follow.offset = event.offset;
			follow.seen = event.offset;
			if (follow.touching) return null;
			// Without a finger, reaching the end follows again, as Latest
			// does, and going up away from it stops, as the status bar's tap
			// or a screen reader's scroll do.
			if (atEnd(event.offset, event.viewport, event.content)) follow.following = true;
			else if (up) follow.following = false;
			return null;
		}
		case "top":
			follow.following = false;
			return null;
		case "content":
		case "layout":
			if (event.type === "content") follow.content = event.height;
			else follow.viewport = event.height;
			if (!follow.following || follow.touching) return null;
			return toEnd(follow);
	}
};

/** Follows from now on, and says where the end is, or null before the feed has a height. */
export const toEnd = (follow: Follow): number | null => {
	follow.following = true;
	if (follow.viewport <= 0) return null;
	follow.offset = Math.max(0, follow.content - follow.viewport);
	return follow.offset;
};

/** Stops following, for a jump to a row away from the end. */
export const stopFollow = (follow: Follow): void => {
	follow.following = false;
};
