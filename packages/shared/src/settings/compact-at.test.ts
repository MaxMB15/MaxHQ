// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, Entity } from "../bindings";
import { agent, entities, workspace } from "../test/build";
import { DEFAULT_INBOX } from "../view/inbox";
import { applySnapshot } from "../view/replica";

import {
	agentCompactsAt,
	agentDeviceCompactAt,
	compactAtDefaultFrom,
	compactAtDefaultOptions,
	compactAtDefaultRows,
	compactAtDefaultValue,
	compactAtField,
	compactAtFrom,
	compactAtHint,
	compactAtOptions,
	compactAtTyped,
	compactAtValue,
	compactsAt,
	compactsAtText,
	compactTick,
	compactTokens,
	takesCompactAt,
} from "./compact-at";

const settings = (over: Partial<Extract<Entity, { entity: "device_settings" }>> = {}): Entity => ({
	entity: "device_settings",
	device: "dev-mac",
	default_permission: "auto",
	workspace_network: null,
	workspace_pool: null,
	claude_compact_at: 200_000,
	codex_compact_at: 200_000,
	...over,
});

const view = (agents: Agent[], kept: Entity | null = settings()) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({ agents, workspaces: [workspace({ id: "w1" })] }),
			...(kept ? [kept] : []),
		],
	});

const lead = (over: Partial<Agent> = {}): Agent =>
	agent({ id: "a-lead", control: "held", ...over });

describe("compactsAt", () => {
	const device = { claude_compact_at: 300_000, codex_compact_at: 0 };

	it("follows the device's point for the vendor without one of its own", () => {
		expect(compactsAt({ compact_at: null }, device, "claude")).toBe(300_000);
		expect(compactsAt(undefined, device, "claude")).toBe(300_000);
		expect(compactsAt({}, device, "codex")).toBeNull();
	});

	it("takes the agent's own point, 0 for its model's, and at least 100k", () => {
		expect(compactsAt({ compact_at: 500_000 }, device, "codex")).toBe(500_000);
		expect(compactsAt({ compact_at: 0 }, device, "claude")).toBeNull();
		expect(compactsAt({ compact_at: 40_000 }, device, "claude")).toBe(100_000);
	});

	it("reads a device that says nothing as the model's own, and gives Cursor none", () => {
		expect(compactsAt(null, undefined, "claude")).toBeNull();
		expect(compactsAt(null, {}, "codex")).toBeNull();
		expect(compactsAt({ compact_at: 300_000 }, device, "cursor")).toBeNull();
	});

	it("rounds like maxd does", () => {
		expect([0, 1, 100_000, 250_000].map(compactTokens)).toEqual([
			null,
			100_000,
			100_000,
			250_000,
		]);
	});
});

describe("which agents take a point", () => {
	it("is held Claude Code and Codex leads on a maxd that has the setting", () => {
		expect(takesCompactAt(view([lead()]), lead())).toBe(true);
		expect(takesCompactAt(view([lead()]), lead({ vendor: "codex" }))).toBe(true);
		expect(takesCompactAt(view([lead()]), lead({ vendor: "cursor" }))).toBe(false);
		expect(takesCompactAt(view([lead()]), lead({ parent: "a-other" }))).toBe(false);
		expect(takesCompactAt(view([lead()]), lead({ control: "observed" }))).toBe(false);
		expect(takesCompactAt(view([lead()], null), lead())).toBe(false);
		const old = settings({ claude_compact_at: undefined, codex_compact_at: undefined });
		expect(takesCompactAt(view([lead()], old), lead())).toBe(false);
	});

	it("works out where one compacts from its own choice or its device's", () => {
		const kept = settings({ codex_compact_at: 500_000 });
		const codex = lead({ vendor: "codex" });
		expect(agentCompactsAt(view([codex], kept), codex)).toBe(500_000);
		expect(agentDeviceCompactAt(view([codex], kept), codex)).toBe(500_000);
		const own = lead({ inbox: { ...DEFAULT_INBOX, compact_at: 0 } });
		expect(agentCompactsAt(view([own]), own)).toBeNull();
		expect(agentCompactsAt(view([lead()], null), lead())).toBeNull();
	});
});

describe("an agent's choices", () => {
	it("are the device default, the points, Model's own and Custom…", () => {
		const options = compactAtOptions(null, 200_000);
		expect(options.map((o) => [o.value, o.label])).toEqual([
			["default", "Device default (200k)"],
			["100000", "100k"],
			["150000", "150k"],
			["200000", "200k"],
			["300000", "300k"],
			["500000", "500k"],
			["0", "Model's own"],
			["custom", "Custom…"],
		]);
		expect(compactAtOptions(null, null)[0]?.label).toBe("Device default (Model's own)");
	});

	it("keep a point the agent has that isn't among them", () => {
		const values = compactAtOptions(250_000, 200_000).map((o) => o.value);
		expect(values).toEqual([
			"default",
			"100000",
			"150000",
			"200000",
			"250000",
			"300000",
			"500000",
			"0",
			"custom",
		]);
		expect(compactAtValue(250_000)).toBe("250000");
	});

	it("turn into picker values and back", () => {
		expect([null, undefined, 0, 40_000, 300_000].map(compactAtValue)).toEqual([
			"default",
			"default",
			"0",
			"100000",
			"300000",
		]);
		expect(["default", "0", "300000", "", "-5"].map(compactAtFrom)).toEqual([
			null,
			0,
			300_000,
			null,
			null,
		]);
	});
});

describe("a point you type", () => {
	it("reads thousands, with or without k, and whole counts from 100,000", () => {
		expect(
			["250", "250k", " 250 K ", "1000", "10000", "250000", "100000"].map(compactAtTyped)
		).toEqual([250_000, 250_000, 250_000, 1_000_000, 10_000_000, 250_000, 100_000]);
	});

	it("turns down what isn't a point from 100k to 10M", () => {
		expect(
			[
				"",
				"99",
				"50k",
				"10001",
				"99999",
				"20000000",
				"1.5",
				"2,5",
				"-200",
				"abc",
				"200m",
			].map(compactAtTyped)
		).toEqual(Array(11).fill(null));
	});

	it("starts at the point in thousands, and says the range", () => {
		expect([null, 200_000, 1_000_000].map(compactAtField)).toEqual(["", "200", "1000"]);
		expect(compactAtHint(false)).toBe("Thousands of tokens, from 100k to 10M.");
		expect(compactAtHint(true)).toBe("Enter a point from 100k to 10M.");
	});
});

describe("a device's defaults", () => {
	it("are the points, Model's own and Custom…, keeping another the device has", () => {
		expect(compactAtDefaultOptions(200_000).map((o) => o.value)).toEqual([
			"100000",
			"150000",
			"200000",
			"300000",
			"500000",
			"0",
			"custom",
		]);
		expect(compactAtDefaultOptions(1_000_000).map((o) => o.label)).toContain("1M");
		expect([0, 200_000, undefined].map(compactAtDefaultValue)).toEqual(["0", "200000", "0"]);
		expect(["0", "150000", "x"].map(compactAtDefaultFrom)).toEqual([0, 150_000, 0]);
	});

	it("gives a row for Claude Code, then Codex", () => {
		const rows = compactAtDefaultRows({ claude_compact_at: 0, codex_compact_at: 300_000 });
		expect(rows.map((r) => [r.field, r.title, r.value])).toEqual([
			["claude_compact_at", "Claude Code compacts at", "0"],
			["codex_compact_at", "Codex compacts at", "300000"],
		]);
	});

	it("says where the meter's tick is", () => {
		expect(compactsAtText(200_000)).toBe("Compacts at 200k");
	});

	it("marks the meter only below the window's end", () => {
		expect(compactTick(200_000, 1_000_000)).toBe(20);
		expect(compactTick(200_000, 200_000)).toBeNull();
		expect(compactTick(300_000, 200_000)).toBeNull();
		expect(compactTick(null, 1_000_000)).toBeNull();
		expect(compactTick(200_000, 0)).toBeNull();
	});
});
