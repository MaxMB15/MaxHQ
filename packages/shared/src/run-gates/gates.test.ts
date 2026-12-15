// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity, RunGate, RunGateWatch } from "../bindings";
import { pushTarget, runGateOf } from "../push/push";
import { device, entities, link, MIN, NOW, project } from "../test/build";
import { badgeCount, DEFAULT_BADGE_PREFS } from "../view/badge";
import { applySnapshot } from "../view/replica";

import { BUILDS_KEPT_MS, openRunGates, runGateCard } from "./gates";
import { runGateOfRow, runGateRows } from "./rows";
import {
	DEFAULT_RUN_GATE_SETTINGS,
	everyInRange,
	everyOptions,
	filledRunGateSettings,
	missingAccessText,
	mutedKey,
	runGateWire,
	watchChanges,
	watchingDevices,
	watchPick,
	withMuted,
} from "./settings";

/** A gate found on `dev-srv`, waiting since ten minutes ago. */
const gate = (over: Partial<RunGate> & { id: string }): RunGate => ({
	device: "dev-srv",
	forge: "github",
	host: "github.com",
	repo: "octo/app",
	kind: "environment_review",
	environment: "macos-signing",
	run: {
		id: 42,
		attempt: 1,
		number: 58,
		workflow: "Release",
		path: ".github/workflows/release.yml",
		title: "chore(release): v0.1.12",
		sha: "4f1c2a9e0d",
		ref_name: "v0.1.12",
		event: "push",
		actor: "octo",
		url: "https://github.com/octo/app/actions/runs/42",
	},
	jobs: ["sign-macos", "sign-fleet", "sign-android", "sign-desktop"],
	job_count: 6,
	since: NOW - 10 * MIN,
	you_may_review: true,
	reviewers: ["octo"],
	url: "https://github.com/octo/app/actions/runs/42",
	...over,
});

const watch = (over: Partial<RunGateWatch> & { device: string }): RunGateWatch => ({
	state: "watching",
	login: "octo",
	repos: [],
	not_granted: [],
	checked_at: NOW,
	problem: null,
	...over,
});

const viewOf = (extra: Entity[], protocol = 90) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				devices: [
					device({ id: "dev-srv", name: "server" }),
					device({ id: "dev-mac", name: "mac" }),
				],
				links: [
					link({ id: "srv", name: "server", device: "dev-srv", protocol }),
					link({ id: "mac", name: "mac", device: "dev-mac", protocol }),
				],
			}),
			...extra,
		],
	});

const gates = (list: RunGate[]): Entity[] =>
	list.map((each): Entity => ({ entity: "run_gate", ...each }));

describe("openRunGates", () => {
	it("lists the gates oldest first, once even when two devices watch", () => {
		const view = viewOf(
			gates([
				gate({ id: "g-new", environment: "production", since: NOW - MIN }),
				gate({ id: "g-old" }),
				gate({ id: "g-twin", device: "dev-mac" }),
			])
		);
		expect(openRunGates(view).map((each) => each.id)).toEqual(["g-old", "g-new"]);
	});
});

describe("runGateCard", () => {
	it("says what waits, where and for how long", () => {
		const card = runGateCard(viewOf([]), gate({ id: "g" }), NOW);
		expect(card.title).toBe("app v0.1.12 waits for macos-signing");
		expect(card.repo).toBe("octo/app");
		expect(card.project).toBeNull();
		expect(card.file).toBe("release.yml");
		expect(card.run).toBe("Run #58");
		expect(card.startedBy).toBe("Started by octo");
		expect(card.sha).toBe("4f1c2a9");
		expect(card.jobs).toEqual(["sign-macos", "sign-fleet", "sign-android"]);
		expect(card.moreJobs).toBe(3);
		expect(card.jobsText).toBe("6 jobs");
		expect(card.waited).toBe("10 min");
		expect(card.deviceName).toBe("server");
		expect(card.note).toBeNull();
	});

	it("names the project the repository belongs to", () => {
		const view = viewOf([
			{
				entity: "project",
				...project("p-app", "MaxHQ"),
				repo: "https://github.com/Octo/App.git",
			},
		]);
		const card = runGateCard(view, gate({ id: "g" }), NOW);
		expect(card.title).toBe("MaxHQ v0.1.12 waits for macos-signing");
		expect(card.project).toBe("MaxHQ");
	});

	it("says why you can't review it, and when its builds may be gone", () => {
		const view = viewOf([]);
		const theirs = runGateCard(
			view,
			gate({ id: "g", you_may_review: false, reviewers: ["ops", "release"] }),
			NOW
		);
		expect(theirs.note).toBe(
			"GitHub doesn't let you review this run, so someone else has to: ops and release."
		);
		const old = runGateCard(view, gate({ id: "g", since: NOW - BUILDS_KEPT_MS - MIN }), NOW);
		expect(old.note).toMatch(/builds may be gone/);
		const retried = runGateCard(
			view,
			gate({ id: "g", run: { ...gate({ id: "g" }).run, attempt: 2 } }),
			NOW
		);
		expect(retried.run).toBe("Run #58, attempt 2");
	});
});

describe("the bell and the badge", () => {
	it("give each open gate a row the badge counts", () => {
		const view = viewOf(gates([gate({ id: "g1" }), gate({ id: "g2", environment: "prod" })]));
		const rows = runGateRows(view, NOW);
		expect(rows.map((row) => row.key)).toEqual(["run-gate:g1", "run-gate:g2"]);
		expect(rows[0]).toMatchObject({
			agent: null,
			title: "app v0.1.12 waits for macos-signing",
			place: "octo/app",
			what: "Waits for your review · 6 jobs",
			dismissible: false,
		});
		expect(runGateOfRow(rows[0]!)).toBe("g1");
		expect(runGateOfRow({ key: "now-agent" })).toBeNull();
		expect(badgeCount(view, NOW, DEFAULT_BADGE_PREFS)).toBe(2);
		expect(badgeCount(view, NOW, { ...DEFAULT_BADGE_PREFS, show: false })).toBe(0);
	});

	it("open the gate a push names", () => {
		const target = pushTarget({ aps: { "thread-id": "run-gate:g1" }, c: "sealed" });
		expect(target && runGateOf(target)).toBe("g1");
		const agent = pushTarget({ aps: { "thread-id": "agent-1" }, c: "sealed" });
		expect(agent && runGateOf(agent)).toBeNull();
	});
});

describe("the settings", () => {
	const settingsOf = (dev: string, watch: boolean | null): Entity => ({
		entity: "device_settings",
		device: dev,
		default_permission: "auto",
		workspace_network: null,
		workspace_pool: null,
		run_gates: watch === null ? { every_seconds: 60 } : { watch, every_seconds: 60 },
	});

	it("fill in the defaults and go back on the wire as they came", () => {
		expect(filledRunGateSettings(undefined)).toEqual(DEFAULT_RUN_GATE_SETTINGS);
		expect(runGateWire(DEFAULT_RUN_GATE_SETTINGS)).toEqual({
			every_seconds: 60,
			muted: [],
			phones_approve: true,
			finished_minutes: 60,
		});
		// A maxd from before answers sends neither; they read as the defaults.
		expect(filledRunGateSettings({ every_seconds: 60 })).toEqual(DEFAULT_RUN_GATE_SETTINGS);
		expect(
			filledRunGateSettings({ every_seconds: 60, phones_approve: false, finished_minutes: 0 })
		).toMatchObject({ phones_approve: false, finished_minutes: 0 });
		const muted = withMuted(DEFAULT_RUN_GATE_SETTINGS, "github.com", "Octo/App", true);
		expect(muted.muted).toEqual([mutedKey("github.com", "octo/app")]);
		expect(withMuted(muted, "github.com", "octo/app", false).muted).toEqual([]);
	});

	it("offer presets and keep a custom time in range", () => {
		expect(everyOptions(60).map((option) => option.label)).toEqual([
			"30 seconds",
			"1 minute",
			"2 minutes",
			"5 minutes",
			"15 minutes",
		]);
		expect(everyOptions(45).map((option) => option.value)).toContain("45");
		expect(everyInRange(1)).toBe(15);
		expect(everyInRange(99_999)).toBe(3600);
	});

	it("pick one device to watch and turn the others off, or go back to automatic", () => {
		const view = viewOf([settingsOf("dev-srv", null), settingsOf("dev-mac", null)]);
		expect(watchPick(view)).toBe("auto");
		const picked = watchChanges(view, "dev-srv");
		expect(picked.map(({ device: dev, fields }) => [dev, fields.watch])).toEqual([
			["dev-mac", false],
			["dev-srv", true],
		]);
		expect(watchChanges(view, "auto")).toEqual([]);

		const after = viewOf([settingsOf("dev-srv", true), settingsOf("dev-mac", false)]);
		expect(watchPick(after)).toBe("dev-srv");
		expect(watchChanges(after, "auto").map(({ fields }) => fields.watch)).toEqual([null, null]);
	});

	it("leave out a device whose maxd can't watch", () => {
		const view = viewOf([settingsOf("dev-srv", null)], 89);
		expect(watchChanges(view, "dev-srv")).toEqual([]);
	});

	it("say which devices watch and what the App lacks", () => {
		const view = viewOf([
			{ entity: "run_gate_watch", ...watch({ device: "dev-srv" }) },
			{ entity: "run_gate_watch", ...watch({ device: "dev-mac", state: "off" }) },
		]);
		expect(watchingDevices(view)).toEqual(["dev-srv"]);
		expect(missingAccessText(watch({ device: "d" }))).toBeNull();
		expect(missingAccessText(watch({ device: "d", state: "no_actions" }))).toMatch(
			/Actions: Read/
		);
		expect(missingAccessText(watch({ device: "d", not_granted: ["acme"] }))).toMatch(
			/^acme hasn't accepted/
		);
		expect(missingAccessText(watch({ device: "d", not_granted: ["acme", "octo"] }))).toMatch(
			/^acme, octo haven't accepted/
		);
	});
});
