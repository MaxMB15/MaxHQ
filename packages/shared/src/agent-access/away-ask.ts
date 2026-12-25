// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A question the device that runs MaxHQ asks about an agent on another
// device, as when that agent asks to move. That device can't put a card in
// the agent's timeline, so the event holds the question, and the agent's
// view shows it as the card it would be there. The answer goes to the
// device that asks, never to the agent's own.

import type { Agent, AttentionEvent, TimelineItem } from "../bindings";
import type { ViewState } from "../view/replica";

/** A question as an agent's timeline holds it. */
export type QuestionItem = Extract<TimelineItem, { kind: "question" }>;

/** The card for the question `event` holds, or null when it holds none. */
export const awayItem = (event: AttentionEvent): QuestionItem | null =>
	event.away
		? {
				id: `maxhq-away-${event.id}`,
				agent: event.agent,
				turn: null,
				parent: null,
				ordinal: 0,
				status: "waiting",
				started_at: event.created_at,
				completed_at: null,
				kind: "question",
				attention: event.id,
				questions: [event.away.question],
				answers: null,
			}
		: null;

/** The open question another device asks about `agent`, the oldest first. */
export const awayAskOf = (view: ViewState, agent: string): AttentionEvent | null =>
	[...view.tables.attention.values()]
		.filter((event) => event.agent === agent && event.away)
		.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id))[0] ?? null;

/** Whether something in the agent's own pane waits for you: its request, or this computer's about it. */
export const waitsInPane = (view: ViewState, agent: Agent): boolean =>
	agent.activity.state === "needs_input" || awayAskOf(view, agent.id) !== null;
