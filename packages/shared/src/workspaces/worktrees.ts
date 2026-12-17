// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The git worktrees `maxd` makes for agents in folders: which devices make
// them, where each goes and what comes along, and which of a project's
// folders are one, so a new agent or a moved one never lands in another
// agent's by default.

import {
	DEFAULT_COPIED,
	DEFAULT_WORKTREES_FOLDER,
	type DeviceId,
	type ProjectId,
	type ProjectWorktrees,
	type Workspace,
	WORKTREES_SINCE,
} from "../bindings";
import { all, type ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

/** Whether a device's `maxd` makes worktrees for agents, by the protocol its link speaks. */
export const makesWorktrees = (view: ViewState, device: DeviceId): boolean => {
	const protocol = linkForDevice(view, device)?.protocol ?? null;
	return protocol !== null && protocol >= WORKTREES_SINCE;
};

/** The folder a device keeps its worktrees in, as its setting has it. */
export const worktreesFolder = (view: ViewState, device: DeviceId): string =>
	view.tables.device_settings.get(device)?.worktrees?.folder ?? DEFAULT_WORKTREES_FOLDER;

/** What a project's new worktrees get on a device, with the defaults filled in. */
export type WorktreeKit = Required<ProjectWorktrees>;

/** What a project's new worktrees get until you pick something else. */
export const DEFAULT_WORKTREE_KIT: WorktreeKit = {
	copy: [...DEFAULT_COPIED],
	setup: null,
	move_along: false,
};

/** What a project's new worktrees get on a device. */
export const worktreeKitOn = (
	view: ViewState,
	project: ProjectId | null,
	device: DeviceId
): WorktreeKit => {
	const kept =
		project === null
			? undefined
			: all(view, "project_settings").find(
					(s) => s.project === project && s.device === device
				)?.worktrees;
	return {
		copy: kept?.copy ?? DEFAULT_WORKTREE_KIT.copy,
		setup: kept?.setup ?? DEFAULT_WORKTREE_KIT.setup,
		move_along: kept?.move_along ?? DEFAULT_WORKTREE_KIT.move_along,
	};
};

const slashes = (path: string): string => path.replaceAll("\\", "/");

/**
 * Whether a workspace is a worktree `maxd` made for an agent: one an agent
 * says it runs in, or a folder under the one its device keeps them in,
 * since a worktree can outlast its agent. A `~` in that setting stands for
 * a home folder the app doesn't know, so the rest of the path decides.
 */
export const isAgentWorktree = (view: ViewState, workspace: Workspace): boolean => {
	if (workspace.location.type !== "folder") return false;
	const path = slashes(workspace.location.path);
	const folder = slashes(worktreesFolder(view, workspace.device)).replace(/\/+$/u, "");
	const under = folder.startsWith("~/")
		? path.includes(`${folder.slice(1)}/`)
		: path.startsWith(`${folder}/`);
	return (
		under ||
		all(view, "agent").some((agent) => agent.workspace === workspace.id && agent.worktree)
	);
};

/** `workspaces` in their order, but with agents' worktrees after the rest. */
export const worktreesLast = (view: ViewState, workspaces: readonly Workspace[]): Workspace[] => {
	const trees = new Set(workspaces.filter((one) => isAgentWorktree(view, one)));
	return [...workspaces.filter((one) => !trees.has(one)), ...trees];
};
