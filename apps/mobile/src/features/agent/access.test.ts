// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ControlGrant, Entity, Permission } from "@maxhq/shared/bindings";
import { agent, device, entities, NOW, project, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { heldAccess, reachedBy } from "./access";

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
