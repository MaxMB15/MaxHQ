// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A message that comes back to the box, from the queue or because you took
// the agent back to it. It goes before what you were typing, with an empty
// line between, so neither is lost. Undoing the rewind takes the message
// out again, but only while the box is just as it was left, since anything
// else is something you wrote. Going back further takes out the message of
// the rewind before by the same rule, and undoing that brings it back.

import { isBlank, normalize, type Segment } from "../pills/draft";

/** The box with a message put back in it. */
export const putBefore = (
	message: readonly Segment[],
	typed: readonly Segment[]
): readonly Segment[] =>
	isBlank({ segments: typed, gitItems: [] })
		? message
		: normalize([...message, { type: "text", text: "\n\n" }, ...typed]);

/**
 * What a message a rewind put back left in the box, and what the box held
 * before. `Box` is what a box holds, plain data: its text with its pills,
 * and on the phone the files in its strip too.
 */
export type Rewound<Box = readonly Segment[]> = {
	readonly left: Box;
	readonly before: Box;
	/** The rewind before it, while the box was still as that one left it. */
	readonly earlier: Rewound<Box> | null;
};

/** Whether the box is still just as the rewind left it. */
export const untouched = <Box>(rewound: Rewound<Box> | null, now: Box): rewound is Rewound<Box> =>
	rewound !== null && JSON.stringify(now) === JSON.stringify(rewound.left);

/** What you typed yourself, without the message the last rewind put back. */
export const typedUnder = <Box>(last: Rewound<Box> | null, now: Box): Box =>
	untouched(last, now) ? last.before : now;

/** What to keep for an undo, once the box that held `before` holds `left`. */
export const rewoundTo = <Box>(
	last: Rewound<Box> | null,
	before: Box,
	left: Box
): Rewound<Box> => ({ left, before, earlier: untouched(last, before) ? last : null });

/** What an undo puts in the box, or null once it isn't as the rewind left it. */
export const takenBack = <Box>(rewound: Rewound<Box> | null, now: Box): Box | null =>
	untouched(rewound, now) ? rewound.before : null;
