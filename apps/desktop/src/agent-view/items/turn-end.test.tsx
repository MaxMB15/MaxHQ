// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { type Services, ServicesProvider, useServices } from "@/app/services";
import { fakeSource, heldAgent, installBrowserFakes } from "@/composer/testing";
import { panesOf } from "@/layout/panes";
import { type RowContext, RowProvider } from "@maxhq/shared/agent-view/context";
import { clearKept } from "@maxhq/shared/agent-view/kept";
import type { FileEdit, ItemBody, TimelineItem } from "@maxhq/shared/bindings";
import { applyUpdate } from "@maxhq/shared/timeline/apply";
import { timelineItem } from "@maxhq/shared/timeline/build";
import { createTimelineStore } from "@maxhq/shared/timeline/store";

import { ConversationSection } from "@/settings/conversation-settings";
import { TURN_EDITS_KEY } from "../turn-edits-pref";
import { ItemBodyView } from "../item-row";
import { TurnEnd, TurnSummaryRow } from "./turn-end";

beforeAll(installBrowserFakes);
afterEach(() => {
	clearKept();
	localStorage.clear();
});

const edit = (path: string, line: string): FileEdit => ({
	path,
	old_path: null,
	op: "modify",
	additions: 2,
	deletions: 1,
	patch: `@@ -1 +1 @@\n+${line}\n`,
});

const itemsOf = (...bodies: ItemBody[]): TimelineItem[] =>
	bodies.map((body, i) => timelineItem(body, { id: `i${i}`, turn: "t1", ordinal: i }));

const EDITS = itemsOf(
	{ kind: "file_change", changes: [edit("src/a.ts", "first"), edit("src/b.ts", "other")] },
	{ kind: "file_change", changes: [edit("src/a.ts", "second")] }
);
const SUMMARY = timelineItem(
	{ kind: "turn_summary", duration_ms: 80_000, context_tokens: null },
	{ id: "end", turn: "t1", ordinal: 9 }
);

// The last item of `items` and what its turn ends with, as the list draws it.
const show = (items: TimelineItem[], activity: "idle" | "busy" = "idle", told = false) => {
	const agent = heldAgent({ activity: { state: activity } });
	const fake = fakeSource({ agent });
	const store = createTimelineStore();
	store.setState(
		applyUpdate(store.getState(), { type: "reset", seq: 1, items, has_older: false })
	);
	const row: RowContext = {
		agent: agent.id,
		vendor: "claude",
		timeline: store,
		readOnly: false,
		remote: false,
		answer: async () => ({ status: "ok", data: { status: "done" } }),
		subAgentsShown: false,
		toggleSubAgents: () => {},
	};
	const last = items.at(-1)!;
	let services: Services;
	const Window = () => {
		services = useServices();
		return null;
	};
	render(
		<ServicesProvider source={fake.source}>
			<Window />
			<RowProvider value={row}>
				{last.kind === "turn_summary" ? (
					<TurnSummaryRow item={last} told={told} />
				) : (
					<>
						<ItemBodyView item={last} />
						<TurnEnd id={last.id} />
					</>
				)}
				<ConversationSection />
			</RowProvider>
		</ServicesProvider>
	);
	return { agent, openChanges: vi.spyOn(panesOf(services!), "openChanges") };
};

const line = () => screen.queryByRole("button", { name: "Edited 2 files, 6 added, 3 removed" });

describe("the end of a turn", () => {
	it("names the files it edited beside its time, and opens them with their diffs", async () => {
		const { agent, openChanges } = show([...EDITS, SUMMARY]);
		await act(async () => {});
		expect(screen.getByText("Worked for 1 min 20 s")).toBeInTheDocument();
		expect(line()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("src/a.ts")).not.toBeInTheDocument();

		fireEvent.click(line()!);
		fireEvent.click(screen.getByRole("button", { name: /src\/a\.ts/ }));
		// Both edits to the file, and nothing of the other one.
		expect(await screen.findByText("first")).toBeInTheDocument();
		expect(screen.getByText("second")).toBeInTheDocument();
		expect(screen.queryByText("other")).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Show changes" }));
		expect(openChanges).toHaveBeenCalledWith(agent.id);
	});

	it("says nothing more for a turn that edited nothing", async () => {
		show([SUMMARY]);
		await act(async () => {});
		expect(screen.getByText("Worked for 1 min 20 s")).toBeInTheDocument();
		expect(screen.queryByText(/^Edited \d/)).not.toBeInTheDocument();
	});

	it("waits for the agent to stop when the turn has no summary", async () => {
		show(EDITS, "busy");
		await act(async () => {});
		expect(line()).not.toBeInTheDocument();
	});

	it("goes under the last item when the turn has no summary", async () => {
		show(EDITS);
		await act(async () => {});
		expect(line()).toBeInTheDocument();
	});

	it("leaves out how long it worked when the line its steps folded into says so", async () => {
		show([...EDITS, SUMMARY], "idle", true);
		await act(async () => {});
		expect(line()).toBeInTheDocument();
		expect(screen.queryByText(/^Worked for/, { ignore: "[aria-hidden] *" })).toBeNull();
	});

	it("goes away with the setting", async () => {
		show([...EDITS, SUMMARY]);
		await act(async () => {});
		const toggle = screen.getByRole("switch", { name: "Files a turn edited" });
		expect(toggle).toBeChecked();
		fireEvent.click(toggle);
		expect(line()).not.toBeInTheDocument();
		expect(screen.getByText("Worked for 1 min 20 s")).toBeInTheDocument();
		expect(localStorage.getItem(TURN_EDITS_KEY)).toBe("off");
	});
});
