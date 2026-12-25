// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The words a Changes view shows, the same on every client: how each file
// changed, why one has no diff, how many there are, and where the branch
// stands against the one it follows.

import { t, formatNumber } from "../i18n";
import type { ChangedFile, Changes, ChangesOf, NoPatch } from "../bindings";
import { FILE_STATUS } from "../pulls/look";
import { patchLines } from "../timeline/diff";
import type { ChangesState } from "./reader";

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

/** Why a file has no diff to show. `ignoreSpace` says whether whitespace was left out of it. */
export const noPatchText = (why: NoPatch, ignoreSpace = false): string =>
	why === "same" && ignoreSpace ? t("Only whitespace changed.") : MISSING[why]();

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
export const comparedWith = (of: ChangesOf, base: string | null): string => {
	if (of.kind === "commit")
		return t("Only commit {{commit}}", { commit: of.id.slice(0, SHORT_ID) });
	return of.kind === "branch" && base !== null
		? t("Compared with {{base}}", { base })
		: t("Compared with the last commit");
};

/** What to say when nothing changed. */
export const nothingChanged = (of: ChangesOf, base: string | null): string => {
	if (of.kind === "commit") return t("This commit changes no files.");
	return of.kind === "branch" && base !== null
		? t("This branch adds nothing to {{base}}.", { base })
		: t("Everything is committed.");
};

// How much of a commit's ID a view shows.
const SHORT_ID = 8;

/** The branch the checkout is on, or the commit while it's on none. */
export const headText = ({ branch, head }: Pick<Changes, "branch" | "head">): string =>
	branch ??
	(head === null
		? t("No branch")
		: t("At commit {{commit}}", { commit: head.slice(0, SHORT_ID) }));

/** The branch the files are compared with, or null for the last commit. */
export const pickedBase = (
	of: ChangesOf,
	changes: Pick<Changes, "base" | "bases"> | null
): string | null =>
	of.kind === "branch" ? (of.base ?? changes?.base ?? changes?.bases[0] ?? null) : null;

/** Why a patch with no lines in it has none. */
export const emptyPatchText = (file: Pick<ChangedFile, "status" | "from">): string => {
	if (file.status === "added") return t("This file is empty.");
	return file.from ? t("Moved without other changes.") : t("Its contents are the same.");
};

/** How many files changed, or 0 until that's known. */
export const changedCount = ({ shown }: Pick<ChangesState, "shown">): number =>
	shown?.kind === "files" ? shown.changes.files_total : 0;

/** What a view says in place of the files. */
export type ChangesNote = {
	readonly text: string;
	/** Whether it's something that reading again may get past. */
	readonly retry: boolean;
};

/**
 * What to say in place of the files: that they're being read, why they
 * can't be, or that nothing changed. Null when there are files to list, and
 * when the repository's settings wait for a yes, which needs more than a
 * line. `device` names the agent's device.
 */
export const changesNote = (
	{ of, shownOf, shown, error }: Pick<ChangesState, "of" | "shownOf" | "shown" | "error">,
	device: string
): ChangesNote | null => {
	if (shown === null)
		return error === null
			? { text: t("Reading the changes…"), retry: false }
			: { text: error, retry: true };
	if (shown.kind === "too_old")
		return {
			text: t("Showing changes needs a newer maxd on {{device}}.", { device }),
			retry: true,
		};
	if (shown.kind === "no_checkout")
		return { text: t("This agent's folder isn't in a git checkout."), retry: true };
	if (shown.kind === "needs_trust" || shown.changes.files.length > 0) return null;
	return { text: nothingChanged(shownOf ?? of, shown.changes.base), retry: false };
};
