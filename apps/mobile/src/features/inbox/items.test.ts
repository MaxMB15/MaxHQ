// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { agent, entities, MIN, NOW, project, workspace } from "@maxhq/shared/test/build";
import type { Agent } from "@maxhq/shared/bindings";
import { mockSource } from "@maxhq/shared/data/mock-source";
import { applySnapshot, type ViewState } from "@maxhq/shared/view/replica";

import { type InboxItem, inboxItems, SETTLED } from "./items";

const DAY = 24 * 60 * MIN;
const NONE: ReadonlySet<string> = new Set();
const ALL = { workingShelf: false, words: [] };

/** A project `Comet` with these agents in it. */
const view = (...agents: Agent[]): ViewState =>
	applySnapshot({
		seq: 1,
		entities: entities({
			agents,
			projects: [project("comet", "Comet")],
			workspaces: [workspace({ id: "w1", project: "comet" })],
		}),
	});

/** Each entry in a word or two, as you'd read them down the list. */
const words = (items: readonly InboxItem[]): string[] =>
	items.map((item) =>
		item.kind === "row"
			? item.row.agent.id
			: item.kind === "group"
				? `${item.name} ${item.count}${item.open ? "" : " closed"}`
				: item.kind === "more"
					? item.label
					: item.kind
	);

const old = agent({ id: "old", last_activity_at: NOW - 2 * DAY });
const settled = agent({ id: "done", inbox: { settled: { at: NOW, by: "you" } } as never });

describe("the agent list's entries", () => {
	it("puts each project's agents under its heading, after the search", () => {
		const items = inboxItems(
			view(agent({ id: "a" }), agent({ id: "b" })),
			NOW,
			NONE,
			NONE,
			ALL
		);
		expect(words(items)).toEqual(["filter", "Comet 2", "a", "b"]);
	});

	it("shows only the heading of a group you closed, until you search", () => {
		const one = view(agent({ id: "a", title: "Fix the login" }));
		const closed = new Set(["comet"]);
		expect(words(inboxItems(one, NOW, closed, NONE, ALL))).toEqual([
			"filter",
			"Comet 1 closed",
		]);
		const found = inboxItems(one, NOW, closed, NONE, { ...ALL, words: ["login"] });
		expect(words(found)).toEqual(["filter", "Comet 1", "a"]);
	});

	it("says so when nothing matches, and keeps the search to change it", () => {
		const found = inboxItems(view(agent({ id: "a" })), NOW, NONE, NONE, {
			...ALL,
			words: ["nothing"],
		});
		expect(words(found)).toEqual(["filter", "empty"]);
	});

	it("folds agents idle for a day, and opens them on a tap", () => {
		const both = view(agent({ id: "a" }), old);
		expect(words(inboxItems(both, NOW, NONE, NONE, ALL))).toEqual([
			"filter",
			"Comet 2",
			"a",
			"1 older",
		]);
		expect(words(inboxItems(both, NOW, NONE, new Set(["comet"]), ALL))).toEqual([
			"filter",
			"Comet 2",
			"a",
			"Hide older",
			"old",
		]);
	});

	it("keeps the settled ones last, behind their count", () => {
		const both = view(agent({ id: "a" }), settled);
		expect(words(inboxItems(both, NOW, NONE, NONE, ALL)).at(-1)).toBe("1 settled");
		expect(words(inboxItems(both, NOW, NONE, new Set([SETTLED]), ALL)).slice(-2)).toEqual([
			"1 settled",
			"done",
		]);
	});

	it("starts empty, without a search over nothing", () => {
		expect(inboxItems(view(), NOW, NONE, NONE, ALL)).toEqual([]);
	});

	it("has what waits on you before the search, and a key of its own for each entry", async () => {
		const sample = applySnapshot(await mockSource({ now: () => NOW, tick: false }).snapshot());
		for (const workingShelf of [false, true]) {
			const items = inboxItems(sample, NOW, NONE, new Set([SETTLED]), {
				workingShelf,
				words: [],
			});
			const kinds = items.map((item) => item.kind);
			expect(kinds.indexOf("needs")).toBeGreaterThanOrEqual(0);
			expect(kinds.indexOf("needs")).toBeLessThan(kinds.indexOf("filter"));
			expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
		}
	});
});
