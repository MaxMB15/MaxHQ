// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ReactNode } from "react";

import type { WorkflowRun } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { MIN, NOW } from "@maxhq/shared/test/build";

import { WorkflowsEntry } from "./chips";

// The run rows read the sidebar's clock, pinned here.
const Pinned = ({ children }: { children: ReactNode }) => (
	<FixedNow value={NOW}>{children}</FixedNow>
);

const run = (id: string, over: Partial<WorkflowRun> = {}): WorkflowRun => ({
	id: `wfr-${id}`,
	key: { device: "d1", project: "p1", workflow: "pipeline", run: id },
	label: id,
	progress: { done: 2, total: 5 },
	current: [],
	needs_you: false,
	orchestrators: [],
	last_activity: NOW - MIN,
	done: false,
	...over,
});

const entry = (folded: boolean) => {
	const onToggle = vi.fn();
	const onOpen = vi.fn();
	render(
		<WorkflowsEntry
			project="Example"
			runs={[run("Live run"), run("Ended run", { done: true, failed: true })]}
			folded={folded}
			showing={null}
			onToggle={onToggle}
			onOpen={onOpen}
			entryMenu={null}
			runMenu={() => null}
		/>,
		{ wrapper: Pinned }
	);
	return { onToggle, onOpen };
};

describe("the Workflows entry", () => {
	it("pulses round for a run that needs you", () => {
		render(
			<WorkflowsEntry
				project="Example"
				runs={[run("Waiting run", { needs_you: true })]}
				folded
				showing={null}
				onToggle={() => {}}
				onOpen={() => {}}
				entryMenu={null}
				runMenu={() => null}
			/>,
			{ wrapper: Pinned }
		);
		expect(screen.getByRole("img")).toHaveClass("animate-needs-you", "rounded-full");
	});

	it("folds to one row with the count", () => {
		const { onToggle } = entry(true);
		const header = screen.getByRole("button", { expanded: false });
		expect(header.textContent).toContain("2");
		expect(screen.queryByText("Live run")).toBeNull();
		fireEvent.click(header);
		expect(onToggle).toHaveBeenCalled();
	});

	it("shows progress for a live run and when a finished one ended", () => {
		const { onOpen } = entry(false);
		const live = screen.getByText("Live run").closest("button")!;
		expect(live.textContent).toContain("2/5");
		const ended = screen.getByText("Ended run").closest("button")!;
		expect(ended.textContent).not.toContain("2/5");
		expect(ended.querySelector("[role=img]")?.getAttribute("aria-label")).toMatch(/fail/i);
		fireEvent.click(live);
		expect(onOpen).toHaveBeenCalledWith("wfr-Live run");
	});

	it("says a run stopped with its agents, or went quiet, in place of its progress", () => {
		render(
			<WorkflowsEntry
				project="Example"
				runs={[
					run("Stopped run", { stall: "stopped" }),
					run("Quiet run", { stall: "quiet", last_activity: NOW - 2 * 60 * MIN }),
				]}
				folded={false}
				showing={null}
				onToggle={vi.fn()}
				onOpen={vi.fn()}
				entryMenu={null}
				runMenu={() => null}
			/>,
			{ wrapper: Pinned }
		);
		const stopped = screen.getByText("Stopped run").closest("button")!;
		expect(stopped.textContent).toContain("Stopped");
		expect(stopped.textContent).not.toContain("2/5");
		expect(stopped.querySelector("[role=img]")?.getAttribute("aria-label")).toBe("Out of date");
		const quiet = screen.getByText("Quiet run").closest("button")!;
		expect(quiet.textContent).toContain("No updates since");
	});
});
