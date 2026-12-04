// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	ACCESS_ASK_SINCE,
	AGENT_ACCESS_SINCE,
	type ControlGrant,
	type Entity,
	type Permission,
} from "../bindings";
import { heldBy } from "../agent-tools/scope";
import { NO_LIMITS } from "../data/source";
import { agent, device, entities, link, NOW, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	accessChip,
	activePicks,
	dropTimed,
	expiresLine,
	grantOf,
	grantRows,
	grantWithPick,
	holdsControl,
	kindHosts,
	leasesTestDevices,
	pickChoices,
	pickNote,
	reachCandidates,
	reachDraft,
	reachersOf,
	reacherLine,
	reachLine,
	reachOver,
	reachWord,
	removedTimed,
	revokeLine,
	startsLine,
	startsSummary,
	takesAgentAccess,
	takesTestDevices,
	TEST_DEVICES,
	testDevices,
	testsLine,
	timedRows,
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

const view = (extra: Entity[] = [], protocol: number = AGENT_ACCESS_SINCE) =>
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
	it("starts a new grant at its own agents, starting none and asking before each lease", () => {
		expect(reachDraft(undefined)).toEqual({
			reach: "own",
			picks: [],
			starts: false,
			tests: "ask",
			timed: [],
		});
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
		const rest = { tests: "ask" as const, timed: [] };
		const own = withReach(held, { reach: "own", picks: [], starts: false, ...rest });
		expect(own).toMatchObject({ reach: "own", picks: [], starts: false });
		const picked = withReach(held, {
			reach: "picked",
			picks: [{ target: { type: "project", project: "p-site" } }],
			starts: true,
			...rest,
		});
		expect(picked.picks).toEqual([
			{ target: { type: "project", project: "p-site" }, level: "read" },
		]);
		expect(
			withReach(held, { reach: "all", picks: picked.picks ?? [], starts: true, ...rest })
				.picks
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

// The phone's cases: a Mac, and a devbox whose maxd predates agent access.
const reachView = (extra: Entity[] = []) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "mac", name: "Mac" }),
					device({ id: "devbox", name: "Devbox" }),
				],
				links: [
					link({ id: "l-mac", device: "mac", name: "Mac", protocol: AGENT_ACCESS_SINCE }),
					link({
						id: "l-box",
						device: "devbox",
						name: "Devbox",
						protocol: AGENT_ACCESS_SINCE - 1,
					}),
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

const controlOf = (holder: string, target: string): ControlGrant => ({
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

describe("takesAgentAccess, by link", () => {
	it("needs a maxd from agent access on", () => {
		expect(takesAgentAccess(reachView(), "mac")).toBe(true);
		expect(takesAgentAccess(reachView(), "devbox")).toBe(false);
		expect(takesAgentAccess(reachView(), "gone")).toBe(false);
	});
});

describe("reachLine on two devices", () => {
	it("reads a grant from before reach as all on its devices", () => {
		expect(reachLine(reachView(), permission({ id: "p1" }))).toBe("All on Mac");
		expect(reachLine(reachView(), permission({ id: "p1", devices: ["mac", "devbox"] }))).toBe(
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
		expect(reachLine(reachView(), permission({ id: "p1", reach: "picked", picks }))).toBe(
			"Its own, 2 agents, 1 project"
		);
		const own = permission({ id: "p1", reach: "own", picks });
		expect(activePicks(own)).toHaveLength(1);
		expect(reachLine(reachView(), own)).toBe("Its own, Release notes (control)");
	});

	it("names the one agent a grant that can't start reaches", () => {
		expect(
			reachLine(
				reachView(),
				permission({
					id: "p1",
					reach: "picked",
					starts: false,
					picks: [{ target: { type: "agent", agent: "notes", device: "devbox" } }],
				})
			)
		).toBe("Release notes (read)");
		expect(reachLine(reachView(), permission({ id: "p1", reach: "own", starts: false }))).toBe(
			"None"
		);
	});
});

describe("startsLine and expiresLine", () => {
	it("says where it starts agents, or No", () => {
		expect(startsLine(reachView(), permission({ id: "p1", devices: ["mac", "devbox"] }))).toBe(
			"Mac and Devbox"
		);
		expect(startsLine(reachView(), permission({ id: "p1", starts: false }))).toBe("No");
	});

	it("says Never without an end", () => {
		expect(expiresLine(permission({ id: "p1" }), NOW)).toBe("Never");
		expect(
			expiresLine(
				permission({ id: "p1", limits: { ...NO_LIMITS, expires_at: NOW + 60_000 } }),
				NOW
			)
		).not.toBe("Never");
	});
});

describe("reachWord and a grant's row", () => {
	it("names each reach as its choice reads", () => {
		expect((["own", "picked", "all"] as const).map((reach) => reachWord({ reach }))).toEqual([
			"Its own",
			"Picked",
			"All on its devices",
		]);
	});

	it("gives a row's facts", () => {
		const [row] = grantRows(reachView(), [permission({ id: "p1", reach: "own" })], [], NOW);
		expect(row).toMatchObject({ starts: "Mac", reaches: "Its own", expires: "Never" });
	});
});

describe("the banners, for a phone", () => {
	it("counts grants still at All, and sends you to the Mac to narrow them", () => {
		expect(wideBanner([permission({ id: "p1", reach: "own" })], "mac")).toBeNull();
		expect(
			wideBanner([permission({ id: "p1" }), permission({ id: "p2", reach: "all" })], "mac")
		).toMatch(/^2 grants reach every agent/);
		expect(wideBanner([permission({ id: "p1" })], "mac")).toBe(
			"1 grant reaches every agent on its devices. It was made before you could narrow it."
		);
	});

	it("names what a grant at All reaches, and the agents in Full access", () => {
		expect(
			wideWarning(
				reachView(),
				permission({ id: "p1", reach: "all", devices: ["mac", "devbox"] }),
				"Planner",
				"mac"
			)
		).toBe(
			"Reaches 4 agents. Planner can read, message and stop any agent on Mac and Devbox, including the 1 in Full access."
		);
		expect(
			wideWarning(reachView(), permission({ id: "p1", reach: "all" }), "Planner", "mac")
		).toBe("Reaches 3 agents. Planner can read, message and stop any agent on Mac.");
		expect(wideWarning(reachView(), permission({ id: "p1" }), "Planner", "mac")).toMatch(
			/ It was made before you could narrow it\.$/
		);
	});
});

describe("reachersOf on two devices", () => {
	it("lists who started it, picked its project and grants at All", () => {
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
		const v = reachView();
		const child = v.tables.agent.get("child")!;
		expect(reachersOf(v, permissions, child, NOW).map((row) => [row.key, row.why])).toEqual([
			["started-planner", "started it"],
			["grant-p-key", "reaches all on Mac"],
		]);
		const rows = reachersOf(v, permissions, v.tables.agent.get("page")!, NOW);
		expect(rows.map((row) => [row.key, row.name, row.level])).toEqual([
			["grant-p-review", "Reviewer", "read"],
			["grant-p-key", "An access key", "control"],
		]);
		expect(reacherLine(rows[0]!)).toBe("Can read · you picked its project, Website");
	});

	it("leaves out the agent's own grant", () => {
		const v = reachView();
		expect(
			reachersOf(v, [permission({ id: "p-planner" })], v.tables.agent.get("planner")!, NOW)
		).toEqual([]);
	});

	it("shows each pill's control, and a grant the list hasn't read yet", () => {
		const v = reachView([
			controls([controlOf("planner", "review"), controlOf("notes", "review")]),
		]);
		const review = v.tables.agent.get("review")!;
		const pillPick = {
			target: { type: "agent", agent: "review", device: "mac" },
			level: "control",
			pill: { at: NOW - 60_000 },
		} as const;
		const held = [permission({ id: "p-planner", reach: "own", picks: [pillPick] })];
		const rows = reachersOf(v, held, review, NOW);
		expect(rows.map((row) => [row.key, row.action, row.control?.holder])).toEqual([
			["pill-planner", "take_back", "planner"],
			["pill-notes", "take_back", "notes"],
		]);
		expect(reacherLine(rows[0]!)).toMatch(/^Can control · from your message, /);
		const unread = reachersOf(reachView(), held, review, NOW);
		expect(unread.map((row) => [row.key, row.level, row.action, row.control])).toEqual([
			["grant-p-planner", "control", null, null],
		]);
		expect(reacherLine(unread[0]!)).toMatch(/^Can control · from your message, /);
	});

	it("gives a pick at Control the row over one at Read", () => {
		const v = reachView();
		const rows = reachersOf(
			v,
			[
				permission({
					id: "p-review",
					holder: { kind: "agent", agent: "review" },
					reach: "picked",
					picks: [
						{ target: { type: "agent", agent: "page", device: "mac" }, level: "read" },
						{ target: { type: "project", project: "site" }, level: "control" },
					],
				}),
			],
			v.tables.agent.get("page")!,
			NOW
		);
		expect(rows.map((row) => [row.level, row.why, row.action])).toEqual([
			["control", "you picked its project, Website", "narrow"],
		]);
	});
});

describe("holdsControl on two devices", () => {
	it("holds for an agent it started, a grant at Control and a pill", () => {
		const permissions = [permission({ id: "p-planner", reach: "own" })];
		const v = reachView([controls([controlOf("planner", "notes")])]);
		expect(holdsControl(v, permissions, "planner", "child")).toBe(true);
		expect(holdsControl(v, permissions, "planner", "notes")).toBe(true);
		expect(holdsControl(v, [], "planner", "notes")).toBe(true);
		expect(holdsControl(v, permissions, "planner", "review")).toBe(false);
		expect(holdsControl(v, [permission({ id: "p-planner" })], "planner", "review")).toBe(true);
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
		expect(holdsControl(reachView(), permissions, "planner", "review")).toBe(false);
		expect(holdsControl(reachView(), permissions, "review", "child")).toBe(false);
		expect(
			holdsControl(reachView(), [permission({ id: "p-planner" })], "planner", "gone")
		).toBe(false);
	});
});

describe("test devices in a grant", () => {
	const hosting = (device: string, kinds: string[]): Entity =>
		({
			entity: "device_settings",
			device,
			default_permission: "auto",
			workspace_network: null,
			workspace_pool: null,
			test_hosts: { kinds },
		}) as Entity;

	it("reads a grant saved without a mode as Allowed when it lists kinds, else Ask", () => {
		expect(testDevices({ test_kinds: ["ios_simulator"] })).toBe("allowed");
		expect(testDevices({})).toBe("ask");
		expect(testDevices({ test_kinds: [] })).toBe("ask");
		expect(testDevices({ tests: "off", test_kinds: ["linux"] })).toBe("off");
		expect(testDevices({ tests: "ask", test_kinds: ["linux"] })).toBe("ask");
	});

	it("leases without asking only under Allowed with a kind", () => {
		expect(leasesTestDevices({ tests: "allowed", test_kinds: ["linux"] })).toBe(true);
		expect(leasesTestDevices({ tests: "allowed", test_kinds: [] })).toBe(false);
		expect(leasesTestDevices({ tests: "ask", test_kinds: ["linux"] })).toBe(false);
	});

	it("offers Ask each time, Allowed and Off, each with a hint", () => {
		expect(TEST_DEVICES.map((choice) => [choice.value, choice.label])).toEqual([
			["ask", "Ask each time"],
			["allowed", "Allowed"],
			["off", "Off"],
		]);
		expect(TEST_DEVICES.every((choice) => choice.hint.length > 0)).toBe(true);
	});

	it("reads the timed rights and sends the mode with the reach, leaving the timed rights to maxd", () => {
		const timed = [{ right: { type: "start" as const, device: "mac" }, until: NOW + DAY }];
		const held = grant({
			id: "g",
			holder: "planner",
			reach: "own",
			starts: false,
			tests: "allowed",
			test_kinds: ["linux"],
			timed,
		});
		const draft = reachDraft(held);
		expect(draft).toMatchObject({ starts: false, tests: "allowed", timed });
		const sent = withReach(held, { ...draft, tests: "off", timed: [] });
		expect(sent).toMatchObject({ tests: "off", test_kinds: ["linux"] });
		expect(sent.timed).toEqual(timed);
	});

	it("names only the timed rights you removed, as the sheet loaded them", () => {
		const start = { right: { type: "start" as const, device: "mac" }, until: NOW + DAY };
		const linux = {
			right: { type: "lease" as const, kind: "linux" as const, device: "mac" },
			until: NOW + DAY,
		};
		// A card extended Linux while the sheet was open; it isn't removed.
		expect(removedTimed([start, linux], [linux])).toEqual([start]);
		expect(removedTimed([start, linux], dropTimed([start, linux], start.right))).toEqual([
			start,
		]);
		expect(removedTimed([start, linux], [start, linux])).toEqual([]);
		expect(removedTimed([], [])).toEqual([]);
	});

	it("keeps a grant made from a pick asking before each lease, and an old one's mode", () => {
		const v = view();
		const made = { id: "fresh", defaults: DEFAULTS, now: NOW };
		const planner = v.tables.agent.get("planner")!;
		const notes = v.tables.agent.get("notes")!;
		const fresh = grantWithPick(v, [], planner, notes, "read", made);
		expect(fresh).toMatchObject({ starts: false, tests: "ask" });
		expect(fresh?.timed ?? []).toEqual([]);
		const held = grant({
			id: "g",
			holder: "planner",
			reach: "own",
			starts: false,
			test_kinds: ["macos"],
		});
		expect(grantWithPick(v, [held], planner, notes, "read", made)).toMatchObject({
			tests: "allowed",
			test_kinds: ["macos"],
		});
	});

	it("words the chip for starts, test devices, both or neither", () => {
		const base = { id: "g", holder: "planner", reach: "own" as const };
		expect(accessChip(grant({ ...base, starts: true }))).toBe("Can run agents");
		expect(
			accessChip(grant({ ...base, starts: false, tests: "allowed", test_kinds: ["linux"] }))
		).toBe("Can use test devices");
		expect(
			accessChip(grant({ ...base, starts: true, tests: "allowed", test_kinds: ["linux"] }))
		).toBe("Can run agents · Test devices");
		expect(accessChip(grant({ ...base, starts: false, tests: "ask" }))).toBe("Agent access");
	});

	it("lists the timed rights soonest end first, without ended ones, and drops one", () => {
		const v = view();
		const lease = { type: "lease" as const, kind: "ios_simulator" as const, device: "mac" };
		const start = { type: "start" as const, device: "mac" };
		const read = {
			type: "agent" as const,
			agent: "notes",
			device: "mac",
			level: "read" as const,
		};
		const control = { ...read, level: "control" as const };
		const timed = [
			{ right: start, until: NOW + 4 * 60 * 60_000 },
			{ right: lease, until: NOW + 15 * 60_000 },
			{ right: read, until: NOW - 1 },
			{ right: control, until: NOW + DAY },
		];
		const rows = timedRows(v, timed, NOW);
		expect(rows.map((row) => row.title)).toEqual([
			"iOS Simulator leases on this Mac",
			"Starting agents on this Mac",
			"Message and control Release notes",
		]);
		expect(rows[0]?.detail).toMatch(/^Until /);
		expect(new Set(rows.map((row) => row.key)).size).toBe(3);
		expect(dropTimed(timed, start).map((kept) => kept.right)).toEqual([lease, read, control]);
		expect(dropTimed(timed, read).map((kept) => kept.right)).toEqual([start, lease, control]);
	});

	it("names the grant's devices that host a kind", () => {
		const v = view([hosting("mac", ["ios_simulator", "macos"]), hosting("box", ["linux"])]);
		expect(kindHosts(v, ["mac", "box"], "ios_simulator")).toEqual(["this Mac"]);
		expect(kindHosts(v, ["mac", "box"], "linux")).toEqual(["Devbox"]);
		expect(kindHosts(v, ["mac"], "linux")).toEqual([]);
	});

	it("takes the mode from a maxd at ACCESS_ASK_SINCE on", () => {
		expect(takesTestDevices(view([], ACCESS_ASK_SINCE), "mac")).toBe(true);
		expect(takesTestDevices(view([], ACCESS_ASK_SINCE - 1), "mac")).toBe(false);
	});

	it("words what revoking takes away by what the device's maxd keeps", () => {
		expect(revokeLine(view([], ACCESS_ASK_SINCE), "mac")).toBe(
			"It can't start or reach other agents or use test devices after this without asking you."
		);
		expect(revokeLine(view([], AGENT_ACCESS_SINCE), "mac")).toBe(
			"It can't start or reach other agents after this."
		);
		expect(revokeLine(view(), "box")).toBe("It can't start agents after this.");
	});

	it("says whether a grant leases test devices in the Settings table", () => {
		const base = { id: "g", holder: "planner" };
		expect(testsLine(grant(base))).toBe("Ask each time");
		expect(testsLine(grant({ ...base, tests: "off" }))).toBe("Off");
		expect(
			testsLine(grant({ ...base, tests: "allowed", test_kinds: ["ios_simulator", "linux"] }))
		).toBe("iOS Simulator and Linux");
	});

	it("finds the grant that gives more than pills before one holding only pills", () => {
		const pills = grant({
			id: "pills",
			holder: "planner",
			reach: "own",
			starts: false,
			picks: [
				{
					target: { type: "agent", agent: "notes", device: "mac" },
					level: "control",
					pill,
				},
			],
		});
		const asked = grant({
			id: "asked",
			holder: "planner",
			reach: "own",
			starts: false,
			tests: "ask",
		});
		expect(grantOf([pills, asked], { kind: "agent", agent: "planner" })?.id).toBe("asked");
		expect(heldBy([pills, asked], "planner")?.id).toBe("asked");
		expect(heldBy([pills], "planner")?.id).toBe("pills");
	});
});
