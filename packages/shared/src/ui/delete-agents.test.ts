// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Agent } from "../bindings";
import type { ActionResult } from "../data/source";
import { agent, entities, MIN, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { agentAfterDelete, deletableAgents, deleteAgents, deleteQuestion } from "./delete-agents";

const held = (over: Partial<Agent> & { id: string }) => agent({ control: "held", ...over });

const view = applySnapshot({
	seq: 1,
	entities: entities({
		projects: [project("p-a", "Alpha"), project("p-b", "Beta")],
		workspaces: [
			workspace({ id: "w-a", project: "p-a" }),
			workspace({ id: "w-a2", project: "p-a" }),
			workspace({ id: "w-b", project: "p-b" }),
		],
		agents: [
			held({ id: "a1", workspace: "w-a", last_activity_at: NOW - 3 * MIN }),
			held({ id: "a2", workspace: "w-a2", last_activity_at: NOW - MIN }),
			held({ id: "a3", workspace: "w-a", last_activity_at: NOW - 2 * MIN }),
			held({ id: "a-sub", workspace: "w-a", parent: "a1" }),
			agent({ id: "a-terminal", workspace: "w-a", last_activity_at: NOW - 9 * MIN }),
			held({ id: "b1", workspace: "w-b" }),
		],
	}),
});

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

describe("deleting agents", () => {
	it("takes only the leads MaxHQ holds", () => {
		const ids = ["a1", "a-sub", "a-terminal", "gone", "b1"];
		expect(deletableAgents(view, ids).map((a) => a.id)).toEqual(["a1", "b1"]);
	});

	it("names the agent when there's one, and counts them when there are more", () => {
		const [a1, b1] = deletableAgents(view, ["a1", "b1"]);
		expect(deleteQuestion([a1!]).title).toBe('Delete agent "a1"?');
		expect(deleteQuestion([a1!, b1!]).title).toBe("Delete 2 agents?");
	});

	it("names what still runs in their terminals, which the delete stops", () => {
		const [a1] = deletableAgents(view, ["a1"]);
		expect(deleteQuestion([a1!]).detail).not.toContain("terminal");
		expect(deleteQuestion([a1!], ["pnpm dev", "cargo watch"]).detail).toBe(
			"MaxHQ stops it and won't show it again. Its folder and its CLI's transcript stay. " +
				"Deleting also stops what still runs in a terminal: pnpm dev and cargo watch."
		);
	});

	it("deletes one after another, past a failure, and says what went wrong", async () => {
		const asked: string[] = [];
		const deleteAgent = vi.fn(async (id: string): Promise<ActionResult> => {
			asked.push(id);
			if (id === "a3") throw new Error("lost the connection");
			return id === "a2"
				? { status: "ok", data: { status: "refused", reason: "the device said no" } }
				: DONE;
		});
		const agents = deletableAgents(view, ["a1", "a2", "a3", "b1"]);
		const outcome = await deleteAgents({ deleteAgent }, agents);
		expect(asked).toEqual(["a1", "a2", "a3", "b1"]);
		expect(outcome.deleted).toEqual(new Set(["a1", "b1"]));
		expect(outcome.failures).toEqual([
			"Couldn't delete a2. The device said no.",
			"Couldn't delete a3. Lost the connection.",
		]);
	});

	describe("with its worktree", () => {
		const tree = held({
			id: "t1",
			title: "Fix login",
			worktree: { path: "/trees/app/fix", repo: "/app", setup: null },
		});
		const [a1] = deletableAgents(view, ["a1"]);

		it("offers the box for one agent that has one", () => {
			expect(deleteQuestion([tree]).worktree?.label).toBe("Delete its worktree too");
			expect(deleteQuestion([a1!]).worktree).toBeUndefined();
			expect(deleteQuestion([tree, a1!]).worktree).toBeUndefined();
		});

		it("sends it only when you ticked the box", async () => {
			const deleteAgent = vi.fn(async (): Promise<ActionResult> => DONE);
			await deleteAgents({ deleteAgent }, [tree]);
			await deleteAgents({ deleteAgent }, [tree], true);
			expect(deleteAgent.mock.calls).toEqual([["t1"], ["t1", true]]);
		});

		it("counts an agent whose worktree stayed as deleted, and says why it stayed", async () => {
			const kept = {
				status: "worktree_kept" as const,
				path: "/trees/app/fix",
				reason: "Another agent uses it.",
			};
			const deleteAgent = async (): Promise<ActionResult> => ({ status: "ok", data: kept });
			const outcome = await deleteAgents({ deleteAgent }, [tree], true);
			expect(outcome).toEqual({
				deleted: new Set(["t1"]),
				failures: [],
				kept: [
					{
						text: 'Deleted "Fix login", but its worktree stays. Another agent uses it.',
						path: "/trees/app/fix",
					},
				],
			});
		});
	});

	it("opens the first lead left in the deleted agent's project", () => {
		// a2 was active last, then a3, then the one from a terminal.
		expect(agentAfterDelete(view, "a1", new Set(["a1"]))).toBe("a2");
		expect(agentAfterDelete(view, "a1", new Set(["a1", "a2"]))).toBe("a3");
		expect(agentAfterDelete(view, "b1", new Set(["b1"]))).toBeNull();
		expect(agentAfterDelete(view, "gone", new Set())).toBeNull();
	});
});
