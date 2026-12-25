// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The prompts of the agents a lead started, in the lead's own view. What
// matters most: nothing you press for the lead answers one of them.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider, useView } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { goTo, press } from "@/test/keys";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { AttentionEvent, Delta, Entity, TimelineItem } from "@maxhq/shared/bindings";
import { LAUNCH, TAG } from "@maxhq/shared/data/mock-started";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { attention, MIN, NOW } from "@maxhq/shared/test/build";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { ASK_PAUSE_MS } from "@maxhq/shared/view/started-asks";

import { AgentView } from "./agent-view";

const DEMO = "agent-launch-demo";

const ask = (id: string, agent: string, over: Partial<AttentionEvent> = {}): Entity => ({
	entity: "attention",
	...attention({ id, agent, ...over }),
});

/** The demo agent's question, open longer than the tag agent's approval. */
const DEMO_ASK = ask("att-demo", DEMO, {
	kind: "question",
	summary: "Which screen first?",
	created_at: NOW - 9 * MIN,
});

const DEMO_CARD: TimelineItem = timelineItem(
	{
		kind: "question",
		attention: "att-demo",
		questions: [
			{
				id: "screen",
				header: null,
				text: "Which screen first?",
				options: ["Sidebar", "Composer"].map((label) => ({ label, description: null })),
				multi: false,
				other: false,
				secret: false,
			},
		],
		answers: null,
	},
	{ id: "q1", agent: DEMO, status: "waiting", started_at: NOW - 9 * MIN }
);

const Lead = () => {
	const agent = useView((s) => s.view.tables.agent.get(LAUNCH));
	return agent ? <AgentView agent={agent} /> : null;
};

/** Shows the launch agent, with the tag agent's approval and the demo agent's question open. */
const show = async () => {
	const source = mockSource({ now: () => NOW, tick: false });
	const { snapshot, openTimeline } = source;
	let entities: Entity[] = [];
	let emit: (delta: Delta) => void = () => {};
	let seq = 0;
	/** What an agent does now, as the device would say. */
	const does = (id: string, activity: Extract<Entity, { entity: "agent" }>["activity"]) => {
		const found = entities.find((e) => e.entity === "agent" && e.id === id);
		if (found?.entity !== "agent") throw new Error(`No sample agent ${id}`);
		return { ...found, activity };
	};
	const asking = (id: string, prompt: string) =>
		does(id, { state: "needs_input", attention: prompt });
	Object.assign(source, {
		snapshot: async () => {
			const state = await snapshot();
			({ seq } = state);
			({ entities } = state);
			return {
				...state,
				entities: [
					...entities.map((e) =>
						e.entity === "agent" && e.id === DEMO ? asking(DEMO, "att-demo") : e
					),
					DEMO_ASK,
				],
			};
		},
		subscribe: async (onDelta) => {
			emit = onDelta;
			return () => {};
		},
		openTimeline: async (agent, onUpdate) => {
			if (agent !== DEMO) return openTimeline(agent, onUpdate);
			onUpdate({ type: "reset", seq: 1, items: [DEMO_CARD], has_older: false }, false);
			return () => {};
		},
	} satisfies Partial<DataSource>);
	const answer = vi.spyOn(source, "answer");
	const ui = createUiStore();
	render(
		<ServicesProvider source={source} ui={ui}>
			<FixedNow value={NOW}>
				<Lead />
			</FixedNow>
		</ServicesProvider>
	);
	const composer = await screen.findByRole("textbox", { name: "Message Prepare the launch" });
	return {
		answer,
		ui,
		composer,
		asking,
		does,
		upsert: (...values: Entity[]) =>
			act(() => {
				seq += 1;
				emit({ seq, changes: values.map((value) => ({ op: "upsert", value })) });
			}),
	};
};

const shown = (title: string) => screen.findByRole("region", { name: `Waiting on you: ${title}` });
/** The card of a prompt, once it takes what you do. */
const settled = async (card: HTMLElement) => {
	await waitFor(() => expect(card.closest("[inert]")).toBeNull(), {
		timeout: ASK_PAUSE_MS + 2_000,
	});
	return card;
};

afterEach(() => {
	cleanup();
	clearKept();
});

describe("what a lead's agents ask", () => {
	it("shows one at a time, the longest waiting first, and answers the agent that asked", async () => {
		const { answer } = await show();
		const first = await shown("Record the demo");
		expect(within(first).getByText("1 of 2")).toBeInTheDocument();
		expect(await within(first).findByRole("radio", { name: "Sidebar" })).toBeInTheDocument();
		expect(screen.queryByRole("region", { name: "Permission request" })).toBeNull();

		fireEvent.click(within(first).getByRole("button", { name: "Next request" }));
		const second = await shown("Tag the release");
		expect(within(second).getByText("2 of 2")).toBeInTheDocument();
		const card = await within(second).findByRole("region", { name: "Permission request" });
		fireEvent.click(within(await settled(card)).getByRole("button", { name: /Allow once/ }));
		await waitFor(() =>
			expect(answer).toHaveBeenCalledWith(
				"att-launch-tag",
				{ type: "option", id: "allow" },
				undefined,
				TAG
			)
		);
	});

	it("opens the agent at its prompt from its name", async () => {
		const { ui } = await show();
		const first = await shown("Record the demo");
		fireEvent.click(within(first).getByRole("button", { name: "Record the demo" }));
		expect(ui.getState().selectedAgent).toBe(DEMO);
	});

	it("shows only a line while the lead waits on you itself", async () => {
		const { upsert, asking } = await show();
		await shown("Record the demo");
		upsert(ask("att-own", LAUNCH), asking(LAUNCH, "att-own"));
		const line = screen.getByText(
			"Answer this agent first. Also waiting: Record the demo · Tag the release"
		);
		expect(line.closest("button")).toBeNull();
		expect(screen.queryByRole("region", { name: /^Waiting on you/ })).toBeNull();
		expect(screen.queryByRole("radio")).toBeNull();
	});

	it("folds into a line until another agent asks", async () => {
		const { upsert, asking } = await show();
		const first = await shown("Record the demo");
		fireEvent.click(
			within(first).getByRole("button", { name: "Hide until another agent asks" })
		);
		expect(
			screen.getByRole("button", { name: /Waiting on you: Record the demo · Tag/ })
		).toHaveAttribute("aria-expanded", "false");
		upsert(
			ask("att-shots", "agent-launch-shots", { created_at: NOW - 1000 }),
			asking("agent-launch-shots", "att-shots")
		);
		const third = await shown("Update the screenshots");
		expect(within(third).getByText("3 of 3")).toBeInTheDocument();
	});
});

describe("keys meant for the lead", () => {
	it("never answer an agent it started, until you go to that card", async () => {
		const { answer, composer, upsert, does } = await show();
		act(() => composer.focus());
		const first = await shown("Record the demo");
		const next = () =>
			fireEvent.click(within(first).getByRole("button", { name: "Next request" }));
		next();
		const card = await within(await shown("Tag the release")).findByRole("region", {
			name: "Permission request",
		});
		// It didn't take the focus as it came, nor once it takes what you do.
		await settled(card);
		expect(composer).toHaveFocus();
		for (const key of ["Enter", "1", "Escape"]) {
			fireEvent.keyDown(composer, { key });
			fireEvent.keyDown(document.body, { key });
		}
		expect(answer).not.toHaveBeenCalled();

		goTo(card);
		press("Enter");
		await waitFor(() => expect(answer).toHaveBeenCalledTimes(1));

		// Your keys go to the composer, not to the card that comes in its place,
		// which takes no click at first either.
		upsert(does(TAG, { state: "busy" }));
		const left = await shown("Record the demo");
		const question = await within(left).findByRole("region", { name: "Question" });
		expect(question.closest("[inert]")).not.toBeNull();
		await waitFor(() => expect(composer).toHaveFocus());
	});
});
