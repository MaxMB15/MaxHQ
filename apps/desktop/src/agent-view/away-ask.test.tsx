// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import type { AttentionEvent, MoveAsk } from "@maxhq/shared/bindings";
import { mockEntities } from "@maxhq/shared/data/mock-view";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

import { AgentView } from "./agent-view";

const ask: MoveAsk = {
	agent: "Fix login",
	itself: true,
	from: "devbox",
	to: "Mac",
	vendor: "claude",
	account: "Work",
	model: "Opus",
	place: "/work/app",
	mode: "ask",
	follow: 0,
	unsaved: false,
	unproven: true,
	comes_home: true,
};

const event = (agent: string): AttentionEvent => ({
	id: "att-away",
	agent,
	kind: "question",
	summary: 'Move "Fix login" from devbox to Mac?',
	options: [],
	accepts_text: false,
	created_at: NOW - 4000,
	expires_at: null,
	away: {
		home: "mac",
		device: "devbox",
		question: {
			id: "agent-move",
			header: null,
			text: "English text from maxd",
			options: ["Approve", "Decline"].map((label) => ({ label, description: null })),
			multi: false,
			other: false,
			secret: false,
			consent: {
				title: "",
				risk: "English risk from maxd",
				changes: [],
				facts: [],
				rows: [],
				remember: null,
				moving: ask,
			},
		},
	},
});

/** Shows the sample agent `shown`, with the Mac asking about `about`. */
const show = async (shown: string, about: string) => {
	const agent = mockEntities(NOW).find((e) => e.entity === "agent" && e.id === shown);
	if (agent?.entity !== "agent") throw new Error(`No sample agent ${shown}`);
	const source = mockSource({ now: () => NOW, tick: false });
	const { snapshot } = source;
	const asked: DataSource["snapshot"] = async () => {
		const state = await snapshot();
		return {
			...state,
			entities: [...state.entities, { entity: "attention" as const, ...event(about) }],
		};
	};
	Object.assign(source, { snapshot: asked });
	const answer = vi.spyOn(source, "answer");
	render(
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<div style={{ height: 600 }}>
					<AgentView agent={agent} />
				</div>
			</FixedNow>
		</ServicesProvider>
	);
	await screen.findByRole("region", { name: agent.title });
	return answer;
};

describe("a question this Mac asks about an agent elsewhere", () => {
	it("shows in that agent's view, with the risk first, and answers the event", async () => {
		const answer = await show("agent-release", "agent-release");
		const card = within(await screen.findByRole("region", { name: "Move request" }));
		expect(card.getByText('"Fix login" on devbox wants to move to Mac')).toBeInTheDocument();
		expect(card.getByText(/If somebody broke into devbox/)).toBeInTheDocument();
		expect(card.queryByText(/English/)).toBeNull();
		// Another card may have just been here, so a click has to come after
		// this one showed for a moment.
		const approve = card.getByRole("button", { name: "Approve" });
		expect(approve).toBeDisabled();
		expect(card.getByRole("button", { name: "Decline" })).toBeDisabled();
		await waitFor(() => expect(approve).toBeEnabled(), { timeout: 5_000 });
		fireEvent.click(approve);
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith(
				"att-away",
				{ type: "questions", answers: [{ id: "agent-move", values: ["Approve"] }] },
				undefined
			)
		);
	});

	it("shows in no other agent's view", async () => {
		await show("agent-release", "agent-notes");
		expect(screen.queryByRole("region", { name: "Move request" })).toBeNull();
	});
});
