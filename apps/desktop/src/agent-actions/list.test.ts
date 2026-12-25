// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Services } from "@/app/services";
import type { Agent } from "@maxhq/shared/bindings";
import { mockEntities } from "@maxhq/shared/data/mock-view";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import { ACTION_GROUPS, agentActions } from "./list";

afterEach(() => {
	vi.restoreAllMocks();
});

const done = async () => ({ status: "ok", data: { status: "done" } }) as const;

/** What you can do with the sample's Release checklist, changed by `over`. */
const actionsOf = (over: Partial<Agent> = {}) => {
	const view = createViewStore();
	view.setState({ view: applySnapshot({ seq: 1, entities: mockEntities(NOW) }) });
	const state = view.getState().view;
	const agent: Agent = { ...state.tables.agent.get("agent-release")!, ...over };
	const source = {
		interrupt: vi.fn(done),
		setPermission: vi.fn(done),
		setModel: vi.fn(done),
		switchAgent: vi.fn(done),
	};
	const services = { source, view, ui: createUiStore() } as unknown as Services;
	const list = agentActions(services, {
		view: state,
		now: NOW,
		agent,
		forkTurn: null,
		rewindTurn: null,
		editor: null,
	});
	return { list, source, byId: (id: string) => list.find((action) => action.id === id) };
};

describe("what you can do with an agent", () => {
	it("keeps the groups together, in a menu's order, each with a sentence", () => {
		const { list } = actionsOf();
		const groups = list.map((action) => ACTION_GROUPS.indexOf(action.group));
		expect(groups).toEqual([...groups].sort((a, b) => a - b));
		expect(new Set(list.map((action) => action.id)).size).toBe(list.length);
		for (const action of list) expect(action.detail).not.toBe("");
		// What ends or removes the agent is marked, so no one runs it by mistake.
		expect(list.filter((action) => action.danger).every(({ group }) => group === "end")).toBe(
			true
		);
	});

	it("lists the permission modes with the one it has marked, and switches to another", () => {
		const { byId, source } = actionsOf({
			permission: { requested: "ask", effective: null },
		});
		const choices = byId("mode")?.choices ?? [];
		expect(choices.find((choice) => choice.current)?.id).toBe("ask");
		choices.find((choice) => choice.id === "plan")?.run();
		expect(source.setPermission).toHaveBeenCalledWith("agent-release", "plan");
	});

	it("lists the models of the accounts it can move to, each with its account", () => {
		const { byId, source } = actionsOf({ activity: { state: "idle" } });
		const other = byId("model")?.choices?.find((choice) => choice.detail !== undefined);
		other?.run();
		expect(source.setModel).toHaveBeenCalledWith(
			"agent-release",
			expect.any(String),
			expect.any(String)
		);
	});

	it("queues another model while a turn runs, and says when it switches", () => {
		const { byId, source } = actionsOf();
		expect(byId("model")?.detail).toBe("After this turn");
		byId("model")
			?.choices?.find((choice) => choice.detail !== undefined)
			?.run();
		expect(source.setModel).not.toHaveBeenCalled();
		expect(source.switchAgent).toHaveBeenCalledWith("agent-release", {
			ask: "queue",
			change: { change: "model", model: expect.any(String), account: expect.any(String) },
		});
	});

	it("leaves out what a session in a terminal can't do", () => {
		const { byId } = actionsOf({ control: "observed" });
		for (const id of ["stop", "mode", "model", "end"]) expect(byId(id)).toBeUndefined();
		expect(byId("changes")).toBeDefined();
	});
});
