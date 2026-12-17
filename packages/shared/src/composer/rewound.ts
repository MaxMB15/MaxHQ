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

/** What a message a rewind put back left in the box, and what the box held before. */
export type Rewound = {
	readonly left: readonly Segment[];
	readonly before: readonly Segment[];
	/** The rewind before it, while the box was still as that one left it. */
	readonly earlier: Rewound | null;
};

const untouched = (rewound: Rewound | null, now: readonly Segment[]): rewound is Rewound =>
	rewound !== null && JSON.stringify(now) === JSON.stringify(rewound.left);

/** What you typed yourself, without the message the last rewind put back. */
export const typedUnder = (last: Rewound | null, now: readonly Segment[]): readonly Segment[] =>
	untouched(last, now) ? last.before : now;

/** What to keep for an undo, once the box that held `before` holds `left`. */
export const rewoundTo = (
	last: Rewound | null,
	before: readonly Segment[],
	left: readonly Segment[]
): Rewound => ({ left, before, earlier: untouched(last, before) ? last : null });

/** What an undo puts in the box, or null once it isn't as the rewind left it. */
export const takenBack = (
	rewound: Rewound | null,
	now: readonly Segment[]
): readonly Segment[] | null => (untouched(rewound, now) ? rewound.before : null);
