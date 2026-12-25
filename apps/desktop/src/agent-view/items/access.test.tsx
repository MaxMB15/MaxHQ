// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
	AccessAsk,
	AttentionAnswer,
	AttentionId,
	ItemBody,
	ItemStatus,
	Question,
} from "@maxhq/shared/bindings";
import type { ActionResult } from "@maxhq/shared/data/source";
import { ACCESS_QUESTION } from "@maxhq/shared/agent-access/access-card";
import { RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { QuestionCard } from "./question";
import type { ItemOf } from "./types";

afterEach(() => {
	cleanup();
	clearKept();
});

const ask = (over: Partial<AccessAsk> = {}): AccessAsk => ({
	caller: "Mobile build",
	want: { type: "lease", kind: "ios_simulator" },
	device: "Mac",
	granted: true,
	...over,
});

/** The question maxd opens, in English, with the ask the card words. */
const question = (access: AccessAsk): Question => ({
	id: ACCESS_QUESTION,
	header: "Agent access",
	text: `${access.caller} asks for a test device.`,
	options: [
		{ label: "Allow once", description: null },
		{ label: "Deny", description: null },
	],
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
		access,
	},
});

const show = (q: Question, status: ItemStatus = "waiting") => {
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
		status,
		started_at: NOW - 4000,
		completed_at: status === "waiting" ? null : NOW,
	}) as ItemOf<"question">;
	render(
		<FixedNow value={NOW}>
			<RowProvider
				value={{
					agent: "agent-mobile",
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

// Each button's words, less the number that picks it.
const buttons = () =>
	screen.getAllByRole("button").map((button) => button.textContent?.replace(/^\d/, ""));

describe("the access card", () => {
	it("says what the agent wants, why it asks and what each answer does", () => {
		const answer = show(question(ask()));
		expect(screen.getByRole("region", { name: "Access request" })).toBeInTheDocument();
		expect(screen.getByText("Mobile build wants a test device")).toBeInTheDocument();
		expect(screen.getByText("iOS Simulator on Mac")).toBeInTheDocument();
		expect(
			screen.getByText("Its Agent access asks you before each lease.")
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"Mobile build would lease the iOS Simulator on Mac. It runs what the agent sends it: apps it installs and commands it runs."
			)
		).toBeInTheDocument();
		expect(screen.queryByText("English risk from maxd")).toBeNull();
		expect(buttons()).toEqual(["Allow once", "Time limit", "Always", "Deny"]);
		expect(
			screen.getByText("Saved in its Agent access, under Test devices. Change it there.")
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Deny" })).toHaveAttribute(
			"title",
			"The call fails and the agent reads that you said no."
		);

		fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
		expect(answer).toHaveBeenCalledWith("att-access", { type: "option", id: "allow_once" });
	});

	it("answers Always with its id", () => {
		const answer = show(question(ask()));
		fireEvent.click(screen.getByRole("button", { name: "Always" }));
		expect(answer).toHaveBeenCalledWith("att-access", { type: "option", id: "always" });
	});

	it("answers Deny with its id", () => {
		const answer = show(question(ask({ granted: false })));
		fireEvent.click(screen.getByRole("button", { name: "Deny" }));
		expect(answer).toHaveBeenCalledWith("att-access", { type: "option", id: "deny" });
	});

	it("asks how long for Time limit, and answers with the minutes", async () => {
		const answer = show(question(ask()));
		fireEvent.click(screen.getByRole("button", { name: "Time limit" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Time limit" }));
		expect(
			dialog.getByText("iOS Simulator on Mac. It asks you again once the time is up.")
		).toBeInTheDocument();
		expect(answer).not.toHaveBeenCalled();
		fireEvent.click(dialog.getByRole("button", { name: "Allow for 1 h" }));
		expect(answer).toHaveBeenCalledWith("att-access", { type: "option", id: "allow_for:60" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("keeps its title once the question closes", () => {
		show(question(ask()), "canceled");
		expect(screen.getByText("Mobile build wants a test device")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Allow once" })).toBeNull();
	});
});
