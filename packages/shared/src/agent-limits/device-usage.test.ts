// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { AgentUsage } from "../bindings";
import { setLanguageChoice } from "../i18n";
import { agent, device, entities, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { deviceLimitsOf, pressurePill, topAgents, usageOnDevice } from "./device-usage";
import { GIB, memoryBar } from "./usage";

const usage = (memory: number, over: Partial<AgentUsage> = {}): AgentUsage => ({
	memory,
	cli: 0.5 * GIB,
	cpu: null,
	...over,
});

const view = applySnapshot({
	seq: 1,
	entities: entities({
		devices: [
			device({
				id: "mac",
				limits: { pressure: "warning", total: 36 * GIB, maxd: 0.3 * GIB, agents: 3 * GIB },
			}),
			device({ id: "box" }),
		],
		workspaces: [
			workspace({ id: "w-mac", device: "mac" }),
			workspace({ id: "w-box", device: "box" }),
		],
		agents: [
			agent({ id: "a", title: "Release", workspace: "w-mac", usage: usage(2 * GIB) }),
			agent({
				id: "b",
				title: "Docs",
				workspace: "w-mac",
				usage: usage(1 * GIB, { growing: true }),
			}),
			agent({ id: "c", title: "Quiet", workspace: "w-mac" }),
			agent({ id: "d", title: "Elsewhere", workspace: "w-box", usage: usage(GIB) }),
		],
	}),
});

afterEach(() => setLanguageChoice("en"));

describe("usageOnDevice", () => {
	it("takes the agents on the device that report usage", () => {
		expect(usageOnDevice(view, "mac").map((u) => u.title)).toEqual(["Release", "Docs"]);
		expect(usageOnDevice(view, "box").map((u) => u.agent)).toEqual(["d"]);
		expect(usageOnDevice(view, "gone")).toEqual([]);
	});
});

describe("deviceLimitsOf", () => {
	it("reads what the device's maxd reports, or nothing", () => {
		expect(deviceLimitsOf(view, "mac")?.pressure).toBe("warning");
		expect(deviceLimitsOf(view, "box")).toBeNull();
	});
});

describe("pressurePill", () => {
	it("names the device and how short of memory it is", () => {
		expect(pressurePill("Mac", "warning")).toBe("Mac memory: Warning");
		expect(pressurePill("devbox", "normal")).toBe("devbox memory: Normal");
	});
});

describe("topAgents", () => {
	it("lists the bar's agents with their split, or Growing", () => {
		const agents = usageOnDevice(view, "mac");
		const bar = memoryBar(deviceLimitsOf(view, "mac")!, agents);
		expect(topAgents(bar, agents)).toEqual([
			{
				agent: "a",
				title: "Release",
				bytes: 2 * GIB,
				split: "CLI 0.5 GB, tools it started 1.5 GB",
				growing: false,
			},
			{ agent: "b", title: "Docs", bytes: GIB, split: null, growing: true },
		]);
	});
});
