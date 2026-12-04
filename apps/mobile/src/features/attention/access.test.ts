// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { AccessAsk, Question } from "@maxhq/shared/bindings";

import { accessShown } from "./access";
import { promptOfItem } from "./prompt";

const lease = (over: Partial<AccessAsk> = {}): AccessAsk => ({
	caller: "Mobile build",
	want: { type: "lease", kind: "ios_simulator" },
	device: "Mac",
	granted: true,
	...over,
});

const question = (access: AccessAsk): Question => ({
	id: "agent-access",
	header: null,
	text: "Mobile build wants a test device.",
	options: [
		{ label: "Allow once", description: null },
		{ label: "Deny", description: null },
	],
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: "Mobile build wants a test device",
		risk: "English risk",
		changes: [],
		rows: [],
		remember: null,
		access,
	},
});

describe("accessShown", () => {
	it("offers Allow once, Time limit, Always and Deny on a phone the device lets do everything", () => {
		const shown = accessShown(lease(), true);
		expect(shown.card.what).toBe("iOS Simulator on Mac");
		expect(shown.card.why).toBe("Its Agent access asks you before each lease.");
		expect(shown.held).toBe(false);
		expect(shown.buttons.map((b) => [b.key, b.label, b.tone])).toEqual([
			["once", "Allow once", "primary"],
			["time", "Time limit", "secondary"],
			["always", "Always", "secondary"],
			["deny", "Deny", "danger"],
		]);
		expect(shown.buttons.map((b) => b.answer)).toEqual([
			{ type: "option", id: "allow_once" },
			// Time limit asks how long first.
			null,
			{ type: "option", id: "always" },
			{ type: "option", id: "deny" },
		]);
		expect(shown.buttons[1]?.description).toBe(
			"iOS Simulator leases on Mac until a time you pick."
		);
	});

	it("leaves Always off without the phone's switch, keeps Time limit, and says why", () => {
		const shown = accessShown(lease(), false);
		expect(shown.held).toBe(true);
		expect(shown.buttons.map((b) => b.key)).toEqual(["once", "time", "deny"]);
		expect(
			shown.buttons.every((b) => b.answer?.type !== "option" || b.answer.id !== "always")
		).toBe(true);
	});

	it("words a start from an agent without a grant", () => {
		const shown = accessShown(
			{
				caller: "Planner",
				want: { type: "start", vendor: "codex", place: "~/code/app" },
				device: "Mac",
				granted: false,
			},
			false
		);
		expect(shown.card.title).toBe("Planner wants to start an agent");
		expect(shown.card.what).toBe("Codex in ~/code/app on Mac");
		expect(shown.buttons.map((b) => b.label)).toEqual(["Allow once", "Time limit", "Deny"]);
	});
});

describe("an access card in the feed", () => {
	it("titles the card in the reader's words", () => {
		const prompt = promptOfItem(
			{
				kind: "question",
				id: "i1",
				attention: "e1",
				questions: [question(lease())],
				answers: null,
				started_at: 0,
			} as never,
			undefined
		);
		expect(prompt.title).toBe("Mobile build wants a test device");
	});
});
