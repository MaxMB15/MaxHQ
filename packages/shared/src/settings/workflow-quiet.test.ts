// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { applySnapshot } from "../view/replica";
import {
	DEFAULT_QUIET_MINUTES,
	knowsWorkflowQuiet,
	MAX_QUIET_MINUTES,
	quietInRange,
	workflowQuietOptions,
} from "./workflow-quiet";

const settings = (over: Record<string, unknown>): Entity =>
	({
		entity: "device_settings",
		device: "dev",
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		...over,
	}) as Entity;

describe("the quiet period for workflow runs", () => {
	it("defaults to an hour and offers presets with Never last", () => {
		expect(DEFAULT_QUIET_MINUTES).toBe(60);
		expect(workflowQuietOptions(60).map((option) => option.label)).toEqual([
			"15 minutes",
			"30 minutes",
			"1 hour",
			"3 hours",
			"6 hours",
			"24 hours",
			"Never",
		]);
	});

	it("shows a period typed after Custom… among the presets", () => {
		expect(workflowQuietOptions(90).map((option) => option.value)).toContain("90");
	});

	it("keeps a typed period within what a device keeps", () => {
		expect(quietInRange(-5)).toBe(0);
		expect(quietInRange(45.4)).toBe(45);
		expect(quietInRange(1_000_000)).toBe(MAX_QUIET_MINUTES);
		expect(MAX_QUIET_MINUTES).toBe(7 * 24 * 60);
	});

	it("is known only to a maxd that reports it", () => {
		const view = (over: Record<string, unknown>) =>
			applySnapshot({ seq: 1, entities: [settings(over)] });
		expect(knowsWorkflowQuiet(view({ workflow_quiet_minutes: 60 }), "dev")).toBe(true);
		expect(knowsWorkflowQuiet(view({}), "dev")).toBe(false);
	});
});
