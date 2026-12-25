// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Counts what the shared view hooks draw while an agent streams. The phone's
// agent and inbox screens read the view through them, and neither the phone's
// tests nor the shared package's can render, so the count is here.

import { act, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { describe, expect, it } from "vitest";

import { countRenders } from "@/test/renders";
import type { Agent } from "@maxhq/shared/bindings";
import { formatAgoShort, formatContext } from "@maxhq/shared/status/format";
import { agent, entities, link, MIN, NOW } from "@maxhq/shared/test/build";
import { useSteadyView, useViewKept, useViewOf } from "@maxhq/shared/view/hooks";
import { applyDelta, applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore, type ViewStore } from "@maxhq/shared/view/store";

const BUSY = agent({
	id: "busy",
	title: "Fix the login",
	activity: { state: "busy" },
	last_activity_at: NOW - 4.5 * MIN,
	context: { used_tokens: 10_000, window_tokens: 200_000 },
});
const LINKS = ["device_link"] as const;

/** Reads the whole view for a title, as a screen does. */
const Steady = ({ store }: { store: ViewStore }) => (
	<p>{useSteadyView(store).tables.agent.get("busy")?.title}</p>
);

/** Shows an agent's tokens, as the header's meter does. */
const Tokens = ({ store }: { store: ViewStore }) => {
	const { text } = useViewKept(
		store,
		(view) => {
			const context = view.tables.agent.get("busy")?.context;
			return {
				text: context ? formatContext(context.used_tokens, context.window_tokens) : "",
			};
		},
		(a, b) => a.text === b.text
	);
	return <p>{text}</p>;
};

/** Shows how long ago an agent did something, as an inbox row does. */
const Ago = ({ store }: { store: ViewStore }) => {
	const { ago } = useViewKept(
		store,
		(view) => ({ ago: formatAgoShort(view.tables.agent.get("busy")!.last_activity_at, NOW) }),
		(a, b) => a.ago === b.ago
	);
	return <p>{ago}</p>;
};

/** Reads one table, as the connection banner does. */
const Links = ({ store }: { store: ViewStore }) => (
	<p>{useViewOf(store, LINKS).tables.device_link.size} links</p>
);

const show = () => {
	const store = createViewStore();
	store.setState({
		view: applySnapshot({
			seq: 1,
			entities: entities({ agents: [BUSY], links: [link({ id: "mac" })] }),
		}),
	});
	/** Sends the agent as its device does: parsed afresh, with these fields changed. */
	const send = (over: Partial<Agent>) =>
		act(() => {
			const { view } = store.getState();
			const value = structuredClone({
				...view.tables.agent.get("busy")!,
				...over,
				entity: "agent" as const,
			});
			const seq = view.seq! + 1;
			const next = applyDelta(view, { seq, changes: [{ op: "upsert", value }] });
			if (next.kind !== "applied") throw new Error(`the delta was a ${next.kind}`);
			store.setState({ view: next.view });
		});
	const counter = { counted: () => {} };
	const { container } = render(
		<Profiler id="screen" onRender={() => counter.counted()}>
			<Steady store={store} />
			<Tokens store={store} />
			<Ago store={store} />
			<Links store={store} />
		</Profiler>
	);
	const { renders, counted } = countRenders(container);
	counter.counted = counted;
	/** What drew again since the first draw, by name. */
	const drawn = () => Object.fromEntries(renders.byName);
	return { send, drawn };
};

describe("the view while an agent streams", () => {
	it("draws nothing for token counts that change no words", () => {
		const { send, drawn } = show();
		for (let i = 1; i <= 8; i++)
			send({
				last_activity_at: NOW - 4.5 * MIN + i * 250,
				context: { used_tokens: 10_000 + i * 40, window_tokens: 200_000 },
			});
		expect(drawn()).toEqual({});
	});

	it("moves the tokens and the time on once their words change", () => {
		const { send, drawn } = show();
		expect(screen.getByText("10k of 200k")).toBeInTheDocument();
		expect(screen.getByText("4m")).toBeInTheDocument();
		send({ context: { used_tokens: 90_000, window_tokens: 200_000 } });
		expect(screen.getByText("90k of 200k")).toBeInTheDocument();
		send({ last_activity_at: NOW - 2.5 * MIN });
		expect(screen.getByText("2m")).toBeInTheDocument();
		expect(drawn()).toEqual({ Tokens: 1, Ago: 1 });
	});

	it("draws a screen for any other change, also right after token counts", () => {
		const { send, drawn } = show();
		send({ context: { used_tokens: 10_040, window_tokens: 200_000 } });
		send({ title: "Fix the sign-in" });
		expect(screen.getByText("Fix the sign-in")).toBeInTheDocument();
		expect(drawn()).toEqual({ Steady: 1 });
	});
});
