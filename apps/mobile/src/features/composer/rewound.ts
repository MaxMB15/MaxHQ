// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The phone's box when a message comes back because you took the agent back
// to it, and when undoing that takes it out again. The rules are the shared
// rewound.ts's. Here the box also has its strip of files.

import { type Rewound, rewoundTo, typedUnder, untouched } from "@maxhq/shared/composer/rewound";

import { draftKeys, type PhoneDraft, withRestored } from "./draft";

/**
 * The box with the message before what you typed, and what an undo needs.
 * `last` is what the rewind before this one kept.
 */
export const withRewound = (
	message: PhoneDraft,
	now: PhoneDraft,
	last: Rewound<PhoneDraft> | null
): { readonly draft: PhoneDraft; readonly rewound: Rewound<PhoneDraft> } => {
	const draft = withRestored(message, typedUnder(last, now));
	return { draft, rewound: rewoundTo(last, now, draft) };
};

/**
 * The files the box keeps ready: its own, and while it's just as a rewind
 * left it, the ones an undo brings back with the messages that made way.
 */
export const heldFiles = (
	draft: PhoneDraft,
	rewound: Rewound<PhoneDraft> | null
): ReadonlySet<string> => {
	const keys = draftKeys(draft);
	let held = untouched(rewound, draft) ? rewound : null;
	for (; held !== null; held = held.earlier)
		for (const key of draftKeys(held.before)) keys.add(key);
	return keys;
};
