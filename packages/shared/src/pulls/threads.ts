// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PR's conversation as its viewer shows it: each thread in one place,
// with its replies under it, and the comments that are in none.

import type { PullComment } from "../bindings";

/** Comments that belong together: a thread, or one comment by itself. */
export type CommentThread = {
	/** Its forge's ID, which a reply and resolving name, or null for a comment in none. */
	readonly id: string | null;
	/** Whether it's resolved, or null when it can't be. */
	readonly resolved: boolean | null;
	/** Its comments, oldest first, one at least. */
	readonly comments: readonly [PullComment, ...PullComment[]];
};

/** The conversation's threads, by when each began, given its comments oldest first. */
export const threadsOf = (comments: readonly PullComment[]): CommentThread[] => {
	const threads = new Map<string, [PullComment, ...PullComment[]]>();
	for (const comment of comments) {
		const key = comment.thread ? `thread ${comment.thread.id}` : `comment ${comment.id}`;
		const found = threads.get(key);
		if (found) found.push(comment);
		else threads.set(key, [comment]);
	}
	return [...threads.values()].map((all) => ({
		id: all[0].thread?.id ?? null,
		resolved: all[0].thread?.resolved ?? null,
		comments: all,
	}));
};
