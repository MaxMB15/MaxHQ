// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words a Changes view shows, the same on every client: how each file
// changed, why one has no diff, how many there are, and where the branch
// stands against the one it follows.

import { t, formatNumber } from "../i18n";
import type { ChangedFile, Changes, ChangesOf, NoPatch } from "../bindings";
import { FILE_STATUS } from "../pulls/look";
import { patchLines } from "../timeline/diff";

/** A patch longer than this many lines waits for a click, since drawing it takes a while. */
export const LONG_PATCH = 1_000;

/** How a file changed, in words. A conflict comes first, since it needs you. */
export const changeStatus = (file: Pick<ChangedFile, "conflict" | "status">): string =>
	file.conflict ? t("Conflict") : FILE_STATUS[file.status];

const MISSING: Record<NoPatch, () => string> = {
	binary: () => t("This file isn't text, so it has no diff."),
	too_long: () => t("This file's diff is too long to show."),
	same: () => t("This file no longer differs."),
};

/** Why a file has no diff to show. */
export const noPatchText = (why: NoPatch): string => MISSING[why]();

/** How many files changed, such as "3 files". */
export const filesText = (count: number): string =>
	t("{{countText}} files", { count, countText: formatNumber(count) });

/** How many lines a patch has to draw. */
export const patchLength = (patch: string): number => patchLines(patch).length;

const commits = (count: number): string =>
	t("{{countText}} commits", { count, countText: formatNumber(count) });

/**
 * Where the branch stands against the one it follows, as far as the
 * checkout knows, or null on no branch at all.
 */
export const standing = (
	changes: Pick<Changes, "branch" | "head" | "upstream" | "ahead" | "behind" | "unpushed">
): string | null => {
	const { branch, head, upstream, ahead, behind, unpushed } = changes;
	if (head === null) return t("No commits yet");
	if (upstream === null) {
		if (unpushed > 0) return t("{{count, number}} unpushed commit", { count: unpushed });
		return branch === null ? null : t("Follows no remote branch");
	}
	if (ahead > 0 && behind > 0)
		return t("{{ahead}} ahead of {{upstream}} and {{behind}} behind", {
			ahead: commits(ahead),
			behind: formatNumber(behind),
			upstream,
		});
	if (ahead > 0)
		return t("{{commits}} ahead of {{upstream}}", { commits: commits(ahead), upstream });
	if (behind > 0)
		return t("{{commits}} behind {{upstream}}", { commits: commits(behind), upstream });
	return t("Level with {{upstream}}", { upstream });
};

/** What the files are compared with, in a few words. */
export const comparedWith = (of: ChangesOf, base: string | null): string =>
	of.kind === "branch" && base !== null
		? t("Compared with {{base}}", { base })
		: t("Compared with the last commit");

/** What to say when nothing changed. */
export const nothingChanged = (of: ChangesOf, base: string | null): string =>
	of.kind === "branch" && base !== null
		? t("This branch adds nothing to {{base}}.", { base })
		: t("Everything is committed.");
