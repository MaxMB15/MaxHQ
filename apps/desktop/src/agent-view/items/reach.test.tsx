// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
	AttentionAnswer,
	AttentionId,
	ItemBody,
	Question,
	ReachAsk,
} from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { ALLOW_ONCE, DENY, REACH_QUESTION } from "@maxhq/shared/agent-access/reach-card";
import { RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { formatClock } from "@maxhq/shared/status/format";
import { NOW } from "@maxhq/shared/test/build";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { QuestionCard } from "./question";
import type { ItemOf } from "./types";

afterEach(() => {
	cleanup();
	clearKept();
});

const AT = NOW - 6 * 60_000;
const ALWAYS = "Always let Planner control it";

const ask = (over: Partial<ReachAsk> = {}): ReachAsk => ({
	caller: "Planner",
	agent: "agent-notes",
	target: "Release notes",
	act: "message",
	level: "control",
	mode: "full_access",
	device: "this Mac",
	elsewhere: false,
	named: { at: AT, level: "read" },
	read_last: null,
	message: "Write the notes for 0.2.",
	picked: false,
	has: null,
	...over,
});

/** The question maxd opens, in English, with the facts the card words. */
const question = (reach: ReachAsk, offered: readonly string[]): Question => ({
	id: REACH_QUESTION,
	header: "Agent access",
	text: `${reach.caller} asks to message ${reach.target}.`,
	options: offered.map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: `${reach.caller} wants to message ${reach.target}`,
		risk: "English risk from maxd",
		changes: [],
		facts: [],
		rows: [],
		remember: null,
		reach,
	},
});

const show = (q: Question) => {
	const answer = vi.fn<
		(attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>
	>(async () => ({ status: "ok", data: { status: "done" } }));
	const body: ItemBody = {
		kind: "question",
		attention: "att-access",
		questions: [q],
		answers: null,
	};
	const item = timelineItem(body, {
		id: "item-access",
		status: "waiting",
		started_at: NOW - 4000,
		completed_at: null,
	}) as ItemOf<"question">;
	render(
		<FixedNow value={NOW}>
			<RowProvider
				value={{
					agent: "agent-planner",
					vendor: "claude",
					timeline: createTimelineStore(),
					readOnly: false,
					remote: false,
					answer,
					subAgentsShown: false,
					toggleSubAgents: () => {},
				}}
			>
				<QuestionCard item={item} />
			</RowProvider>
		</FixedNow>
	);
	return answer;
};

const sent = (label: string) => ({
	type: "questions",
	answers: [{ id: REACH_QUESTION, values: [label] }],
});

// Each button's words, less the number that picks it.
const buttons = () =>
	screen.getAllByRole("button").map((button) => button.textContent?.replace(/^\d/, ""));

describe("the reach card", () => {
	it("offers Allow once, Always and Deny for an agent you named", () => {
		const answer = show(question(ask(), [ALLOW_ONCE, ALWAYS, DENY]));
		expect(screen.getByRole("region", { name: "Access request" })).toBeInTheDocument();
		expect(screen.getByText("Planner wants to message Release notes")).toBeInTheDocument();
		expect(
			screen.getByText(
				"Planner can reach only the agents it starts. Release notes runs in Full access on this Mac, so a message can make it change files and run commands."
			)
		).toBeInTheDocument();
		expect(screen.getByText("Write the notes for 0.2.").tagName).toBe("BLOCKQUOTE");
		expect(
			screen.getByText(
				`You pinned Release notes in your message at ${formatClock(AT)}, with Read.`
			)
		).toBeInTheDocument();
		expect(screen.queryByText("English risk from maxd")).toBeNull();
		expect(buttons()).toEqual(["Allow once", "Always let Planner control it", "Deny"]);
		expect(
			screen.getByRole("button", { name: "Always let Planner control it" })
		).toHaveAttribute("title", "Adds it to what this agent may control, for good.");

		fireEvent.click(screen.getByRole("button", { name: "Always let Planner control it" }));
		expect(answer).toHaveBeenCalledWith("att-access", sent(ALWAYS));
	});

	it("warns harder about an agent you never named, with Deny first and nothing lasting", () => {
		const answer = show(
			question(ask({ named: null, read_last: "Reviewer", act: "message" }), [
				DENY,
				ALLOW_ONCE,
			])
		);
		expect(
			screen.getByText(
				"You haven't named Release notes. Planner asked after reading Reviewer's output, so the idea may come from text it read. No lasting option here. To give lasting control, pin the agent in a message or use the sheet."
			)
		).toBeInTheDocument();
		expect(buttons()).toEqual(["Deny", "Allow once"]);
		expect(screen.queryByRole("button", { name: /^Always/ })).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(answer).toHaveBeenCalledWith("att-access", sent(DENY));
	});

	it("answers Allow once with maxd's own label", () => {
		const answer = show(question(ask(), [ALLOW_ONCE, ALWAYS, DENY]));
		fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
		expect(answer).toHaveBeenCalledWith("att-access", sent(ALLOW_ONCE));
	});

	it("asks how long for Time limit, and answers with the minutes", async () => {
		const answer = show(question(ask({ timed: true }), [ALLOW_ONCE, ALWAYS, DENY]));
		expect(buttons()).toEqual(["Allow once", "Time limit", ALWAYS, "Deny"]);
		fireEvent.click(screen.getByRole("button", { name: "Time limit" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Time limit" }));
		expect(answer).not.toHaveBeenCalled();
		fireEvent.click(dialog.getByRole("button", { name: "4 h" }));
		fireEvent.click(dialog.getByRole("button", { name: "Allow for 4 h" }));
		expect(answer).toHaveBeenCalledWith("att-access", { type: "option", id: "allow_for:240" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
});
