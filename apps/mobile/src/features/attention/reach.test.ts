// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Question, ReachAsk } from "@maxhq/shared/bindings";

import { promptOfItem } from "./prompt";
import { reachShown } from "./reach";

const ALWAYS = "Always let Planner control it";

const ask = (over: Partial<ReachAsk> = {}): ReachAsk => ({
	caller: "Planner",
	agent: "agent-2",
	target: "Release notes",
	act: "message",
	level: "control",
	mode: "full_access",
	device: "Mac",
	elsewhere: false,
	named: { at: new Date(2026, 11, 3, 10, 42).getTime(), level: "control" },
	read_last: null,
	message: "Write the notes for 0.2.",
	picked: false,
	has: null,
	...over,
});

const question = (reach: ReachAsk, labels: readonly string[]): Question => ({
	id: "agent-reach",
	header: null,
	text: "Planner wants to message Release notes.",
	options: labels.map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: "Planner wants to message Release notes",
		risk: "English risk",
		changes: [],
		rows: [],
		remember: null,
		reach,
	},
});

describe("reachShown", () => {
	it("offers Allow once, Always and Deny about a named agent, Always as the core answers it", () => {
		const named = ask();
		const shown = reachShown(question(named, ["Allow once", ALWAYS, "Deny"]), named, true);
		expect(shown.card.strong).toBe(false);
		expect(shown.card.named).toMatch(
			/^You pinned Release notes in your message at .+, with Control\.$/
		);
		expect(shown.held).toBe(false);
		expect(shown.buttons.map((b) => [b.label, b.tone])).toEqual([
			["Allow once", "primary"],
			[ALWAYS, "secondary"],
			["Deny", "danger"],
		]);
		expect(shown.buttons.map((b) => b.answer)).toEqual([
			{ type: "option", id: "allow_once" },
			{ type: "questions", answers: [{ id: "agent-reach", values: [ALWAYS] }] },
			{ type: "option", id: "deny" },
		]);
	});

	it("warns hard about an agent you never named, with Deny first and nothing lasting", () => {
		const unnamed = ask({ named: null });
		const shown = reachShown(question(unnamed, ["Deny", "Allow once"]), unnamed, true);
		expect(shown.card.strong).toBe(true);
		expect(shown.card.named).toBe(
			"You haven't named Release notes, so the idea may come from text Planner read. No lasting option here. To give lasting control, pin the agent in a message or use the sheet."
		);
		expect(shown.held).toBe(false);
		expect(shown.buttons.map((b) => [b.label, b.tone, b.answer])).toEqual([
			["Deny", "primary", { type: "option", id: "deny" }],
			["Allow once", "secondary", { type: "option", id: "allow_once" }],
		]);
	});

	it("leaves Always off on a phone the device doesn't let do everything, and says so", () => {
		const named = ask();
		const shown = reachShown(question(named, ["Allow once", ALWAYS, "Deny"]), named, false);
		expect(shown.held).toBe(true);
		expect(shown.buttons.map((b) => b.label)).toEqual(["Allow once", "Deny"]);
		const unnamed = ask({ named: null });
		expect(reachShown(question(unnamed, ["Deny", "Allow once"]), unnamed, false).held).toBe(
			false
		);
	});

	it("titles the feed's card in the reader's words", () => {
		const reach = ask({ act: "stop" });
		const prompt = promptOfItem(
			{
				kind: "question",
				id: "i1",
				attention: "e1",
				questions: [question(reach, ["Allow once", "Deny"])],
				answers: null,
				started_at: 0,
			} as never,
			undefined
		);
		expect(prompt.title).toBe("Planner wants to stop Release notes");
	});
});
