// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { takeRequest } from "@/agent-view/request";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { ActionAsk, AttentionEvent } from "@maxhq/shared/bindings";
import { attention, entities, MIN, NOW } from "@maxhq/shared/test/build";

import {
	AGENT,
	findTextbox,
	heldAgent,
	installBrowserFakes,
	renderComposer,
	textIn,
	type,
} from "./testing";

beforeAll(installBrowserFakes);
afterEach(() => {
	cleanup();
	clearKept();
	takeRequest(AGENT);
});

const ASK: ActionAsk = {
	title: "Plug your iPhone into this Mac",
	why: "The build installs on a real phone.",
	need: "required",
	device: "dev-mac",
	device_name: "Mac",
};

/** An action the agent asked of you a few minutes ago. */
const action = (
	id: string,
	over: { optional?: boolean; laterUntil?: number } = {}
): AttentionEvent =>
	attention({
		id,
		agent: AGENT,
		kind: "action",
		summary: ASK.title,
		options: [],
		created_at: Date.now() - 4 * MIN,
		action: {
			ask: {
				...ASK,
				need: over.optional ? "optional" : "required",
				fallback: over.optional ? "use the emulator" : null,
			},
			clock: {
				alerted_at: NOW - 4 * MIN,
				fallback_at: over.optional ? Date.now() + 20 * MIN : null,
				later_until: over.laterUntil ?? null,
			},
			item: `maxhq-action-${id}`,
		},
	});

describe("the composer while an action waits on you", () => {
	it("sends at once, with no Send now, and points at the card", async () => {
		const waiting = heldAgent({ activity: { state: "needs_input", attention: "act-1" } });
		const { source } = renderComposer({
			agent: waiting,
			more: entities({ attention: [action("act-1")] }),
		});
		const textbox = await findTextbox();
		expect(
			await screen.findByText(
				"Claude waits on your action. A message goes in now, and the action stays open."
			)
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Go to the request" })).toBeNull();
		expect(
			screen.queryByText("Anything you send now waits until Claude's next turn.")
		).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Go to the action" }));
		expect(takeRequest(AGENT)).toMatchObject({ attention: "act-1" });

		await type(textbox, "Use the simulator instead");
		expect(screen.queryByRole("button", { name: /^Send now/ })).toBeNull();
		fireEvent.keyDown(textbox, { key: "Enter" });
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenLastCalledWith(
				AGENT,
				{ text: "Use the simulator instead", attachments: [] },
				"queue"
			)
		);
		await waitFor(() => expect(textIn(textbox)).toBe(""));
	});

	it("points at an optional action while the agent works on", async () => {
		renderComposer({
			agent: heldAgent({ activity: { state: "busy" } }),
			more: entities({ attention: [action("act-2", { optional: true })] }),
		});
		await findTextbox();
		expect(await screen.findByText("An action waits on you.")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Go to the action" })).toBeInTheDocument();
	});

	it("shows no strip for an action you put off", async () => {
		renderComposer({
			agent: heldAgent({ activity: { state: "idle" } }),
			more: entities({
				attention: [action("act-3", { laterUntil: Date.now() + 60 * MIN })],
			}),
		});
		await findTextbox();
		expect(screen.queryByRole("button", { name: "Go to the action" })).toBeNull();
	});
});
