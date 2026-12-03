// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { type PillHolder, pillLevels, toggled } from "@maxhq/shared/agent-access/pill-level";
import type { AgentRef, Segment } from "@maxhq/shared/pills/draft";
import { agent, device, entities, link, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { controlPills, factsLine, readOnlyLines } from "./levels";

// The planner on the Mac writes to the reviewer on the Mac, release notes
// on the devbox, and a builder on an older box.
const view = () =>
	applySnapshot({
		seq: 1,
		entities: entities({
			devices: [
				device({ id: "mac", name: "Mac" }),
				device({ id: "devbox", name: "Devbox" }),
				device({ id: "old", name: "Old box" }),
			],
			links: [
				link({ id: "l-mac", device: "mac", name: "Mac", protocol: 82 }),
				link({ id: "l-box", device: "devbox", name: "Devbox", protocol: 82 }),
				link({ id: "l-old", device: "old", name: "Old box", protocol: 77 }),
			],
			workspaces: [
				workspace({ id: "w-mac", device: "mac" }),
				workspace({ id: "w-box", device: "devbox" }),
				workspace({ id: "w-old", device: "old" }),
			],
			agents: [
				agent({ id: "planner", title: "Planner", workspace: "w-mac" }),
				agent({ id: "review", title: "Reviewer", workspace: "w-mac" }),
				agent({ id: "notes", title: "Release notes", workspace: "w-box" }),
				agent({ id: "builder", title: "Builder", workspace: "w-old" }),
			],
		}),
	});

const pillFor = (id: string, title: string, on: string, level?: "read" | "control"): AgentRef => ({
	type: "agent",
	agent: id,
	title,
	vendor: "claude",
	device: on,
	excerpt: null,
	...(level ? { level } : {}),
});

const text = (words: string): Segment => ({ type: "text", text: words });
const placed = (pill: AgentRef): Segment => ({ type: "pill", pill });

const PLANNER: PillHolder = { agent: "planner", device: "mac", lets: true };

describe("controlPills", () => {
	it("gives the pills a message's levels make Control", () => {
		const segments = [
			text("look at "),
			placed(pillFor("review", "Reviewer", "mac")),
			text(" "),
			placed(pillFor("builder", "Builder", "old")),
			text(" "),
			placed(pillFor("notes", "Release notes", "devbox", "read")),
		];
		const chosen = toggled(segments, pillLevels(view(), segments, PLANNER, "en"), 1);
		const levels = pillLevels(view(), chosen, PLANNER, "en");
		expect([...controlPills(levels)].map((pill) => pill.agent)).toEqual(["review"]);
	});
});

describe("the confirm's words", () => {
	it("names the mode and device, and another device", () => {
		const facts = {
			mode: "full_access",
			device: "devbox",
			deviceName: "Devbox",
			holderDevice: "mac",
			crossesDevices: true,
		} as const;
		expect(factsLine(facts, "Planner")).toBe(
			"Runs in Full access on Devbox, another device than Planner's."
		);
		expect(factsLine({ ...facts, crossesDevices: false }, "Planner")).toBe(
			"Runs in Full access on Devbox."
		);
		expect(factsLine({ ...facts, mode: null, crossesDevices: false }, "Planner")).toBe(
			"Runs on Devbox."
		);
		expect(
			factsLine({ ...facts, device: null, deviceName: null, mode: null }, "Planner")
		).toBeNull();
	});

	it("says why pills stay at Read, once each", () => {
		const segments = [
			text("take over "),
			placed(pillFor("builder", "Builder", "old")),
			text(" and take over "),
			placed(pillFor("review", "Reviewer", "mac")),
			text(" and "),
			placed(pillFor("notes", "Release notes", "devbox")),
		];
		const v = view();
		expect(readOnlyLines(v, pillLevels(v, segments, PLANNER, "en"))).toEqual([
			"Builder stays at Read, since maxd on Old box is older than control pills.",
		]);
		const phone = { ...PLANNER, lets: false };
		expect(readOnlyLines(v, pillLevels(v, segments, phone, "en"))).toEqual([
			"Builder stays at Read, since maxd on Old box is older than control pills.",
			"Pills stay at Read from this phone.",
		]);
		const unknown = { ...PLANNER, device: null };
		expect(readOnlyLines(v, pillLevels(v, segments, unknown, "en"))).toEqual([
			"Builder stays at Read until MaxHQ knows where this agent runs.",
			"Reviewer stays at Read until MaxHQ knows where this agent runs.",
			"Release notes stays at Read until MaxHQ knows where this agent runs.",
		]);
	});
});
