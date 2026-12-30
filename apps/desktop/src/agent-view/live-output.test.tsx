// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { ItemStatus } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import * as ansi from "@maxhq/shared/timeline/ansi";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ItemBodyView } from "./item-row";
import { LIVE_LINES } from "./items/live-output";

const ROW: RowContext = {
	agent: "a1",
	vendor: "claude",
	timeline: createTimelineStore(),
	readOnly: false,
	remote: false,
	answer: async () => ({ status: "ok", data: { status: "done" } }),
	subAgentsShown: false,
	toggleSubAgents: () => {},
};

const source = mockSource({ now: () => NOW, tick: false });

const row = (output: string, status: ItemStatus = "running") => (
	<ServicesProvider source={source}>
		<FixedNow value={NOW}>
			<RowProvider value={ROW}>
				<ItemBodyView
					item={timelineItem(
						{
							kind: "command",
							command: "make",
							cwd: null,
							exit_code: status === "completed" ? 0 : null,
							output,
							output_truncated: false,
							background: false,
						},
						{
							id: "c",
							status,
							started_at: NOW - 4000,
							completed_at: status === "completed" ? NOW : null,
						}
					)}
				/>
			</RowProvider>
		</FixedNow>
	</ServicesProvider>
);

const lines = (count: number) =>
	Array.from({ length: count }, (_, i) => `line ${i + 1}\n`).join("");

const live = () => screen.queryByRole("log", { name: "Output" });

const toggle = () => fireEvent.click(screen.getByRole("button", { name: /make/ }));

// jsdom lays nothing out, so say where the box is scrolled.
const scrollTo = (box: HTMLElement, top: number) => {
	box.scrollTop = top;
	fireEvent.scroll(box);
};

afterEach(() => {
	clearKept();
	vi.restoreAllMocks();
});

describe("a running command", () => {
	it("shows its last lines as they come, and one row once it ended", () => {
		const { rerender } = render(row(""));
		expect(live()).toBeNull();
		rerender(row(lines(LIVE_LINES + 10)));
		expect(live()).toHaveTextContent(`line ${LIVE_LINES + 10}`);
		expect(live()).not.toHaveTextContent(/line 10\b/);
		expect(live()).toHaveTextContent(/line 11\b/);
		rerender(row(lines(LIVE_LINES + 11)));
		expect(live()).toHaveTextContent(`line ${LIVE_LINES + 11}`);

		rerender(row(lines(LIVE_LINES + 11), "completed"));
		expect(live()).toBeNull();
		expect(screen.queryByText(/line 11/)).toBeNull();
		expect(screen.getByRole("button", { name: /make/ })).toHaveAttribute(
			"aria-expanded",
			"false"
		);
	});

	it("opens to all of it on a click, and stays closed once you close that", () => {
		const { rerender } = render(row(lines(3)));
		toggle();
		expect(live()).toBeNull();
		expect(screen.getByText(/line 3/)).toBeInTheDocument();
		toggle();
		expect(live()).toBeNull();
		rerender(row(lines(4)));
		expect(live()).toBeNull();
		expect(screen.queryByText(/line 4/)).toBeNull();
	});

	it("stays open once it ended when you opened it", () => {
		const { rerender } = render(row(lines(3)));
		toggle();
		rerender(row(lines(4), "completed"));
		expect(screen.getByText(/line 4/)).toBeInTheDocument();
	});

	it("holds still while you're scrolled up in it, and catches up at its end", () => {
		const { rerender } = render(row(lines(30)));
		scrollTo(live()!, -100);
		rerender(row(lines(31)));
		expect(live()).not.toHaveTextContent("line 31");
		scrollTo(live()!, 0);
		expect(live()).toHaveTextContent("line 31");
	});

	it("reads only the lines it shows for their colors", () => {
		const parse = vi.spyOn(ansi, "parseAnsi");
		const { rerender } = render(row(lines(5000)));
		rerender(row(lines(5001)));
		expect(parse).toHaveBeenCalledTimes(2);
		for (const [text] of parse.mock.calls)
			expect(text.split("\n").length).toBeLessThanOrEqual(LIVE_LINES);
		// Opened, it reads the few lines that show then too.
		parse.mockClear();
		toggle();
		expect(screen.getByText("Show 4,989 earlier lines")).toBeInTheDocument();
		expect(parse.mock.calls.every(([text]) => text.split("\n").length <= 12)).toBe(true);
	});
});
