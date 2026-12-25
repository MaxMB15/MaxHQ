// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the New agent form works out for an agent in a git worktree of its
// own, on the desktop and on the phone, apart from drawing it: the folder
// the worktree is made from, whether the switch shows, and what starting
// would send, then how the Branch and Starts from fields show while the
// switch is on.

import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef } from "react";

import type { DeviceId, PullSummary, Workspace } from "../bindings";
import { type FolderAt, useInCheckout } from "../folders/checkout";
import type { FolderCalls } from "../folders/requests";
import type { ViewState } from "../view/replica";

import type { RepoBranches } from "./branch";
import { filledChoices, type LastStarts } from "./last-starts";
import { type Choices, pickChoices, type Plan, planStart, type Resolved } from "./spec";
import {
	folderOf,
	hasRemote,
	workspaceAt,
	type WorktreeBranches,
	worktreeBranches,
	type WorktreeFieldsLook,
	worktreeFieldsLook,
	type WorktreeSwitch,
	worktreeSwitch,
} from "./worktree";

/**
 * Takes a pick into the form's choices, against the view, the last starts
 * and the balancer's pick as they are then. It keeps its identity, so an
 * effect that picks runs once for each change.
 */
export const usePick = (
	view: ViewState,
	balanced: DeviceId | null,
	starts: LastStarts,
	setChoices: Dispatch<SetStateAction<Choices>>
): ((patch: Partial<Choices>) => void) => {
	const latest = useRef({ view, balanced, starts });
	useEffect(() => {
		latest.current = { view, balanced, starts };
	});
	return useCallback(
		(patch) => {
			const { view, balanced, starts } = latest.current;
			setChoices((choices) => {
				const next = { ...choices, ...patch };
				// What the last start fills in counts for where a branch applies.
				const { branch, base } = pickChoices(
					view,
					filledChoices(view, next, starts, balanced),
					{},
					balanced
				);
				return { ...next, branch, base };
			});
		},
		[setChoices]
	);
};

/** The form's part for a worktree, and what starting would send with it. */
export type WorktreeForm = {
	/** The folder the worktree is made from, or null in a container. */
	readonly at: FolderAt | null;
	/** That folder's workspace, when the app knows it. */
	readonly folder: Workspace | undefined;
	readonly tree: WorktreeSwitch;
	readonly plan: Plan;
	/** Whether starting makes a worktree, which takes a while in a big repository. */
	readonly makesTree: boolean;
};

/**
 * The form's part for a worktree. A folder with a remote is a git checkout,
 * and its device says about any other. One that turns out not to be leaves
 * the worktree out of what starting sends.
 */
export const useWorktreeForm = (
	source: Pick<FolderCalls, "listFolder">,
	view: ViewState,
	choices: Choices,
	resolved: Resolved,
	balanced: DeviceId | null
): WorktreeForm => {
	const at = folderOf(resolved);
	const folder = workspaceAt(view, at);
	const remote = hasRemote(view, folder);
	const listed = useInCheckout(source, remote ? null : at);
	const inside = remote || listed;
	const plan = planStart(
		view,
		inside === false ? { ...choices, worktree: false } : choices,
		balanced
	);
	return {
		at,
		folder,
		tree: worktreeSwitch(view, at, inside, choices.worktree === true),
		plan,
		makesTree: plan.ok && plan.spec.worktree != null,
	};
};

/** What the branch fields read of the project's forge and of the folder's checkout. */
export type WorktreeSources = {
	readonly pulls: readonly PullSummary[] | undefined;
	readonly repo: RepoBranches | undefined;
	/** The branches the checkout can compare with, the likeliest first. */
	readonly bases: readonly string[];
};

/**
 * What the Branch and Starts from fields suggest and how they show. Once
 * the branch turns out to be there, it picks an empty start: nothing new
 * starts, and sending a start for a branch that only the remote has would
 * make another under its name. So does one the checkout never fetched:
 * `maxd` fetches what a worktree starts from, not a branch it hasn't heard
 * of, and the list comes from the forge, which can't tell. `onPick` keeps
 * its identity.
 */
export const useWorktreeFields = (
	view: ViewState,
	at: FolderAt,
	workspace: Workspace | undefined,
	{ pulls, repo, bases }: WorktreeSources,
	choices: Choices,
	onPick: (patch: Partial<Choices>) => void
): { readonly known: WorktreeBranches; readonly look: WorktreeFieldsLook } => {
	const project = workspace?.project ?? null;
	const known = useMemo(
		() => worktreeBranches(view, project, at.device, pulls ?? [], repo, bases),
		[view, project, at.device, pulls, repo, bases]
	);
	const look = worktreeFieldsLook(known, choices, bases);
	const drops = look.there && choices.base !== "";
	useEffect(() => {
		if (drops) onPick({ base: "" });
	}, [drops, onPick]);
	return { known, look };
};
