// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { DeviceReach } from "@maxhq/shared/status/reach";
import { agent, attention, entities, link, MIN, NOW, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { agentSummary, reachSummary, windDownStep } from "./summary";

const reach = (look: DeviceReach["look"]): DeviceReach => ({
	id: look,
	name: look,
	look,
	title: "",
	detail: "",
	reached: look === "live",
	via: null,
	routes: [],
	pairAgain: false,
	version: null,
});

describe("reachSummary", () => {
	it("counts the live, the connecting and the rest", () => {
		expect(
			reachSummary(
				["live", "live", "connecting", "unreachable", "agent_down"].map((look) =>
					reach(look as DeviceReach["look"])
				)
			)
		).toBe("2 live, 1 connecting, 2 not working");
		expect(reachSummary([reach("live")])).toBe("1 live");
	});
});

describe("agentSummary", () => {
	const view = applySnapshot({
		seq: 1,
		entities: entities({
			links: [
				link({ id: "box", device: "dev-box" }),
				link({ id: "empty", device: "dev-empty" }),
			],
			workspaces: [workspace({ id: "w1", device: "dev-box" })],
			agents: [
				agent({ id: "a", workspace: "w1" }),
				agent({
					id: "b",
					workspace: "w1",
					activity: { state: "needs_input", attention: "e" },
				}),
				agent({ id: "sub", workspace: "w1", parent: "a" }),
			],
		}),
	});

	it("counts a device's agents and those waiting on you, without sub-agents", () => {
		expect(agentSummary(view, "box")).toBe("2 agents, 1 needs you");
	});

	it("says nothing for a device with no agents", () => {
		expect(agentSummary(view, "empty")).toBeNull();
	});

	it("counts an agent that works on while an action it asked of you waits", () => {
		const busy = applySnapshot({
			seq: 1,
			entities: entities({
				links: [link({ id: "box", device: "dev-box" })],
				workspaces: [workspace({ id: "w1", device: "dev-box" })],
				agents: [agent({ id: "a", workspace: "w1", activity: { state: "busy" } })],
				attention: [
					attention({
						id: "act",
						agent: "a",
						kind: "action",
						summary: "Plug your iPhone into this Mac",
						options: [],
						created_at: NOW - MIN,
						action: {
							ask: {
								title: "Plug your iPhone into this Mac",
								why: "To test",
								need: "optional",
								fallback: "use the emulator",
								device: "dev-box",
								device_name: "box",
							},
							clock: { alerted_at: NOW - MIN, later_until: null },
							item: "maxhq-action-act",
						},
					}),
				],
			}),
		});
		expect(agentSummary(busy, "box", NOW)).toBe("1 agent, 1 needs you");
	});
});

describe("windDownStep", () => {
	it("needs the phone's switch once the device could wind down", () => {
		expect(windDownStep(true, false, true)).toBe("ready");
		expect(windDownStep(true, false, false)).toBe("needs_switch");
	});

	it("is off while the device is away or winds down already, whatever the switch says", () => {
		for (const lets of [true, false]) {
			expect(windDownStep(false, false, lets)).toBe("off");
			expect(windDownStep(true, true, lets)).toBe("off");
		}
	});
});
