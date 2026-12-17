// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { MoveAsk, Question } from "@maxhq/shared/bindings";

import { moveShown } from "./move";
import { promptOfItem } from "./prompt";

const ALWAYS = "Always allow this agent to move to devbox";

const ask: MoveAsk = {
	agent: "Site search",
	itself: true,
	from: "Mac",
	to: "devbox",
	vendor: "claude",
	account: "Work",
	model: "Opus",
	place: "/work/app",
	mode: "ask",
	follow: 0,
	always: ALWAYS,
};

const question = (move: MoveAsk, labels: readonly string[]): Question => ({
	id: "agent-move",
	header: null,
	text: "English text",
	options: labels.map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: "English title",
		risk: "English risk",
		changes: [],
		rows: [],
		remember: null,
		moving: move,
	},
});

describe("moveShown", () => {
	const own = question(ask, ["Approve", ALWAYS, "Decline"]);

	it("offers every answer on a phone the device lets do everything", () => {
		const shown = moveShown(ask, own, true);
		expect(shown.held).toBe(false);
		expect(shown.buttons.map((b) => [b.key, b.tone])).toEqual([
			["approve", "primary"],
			["always", "secondary"],
			["decline", "danger"],
		]);
	});

	it("leaves Always allow off, and says so, without the phone's switch", () => {
		const shown = moveShown(ask, own, false);
		expect(shown.held).toBe(true);
		expect(shown.buttons.map((b) => b.key)).toEqual(["approve", "decline"]);
	});

	it("leaves off a mode that acts without asking, without the switch", () => {
		const other: MoveAsk = {
			...ask,
			itself: false,
			higher: "full_access",
			always: undefined,
		};
		const asked = question(other, ["Approve", "Approve in Full access", "Decline"]);
		expect(moveShown(other, asked, false).buttons.map((b) => b.key)).toEqual([
			"approve",
			"decline",
		]);
		expect(moveShown(other, asked, true).buttons).toHaveLength(3);
	});

	it("words the card's title in the reader's language", () => {
		const prompt = promptOfItem(
			{
				kind: "question",
				id: "i1",
				attention: "e1",
				questions: [own],
				answers: null,
				started_at: 0,
			} as never,
			undefined
		);
		expect(prompt.title).toBe("Site search wants to move to devbox");
	});
});
