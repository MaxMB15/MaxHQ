// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { fakeSource, heldAgent, installBrowserFakes } from "@/composer/testing";
import { panesOf } from "@/layout/panes";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import type { Agent, ItemBody } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
import { entities } from "@maxhq/shared/test/build";
import { applyUpdate } from "@maxhq/shared/timeline/apply";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ItemBodyView } from "../item-row";

beforeAll(installBrowserFakes);

const bodies: ItemBody[] = [
	{ kind: "user_message", text: "Fix it", attachments: [], refs: [], delivery: "sent" },
	{ kind: "assistant_message", text: "Looking.", streaming: false },
	{ kind: "assistant_message", text: "Fixed.", streaming: false },
	{ kind: "fork", from: "agent-first", title: "The first one" },
];
const ITEMS = bodies.map((body, i) => timelineItem(body, { id: `i${i}`, turn: "t1", ordinal: i }));

// The conversation, with what `forkAgent` answers.
const show = (
	forkAgent: DataSource["forkAgent"],
	{ over = {}, more = [] }: { over?: Partial<Agent>; more?: Agent[] } = {}
) => {
	const agent = heldAgent(over);
	const fake = fakeSource({ agent, more: entities({ agents: more }) });
	const store = createTimelineStore();
	store.setState(
		applyUpdate(store.getState(), { type: "reset", seq: 1, items: ITEMS, has_older: false })
	);
	const row: RowContext = {
		agent: agent.id,
		vendor: agent.vendor,
		timeline: store,
		readOnly: false,
		remote: false,
		answer: async () => ({ status: "ok", data: { status: "done" } }),
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	let services: Services;
	const Window = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={{ ...fake.source, forkAgent }}>
			<Window />
			<RowProvider value={row}>
				{ITEMS.map((item) => (
					<ItemBodyView key={item.id} item={item} />
				))}
			</RowProvider>
		</ServicesProvider>
	);
	return { agent, services: services!, open: vi.spyOn(panesOf(services!), "open") };
};

const button = () => screen.findByRole("button", { name: "Fork from here" });

describe("Fork from here", () => {
	it("is on the turn's last reply, says it's working, and opens the fork to type in", async () => {
		let done: (id: string) => void = () => {};
		const ask = vi.fn(() => new Promise<string>((resolve) => (done = resolve)));
		const { agent, open } = show(ask);
		fireEvent.click(await button());
		const busy = await screen.findByRole("button", { name: "Forking" });
		expect(busy).toHaveAttribute("aria-busy", "true");
		fireEvent.click(busy);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(ask).toHaveBeenCalledWith(agent.id, "t1");
		await act(async () => done("agent-fork"));
		// This one has no pane here, so the fork splits from the focused one.
		expect(open).toHaveBeenCalledWith("agent-fork", { split: true });
		expect(quoteInbox.take("agent-fork")).toEqual([{ focus: true }]);
		expect(await button()).toBeEnabled();
	});

	it("shows a refusal by the reply, and opens nothing", async () => {
		const { open } = show(async () => {
			throw new Error("That turn hasn't ended.");
		});
		fireEvent.click(await button());
		expect(await screen.findByRole("alert")).toHaveTextContent("That turn hasn't ended.");
		expect(open).not.toHaveBeenCalled();
	});

	it("says the device needs an update when its maxd is too old", async () => {
		show(async () => null);
		fireEvent.click(await button());
		expect(await screen.findByRole("alert")).toHaveTextContent(
			/^Update maxd on .+ to fork an agent there\.$/
		);
	});

	it("isn't there while the turn runs, or for an agent on Cursor", async () => {
		for (const over of [{ activity: { state: "busy" } }, { vendor: "cursor" }] as const) {
			const { services } = show(async () => null, { over });
			await waitFor(() => expect(services.view.getState().view.tables.agent.size).toBe(1));
			expect(screen.queryByRole("button", { name: "Fork from here" })).toBeNull();
		}
	});
});

describe("the line where a fork starts", () => {
	it("opens the agent it came from, by the name it has now", async () => {
		const first = heldAgent({ id: "agent-first", title: "Renamed since" });
		const { open } = show(async () => null, { more: [first] });
		fireEvent.click(await screen.findByRole("button", { name: "Forked from Renamed since" }));
		expect(open).toHaveBeenCalledWith("agent-first", undefined);
		expect(screen.getByText(/both agents work in the same folder/)).toBeInTheDocument();
	});

	it("only names one that's gone", async () => {
		show(async () => null);
		expect(await screen.findByText("Forked from The first one")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Forked from/ })).toBeNull();
		expect(screen.queryByText(/both agents/)).toBeNull();
	});
});
