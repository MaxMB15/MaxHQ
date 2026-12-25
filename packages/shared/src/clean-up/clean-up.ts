// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device could clean up after finished work: the git worktrees of
// the repositories you use on it, whoever made them. `maxd` looks at each
// one and says where it stands and why. Here that turns into the groups,
// the words and the totals that the desktop and the phone show. Nothing
// here decides that a worktree is finished.

import { formatSize } from "../agent-view/format";
import {
	CLEAN_UP_A_DAY,
	CLEAN_UP_SINCE,
	type CleanedUp,
	type CleanUpAnswer,
	type CleanUpCall,
	type CleanUpList,
	type CleanUpPick,
	type CleanUpReason,
	type CleanUpStanding,
	type CleanUpWork,
	type CleanUpWorktree,
	type DeviceId,
	type Timestamp,
} from "../bindings";
import type { Ask, Result } from "../data/request-source";
import { nameOf } from "../folders/path";
import { t } from "../i18n";
import { formatAgo, listInWords, plural } from "../status/format";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import type { CleanUp } from "./settings";

const DAY = 24 * 60 * 60 * 1000;

/** The clean-up calls of a data source. */
export type CleanUpCalls = {
	/**
	 * Lists what `device` could clean up, or cleans some of it up, and
	 * answers with the list as it stands then. Work goes on after the
	 * answer. Answers `too_old` from a `maxd` that can't.
	 */
	readonly cleanUp: (device: DeviceId, call: CleanUpCall) => Promise<Result<CleanUpAnswer>>;
};

/** The clean-up calls, each one request over `ask`. */
export const cleanUpCalls = (ask: Ask): CleanUpCalls => ({
	cleanUp: (device, call) => ask({ kind: "clean_up", device, call }),
});

/** Whether a device's `maxd` cleans up. */
export const cleansUp = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= CLEAN_UP_SINCE;
};

/** What a worktree is called: what its sub-agent was to do, or its folder. */
export const worktreeName = (one: {
	readonly path: string | null;
	readonly title?: string | null;
}): string | null => one.title ?? (one.path === null ? null : nameOf(one.path));

/** Whether you can have MaxHQ remove the worktree. */
export const removable = (one: CleanUpWorktree): boolean =>
	!one.kept && (one.standing === "certain" || one.standing === "suggested");

/** The groups of the list, in order. */
export const CLEAN_UP_GROUPS: readonly CleanUpStanding[] = [
	"certain",
	"suggested",
	"look_first",
	"in_use",
];

/** A group's heading and what it means. `itself` says whether what's certain goes by itself. */
export const groupWords = (
	group: CleanUpStanding,
	itself: boolean
): { readonly title: string; readonly hint: string } => {
	switch (group) {
		case "certain":
			return {
				title: t("Finished"),
				hint: itself
					? t("These go by themselves, a few a day. Their branches stay.")
					: t(
							"MaxHQ made these, or Claude Code for a sub-agent that's done, and nothing in them would be lost. Their branches stay."
						),
			};
		case "suggested":
			return {
				title: t("Finished, up to you"),
				hint: t("These wait for you, each for the reason under it. Their branches stay."),
			};
		case "look_first":
			return {
				title: t("Look first"),
				hint: t(
					"Something in these isn't finished, or MaxHQ can't tell. It never removes them."
				),
			};
		case "in_use":
			return {
				title: t("In use"),
				hint: t("Something works in these, or did lately."),
			};
	}
};

/** One group of the list, largest first. What you keep comes last. */
export const worktreesIn = (list: CleanUpList, group: CleanUpStanding): CleanUpWorktree[] =>
	list.worktrees
		.filter((one) => one.standing === group)
		.sort(
			(a, b) =>
				Number(a.kept) - Number(b.kept) ||
				(b.bytes ?? 0) - (a.bytes ?? 0) ||
				a.path.localeCompare(b.path)
		);

/** Where a worktree's commits are safe, in words. */
export const landedText = (landed: CleanUpWorktree["landed"]): string | null => {
	switch (landed?.kind) {
		case "merged":
			return t("Merged into {{branch}}", { branch: landed.into });
		case "nothing":
			return t("Nothing was ever committed in it");
		case "same":
			return t("{{branch}} has the same changes", { branch: landed.into });
		case "carried":
			return t("Not merged, but {{branch}} carries its commits on", { branch: landed.by });
		case "pull":
			return t("#{{number}} merged", { number: String(landed.number) });
		case undefined:
			return null;
	}
};

/** One thing to know about a worktree, in words. */
export const reasonText = (reason: CleanUpReason): string => {
	switch (reason.kind) {
		case "process":
			return t("{{name}} runs in it", { name: reason.name });
		case "agent":
			return t("The agent {{title}} works in it", { title: reason.title });
		case "unchecked":
			return reason.what === "processes"
				? t("Couldn't check what's running: {{reason}}", { reason: reason.reason })
				: t("Couldn't check which agents work in it: {{reason}}", {
						reason: reason.reason,
					});
		case "locked":
			return reason.reason
				? t("Locked in git: {{reason}}", { reason: reason.reason })
				: t("Locked in git");
		case "recent":
			return t("Changed or used lately");
		case "changed":
			return t("{{files}} not committed", { files: plural(reason.files, "file") });
		case "hidden":
			return t("Git was told to ignore changes to {{files}}", {
				files: plural(reason.files, "file"),
			});
		case "under_way":
			return t("A merge or rebase isn't finished");
		case "not_merged":
			return t("{{commits}} not merged", { commits: plural(reason.commits, "commit") });
		case "no_branch":
			return t("{{commits}} on no branch here", {
				commits: plural(reason.commits, "commit"),
			});
		case "holds":
			return t("Another repository or worktree is in {{names}}", {
				names: listInWords(reason.names),
			});
		case "unknown":
			return t("MaxHQ couldn't tell: {{reason}}", { reason: reason.reason });
		case "ignored_files":
			return lostText(reason.names, reason.more);
		case "pull_open":
			return t("#{{number}} is still open", { number: String(reason.number) });
		case "pull_closed":
			return t("#{{number}} was closed without merging", { number: String(reason.number) });
		case "stashed":
			return t("Changes are stashed on its branch. The stash stays.");
		case "lock_left":
			return t("Locked by an agent that's gone");
		case "no_remote":
			return t("No remote has its main branch, so its commits are only on this device");
		case "not_ours":
			return t("MaxHQ can't tell who made it and why, so it waits for you");
		case "agent_deleted":
			return t("Its agent was deleted without it");
		case "session_lately":
			return t("The Claude session that made it was at work lately");
		case "settled":
			return t("The settled agent {{title}} gets it back only while MaxHQ keeps it", {
				title: reason.title,
			});
	}
};

/** The ignored files that would go with a worktree. */
const lostText = (names: readonly string[], more: number): string =>
	more > 0
		? t("Only here: {{names}} and {{count, number}} more", {
				names: names.join(", "),
				count: more,
			})
		: t("Only here: {{names}}", { names: listInWords(names) });

/** Everything to say about a worktree, one line each. */
export const worktreeLines = (one: CleanUpWorktree): string[] => [
	...[landedText(one.landed)].filter((line) => line !== null),
	...one.reasons.map(reasonText),
	...(one.said_done ? [t("An agent said it's done with it")] : []),
];

/** What a worktree takes and when it was last used, such as "12.4 GB, last used 5 days ago". */
export const worktreeFacts = (one: CleanUpWorktree, now: Timestamp): string => {
	const changed = t("last used {{ago}}", { ago: formatAgo(one.changed_at, now) });
	if (one.bytes === null) return changed;
	const built = one.build_bytes ?? 0;
	return built >= 1_000_000
		? t("{{size}}, {{built}} of it build folders, {{changed}}", {
				size: formatSize(one.bytes),
				built: formatSize(built),
				changed,
			})
		: t("{{size}}, {{changed}}", { size: formatSize(one.bytes), changed });
};

/** Something with a size, once that's measured. */
type Sized = { readonly bytes: number | null };

/** The bytes of some worktrees, those that were measured. */
export const bytesOf = (worktrees: readonly Sized[]): number =>
	worktrees.reduce((sum, one) => sum + (one.bytes ?? 0), 0);

/** What's ready to go, in a line, such as "31 worktrees, about 84.2 GB". */
export const waitingText = (list: CleanUpList): string => {
	const ready = list.worktrees.filter(removable);
	if (ready.length === 0) {
		return list.looked_at === null ? t("Not looked yet") : t("Nothing to clean up");
	}
	return sumText(ready);
};

/** How many worktrees and what they take, once that's measured. */
export const sumText = (worktrees: readonly Sized[]): string => {
	const count = plural(worktrees.length, "worktree");
	const bytes = bytesOf(worktrees);
	return bytes > 0
		? t("{{worktrees}}, about {{size}}", { worktrees: count, size: formatSize(bytes) })
		: count;
};

/** What a device is doing now, or null when nothing. */
export const workText = (work: CleanUpWork | null): string | null => {
	if (work === null) return null;
	const far = { done: work.done, total: work.total };
	const counts = work.total > 0;
	switch (work.what) {
		case "looking":
			return counts ? t("Looking, {{done}} of {{total}}", far) : t("Looking");
		case "measuring":
			return counts ? t("Measuring, {{done}} of {{total}}", far) : t("Measuring");
		case "removing":
			return counts ? t("Removing, {{done}} of {{total}}", far) : t("Removing");
	}
};

/** The worktrees to remove, as the list showed them. */
export const picksOf = (worktrees: readonly CleanUpWorktree[]): CleanUpPick[] =>
	worktrees.map(({ path, commit, reasons }) => ({ path, commit, reasons }));

/** The ignored files that go with these worktrees and are nowhere else, by worktree. */
const lostWith = (worktrees: readonly CleanUpWorktree[]): string[] =>
	worktrees.flatMap((one) =>
		one.reasons.flatMap((reason) =>
			reason.kind === "ignored_files"
				? [`${worktreeName(one)}: ${lostText(reason.names, reason.more)}`]
				: []
		)
	);

/** What to ask before these worktrees go, with each file that's nowhere else. Each is held for `days`. */
export const removeQuestion = (worktrees: readonly CleanUpWorktree[], days: number) => {
	const lost = lostWith(worktrees);
	return {
		title: t("Remove {{worktrees}}?", { worktrees: sumText(worktrees) }),
		detail: t(
			"MaxHQ looks at each again first, and one that changed stays. It keeps the others whole for {{days}}, and Removed lately brings one back with every file in it. Their branches stay.",
			{ days: plural(days, "day") }
		),
		action: t("Remove"),
		...(lost.length > 0
			? {
					lines: {
						label: t("Files that are nowhere else"),
						items: lost,
						note: t("After {{days}} these are gone for good.", {
							days: plural(days, "day"),
						}),
					},
				}
			: {}),
	};
};

/** The removed worktrees a device still holds. They take disk until they're deleted for good. */
export const heldIn = (list: CleanUpList): CleanedUp[] => list.removed.filter((one) => one.held);

/** What to ask before held worktrees are deleted for good. */
export const deleteQuestion = (held: readonly CleanedUp[]) => ({
	title: t("Delete {{worktrees}} for good?", { worktrees: sumText(held) }),
	detail: t(
		"Everything in them goes now, also files that were never committed. Nothing brings them back after this. Their branches stay."
	),
	action: t("Delete"),
	lines: {
		label: t("Worktrees"),
		items: held.map((one) => one.path ?? one.id),
		note: "",
	},
});

/** What deletes held worktrees for good. */
export const deleteCall = (held: readonly CleanedUp[]): CleanUpCall => ({
	kind: "delete_now",
	ids: held.map((one) => one.id),
});

/** What says yes to the list on screen, or null before there's one. */
export const confirmCall = (list: CleanUpList): CleanUpCall | null =>
	list.looked_at === null ? null : { kind: "confirm", looked_at: list.looked_at };

/** What to ask before what's certain may go by itself. */
export const confirmQuestion = (list: CleanUpList, shown: CleanUp) => ({
	title: t("Let finished worktrees go by themselves?"),
	detail: t(
		"Under Finished now: {{worktrees}}. They go from today, {{most, number}} a day at most, the ones left alone the longest first. So does any other worktree that MaxHQ made, or Claude Code for a sub-agent, once its work is merged, nothing in it would be lost and nothing used it for {{days}}. The bell names each one, and MaxHQ keeps it for {{kept}}. You can bring it back, and it comes back by itself when its agent or session goes on. The rest always waits for you, and build folders are cleared only when you say so.",
		{
			worktrees: sumText(worktreesIn(list, "certain").filter(removable)),
			most: CLEAN_UP_A_DAY,
			days: plural(shown.after_days, "day"),
			kept: plural(shown.hold_days, "day"),
		}
	),
	action: t("Turn on"),
});

/** What to ask before a worktree's build folders are deleted, which nothing brings back. */
export const clearQuestion = (one: CleanUpWorktree) => ({
	title: t("Clear the build folders of {{name}}?", { name: worktreeName(one) }),
	detail: t(
		"MaxHQ deletes them now, and nothing brings them back. An install and a build make most of what's in them again. What you or an agent changed or kept there is gone, such as a package patched by hand or a result. Everything else in the worktree stays."
	),
	action: t("Clear"),
	lines: {
		label: t("Deleted for good"),
		items: one.builds ?? [],
		note: one.build_bytes
			? t("About {{size}} in all.", { size: formatSize(one.build_bytes) })
			: "",
	},
});

/** What was removed, as a row under Removed lately: when, what it takes, and when it goes for good. */
export const removedText = (one: CleanedUp, shown: CleanUp, now: Timestamp): string => {
	const ago = formatAgo(one.at, now);
	const when = one.by_itself
		? t("Went by itself {{ago}}", { ago })
		: t("Removed {{ago}}", { ago });
	const gone = one.bytes ? t("{{when}}, {{size}}", { when, size: formatSize(one.bytes) }) : when;
	if (!one.held) return gone;
	if (one.stuck)
		return t("{{gone}}. Not all of it could be deleted: {{reason}}", {
			gone,
			reason: one.stuck,
		});
	if (one.turned_up?.length)
		return t("{{gone}}. New in it since MaxHQ last looked: {{names}}", {
			gone,
			names: listInWords(one.turned_up),
		});
	if (one.taken) return t("{{gone}}. Something else is in its place now.", { gone });
	if (one.waits) return t("{{gone}}. It's still here: {{reason}}", { gone, reason: one.waits });
	// Turned off, a device deletes nothing by itself, nor before the bell
	// named what went without you asking.
	if (shown.mode === "off" || !one.counts_from) return gone;
	const left = Math.ceil((one.counts_from + shown.hold_days * DAY - now) / DAY);
	return left > 0
		? t("{{gone}}, deleted for good in {{days}}", { gone, days: plural(left, "day") })
		: t("{{gone}}, deleted for good soon", { gone });
};
