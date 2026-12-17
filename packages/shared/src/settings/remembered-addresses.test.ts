// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { setLanguageChoice } from "../i18n";
import { applySnapshot } from "../view/replica";

import {
	countInRange,
	DEFAULT_REMEMBERED,
	daysInRange,
	filledRemembered,
	keepsRemembered,
	MAX_REMEMBER_DAYS,
	MAX_REMEMBERED,
	rememberDaysOptions,
	rememberedCountOptions,
	rememberedIsDefault,
} from "./remembered-addresses";

const view = (extra: Partial<Extract<Entity, { entity: "device_settings" }>>) =>
	applySnapshot({
		seq: 1,
		entities: [
			{
				entity: "device_settings",
				device: "dev",
				default_permission: "auto",
				workspace_network: null,
				workspace_pool: null,
				...extra,
			} as Entity,
		],
	});

describe("remembered addresses", () => {
	afterEach(() => setLanguageChoice("en"));

	it("keeps 30 days and 8 addresses until a device says otherwise", () => {
		expect(DEFAULT_REMEMBERED).toEqual({ days: 30, count: 8 });
		expect(filledRemembered(undefined)).toEqual(DEFAULT_REMEMBERED);
		expect(filledRemembered({ days: 0 })).toEqual({ days: 0, count: 8 });
		expect(rememberedIsDefault(filledRemembered({}))).toBe(true);
		expect(rememberedIsDefault({ days: 7, count: 8 })).toBe(false);
	});

	it("offers days with Off last, and counts, with one set elsewhere among them", () => {
		expect(rememberDaysOptions(30).map((option) => option.label)).toEqual([
			"7 days",
			"30 days",
			"90 days",
			"365 days",
			"Off",
		]);
		expect(rememberDaysOptions(12).map((option) => option.value)).toEqual([
			"7",
			"12",
			"30",
			"90",
			"365",
			"0",
		]);
		expect(rememberedCountOptions(8).map((option) => option.label)).toEqual([
			"2 addresses",
			"4 addresses",
			"8 addresses",
			"16 addresses",
		]);
		expect(rememberedCountOptions(1)[0]).toEqual({ value: "1", label: "1 address" });
	});

	it("keeps a typed value within what a device keeps", () => {
		expect(daysInRange(400)).toBe(MAX_REMEMBER_DAYS);
		expect(daysInRange(-3)).toBe(0);
		expect(countInRange(0)).toBe(1);
		expect(countInRange(99)).toBe(MAX_REMEMBERED);
	});

	it("knows a maxd that keeps it from one before it", () => {
		expect(keepsRemembered(view({ remembered_addresses: { days: 30, count: 8 } }), "dev")).toBe(
			true
		);
		expect(keepsRemembered(view({}), "dev")).toBe(false);
	});

	it("words the counts in other languages", () => {
		setLanguageChoice("de");
		expect(rememberedCountOptions(8).map((option) => option.label)).toContain("8 Adressen");
		setLanguageChoice("fr");
		expect(rememberDaysOptions(0).at(-1)?.label).toBe("Désactivé");
	});
});
