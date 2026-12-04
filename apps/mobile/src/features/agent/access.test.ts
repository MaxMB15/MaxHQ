// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ControlGrant, Entity, Permission } from "@maxhq/shared/bindings";
import { agent, device, entities, NOW, project, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { heldAccess, heldTests, reachedBy } from "./access";

const view = (extra: Entity[] = []) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "mac", name: "Mac" }),
					device({ id: "devbox", name: "Devbox" }),
				],
				projects: [project("site", "Website")],
				workspaces: [
					workspace({ id: "w-mac", device: "mac" }),
					workspace({ id: "w-box", device: "devbox" }),
				],
				agents: [
					agent({ id: "planner", title: "Planner", workspace: "w-mac" }),
					agent({ id: "review", title: "Reviewer", workspace: "w-mac" }),
					agent({
						id: "notes",
						title: "Release notes",
						workspace: "w-box",
						permission: { requested: "full_access", effective: null },
					}),
				],
			}),
			...extra,
		],
	});

const grant = (over: Partial<Permission> & { id: string }): Permission => ({
	holder: { kind: "agent", agent: "planner" },
	home: "mac",
	devices: ["mac", "devbox"],
	vendors: ["claude"],
	accounts: null,
	places: null,
	depth: 2,
	...over,
});

const pillPick = {
	target: { type: "agent", agent: "notes", device: "devbox" },
	level: "control",
	pill: { until: "revoked", at: NOW - 60_000 },
} as const;

describe("heldAccess", () => {
	it("shows a grant from before reach as All, with the banner saying so", () => {
		const v = view();
		const access = heldAccess(v, v.tables.agent.get("planner")!, grant({ id: "p1" }), NOW);
		expect(access.reach).toBe("All on its devices");
		expect(access.banner).toBe(
			"Reaches 2 agents. Planner can read, message and stop any agent on Mac and Devbox, including the 1 in Full access. It was made before you could narrow it."
		);
		const chosen = heldAccess(
			v,
			v.tables.agent.get("planner")!,
			grant({ id: "p1", reach: "all" }),
			NOW
		);
		expect(chosen.banner).not.toMatch(/before you could narrow/);
	});

	it("lists the picks that count, with Take back on a pill's", () => {
		const v = view();
		const held = grant({
			id: "p1",
			reach: "own",
			starts: false,
			picks: [
				{ target: { type: "agent", agent: "review", device: "mac" } },
				{ target: { type: "project", project: "site" }, level: "control" },
				pillPick,
			],
		});
		const access = heldAccess(v, v.tables.agent.get("planner")!, held, NOW);
		expect(access).toMatchObject({
			reach: "Its own",
			banner: null,
			starts: "No",
			expires: "Never",
		});
		expect(access.picks).toHaveLength(1);
		expect(access.picks[0]).toMatchObject({
			name: "Release notes",
			takeBack: {
				question: {
					title: "Take back control?",
					detail: "Planner can no longer message, stop or move Release notes.",
				},
				grant: { holder: "planner", target: "notes", target_device: "devbox" },
			},
		});
		expect(access.picks[0]!.line).toMatch(/^Can control · from your message, /);
		const picked = heldAccess(
			v,
			v.tables.agent.get("planner")!,
			{ ...held, reach: "picked" },
			NOW
		);
		expect(picked.picks.map((row) => [row.name, row.line, row.takeBack === null])).toEqual([
			["Reviewer", "Can read", true],
			["Website", "Can control · Project", true],
			["Release notes", access.picks[0]!.line, false],
		]);
	});
});

describe("heldTests", () => {
	const hosting = (on: string, kinds: string[]): Entity =>
		({
			entity: "device_settings",
			device: on,
			default_permission: "auto",
			workspace_network: null,
			workspace_pool: null,
			test_hosts: { kinds },
		}) as Entity;

	it("shows the mode with what it does, and under Allowed each kind with its hosts", () => {
		const v = view([hosting("mac", ["ios_simulator"]), hosting("devbox", ["ios_simulator"])]);
		const tests = heldTests(
			v,
			grant({ id: "p1", tests: "allowed", test_kinds: ["ios_simulator", "linux"] }),
			NOW
		);
		expect(tests.mode).toBe("Allowed");
		expect(tests.hint).toBe(
			"It leases these kinds without asking. Kinds you leave out still ask."
		);
		expect(tests.kinds).toEqual([
			{ kind: "ios_simulator", name: "iOS Simulator", hosts: "On Mac and Devbox" },
			{ kind: "linux", name: "Linux", hosts: "None of its devices host it." },
		]);
		expect(tests.timed).toEqual([]);
	});

	it("lists no kinds under Ask each time or Off, and reads an old grant by its kinds", () => {
		const v = view();
		const asks = heldTests(v, grant({ id: "p1", test_kinds: ["linux"], tests: "ask" }), NOW);
		expect([asks.mode, asks.kinds]).toEqual(["Ask each time", []]);
		const off = heldTests(v, grant({ id: "p1", test_kinds: ["linux"], tests: "off" }), NOW);
		expect([off.mode, off.hint, off.kinds]).toEqual([
			"Off",
			"Lease calls are refused without asking.",
			[],
		]);
		expect(heldTests(v, grant({ id: "p1" }), NOW).mode).toBe("Ask each time");
		expect(heldTests(v, grant({ id: "p1", test_kinds: ["linux"] }), NOW).mode).toBe("Allowed");
	});

	it("lists what you allowed for a time, soonest end first, without the ended", () => {
		const v = view();
		const tests = heldTests(
			v,
			grant({
				id: "p1",
				timed: [
					{ right: { type: "start", device: "devbox" }, until: NOW + 4 * 60 * 60_000 },
					{
						right: { type: "lease", kind: "ios_simulator", device: "mac" },
						until: NOW + 15 * 60_000,
					},
					{
						right: { type: "agent", agent: "notes", device: "devbox", level: "read" },
						until: NOW - 1,
					},
				],
			}),
			NOW
		);
		expect(tests.timed.map((row) => row.title)).toEqual([
			"iOS Simulator leases on Mac",
			"Starting agents on Devbox",
		]);
		expect(tests.timed.every((row) => row.detail.startsWith("Until "))).toBe(true);
	});
});

describe("reachedBy", () => {
	it("lists who reaches the agent, with Take back only for a pill", () => {
		const pill: ControlGrant = {
			permission: "p1",
			holder: "planner",
			target: "notes",
			target_device: "devbox",
			pill: { until: "revoked", message: null, at: NOW - 60_000 },
		};
		const v = view([{ entity: "agent_controls", device: "devbox", grants: [pill] }]);
		const notes = v.tables.agent.get("notes")!;
		const rows = reachedBy(
			v,
			[
				grant({ id: "p1", reach: "own", picks: [pillPick] }),
				grant({
					id: "p2",
					holder: { kind: "agent", agent: "review" },
					devices: ["devbox"],
				}),
			],
			notes,
			NOW
		);
		expect(
			rows.map((row) => [
				row.name,
				row.line.split(" · ")[0],
				row.takeBack?.grant.holder ?? null,
			])
		).toEqual([
			["Planner", "Can control", "planner"],
			["Reviewer", "Can control", null],
		]);
		expect(rows[0]!.takeBack).toMatchObject({
			question: { detail: "Planner can no longer message, stop or move Release notes." },
			grant: { holder: "planner", target: "notes", target_device: "devbox" },
		});
		expect(rows[1]!.line).toBe("Can control · reaches all on Devbox");
		expect(reachedBy(v, [], v.tables.agent.get("review")!, NOW)).toEqual([]);
	});
});
