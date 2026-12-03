// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { applySnapshot } from "../view/replica";

import { resetNoticeOptions, sendsResetNotices } from "./reset-notice";

const settings = (device: string, hours?: number) =>
	({
		entity: "device_settings",
		device,
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		...(hours === undefined ? {} : { reset_notice_hours: hours }),
	}) as Entity;

describe("reset notice", () => {
	it("offers Off, then an hour to three days before", () => {
		expect(resetNoticeOptions(24)).toEqual([
			{ value: "0", label: "Off" },
			{ value: "1", label: "1 hour before" },
			{ value: "24", label: "1 day before" },
			{ value: "72", label: "3 days before" },
		]);
	});

	it("keeps a lead time set elsewhere among the choices", () => {
		expect(resetNoticeOptions(6).map((option) => option.label)).toEqual([
			"Off",
			"1 hour before",
			"6 hours before",
			"1 day before",
			"3 days before",
		]);
	});

	it("tells a maxd that sends the notice from one too old for it", () => {
		const view = applySnapshot({
			seq: 1,
			entities: [settings("dev-new", 0), settings("dev-old")],
		});
		expect(sendsResetNotices(view, "dev-new")).toBe(true);
		expect(sendsResetNotices(view, "dev-old")).toBe(false);
		expect(sendsResetNotices(view, "dev-gone")).toBe(false);
	});
});
