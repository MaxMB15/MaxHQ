// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { openAgent } from "@/app/open-agent";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { Activity, Agent } from "@maxhq/shared/bindings";
import { useLeadLine } from "@maxhq/shared/composer/lead-line";
import { agent as buildAgent, entities } from "@maxhq/shared/test/build";
import { applySnapshot } from "@maxhq/shared/view/replica";
import { createViewStore } from "@maxhq/shared/view/store";

import {
	AGENT,
	findTextbox,
	heldAgent,
	installBrowserFakes,
	renderComposer,
	type,
} from "./testing";

vi.mock("@/app/open-agent", async (actual) => ({
	...(await actual<typeof import("@/app/open-agent")>()),
	openAgent: vi.fn(),
}));

beforeAll(installBrowserFakes);
afterEach(() => {
	cleanup();
	clearKept();
	vi.clearAllMocks();
});

const LEAD = "lead";
const lead = (over: Partial<Agent> = {}): Agent =>
	buildAgent({ id: LEAD, control: "held", title: "Ship the login", ...over });
/** A sub-agent of a sub-agent, whose lead is two up. */
const nested = (activity: Activity): Agent => heldAgent({ parent: "between", activity });
const between = buildAgent({ id: "between", parent: LEAD, title: "Fix the tests" });
const tree = entities({ agents: [lead(), between] });

const PLACEHOLDER = "Message Ship the login, which runs this sub-agent";
const line = () => screen.getByRole("button", { name: "Ship the login" }).parentElement!;

describe("a sub-agent's composer", () => {
	it.each<Activity>([
		{ state: "busy" },
		{ state: "idle" },
		{ state: "needs_input", attention: "att-1" },
		{ state: "waiting_for_limit_reset", resets_at: null },
	])("says a message goes to the lead at the top while it's $state", async (activity) => {
		renderComposer({ agent: nested(activity), more: tree });
		const textbox = await findTextbox();
		expect(textbox).toHaveAccessibleName("Message Ship the login");
		expect(document.querySelector(`[data-placeholder="${PLACEHOLDER}"]`)).not.toBeNull();

		// The line stays once you type, as the placeholder goes.
		await type(textbox, "Also cover the empty case");
		expect(line()).toHaveTextContent("Goes to its lead, Ship the login.");
		fireEvent.click(screen.getByRole("button", { name: "Ship the login" }));
		expect(openAgent).toHaveBeenCalledWith(expect.anything(), LEAD);
	});

	it("says for a moment that the message went to the lead", async () => {
		const { source } = renderComposer({ agent: nested({ state: "busy" }), more: tree });
		const textbox = await findTextbox();
		await type(textbox, "Also cover the empty case");
		fireEvent.keyDown(textbox, { key: "Enter" });
		await waitFor(() => expect(line()).toHaveTextContent("Sent to Ship the login."));
		expect(source.sendInput).toHaveBeenCalledWith(AGENT, expect.anything(), "queue");
		await waitFor(() => expect(line()).toHaveTextContent("Goes to its lead,"), {
			timeout: 4000,
		});
	});

	it("has one way to send to a sub-agent that takes messages, which it names", async () => {
		const itself = heldAgent({
			parent: "between",
			takes_messages: true,
			activity: { state: "busy" },
		});
		const { source } = renderComposer({ agent: itself, more: tree });
		const textbox = await findTextbox();
		expect(screen.queryByText(/Goes to its lead/)).toBeNull();
		expect(
			document.querySelector('[data-placeholder="Message Fix login on Mac"]')
		).not.toBeNull();
		await type(textbox, "Only today's logs");
		expect(screen.getByRole("button", { name: /^Send/ })).toBeEnabled();
		expect(screen.queryByRole("button", { name: /Steer|Queue/ })).toBeNull();
		expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
		fireEvent.keyDown(textbox, { key: "Enter" });
		await waitFor(() =>
			expect(source.sendInput).toHaveBeenCalledWith(AGENT, expect.anything(), "queue")
		);
	});

	it("offers no mode or model in a sub-agent's pane, which are its lead's", async () => {
		renderComposer({ agent: nested({ state: "busy" }), more: tree });
		await findTextbox();
		expect(screen.queryByRole("button", { name: /mode|model/i })).toBeNull();
	});

	it("says neither for an agent that takes its own messages", async () => {
		renderComposer({ agent: heldAgent(), more: tree });
		await findTextbox();
		expect(screen.queryByText(/Goes to its lead/)).toBeNull();
		expect(
			document.querySelector('[data-placeholder="Message Fix login on Mac"]')
		).not.toBeNull();
	});

	it("doesn't draw the line again while the lead works", () => {
		const store = createViewStore();
		const put = (top: Agent) =>
			act(() =>
				store.setState({
					view: applySnapshot({ seq: 1, entities: entities({ agents: [top, between] }) }),
				})
			);
		put(lead());
		const sub = nested({ state: "busy" });
		let draws = 0;
		const { result } = renderHook(() => {
			draws += 1;
			return useLeadLine(store, sub);
		});
		const first = draws;
		put(lead({ activity: { state: "busy" }, last_activity_at: 5 }));
		expect(draws).toBe(first);
		put(lead({ title: "Ship the sign-in" }));
		expect(result.current.line?.lead.title).toBe("Ship the sign-in");
	});
});
