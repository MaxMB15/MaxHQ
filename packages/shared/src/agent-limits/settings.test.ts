// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { AGENT_LIMITS_SINCE, type Entity } from "../bindings";
import { device, entities, link } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	agentLimitsOf,
	coreCapOptions,
	keepsAgentLimits,
	MEMORY_MODES,
	memoryCapFrom,
	memoryCapOptions,
	memoryLimitFrom,
	memoryLimitOptions,
	memoryLimitValue,
	memoryModeLabel,
	memoryModeOptions,
} from "./settings";

const settings = (deviceId: string, over: Record<string, unknown> = {}): Entity =>
	({
		entity: "device_settings",
		device: deviceId,
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		...over,
	}) as Entity;

const view = applySnapshot({
	seq: 1,
	entities: [
		...entities({
			devices: [
				device({ id: "dev-new" }),
				device({ id: "dev-old" }),
				device({ id: "dev-set" }),
			],
			links: [
				link({ id: "new", protocol: AGENT_LIMITS_SINCE }),
				link({ id: "old", protocol: AGENT_LIMITS_SINCE - 1 }),
				link({ id: "set", protocol: AGENT_LIMITS_SINCE }),
			],
		}),
		settings("dev-new"),
		settings("dev-set", {
			agent_limits: { memory_mode: "firm", memory_cap_gib: 16, cores: 4 },
		}),
	],
});

describe("keepsAgentLimits", () => {
	it("offers the choices on a maxd that keeps them", () => {
		expect(keepsAgentLimits(view, "dev-new")).toBe(true);
	});

	it("leaves them out on an older maxd or an unknown device", () => {
		expect(keepsAgentLimits(view, "dev-old")).toBe(false);
		expect(keepsAgentLimits(view, "dev-missing")).toBe(false);
	});
});

describe("agentLimitsOf", () => {
	it("reads Gentle with no caps when the device leaves them out", () => {
		expect(agentLimitsOf(view, "dev-new")).toEqual({
			memory_mode: "gentle",
			memory_cap_gib: null,
			cores: null,
		});
		expect(agentLimitsOf(view, "dev-missing").memory_mode).toBe("gentle");
	});

	it("reads what the device set", () => {
		expect(agentLimitsOf(view, "dev-set")).toEqual({
			memory_mode: "firm",
			memory_cap_gib: 16,
			cores: 4,
		});
	});
});

describe("memory modes", () => {
	it("lists Off, Gentle and Firm with what each does", () => {
		expect(MEMORY_MODES.map(memoryModeLabel)).toEqual(["Off", "Gentle", "Firm"]);
		const options = memoryModeOptions();
		expect(options.map((option) => option.value)).toEqual(["off", "gentle", "firm"]);
		for (const option of options) expect(option.detail).toMatch(/\S/);
		expect(options[2]?.detail).toContain("fair line");
	});
});

describe("memory cap", () => {
	it("offers No cap, then the sizes", () => {
		expect(memoryCapOptions(null).map((option) => [option.value, option.label])).toEqual([
			["0", "No cap"],
			["8", "8 GB"],
			["12", "12 GB"],
			["16", "16 GB"],
			["24", "24 GB"],
		]);
	});

	it("keeps a size set elsewhere in its place", () => {
		expect(memoryCapOptions(20).map((option) => option.value)).toEqual([
			"0",
			"8",
			"12",
			"16",
			"20",
			"24",
		]);
	});

	it("reads a picked value back", () => {
		expect(memoryCapFrom("0")).toBeNull();
		expect(memoryCapFrom("16")).toBe(16);
		expect(memoryCapFrom("1.5")).toBeNull();
		expect(memoryCapFrom("junk")).toBeNull();
	});
});

describe("core cap", () => {
	it("offers counts below the device's own", () => {
		expect(coreCapOptions(null, 8).map((option) => [option.value, option.label])).toEqual([
			["0", "No cap"],
			["1", "1 core"],
			["2", "2 cores"],
			["4", "4 cores"],
		]);
		expect(coreCapOptions(null).map((option) => option.value)).toEqual([
			"0",
			"1",
			"2",
			"4",
			"8",
			"16",
			"32",
			"64",
		]);
	});

	it("keeps a count set elsewhere", () => {
		expect(coreCapOptions(6, 8).map((option) => option.value)).toEqual([
			"0",
			"1",
			"2",
			"4",
			"6",
		]);
	});
});

describe("agent memory limit", () => {
	it("offers Auto, the sizes, then No limit", () => {
		const options = memoryLimitOptions(null);
		expect(options.map((option) => [option.value, option.label])).toEqual([
			["auto", "Auto"],
			["2", "2 GB"],
			["4", "4 GB"],
			["8", "8 GB"],
			["no_limit", "No limit"],
		]);
		expect(options[0]?.detail).toContain("1.5 GB");
	});

	it("keeps a size set elsewhere in its place", () => {
		expect(memoryLimitOptions({ kind: "gib", gib: 6 }).map((option) => option.value)).toEqual([
			"auto",
			"2",
			"4",
			"6",
			"8",
			"no_limit",
		]);
	});

	it("round-trips each choice through the picker", () => {
		for (const limit of [
			{ kind: "auto" },
			{ kind: "gib", gib: 4 },
			{ kind: "no_limit" },
		] as const)
			expect(memoryLimitFrom(memoryLimitValue(limit))).toEqual(limit);
		expect(memoryLimitValue(null)).toBe("auto");
		expect(memoryLimitValue(undefined)).toBe("auto");
	});

	it("reads an unknown value as Auto", () => {
		expect(memoryLimitFrom("0")).toEqual({ kind: "auto" });
		expect(memoryLimitFrom("2.5")).toEqual({ kind: "auto" });
		expect(memoryLimitFrom("lots")).toEqual({ kind: "auto" });
	});
});
