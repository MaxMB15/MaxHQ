// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { ActionAsk, ActionEnd } from "../bindings";
import {
	answeredElsewhereText,
	DONE_ANYWAY_MS,
	doneAnywayUntil,
	doneWord,
	endedDetail,
	endedTitle,
	openStripText,
	putOffText,
	reminderText,
	valueInputMode,
	valueKindText,
	waitsStripText,
} from "./card";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 14, 16, 0).getTime();

const ASK: ActionAsk = {
	title: "Plug your iPhone into this Mac",
	why: "The build installs on a real phone.",
	need: "required",
	device: "dev-mac",
	device_name: "Mac",
};

const end = (over: Partial<ActionEnd>): ActionEnd => ({
	state: "done",
	at: NOW - 2 * MIN,
	...over,
});

describe("an action's card", () => {
	it("sends a value and does anything else", () => {
		expect(doneWord(ASK)).toBe("Done");
		expect(doneWord({ ...ASK, value: { label: "Printer IP", kind: "ip" } })).toBe("Send");
	});

	it("names a value that checks out by its kind, and plain text by nothing", () => {
		expect(valueKindText("ip")).toBe("An IP address");
		expect(valueKindText("url")).toBe("A web address");
		expect(valueKindText("path")).toBe("An absolute path");
		expect(valueKindText("number")).toBe("A number");
		expect(valueKindText("text")).toBeNull();
		expect(valueKindText("secret")).toBeNull();
		expect(valueInputMode("number")).toBe("decimal");
		expect(valueInputMode("url")).toBe("url");
		expect(valueInputMode("ip")).toBe("text");
	});

	it("says when it reminded you and when the next one goes, once one went", () => {
		const asked = NOW - 2 * HOUR;
		expect(reminderText(asked, null, [30, 240], NOW)).toBeNull();
		expect(reminderText(asked, NOW - 90 * MIN, [30, 240], NOW)).toBe(
			"Reminded you 1h ago. Next reminder in 2h."
		);
		expect(reminderText(asked, NOW - 90 * MIN, [30], NOW)).toBe("Reminded you 1h ago.");
	});

	it("says until when it's put off", () => {
		expect(putOffText(NOW + HOUR, NOW)).toBe("Put off until 17:00");
	});

	it("takes Done anyway for a day after it went with the fallback, and not after anything else", () => {
		expect(doneAnywayUntil(end({ state: "fell_back" }))).toBe(NOW - 2 * MIN + DONE_ANYWAY_MS);
		expect(doneAnywayUntil(end({ state: "expired" }))).toBeNull();
		expect(doneAnywayUntil(null)).toBeNull();
	});

	it("folds to one line with how it ended and what came with it", () => {
		expect(endedTitle("done", ASK.title)).toBe("Done: Plug your iPhone into this Mac");
		expect(endedTitle("cant", ASK.title)).toBe(
			"Couldn't do it: Plug your iPhone into this Mac"
		);
		expect(endedTitle("fell_back", ASK.title)).toBe(
			"Went with the fallback: Plug your iPhone into this Mac"
		);
		expect(endedDetail(end({ saw: "an iPhone 16 Pro on USB" }))).toBe(
			"MaxHQ saw an iPhone 16 Pro on USB"
		);
		expect(endedDetail(end({ value: "10.0.0.7", note: "the work printer" }))).toBe(
			"10.0.0.7 · “the work printer”"
		);
		expect(endedDetail(end({ secret: true, value: "never shown" }))).toBe("Secret sent");
		expect(endedDetail(end({ state: "withdrawn", reason: "the agent stopped" }))).toBe(
			"The agent stopped"
		);
		expect(endedDetail(end({}))).toBeNull();
	});

	it("names the device that answered first, when its device said", () => {
		expect(answeredElsewhereText(end({ on: "iPhone" }), NOW)).toBe("Done on iPhone, 2 min ago");
		expect(answeredElsewhereText(end({ state: "cant", on: "studio-mac" }), NOW)).toBe(
			"Answered on studio-mac, 2 min ago"
		);
	});

	it("says when another device answered first", () => {
		expect(answeredElsewhereText(end({}), NOW)).toBe("Done on another device, 2 min ago");
		expect(answeredElsewhereText(end({ state: "cant" }), NOW)).toBe(
			"Answered on another device, 2 min ago"
		);
		expect(answeredElsewhereText(null, NOW)).toBeNull();
	});

	it("words the strip over the composer for an agent that waits, and for one that works on", () => {
		expect(waitsStripText("Claude")).toBe(
			"Claude waits on your action. A message goes in now, and the action stays open."
		);
		expect(openStripText(1)).toBe("An action waits on you.");
		expect(openStripText(2)).toBe("2 actions wait on you.");
	});
});
