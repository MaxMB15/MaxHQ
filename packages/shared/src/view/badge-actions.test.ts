// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, AttentionEvent } from "../bindings";
import { earlierRows, nowRows } from "../notices/inbox";
import { agent, attention, entities, MIN, NOW, project, workspace } from "../test/build";

import { badgeCount, badgeItems, DEFAULT_BADGE_PREFS, needsYouNow } from "./badge";
import { applySnapshot, type ViewState } from "./replica";
import { needsYou } from "./select";

/** An action `id` that `owner` asked `ago` ms before NOW, optional unless said. */
const action = (
	id: string,
	owner: string,
	ago: number,
	{ optional = true, laterUntil = null }: { optional?: boolean; laterUntil?: number | null } = {}
): AttentionEvent =>
	attention({
		id,
		agent: owner,
		kind: "action",
		summary: `Plug in ${id}`,
		options: [],
		created_at: NOW - ago,
		action: {
			ask: {
				title: `Plug in ${id}`,
				why: "To test",
				need: optional ? "optional" : "required",
				fallback: optional ? "use the emulator" : null,
				device: "dev-mac",
				device_name: "Mac",
			},
			clock: { alerted_at: NOW - ago, later_until: laterUntil },
			item: `maxhq-action-${id}`,
		},
	});

const viewOf = (agents: Agent[], events: AttentionEvent[]): ViewState =>
	applySnapshot({
		seq: 1,
		entities: entities({
			projects: [project("p1", "notes-app")],
			workspaces: [workspace({ id: "w1", project: "p1" })],
			attention: events,
			agents,
		}),
	});

describe("an action on an agent that works on", () => {
	const works = agent({ id: "works", title: "Ship the build", activity: { state: "busy" } });
	const waits = agent({
		id: "waits",
		activity: { state: "needs_input", attention: "a-wait" },
	});
	const view = viewOf(
		[works, waits],
		[action("a-busy", "works", 3 * MIN), action("a-wait", "waits", MIN, { optional: false })]
	);

	it("counts on the badge as Needs you shows it", () => {
		expect(needsYou(view, NOW).map((item) => item.agent.id)).toEqual(["works", "waits"]);
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(2);
		const busy = badgeItems(view, NOW, ["waiting"]).find((item) => item.agent.id === "works");
		expect(busy?.reason).toBe("waiting");
		expect(busy?.since).toBe(NOW - 3 * MIN);
		expect(needsYouNow(view, works, NOW)).toBe(true);
	});

	it("leaves the badge once you put the action off, and comes back after", () => {
		const putOff = viewOf(
			[works],
			[action("a-busy", "works", 3 * MIN, { laterUntil: NOW + MIN })]
		);
		expect(badgeCount(putOff, NOW, DEFAULT_BADGE_PREFS)).toBe(0);
		expect(needsYouNow(putOff, works, NOW)).toBe(false);
		expect(badgeCount(putOff, NOW + 2 * MIN, DEFAULT_BADGE_PREFS)).toBe(1);
	});

	it("doesn't count once waiting is off", () => {
		expect(badgeCount(view, NOW, { show: true, counts: ["finished"] })).toBe(0);
	});

	it("reads in the bell by the action's title, with how many more", () => {
		const two = viewOf(
			[works],
			[action("a-busy", "works", 3 * MIN), action("a-two", "works", 2 * MIN)]
		);
		const [row] = nowRows(two, NOW, ["waiting"]);
		expect(row?.what).toBe("To do: Plug in a-busy, and 1 more");
		const [idleRow] = nowRows(viewOf([waits], [action("a-wait", "waits", MIN)]), NOW, [
			"waiting",
		]);
		expect(idleRow?.what).toBe("To do: Plug in a-wait");
	});

	it("says it stays until you do it, where a clear can't take it", () => {
		// The test device's link is too old to keep a clear.
		const [row] = nowRows(view, NOW, ["waiting"]);
		expect(row?.dismissible).toBe(false);
		expect(row?.stays).toBe("Stays until you do it");
	});
});

describe("notices about actions under Earlier", () => {
	const notice = (kind: "action" | "action_expired" | "action_fell_back", id: number) => ({
		id,
		device: "dev-mac",
		agent: "gone",
		kind,
		title: "Ship the build",
		project: "notes-app",
		summary: "Plug your iPhone into this Mac",
		at: NOW - id * MIN,
		read_at: null,
	});

	it("say what became of the action, by its title", () => {
		const rows = earlierRows(
			viewOf([], []),
			[notice("action", 1), notice("action_expired", 2), notice("action_fell_back", 3)],
			NOW,
			DEFAULT_BADGE_PREFS.counts
		);
		expect(rows.map((row) => row.what)).toEqual([
			"To do: Plug your iPhone into this Mac",
			"Closed after nobody did it: Plug your iPhone into this Mac",
			"Went with the fallback: Plug your iPhone into this Mac",
		]);
	});

	it("leaves out the one about an action the agent still waits on, which Now shows", () => {
		const waits = agent({
			id: "waits",
			activity: { state: "needs_input", attention: "a-wait" },
		});
		const view = viewOf([waits], [action("a-wait", "waits", 3 * MIN)]);
		const rows = earlierRows(
			view,
			[{ ...notice("action", 1), agent: "waits" }],
			NOW,
			DEFAULT_BADGE_PREFS.counts
		);
		expect(rows).toEqual([]);
	});
});
