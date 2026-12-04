// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../i18n";
import { formatClock } from "../status/format";

import type { Question, ReachAsk } from "../bindings";

import {
	ALLOW_ONCE,
	DENY,
	modeRisk,
	reachCard,
	reachOf,
	reachSummary,
	REACH_QUESTION,
} from "./reach-card";

const AT = new Date(2026, 11, 3, 10, 42).getTime();

const ask = (over: Partial<ReachAsk> = {}): ReachAsk => ({
	caller: "Planner",
	agent: "agent-2",
	target: "Release notes",
	act: "message",
	level: "control",
	mode: "full_access",
	device: "Mac",
	elsewhere: false,
	named: { at: AT, level: "read" },
	read_last: null,
	message: "Write the notes for 0.2.",
	picked: false,
	has: null,
	...over,
});

const ALWAYS = "Always let Planner control it";

afterEach(() => {
	void i18n.changeLanguage("en");
});

describe("reachCard", () => {
	it("words a named target as the approved card does", () => {
		const card = reachCard(ask(), [ALLOW_ONCE, ALWAYS, DENY]);
		expect(card.title).toBe("Planner wants to message Release notes");
		expect(card.risk).toBe(
			"Planner can reach only the agents it starts. Release notes runs in Full access on Mac, so a message can make it change files and run commands."
		);
		expect(card.named).toBe(
			`You pinned Release notes in your message at ${formatClock(AT)}, with Read.`
		);
		expect(card.strong).toBe(false);
		expect(card.message).toBe("Write the notes for 0.2.");
		expect(card.options.map((o) => [o.answer, o.label, o.lasting])).toEqual([
			[ALLOW_ONCE, "Allow once", false],
			[ALWAYS, "Always let Planner control it", true],
			[DENY, "Deny", false],
		]);
		expect(card.facts.map((f) => `${f.label}: ${f.value}`)).toEqual([
			"Agent: Planner",
			"Target: Release notes",
			"Device: Mac",
			"Mode: Full access",
		]);
	});

	it("warns harder about a target you never named, and keeps Deny first", () => {
		const card = reachCard(
			ask({ named: null, target: "Nightly tidy", read_last: "Reviewer" }),
			[DENY, ALLOW_ONCE]
		);
		expect(card.strong).toBe(true);
		expect(card.named).toBe(
			"You haven't named Nightly tidy. Planner asked after reading Reviewer's output, so the idea may come from text it read. No lasting option here. To give lasting control, pin the agent in a message or use the sheet."
		);
		expect(card.options.map((o) => o.answer)).toEqual([DENY, ALLOW_ONCE]);
		expect(card.options.some((o) => o.lasting)).toBe(false);
	});

	it("says what a grant that reads but can't control already allows", () => {
		const card = reachCard(ask({ has: "read", picked: true }), [ALLOW_ONCE, ALWAYS, DENY]);
		expect(card.risk.startsWith("Planner may read Release notes but not control it.")).toBe(
			true
		);
	});

	it("words each act", () => {
		expect(reachCard(ask({ act: "stop" }), []).risk).toContain(
			"Stopping Release notes ends its work and the agents it started."
		);
		expect(reachCard(ask({ act: "read", level: "read" }), []).title).toBe(
			"Planner wants to read Release notes"
		);
		expect(reachCard(ask({ act: "move", mode: null }), []).facts).toHaveLength(3);
	});

	it("words the card in the reader's language", async () => {
		await i18n.changeLanguage("nl");
		const card = reachCard(ask(), [ALLOW_ONCE, ALWAYS, DENY]);
		expect(card.title).not.toBe("Planner wants to message Release notes");
		expect(card.title).toContain("Planner");
		expect(card.options.map((o) => o.answer)).toEqual([ALLOW_ONCE, ALWAYS, DENY]);
		expect(card.options[0]?.label).not.toBe("Allow once");
	});
});

describe("reachCard with a time limit", () => {
	it("offers Time limit after Allow once when maxd takes one, answered by the dialog", () => {
		const card = reachCard(ask({ timed: true }), [ALLOW_ONCE, ALWAYS, DENY]);
		expect(card.options.map((o) => [o.kind, o.answer, o.label])).toEqual([
			["once", ALLOW_ONCE, "Allow once"],
			["time", null, "Time limit"],
			["always", ALWAYS, ALWAYS],
			["deny", DENY, "Deny"],
		]);
		expect(card.options[1]?.description).toBe(
			"Lets it message and control Release notes until a time you pick."
		);
	});

	it("leaves it out on a card without Always, and from a maxd that doesn't take one", () => {
		expect(
			reachCard(ask({ timed: true, named: null }), [DENY, ALLOW_ONCE]).options.map(
				(o) => o.kind
			)
		).toEqual(["deny", "once"]);
		expect(reachCard(ask(), [ALLOW_ONCE, ALWAYS, DENY]).options.map((o) => o.kind)).toEqual([
			"once",
			"always",
			"deny",
		]);
	});

	it("says what Always gives an agent without a grant", () => {
		const card = reachCard(ask({ granted: false, timed: true, level: "read", act: "read" }), [
			ALLOW_ONCE,
			ALWAYS,
			DENY,
		]);
		expect(card.risk.startsWith("Planner has no Agent access, so it asks you each time.")).toBe(
			true
		);
		expect(card.options.find((o) => o.kind === "always")?.description).toBe(
			"Gives it Agent access that reads only Release notes. Change it there."
		);
		expect(card.options.find((o) => o.kind === "time")?.description).toBe(
			"Lets it read Release notes until a time you pick."
		);
	});
});

describe("reachSummary", () => {
	it("gives the notification's line", () => {
		expect(reachSummary(ask())).toBe(
			"Planner wants to message Release notes. Release notes runs in Full access, so a message can make it change files. Hold to answer."
		);
	});
});

describe("reachOf", () => {
	it("finds the reach facts on a reach card only", () => {
		const question = (id: string): Question => ({
			id,
			header: null,
			text: "",
			options: [],
			multi: false,
			other: false,
			secret: false,
			consent: {
				title: "",
				risk: "",
				changes: [],
				facts: [],
				rows: [],
				remember: null,
				reach: ask(),
			},
		});
		expect(reachOf(question(REACH_QUESTION))?.target).toBe("Release notes");
		expect(reachOf(question("container-reach"))).toBeNull();
	});
});

describe("modeRisk", () => {
	it("says what a message can make the target do in its mode, or in any mode", () => {
		expect(modeRisk("release notes", "Mac", "plan")).toBe(
			"Release notes runs in Plan only on Mac, so a message can make it read your files and plan changes."
		);
		expect(modeRisk("release notes", "Mac", null)).toBe(
			"Release notes runs on Mac, so a message can make it change files and run commands."
		);
	});
});
