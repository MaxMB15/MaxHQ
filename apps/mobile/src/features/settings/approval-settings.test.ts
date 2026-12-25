// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity, RunGateSettings, RunGateWatch } from "@maxhq/shared/bindings";
import { DEFAULT_RUN_GATE_SETTINGS, withMuted } from "@maxhq/shared/run-gates/settings";
import { device, entities, link, NOW } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { RANGES } from "@maxhq/shared/settings/custom-number";

import {
	allDefault,
	AUTO,
	pickOptions,
	resetChanges,
	savedSettings,
	targetDevice,
	watchOf,
} from "./approval-settings";

const settingsOf = (id: string, runGates: RunGateSettings): Entity => ({
	entity: "device_settings",
	device: id,
	default_permission: "auto",
	workspace_network: null,
	workspace_pool: null,
	run_gates: runGates,
});

const watch = (id: string, state: RunGateWatch["state"]): Entity => ({
	entity: "run_gate_watch",
	device: id,
	state,
	login: "octo",
	repos: [],
	not_granted: [],
	checked_at: NOW,
	problem: null,
});

const signIn = (id: string): Entity => ({
	entity: "credential",
	id: `cred-${id}`,
	device: id,
	kind: { type: "github_user", login: "octo" },
	stored_at: NOW,
	problem: null,
});

/** A server and a Mac that can both watch, and a laptop whose maxd is too old to. */
const viewOf = (extra: Entity[]) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "dev-srv", name: "server" }),
					device({ id: "dev-mac", name: "mac" }),
					device({ id: "dev-old", name: "laptop" }),
				],
				links: [
					link({ id: "srv", name: "server", device: "dev-srv", protocol: 90 }),
					link({ id: "mac", name: "mac", device: "dev-mac", protocol: 90 }),
					link({ id: "old", name: "laptop", device: "dev-old", protocol: 89 }),
				],
			}),
			...extra,
		],
	});

describe("the Approvals page", () => {
	it("works on the device picked, else the one that watches, else the one signed in", () => {
		const picked = viewOf([settingsOf("dev-mac", { watch: true, every_seconds: 60 })]);
		expect(targetDevice(picked)).toBe("dev-mac");
		const watching = viewOf([watch("dev-srv", "watching"), signIn("dev-mac")]);
		expect(targetDevice(watching)).toBe("dev-srv");
		const signedIn = viewOf([signIn("dev-srv")]);
		expect(targetDevice(signedIn)).toBe("dev-srv");
		// With nothing to go by, the first by name that can watch.
		expect(targetDevice(viewOf([]))).toBe("dev-mac");
		expect(watchOf(watching, "dev-srv")?.state).toBe("watching");
		expect(watchOf(watching, null)).toBeUndefined();
	});

	it("offers Automatic, naming the device signed in, then each device that can watch", () => {
		const view = viewOf([
			signIn("dev-srv"),
			watch("dev-srv", "watching"),
			watch("dev-mac", "off"),
		]);
		expect(
			pickOptions(view).map((option) => [option.value, option.label, option.detail])
		).toEqual([
			[AUTO, "Automatic", "Now server, which holds your GitHub sign-in"],
			["dev-mac", "mac", "Not watching"],
			["dev-srv", "server", "Watching"],
		]);
		expect(pickOptions(viewOf([]))[0]?.detail).toBe(
			"The device that holds your GitHub sign-in"
		);
	});

	it("resets every device that differs, and says when there's nothing to reset", () => {
		const muted = withMuted(DEFAULT_RUN_GATE_SETTINGS, "github.com", "octo/app", true);
		const view = viewOf([
			settingsOf("dev-srv", { watch: true, every_seconds: 120, muted: [...muted.muted] }),
			settingsOf("dev-mac", { watch: false, every_seconds: 60 }),
		]);
		expect(allDefault(view)).toBe(false);
		expect(resetChanges(view)).toEqual([
			{ device: "dev-mac", fields: DEFAULT_RUN_GATE_SETTINGS },
			{ device: "dev-srv", fields: DEFAULT_RUN_GATE_SETTINGS },
		]);
		expect(allDefault(viewOf([]))).toBe(true);
		expect(resetChanges(viewOf([]))).toEqual([]);
	});

	it("saves a device's whole settings with its watch part changed", () => {
		const view = viewOf([settingsOf("dev-srv", { every_seconds: 60 })]);
		const saved = savedSettings(view, "dev-srv", {
			...DEFAULT_RUN_GATE_SETTINGS,
			watch: true,
			every_seconds: 300,
		});
		expect(saved.device).toBe("dev-srv");
		expect(saved.default_permission).toBe("auto");
		expect(saved.run_gates).toEqual({
			watch: true,
			every_seconds: 300,
			muted: [],
			phones_approve: true,
			finished_minutes: 60,
			manual_jobs: "blocking",
			pipeline_days: 7,
			start_approved: true,
		});
	});

	it("takes a typed time in the range maxd keeps", () => {
		expect(RANGES.gateEvery).toEqual({ unit: "seconds", low: 15, high: 3600 });
		expect(RANGES.gateFinished).toEqual({ unit: "minutes", low: 0, high: 10080 });
		expect(RANGES.pipelineDays).toEqual({ unit: "days", low: 0, high: 365 });
	});
});
