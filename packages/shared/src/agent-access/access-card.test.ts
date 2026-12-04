// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it } from "vitest";

import { i18n } from "../i18n";

import type { AccessAsk, Question } from "../bindings";

import { ACCESS_QUESTION, accessCard, accessLine, accessOf, phoneOptions } from "./access-card";

const lease = (over: Partial<AccessAsk> = {}): AccessAsk => ({
	caller: "Mobile build",
	want: { type: "lease", kind: "ios_simulator" },
	device: "Mac",
	granted: true,
	...over,
});

const start = (over: Partial<AccessAsk> = {}): AccessAsk => ({
	caller: "Planner",
	want: { type: "start", vendor: "codex", place: "~/code/app" },
	device: "Mac",
	granted: false,
	...over,
});

afterEach(() => {
	void i18n.changeLanguage("en");
});

describe("accessCard", () => {
	it("words a lease under a grant that asks each time", () => {
		const card = accessCard(lease());
		expect(card.title).toBe("Mobile build wants a test device");
		expect(card.what).toBe("iOS Simulator on Mac");
		expect(card.risk).toBe(
			"Mobile build would lease the iOS Simulator on Mac. It runs what the agent sends it: apps it installs and commands it runs."
		);
		expect(card.why).toBe("Its Agent access asks you before each lease.");
		expect(card.facts.map((f) => `${f.label}: ${f.value}`)).toEqual([
			"Agent: Mobile build",
			"Test device: iOS Simulator",
			"Device: Mac",
		]);
		expect(card.options.map((o) => [o.kind, o.label, o.allows, o.lasting])).toEqual([
			["once", "Allow once", true, false],
			["time", "Time limit", true, false],
			["always", "Always", true, true],
			["deny", "Deny", false, false],
		]);
		expect(card.options.map((o) => o.answer)).toEqual([
			{ type: "option", id: "allow_once" },
			null,
			{ type: "option", id: "always" },
			{ type: "option", id: "deny" },
		]);
		expect(card.options[2]?.description).toBe(
			"Saved in its Agent access, under Test devices. Change it there."
		);
	});

	it("says why a lease outside the allowed kinds asks", () => {
		expect(accessCard(lease({ outside: true })).why).toBe(
			"Its Agent access doesn't list the iOS Simulator."
		);
	});

	it("words a start from an agent without a grant", () => {
		const card = accessCard(start());
		expect(card.title).toBe("Planner wants to start an agent");
		expect(card.what).toBe("Codex in ~/code/app on Mac");
		expect(card.why).toBe("Planner has no Agent access, so it asks you each time.");
		expect(card.risk).toBe(
			"A new Codex agent would work on its own with your account and use its usage. Planner can control it and the agents it starts."
		);
		expect(card.facts.map((f) => f.label)).toEqual(["Agent", "Vendor", "Place", "Device"]);
		expect(card.options.find((o) => o.kind === "always")?.description).toBe(
			"Gives it Agent access that starts only Codex in ~/code/app on Mac. Change it there."
		);
	});

	it("words a start past a grant's rules, and one with starts off", () => {
		const outside = accessCard(
			start({
				granted: true,
				outside: true,
				want: { type: "start", vendor: "claude", place: null },
			})
		);
		expect(outside.what).toBe("Claude on Mac");
		expect(outside.why).toBe("Its Agent access lets it start agents, but not this one.");
		expect(outside.options.find((o) => o.kind === "always")?.description).toBe(
			"Adds Claude on Mac to its start rules."
		);
		const off = accessCard(start({ granted: true }));
		expect(off.why).toBe("Its Agent access doesn't let it start agents.");
		expect(off.options.find((o) => o.kind === "always")?.description).toBe(
			"Turns on Start agents in its Agent access, for Codex in ~/code/app on Mac."
		);
	});

	it("gives a line for a notification or a list", () => {
		expect(accessLine(lease())).toBe("Mobile build wants a test device: iOS Simulator on Mac");
	});

	it("words the card in the reader's language", async () => {
		await i18n.changeLanguage("nl");
		const card = accessCard(lease());
		expect(card.title).not.toBe("Mobile build wants a test device");
		expect(card.title).toContain("Mobile build");
		expect(card.options[0]?.label).not.toBe("Allow once");
	});
});

describe("phoneOptions", () => {
	it("leaves out Always while the phone may not change access", () => {
		const options = accessCard(lease()).options;
		expect(phoneOptions(options, false).map((o) => o.kind)).toEqual(["once", "time", "deny"]);
		expect(phoneOptions(options, true).map((o) => o.kind)).toEqual([
			"once",
			"time",
			"always",
			"deny",
		]);
	});
});

describe("accessOf", () => {
	it("finds the access facts on an access card only", () => {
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
				access: lease(),
			},
		});
		expect(accessOf(question(ACCESS_QUESTION))?.caller).toBe("Mobile build");
		expect(accessOf(question("agent-reach"))).toBeNull();
	});
});
