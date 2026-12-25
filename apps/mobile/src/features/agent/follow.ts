// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// When an agent's feed follows new output. The feed follows while you're
// at its end and stops the moment your finger moves it, so a reply that
// streams in never pulls the list out from under you. It follows again
// once a drag or fling comes to rest at the end, or you press Latest. Only
// the scroll view itself knows where its end is by the time it scrolls, so
// this says when to go there, not how far.

/** How close to the bottom counts as reading the newest rows. */
export const AT_END = 80;

/** What the feed's scroll view last said, and what the feed does with new output. */
export type Follow = {
	/** Whether new output keeps the feed at its end. */
	following: boolean;
	/** Whether a finger, or the fling after it, is moving the feed. */
	touching: boolean;
	/** Where the scroll view last said it was, to tell a move up. */
	seen: Pick<FollowPlace, "offset" | "content">;
};

export const startFollow = (following: boolean): Follow => ({
	following,
	touching: false,
	seen: { offset: 0, content: 0 },
});

/** Whether a place in the feed is close enough to its end to count as there. */
export const atEnd = ({ offset, viewport, content }: FollowPlace): boolean =>
	offset + viewport >= content - AT_END;

/** Where the scroll view says it is, with the sizes it measured then. */
export type FollowPlace = {
	readonly offset: number;
	readonly viewport: number;
	readonly content: number;
};

/** What the scroll view says, in the order it says it. */
export type FollowEvent =
	| { readonly type: "drag" | "fling" | "top" }
	// What's in the feed, or the feed itself, got another height.
	| { readonly type: "size" }
	| ({ readonly type: "rest" | "scroll" } & FollowPlace);

/** Whether the feed is at its end, or a frame away from it, with no finger on it. */
export const followsNow = (follow: Follow): boolean => follow.following && !follow.touching;

/** Applies one event, and says whether the feed goes to its end now. */
export const followEvent = (follow: Follow, event: FollowEvent): boolean => {
	switch (event.type) {
		case "drag":
		case "fling":
			// Whatever the finger does wins over new output.
			follow.touching = true;
			follow.following = false;
			return false;
		case "rest":
			follow.touching = false;
			follow.seen = event;
			follow.following = atEnd(event);
			return false;
		case "scroll": {
			// When something above the screen gets shorter, the feed moves up by
			// itself to keep its place, and that isn't you leaving the end.
			const { offset, content } = follow.seen;
			const up = event.offset < offset - 1 && event.content >= content;
			follow.seen = event;
			if (follow.touching) return false;
			// Without a finger, reaching the end follows again, as Latest
			// does, and going up away from it stops, as the status bar's tap
			// or a screen reader's scroll do.
			if (atEnd(event)) follow.following = true;
			else if (up) follow.following = false;
			return false;
		}
		case "top":
			follow.following = false;
			return false;
		case "size":
			return followsNow(follow);
	}
};
