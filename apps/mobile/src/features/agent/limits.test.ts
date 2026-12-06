// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	AGENT_LIMITS_SINCE,
	type Agent,
	type AgentUsage,
	type Entity,
	type UsageProcess,
} from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { agent, entities, link, workspace } from "@maxhq/shared/test/build";
import { DEFAULT_INBOX } from "@maxhq/shared/view/inbox";
import { applySnapshot } from "@maxhq/shared/view/replica";

import {
	busyRows,
	chipLook,
	pendingPicks,
	pickOf,
	setLimit,
	showsLimits,
	shownLimits,
} from "./limits";

const GB = 1024 * 1024 * 1024;
const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const proc = (over: Partial<UsageProcess> & { pid: number }): UsageProcess => ({
	name: "node",
	start: over.pid * 10,
	cpu: 12,
	memory: GB / 2,
	...over,
});

const usage = (over: Partial<AgentUsage> = {}): AgentUsage => ({
	memory: GB / 2,
	cli: GB / 4,
	cpu: 5,
	...over,
});

const lead = agent({
	id: "lead",
	title: "Fix the flaky test",
	control: "held",
	pid: 100,
	usage: usage({ top: [proc({ pid: 100, cli: true }), proc({ pid: 210, name: "vitest" })] }),
});

// The agents on a Mac whose maxd speaks `protocol`, with its settings
// showing where agents compact when `compacts`.
const viewAt = (protocol: number, agents: Agent[] = [lead], compacts = false) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents,
				workspaces: [workspace({ id: "w1" })],
				links: [link({ id: "local", device: "dev-mac", protocol })],
			}),
			...(compacts
				? [
						{
							entity: "device_settings",
							device: "dev-mac",
							default_permission: "auto",
							workspace_network: null,
							workspace_pool: null,
							claude_compact_at: 200_000,
							codex_compact_at: 200_000,
						} satisfies Entity,
					]
				: []),
		],
	});

describe("where the limits show", () => {
	it("offers them for a lead MaxHQ holds on a maxd that takes them", () => {
		const sub = agent({ id: "sub", parent: "lead", control: "held" });
		const watched = agent({ id: "watched", control: "observed" });
		const view = viewAt(AGENT_LIMITS_SINCE, [lead, sub, watched]);
		expect(showsLimits(view, lead)).toBe(true);
		expect(showsLimits(view, sub)).toBe(false);
		expect(showsLimits(view, watched)).toBe(false);
		expect(showsLimits(viewAt(AGENT_LIMITS_SINCE - 1), lead)).toBe(false);
	});

	it("offers them for Compact at alone, but not for a Cursor agent", () => {
		const cursor = agent({ id: "cursor", vendor: "cursor", control: "held" });
		const view = viewAt(AGENT_LIMITS_SINCE - 1, [lead, cursor], true);
		expect(showsLimits(view, lead)).toBe(true);
		expect(showsLimits(view, cursor)).toBe(false);
	});
});

describe("the row chip", () => {
	it("shows CPU and growing memory hot, plain memory quiet, and nothing small", () => {
		expect(chipLook(usage({ cpu: 350, cpu_busy: true }))).toEqual({
			text: "350% CPU",
			hot: true,
			spoken: "350% CPU",
		});
		expect(chipLook(usage({ memory: 1.4 * GB, growing: true }))).toEqual({
			text: "1.4 GB ↗",
			hot: true,
			spoken: "1.4 GB and growing",
		});
		expect(chipLook(usage({ memory: 2 * GB }))).toEqual({
			text: "2 GB",
			hot: false,
			spoken: "2 GB",
		});
		expect(chipLook(usage())).toBeNull();
		expect(chipLook(null)).toBeNull();
	});
});

describe("the busiest processes", () => {
	it("lists them with CPU and memory, keeping Stop off the CLI", () => {
		const rows = busyRows(
			usage({
				top: [
					proc({ pid: 100, name: "claude", cli: true, cpu: 3, memory: GB / 4 }),
					proc({
						pid: 210,
						name: "vitest",
						cpu: 340,
						memory: 1.2 * GB,
						after_turn: true,
					}),
				],
			})
		);
		expect(rows.map(({ key, meta, after, stops }) => ({ key, meta, after, stops }))).toEqual([
			{ key: "100:1000", meta: "3% CPU  0.3 GB", after: false, stops: false },
			{ key: "210:2100", meta: "340% CPU  1.2 GB", after: true, stops: true },
		]);
		expect(busyRows(null)).toEqual([]);
	});
});

describe("the agent's own limits", () => {
	it("shows a pick until the inbox shows it back", () => {
		const inbox = { ...DEFAULT_INBOX, keep_loaded: true };
		const picks = { memory_limit: { kind: "gib" as const, gib: 4 }, keep_loaded: true };
		expect(shownLimits(inbox, picks)).toEqual({
			memory_limit: { kind: "gib", gib: 4 },
			keep_loaded: true,
			full_speed: false,
			compact_at: null,
		});
		expect(pendingPicks(inbox, picks)).toEqual({ memory_limit: { kind: "gib", gib: 4 } });
		expect(pendingPicks({ ...inbox, memory_limit: { kind: "gib", gib: 4 } }, picks)).toEqual(
			{}
		);
		expect(shownLimits(DEFAULT_INBOX, {})).toEqual({
			memory_limit: { kind: "auto" },
			keep_loaded: false,
			full_speed: false,
			compact_at: null,
		});
	});

	it("holds a Compact at pick, the device default among them, until the inbox shows it", () => {
		const own = { ...DEFAULT_INBOX, compact_at: 300_000 };
		expect(shownLimits(own, {}).compact_at).toBe(300_000);
		expect(shownLimits(own, { compact_at: 0 }).compact_at).toBe(0);
		expect(pendingPicks(own, { compact_at: 0 })).toEqual({ compact_at: 0 });
		expect(pendingPicks(own, { compact_at: null })).toEqual({ compact_at: null });
		expect(pendingPicks({ ...own, compact_at: null }, { compact_at: null })).toEqual({});
		expect(pendingPicks(own, { compact_at: 300_000 })).toEqual({});
	});

	it("turns a change into the pick it stands for", () => {
		expect(pickOf({ change: "full_speed", on: true })).toEqual({ full_speed: true });
		expect(pickOf({ change: "memory_limit", limit: { kind: "no_limit" } })).toEqual({
			memory_limit: { kind: "no_limit" },
		});
		expect(pickOf({ change: "compact_at", tokens: 150_000 })).toEqual({
			compact_at: 150_000,
		});
		expect(pickOf({ change: "compact_at", tokens: null })).toEqual({ compact_at: null });
	});

	it("names what didn't change and why", async () => {
		const offline = {
			setInbox: async (): Promise<ActionResult[]> => [
				{ status: "error", error: { kind: "not_connected", device: "Devbox" } },
			],
		};
		expect(await setLimit(offline, lead, { change: "keep_loaded", on: true })).toBe(
			"Couldn't change Keep loaded for Fix the flaky test. Devbox isn't connected."
		);
		const thrown = {
			setInbox: async (): Promise<ActionResult[]> => {
				throw new Error("socket closed");
			},
		};
		expect(await setLimit(thrown, lead, { change: "full_speed", on: true })).toBe(
			"Couldn't change Full speed for Fix the flaky test. Socket closed."
		);
		const fine = { setInbox: async (): Promise<ActionResult[]> => [DONE] };
		expect(
			await setLimit(fine, lead, { change: "memory_limit", limit: { kind: "auto" } })
		).toBeNull();
	});
});
