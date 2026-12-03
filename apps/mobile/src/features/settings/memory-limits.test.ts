// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { AgentUsage, DeviceLimits } from "@maxhq/shared/bindings";
import { agent, device, entities, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import {
	AGENT_COLORS,
	capsNote,
	MAXD_COLOR,
	memoryPanel,
	OTHERS_COLOR,
	pressureLook,
	topAgents,
	usagesOn,
} from "./memory-limits";

const GB = 1024 * 1024 * 1024;

const usage = (memory: number, over: Partial<AgentUsage> = {}): AgentUsage => ({
	memory,
	cli: Math.min(memory, GB / 2),
	cpu: 0,
	...over,
});

const LIMITS: DeviceLimits = {
	pressure: "warning",
	total: 36 * GB,
	maxd: 0.9 * GB,
	agents: 9.7 * GB,
};

// Six agents on the Mac and one on the devbox, which mustn't count.
const viewWith = (limits: DeviceLimits | null = LIMITS) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			agents: [
				agent({ id: "edges", title: "Workflow edges", usage: usage(2.1 * GB) }),
				agent({
					id: "calendar",
					title: "Usage calendar",
					usage: usage(1.4 * GB, { growing: true }),
				}),
				agent({ id: "leaks", title: "Memory leaks", usage: usage(1.1 * GB) }),
				agent({ id: "reset", title: "Reset expiry", usage: usage(0.6 * GB) }),
				agent({ id: "notices", title: "Stuck notices", usage: usage(0.3 * GB) }),
				agent({ id: "idle", title: "Idle one" }),
				agent({
					id: "far",
					title: "On the devbox",
					workspace: "w2",
					usage: usage(5 * GB),
				}),
			],
			workspaces: [workspace({ id: "w1" }), workspace({ id: "w2", device: "dev-box" })],
			devices: [device({ id: "dev-mac", os: "macos", limits })],
		}),
	});

describe("the agents on a device", () => {
	it("counts only the agents there that report usage", () => {
		expect(usagesOn(viewWith(), "dev-mac").map((u) => u.agent)).toEqual([
			"edges",
			"calendar",
			"leaks",
			"reset",
			"notices",
		]);
	});

	it("names the top four, with Growing on the one that grows", () => {
		const top = topAgents(usagesOn(viewWith(), "dev-mac"));
		expect(top.map(({ title, memory, note }) => [title, memory, note])).toEqual([
			["Workflow edges", "2.1 GB", "CLI 0.5 GB, tools it started 1.6 GB"],
			["Usage calendar", "1.4 GB", "Growing"],
			["Memory leaks", "1.1 GB", "CLI 0.5 GB, tools it started 0.6 GB"],
			["Reset expiry", "0.6 GB", "CLI 0.5 GB"],
		]);
	});
});

describe("the Memory card's panel", () => {
	it("colors the named agents in turn, then the others and maxd", () => {
		const panel = memoryPanel(viewWith(), "dev-mac", "this Mac");
		if (!panel) throw new Error("No panel");
		expect(panel.bar.summary).toBe("Agents use 9.7 GB of 36 GB");
		expect(panel.legend.map((item) => [item.label, item.color])).toEqual([
			["Workflow edges", AGENT_COLORS[0]],
			["Usage calendar", AGENT_COLORS[1]],
			["Memory leaks", AGENT_COLORS[2]],
			["Reset expiry", AGENT_COLORS[3]],
			["1 other agent", OTHERS_COLOR],
			["maxd", MAXD_COLOR],
		]);
		expect(panel.pressure).toEqual({ text: "Memory: Warning", tone: "warn" });
		expect(panel.caps).toBeNull();
	});

	it("shows nothing until the device reports its memory", () => {
		expect(memoryPanel(viewWith(null), "dev-mac", "this Mac")).toBeNull();
	});

	it("says why the caps don't apply, in one sentence", () => {
		expect(capsNote("maxd's service needs cgroup delegation.", "devbox")).toBe(
			"Caps don't apply on devbox. maxd's service needs cgroup delegation."
		);
		expect(capsNote(null, "devbox")).toBeNull();
		const panel = memoryPanel(
			viewWith({ ...LIMITS, caps_unavailable: "no cgroup v2 here" }),
			"dev-mac",
			"this Mac"
		);
		expect(panel?.caps).toBe("Caps don't apply on this Mac. No cgroup v2 here.");
	});

	it("tones the pressure pill by how short memory is", () => {
		expect(pressureLook("normal")).toEqual({ text: "Memory: Normal", tone: "plain" });
		expect(pressureLook("critical")).toEqual({ text: "Memory: Critical", tone: "error" });
	});
});
