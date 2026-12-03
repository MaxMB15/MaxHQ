// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { i18n } from "../i18n";
import { agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import type { ControlGrant, Entity, Permission } from "../bindings";

import {
	alreadyControls,
	countedPicks,
	expiresLine,
	grantFacts,
	knowsAgentAccess,
	levelLabel,
	reachLabel,
	reachLine,
	reachRowLine,
	startsLine,
	whoReaches,
	wideBanner,
	wideLine,
} from "./reach-lines";

const view = (extra: Entity[] = []) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "mac", name: "Mac" }),
					device({ id: "devbox", name: "Devbox" }),
				],
				links: [
					link({ id: "l-mac", device: "mac", name: "Mac", protocol: 82 }),
					link({ id: "l-box", device: "devbox", name: "Devbox", protocol: 81 }),
				],
				projects: [project("site", "Website")],
				workspaces: [
					workspace({ id: "w-mac", device: "mac" }),
					workspace({ id: "w-box", device: "devbox" }),
					workspace({ id: "w-site", device: "mac", project: "site" }),
				],
				agents: [
					agent({ id: "planner", title: "Planner", workspace: "w-mac" }),
					agent({
						id: "notes",
						title: "Release notes",
						workspace: "w-box",
						permission: { requested: "auto", effective: "full_access" },
					}),
					agent({ id: "review", title: "Reviewer", workspace: "w-mac" }),
					agent({ id: "page", title: "Landing page", workspace: "w-site" }),
					agent({
						id: "child",
						title: "Builder",
						workspace: "w-mac",
						origin: {
							permission: "p-planner",
							by: { kind: "agent", agent: "planner" },
							device: "mac",
						},
					}),
				],
			}),
			...extra,
		],
	});

const permission = (over: Partial<Permission> & { id: string }): Permission => ({
	holder: { kind: "agent", agent: "planner" },
	home: "mac",
	devices: ["mac"],
	vendors: ["claude"],
	accounts: null,
	places: null,
	depth: 2,
	...over,
});

const pill = (holder: string, target: string): ControlGrant => ({
	permission: `p-${holder}`,
	holder,
	target,
	target_device: "mac",
	pill: { until: "revoked", message: null, at: NOW - 60_000 },
});

const controls = (grants: ControlGrant[]): Entity => ({
	entity: "agent_controls",
	device: "mac",
	grants,
});

describe("knowsAgentAccess", () => {
	it("needs a maxd from agent access on", () => {
		expect(knowsAgentAccess(view(), "mac")).toBe(true);
		expect(knowsAgentAccess(view(), "devbox")).toBe(false);
		expect(knowsAgentAccess(view(), "gone")).toBe(false);
	});
});

describe("reachLine", () => {
	it("reads a grant from before reach as all on its devices", () => {
		expect(reachLine(view(), permission({ id: "p1" }))).toBe("All on Mac");
		expect(reachLine(view(), permission({ id: "p1", devices: ["mac", "devbox"] }))).toBe(
			"All on 2 devices"
		);
	});

	it("counts picks under Picked and pills whatever the reach", () => {
		const picks: Permission["picks"] = [
			{ target: { type: "agent", agent: "review", device: "mac" }, level: "read" },
			{ target: { type: "project", project: "site" }, level: "control" },
			{
				target: { type: "agent", agent: "notes", device: "devbox" },
				level: "control",
				pill: { at: NOW },
			},
		];
		expect(reachLine(view(), permission({ id: "p1", reach: "picked", picks }))).toBe(
			"Its own, 2 agents, 1 project"
		);
		const own = permission({ id: "p1", reach: "own", picks });
		expect(countedPicks(own)).toHaveLength(1);
		expect(reachLine(view(), own)).toBe("Its own, 1 agent");
	});

	it("names the one agent a grant that can't start reaches", () => {
		expect(
			reachLine(
				view(),
				permission({
					id: "p1",
					reach: "picked",
					starts: false,
					picks: [{ target: { type: "agent", agent: "notes", device: "devbox" } }],
				})
			)
		).toBe("Release notes (read)");
		expect(reachLine(view(), permission({ id: "p1", reach: "own", starts: false }))).toBe(
			"No agents"
		);
	});
});

describe("startsLine and expiresLine", () => {
	it("says where it starts agents, or No", () => {
		expect(startsLine(view(), permission({ id: "p1", devices: ["mac", "devbox"] }))).toBe(
			"Mac and Devbox"
		);
		expect(startsLine(view(), permission({ id: "p1", starts: false }))).toBe("No");
	});

	it("says Never without an end", () => {
		expect(expiresLine(permission({ id: "p1" }), NOW)).toBe("Never");
		expect(
			expiresLine(
				permission({
					id: "p1",
					limits: {
						max_started: null,
						max_running: null,
						usage_cap_percent: null,
						expires_at: NOW + 60_000,
					},
				}),
				NOW
			)
		).not.toBe("Never");
	});
});

describe("reachLabel and grantFacts", () => {
	it("names each reach as its choice reads", () => {
		expect((["own", "picked", "all"] as const).map(reachLabel)).toEqual([
			"Its own",
			"Picked",
			"All on its devices",
		]);
	});

	it("gives a row's facts, label first", () => {
		expect(grantFacts(view(), permission({ id: "p1", reach: "own" }), NOW)).toEqual([
			["Starts agents", "Mac"],
			["Reaches", "Its own"],
			["Expires", "Never"],
		]);
	});

	it("words Read as the level, not as the past tense", async () => {
		await i18n.changeLanguage("de");
		try {
			expect([levelLabel("read"), levelLabel("control")]).toEqual(["Lesen", "Kontrolle"]);
		} finally {
			await i18n.changeLanguage("en");
		}
		expect(levelLabel("read")).toBe("Read");
	});
});

describe("the banners", () => {
	it("counts grants still at All", () => {
		expect(wideBanner([permission({ id: "p1", reach: "own" })])).toBeNull();
		expect(
			wideBanner([permission({ id: "p1" }), permission({ id: "p2", reach: "all" })])
		).toMatch(/^2 grants reach every agent/);
		expect(wideBanner([permission({ id: "p1" })])).toBe(
			"1 grant reaches every agent on its devices. It was made before you could narrow it."
		);
	});

	it("names what a grant at All reaches, and the agents in Full access", () => {
		expect(wideLine(view(), permission({ id: "p1", devices: ["mac", "devbox"] }))).toBe(
			"Planner can read, message and stop any agent on Mac and Devbox. 1 of them runs in Full access."
		);
		expect(wideLine(view(), permission({ id: "p1" }))).toBe(
			"Planner can read, message and stop any agent on Mac."
		);
	});
});

describe("whoReaches", () => {
	it("lists who started it, picked it, its project and grants at All", () => {
		const permissions = [
			permission({ id: "p-planner", reach: "own" }),
			permission({
				id: "p-review",
				holder: { kind: "agent", agent: "review" },
				reach: "picked",
				picks: [{ target: { type: "project", project: "site" } }],
			}),
			permission({ id: "p-key", holder: { kind: "key", key: "k1" } }),
		];
		const v = view();
		const child = v.tables.agent.get("child")!;
		expect(whoReaches(v, permissions, child).map((row) => [row.permission, row.how])).toEqual([
			["p-key", "all"],
			["p-planner", "started"],
		]);
		const page = v.tables.agent.get("page")!;
		const rows = whoReaches(v, permissions, page);
		expect(rows.map((row) => [row.permission, row.how, row.level])).toEqual([
			["p-key", "all", "control"],
			["p-review", "project", "read"],
		]);
		expect(reachRowLine(v, rows[1]!, page, NOW)).toBe("Read · You picked its project, Website");
	});

	it("leaves out the agent's own grant", () => {
		const v = view();
		expect(
			whoReaches(v, [permission({ id: "p-planner" })], v.tables.agent.get("planner")!)
		).toEqual([]);
	});

	it("ties a pill's pick to its grant, and shows a grant the list hasn't read yet", () => {
		const v = view([controls([pill("planner", "review"), pill("notes", "review")])]);
		const review = v.tables.agent.get("review")!;
		const rows = whoReaches(
			v,
			[
				permission({
					id: "p-planner",
					reach: "own",
					picks: [
						{
							target: { type: "agent", agent: "review", device: "mac" },
							level: "control",
							pill: { at: NOW - 60_000 },
						},
					],
				}),
			],
			review
		);
		expect(rows.map((row) => [row.permission, row.how, row.pill?.holder])).toEqual([
			["p-planner", "pill", "planner"],
			["p-notes", "pill", "notes"],
		]);
		expect(reachRowLine(v, rows[0]!, review, NOW)).toMatch(/^Control · From your message, /);
	});
});

describe("alreadyControls", () => {
	it("holds for an agent it started, a grant at Control and a pill", () => {
		const permissions = [permission({ id: "p-planner", reach: "own" })];
		const v = view([controls([pill("planner", "notes")])]);
		expect(alreadyControls(v, permissions, "planner", "child")).toBe(true);
		expect(alreadyControls(v, permissions, "planner", "notes")).toBe(true);
		expect(alreadyControls(v, [], "planner", "notes")).toBe(true);
		expect(alreadyControls(v, permissions, "planner", "review")).toBe(false);
		expect(alreadyControls(v, [permission({ id: "p-planner" })], "planner", "review")).toBe(
			true
		);
	});

	it("doesn't count Read, another holder or an agent the view lacks", () => {
		const permissions = [
			permission({
				id: "p-planner",
				reach: "picked",
				picks: [
					{ target: { type: "agent", agent: "review", device: "mac" }, level: "read" },
				],
			}),
		];
		expect(alreadyControls(view(), permissions, "planner", "review")).toBe(false);
		expect(alreadyControls(view(), permissions, "review", "child")).toBe(false);
		expect(alreadyControls(view(), [permission({ id: "p-planner" })], "planner", "gone")).toBe(
			false
		);
	});
});
