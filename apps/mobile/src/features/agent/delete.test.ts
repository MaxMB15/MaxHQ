// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Agent } from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { agent, entities } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import { closed, dismiss, press, sheetState, tick } from "../../ui/choose-sheet";
import { confirmDelete } from "./delete";

const TREE = { path: "/trees/app/fix", repo: "/work/app", setup: null };
const plain = agent({ id: "a1", title: "Fix the build" });
const own = agent({ id: "a2", title: "Fix the login", worktree: TREE });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const card = () => {
	const { showing } = sheetState.getState();
	return showing?.kind === "confirm" ? showing.card : null;
};

describe("deleting agents on the phone", () => {
	const view = createViewStore();
	const shows = (agents: Agent[]) =>
		view.setState({ view: applySnapshot({ seq: 1, entities: entities({ agents }) }) });
	let answer: (result: ActionResult) => void;
	const deleteAgent = vi.fn(
		() =>
			new Promise<ActionResult>((resolve) => {
				answer = resolve;
			})
	);
	const services = { view, source: { deleteAgent } as never };
	const done = vi.fn();
	const gone = vi.fn();

	beforeEach(() => {
		vi.clearAllMocks();
		shows([plain, own]);
	});

	afterEach(() => {
		dismiss();
		closed();
	});

	const say = (ticked: boolean) => {
		if (ticked) tick();
		press("action");
		closed();
	};

	it("offers the worktree only for one agent that has its own", () => {
		confirmDelete(services, [plain], done);
		expect(card()?.box).toBeUndefined();
		confirmDelete(services, [plain, own], done);
		expect(card()?.box).toBeUndefined();
		confirmDelete(services, [own], done);
		expect(card()?.box?.label).toBe("Delete its worktree too");
	});

	it("takes the worktree along only when you tick it", async () => {
		confirmDelete(services, [own], done);
		say(false);
		expect(deleteAgent).toHaveBeenLastCalledWith("a2");
		answer({ status: "ok", data: { status: "done" } });
		await settle();
		confirmDelete(services, [own], done);
		say(true);
		expect(deleteAgent).toHaveBeenLastCalledWith("a2", true);
	});

	it("leaves the agent's screen once the agent is gone, before the worktree is", async () => {
		confirmDelete(services, [own], done, gone);
		say(true);
		expect(gone).not.toHaveBeenCalled();
		shows([plain]);
		expect(gone).toHaveBeenCalledOnce();
		expect(done).not.toHaveBeenCalled();

		const reason = "It has changes or commits that aren't pushed.";
		answer({ status: "ok", data: { status: "worktree_kept", path: TREE.path, reason } });
		await settle();
		expect(gone).toHaveBeenCalledOnce();
		expect(done.mock.calls[0]![0]).toMatchObject({
			kept: [
				{
					text: `Deleted "Fix the login", but its worktree stays. ${reason}`,
					path: TREE.path,
				},
			],
			failures: [],
		});
	});

	it("stays when the device refuses", async () => {
		confirmDelete(services, [plain], done, gone);
		say(false);
		answer({ status: "ok", data: { status: "refused", reason: "Not now." } });
		await settle();
		expect(gone).not.toHaveBeenCalled();
		expect(done.mock.calls[0]![0].failures).toHaveLength(1);
	});
});
