// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { ControlGrant, Entity } from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { agent, device, entities, NOW, workspace } from "@maxhq/shared/test/build";
import { takeBack } from "@maxhq/shared/agent-access/control";
import { applySnapshot } from "@maxhq/shared/view/replica";

import { controlChips } from "./control-chips";

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const grant = (
	holder: string,
	target: string,
	on: string,
	until: "revoked" | "reply_ends" = "revoked"
): ControlGrant => ({
	permission: `p-${holder}`,
	holder,
	target,
	target_device: on,
	pill: { until, message: null, at: NOW },
});

const view = (grants: ControlGrant[], device_ = "mac"): ReturnType<typeof applySnapshot> =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "mac", name: "Mac" }),
					device({ id: "devbox", name: "Devbox" }),
				],
				workspaces: [
					workspace({ id: "w-mac", device: "mac" }),
					workspace({ id: "w-box", device: "devbox" }),
				],
				agents: [
					agent({ id: "planner", title: "Planner", workspace: "w-mac" }),
					agent({ id: "review", title: "Reviewer", workspace: "w-mac" }),
					agent({ id: "notes", title: "Release notes", workspace: "w-box" }),
				],
			}),
			{ entity: "agent_controls", device: device_, grants } as Entity,
		],
	});

describe("controlChips", () => {
	const grants = [
		grant("planner", "review", "mac"),
		grant("planner", "notes", "devbox", "reply_ends"),
		grant("notes", "planner", "mac"),
	];

	it("lists what the agent controls, then what controls it", () => {
		expect(
			controlChips(view(grants), "planner").map((chip) => [chip.label, chip.ends])
		).toEqual([
			["Controls Reviewer", null],
			["Controls Release notes", "Until this reply ends"],
			["Controlled by Release notes", null],
		]);
		expect(controlChips(view(grants), "review").map((chip) => chip.label)).toEqual([
			"Controlled by Planner",
		]);
		expect(controlChips(view([]), "planner")).toEqual([]);
	});

	it("asks before Take back, naming both agents", () => {
		const [chip] = controlChips(view(grants), "review");
		expect(chip!.question).toEqual({
			title: "Take back control?",
			detail: "Planner can no longer message, stop or move Reviewer.",
		});
	});
});

describe("Take back from a chip", () => {
	it("sends the holder's device and the target's", async () => {
		const takeBackControl = vi.fn(async () => DONE);
		const source = { takeBackControl } as unknown as DataSource;
		const v = view([grant("planner", "notes", "devbox"), grant("notes", "review", "mac")]);
		const chips = controlChips(v, "notes");
		for (const chip of chips) expect(await takeBack(source, v, chip.grant)).toBeNull();
		expect(takeBackControl.mock.calls).toEqual([
			["notes", "devbox", "review", "mac"],
			["planner", "mac", "notes", "devbox"],
		]);
	});

	it("says why it didn't go", async () => {
		const source = {
			takeBackControl: async (): Promise<ActionResult> => ({
				status: "error",
				error: { kind: "not_connected", device: "Mac" },
			}),
		} as unknown as DataSource;
		const v = view([grant("planner", "review", "mac")]);
		const [chip] = controlChips(v, "planner");
		expect(await takeBack(source, v, chip!.grant)).toBe(
			"Couldn't take control back. Mac isn't connected."
		);
	});

	it("names a holder that's gone, and takes back at the device whose list keeps it", async () => {
		const takeBackControl = vi.fn(async () => DONE);
		const source = { takeBackControl } as unknown as DataSource;
		const v = view([grant("ghost", "review", "mac")]);
		const gone = controlChips(v, "review")[0]!;
		expect(gone.label).toBe("Controlled by This agent is gone");
		expect(await takeBack(source, v, gone.grant)).toBeNull();
		expect(takeBackControl.mock.calls).toEqual([["ghost", "mac", "review", "mac"]]);
	});
});
