// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { mockWorktree } from "./mock-worktrees";

const folder: Entity = {
	entity: "workspace",
	id: "ws-1",
	project: "project-1",
	device: "dev-1",
	location: { type: "folder", path: "/Users/me/code/app" },
};

describe("mockWorktree", () => {
	it("puts the agent in a folder of its own in the same project", () => {
		const asked = { branch: "fix/login", base: null, trusted: null };
		expect(mockWorktree(asked, "agent-1", folder)).toEqual({
			branch: "fix/login",
			worktree: {
				path: "~/.maxhq/worktrees/app/fix-login",
				repo: "/Users/me/code/app",
				setup: null,
			},
			workspace: {
				...folder,
				id: "ws-worktree-agent-1",
				location: { type: "folder", path: "~/.maxhq/worktrees/app/fix-login" },
			},
		});
	});

	it("names a branch when you don't, and makes none outside a folder", () => {
		const asked = { branch: null, base: null, trusted: null };
		expect(mockWorktree(asked, "agent-1", folder)?.branch).toBe("maxhq/agent-1");
		expect(mockWorktree(asked, "agent-1", undefined)).toBeNull();
	});
});
