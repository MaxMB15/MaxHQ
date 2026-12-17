// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity, NewWorktree } from "../bindings";
import { mockSource } from "./mock-source";
import { mockWorktree, UNTRUSTED_WORKSPACE } from "./mock-worktrees";
import type { ActionResult, DataSource } from "./source";

const folder: Entity = {
	entity: "workspace",
	id: "ws-1",
	project: "project-1",
	device: "dev-1",
	location: { type: "folder", path: "/Users/me/code/app" },
};

const FOLDER = "~/.maxhq/worktrees";

describe("mockWorktree", () => {
	it("puts the agent in a folder of its own in the same project", () => {
		const asked = { branch: "fix/login", base: null, trusted: null };
		expect(mockWorktree(asked, "agent-1", folder, FOLDER)).toEqual({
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
		expect(mockWorktree(asked, "agent-1", folder, FOLDER)?.branch).toBe("maxhq/agent-1");
		expect(mockWorktree(asked, "agent-1", undefined, FOLDER)).toBeNull();
	});
});

describe("the sample's worktrees", () => {
	const STEP = 1;
	const start = async (worktree: Partial<NewWorktree> = {}, workspace = "ws-mac-maxhq") => {
		const source = mockSource({ tick: false, stepMs: STEP });
		const spec = {
			vendor: "claude" as const,
			account: "acct-claude-mac",
			place: { type: "workspace" as const, workspace },
			model: null,
			permission: null,
			title: "Fix it",
			first: { text: "Fix the login", attachments: [] },
			branch: null,
			worktree: { branch: null, base: null, trusted: null, ...worktree },
		};
		return { source, spec };
	};
	const agentIn = async (source: DataSource, id: string) => {
		const { entities } = await source.snapshot();
		const found = entities.find((e) => e.entity === "agent" && e.id === id);
		return found?.entity === "agent" ? found : undefined;
	};
	const startedId = (result: ActionResult) => {
		if (result.status !== "ok" || result.data.status !== "started") throw Error("not started");
		return result.data.agent;
	};

	it("asks about a repository's own git settings until you send their token", async () => {
		const { source, spec } = await start({}, UNTRUSTED_WORKSPACE);
		const asked = await source.startAgent(spec);
		if (asked.status !== "ok" || asked.data.status !== "worktree_needs_trust")
			throw Error("didn't ask");
		expect(asked.data.settings).not.toHaveLength(0);
		const trusted = { ...spec.worktree, trusted: asked.data.token };
		expect(startedId(await source.startAgent({ ...spec, worktree: trusted }))).toBeTruthy();
	});

	it("holds the agent while its setup command runs, and lets it go", async () => {
		const { source, spec } = await start();
		await source.setProjectWorktrees("dev-mac", "proj-maxhq", {
			copy: [],
			setup: "pnpm dev",
		});
		const id = startedId(await source.startAgent(spec));
		expect((await agentIn(source, id))?.worktree?.setup).toBe("running");
		expect(await source.startNow(id)).toEqual({ status: "ok", data: { status: "done" } });
		expect((await agentIn(source, id))?.worktree?.setup).toBe("skipped");
	});

	it("says when its setup command failed", async () => {
		const { source, spec } = await start();
		await source.setProjectWorktrees("dev-mac", "proj-maxhq", {
			copy: [],
			setup: "no-such-command",
		});
		const id = startedId(await source.startAgent(spec));
		await expect
			.poll(async () => (await agentIn(source, id))?.worktree?.setup, { timeout: 5_000 })
			.toBe("failed");
	});

	it("keeps a worktree that has work in it or another agent, and removes one that has neither", async () => {
		const { source, spec } = await start();
		const worked = startedId(await source.startAgent(spec));
		expect(await source.deleteAgent(worked, true)).toMatchObject({
			data: {
				status: "worktree_kept",
				reason: "It has changes or commits that aren't pushed.",
			},
		});
		const idle = startedId(await source.startAgent({ ...spec, first: null }));
		const place = (await agentIn(source, idle))!.workspace;
		expect(await source.deleteAgent(idle, true)).toEqual({
			status: "ok",
			data: { status: "done" },
		});
		const { entities } = await source.snapshot();
		expect(entities.some((e) => e.entity === "workspace" && e.id === place)).toBe(false);
	});
});
