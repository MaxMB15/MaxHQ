// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { AttentionEvent } from "../bindings";
import type { Entity } from "../fleet/wire";
import { applySnapshot } from "../view/replica";

import { awayAskOf, awayItem } from "./away-ask";

const event = (id: string, agent: string, at: number, away = true): AttentionEvent => ({
	id,
	agent,
	kind: "question",
	summary: 'Move "Fix login" from devbox to Mac?',
	options: [],
	accepts_text: false,
	created_at: at,
	expires_at: null,
	...(away
		? {
				away: {
					home: "mac",
					device: "devbox",
					question: {
						id: "agent-move",
						header: null,
						text: "",
						options: [{ label: "Approve", description: null }],
						multi: false,
						other: false,
						secret: false,
					},
				},
			}
		: {}),
});

describe("a question about an agent on another device", () => {
	it("reads as the card it would be in the agent's timeline", () => {
		const item = awayItem(event("e1", "lead", 5));
		expect(item).toMatchObject({
			kind: "question",
			agent: "lead",
			attention: "e1",
			status: "waiting",
			started_at: 5,
			answers: null,
		});
		expect(item?.questions.map((question) => question.id)).toEqual(["agent-move"]);
		expect(awayItem(event("e1", "lead", 5, false))).toBeNull();
	});

	it("is the oldest one open about that agent, and no prompt of its own", () => {
		const entities = [
			event("own", "lead", 1, false),
			event("new", "lead", 9),
			event("old", "lead", 3),
			event("other", "notes", 2),
		].map((each) => ({ entity: "attention", ...each }) as Entity);
		const view = applySnapshot({ seq: 1, entities });
		expect(awayAskOf(view, "lead")?.id).toBe("old");
		expect(awayAskOf(view, "nobody")).toBeNull();
	});
});
