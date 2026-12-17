// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Agent, Entity } from "../bindings";
import type { DataSource } from "../data/source";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { forkAfter, forkableTurns } from "./fork";

const viewOf = (over: Partial<Agent> = {}, ...more: Entity[]) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents: [agent({ id: "a1", ...over })],
				devices: [device({ id: "dev-box" })],
				links: [link({ id: "box", name: "devbox", device: "dev-box" })],
				workspaces: [workspace({ id: "w1", device: "dev-box" })],
			}),
			...more,
		],
	});

const sourceOf = (forkAgent: DataSource["forkAgent"]) => ({ forkAgent }) as unknown as DataSource;

describe("which turns fork", () => {
	it("is any of a lead on Claude Code or Codex, and none of another agent", () => {
		expect(forkableTurns(viewOf(), "a1")).toBe("any");
		expect(forkableTurns(viewOf({ vendor: "codex" }), "a1")).toBe("any");
		expect(forkableTurns(viewOf({ vendor: "cursor" }), "a1")).toBe("none");
		expect(forkableTurns(viewOf({ vendor: "acp" }), "a1")).toBe("none");
		expect(forkableTurns(viewOf({ parent: "lead" }), "a1")).toBe("none");
		expect(forkableTurns(viewOf(), "gone")).toBe("none");
	});

	it("is none of the dispatcher", () => {
		const dispatcher = {
			entity: "dispatcher",
			device: "dev-box",
			workspace: "w1",
		} as unknown as Entity;
		expect(forkableTurns(viewOf({}, dispatcher), "a1")).toBe("none");
	});

	it("leaves out the newest turn until it ends", () => {
		for (const activity of [
			{ state: "busy" },
			{ state: "busy_in_subagents" },
			{ state: "needs_input", attention: "ask" },
		] as const)
			expect(forkableTurns(viewOf({ activity }), "a1")).toBe("earlier");
		const waiting: Agent["activity"] = { state: "waiting", on: { kind: "agents", count: 1 } };
		expect(forkableTurns(viewOf({ activity: waiting }), "a1")).toBe("any");
	});
});

describe("forking after a turn", () => {
	it("asks once while the first is on its way", async () => {
		let done: (id: string) => void = () => {};
		const ask = vi.fn(() => new Promise<string>((resolve) => (done = resolve)));
		const source = sourceOf(ask);
		const first = forkAfter(source, viewOf(), "a1", "t1");
		await expect(forkAfter(source, viewOf(), "a1", "t1")).resolves.toBeNull();
		expect(ask).toHaveBeenCalledTimes(1);
		done("a2");
		await expect(first).resolves.toBe("a2");
		void forkAfter(source, viewOf(), "a1", "t1");
		expect(ask).toHaveBeenCalledTimes(2);
	});
});
