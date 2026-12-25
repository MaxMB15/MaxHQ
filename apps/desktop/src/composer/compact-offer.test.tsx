// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The composer's offer to compact a large conversation that went cold: when
// it shows, what its answers do, and that it leaves your draft alone.

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { Agent, Entity } from "@maxhq/shared/bindings";
import { COMPACT_INPUT, OFFER_COMPACT_FROM } from "@maxhq/shared/composer/compact-offer";

import { AGENT, findTextbox, heldAgent, renderComposer, textIn, type } from "./testing";

const HOUR = 60 * 60_000;

const COMMANDS: Entity = {
	entity: "agent_commands",
	agent: AGENT,
	commands: [{ name: "compact", description: "", source: "built_in", run: "text" }],
};

/** An agent that finished a while ago on a conversation past the threshold. */
const cold = (over: Partial<Agent> = {}): Agent =>
	heldAgent({
		activity: { state: "idle" },
		context: { used_tokens: OFFER_COMPACT_FROM + 110_000, window_tokens: 1_000_000 },
		last_activity_at: Date.now() - 2 * HOUR,
		...over,
	});

const open = async (agent = cold()) => {
	const composer = renderComposer({ agent, more: [COMMANDS] });
	const textbox = await findTextbox();
	await act(async () => {});
	return { ...composer, textbox };
};

const offer = () => screen.queryByText(/^This conversation is 310k tokens and no longer cached/);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

afterEach(() => {
	cleanup();
	clearKept();
});

describe("the offer to compact", () => {
	it("waits until you go to the box, and compacts only when you say so", async () => {
		const { textbox, source } = await open();
		expect(offer()).toBeNull();
		fireEvent.focus(textbox);
		expect(offer()).toBeInTheDocument();
		expect(source.sendInput).not.toHaveBeenCalled();
		type(textbox, "Go on with the login");

		press("Compact");
		await waitFor(() => expect(offer()).toBeNull());
		expect(source.sendInput.mock.calls).toEqual([[AGENT, COMPACT_INPUT, "queue"]]);
		expect(textIn(textbox)).toBe("Go on with the login");
	});

	it("shows as you type too, once the cache goes while you're in the box", async () => {
		const agent = cold({
			activity: { state: "idle_cache_warm", warm_until: Date.now() + HOUR },
		});
		const { textbox, update } = await open(agent);
		fireEvent.focus(textbox);
		expect(offer()).toBeNull();
		update({ ...agent, activity: { state: "idle" } });
		expect(offer()).toBeNull();
		fireEvent.input(textbox);
		expect(offer()).toBeInTheDocument();
	});

	it("comes once each time the conversation goes cold", async () => {
		const agent = cold();
		const { textbox, update } = await open(agent);
		fireEvent.focus(textbox);
		press("Not now");
		expect(offer()).toBeNull();
		fireEvent.focus(textbox);
		fireEvent.input(textbox);
		expect(offer()).toBeNull();
		// Another turn, and another long pause.
		update({ ...agent, last_activity_at: agent.last_activity_at + HOUR });
		fireEvent.focus(textbox);
		expect(offer()).toBeInTheDocument();
	});

	it("goes when a turn starts", async () => {
		const agent = cold();
		const { textbox, update } = await open(agent);
		fireEvent.focus(textbox);
		update({ ...agent, activity: { state: "busy" } });
		expect(offer()).toBeNull();
	});

	it("says why when the agent couldn't, and stays", async () => {
		const { textbox, source } = await open();
		source.sendInput.mockResolvedValueOnce({
			status: "ok",
			data: { status: "refused", reason: "the CLI is gone" },
		});
		fireEvent.focus(textbox);
		press("Compact");
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Couldn't compact the conversation. The CLI is gone."
		);
		expect(offer()).toBeInTheDocument();
	});
});
