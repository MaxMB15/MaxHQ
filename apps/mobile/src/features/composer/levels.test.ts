// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { ControlGrant, Entity, Permission } from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import type { AgentRef, Segment } from "@maxhq/shared/pills/draft";
import { agent, device, entities, link, NOW, workspace } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";

import {
	controlAsks,
	controlPills,
	factsLine,
	grantControls,
	type Holder,
	loopLine,
	pillLevels,
	readOnlyLines,
	toggled,
	withLevels,
} from "./levels";

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

// The planner on the Mac writes to the reviewer on the Mac, release notes
// on the devbox, and a builder on an older box.
const view = (extra: Entity[] = []) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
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
					agent({
						id: "notes",
						title: "Release notes",
						workspace: "w-box",
						permission: { requested: "full_access", effective: null },
					}),
					agent({ id: "builder", title: "Builder", workspace: "w-old" }),
				],
			}),
			...extra,
		],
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

const PLANNER: Holder = { agent: "planner", device: "mac", lets: true };

const grant = (holder: string, target: string): ControlGrant => ({
	permission: `p-${holder}`,
	holder,
	target,
	target_device: "mac",
	pill: { until: "revoked", message: null, at: NOW },
});

const controls = (grants: ControlGrant[]): Entity => ({
	entity: "agent_controls",
	device: "mac",
	grants,
});

describe("pillLevels", () => {
	it("starts each pill at what the words before it suggest", () => {
		const segments = [
			text("take over "),
			placed(pillFor("review", "Reviewer", "mac")),
			text(" and summarise "),
			placed(pillFor("notes", "Release notes", "devbox")),
		];
		const levels = pillLevels(view(), segments, PLANNER, "en");
		expect(levels.map((each) => [each.index, each.level, each.chosen])).toEqual([
			[1, "control", false],
			[3, "read", false],
		]);
		expect(levels[0]!.suggested.hit).not.toBeNull();
	});

	it("keeps a level set by hand over the suggestion", () => {
		const segments = [text("take over "), placed(pillFor("review", "Reviewer", "mac", "read"))];
		expect(pillLevels(view(), segments, PLANNER, "en")[0]).toMatchObject({
			level: "read",
			chosen: true,
			readOnly: null,
		});
	});

	it("reads only on an older device, either end", () => {
		const segments = [
			text("take over "),
			placed(pillFor("builder", "Builder", "old", "control")),
		];
		expect(pillLevels(view(), segments, PLANNER, "en")[0]).toMatchObject({
			level: "read",
			readOnly: "older",
		});
		const fromOld: Holder = { agent: "builder", device: "old", lets: true };
		const toReview = [text("take over "), placed(pillFor("review", "Reviewer", "mac"))];
		expect(pillLevels(view(), toReview, fromOld, "en")[0]!.readOnly).toBe("older");
		const unknown: Holder = { agent: "planner", device: null, lets: true };
		expect(pillLevels(view(), toReview, unknown, "en")[0]!.readOnly).toBe("older");
	});

	it("reads only from a phone the holder's device doesn't let give control", () => {
		const segments = [text("take over "), placed(pillFor("review", "Reviewer", "mac"))];
		expect(pillLevels(view(), segments, { ...PLANNER, lets: false }, "en")[0]).toMatchObject({
			level: "read",
			readOnly: "phone",
		});
	});

	it("keeps a pill for the agent itself at Read", () => {
		const segments = [text("take over "), placed(pillFor("planner", "Planner", "mac"))];
		expect(pillLevels(view(), segments, PLANNER, "en")[0]!.readOnly).toBe("self");
	});
});

describe("toggled and withLevels", () => {
	const segments = [
		text("look at "),
		placed(pillFor("review", "Reviewer", "mac")),
		text(" "),
		placed(pillFor("builder", "Builder", "old")),
	];

	it("flips a pill by hand, and leaves one that only reads", () => {
		const levels = pillLevels(view(), segments, PLANNER, "en");
		const flipped = toggled(segments, levels, 1);
		expect(flipped[1]).toEqual(placed(pillFor("review", "Reviewer", "mac", "control")));
		const back = toggled(flipped, pillLevels(view(), flipped, PLANNER, "en"), 1);
		expect(back[1]).toEqual(placed(pillFor("review", "Reviewer", "mac", "read")));
		expect(toggled(segments, levels, 3)).toEqual(segments);
	});

	it("marks Control pills and sends the rest without a level", () => {
		const chosen = toggled(segments, pillLevels(view(), segments, PLANNER, "en"), 1);
		const withRead = [
			...chosen,
			text(" "),
			placed(pillFor("notes", "Release notes", "devbox", "read")),
		];
		const levels = pillLevels(view(), withRead, PLANNER, "en");
		const sent = withLevels(withRead, levels);
		expect(sent[1]).toEqual(placed(pillFor("review", "Reviewer", "mac", "control")));
		expect(sent[3]).toEqual(placed(pillFor("builder", "Builder", "old")));
		expect(sent[5]).toEqual(placed(pillFor("notes", "Release notes", "devbox")));
		expect([...controlPills(levels)].map((pill) => pill.agent)).toEqual(["review"]);
	});
});

describe("controlAsks", () => {
	const twice = [
		text("take over "),
		placed(pillFor("notes", "Release notes", "devbox")),
		text(" and take over "),
		placed(pillFor("notes", "Release notes", "devbox")),
	];

	it("asks once for each agent the holder doesn't control, with what the confirm names", () => {
		const v = view();
		const asks = controlAsks(v, [], "planner", pillLevels(v, twice, PLANNER, "en"));
		expect(asks).toEqual([
			{
				target: "notes",
				device: "devbox",
				title: "Release notes",
				facts: {
					mode: "full_access",
					device: "devbox",
					deviceName: "Devbox",
					holderDevice: "mac",
					crossesDevices: true,
				},
				loop: false,
			},
		]);
	});

	it("asks nothing for control already held, by a pill or a grant", () => {
		const held = view([controls([grant("planner", "notes")])]);
		expect(controlAsks(held, [], "planner", pillLevels(held, twice, PLANNER, "en"))).toEqual(
			[]
		);
		const all: Permission = {
			id: "p-planner",
			holder: { kind: "agent", agent: "planner" },
			home: "mac",
			devices: ["mac", "devbox"],
			vendors: ["claude"],
			accounts: null,
			places: null,
			depth: 2,
		};
		const v = view();
		expect(controlAsks(v, [all], "planner", pillLevels(v, twice, PLANNER, "en"))).toEqual([]);
	});

	it("spots a loop, where the target already controls the holder", () => {
		const v = view([controls([grant("notes", "planner")])]);
		const [ask] = controlAsks(v, [], "planner", pillLevels(v, twice, PLANNER, "en"));
		expect(ask!.loop).toBe(true);
	});

	it("asks nothing when every pill reads", () => {
		const v = view();
		const levels = pillLevels(v, twice, { ...PLANNER, lets: false }, "en");
		expect(controlAsks(v, [], "planner", levels)).toEqual([]);
	});
});

describe("grantControls", () => {
	const asks = controlAsks(
		view(),
		[],
		"planner",
		pillLevels(
			view(),
			[
				text("take over "),
				placed(pillFor("review", "Reviewer", "mac")),
				text(" and take over "),
				placed(pillFor("notes", "Release notes", "devbox")),
			],
			PLANNER,
			"en"
		)
	);

	it("grants each in order, until the time you picked", async () => {
		for (const until of ["revoked", "reply_ends"] as const) {
			const grantControl = vi.fn(async () => DONE);
			const source = { grantControl } as unknown as DataSource;
			expect(await grantControls(source, "planner", "mac", asks, until)).toBeNull();
			expect(grantControl.mock.calls).toEqual([
				["planner", "mac", "review", "mac", until, null],
				["planner", "mac", "notes", "devbox", until, null],
			]);
		}
	});

	it("stops at a refusal and says why, in the reader's words", async () => {
		const grantControl = vi.fn(async (): Promise<ActionResult> => ({
			status: "ok",
			data: { status: "refused", reason: "Neither agent runs on this device." },
		}));
		const source = { grantControl } as unknown as DataSource;
		expect(await grantControls(source, "planner", "mac", asks, "revoked")).toBe(
			"Couldn't give control of Reviewer. Neither agent runs on this device."
		);
		expect(grantControl).toHaveBeenCalledTimes(1);
	});

	it("says why a grant failed on the way", async () => {
		const source = {
			grantControl: async (): Promise<ActionResult> => ({
				status: "error",
				error: { kind: "not_connected", device: "Mac" },
			}),
		} as unknown as DataSource;
		expect(await grantControls(source, "planner", "mac", asks, "revoked")).toBe(
			"Couldn't give control of Reviewer. Mac isn't connected."
		);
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
		expect(loopLine("Release notes", "Planner")).toBe(
			"Release notes already controls Planner, so each could steer the other."
		);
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
		expect(readOnlyLines(v, pillLevels(v, segments, PLANNER, "en"), PLANNER)).toEqual([
			"Builder stays at Read, since maxd on Old box is older than control pills.",
		]);
		const phone = { ...PLANNER, lets: false };
		expect(readOnlyLines(v, pillLevels(v, segments, phone, "en"), phone)).toEqual([
			"Builder stays at Read, since maxd on Old box is older than control pills.",
			"Pills stay at Read from this phone.",
		]);
	});
});
