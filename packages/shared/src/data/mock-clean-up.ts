// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The clean-up of the sample data and of tests. The Mac has worktrees of
// every standing, and any other device's maxd is too old to look for them.
// What you do lasts until the app reloads.

import type {
	CleanUpAnswer,
	CleanUpCall,
	CleanUpList,
	CleanUpReason,
	CleanUpWorktree,
	DeviceId,
} from "../bindings";
import { type CleanUpCalls, removable } from "../clean-up/clean-up";
import type { Result } from "./request-source";
import { MAC } from "./mock-view";

const DAY = 24 * 60 * 60 * 1000;
const REPO = "/Users/robin/code/example-app";

const TOO_OLD: Result<CleanUpAnswer> = { status: "ok", data: { status: "too_old" } };

/** The clean-up calls of a `maxd` from before it cleaned up. */
export const noCleanUp: CleanUpCalls = { cleanUp: async () => TOO_OLD };

/** A finished worktree of the sample repository, with `change` made to it. */
export const sampleWorktree = (
	name: string,
	change: Partial<CleanUpWorktree> = {},
	now = Date.now()
): CleanUpWorktree => ({
	path: `${REPO}/.claude/worktrees/${name}`,
	repo: REPO,
	branch: `fix/${name}`,
	commit: "4be1c0ffee".padEnd(40, "0"),
	standing: "certain",
	landed: { kind: "merged", into: "origin/main" },
	reasons: [],
	changed_at: now - 6 * DAY,
	bytes: 18_400_000_000,
	build_bytes: 17_900_000_000,
	clear_builds: false,
	said_done: false,
	kept: false,
	...change,
});

/** The sample list. */
export const sampleCleanUp = (now = Date.now()): CleanUpList => {
	const with_ = (
		name: string,
		standing: CleanUpWorktree["standing"],
		reasons: CleanUpReason[],
		change: Partial<CleanUpWorktree> = {}
	) => sampleWorktree(name, { standing, reasons, ...change }, now);
	return {
		looked_at: now - 4 * 60 * 1000,
		working: null,
		confirmed: false,
		free: 41_000_000_000,
		worktrees: [
			sampleWorktree("login-timeout", { said_done: true }, now),
			sampleWorktree(
				"search-index",
				{ bytes: 9_100_000_000, build_bytes: 8_800_000_000 },
				now
			),
			with_("export-csv", "suggested", [{ kind: "not_ours" }], {
				path: "/Users/robin/code/example-app-export",
				bytes: 6_300_000_000,
				build_bytes: 6_000_000_000,
			}),
			with_(
				"billing",
				"suggested",
				[{ kind: "ignored_files", names: [".env.local"], more: 0 }],
				{
					bytes: 900_000_000,
					build_bytes: 850_000_000,
				}
			),
			with_("sidebar-1", "look_first", [], {
				landed: { kind: "carried", by: "origin/sidebar-2" },
				bytes: 2_100_000_000,
				build_bytes: 1_900_000_000,
			}),
			with_("dark-mode", "look_first", [{ kind: "changed", files: 3 }], {
				landed: null,
				changed_at: now - 21 * DAY,
				bytes: 12_700_000_000,
				build_bytes: 12_200_000_000,
				clear_builds: true,
				builds: ["node_modules", "target"],
			}),
			with_("checkout-flow", "in_use", [{ kind: "agent", title: "Checkout flow" }], {
				landed: null,
				changed_at: now - 60 * 1000,
				bytes: null,
				build_bytes: null,
			}),
		],
		branches: [
			{
				repo: REPO,
				branches: ["feat/avatars", "fix/typo", "fix/wrap"].map((name) => ({
					name,
					commit: "5ca1ab1e".padEnd(40, "0"),
				})),
			},
		],
		removed: [],
		stayed: [],
	};
};

/** What the list is after `call`, as `maxd` would leave it. */
const after = (list: CleanUpList, call: CleanUpCall, now: number): CleanUpList => {
	const remove = (gone: readonly CleanUpWorktree[], by_itself: boolean): CleanUpList => ({
		...list,
		worktrees: list.worktrees.filter((one) => !gone.includes(one)),
		removed: [
			...gone.map((one) => ({
				id: `${one.path}@${one.commit}`,
				at: now,
				counts_from: now,
				repo: one.repo,
				path: one.path,
				branch: one.branch,
				commit: one.commit,
				bytes: one.bytes,
				by_itself,
				held: true,
				taken: false,
			})),
			...list.removed,
		],
	});
	switch (call.kind) {
		case "list":
			return list;
		case "look_again":
			return { ...list, looked_at: now };
		case "confirm":
			return {
				...remove(
					list.worktrees.filter((one) => one.standing === "certain" && !one.kept),
					true
				),
				confirmed: true,
			};
		case "remove": {
			const paths = new Set(call.worktrees.map((one) => one.path));
			return remove(
				list.worktrees.filter((one) => paths.has(one.path) && removable(one)),
				false
			);
		}
		case "clear_builds":
			return {
				...list,
				worktrees: list.worktrees.map((one) =>
					call.paths.includes(one.path)
						? {
								...one,
								bytes: (one.bytes ?? 0) - (one.build_bytes ?? 0),
								build_bytes: 0,
								clear_builds: false,
								builds: [],
							}
						: one
				),
			};
		case "delete_now":
			return {
				...list,
				removed: list.removed.filter((one) => !call.ids.includes(one.id)),
			};
		case "delete_branches":
			return { ...list, branches: list.branches.filter((one) => one.repo !== call.repo) };
		case "keep":
			return {
				...list,
				worktrees: list.worktrees.map((one) =>
					one.path === call.path || one.repo === call.path
						? { ...one, kept: call.keep }
						: one
				),
			};
		case "bring_back": {
			const back = list.removed.find((one) => one.id === call.id);
			const name = back?.path?.split("/").at(-1);
			return {
				...list,
				removed: list.removed.filter((one) => one !== back),
				worktrees: name
					? [
							...list.worktrees,
							sampleWorktree(
								name,
								{ standing: "in_use", reasons: [{ kind: "recent" }], kept: true },
								now
							),
						]
					: list.worktrees,
			};
		}
	}
};

/** The clean-up calls over the sample list, at the time `now` gives. */
export const mockCleanUp = (now: () => number = Date.now): CleanUpCalls => {
	const lists = new Map<DeviceId, CleanUpList>([[MAC, sampleCleanUp(now())]]);
	return {
		cleanUp: async (device, call) => {
			const list = lists.get(device);
			if (!list) return TOO_OLD;
			const next = after(list, call, now());
			lists.set(device, next);
			return { status: "ok", data: { status: "listed", list: next } };
		},
	};
};
