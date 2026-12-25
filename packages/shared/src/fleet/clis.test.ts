// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { DeviceId, Entity } from "../bindings";
import { AWAY_BOX, BUILD_BOX, CLI_SCENARIO, OLD_BOX } from "../data/mock-clis";
import { mockSource } from "../data/mock-source";
import { DEVBOX, MAC, MHQ_WORKSPACE } from "../data/mock-view";
import { type DeviceFields, deviceSettingsOf } from "../settings/device-settings";
import { account, agent, NOW, workspace } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";
import {
	checkedText,
	cliDevice,
	cliDevices,
	cliModeChange,
	type CliRow,
	clisLine,
	copyLines,
	newerCli,
	oldCliNote,
	restartIdleChange,
	rollBackQuestion,
} from "./clis";
import { planUpdate, updatableTools } from "./update-view";

/** The sample data with a device in every state a CLI can be in. */
const sample = async (): Promise<ViewState> => {
	const source = mockSource({ now: () => NOW, tick: false, scenario: CLI_SCENARIO.id });
	return applySnapshot(await source.snapshot());
};

/** The view with `edit` made to each entity. */
const edited = (view: ViewState, edit: (entity: Entity) => Entity): ViewState =>
	applySnapshot({
		seq: 1,
		entities: Object.entries(view.tables).flatMap(([entity, table]) =>
			[...table.values()].map((value) => edit({ ...value, entity } as Entity))
		),
	});

const deviceOf = (view: ViewState, device: string) => {
	const found = cliDevices(view).find((d) => d.device === device);
	if (!found) throw new Error(`no ${device}`);
	return found;
};

const rowOf = (view: ViewState, device: string, label: string): CliRow => {
	const found = deviceOf(view, device).rows.find((row) => row.label === label);
	if (!found) throw new Error(`no ${label} on ${device}`);
	return found;
};

describe("the CLIs on every device", () => {
	it("lists this computer first, then the rest by name", async () => {
		const devices = cliDevices(await sample());
		expect(devices.map((d) => d.name)).toEqual([
			"Mac",
			"away-box",
			"build-box",
			"devbox",
			"old-box",
		]);
		expect(devices.map((d) => d.canCheck)).toEqual([true, false, true, true, false]);
		expect(devices.map((d) => d.updates !== null)).toEqual([true, true, true, true, false]);
	});

	it("says what each is on, in every state", async () => {
		const view = await sample();
		const says = (device: string) =>
			deviceOf(view, device).rows.map(({ label, mode, status }) => [
				label,
				mode,
				status.tone,
				status.text,
			]);
		expect(says(MAC)).toEqual([
			["Claude", "automatic", "current", "Up to date"],
			["Codex", null, "behind", "0.180.0 is out"],
			["Cursor", null, "quiet", "Updates itself"],
		]);
		expect(says(DEVBOX)).toEqual([
			["Claude", "ask", "behind", "2.1.358 is out"],
			["Codex", "automatic", "quiet", "Skips 0.180.0, which you rolled back from"],
			[
				"Claude in mhq-maxhq",
				"ask",
				"failed",
				"The update took longer than 5 minutes. 2.1.358 is out.",
			],
			["Codex in mhq-maxhq", "automatic", "busy", "Checking the download"],
		]);
		expect(says(BUILD_BOX)).toEqual([
			["Claude", "automatic", "behind", "2.1.358 is out and installs by itself"],
			["Codex", "off", "behind", "0.180.0 is out"],
		]);
		expect(says(OLD_BOX)).toEqual([
			["Claude", "ask", "behind", "2.1.358 is out"],
			["Codex", "off", "behind", "0.180.0 is out"],
		]);
		expect(says(AWAY_BOX)).toEqual([
			["Claude", "automatic", "quiet", "Its version is unknown"],
			["Codex", "automatic", "quiet", "Not checked yet"],
		]);
	});

	it("offers Update, Roll back and the command where each applies", async () => {
		const view = await sample();
		const offers = (device: string) =>
			deviceOf(view, device).rows.map((row) => [row.canUpdate, row.canRollBack]);
		expect(offers(MAC)).toEqual([
			[false, true],
			[false, false],
			[false, false],
		]);
		expect(rowOf(view, MAC, "Claude").previous).toBe("2.1.352");
		expect(rowOf(view, MAC, "Claude").others.map((copy) => copy.path)).toEqual([
			"/opt/homebrew/bin/claude",
			"/usr/local/bin/claude",
		]);
		expect(rowOf(view, MAC, "Codex").command).toBe("brew upgrade codex");
		// A failed one can try again, and you may still pick a skipped version.
		expect(offers(DEVBOX)).toEqual([
			[true, false],
			[true, false],
			[true, false],
			[false, false],
		]);
		expect(offers(BUILD_BOX)).toEqual([
			[true, false],
			[false, false],
		]);
		expect(offers(AWAY_BOX)).toEqual([
			[false, false],
			[false, false],
		]);
	});

	it("leaves a skipped version out of Update all", async () => {
		const view = await sample();
		const all = (device: string) =>
			deviceOf(view, device).updatable.map(({ tool, place }) => `${tool} ${place.type}`);
		expect(all(DEVBOX)).toEqual(["claude host", "claude workspace"]);
		expect(all(OLD_BOX)).toEqual(["claude host"]);
		expect(all(AWAY_BOX)).toEqual([]);
	});

	it("puts a CLI's mode on its first row, since it covers the workspaces too", async () => {
		const view = await sample();
		const picks = (device: string) => deviceOf(view, device).rows.map((row) => row.picksMode);
		expect(picks(DEVBOX)).toEqual([true, true, false, false]);
		expect(picks(MAC)).toEqual([true, false, false]);
	});

	it("doesn't call an older latest version newer", async () => {
		const view = edited(await sample(), (e) =>
			e.entity === "device_tools"
				? { ...e, tools: e.tools.map((tool) => ({ ...tool, latest: "0.0.1" })) }
				: e
		);
		expect(rowOf(view, DEVBOX, "Claude").status.text).toBe("Up to date");
		expect(updatableTools(view, DEVBOX)).toEqual([]);
	});
});

describe("what Settings and the sidebar say of them", () => {
	it("counts the CLIs that wait for you, and leaves out those that update by themselves", async () => {
		const view = await sample();
		// Codex on Mac, both Claudes on devbox and both CLIs on old-box, as the sidebar counts.
		expect(clisLine(view)).toBe("5 CLIs are behind");
		expect(planUpdate(view, null, null).summary).toBe("5 CLIs, 2 by hand");
		const current = edited(view, (e) =>
			e.entity === "device_tools"
				? {
						...e,
						tools: e.tools.map((tool) => ({
							...tool,
							latest: tool.version,
							state: { type: "idle" as const },
						})),
					}
				: e
		);
		expect(clisLine(current)).toBe("All up to date");
		expect(clisLine(applySnapshot({ seq: 1, entities: [] }))).toBe(
			"No device reports its CLIs yet"
		);
	});

	it("puts the CLIs you update by hand in the plan, until you hide that version", async () => {
		const view = await sample();
		const plan = planUpdate(view, null, null);
		expect(plan.byHand.map(({ label, where, command }) => [label, where, command])).toEqual([
			["Codex", "Mac", "brew upgrade codex"],
			// Its maxd has only ticks, and you never ticked it.
			["Codex", "old-box", null],
		]);
		// build-box's Claude updates by itself, and its Codex is off.
		expect(plan.rows.map((row) => [row.label, row.tools])).toEqual([
			["devbox", ["Claude", "Claude in mhq-maxhq"]],
			["old-box", ["Claude"]],
		]);
		expect(plan.summary).toBe("5 CLIs, 2 by hand");
		const hidden = new Set(plan.byHand.map(({ key }) => key));
		expect(planUpdate(view, null, null, hidden).summary).toBe("Update 3 CLIs");
	});

	it("says when they were checked, where the copies are and what a roll back does", async () => {
		const mac = deviceOf(await sample(), MAC);
		expect(checkedText(mac, NOW)).toBe("Checked 24 min ago");
		const claude = mac.rows[0]!;
		expect(copyLines(claude)).toEqual([
			"Agents run /Users/dev/.local/bin/claude (2.1.358)",
			"/opt/homebrew/bin/claude (2.1.340)",
			"/usr/local/bin/claude",
		]);
		expect(rollBackQuestion(claude, "Mac")).toEqual({
			title: "Roll Claude back to 2.1.352?",
			detail: "Mac goes back to the version before its last update. 2.1.358 won't install by itself again, but the version after it will.",
			action: "Roll back",
		});
	});
});

describe("changing how a CLI updates", () => {
	const picked = (view: ViewState, device: DeviceId, change: Partial<DeviceFields>) => ({
		...deviceSettingsOf(view, device),
		...change,
	});

	it("saves the mode with its ticks where maxd has modes, and ticks where it doesn't", async () => {
		const view = await sample();
		const devbox = deviceSettingsOf(view, DEVBOX);
		const off = cliModeChange(devbox, true, "claude", "off");
		expect(off.cli_updates).toMatchObject({ claude: "off", codex: "automatic" });
		// As maxd works them out, so what it reports back is what was sent.
		expect(off.tool_updates).toEqual(["codex"]);
		const old = deviceSettingsOf(view, OLD_BOX);
		expect(cliModeChange(old, false, "codex", "ask")).toEqual({
			tool_updates: ["claude", "codex"],
		});
		expect(cliModeChange(old, false, "claude", "off")).toEqual({ tool_updates: [] });
	});

	it("builds a second pick on the first, before the device answers either", async () => {
		const view = await sample();
		const first = picked(
			view,
			DEVBOX,
			cliModeChange(deviceSettingsOf(view, DEVBOX), true, "claude", "off")
		);
		const second = { ...first, ...cliModeChange(first, true, "codex", "ask") };
		expect(second.cli_updates).toMatchObject({ claude: "off", codex: "ask" });
		expect(second.tool_updates).toEqual(["codex"]);
		// The page shows both while the view still has neither.
		const { rows } = cliDevice(view, DEVBOX, "devbox", second);
		expect(rows.map((row) => row.mode)).toEqual(["off", "ask", "off", "ask"]);
	});

	it("saves when idle agents move, and keeps the rest", async () => {
		const devbox = deviceSettingsOf(await sample(), DEVBOX);
		expect(restartIdleChange(devbox, 0).cli_updates).toEqual({
			claude: "ask",
			codex: "automatic",
			restart_idle_minutes: 0,
			skipped: [{ tool: "codex", version: "0.180.0" }],
		});
	});

	it("turns the workspaces' CLIs off with the device's", async () => {
		const source = mockSource({ now: () => NOW, tick: false });
		const before = applySnapshot(await source.snapshot());
		await source.setDeviceSettings({
			device: DEVBOX,
			...picked(
				before,
				DEVBOX,
				cliModeChange(deviceSettingsOf(before, DEVBOX), true, "claude", "off")
			),
		});
		const after = applySnapshot(await source.snapshot());
		expect(rowOf(after, DEVBOX, "Claude").canUpdate).toBe(false);
		expect(rowOf(after, DEVBOX, "Claude in mhq-maxhq")).toMatchObject({
			mode: "off",
			canUpdate: false,
		});
	});
});

describe("the sample data's CLIs", () => {
	const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

	it("roll back, stay off that version and update again when asked", async () => {
		const source = mockSource({ now: () => NOW, tick: false, stepMs: 1 });
		const target = { tool: "claude", place: { type: "host" } } as const;
		await source.rollBackTool(MAC, target);
		await settled();
		let view = applySnapshot(await source.snapshot());
		expect(rowOf(view, MAC, "Claude")).toMatchObject({
			version: "2.1.352",
			previous: null,
			status: { text: "Skips 2.1.358, which you rolled back from" },
		});
		expect(await source.rollBackTool(MAC, target)).toMatchObject({
			data: { status: "refused" },
		});
		await source.updateTools(MAC, [target]);
		await settled();
		view = applySnapshot(await source.snapshot());
		expect(rowOf(view, MAC, "Claude")).toMatchObject({
			version: "2.1.358",
			previous: "2.1.352",
		});
	});

	it("say when they were last checked", async () => {
		let at = NOW;
		const source = mockSource({ now: () => at, tick: false, stepMs: 1 });
		const checked = async () => deviceOf(applySnapshot(await source.snapshot()), MAC).checkedAt;
		expect(await checked()).toBeLessThan(NOW);
		at = NOW + 60_000;
		await source.checkTools(MAC);
		expect(await checked()).toBe(at);
	});
});

describe("the model picker's line about a newer CLI", () => {
	it("names the version that's out for the device's CLI", async () => {
		const view = await sample();
		const claude = account({ id: "x", device: DEVBOX, vendor: "claude" });
		expect(newerCli(view, claude, null)?.text).toBe(
			"Claude 2.1.358 is out and may bring new models."
		);
		expect(newerCli(view, claude, "ws-alpha")?.row.label).toBe("Claude");
		expect(newerCli(view, claude, MHQ_WORKSPACE)?.row.label).toBe("Claude in mhq-maxhq");
	});

	it("says nothing while it's current, or for models no CLI lists", async () => {
		const view = await sample();
		const on = (over: Parameters<typeof account>[0]) => newerCli(view, account(over), null);
		expect(on({ id: "x", device: MAC, vendor: "claude" })).toBeNull();
		expect(on({ id: "x", device: MAC, vendor: "cursor" })).toBeNull();
		// You rolled devbox's Codex back from the newest.
		expect(on({ id: "x", device: DEVBOX, vendor: "codex" })).toBeNull();
		expect(on({ id: "x", device: DEVBOX, vendor: "acp" })).toBeNull();
		expect(on({ id: "x", device: DEVBOX, vendor: "claude", login: "model_server" })).toBeNull();
	});
});

describe("an agent on an older CLI than its device's", () => {
	const behind = agent({
		id: "a",
		workspace: "w1",
		control: "held",
		session: "s",
		cli: { version: "2.1.341", newer: "2.1.358" },
	});
	const viewWith = (minutes?: number) =>
		applySnapshot({
			seq: 1,
			entities: [
				{ entity: "workspace", ...workspace({ id: "w1" }) },
				{ entity: "agent", ...behind },
				...(minutes === undefined
					? []
					: [
							{
								entity: "device_settings" as const,
								device: "dev-mac",
								default_permission: "ask" as const,
								workspace_network: null,
								workspace_pool: null,
								cli_updates: { restart_idle_minutes: minutes },
							},
						]),
			],
		});

	it("says when it moves, and can restart now", () => {
		const note = oldCliNote(viewWith(), behind);
		expect(note?.text).toBe(
			"Its CLI runs 2.1.341. It moves to 2.1.358 once idle for 10 minutes."
		);
		expect(note?.restart).toMatchObject({ label: "Restart CLI now", off: null });
		expect(oldCliNote(viewWith(60), behind)?.text).toContain("once idle for 1 hour");
	});

	it("asks you to restart it when it never moves by itself", () => {
		expect(oldCliNote(viewWith(0), behind)?.text).toBe(
			"Its CLI runs 2.1.341. Restart it to move to 2.1.358."
		);
	});

	it("says nothing on the current version, or when maxd doesn't say", () => {
		expect(oldCliNote(viewWith(), { ...behind, cli: { version: "2.1.358" } })).toBeNull();
		expect(oldCliNote(viewWith(), { ...behind, cli: undefined })).toBeNull();
	});
});
