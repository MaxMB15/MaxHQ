// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { ATTACHMENT_DAYS_SINCE, type Entity } from "../bindings";
import { applySnapshot } from "../view/replica";

import { DEFAULT_KEEP_DAYS, keepDaysOptions, prunesAttachments } from "./attachment-days";
import { RANGES, typedWhole } from "./custom-number";

const view = (protocol: number | null) =>
	applySnapshot({
		seq: 1,
		entities: [
			{
				entity: "device_link",
				id: "link",
				device: "dev",
				name: "box",
				state: { state: "connected" },
				protocol,
			} as unknown as Entity,
		],
	});

describe("how long files in conversations stay", () => {
	it("is 90 days until you pick otherwise", () => {
		expect(DEFAULT_KEEP_DAYS).toBe(90);
	});

	it("offers days with Forever last", () => {
		expect(keepDaysOptions(90).map((option) => option.label)).toEqual([
			"30 days",
			"60 days",
			"90 days",
			"180 days",
			"365 days",
			"Forever",
		]);
	});

	it("shows days set elsewhere in their place", () => {
		expect(keepDaysOptions(45).map((option) => option.value)).toEqual([
			"30",
			"45",
			"60",
			"90",
			"180",
			"365",
			"0",
		]);
		expect(keepDaysOptions(0)).toHaveLength(6);
	});

	it("takes days you type up to what a device counts", () => {
		const typed = (text: string) => typedWhole(text, RANGES.attachmentDays, DEFAULT_KEEP_DAYS);
		expect(typed("45")).toBe(45);
		expect(typed("3650")).toBe(3650);
		expect(typed("3651")).toBeNull();
		expect(typed("0")).toBeNull();
	});

	it("is there only on a device whose maxd lets go of them", () => {
		expect(prunesAttachments(view(ATTACHMENT_DAYS_SINCE), "dev")).toBe(true);
		expect(prunesAttachments(view(ATTACHMENT_DAYS_SINCE - 1), "dev")).toBe(false);
		expect(prunesAttachments(view(null), "dev")).toBe(false);
	});
});
