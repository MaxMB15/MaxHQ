// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Shell } from "@/App";
import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import type { Agent } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

// Every agent row asks for its shown title once per draw, so counting the
// asks counts the draws.
const drawn = vi.hoisted(() => new Map<string, number>());
vi.mock("@/app/rename", async (importOriginal) => {
	const real = await importOriginal<typeof import("@/app/rename")>();
	return {
		...real,
		useShownTitle: (agent: Agent) => {
			drawn.set(agent.id, (drawn.get(agent.id) ?? 0) + 1);
			return real.useShownTitle(agent);
		},
	};
});

const renderShell = () => {
	const services: { current: Services | null } = { current: null };
	const Grab = () => {
		services.current = useServices();
		return null;
	};
	render(
		<FixedNow value={NOW}>
			<ServicesProvider
				source={mockSource({ now: () => NOW, tick: false })}
				ui={createUiStore()}
			>
				<Grab />
				<Shell />
			</ServicesProvider>
		</FixedNow>
	);
	return services;
};

const rows = async (): Promise<HTMLElement[]> => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const list = await within(nav).findByRole("listbox", { name: "Agents" });
	return [...list.querySelectorAll<HTMLElement>("[data-agent-row]")];
};

describe("an agent row", () => {
	it("redraws for its own agent's changes, not for another agent's", async () => {
		const services = renderShell();
		const shown = await rows();
		expect(shown.length).toBeGreaterThan(2);
		const ids = shown.map((row) => row.dataset.agentRow!);
		const [busy, ...rest] = ids;
		const before = new Map(ids.map((id) => [id, drawn.get(id) ?? 0]));

		// The title, as a change of its last activity alone waits for the clock.
		const store = services.current!.view;
		for (let i = 1; i <= 3; i++) {
			act(() => {
				const { view } = store.getState();
				const agents = new Map(view.tables.agent);
				const agent = agents.get(busy!)!;
				agents.set(busy!, { ...agent, title: `Title ${i}` });
				store.setState({ view: { ...view, tables: { ...view.tables, agent: agents } } });
			});
		}

		expect(drawn.get(busy!)).toBeGreaterThan(before.get(busy!)!);
		for (const id of rest) expect(drawn.get(id) ?? 0, id).toBe(before.get(id));
	});

	it("still redraws its connection dot when only its device's link changes", async () => {
		const services = renderShell();
		const shown = await rows();
		const live = shown.find((row) => within(row).queryByRole("img", { name: "Live" }));
		expect(live).toBeDefined();

		const store = services.current!.view;
		const { view } = store.getState();
		const agent = view.tables.agent.get(live!.dataset.agentRow!)!;
		const device = view.tables.workspace.get(agent.workspace)?.device;
		act(() => {
			const links = new Map(view.tables.device_link);
			for (const [id, link] of links)
				if (link.device === device)
					links.set(id, {
						...link,
						state: {
							state: "unreachable",
							reason: "Tailscale is off",
							last_seen: null,
						},
					});
			store.setState({ view: { ...view, tables: { ...view.tables, device_link: links } } });
		});

		expect(within(live!).getByRole("img", { name: "Not reachable" })).toBeInTheDocument();
	});
});
