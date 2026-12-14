// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ActionMark, AttentionEvent } from "../bindings";
import { agent, attention, entities, MIN, NOW } from "../test/build";
import { applySnapshot } from "../view/replica";
import { needsYou, needsYouList } from "../view/select";

import {
	cantAnswer,
	checkValue,
	doneAnswer,
	escapeAnswer,
	fallbackAnswer,
	fallbackLeft,
	fallbackShare,
	isAction,
	isPutOff,
	laterChange,
	laterChoices,
	leftText,
	markOf,
	nextReminder,
	openActions,
	pulses,
	toDoText,
	waitedText,
	waitsOnAction,
} from "./actions";

/** An action `id` that `agent` asked `ago` ms before NOW. */
const action = (
	id: string,
	owner: string,
	ago: number,
	mark: Partial<ActionMark["clock"]> = {},
	optional = false
): AttentionEvent =>
	attention({
		id,
		agent: owner,
		kind: "action",
		summary: `Plug in ${id}`,
		options: [],
		created_at: NOW - ago,
		action: {
			ask: {
				title: `Plug in ${id}`,
				why: "To test",
				need: optional ? "optional" : "required",
				fallback: optional ? "use the emulator" : null,
				device: "dev-mac",
				device_name: "Mac",
			},
			clock: { alerted_at: NOW - ago, ...mark },
			item: `maxhq-action-${id}`,
		},
	});

describe("actions", () => {
	const view = applySnapshot({
		seq: 1,
		entities: entities({
			agents: [
				agent({ id: "asks", activity: { state: "needs_input", attention: "q1" } }),
				agent({ id: "waits", activity: { state: "needs_input", attention: "a1" } }),
				agent({ id: "works", activity: { state: "busy" } }),
				agent({ id: "later", activity: { state: "idle" } }),
			],
			attention: [
				attention({ id: "q1", agent: "asks", kind: "question", created_at: NOW - MIN }),
				action("a1", "waits", 20 * MIN),
				action("a2", "waits", 10 * MIN),
				action("a3", "works", 30 * MIN, { fallback_at: NOW + 15 * MIN }, true),
				action("a4", "later", 40 * MIN, { later_until: NOW + 60 * MIN }),
			],
		}),
	});

	it("lists questions first, then actions by agent, oldest first, and folds the ones put off", () => {
		const list = needsYouList(view, NOW);
		expect(list.now.map((row) => [row.agent.id, row.kind, row.ask])).toEqual([
			["asks", "question", "Question"],
			["works", "action", "To do"],
			["waits", "action", "2 to do"],
		]);
		expect(list.now[2]?.actions.map((event) => event.id)).toEqual(["a1", "a2"]);
		expect(list.later.map((row) => row.agent.id)).toEqual(["later"]);
		expect(needsYou(view, NOW).map((row) => row.agent.id)).toEqual(["asks", "works", "waits"]);
		// Once its Later ends, it waits with the rest.
		expect(needsYouList(view, NOW + 61 * MIN).later).toEqual([]);
	});

	it("tells actions from questions and an agent that waits on one", () => {
		expect(isAction(view.tables.attention.get("a1"))).toBe(true);
		expect(isAction(view.tables.attention.get("q1"))).toBe(false);
		expect(markOf(view.tables.attention.get("q1"))).toBeNull();
		expect(openActions(view, "waits").map((event) => event.id)).toEqual(["a1", "a2"]);
		const waits = view.tables.agent.get("waits");
		const asks = view.tables.agent.get("asks");
		expect(waits && waitsOnAction(view, waits)).toBe(true);
		expect(asks && waitsOnAction(view, asks)).toBe(false);
		const putOff = view.tables.attention.get("a4");
		expect(putOff && isPutOff(putOff, NOW)).toBe(true);
	});

	it("reads ages, countdowns, pulses and reminders", () => {
		const required = action("r", "waits", 12 * MIN);
		const optional = action("o", "works", 10 * MIN, { fallback_at: NOW + 30 * MIN }, true);
		expect(waitedText(required, NOW)).toBe("12m");
		expect(fallbackLeft(required, NOW)).toBeNull();
		expect(fallbackLeft(optional, NOW)).toBe(30 * MIN);
		expect(leftText(18 * MIN)).toBe("18m left");
		expect(fallbackShare(optional, NOW)).toBeCloseTo(0.25);
		expect(pulses(required, NOW, 30)).toBe(true);
		expect(pulses(required, NOW + 20 * MIN, 30)).toBe(false);
		expect(pulses(optional, NOW, 30)).toBe(false);
		expect(nextReminder(required, [30, 240], NOW)).toBe(NOW + 18 * MIN);
		expect(nextReminder(required, [], NOW)).toBeNull();
		expect(toDoText(1)).toBe("To do");
	});

	it("builds the answers maxd takes", () => {
		expect(doneAnswer(" It's the work phone ")).toEqual({
			type: "action",
			reply: { did: "done", note: "It's the work phone" },
		});
		expect(doneAnswer(null, "10.0.0.7")).toEqual({
			type: "action",
			reply: { did: "done", value: "10.0.0.7" },
		});
		expect(cantAnswer(" No cable ")).toEqual({
			type: "action",
			reply: { did: "cant", reason: "No cable" },
		});
		expect(fallbackAnswer()).toEqual({ type: "action", reply: { did: "fallback" } });
		expect(escapeAnswer(action("r", "w", MIN))).toEqual({ type: "dismiss" });
		expect(escapeAnswer(action("o", "w", MIN, {}, true))).toEqual(fallbackAnswer());
		expect(laterChange(NOW + MIN)).toEqual({ change: "later", until: NOW + MIN });
	});

	it("offers Later's times, then tomorrow morning", () => {
		const choices = laterChoices(NOW, [15, 60, 180], 9);
		expect(choices.map((choice) => choice.label)).toEqual([
			"15 minutes",
			"1 hour",
			"3 hours",
			"Tomorrow at 9:00",
		]);
		expect(choices[0]?.until).toBe(NOW + 15 * MIN);
		const tomorrow = new Date(choices[3]?.until ?? 0);
		expect(tomorrow.getHours()).toBe(9);
		expect(tomorrow.getMinutes()).toBe(0);
	});

	it("checks a typed value by its kind, as maxd does", () => {
		expect(checkValue("ip", " 10.0.0.7 ")).toEqual({ ok: true, value: "10.0.0.7" });
		for (const ip of ["10.0.0.7:8080", "fe80::1", "[fe80::1]:8080", "2001:db8::8a2e:370:7334"])
			expect(checkValue("ip", ip).ok).toBe(true);
		for (const bad of ["printer.local", "10.0.0.256", "1::2::3", "10.0.0.7:99999"])
			expect(checkValue("ip", bad).ok).toBe(false);
		expect(checkValue("url", "https://example.com/x").ok).toBe(true);
		expect(checkValue("url", "ftp://example.com").ok).toBe(false);
		expect(checkValue("path", "/Users/me/key.pem").ok).toBe(true);
		expect(checkValue("path", "C:\\keys\\a.pem").ok).toBe(true);
		expect(checkValue("path", "keys/a.pem").ok).toBe(false);
		expect(checkValue("number", "42.5").ok).toBe(true);
		expect(checkValue("number", "forty").ok).toBe(false);
		expect(checkValue("text", "  ").ok).toBe(false);
		expect(checkValue("secret", "hunter2").ok).toBe(true);
	});
});
