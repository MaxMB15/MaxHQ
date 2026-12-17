// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The settings for the worktrees `maxd` makes for agents in folders. A
// device's say where they go and whether settling an agent removes its own.
// A project's, kept by each device, say which of the files git ignores come
// along and which command runs first. `maxd` checks a project's itself and
// says in words what it won't keep.

import type { DeviceId, ProjectId } from "../bindings";
import type { FolderAt } from "../folders/checkout";
import { all, type ViewState } from "../view/replica";
import { deviceName } from "../view/select";
import { isAgentWorktree, type WorktreeKit } from "../workspaces/worktrees";

/** A project's worktree settings as the form holds them. */
export type WorktreeDraft = {
	/** The kinds of file that come along, one on each line. */
	readonly copy: string;
	/** The command that runs first, or empty for none. */
	readonly setup: string;
	/** Whether those files go along with an agent's work to another device. */
	readonly move: boolean;
};

/** The form's fields for settings a device keeps. */
export const worktreeDraftOf = (kit: WorktreeKit): WorktreeDraft => ({
	copy: kit.copy.join("\n"),
	setup: kit.setup ?? "",
	move: kit.move_along,
});

/** The settings the form's fields say. */
export const worktreeKitOf = (draft: WorktreeDraft): WorktreeKit => ({
	copy: draft.copy
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== ""),
	setup: draft.setup.trim() || null,
	move_along: draft.move,
});

/** Whether two projects' worktree settings say the same. */
export const sameKit = (a: WorktreeKit, b: WorktreeKit): boolean =>
	a.setup === b.setup &&
	a.move_along === b.move_along &&
	a.copy.length === b.copy.length &&
	a.copy.every((pattern, i) => pattern === b.copy[i]);

/** The project's checkouts in folders, without the worktrees made of them. */
const checkouts = (view: ViewState, project: ProjectId): FolderAt[] =>
	all(view, "workspace").flatMap((w) =>
		w.project === project && w.location.type === "folder" && !isAgentWorktree(view, w)
			? [{ device: w.device, path: w.location.path }]
			: []
	);

/** One of the project's folders on a device, to ask whether it's a git checkout. */
export const worktreeFolderOn = (
	view: ViewState,
	project: ProjectId,
	device: DeviceId
): FolderAt | null => checkouts(view, project).find((at) => at.device === device) ?? null;

/**
 * The devices that hold one of the project's checkouts in a folder, by
 * name: the ones a worktree can be made on. A container's agents each have
 * one already.
 */
export const worktreeDevices = (view: ViewState, project: ProjectId): DeviceId[] => {
	const devices = checkouts(view, project).map((at) => at.device);
	return [...new Set(devices)].sort((a, b) =>
		deviceName(view, a).localeCompare(deviceName(view, b))
	);
};
