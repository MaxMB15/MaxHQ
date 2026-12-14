// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { ACTION_BUTTONS, TIME } from "../actions/actions";
import type { ActionChange, AttentionAnswer, AttentionId } from "../bindings";
import type { ActionResult } from "../data/source";
import {
	actionStep,
	answerActionButton,
	type ActionCalls,
	isActionButton,
	remindLabel,
} from "./action-buttons";
import { type PushAction, type PushTarget, pushTarget, targetPayload } from "./push";

const AGENT = "00000000-0000-4000-8000-000000000001";
const ATTENTION = "00000000-0000-4000-8000-000000000003";
const NOW = 1_700_000_000_000;
const IP: PushAction = {
	need: "required",
	fallback: null,
	value: { label: "Printer IP address", kind: "ip", placeholder: "192.168.1.40" },
};
const DONE: ActionResult = { status: "ok", data: { status: "done" } };
const noWait = async () => undefined;

/** Calls that answer with `results` in turn and keep what they were sent. */
const calls = (...results: ActionResult[]) => {
	const sent: [string, AttentionId, AttentionAnswer | ActionChange][] = [];
	const next = () => results.shift() ?? DONE;
	const made: ActionCalls = {
		answer: async (attention, answer) => {
			sent.push(["answer", attention, answer]);
			return next();
		},
		actionLater: async (attention, change) => {
			sent.push(["later", attention, change]);
			return next();
		},
	};
	return { made, sent };
};

const target = (action?: PushAction): PushTarget => ({
	agent: AGENT,
	attention: ATTENTION,
	options: [],
	...(action ? { action } : {}),
});

describe("an action's push buttons", () => {
	it("answers in place for every button but Open", () => {
		for (const id of ["done", "send", "cant", "fallback", "remind"] as const)
			expect(isActionButton(ACTION_BUTTONS[id])).toBe(true);
		expect(isActionButton(ACTION_BUTTONS.open)).toBe(false);
		expect(isActionButton("deny")).toBe(false);
	});

	it("says Done, the fallback, and puts it off an hour", () => {
		expect(actionStep(ACTION_BUTTONS.done, null, undefined, NOW)).toEqual({
			kind: "answer",
			answer: { type: "action", reply: { did: "done" } },
		});
		expect(actionStep(ACTION_BUTTONS.fallback, null, undefined, NOW)).toEqual({
			kind: "answer",
			answer: { type: "action", reply: { did: "fallback" } },
		});
		expect(actionStep(ACTION_BUTTONS.remind, null, undefined, NOW)).toEqual({
			kind: "change",
			change: { change: "later", until: NOW + 60 * TIME.MINUTE },
		});
		expect(remindLabel()).toBe("Remind me in 1 hour");
	});

	it("checks a typed value by the kind the push names, and sends it trimmed", () => {
		expect(actionStep(ACTION_BUTTONS.send, " 10.0.0.7 ", IP, NOW)).toEqual({
			kind: "answer",
			answer: { type: "action", reply: { did: "done", value: "10.0.0.7" } },
		});
		const wrong = actionStep(ACTION_BUTTONS.send, "the printer", IP, NOW);
		expect(wrong).toMatchObject({ kind: "wrong" });
		// Without the sealed part, the device checks the kind.
		expect(actionStep(ACTION_BUTTONS.send, "the printer", undefined, NOW)).toMatchObject({
			kind: "answer",
		});
		expect(actionStep(ACTION_BUTTONS.send, "  ", undefined, NOW)).toEqual({
			kind: "wrong",
			reason: "Type a value.",
		});
	});

	it("never sends a secret from a notification", () => {
		const secret: PushAction = {
			need: "required",
			fallback: null,
			value: { label: "Token", kind: "secret", placeholder: null },
		};
		expect(actionStep(ACTION_BUTTONS.send, "hunter2", secret, NOW)).toEqual({
			kind: "wrong",
			reason: "Open MaxHQ to answer",
		});
	});

	it("asks for a reason before Can't do it goes", () => {
		expect(actionStep(ACTION_BUTTONS.cant, " Not home ", undefined, NOW)).toEqual({
			kind: "answer",
			answer: { type: "action", reply: { did: "cant", reason: "Not home" } },
		});
		expect(actionStep(ACTION_BUTTONS.cant, "", undefined, NOW)).toEqual({
			kind: "wrong",
			reason: "Say why you can't, so the agent can find another way.",
		});
		expect(actionStep(ACTION_BUTTONS.open, "x", undefined, NOW)).toBeNull();
		expect(actionStep("deny", "x", undefined, NOW)).toBeNull();
	});

	it("sends an answer or a change, waiting while the device isn't there", async () => {
		const missing: ActionResult = {
			status: "error",
			error: { kind: "not_connected", device: "devbox" },
		};
		const { made, sent } = calls(missing, DONE);
		expect(
			await answerActionButton(ACTION_BUTTONS.done, null, target(), made, NOW, 5000, noWait)
		).toEqual({ outcome: "sent" });
		expect(sent).toEqual([
			["answer", ATTENTION, { type: "action", reply: { did: "done" } }],
			["answer", ATTENTION, { type: "action", reply: { did: "done" } }],
		]);
		const later = calls();
		await answerActionButton(ACTION_BUTTONS.remind, null, target(), later.made, NOW, 0, noWait);
		expect(later.sent).toEqual([
			["later", ATTENTION, { change: "later", until: NOW + 60 * TIME.MINUTE }],
		]);
	});

	it("keeps a value that fails its check on the phone", async () => {
		const { made, sent } = calls();
		const outcome = await answerActionButton(
			ACTION_BUTTONS.send,
			"nope",
			target(IP),
			made,
			NOW,
			0,
			noWait
		);
		expect(outcome).toMatchObject({ outcome: "refused" });
		expect(sent).toEqual([]);
	});

	it("says why the device turned it down, but not that another answer came first", async () => {
		const refused = (reason: string): ActionResult => ({
			status: "ok",
			data: { status: "refused", reason },
		});
		const turned = calls(refused("this action is closed"));
		expect(
			await answerActionButton(
				ACTION_BUTTONS.done,
				null,
				target(),
				turned.made,
				NOW,
				0,
				noWait
			)
		).toEqual({ outcome: "refused", reason: "This action is closed." });
		const late = calls(refused("Someone else answered first"));
		expect(
			await answerActionButton(ACTION_BUTTONS.done, null, target(), late.made, NOW, 0, noWait)
		).toEqual({ outcome: "sent" });
		const none = { ...target(), attention: null };
		expect(
			await answerActionButton(ACTION_BUTTONS.done, null, none, turned.made, NOW, 0, noWait)
		).toEqual({ outcome: "unreached" });
	});
});

describe("an action push's target", () => {
	it("reads the sealed action, and keeps it through the note that stands in", () => {
		const read = pushTarget({
			aps: { "thread-id": AGENT },
			e: ATTENTION,
			m: { agent: AGENT, attention: ATTENTION, action: IP },
		});
		expect(read).toEqual(target(IP));
		expect(pushTarget(targetPayload(read!))).toEqual(target(IP));
	});

	it("drops an action part that doesn't read, and a value of a kind it doesn't know", () => {
		const opened = (action: unknown) =>
			pushTarget({ aps: { "thread-id": AGENT }, m: { agent: AGENT, action } })?.action;
		expect(opened({ need: "maybe" })).toBeUndefined();
		expect(opened("required")).toBeUndefined();
		expect(opened({ need: "optional", fallback: "use the emulator" })).toEqual({
			need: "optional",
			fallback: "use the emulator",
			value: null,
		});
		expect(opened({ need: "required", value: { label: "Thing", kind: "date" } })).toEqual({
			need: "required",
			fallback: null,
			value: null,
		});
	});
});
