// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, AttentionEvent } from "../bindings";
import { agent, attention, entities, MIN, NOW } from "../test/build";

import { applySnapshot, type ViewState } from "./replica";
import {
	allPutAway,
	type AsksHandled,
	asksLine,
	leadAsks,
	NOTHING_HANDLED,
	shownAsk,
	wentTo,
} from "./started-asks";

const LEAD = agent({ id: "lead" });

/** An agent `by` started, waiting on a prompt named after it. */
const started = (id: string, by: string, over: Partial<Agent> = {}): Agent =>
	agent({
		id,
		title: `Agent ${id}`,
		activity: { state: "needs_input", attention: `ask-${id}` },
		origin: {
			permission: "perm",
			by: { kind: "agent", agent: by },
			device: "dev-mac",
			level: 1,
		},
		...over,
	});

/** The prompt of agent `id`, open for `minutes`. */
const ask = (id: string, minutes: number, over: Partial<AttentionEvent> = {}): AttentionEvent =>
	attention({ id: `ask-${id}`, agent: id, created_at: NOW - minutes * MIN, ...over });

const viewOf = (agents: Agent[], asks: AttentionEvent[]): ViewState =>
	applySnapshot({ seq: 1, entities: entities({ agents, attention: asks }) });

const ids = (view: ViewState, lead = "lead") =>
	leadAsks(view, lead, NOW).asks.map(({ event }) => event.id);

describe("a lead's prompts", () => {
	it("has those of every agent under it, the longest waiting first", () => {
		const view = viewOf(
			[
				LEAD,
				started("a", "lead"),
				started("b", "a"),
				// A sub-agent of a started agent has a parent and no origin.
				agent({
					id: "c",
					parent: "b",
					activity: { state: "needs_input", attention: "ask-c" },
				}),
				started("other", "someone-else"),
				agent({ id: "alone", activity: { state: "needs_input", attention: "ask-alone" } }),
			],
			[ask("a", 2), ask("b", 9), ask("c", 5), ask("other", 20), ask("alone", 30)]
		);
		expect(ids(view)).toEqual(["ask-b", "ask-c", "ask-a"]);
		expect(ids(view, "a")).toEqual(["ask-b", "ask-c"]);
		expect(ids(view, "other")).toEqual([]);
	});

	it("leaves out a prompt that's over and an action you put off", () => {
		const action = (later: number | null): Partial<AttentionEvent> => ({
			kind: "action",
			action: { clock: { later_until: later } } as AttentionEvent["action"],
		});
		const view = viewOf(
			[
				LEAD,
				started("done", "lead", { activity: { state: "busy" } }),
				started("later", "lead"),
				// An optional action waits while its agent works on.
				started("todo", "lead", { activity: { state: "busy" } }),
			],
			[ask("done", 5), ask("later", 4, action(NOW + MIN)), ask("todo", 3, action(null))]
		);
		expect(ids(view)).toEqual(["ask-todo"]);
	});

	it("isn't stuck on agents that name each other", () => {
		const view = viewOf([LEAD, started("a", "b"), started("b", "a")], [ask("a", 1)]);
		expect(ids(view)).toEqual([]);
	});

	it("shows none of them while the lead itself waits", () => {
		const lead = {
			...LEAD,
			activity: { state: "needs_input", attention: "ask-lead" },
		} as const;
		const view = viewOf([lead, started("a", "lead")], [ask("a", 9), ask("lead", 1)]);
		const all = leadAsks(view, "lead", NOW);
		expect(all.held).toBe(true);
		expect(all.asks).toHaveLength(1);
		expect(shownAsk(all, NOTHING_HANDLED)).toBeNull();
		// Not even one you had gone to.
		expect(shownAsk(all, { away: [], at: "ask-a" })).toBeNull();
		expect(asksLine(all)).toBe("Answer this agent first. Also waiting: Agent a");
	});
});

describe("folding a lead's prompts", () => {
	const names = ["a", "b", "c"];
	const wait: Record<string, number> = { a: 9, b: 5, c: 1 };
	/** The lead's prompts while only `open` wait. */
	const asking = (...open: string[]) =>
		leadAsks(
			viewOf(
				[LEAD, ...names.map((id) => started(id, "lead"))],
				open.map((id) => ask(id, wait[id]!))
			),
			"lead",
			NOW
		);
	const shown = (all: ReturnType<typeof asking>, handled: AsksHandled) => {
		const index = shownAsk(all, handled);
		return index === null ? null : all.asks[index]!.event.agent;
	};

	it("stays one line until a new prompt comes, which then shows", () => {
		expect(shown(asking("a", "b"), NOTHING_HANDLED)).toBe("a");
		const folded = allPutAway(asking("a", "b"));
		expect(shown(asking("a", "b"), folded)).toBeNull();
		// One that goes brings nothing back.
		expect(shown(asking("b"), folded)).toBeNull();
		expect(shown(asking("a", "b", "c"), folded)).toBe("c");
		// One line again once the new one is answered.
		expect(shown(asking("a", "b"), folded)).toBeNull();
	});

	it("stays at the one you went to, until it's answered", () => {
		const second = wentTo(asking("a", "b"), NOTHING_HANDLED, 1);
		expect(shown(asking("a", "b", "c"), second)).toBe("b");
		expect(shown(asking("a", "c"), second)).toBe("a");
	});

	it("keeps one you went back to when the new one goes", () => {
		const back = wentTo(asking("a", "b", "c"), allPutAway(asking("a", "b")), 0);
		expect(shown(asking("a", "b", "c"), back)).toBe("a");
		expect(shown(asking("a", "b"), back)).toBe("a");
	});
});
