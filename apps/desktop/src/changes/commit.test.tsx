// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { ConfirmHost } from "@/components/confirm";
import { mockSource } from "@/data/mock-source";
import type { Changes, ChangesAsk } from "@maxhq/shared/bindings";
import { readMockChanges } from "@maxhq/shared/data/mock-changes";
import { OPENROUTER_AGENT } from "@maxhq/shared/data/mock-local-models";
import type { DataSource } from "@maxhq/shared/data/source";
import { NOW } from "@maxhq/shared/test/build";

import { ChangesPaneFor } from "./changes-pane";
import { COMMIT_KEY } from "./git-work";

// jsdom can't draw a terminal.
vi.mock("@/terminal/term-view-xterm", async () => {
	const { fakeView } = await import("@/test/fake-term-view");
	return {
		FONT_SIZE: 12,
		LINE_HEIGHT: 1.25,
		monoFamily: () => "monospace",
		keyForApp: () => false,
		xtermView: fakeView,
	};
});

const show = (over: Partial<Changes> = {}, agent = OPENROUTER_AGENT) => {
	const sample = mockSource({ now: () => NOW, tick: false });
	const sessionRun = vi.fn<DataSource["sessionRun"]>(sample.sessionRun);
	const openTerminal = vi.fn<DataSource["openTerminal"]>(sample.openTerminal);
	const readChanges = vi.fn(async (_agent: string, ask: ChangesAsk) => {
		const read = readMockChanges(ask);
		return read.kind === "files" ? { ...read, changes: { ...read.changes, ...over } } : read;
	});
	const source: DataSource = { ...sample, sessionRun, openTerminal, readChanges };
	render(
		<ServicesProvider source={source}>
			<ChangesPaneFor agent={agent} shown />
			<ConfirmHost />
		</ServicesProvider>
	);
	// What ran, on a device with sessions or one from before them.
	const ran = () => [
		...sessionRun.mock.calls.map(([who, command, how]) => ({ who, command, ...how })),
		...openTerminal.mock.calls.flatMap(([who, kind]) =>
			kind.type === "run" ? [{ who, command: kind.command, private: kind.private }] : []
		),
	];
	return { ran, readChanges };
};

const button = (name: string) => screen.findByRole("button", { name });
const openCommit = async () => {
	fireEvent.click(await button("Commit"));
	return screen.findByRole("textbox", { name: "Commit message" });
};
const panel = () => screen.getByRole("region", { name: "Commit" });

beforeEach(() => {
	vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(800);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
});
afterEach(() => void vi.restoreAllMocks());

describe("Commit", () => {
	it("commits the ticked files privately in a shell of its own, and keeps the rest out", async () => {
		const { ran, readChanges } = show();
		const message = await openCommit();
		expect(within(panel()).getByText("5 of 5 files")).toBeInTheDocument();
		expect(within(panel()).getByRole("button", { name: "Commit" })).toBeDisabled();
		fireEvent.click(await screen.findByRole("checkbox", { name: "Commit docs/usage.md" }));
		expect(within(panel()).getByText("4 of 5 files")).toBeInTheDocument();
		fireEvent.change(message, { target: { value: "Keep the answer" } });
		const reads = readChanges.mock.calls.length;
		fireEvent.keyDown(message, { key: "Enter", metaKey: true });
		await waitFor(() => expect(ran()).toHaveLength(1));
		expect(ran()[0]).toMatchObject({ who: OPENROUTER_AGENT, private: true });
		expect(ran()[0]!.command).toContain("commit -m 'Keep the answer'");
		expect(ran()[0]!.command).not.toContain("docs/usage.md");
		const git = await screen.findByRole("region", { name: "Git" });
		expect(git).toHaveTextContent("Committing…");
		// The card shows what hooks print as they run.
		await waitFor(() => expect(git).toHaveTextContent("You ran privately"));
		await waitFor(() => expect(git).toHaveTextContent("Committed."), { timeout: 8_000 });
		expect(readChanges.mock.calls.length).toBeGreaterThan(reads);
		expect(screen.queryByRole("textbox", { name: "Commit message" })).toBeNull();
		expect(localStorage.getItem(COMMIT_KEY)).not.toContain("Keep the answer");
	}, 15_000);

	it("keeps the message and says how it failed when a hook turns it down", async () => {
		show();
		const message = await openCommit();
		fireEvent.change(message, { target: { value: "wip" } });
		fireEvent.click(within(panel()).getByRole("button", { name: "Commit and push" }));
		await waitFor(
			() => expect(screen.getByText("The commit didn't go through: exit 1.")).toBeVisible(),
			{ timeout: 8_000 }
		);
		expect(await screen.findByRole("textbox", { name: "Commit message" })).toHaveValue("wip");
		expect(screen.getByText(/say what changed instead/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByRole("region", { name: "Git" })).toBeNull();
	}, 15_000);

	it("leaves a file in conflict out, and says why", async () => {
		const read = readMockChanges({
			of: { kind: "uncommitted" },
			part: { kind: "files" },
			trusted: null,
		});
		if (read.kind !== "files") throw new Error("no files");
		show({
			files: read.changes.files.map((file) =>
				file.path === "src/cache.rs" ? { ...file, conflict: true } : file
			),
		});
		await openCommit();
		expect(within(panel()).getByText("4 of 5 files")).toBeInTheDocument();
		const box = await screen.findByRole("checkbox", { name: "Commit src/cache.rs" });
		expect(box).toHaveAttribute("aria-disabled", "true");
		expect(box).toHaveAttribute("title", "Resolve its conflict first");
		expect(within(panel()).getByText(/can't be committed/)).toBeInTheDocument();
	});

	it("picks from what isn't committed, whatever the pane compared with", async () => {
		const { readChanges } = show();
		fireEvent.click(await button("Branch"));
		expect(await screen.findByText("Compared with origin/main")).toBeInTheDocument();
		await openCommit();
		expect(readChanges.mock.lastCall?.[1].of).toEqual({ kind: "uncommitted" });
		fireEvent.click(await button("Branch"));
		await waitFor(() =>
			expect(screen.queryByRole("textbox", { name: "Commit message" })).toBeNull()
		);
		expect(screen.queryByRole("checkbox")).toBeNull();
	});

	it("says why it can't for an agent in a terminal", async () => {
		show({}, "agent-usage-popover");
		fireEvent.click(await button("Commit"));
		expect(
			await screen.findByText("This agent is in a terminal, so commit and push there.")
		).toBeInTheDocument();
	});
});

describe("Push", () => {
	it("pushes the branch to the one it follows", async () => {
		const { ran } = show();
		fireEvent.click(await button("Push"));
		await waitFor(() => expect(ran()).toHaveLength(1));
		expect(ran()[0]!.command).toMatch(/ push origin usage-cache$/);
	});

	it("asks before it pushes to a branch others start from", async () => {
		const { ran } = show({ branch: "main", upstream: "origin/main" });
		fireEvent.click(await button("Push"));
		const asked = await screen.findByRole("alertdialog", { name: "Push to main?" });
		fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(ran()).toHaveLength(0);
		fireEvent.click(await button("Push"));
		fireEvent.click(
			within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Push" })
		);
		await waitFor(() => expect(ran()).toHaveLength(1));
	});

	it("says it's behind, and runs nothing", async () => {
		const { ran } = show({ behind: 2 });
		fireEvent.click(await button("Push"));
		expect(
			await screen.findByText(/^origin\/usage-cache has 2 commits this branch doesn't/)
		).toBeInTheDocument();
		expect(ran()).toHaveLength(0);
	});

	it("isn't there when the remote has everything", async () => {
		show({ ahead: 0, unpushed: 0 });
		await button("Commit");
		expect(screen.queryByRole("button", { name: "Push" })).toBeNull();
	});
});
