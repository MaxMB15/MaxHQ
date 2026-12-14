// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ActionAsk, AttentionEvent, TimelineItem } from "@maxhq/shared/bindings";

import {
	type ActionItem,
	actionOfEvent,
	actionOfItem,
	checkLine,
	endedLook,
	isActionCall,
	leftOf,
	needLine,
	putOff,
	remindedLine,
	shareOf,
	valueKeys,
	waitingLine,
} from "./action";
import { lighten, toneOf } from "./prompt-tones";

const NOW = 1_800_000_000_000;
const MIN = 60_000;

const ASK: ActionAsk = {
	title: "Plug your iPhone into this Mac",
	why: "The Simulator can't receive pushes.",
	need: "required",
	device: "mac",
	device_name: "Mac",
	check: { check: "usb_device", platform: "ios" },
};

const item = (over: Partial<ActionItem> = {}): ActionItem => ({
	id: "maxhq-action-1",
	agent: "agent-1",
	turn: null,
	parent: null,
	ordinal: 0,
	status: "waiting",
	started_at: NOW - 4 * MIN,
	completed_at: null,
	kind: "action",
	attention: "event-1",
	ask: ASK,
	clock: { alerted_at: NOW - 4 * MIN },
	checking: { state: "watching" },
	end: null,
	...over,
});

const event = (ask: ActionAsk, clock: AttentionEvent["created_at"] = NOW - 4 * MIN) =>
	({
		id: "event-1",
		agent: "agent-1",
		kind: "action",
		summary: ask.title,
		options: [],
		accepts_text: false,
		created_at: clock,
		expires_at: null,
		action: {
			ask,
			clock: { alerted_at: clock, later_until: NOW + 30 * MIN, reminded_at: NOW - MIN },
			item: "maxhq-action-1",
			checking: { state: "watching" },
		},
	}) as AttentionEvent;

describe("an action's card", () => {
	it("takes the open event's clocks over the feed's", () => {
		const data = actionOfItem(item(), event(ASK));
		expect(data.clock.later_until).toBe(NOW + 30 * MIN);
		expect(putOff(data, NOW)).toBe(true);
		expect(remindedLine(data, NOW)).toBe("Reminded you 1m ago");
	});

	it("keeps the feed's card once it ended, with no check", () => {
		const ended = item({ end: { state: "done", at: NOW, saw: "an iPhone 16 Pro on USB" } });
		const data = actionOfItem(ended, event(ASK));
		expect(data.end?.state).toBe("done");
		expect(data.checking).toBeNull();
		expect(putOff(data, NOW)).toBe(false);
	});

	it("draws from the event alone, and not from another kind", () => {
		expect(actionOfEvent(event(ASK))?.ask.title).toBe(ASK.title);
		expect(actionOfEvent({ ...event(ASK), kind: "question", action: null })).toBeNull();
	});

	it("says how long a required action has waited, and when an optional one asked", () => {
		const data = actionOfItem(item());
		expect(waitingLine(data, NOW, "Claude")).toBe("Claude is waiting, 4m");
		expect(waitingLine({ ...data, since: NOW - 10_000 }, NOW, "Claude")).toBe(
			"Claude is waiting"
		);
		const optional = { ...data, ask: { ...ASK, need: "optional" as const } };
		expect(waitingLine(optional, NOW, "Claude")).toBe("Claude asked 4m ago");
	});

	it("counts an optional action down to its fallback", () => {
		const data = actionOfItem(
			item({
				ask: { ...ASK, need: "optional", fallback: "use the emulator" },
				clock: { alerted_at: NOW - 12 * MIN, fallback_at: NOW + 18 * MIN },
				started_at: NOW - 12 * MIN,
			})
		);
		expect(leftOf(data, NOW)).toBe(18 * MIN);
		expect(shareOf(data, NOW)).toBeCloseTo(0.4);
		expect(needLine(data, NOW, "Claude")).toBe("Optional, in 18m Claude will use the emulator");
		const required = actionOfItem(item());
		expect(leftOf(required, NOW)).toBeNull();
		expect(shareOf(required, NOW)).toBeNull();
		expect(needLine(required, NOW, "Claude")).toBe("Required");
	});

	it("says what MaxHQ watches for, or why it can't look", () => {
		const data = actionOfItem(item());
		expect(checkLine(data, () => "Mac")).toBe("MaxHQ is watching for an iPhone on USB");
		expect(
			checkLine(
				{ ...data, checking: { state: "unavailable", why: "Can't reach it" } },
				() => ""
			)
		).toBe("Can't reach it");
		expect(checkLine({ ...data, checking: null }, () => "")).toBeNull();
	});

	it("fits the field to the value's kind", () => {
		expect(valueKeys("ip")).toMatchObject({
			keyboardType: "numbers-and-punctuation",
			mono: true,
		});
		expect(valueKeys("url").keyboardType).toBe("url");
		expect(valueKeys("text")).toMatchObject({ autoCapitalize: "sentences", mono: false });
		expect(valueKeys("secret")).toMatchObject({ secure: true, autoCorrect: false });
	});

	it("says how it ended, never showing a secret", () => {
		expect(
			endedLook(ASK, {
				state: "done",
				at: NOW,
				saw: "an iPhone 16 Pro on USB",
				note: " It's the work phone. ",
			})
		).toMatchObject({
			done: true,
			head: "Done",
			lines: ["MaxHQ saw an iPhone 16 Pro on USB."],
			quote: "It's the work phone.",
		});
		expect(endedLook(ASK, { state: "done", at: NOW, secret: true, value: "x" }).lines).toEqual([
			"Secret sent",
		]);
		expect(endedLook(ASK, { state: "done", at: NOW, value: "192.168.1.40" }).lines).toEqual([
			"Sent: 192.168.1.40",
		]);
		expect(
			endedLook({ ...ASK, fallback: "use the emulator" }, { state: "fell_back", at: NOW })
		).toMatchObject({ done: false, lines: ["Instead: use the emulator"] });
		expect(
			endedLook(ASK, { state: "withdrawn", at: NOW, reason: "the agent stopped" }).lines
		).toEqual(["The agent stopped"]);
		expect(endedLook(ASK, { state: "cant", at: NOW, note: "At the office" }).quote).toBe(
			"At the office"
		);
	});

	it("knows the agent's call that asked, which its card stands for", () => {
		const call = {
			...item(),
			kind: "tool_call",
			server: "maxhq",
			name: "request_action",
			title: null,
			input: null,
			output: null,
		} as unknown as TimelineItem;
		expect(isActionCall(call)).toBe(true);
		expect(isActionCall({ ...call, name: "post_update" } as TimelineItem)).toBe(false);
		expect(isActionCall(item())).toBe(false);
	});
});

describe("prompt tones", () => {
	it("uses the theme's tones for its status colors, and lightens any other", () => {
		expect(toneOf("orange")).toEqual({ accent: "#f27b35", text: "#f8bd94" });
		expect(toneOf("green")).toEqual({ accent: "#3fb37f", text: "#9fd9bc" });
		expect(toneOf("#000000")).toEqual({ accent: "#000000", text: "#808080" });
		expect(lighten("#ffffff", 0.5)).toBe("#ffffff");
	});
});
