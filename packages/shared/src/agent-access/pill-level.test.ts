// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { AGENT_ACCESS_SINCE, type ControlGrant, type Entity, type Permission } from "../bindings";
import type { ActionResult, DataSource } from "../data/source";
import { i18n } from "../i18n";
import type { AgentRef, Segment } from "../pills/draft";
import { agent, device, entities, link, NOW, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	type ControlAsk,
	controlPlan,
	controlTargets,
	giveControl,
	loopLine,
	type PillHolder,
	pillAccess,
	pillLevels,
	pillLevelWord,
	readOnlyFor,
	sentLevels,
	textBeforePill,
	toggled,
	withPillLevels,
} from "./pill-level";

const ref = (agent: string, level?: AgentRef["level"]): AgentRef => ({
	type: "agent",
	agent,
	title: agent,
	vendor: "claude",
	device: "mac",
	excerpt: null,
	...(level ? { level } : {}),
});

const text = (value: string): Segment => ({ type: "text", text: value });
const pill = (value: AgentRef): Segment => ({ type: "pill", pill: value });

const levels = (segments: readonly Segment[]) =>
	segments.flatMap((segment) =>
		segment.type === "pill" && segment.pill.type === "agent" ? [segment.pill.level] : []
	);

// The Mac runs a maxd that keeps reach; the box runs an older one.
const view = () =>
	applySnapshot({
		seq: 1,
		entities: entities({
			links: [
				link({ id: "this Mac", device: "mac", protocol: AGENT_ACCESS_SINCE }),
				link({ id: "Devbox", device: "box", protocol: AGENT_ACCESS_SINCE - 1 }),
			],
			devices: [device({ id: "mac" }), device({ id: "box" })],
			workspaces: [
				workspace({ id: "w-mac", device: "mac" }),
				workspace({ id: "w-box", device: "box" }),
			],
			agents: [
				agent({ id: "planner", title: "Planner", workspace: "w-mac" }),
				agent({ id: "notes", title: "Release notes", workspace: "w-mac" }),
				agent({ id: "site", title: "Landing page", workspace: "w-mac" }),
				agent({ id: "boxed", title: "Box agent", workspace: "w-box" }),
				agent({
					id: "child",
					title: "Builder",
					workspace: "w-mac",
					parent: null,
					origin: {
						permission: "perm-planner",
						by: { kind: "agent", agent: "planner" },
						device: "mac",
					},
				}),
			],
		}),
	});

const PERMISSIONS: Permission[] = [
	{
		id: "perm-planner",
		holder: { kind: "agent", agent: "planner" },
		home: "mac",
		devices: ["mac"],
		vendors: ["claude"],
		accounts: null,
		places: null,
		depth: 2,
		reach: "own",
	},
];

const PLANNER: PillHolder = { agent: "planner", device: "mac", lets: true };

/** What the confirm would name for `value`, with the title the view knows. */
const asked = (value: AgentRef): ControlAsk => ({
	ref: value,
	title: view().tables.agent.get(value.agent)?.title || value.title,
	facts: {
		mode: null,
		device: null,
		deviceName: null,
		holderDevice: null,
		crossesDevices: false,
	},
	loop: false,
});

describe("pill levels", () => {
	it("reads only the words on the pill's own line", () => {
		const segments = [text("take over\nlook at "), pill(ref("notes"))];
		expect(textBeforePill(segments, 1)).toBe("look at ");
	});

	it("suggests a level from the words before each pill, and keeps one you picked", () => {
		const segments = [
			text("take over "),
			pill(ref("notes")),
			text(" and read "),
			pill(ref("site")),
			text("\nstop "),
			pill(ref("box", "read")),
		];
		expect(levels(withPillLevels(segments, "en"))).toEqual(["control", "read", "read"]);
	});

	it("lists each agent given Control once, and turns them to Read on request", () => {
		const segments = [
			pill(ref("notes", "control")),
			pill(ref("notes", "control")),
			pill(ref("site", "read")),
		];
		expect(controlTargets(segments).map((each) => each.agent)).toEqual(["notes"]);
		expect(levels(readOnlyFor(segments, new Set(["notes"])))).toEqual(["read", "read", "read"]);
	});
});

describe("pillAccess", () => {
	it("gives nothing for the agent's own pill", () => {
		expect(pillAccess(view(), PERMISSIONS, "planner", "mac", ref("planner"))).toBeNull();
	});

	it("tells whether control is already held", () => {
		const v = view();
		expect(pillAccess(v, PERMISSIONS, "planner", "mac", ref("child"))).toEqual({
			held: true,
			older: null,
		});
		expect(pillAccess(v, PERMISSIONS, "planner", "mac", ref("notes"))).toEqual({
			held: false,
			older: null,
		});
	});

	it("names an older device at either end, which makes the pill read only", () => {
		const v = view();
		expect(pillAccess(v, PERMISSIONS, "planner", "mac", ref("boxed"))).toEqual({
			held: false,
			older: "box",
		});
		expect(pillAccess(v, [], "boxed", "box", ref("notes"))?.older).toBe("box");
	});
});

describe("controlPlan and sentLevels", () => {
	const draft = [
		text("tell "),
		pill(ref("child")),
		text("\ntake over "),
		pill(ref("notes")),
		text("\nstop "),
		pill(ref("boxed")),
		text("\nstop "),
		pill(ref("planner")),
		text("\nsummarize "),
		pill(ref("site")),
	];

	it("sends held control without asking, asks for the rest and skips pills that only read", () => {
		const plan = controlPlan(view(), PERMISSIONS, PLANNER, draft, "en");
		expect([...plan.held]).toEqual(["child"]);
		expect(plan.asks.map((each) => each.ref.agent)).toEqual(["notes"]);
	});

	it("sends Control only for the agents allowed", () => {
		expect(levels(sentLevels(draft, "en", new Set(["child"])))).toEqual([
			"control",
			"read",
			"read",
			"read",
			"read",
		]);
		expect(levels(sentLevels(draft, "en", new Set(["child", "notes"])))).toEqual([
			"control",
			"control",
			"read",
			"read",
			"read",
		]);
	});
});

describe("giveControl", () => {
	const DONE = { status: "ok", data: { status: "done" } } as const;

	it("grants each target at its own device, for as long as you picked", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => DONE);
		const targets = [asked(ref("notes")), asked({ ...ref("boxed"), device: "stale" })];
		expect(
			await giveControl({ grantControl }, view(), "planner", "mac", targets, "reply_ends")
		).toBeNull();
		expect(grantControl.mock.calls).toEqual([
			["planner", "mac", "notes", "mac", "reply_ends", null],
			["planner", "mac", "boxed", "box", "reply_ends", null],
		]);
	});

	it("stops at the first refusal and says why in words", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => ({
			status: "ok",
			data: { status: "refused", reason: "An agent already controls itself." },
		}));
		expect(
			await giveControl(
				{ grantControl },
				view(),
				"planner",
				"mac",
				[asked(ref("notes")), asked(ref("site"))],
				"revoked"
			)
		).toBe("Couldn't give control of Release notes. An agent already controls itself.");
		expect(grantControl).toHaveBeenCalledTimes(1);
	});

	it("words a call that throws", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => {
			throw new Error("The link dropped");
		});
		expect(
			await giveControl(
				{ grantControl },
				view(),
				"planner",
				"mac",
				[asked(ref("notes"))],
				"revoked"
			)
		).toBe("Couldn't give control of Release notes. The link dropped.");
	});
});

// The planner on the Mac writes to the reviewer on the Mac, release notes
// on the devbox, and a builder on an older box.
const mixed = (extra: Entity[] = []) =>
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

const controlOf = (holder: string, target: string): ControlGrant => ({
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
			pill(pillFor("review", "Reviewer", "mac")),
			text(" and summarise "),
			pill(pillFor("notes", "Release notes", "devbox")),
		];
		const levels = pillLevels(mixed(), segments, PLANNER, "en");
		expect(levels.map((each) => [each.index, each.level, each.chosen])).toEqual([
			[1, "control", false],
			[3, "read", false],
		]);
		expect(levels[0]!.suggested.hit).not.toBeNull();
	});

	it("keeps a level set by hand over the suggestion", () => {
		const segments = [text("take over "), pill(pillFor("review", "Reviewer", "mac", "read"))];
		expect(pillLevels(mixed(), segments, PLANNER, "en")[0]).toMatchObject({
			level: "read",
			chosen: true,
			readOnly: null,
		});
	});

	it("reads only on an older device, either end, or while the holder's device is unknown", () => {
		const segments = [
			text("take over "),
			pill(pillFor("builder", "Builder", "old", "control")),
		];
		expect(pillLevels(mixed(), segments, PLANNER, "en")[0]).toMatchObject({
			level: "read",
			readOnly: "older",
			older: "old",
		});
		const fromOld: PillHolder = { agent: "builder", device: "old", lets: true };
		const toReview = [text("take over "), pill(pillFor("review", "Reviewer", "mac"))];
		expect(pillLevels(mixed(), toReview, fromOld, "en")[0]!.readOnly).toBe("older");
		const unknown: PillHolder = { agent: "planner", device: null, lets: true };
		expect(pillLevels(mixed(), toReview, unknown, "en")[0]).toMatchObject({
			readOnly: "older",
			older: null,
		});
	});

	it("reads only from a phone the holder's device doesn't let give control", () => {
		const segments = [text("take over "), pill(pillFor("review", "Reviewer", "mac"))];
		expect(pillLevels(mixed(), segments, { ...PLANNER, lets: false }, "en")[0]).toMatchObject({
			level: "read",
			readOnly: "phone",
		});
	});

	it("keeps a pill for the agent itself at Read", () => {
		const segments = [text("take over "), pill(pillFor("planner", "Planner", "mac"))];
		expect(pillLevels(mixed(), segments, PLANNER, "en")[0]!.readOnly).toBe("self");
	});
});

describe("toggled and sentLevels", () => {
	const segments = [
		text("look at "),
		pill(pillFor("review", "Reviewer", "mac")),
		text(" "),
		pill(pillFor("builder", "Builder", "old")),
	];

	it("flips a pill by hand, and leaves one that only reads", () => {
		const levels = pillLevels(mixed(), segments, PLANNER, "en");
		const flipped = toggled(segments, levels, 1);
		expect(flipped[1]).toEqual(pill(pillFor("review", "Reviewer", "mac", "control")));
		const back = toggled(flipped, pillLevels(mixed(), flipped, PLANNER, "en"), 1);
		expect(back[1]).toEqual(pill(pillFor("review", "Reviewer", "mac", "read")));
		expect(toggled(segments, levels, 3)).toEqual(segments);
	});

	it("marks allowed Control pills and sends the rest at Read", () => {
		const chosen = toggled(segments, pillLevels(mixed(), segments, PLANNER, "en"), 1);
		const withRead = [
			...chosen,
			text(" "),
			pill(pillFor("notes", "Release notes", "devbox", "read")),
		];
		const sent = sentLevels(withRead, "en", new Set(["review"]));
		expect(sent[1]).toEqual(pill(pillFor("review", "Reviewer", "mac", "control")));
		expect(sent[3]).toEqual(pill(pillFor("builder", "Builder", "old", "read")));
		expect(sent[5]).toEqual(pill(pillFor("notes", "Release notes", "devbox", "read")));
	});
});

describe("controlPlan asks", () => {
	const twice = [
		text("take over "),
		pill(pillFor("notes", "Release notes", "devbox")),
		text(" and take over "),
		pill(pillFor("notes", "Release notes", "devbox")),
	];

	it("asks once for each agent the holder doesn't control, with what the confirm names", () => {
		expect(controlPlan(mixed(), [], PLANNER, twice, "en").asks).toEqual([
			{
				ref: pillFor("notes", "Release notes", "devbox"),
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
		const held = mixed([controls([controlOf("planner", "notes")])]);
		expect(controlPlan(held, [], PLANNER, twice, "en").asks).toEqual([]);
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
		expect(controlPlan(mixed(), [all], PLANNER, twice, "en").asks).toEqual([]);
	});

	it("spots a loop, where the target already controls the holder", () => {
		const v = mixed([controls([controlOf("notes", "planner")])]);
		const [ask] = controlPlan(v, [], PLANNER, twice, "en").asks;
		expect(ask!.loop).toBe(true);
	});

	it("asks nothing when every pill reads", () => {
		const plan = controlPlan(mixed(), [], { ...PLANNER, lets: false }, twice, "en");
		expect(plan.asks).toEqual([]);
		expect(plan.held.size).toBe(0);
	});
});

describe("giveControl, in order and in words", () => {
	const DONE: ActionResult = { status: "ok", data: { status: "done" } };
	const { asks } = controlPlan(
		mixed(),
		[],
		PLANNER,
		[
			text("take over "),
			pill(pillFor("review", "Reviewer", "mac")),
			text(" and take over "),
			pill(pillFor("notes", "Release notes", "devbox")),
		],
		"en"
	);

	it("grants each in order, until the time you picked", async () => {
		for (const until of ["revoked", "reply_ends"] as const) {
			const grantControl = vi.fn<DataSource["grantControl"]>(async () => DONE);
			expect(
				await giveControl({ grantControl }, mixed(), "planner", "mac", asks, until)
			).toBeNull();
			expect(grantControl.mock.calls).toEqual([
				["planner", "mac", "review", "mac", until, null],
				["planner", "mac", "notes", "devbox", until, null],
			]);
		}
	});

	it("stops at a refusal and says why, in the reader's words", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => ({
			status: "ok",
			data: { status: "refused", reason: "Neither agent runs on this device." },
		}));
		expect(
			await giveControl({ grantControl }, mixed(), "planner", "mac", asks, "revoked")
		).toBe("Couldn't give control of Reviewer. Neither agent runs on this device.");
		expect(grantControl).toHaveBeenCalledTimes(1);
	});

	it("says why a grant failed on the way", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => ({
			status: "error",
			error: { kind: "not_connected", device: "Mac" },
		}));
		expect(
			await giveControl({ grantControl }, mixed(), "planner", "mac", asks, "revoked")
		).toBe("Couldn't give control of Reviewer. Mac isn't connected.");
	});
});

describe("pillLevelWord", () => {
	it("words Read as the level, not as the past tense", async () => {
		await i18n.changeLanguage("de");
		try {
			expect([pillLevelWord("read"), pillLevelWord("control")]).toEqual([
				"Lesen",
				"Kontrolle",
			]);
		} finally {
			await i18n.changeLanguage("en");
		}
		expect(pillLevelWord("read")).toBe("Read");
	});
});

describe("loopLine", () => {
	it("warns that the two would control each other", () => {
		expect(loopLine("Release notes", "Planner")).toBe(
			"Release notes already controls Planner, so they would control each other."
		);
	});
});
