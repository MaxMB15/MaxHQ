// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The branches the New agent screen suggests under the branch field.

import { type BranchSuggestion, filterBranches } from "@maxhq/shared/new-agent/branch";

/** How many branches the field suggests under it at once. */
export const SHOWN_BRANCHES = 6;

/**
 * The branches to suggest under the field: the first few that match what's
 * typed, leaving out the one already typed whole.
 */
export const shownBranches = (
	suggestions: readonly BranchSuggestion[],
	typed: string
): BranchSuggestion[] => {
	const name = typed.trim();
	return filterBranches(suggestions, typed)
		.filter((s) => s.name !== name)
		.slice(0, SHOWN_BRANCHES);
};
