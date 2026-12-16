// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, render, screen, within } from "@testing-library/react";
import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Shell } from "@/App";
import { type Services, ServicesProvider, useServices } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { countRenders } from "@/test/renders";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

import { ROW_CLOCK_MS } from "./clock";

// The sidebar's parts by the names React knows them by. Before rows stopped
// taking the time, one tick of the clock redrew 61 of them with the sample
// data; before the entries kept what they read, three changes to one agent
// redrew each kind of entry 21 times, once per project.
const ROWS = ["RowView", "AgentRowView"];
const ENTRIES = ["PullsEntryView", "NotesEntryView", "ProjectWorkflowsView"];
const LISTS = ["ProjectList", "GroupView", "ShelfSection", "NeedsYou"];

const renderShell = (fixed: boolean) => {
	const services: { current: Services | null } = { current: null };
	const Grab = () => {
		services.current = useServices();
		return null;
	};
	const counter = { counted: () => {} };
	const pinned = (children: ReactNode) =>
		fixed ? <FixedNow value={NOW}>{children}</FixedNow> : children;
	const view = render(
		<Profiler id="window" onRender={() => counter.counted()}>
			{pinned(
				<ServicesProvider
					source={mockSource({ now: () => NOW, tick: false })}
					ui={createUiStore()}
				>
					<Grab />
					<Shell />
				</ServicesProvider>
			)}
		</Profiler>
	);
	const { renders, counted, reset } = countRenders(view.container);
	counter.counted = counted;
	const count = (names: readonly string[]) =>
		names.reduce((sum, name) => sum + (renders.byName.get(name) ?? 0), 0);
	return { services, count, reset };
};

const rows = async (): Promise<HTMLElement[]> => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const list = await within(nav).findByRole("listbox", { name: "Agents" });
	return [...list.querySelectorAll<HTMLElement>("[data-agent-row]")];
};

// The minutes an idle agent's row says it last did something, as in "4m".
const minutesOf = (row: HTMLElement): number | null => {
	const found = /(\d+)m$/.exec(row.textContent ?? "");
	return found ? Number(found[1]) : null;
};

afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
});

describe("the sidebar's clock", () => {
	it("moves the times on without redrawing the rows", async () => {
		vi.useFakeTimers({ now: NOW, toFake: ["Date", "setInterval", "clearInterval"] });
		const { count, reset } = renderShell(false);
		const shown = await rows();
		expect(shown.length).toBeGreaterThan(2);
		const timed = shown.find((row) => minutesOf(row) !== null);
		expect(timed).toBeDefined();
		const before = minutesOf(timed!)!;

		// A tick that moves nothing on redraws nothing.
		reset();
		act(() => {
			vi.advanceTimersByTime(ROW_CLOCK_MS);
		});
		expect(count(ROWS)).toBe(0);
		expect(count(LISTS)).toBe(0);
		expect(count(ENTRIES)).toBe(0);

		// A minute on, the words say so, and still no row redrew.
		act(() => {
			vi.advanceTimersByTime(60_000);
		});
		expect(minutesOf(timed!)).toBe(before + 1);
		expect(count(ROWS)).toBe(0);
		expect(count(["RowWordsView"])).toBeGreaterThan(0);
	});
});

describe("a busy agent's changes", () => {
	it("redraw neither the project entries nor the other groups", async () => {
		const { services, count, reset } = renderShell(true);
		const shown = await rows();
		const busy = shown[0]!.dataset.agentRow!;
		await within(screen.getByRole("navigation", { name: "Agents" })).findByRole("button", {
			name: /^Notes/,
		});
		expect(count(ENTRIES)).toBeGreaterThan(0);
		expect(count(["GroupView"])).toBeGreaterThan(1);

		reset();
		const store = services.current!.view;
		for (let i = 1; i <= 3; i++) {
			act(() => {
				const { view } = store.getState();
				const agents = new Map(view.tables.agent);
				const agent = agents.get(busy)!;
				agents.set(busy, { ...agent, last_activity_at: NOW - i });
				store.setState({ view: { ...view, tables: { ...view.tables, agent: agents } } });
			});
		}
		expect(count(ENTRIES)).toBe(0);
		expect(count(["NeedsYou", "ShelfSection"])).toBe(0);
		// At most the group that holds it, once per change.
		expect(count(["GroupView"])).toBeLessThanOrEqual(3);
		expect(count(ROWS)).toBeGreaterThan(0);
	});
});
