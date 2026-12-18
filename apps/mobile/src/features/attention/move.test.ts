// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { MoveAsk, Question } from "@maxhq/shared/bindings";
import { OFFER } from "@maxhq/shared/test/make-offer";

import { moveShown } from "./move";
import { promptOfEvent, promptOfItem, promptWithoutCard } from "./prompt";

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

	it("makes something there only with the switch, in the kind you picked", () => {
		const makes: MoveAsk = { ...ask, always: undefined, makes: OFFER };
		const asked = { ...question(makes, ["Approve", "Decline"]), id: "agent-move-makes" };
		const held = moveShown(makes, asked, false);
		expect(held.held).toBe(true);
		expect(held.buttons.map((b) => b.key)).toEqual(["decline"]);
		const [make] = moveShown(makes, asked, true, "checkout").buttons;
		expect(make).toMatchObject({
			label: "Make it and move",
			answer: { answers: [{ values: ["Approve"] }, { values: ["checkout"] }] },
		});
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

	it("leaves Approve off for a mode only another device says the agent runs in", () => {
		const elsewhere: MoveAsk = {
			...ask,
			from: "devbox",
			to: "Mac",
			mode: "auto",
			always: undefined,
			unproven: true,
			comes_home: true,
		};
		const asked = question(elsewhere, ["Approve", "Decline"]);
		const shown = moveShown(elsewhere, asked, false);
		expect(shown.held).toBe(true);
		expect(shown.buttons.map((b) => b.key)).toEqual(["decline"]);
		expect(moveShown(elsewhere, asked, true).buttons).toHaveLength(2);
		const careful: MoveAsk = { ...elsewhere, mode: "ask" };
		expect(moveShown(careful, asked, false).buttons).toHaveLength(2);
	});

	it("shows a question about an agent elsewhere on the agent's screen, and its line in the inbox", () => {
		const elsewhere: MoveAsk = {
			...ask,
			from: "devbox",
			to: "Mac",
			always: undefined,
			unproven: true,
			comes_home: true,
		};
		const event = {
			id: "e1",
			agent: "lead",
			kind: "question" as const,
			summary: 'Move "Site search" from devbox to Mac?',
			options: [],
			accepts_text: false,
			created_at: 5,
			expires_at: null,
			away: {
				home: "mac",
				device: "devbox",
				question: question(elsewhere, ["Approve", "Decline"]),
			},
		};
		const full = promptWithoutCard(event);
		expect(full.title).toBe('"Site search" on devbox wants to move to Mac');
		expect(full.attention).toBe("e1");
		expect(full.questions).toHaveLength(1);
		const line = promptOfEvent(event);
		expect(line.title).toBe(event.summary);
		expect(line.questions).toEqual([]);
		const own = { ...event, away: undefined };
		expect(promptWithoutCard(own)).toEqual(promptOfEvent(own));
	});
});
