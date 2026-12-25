// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A PR you had its forge merge by itself, and what became of that. You said
// yes to the commits you saw, so the device that did it for you turns the
// merge off once new ones arrive, and the PR, the bell and a push say so.

import type { MergeWait, MergeWaitId, PullDetail, PullKey, Timestamp } from "../bindings";
import { keyHost, type PullHost } from "../forge/forges";
import { termsFor } from "../forge/terms";
import { t } from "../i18n";
import type { ShownPull } from "../ui/store";
import { all, type ViewState } from "../view/replica";

import { autoMergeText } from "./concerns";
import { samePull } from "./links";

/** The PR's wait, the latest where several devices keep one, or null. */
export const mergeWaitOf = (view: ViewState, key: PullKey): MergeWait | null =>
	all(view, "merge_wait")
		.filter((wait) => samePull(wait.pull, key) && keyHost(wait.pull) === keyHost(key))
		.sort((a, b) => b.at - a.at)[0] ?? null;

/** What became of a merge that waited, or null while it goes on waiting. */
export const mergeWaitText = ({ now, pull }: Pick<MergeWait, "now" | "pull">): string | null => {
	const forge = termsFor(pull).name;
	switch (now.state) {
		case "waiting":
			return null;
		case "turned_off":
			return t("New commits arrived, so {{who}} turned merging off. Turn it on again?", {
				who: now.by_forge ? forge : "MaxHQ",
			});
		case "still_on":
			return t(
				"New commits arrived, and MaxHQ couldn't turn merging off. {{forge}} may merge them. {{reason}}",
				{ forge, reason: now.reason }
			);
		case "merged_unseen":
			return t("{{forge}} merged it with new commits before MaxHQ could turn merging off.", {
				forge,
			});
	}
};

// How long a PR's last read may still say what it said before its wait
// ended, since each device keeps one for a minute.
const READ_LATER_MS = 2 * 60_000;

/** Whether a PR merges by itself, for its viewer. */
export type AutoMergeNow = {
	/** How it does and who said so, or null while it doesn't. */
	readonly on: string | null;
	/** What became of the last time you had it do so, when that needs you. */
	readonly note: string | null;
	/** Whether that holds only for the commits it had then. */
	readonly these: boolean;
};

/** Whether `pr` merges by itself, from how it was read and from its wait, whichever knows later. */
export const autoMergeNow = (view: ViewState, pr: PullDetail, now: Timestamp): AutoMergeNow => {
	const read = autoMergeText(pr);
	const wait = mergeWaitOf(view, pr.summary.key);
	if (!wait) return { on: read, note: null, these: false };
	if (wait.now.state !== "turned_off")
		return { on: read, note: mergeWaitText(wait), these: wait.now.state === "waiting" };
	// On again since, as on the forge itself.
	const again = read !== null && now - wait.changed_at > READ_LATER_MS;
	return again
		? { on: read, note: null, these: false }
		: { on: null, note: mergeWaitText(wait), these: false };
};

/**
 * That having the forge merge a PR is meant for the commits you see, and how
 * far that holds: GitLab turns it off by itself, and on GitHub MaxHQ does
 * once it sees new ones.
 */
export const forTheseCommits = (at: PullHost): string =>
	at.forge === "gitlab"
		? t("New commits turn it off.")
		: t(
				"New commits turn it off, usually within 10 seconds. If their checks pass before that, they merge too."
			);

/** The PR a wait is about, read on the device that watches it. */
export const pullOfWait = ({ pull, device }: Pick<MergeWait, "pull" | "device">): ShownPull => ({
	key: pull,
	device,
});

/** How maxd names a wait where a push names an agent. */
const MERGE_WAIT_PUSH = "merge-wait:";

/** The wait a push is about, or null for a push about anything else. */
export const mergeWaitOfPush = (about: string): MergeWaitId | null =>
	about.startsWith(MERGE_WAIT_PUSH) ? about.slice(MERGE_WAIT_PUSH.length) || null : null;
