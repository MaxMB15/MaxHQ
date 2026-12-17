// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, TimelineItem, WorktreeSetup } from "../bindings";
import { waitsForWorktree } from "../agent-limits/actions";
import { agent } from "../test/build";

import { setupOf, setupText, worktreeWaitText } from "./worktree-setup";

const inTree = (setup: WorktreeSetup | null, over: Partial<Agent> = {}) =>
	agent({ id: "a1", worktree: { path: "/trees/fix", repo: "/app", setup }, ...over });

const run = (id: string, ordinal: number, command: string, code: number | null): TimelineItem => ({
	id,
	agent: "a1",
	turn: null,
	parent: null,
	ordinal,
	status: code === null ? "running" : "completed",
	started_at: 1,
	completed_at: null,
	kind: "user_run",
	terminal: `term-${id}`,
	command,
	cwd: "/trees/fix",
	device: "dev-mac",
	private: false,
	process: code === null ? { state: "running" } : { state: "exited", code, signal: null },
	duration_ms: null,
	lines: 0,
	output: "",
	output_truncated: false,
	moved: false,
});

describe("the setup command an agent's view shows", () => {
	it("is the newest run of the project's setup command", () => {
		const items = [
			run("r1", 1, "pnpm install", 1),
			run("r2", 5, "ls", 0),
			run("r3", 4, "pnpm install", 1),
		];
		expect(setupOf(inTree("failed"), "pnpm install", items)).toEqual({
			state: "failed",
			command: "pnpm install",
			card: "r3",
		});
	});

	it("is the first still running once the setting changed, and no run of yours after it ended", () => {
		const items = [run("r1", 1, "make deps", null), run("r2", 2, "top", null)];
		expect(setupOf(inTree("running"), "pnpm install", items)).toEqual({
			state: "running",
			command: "make deps",
			card: "r1",
		});
		expect(setupOf(inTree("failed"), null, items)).toEqual({
			state: "failed",
			command: null,
			card: null,
		});
	});

	it("is nothing once it's over, for an agent with none, and for one you stopped", () => {
		for (const setup of ["done", "skipped", null] as const)
			expect(setupOf(inTree(setup), "pnpm install", [])).toBeNull();
		expect(setupOf(agent({ id: "a2" }), "pnpm install", [])).toBeNull();
		const stopped = inTree("running", { activity: { state: "paused", reason: "by_you" } });
		expect(setupOf(stopped, "pnpm install", [])).toBeNull();
	});

	it("says what runs, or that it failed", () => {
		expect(setupText({ state: "running", command: "pnpm install", card: null })).toBe(
			"Setting up the worktree with pnpm install. The agent starts after."
		);
		expect(setupText({ state: "failed", command: "pnpm install", card: "r1" })).toBe(
			"The worktree's setup command failed: pnpm install"
		);
	});
});

describe("a message that waits for the worktree", () => {
	const held = { id: "maxhq-memory-1" };

	it("says so rather than that it waits for memory", () => {
		expect(waitsForWorktree(held, inTree("running"))).toBe(true);
		expect(worktreeWaitText(inTree("running"))).toBe("Waits for the worktree's setup command");
		// The worktree went when the agent settled, and is being made again.
		expect(waitsForWorktree(held, inTree(null))).toBe(true);
		expect(worktreeWaitText(inTree(null))).toBe("Waits for the agent's worktree");
	});

	it("is one that waits for memory in the line, and one that waits for the turn", () => {
		const line = inTree("done", {
			usage: {
				memory: 0,
				cpu: null,
				processes: 0,
				waiting: { place: 2 },
			} as unknown as Agent["usage"],
		});
		expect(waitsForWorktree(held, line)).toBe(false);
		expect(waitsForWorktree(held, agent({ id: "a2" }))).toBe(false);
		expect(waitsForWorktree({ id: "m1" }, inTree("running"))).toBe(false);
	});
});
