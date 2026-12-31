// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, AgentRoute, RouteHold, RouteWhy, TimelineItem } from "../bindings";
import { account, agent, entities, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";

import { routedLine, routeLook } from "./route";

const VIEW = applySnapshot({
	seq: 1,
	entities: entities({
		accounts: [
			account({ id: "claude", plan: "max" }),
			account({ id: "codex", vendor: "codex", plan: "pro" }),
		],
	}),
});

const STEPS = [{ account: "claude" }, { account: "codex" }];

const on = (route: Partial<AgentRoute>): Agent =>
	agent({ id: "a1", route: { source: "device", steps: STEPS, step: 1, ...route } });

const held = (by: RouteHold) => routeLook(VIEW, on({ held: { step: 0, by } }), NOW);

const ids = (one: ReturnType<typeof routeLook>) => one?.actions.map((action) => action.id);

describe("where an agent stands on its list", () => {
	it("says nothing without a list, and for a sub-agent", () => {
		expect(routeLook(VIEW, agent({ id: "a1" }), NOW)).toBeNull();
		expect(routeLook(VIEW, { ...on({}), parent: "lead" }, NOW)).toBeNull();
	});

	it("says what it does next", () => {
		const look = routeLook(
			VIEW,
			on({ step: 0, next: { step: 1, why: { why: "asked" } } }),
			NOW
		);
		expect(look?.title).toBe("Priority list, step 1 of 2");
		expect(look?.note).toBe("Goes to Codex Pro with your next message.");
		expect(ids(look)).toEqual(["go", "stay"]);
	});

	it("says why it isn't on a higher step", () => {
		expect(held({ hold: "little_room", needs: 20 })?.note).toBe(
			"Claude Max has less than 20% free, too little to go back for."
		);
		expect(held({ hold: "too_soon", until: NOW + 12 * MIN })?.note).toContain(
			"Claude Max in 12"
		);
		expect(held({ hold: "used_up", until: NOW + MIN })?.note).toContain("used up until");
		const blocked = held({ hold: "blocked", reason: "Claude is signed out" });
		expect(blocked?.note).toBe("It can't run on Claude Max: Claude is signed out.");
		expect(ids(blocked)).toEqual(["stay"]);
		expect(ids(held({ hold: "busy" }))).toEqual(["go", "stay"]);
		// Going now ends a dev server it left running, so it says so.
		const detail = (agent: Agent) =>
			routeLook(VIEW, agent, NOW)?.actions.find((action) => action.id === "go")?.detail;
		const busy = on({ held: { step: 0, by: { hold: "busy" } } });
		expect(detail({ ...busy, activity: { state: "idle" } })).toContain("dev server");
		expect(detail({ ...busy, activity: { state: "busy" } })).toContain("once its turn ends");
		const stays = held({ hold: "new_only" });
		expect(stays?.note).toBe(
			"New agents go to Claude Max. This one's conversation stays unless you ask."
		);
		expect(ids(stays)).toEqual(["go", "stay"]);
	});

	it("offers the list again to one that stays, and to one that's off it", () => {
		expect(ids(routeLook(VIEW, on({ stays: true }), NOW))).toEqual(["follow", "go"]);
		expect(ids(routeLook(VIEW, on({ stays: true, step: 0 }), NOW))).toEqual(["follow"]);
		expect(ids(routeLook(VIEW, on({ step: null }), NOW))).toEqual(["go"]);
	});
});

const moved = (
	reason: RouteWhy,
	over: { back_at?: number; same?: boolean } = {}
): Extract<TimelineItem, { kind: "routed" }> => ({
	id: "r1",
	agent: "a1",
	turn: null,
	parent: null,
	ordinal: 1,
	status: "completed",
	started_at: NOW,
	completed_at: NOW,
	kind: "routed",
	back_at: over.back_at ?? null,
	moved: {
		from: { account: "claude", vendor: "claude", model: "Opus" },
		to: over.same
			? { account: "claude", vendor: "claude", model: "Sonnet" }
			: { account: "codex", vendor: "codex" },
		reason,
	},
});

describe("the line a move leaves", () => {
	const week = { window_minutes: 10_080 };

	it("names the limit, what goes on and when it's back", () => {
		const line = routedLine(
			moved({ why: "used_up", limit: week }, { back_at: NOW + 60 * MIN }),
			VIEW
		);
		expect(line).toMatch(
			/^Claude Max's weekly limit is used up, so Codex Pro goes on\. Back once it has room again, on .+15:48\.$/
		);
	});

	it("names the models when the account stays, and vendors without a view", () => {
		const limit = { window_minutes: 10_080, model: "opus" };
		expect(routedLine(moved({ why: "used_up", limit }, { same: true }), VIEW)).toBe(
			"Claude Max's weekly limit for Opus is used up, so Sonnet goes on."
		);
		expect(routedLine(moved({ why: "room_again" }))).toBe(
			"Codex has room again, so it goes on there."
		);
	});

	it("knows the other reasons", () => {
		const short = { window_minutes: 300 };
		expect(routedLine(moved({ why: "kept", limit: week, percent: 10 }), VIEW)).toBe(
			"Claude Max's weekly limit is down to the 10% you keep, so Codex Pro goes on."
		);
		expect(routedLine(moved({ why: "used_up", limit: short }), VIEW)).toContain("5-hour limit");
		expect(routedLine(moved({ why: "blocked", reason: "It's signed out" }), VIEW)).toBe(
			"It can't run on Claude Max, so Codex Pro goes on. It's signed out."
		);
		expect(routedLine(moved({ why: "asked" }), VIEW)).toBe(
			"Goes on with Codex Pro, as you asked."
		);
	});
});
