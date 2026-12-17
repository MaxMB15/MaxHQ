// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A worktree for an agent in the sample data: a folder of its own in the
// project of the folder it was started from, named after its branch.

import {
	type AgentWorktree,
	DEFAULT_WORKTREES_FOLDER,
	type Entity,
	type NewWorktree,
} from "../bindings";
import { nameOf } from "../folders/path";

type WorkspaceEntity = Extract<Entity, { entity: "workspace" }>;

/** The worktree `agent` gets, or null when it wouldn't start in a folder. */
export const mockWorktree = (
	asked: NewWorktree,
	agent: string,
	from: Entity | undefined
): { workspace: WorkspaceEntity; branch: string; worktree: AgentWorktree } | null => {
	if (from?.entity !== "workspace" || from.location.type !== "folder") return null;
	const branch = asked.branch ?? `maxhq/${agent}`;
	const repo = from.location.path;
	const path = `${DEFAULT_WORKTREES_FOLDER}/${nameOf(repo)}/${branch.replaceAll("/", "-")}`;
	return {
		branch,
		worktree: { path, repo, setup: null },
		workspace: {
			entity: "workspace",
			id: `ws-worktree-${agent}`,
			project: from.project,
			device: from.device,
			location: { type: "folder", path },
		},
	};
};
