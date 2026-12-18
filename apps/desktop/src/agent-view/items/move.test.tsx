// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
	MoveAsk,
	AttentionAnswer,
	AttentionId,
	ItemBody,
	ItemStatus,
	Question,
} from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { MOVE_QUESTION } from "@maxhq/shared/agent-access/move-card";
import { MAKES_QUESTION } from "@maxhq/shared/agent-access/move-place";
import { RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { OFFER } from "@maxhq/shared/test/make-offer";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { QuestionCard } from "./question";
import type { ItemOf } from "./types";

afterEach(() => {
	cleanup();
	clearKept();
});

const ALWAYS = "Always allow this agent to move to devbox";

const GB = 1024 ** 3;

const ask: MoveAsk = {
	agent: "Site search",
	itself: true,
	from: "Mac",
	to: "devbox",
	vendor: "claude",
	account: "Work",
	model: "Opus",
	place: "/work/app",
	mode: "auto",
	follow: 0,
	unsaved: true,
	room: {
		mem_available: GB,
		mem_total: 16 * GB,
		cpu_percent: 15,
		cpu_count: 8,
		disk_free: 120 * GB,
		os: "linux",
		arch: "x86_64",
		cli: true,
		signed_in: true,
		project: true,
		short: ["memory"],
		limits: { memory_gb: 2, disk_gb: 5, cpu_percent: 90 },
	},
	always: ALWAYS,
};

/** The question maxd opens, in English, with the move the card words. */
const question: Question = {
	id: MOVE_QUESTION,
	header: "English title from maxd",
	text: "English text from maxd",
	options: ["Approve", ALWAYS, "Decline"].map((label) => ({ label, description: null })),
	multi: false,
	other: false,
	secret: false,
	consent: {
		title: "English title from maxd",
		risk: "English risk from maxd",
		changes: [],
		facts: [],
		rows: [],
		remember: null,
		moving: ask,
	},
};

const show = (q: Question, status: ItemStatus = "waiting") => {
	const answer = vi.fn<
		(attention: AttentionId, answer: AttentionAnswer) => Promise<ActionResult>
	>(async () => ({ status: "ok", data: { status: "done" } }));
	const body: ItemBody = {
		kind: "question",
		attention: "att-move",
		questions: [q],
		answers: null,
	};
	const item = timelineItem(body, {
		id: "item-move",
		status,
		started_at: NOW - 4000,
		completed_at: status === "waiting" ? null : NOW,
	}) as ItemOf<"question">;
	render(
		<FixedNow value={NOW}>
			<RowProvider
				value={{
					agent: "agent-search",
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

describe("the move card", () => {
	it("says what gets made first, and makes the kind you pick", () => {
		const moving = { ...ask, always: undefined, makes: OFFER };
		const answer = show({
			...question,
			id: MAKES_QUESTION,
			options: ["Approve", "Decline"].map((label) => ({ label, description: null })),
			consent: { ...question.consent!, moving },
		});
		const makes = within(screen.getByRole("region", { name: "What MaxHQ makes there first" }));
		expect(makes.getByText(/first makes the container mhq-comet there/)).toBeInTheDocument();
		expect(screen.getByText("images:debian/13, downloaded first")).toBeInTheDocument();
		const checkout = makes.getByRole("radio", { name: "New checkout" });
		expect(checkout).not.toBeChecked();
		fireEvent.click(checkout);
		expect(checkout).toBeChecked();
		expect(makes.getByText(/makes a checkout in \/home\/me\/code\/comet/)).toBeInTheDocument();
		expect(screen.queryByText("images:debian/13, downloaded first")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Make it and move" }));
		expect(answer).toHaveBeenCalledWith("att-move", {
			type: "questions",
			answers: [
				{ id: MAKES_QUESTION, values: ["Approve"] },
				{ id: "agent-move-place", values: ["checkout"] },
			],
		});
	});

	it("says what moves, what's short, what stays, and what each answer does", () => {
		const answer = show(question);
		expect(screen.getByRole("region", { name: "Move request" })).toBeInTheDocument();
		expect(screen.getByText("Site search wants to move to devbox")).toBeInTheDocument();
		expect(
			screen.getByText("devbox has 1 GB of memory free, under the 2 GB it wants left.")
		).toBeInTheDocument();
		expect(screen.getByText(/They stay on Mac\.$/)).toBeInTheDocument();
		expect(screen.getByText("1 GB free of 16 GB")).toBeInTheDocument();
		expect(screen.queryByText("English risk from maxd")).toBeNull();
		expect(screen.getByText(/It never raises its mode/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: ALWAYS }));
		expect(answer).toHaveBeenCalledWith("att-move", {
			type: "questions",
			answers: [{ id: MOVE_QUESTION, values: [ALWAYS] }],
		});
	});

	it("closes under its own title when nobody answered", () => {
		show(question, "canceled");
		expect(screen.getByText("Site search wants to move to devbox")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
	});
});
