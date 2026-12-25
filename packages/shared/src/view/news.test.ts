// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Activity, Agent, TimelineItem } from "../bindings";
import type { DataSource } from "../data/source";
import { agent, attention, entities, link, MIN, NOW, workspace } from "../test/build";
import { reply } from "../test/timeline";
import { timelineItem } from "../timeline/build";
import { DEFAULT_INBOX } from "./inbox";
import { lastReply, newsBetween, newsText, REPLY_MS, spokenReply, watchNews } from "./news";
import { applySnapshot } from "./replica";
import { createViewStore } from "./store";

const view = (agents: Agent[], since = NOW - 30 * MIN) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			agents,
			workspaces: [workspace({ id: "w1" })],
			links: [link({ id: "mac", device: "dev-mac", state: { state: "connected", since } })],
			attention: [attention({ id: "e1", agent: "a1", summary: "Run `cargo publish`" })],
		}),
	});

const doing = (activity: Activity, over: Partial<Agent> = {}) =>
	agent({ id: "a1", title: "Release checklist", activity, ...over });

const said = (before: Agent, after: Agent, since?: number) =>
	newsBetween(view([before]), view([after], since), NOW).map((news) => newsText(news));

const BUSY = doing({ state: "busy" });
const ASKS = doing({ state: "needs_input", attention: "e1" });
const DONE = doing({ state: "done_unread" });

describe("what a screen reader says of an agent", () => {
	it("is that it waits on you, with what it asks, once", () => {
		expect(said(BUSY, ASKS)).toEqual([
			"Release checklist. Asking for permission. Run `cargo publish`",
		]);
		expect(said(ASKS, { ...ASKS, last_activity_at: NOW })).toEqual([]);
	});

	it("is that its turn ended, however soon you've seen it", () => {
		expect(said(BUSY, DONE)).toEqual(["Release checklist. Finished its turn"]);
		expect(said(BUSY, doing({ state: "idle" }))).toEqual([
			"Release checklist. Finished its turn",
		]);
		expect(said(DONE, doing({ state: "idle" }))).toEqual([]);
	});

	it("is that it stopped with an error", () => {
		expect(said(BUSY, doing({ state: "error", reason: "Exited" }))).toEqual([
			"Release checklist. Stopped with an error",
		]);
	});

	it("is nothing for one you stopped, one that starts or one that goes on by itself", () => {
		expect(said(BUSY, doing({ state: "paused", reason: "by_you" }))).toEqual([]);
		expect(said(doing({ state: "starting" }), doing({ state: "idle" }))).toEqual([]);
		expect(said(BUSY, doing({ state: "waiting", on: { kind: "agents", count: 1 } }))).toEqual(
			[]
		);
	});

	it("is nothing for a sub-agent, one you snoozed or a device that just came back", () => {
		expect(said({ ...BUSY, parent: "a0" }, { ...DONE, parent: "a0" })).toEqual([]);
		const inbox = { ...DEFAULT_INBOX, snoozed_until: NOW + MIN, snoozed_at: NOW };
		expect(said({ ...BUSY, inbox }, { ...DONE, inbox })).toEqual([]);
		expect(said(BUSY, DONE, NOW - 1_000)).toEqual([]);
	});

	it("is nothing for one whose notifications don't reach you, unless you're in it", () => {
		const quiet = { notify: { level: "nothing", by: "starter" } } as const;
		const before = view([{ ...BUSY, ...quiet }]);
		for (const after of [ASKS, DONE]) {
			const now = view([{ ...after, ...quiet }]);
			expect(newsBetween(before, now, NOW)).toEqual([]);
			expect(newsBetween(before, now, NOW, "a1")).toHaveLength(1);
		}
		const needed = { notify: { level: "needs_you", by: "you" } } as const;
		expect(said({ ...BUSY, ...needed }, { ...DONE, ...needed })).toEqual([]);
		expect(said({ ...BUSY, ...needed }, { ...ASKS, ...needed })).toHaveLength(1);
	});
});

describe("a reply read out", () => {
	it("has its words, without code or marks", () => {
		expect(
			spokenReply(
				"## Done\n\n- The **header** stays on [one line](https://example.com)\n\n```ts\nconst a = 1;\n```\n\nRun `pnpm test`."
			)
		).toBe("Done The header stays on one line Run pnpm test.");
	});

	it("stops after a few sentences, at a word", () => {
		const long = spokenReply("word ".repeat(200));
		expect(long.length).toBeLessThanOrEqual(301);
		expect(long.endsWith("word…")).toBe(true);
	});

	it("is the last turn's own, or none when that said nothing", () => {
		const you = timelineItem(
			{ kind: "user_message", text: "Go on.", attachments: [], delivery: "sent" },
			{ id: "you", ordinal: 2 }
		);
		const state = (items: TimelineItem[]) => ({
			rows: items.map((item) => item.id),
			items: new Map(items.map((item) => [item.id, item])),
		});
		expect(lastReply(state([reply("First.", 1), you, reply("Second.", 3)]))).toBe("Second.");
		expect(lastReply(state([reply("First.", 1), you]))).toBeNull();
	});
});

describe("watching", () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("is quiet about what was there at the start, and says the rest a moment later", () => {
		const store = createViewStore();
		const heard: string[] = [];
		const stop = watchNews({
			source: {} as DataSource,
			view: store,
			front: () => null,
			say: (lines) => heard.push(...lines),
			now: () => NOW,
		});
		store.setState({ view: view([ASKS]), status: { state: "ready" } });
		vi.advanceTimersByTime(REPLY_MS);
		expect(heard).toEqual([]);

		store.setState({ view: view([BUSY]) });
		store.setState({ view: view([DONE]) });
		expect(heard).toEqual([]);
		vi.advanceTimersByTime(REPLY_MS);
		expect(heard).toEqual(["Release checklist. Finished its turn"]);

		store.setState({ view: view([BUSY]) });
		store.setState({ view: view([DONE]) });
		stop();
		vi.advanceTimersByTime(REPLY_MS);
		expect(heard).toHaveLength(1);
	});
});
