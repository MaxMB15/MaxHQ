// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import {
	type Activity,
	type Agent,
	type ModelChoice,
	QUEUED_SWITCH_SINCE,
	type QueuedSwitch,
} from "../bindings";
import type { ActionResult } from "../data/source";
import { account, agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	behindSwitchText,
	keepsSwitch,
	pickEffort,
	pickModel,
	queuedModel,
	switchLook,
	waitsForSwitch,
} from "./switching";

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const model = (id: string, label: string): ModelChoice => ({
	id,
	label,
	default: id === "opus",
	efforts: ["low", "high"],
	default_effort: "high",
});

const view = (protocol: number = QUEUED_SWITCH_SINCE) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			devices: [device({ id: "mac", name: "Mac", os: "macos" })],
			links: [link({ id: "local", device: "mac", protocol })],
			workspaces: [workspace({ id: "w1", device: "mac" })],
			accounts: [
				account({
					id: "claude",
					device: "mac",
					models: [model("opus", "Opus 5.6"), model("sonnet", "Sonnet 5.6")],
				}),
				account({ id: "codex", device: "mac", vendor: "codex", plan: "pro" }),
			],
		}),
	});

const busy: Activity = { state: "busy" };

const held = (over: Partial<Agent> = {}): Agent =>
	agent({
		id: "a1",
		control: "held",
		session: "s1",
		account: "claude",
		model: "claude-opus-5-6",
		activity: busy,
		...over,
	});

const queued = (over: Partial<QueuedSwitch> = {}): QueuedSwitch => ({
	model: "sonnet",
	model_label: "Sonnet 5.6",
	stage: { stage: "turn" },
	...over,
});

const source = () => ({
	setModel: vi.fn(async () => DONE),
	setEffort: vi.fn(async () => DONE),
	switchAgent: vi.fn(async () => DONE),
});

describe("picking a model or a level", () => {
	it("queues one while a turn runs or a prompt waits", async () => {
		for (const activity of [busy, { state: "needs_input", attention: "p1" }] as Activity[]) {
			const to = source();
			await pickModel(to, view(), held({ activity }), "sonnet");
			expect(to.switchAgent).toHaveBeenCalledWith("a1", {
				ask: "queue",
				change: { change: "model", model: "sonnet" },
			});
			expect(to.setModel).not.toHaveBeenCalled();
		}
		const to = source();
		await pickModel(to, view(), held(), "gpt", "codex");
		await pickEffort(to, view(), held(), "low");
		expect(to.switchAgent.mock.calls).toEqual([
			["a1", { ask: "queue", change: { change: "model", model: "gpt", account: "codex" } }],
			["a1", { ask: "queue", change: { change: "effort", effort: "low" } }],
		]);
	});

	it("sets it at once between turns, and on a maxd that keeps none", async () => {
		const idle = source();
		await pickModel(idle, view(), held({ activity: { state: "idle" } }), "sonnet");
		await pickEffort(idle, view(), held({ activity: { state: "idle" } }), "low");
		expect(idle.setModel).toHaveBeenCalledWith("a1", "sonnet", undefined);
		expect(idle.setEffort).toHaveBeenCalledWith("a1", "low");

		const old = source();
		await pickModel(old, view(QUEUED_SWITCH_SINCE - 1), held(), "gpt", "codex");
		expect(old.setModel).toHaveBeenCalledWith("a1", "gpt", "codex");
		expect(old.switchAgent).not.toHaveBeenCalled();
	});

	it("adds to a switch that waits, and takes one back with what it runs now", async () => {
		const to = source();
		const waiting = held({ activity: { state: "idle" }, queued_switch: queued() });
		await pickModel(to, view(), waiting, "opus");
		await pickEffort(to, view(), waiting, "high");
		expect(to.switchAgent.mock.calls).toEqual([
			["a1", { ask: "queue", change: { change: "model", model: null } }],
			["a1", { ask: "queue", change: { change: "effort", effort: null } }],
		]);
	});

	it("needs a lead agent MaxHQ holds", () => {
		expect(keepsSwitch(view(), held())).toBe(true);
		expect(keepsSwitch(view(), held({ control: "observed" }))).toBe(false);
		expect(keepsSwitch(view(), held({ parent: "lead" }))).toBe(false);
		expect(keepsSwitch(view(QUEUED_SWITCH_SINCE - 1), held())).toBe(false);
	});
});

describe("the queued switch's words", () => {
	const look = (over: Partial<QueuedSwitch>, more: Partial<Agent> = {}) =>
		switchLook(view(), held({ queued_switch: queued(over), ...more }));

	it("says what it switches to and what it waits for", () => {
		expect(switchLook(view(), held())).toBeNull();
		expect(look({})?.text).toBe("Sonnet 5.6 after this turn");
		expect(look({ effort: "low" })?.text).toBe("Sonnet 5.6 · Low effort after this turn");
		expect(look({ model: null, restart: true })?.text).toBe("CLI restart after this turn");
		expect(look({ model: "gpt", model_label: "GPT-5.6", account: "codex" })?.text).toBe(
			"GPT-5.6 on Codex Pro after this turn"
		);
		expect(look({ model: "", model_label: null, account: "codex" })?.text).toBe(
			"Default model on Codex Pro after this turn"
		);
		expect(look({ stage: { stage: "work" } })?.text).toBe(
			"Sonnet 5.6 once its background work ends"
		);
		expect(look({ stage: { stage: "others" } })?.text).toBe(
			"Sonnet 5.6 once your other Codex agents finish"
		);
		expect(look({ stage: { stage: "applying" } })?.text).toBe("Switching to Sonnet 5.6…");
	});

	it("names the model as it was picked, whatever the list calls it since", () => {
		expect(look({ model: "opus", model_label: "Opus 5.7" })?.text).toBe(
			"Opus 5.7 after this turn"
		);
	});

	it("offers to switch now, and says when that stops the turn", () => {
		const live = look({})?.actions ?? [];
		expect(live.map((action) => action.label)).toEqual(["Switch now", "Don't switch"]);
		expect(live[0]?.detail).toBe("This turn goes on, with Sonnet 5.6 from its next step.");

		const stops = look({ stops_turn: true })?.actions ?? [];
		expect(stops.map((action) => action.ask)).toEqual([
			{ ask: "now", go_on: true },
			{ ask: "now", go_on: false },
			{ ask: "cancel" },
		]);
		expect(stops[1]?.detail).toBe("Stops this turn. Messages you queued are sent next.");

		const restart = look({ model: null, restart: true, stops_turn: true })?.actions ?? [];
		expect(restart[0]?.label).toBe("Restart now, then continue");
	});

	it("says what a new CLI would end once the turn is over", () => {
		const left = look(
			{ stage: { stage: "work" }, stops_turn: true },
			{ activity: { state: "idle" } }
		);
		expect(left?.actions.map((action) => action.detail)[0]).toBe(
			"Ends what the agent left running."
		);
		expect(left?.actions).toHaveLength(2);
		// Nothing hurries one that waits for other agents.
		const others = look({ stage: { stage: "others" }, stops_turn: true });
		expect(others?.actions.map((action) => action.id)).toEqual(["cancel"]);
	});

	it("says why it failed, and offers another try", () => {
		const failed = { stage: "failed", reason: "no such model" } as const;
		const shown = look({ stage: failed });
		expect(shown?.text).toBe("Couldn't switch to Sonnet 5.6");
		expect(shown?.failure).toBe("No such model.");
		expect(shown?.actions.map((action) => action.label)).toEqual(["Try again", "Don't switch"]);
	});

	it("marks the model in the picker, on its account", () => {
		expect(queuedModel(held())).toBeNull();
		expect(queuedModel(held({ queued_switch: queued() }))).toEqual({
			model: "sonnet",
			account: null,
			tag: "After this turn",
		});
		expect(queuedModel(held({ queued_switch: queued({ model: null, effort: "low" }) }))).toBe(
			null
		);
		const moved = queued({ account: "codex", stage: { stage: "failed", reason: "No" } });
		expect(queuedModel(held({ queued_switch: moved }))).toMatchObject({
			account: "codex",
			tag: "Failed",
		});
	});

	it("tells a message behind the switch from one behind the turn", () => {
		expect(waitsForSwitch({ id: "maxhq-switch-1" })).toBe(true);
		expect(waitsForSwitch({ id: "maxhq-memory-1" })).toBe(false);
		expect(behindSwitchText(held({ queued_switch: queued() }))).toBe(
			"Queued, sends after the switch"
		);
		const failed = queued({ stage: { stage: "failed", reason: "No" } });
		expect(behindSwitchText(held({ queued_switch: failed }))).toBe(
			"Waits until you try the switch again or cancel it"
		);
	});
});
