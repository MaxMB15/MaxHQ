// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { applySnapshot } from "../view/replica";
import {
	DEFAULT_REPEAT_MINUTES,
	knowsRepeatAlerts,
	MAX_REPEAT_MINUTES,
	repeatAlertOptions,
	repeatInRange,
} from "./repeat-alerts";

const settings = (over: Record<string, unknown>): Entity =>
	({
		entity: "device_settings",
		device: "dev",
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		...over,
	}) as Entity;

describe("how long a repeated alert stays quiet", () => {
	it("defaults to 10 minutes and offers presets with Off first", () => {
		expect(DEFAULT_REPEAT_MINUTES).toBe(10);
		expect(repeatAlertOptions(10).map((option) => option.label)).toEqual([
			"Off",
			"1 minute",
			"5 minutes",
			"10 minutes",
			"30 minutes",
			"1 hour",
		]);
	});

	it("shows a period typed after Custom… among the presets", () => {
		expect(repeatAlertOptions(90).map((option) => option.value)).toContain("90");
	});

	it("keeps a typed period within what a device keeps", () => {
		expect(repeatInRange(-5)).toBe(0);
		expect(repeatInRange(2.4)).toBe(2);
		expect(repeatInRange(1_000_000)).toBe(MAX_REPEAT_MINUTES);
		expect(MAX_REPEAT_MINUTES).toBe(24 * 60);
	});

	it("is known only to a maxd that reports it", () => {
		const view = (over: Record<string, unknown>) =>
			applySnapshot({ seq: 1, entities: [settings(over)] });
		expect(knowsRepeatAlerts(view({ repeat_alert_minutes: 10 }), "dev")).toBe(true);
		expect(knowsRepeatAlerts(view({}), "dev")).toBe(false);
	});
});
