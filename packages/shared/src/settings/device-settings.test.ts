// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	DEFAULT_WORKTREES_FOLDER,
	type Entity,
	FCM_SINCE,
	PROTOCOL_VERSION,
	type Tool,
} from "../bindings";
import { device, entities, link } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	deviceSettingsOf,
	keepAwakeOptions,
	keepsAwake,
	nameOptions,
	PLACEMENT_OPTIONS,
	readsCursorUsage,
	sameDeviceFields,
	settingsWhy,
} from "./device-settings";

const NEW_SETTINGS = {
	entity: "device_settings",
	device: "dev-new",
	default_permission: "auto",
	workspace_network: null,
	workspace_pool: null,
	continue_claude_at_limit: false,
	idle_release_minutes: 60,
	memory_items: 256,
	claude_setup_token: false,
	shell_integration: true,
	read_other_agents: true,
	every_project: false,
	claude_artifacts: true,
	reset_notice_hours: 24,
	unmarked_work: "left_running",
	workflow_quiet_minutes: 60,
	agent_guidance: true,
	chatgpt_sessions: true,
	fetch_worktrees: true,
	remembered_addresses: { days: 30, count: 8 },
	repeat_alert_minutes: 10,
	claude_compact_at: 200_000,
	codex_compact_at: 200_000,
} as Entity;

const view = applySnapshot({
	seq: 1,
	entities: [
		...entities({
			links: [
				link({
					id: "new",
					protocol: PROTOCOL_VERSION,
					capabilities: {
						transfers: true,
						tunnels: true,
						workspaces: true,
						inbox: true,
						local_models: true,
					},
				}),
				link({ id: "old", protocol: null }),
			],
		}),
		NEW_SETTINGS,
	],
});

describe("missing access", () => {
	it("reads as Ask me until the device says Refuse, and tells them apart", () => {
		const fields = deviceSettingsOf(view, "dev-new");
		expect(fields.missing_access).toBe("ask");
		expect(sameDeviceFields(fields, { ...fields, missing_access: "refuse" })).toBe(false);
		const refusing = applySnapshot({
			seq: 1,
			entities: [{ ...NEW_SETTINGS, missing_access: "refuse" } as Entity],
		});
		expect(deviceSettingsOf(refusing, "dev-new").missing_access).toBe("refuse");
	});
});

describe("worktrees", () => {
	it("keeps what the device has, so saving another setting doesn't reset it", () => {
		const worktrees = { folder: "~/trees", remove_settled: true };
		const own = applySnapshot({
			seq: 1,
			entities: [{ ...NEW_SETTINGS, worktrees } as Entity],
		});
		expect(deviceSettingsOf(own, "dev-new").worktrees).toEqual(worktrees);
		const fields = deviceSettingsOf(view, "dev-new");
		expect(fields.worktrees).toEqual({
			folder: DEFAULT_WORKTREES_FOLDER,
			remove_settled: false,
		});
		expect(sameDeviceFields(fields, { ...fields, worktrees })).toBe(false);
	});
});

describe("sameDeviceFields", () => {
	const tools: Tool[] = ["claude", "codex"];
	const fields = { ...deviceSettingsOf(view, "dev-new"), tool_updates: tools };

	it("takes tool updates in any order", () => {
		expect(sameDeviceFields(fields, { ...fields, tool_updates: [...tools].reverse() })).toBe(
			true
		);
	});

	it("tells any change apart", () => {
		expect(sameDeviceFields(fields, { ...fields, auto_settle_days: 9 })).toBe(false);
		expect(sameDeviceFields(fields, { ...fields, network: { port: 7000 } })).toBe(false);
		expect(sameDeviceFields(fields, { ...fields, tool_updates: tools.slice(0, 1) })).toBe(
			false
		);
		expect(sameDeviceFields(fields, { ...fields, codex_effort: "high" })).toBe(false);
		expect(sameDeviceFields(fields, { ...fields, claude_artifacts: false })).toBe(false);
		expect(sameDeviceFields(fields, { ...fields, windows_shell: "pwsh" })).toBe(false);
		expect(sameDeviceFields(fields, { ...fields, unmarked_work: "waiting" })).toBe(false);
		const pictures = { ...fields.pictures, fit: false };
		expect(sameDeviceFields(fields, { ...fields, pictures })).toBe(false);
		const limit = { ...fields.pictures, codex: { long_edge: 1024 } };
		expect(sameDeviceFields(fields, { ...fields, pictures: limit })).toBe(false);
	});

	it("fits pictures by default on a device that kept no choice", () => {
		expect(fields.pictures).toMatchObject({ fit: true, claude: {}, other: {} });
		// A limit left out and one set to nothing say the same.
		const empty = { ...fields.pictures, cursor: {} };
		expect(sameDeviceFields(fields, { ...fields, pictures: empty })).toBe(true);
	});
});

describe("choices", () => {
	it("lists placement and keep-awake in the desktop's order", () => {
		expect(PLACEMENT_OPTIONS.map((o) => o.value)).toEqual(["prefer", "normal"]);
		expect(PLACEMENT_OPTIONS[0]?.detail).toBe("Counts twice when MaxHQ weighs devices");
		expect(keepAwakeOptions("macos").map((o) => o.value)).toEqual([
			"charger",
			"always",
			"working",
			"off",
		]);
		expect(keepAwakeOptions("macos")[0]?.label).toBe("On the charger");
	});

	it("words keep-awake for the device's own system", () => {
		expect(keepAwakeOptions("linux").map((o) => o.detail)[3]).toBe(
			"MaxHQ never keeps this computer awake, even while an agent works."
		);
		expect(keepAwakeOptions("windows")[2]?.detail).toBe(
			"Awake only while an agent on this PC is working."
		);
		expect(keepAwakeOptions("macos")[2]?.detail).toBe(
			"Awake only while an agent on this Mac is working."
		);
	});

	it("says a PC with no battery counts as on the charger, and leaves the Mac's words", () => {
		expect(keepAwakeOptions("macos")[0]?.detail).toBe(
			"Awake whenever it's plugged in. On battery, only while an agent is working."
		);
		expect(keepAwakeOptions("windows")[0]?.detail).toBe(
			"Awake whenever it's plugged in, as a PC with no battery always is. On battery, only while an agent is working."
		);
		expect(keepAwakeOptions("linux")[0]?.detail).toBe(
			"Awake whenever it's plugged in, as a computer with no battery always is. On battery, only while an agent is working."
		);
	});

	it("keeps a Mac awake, and a PC whose maxd came with the port", () => {
		const fleet = applySnapshot({
			seq: 1,
			entities: entities({
				devices: [
					device({ id: "dev-mac", os: "macos" }),
					device({ id: "dev-pc", os: "windows" }),
					device({ id: "dev-box", os: "linux" }),
					device({ id: "dev-old", os: "linux" }),
					device({ id: "dev-phone", os: "android" }),
				],
				links: [
					link({ id: "mac", protocol: FCM_SINCE - 1 }),
					link({ id: "pc", protocol: FCM_SINCE }),
					link({ id: "box", protocol: FCM_SINCE + 2 }),
					link({ id: "old", protocol: FCM_SINCE - 1 }),
					link({ id: "phone", protocol: FCM_SINCE }),
				],
			}),
		});
		const holds = (id: string) => [keepsAwake(fleet, id), readsCursorUsage(fleet, id)];
		expect(holds("dev-mac")).toEqual([true, true]);
		expect(holds("dev-pc")).toEqual([true, true]);
		expect(holds("dev-box")).toEqual([true, true]);
		expect(holds("dev-old")).toEqual([false, false]);
		expect(holds("dev-phone")).toEqual([false, false]);
		expect(holds("dev-missing")).toEqual([false, false]);
	});

	it("labels names as themselves", () => {
		expect(nameOptions(["incusbr0", "guarded"])).toEqual([
			{ value: "incusbr0", label: "incusbr0" },
			{ value: "guarded", label: "guarded" },
		]);
	});
});

describe("settingsWhy", () => {
	it("says to connect first when the device doesn't answer", () => {
		const why = settingsWhy(view, "dev-new", "devbox", false);
		const offline = "Connect to devbox to change it.";
		expect(why).toEqual({
			offline,
			inbox: offline,
			limits: offline,
			resetNotice: offline,
			idle: offline,
			memory: offline,
			tokens: offline,
			effort: offline,
			compactAt: offline,
			shell: offline,
			reads: offline,
			artifacts: offline,
			local: offline,
			agentLimits: offline,
			pictures: offline,
			access: offline,
			unmarked: offline,
			actions: offline,
			gitlab: offline,
			workflowQuiet: offline,
			worktrees: offline,
			fetchWorktrees: offline,
			guidance: offline,
			remembered: offline,
			moves: offline,
			repeatAlerts: offline,
			chatgpt: offline,
			notify: offline,
			routing: offline,
			containerTokens: offline,
			savedFiles: offline,
			attachments: offline,
			checkouts: offline,
			clis: offline,
			cleanUp: offline,
			projects: offline,
		});
	});

	it("lets every part change on a live, current maxd", () => {
		expect(settingsWhy(view, "dev-new", "devbox", true)).toEqual({
			offline: null,
			inbox: null,
			limits: null,
			resetNotice: null,
			idle: null,
			memory: null,
			tokens: null,
			effort: null,
			compactAt: null,
			shell: null,
			reads: null,
			artifacts: null,
			local: null,
			agentLimits: null,
			pictures: null,
			access: null,
			unmarked: null,
			actions: null,
			gitlab: null,
			workflowQuiet: null,
			worktrees: null,
			fetchWorktrees: null,
			guidance: null,
			remembered: null,
			moves: null,
			repeatAlerts: null,
			chatgpt: null,
			notify: null,
			routing: null,
			containerTokens: null,
			savedFiles: null,
			attachments: null,
			checkouts: null,
			clis: null,
			cleanUp: null,
			projects: null,
		});
	});

	it("asks to update a maxd from before each part", () => {
		const why = settingsWhy(view, "dev-old", "oldbox", true);
		expect(why.offline).toBeNull();
		expect(why.inbox).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.memory).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.moves).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.fetchWorktrees).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.savedFiles).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.attachments).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.limits).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.workflowQuiet).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.guidance).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.remembered).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.repeatAlerts).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.containerTokens).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.resetNotice).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.idle).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.effort).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.compactAt).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.shell).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.reads).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.artifacts).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.local).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.agentLimits).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.pictures).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.access).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.unmarked).toBe("oldbox's maxd is too old for this. Update it first.");
		expect(why.actions).toBe("oldbox's maxd is too old for these. Update it first.");
		expect(why.tokens).toBe(
			"oldbox's maxd is too old for this, and takes setup-tokens. Update it first."
		);
	});
});
