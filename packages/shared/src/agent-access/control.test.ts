// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { agent, device, entities, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import type { ControlGrant, Entity } from "../bindings";

import {
	controlFacts,
	controlFailure,
	controlGrants,
	controlRisk,
	controlsHeldBy,
	controlsOver,
	grantHome,
	shownControlRefusal,
} from "./control";

const grant = (holder: string, target: string): ControlGrant => ({
	permission: `pills-${holder}`,
	holder,
	target,
	target_device: "devbox",
	pill: { until: "revoked", message: null, at: 1 },
});

const view = (extra: Entity[] = []) =>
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
					agent({ id: "planner", workspace: "w-mac" }),
					agent({
						id: "notes",
						workspace: "w-box",
						permission: { requested: "auto", effective: "full_access" },
					}),
					agent({
						id: "review",
						workspace: "w-mac",
						permission: { requested: "accept_edits", effective: null },
					}),
				],
			}),
			...extra,
		],
	});

describe("controlFacts", () => {
	it("names the target's mode and device, and a grant that crosses devices", () => {
		expect(controlFacts(view(), "planner", "notes")).toEqual({
			mode: "full_access",
			device: "devbox",
			deviceName: "Devbox",
			holderDevice: "mac",
			crossesDevices: true,
		});
	});

	it("takes the asked mode until the CLI reports one", () => {
		expect(controlFacts(view(), "planner", "review")).toMatchObject({
			mode: "accept_edits",
			crossesDevices: false,
		});
	});

	it("says nothing it doesn't know", () => {
		expect(controlFacts(view(), "planner", "gone")).toEqual({
			mode: null,
			device: null,
			deviceName: null,
			holderDevice: "mac",
			crossesDevices: false,
		});
	});
});

describe("control grants", () => {
	it("lists each grant once, by holder and by target", () => {
		const v = view([
			{ entity: "agent_controls", device: "mac", grants: [grant("planner", "notes")] },
			{
				entity: "agent_controls",
				device: "devbox",
				grants: [grant("planner", "notes"), grant("review", "planner")],
			},
		]);
		expect(controlGrants(v)).toHaveLength(2);
		expect(controlsHeldBy(v, "planner").map((g) => g.target)).toEqual(["notes"]);
		expect(controlsOver(v, "planner").map((g) => g.holder)).toEqual(["review"]);
		expect(controlsOver(v, "review")).toEqual([]);
	});

	it("sends Take back to the holder's device, or to the list that keeps it", () => {
		const gone = grant("archived", "notes");
		const v = view([
			{ entity: "agent_controls", device: "mac", grants: [gone] },
			{ entity: "agent_controls", device: "devbox", grants: [gone] },
		]);
		expect(grantHome(v, grant("review", "notes"))).toBe("mac");
		expect(grantHome(v, gone)).toBe("mac");
		expect(grantHome(view(), gone)).toBeNull();
	});
});

describe("control wording", () => {
	it("names the risk", () => {
		expect(controlRisk("Planner", "Release notes")).toBe(
			"Planner can then message, stop and move Release notes, and Release notes may run in a broader mode or on another device."
		);
	});

	it("words maxd's refusals and passes others on", () => {
		expect(shownControlRefusal("An agent already controls itself.")).toBe(
			"An agent already controls itself."
		);
		expect(shownControlRefusal("Something else.")).toBe("Something else.");
	});

	it("words a control result: a refusal, an error, or nothing when it went through", () => {
		expect(
			controlFailure({
				status: "ok",
				data: { status: "refused", reason: "An agent already controls itself." },
			})
		).toBe("An agent already controls itself.");
		expect(
			controlFailure({ status: "error", error: { kind: "not_connected", device: "mac" } })
		).toBe("The device isn't connected, so nothing changed");
		expect(controlFailure({ status: "ok", data: { status: "done" } })).toBeNull();
	});
});
