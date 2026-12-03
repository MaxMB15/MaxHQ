// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { AGENT_ACCESS_SINCE, type Entity, type Permission } from "../bindings";
import { NO_LIMITS } from "../data/source";
import { agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	grantRows,
	grantWithPick,
	holdsControl,
	pickChoices,
	pickNote,
	reachCandidates,
	reachDraft,
	reachersOf,
	reachLine,
	reachOver,
	startsSummary,
	takesAgentAccess,
	wideBanner,
	wideWarning,
	withoutAgent,
	withReach,
} from "./grant";

const DAY = 24 * 60 * 60 * 1000;
const DEFAULTS = {
	limits: { max_started: null, max_running: null, usage_cap_percent: null, expires_at: null },
	depth: 2,
};

const grant = (
	over: Partial<Omit<Permission, "holder">> & { id: string; holder: string }
): Permission => ({
	home: "mac",
	devices: ["mac"],
	vendors: ["claude", "codex"],
	accounts: null,
	places: null,
	depth: 2,
	...over,
	holder: { kind: "agent", agent: over.holder },
});

const view = (extra: Entity[] = [], protocol = AGENT_ACCESS_SINCE) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				links: [
					link({ id: "this Mac", device: "mac", protocol }),
					link({ id: "Devbox", device: "box", protocol: AGENT_ACCESS_SINCE - 1 }),
				],
				devices: [device({ id: "mac" }), device({ id: "box" })],
				projects: [project("p-site", "Website"), project("p-hq", "MaxHQ")],
				workspaces: [
					workspace({ id: "w-mac", device: "mac", project: "p-hq" }),
					workspace({ id: "w-site", device: "mac", project: "p-site" }),
					workspace({ id: "w-box", device: "box" }),
				],
				agents: [
					agent({ id: "planner", title: "Planner", workspace: "w-mac", control: "held" }),
					agent({
						id: "notes",
						title: "Release notes",
						workspace: "w-mac",
						permission: { requested: "full_access", effective: null },
					}),
					agent({ id: "site", title: "Landing page", workspace: "w-site" }),
					agent({ id: "boxed", title: "Box agent", workspace: "w-box" }),
					agent({
						id: "child",
						title: "Builder",
						workspace: "w-mac",
						control: "held",
						parent: null,
						origin: {
							permission: "perm-planner",
							by: { kind: "agent", agent: "planner" },
							device: "mac",
						},
					}),
				],
			}),
			...extra,
		],
	});

const pill = { until: "revoked" as const, message: null, at: NOW - 5 * 60_000 };

describe("reachDraft and withReach", () => {
	it("starts a new grant at its own agents, allowed to start agents", () => {
		expect(reachDraft(undefined)).toEqual({ reach: "own", picks: [], starts: true });
	});

	it("reads a grant saved before reach as All", () => {
		expect(reachDraft(grant({ id: "g", holder: "planner" })).reach).toBe("all");
	});

	it("always names the reach, keeps picks only under Picked and never sends pills", () => {
		const held = grant({
			id: "g",
			holder: "planner",
			picks: [
				{
					target: { type: "agent", agent: "notes", device: "mac" },
					level: "control",
					pill,
				},
			],
		});
		const own = withReach(held, { reach: "own", picks: [], starts: false });
		expect(own).toMatchObject({ reach: "own", picks: [], starts: false });
		const picked = withReach(held, {
			reach: "picked",
			picks: [{ target: { type: "project", project: "p-site" } }],
			starts: true,
		});
		expect(picked.picks).toEqual([
			{ target: { type: "project", project: "p-site" }, level: "read" },
		]);
		expect(
			withReach(held, { reach: "all", picks: picked.picks ?? [], starts: true }).picks
		).toEqual([]);
	});
});

describe("reachOver", () => {
	it("gives control over the agents the holder started", () => {
		const v = view();
		const g = grant({ id: "perm-planner", holder: "planner", reach: "own" });
		expect(reachOver(v, g, v.tables.agent.get("child")!)).toBe("control");
		expect(reachOver(v, g, v.tables.agent.get("notes")!)).toBeNull();
	});

	it("reaches every agent on the devices All names, and no others", () => {
		const v = view();
		const g = grant({ id: "g", holder: "planner" });
		expect(reachOver(v, g, v.tables.agent.get("notes")!)).toBe("control");
		expect(reachOver(v, g, v.tables.agent.get("boxed")!)).toBeNull();
	});

	it("counts sheet picks only under Picked, and pills always", () => {
		const v = view();
		const picks = [
			{ target: { type: "project" as const, project: "p-site" }, level: "read" as const },
			{
				target: { type: "agent" as const, agent: "notes", device: "mac" },
				level: "control" as const,
				pill,
			},
		];
		const picked = grant({ id: "g", holder: "planner", reach: "picked", picks });
		expect(reachOver(v, picked, v.tables.agent.get("site")!)).toBe("read");
		expect(reachOver(v, picked, v.tables.agent.get("notes")!)).toBe("control");
		const own = grant({ id: "g", holder: "planner", reach: "own", picks });
		expect(reachOver(v, own, v.tables.agent.get("site")!)).toBeNull();
		expect(reachOver(v, own, v.tables.agent.get("notes")!)).toBe("control");
	});

	it("tells whether control is already held, from a pill grant or the reach", () => {
		const v = view([
			{
				entity: "agent_controls",
				device: "mac",
				grants: [
					{
						permission: "g",
						holder: "planner",
						target: "site",
						target_device: "mac",
						pill,
					},
				],
			},
		]);
		const g = grant({ id: "perm-planner", holder: "planner", reach: "own" });
		expect(holdsControl(v, [g], "planner", "site")).toBe(true);
		expect(holdsControl(v, [g], "planner", "child")).toBe(true);
		expect(holdsControl(v, [g], "planner", "notes")).toBe(false);
	});
});

describe("wording", () => {
	it("warns what a grant at All reaches", () => {
		const v = view();
		expect(wideWarning(v, grant({ id: "g", holder: "planner", reach: "all" }), "Planner")).toBe(
			"Reaches 3 agents. Planner can read, message and stop any agent on this Mac, including the 1 in Full access."
		);
		expect(wideWarning(v, grant({ id: "g", holder: "planner" }), "Planner")).toContain(
			"It was made before you could narrow it."
		);
	});

	it("shows the Settings banner only while a grant is at All", () => {
		expect(wideBanner([grant({ id: "a", holder: "planner", reach: "own" })])).toBeNull();
		expect(
			wideBanner([grant({ id: "a", holder: "planner" }), grant({ id: "b", holder: "notes" })])
		).toBe(
			"2 grants reach every agent on their devices. They were made before you could narrow them. Open one to pick what it reaches."
		);
	});

	it("says what a grant reaches in a few words", () => {
		const v = view();
		expect(reachLine(v, grant({ id: "a", holder: "planner" }))).toBe("All on this Mac");
		expect(
			reachLine(
				v,
				grant({
					id: "a",
					holder: "planner",
					reach: "picked",
					starts: false,
					picks: [{ target: { type: "agent", agent: "notes", device: "mac" } }],
				})
			)
		).toBe("Release notes (read)");
		expect(
			reachLine(
				v,
				grant({
					id: "a",
					holder: "planner",
					reach: "picked",
					picks: [
						{
							target: { type: "agent", agent: "notes", device: "mac" },
							level: "control",
						},
						{ target: { type: "agent", agent: "site", device: "mac" } },
						{ target: { type: "project", project: "p-site" } },
					],
				})
			)
		).toBe("Its own, 2 agents, 1 project");
		expect(
			reachLine(v, grant({ id: "a", holder: "planner", reach: "own", starts: false }))
		).toBe("None");
	});

	it("sums up the start rules, leaving the grant's end to its own line", () => {
		expect(
			startsSummary(
				view(),
				grant({
					id: "a",
					holder: "planner",
					limits: { ...NO_LIMITS, max_running: 4, expires_at: NOW + DAY },
				}),
				NOW
			)
		).toBe("Claude or Codex · this Mac · 2 levels deep · 4 at once");
	});
});

describe("the Settings table", () => {
	it("lists agents, then tasks, then keys, each with what it starts, reaches and when it ends", () => {
		const rows = grantRows(
			view(),
			[
				{ ...grant({ id: "k", holder: "x" }), holder: { kind: "key", key: "key-1" } },
				grant({
					id: "r",
					holder: "notes",
					reach: "picked",
					starts: false,
					picks: [{ target: { type: "agent", agent: "site", device: "mac" } }],
					limits: { ...NO_LIMITS, expires_at: NOW + 30 * DAY },
				}),
				grant({ id: "p", holder: "planner", reach: "own" }),
			],
			[{ id: "key-1", name: "Deploy script" }],
			NOW
		);
		expect(rows.map((row) => [row.name, row.starts, row.reaches, row.expires])).toEqual([
			["Planner", "this Mac", "Its own", "Never"],
			["Release notes", "No", "Landing page (read)", "30 days"],
			["Deploy script key", "this Mac", "All on this Mac", "Never"],
		]);
	});
});

describe("who can reach an agent", () => {
	it("lists the starter, each pill and the grants that reach it, with what each button does", () => {
		const v = view([
			{
				entity: "agent_controls",
				device: "mac",
				grants: [
					{
						permission: "n",
						holder: "notes",
						target: "child",
						target_device: "mac",
						pill,
					},
				],
			},
		]);
		const rows = reachersOf(
			v,
			[
				grant({ id: "perm-planner", holder: "planner", reach: "own" }),
				grant({ id: "w", holder: "site" }),
			],
			v.tables.agent.get("child")!,
			NOW
		);
		expect(rows.map((row) => [row.name, row.level, row.why, row.action])).toEqual([
			["Planner", "control", "started it", null],
			["Release notes", "control", "from your message, 14:43", "take_back"],
			["Landing page", "control", "reaches all on this Mac", "narrow"],
		]);
	});

	it("names a key by its name, as the key list gives it", () => {
		const v = view();
		const key: Permission = {
			...grant({ id: "k", holder: "unused" }),
			holder: { kind: "key", key: "key-1" },
		};
		const target = v.tables.agent.get("notes")!;
		expect(
			reachersOf(v, [key], target, NOW, [{ id: "key-1", name: "Deploy script" }]).map(
				(row) => row.name
			)
		).toEqual(["Deploy script key"]);
		expect(reachersOf(v, [key], target, NOW).map((row) => row.name)).toEqual(["An access key"]);
	});

	it("offers the agents that don't reach it yet and gives one a narrow grant", () => {
		const v = view();
		const target = v.tables.agent.get("notes")!;
		const permissions = [grant({ id: "w", holder: "site" })];
		const offered = reachCandidates(
			v,
			permissions,
			reachersOf(v, permissions, target, NOW),
			target
		);
		expect(offered.map((each) => each.id)).toEqual(["child", "planner"]);
		const planner = v.tables.agent.get("planner")!;
		expect(pickNote(permissions, planner, target)).toBe(
			"Planner has no access yet. This gives it access to Release notes only. It can't start agents."
		);
		const made = grantWithPick(v, permissions, planner, target, "control", {
			id: "new",
			defaults: DEFAULTS,
			now: NOW,
		});
		expect(made).toMatchObject({
			id: "new",
			reach: "picked",
			starts: false,
			picks: [{ target: { type: "agent", agent: "notes", device: "mac" }, level: "control" }],
		});
	});

	it("takes one agent off a grant's picks and keeps the rest", () => {
		const held = grant({
			id: "p",
			holder: "planner",
			reach: "picked",
			picks: [
				{ target: { type: "agent", agent: "notes", device: "mac" }, level: "control" },
				{ target: { type: "project", project: "p-site" } },
			],
		});
		expect(withoutAgent(held, "notes")).toMatchObject({
			reach: "picked",
			picks: [{ target: { type: "project", project: "p-site" }, level: "read" }],
		});
	});

	it("adds the pick to a grant that reached only its own agents", () => {
		const v = view();
		const permissions = [grant({ id: "p", holder: "planner", reach: "own" })];
		const planner = v.tables.agent.get("planner")!;
		const target = v.tables.agent.get("site")!;
		expect(pickNote(permissions, planner, target)).toBe(
			"Planner reaches only its own agents now. This adds Landing page."
		);
		expect(
			grantWithPick(v, permissions, planner, target, "read", {
				id: "new",
				defaults: DEFAULTS,
				now: NOW,
			})
		).toMatchObject({ id: "p", reach: "picked", starts: true });
	});
});

describe("what the sheet can add", () => {
	it("leaves out the holder, what it started and what it picked, then lists projects", () => {
		const choices = pickChoices(view(), { kind: "agent", agent: "planner" }, [
			{ target: { type: "agent", agent: "site", device: "mac" } },
		]);
		expect(choices.map((choice) => choice.title)).toEqual([
			"Box agent",
			"Release notes",
			"Project: MaxHQ",
			"Project: Website",
		]);
	});
});

describe("takesAgentAccess", () => {
	it("follows the device's maxd", () => {
		const v = view();
		expect(takesAgentAccess(v, "mac")).toBe(true);
		expect(takesAgentAccess(v, "box")).toBe(false);
		expect(takesAgentAccess(v, "gone")).toBe(false);
	});
});
