// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import { AGENT_ACCESS_SINCE, type Permission } from "../bindings";
import type { DataSource } from "../data/source";
import type { AgentRef, Segment } from "../pills/draft";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	controlPlan,
	controlTargets,
	giveControl,
	pillAccess,
	readOnlyFor,
	sentLevels,
	textBeforePill,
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
		const plan = controlPlan(view(), PERMISSIONS, "planner", "mac", draft, "en");
		expect([...plan.held]).toEqual(["child"]);
		expect(plan.asks.map((each) => each.agent)).toEqual(["notes"]);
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
		const targets = [ref("notes"), { ...ref("boxed"), device: "stale" }];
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
				[ref("notes"), ref("site")],
				"revoked"
			)
		).toBe("An agent already controls itself.");
		expect(grantControl).toHaveBeenCalledTimes(1);
	});

	it("words a call that throws", async () => {
		const grantControl = vi.fn<DataSource["grantControl"]>(async () => {
			throw new Error("The link dropped");
		});
		expect(
			await giveControl({ grantControl }, view(), "planner", "mac", [ref("notes")], "revoked")
		).toBe("The link dropped");
	});
});
