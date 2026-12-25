// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { ConfirmHost } from "@/components/confirm";
import { mockSource } from "@/data/mock-source";
import { press } from "@/test/keys";
import type { Changes, ChangesAsk, OpenedPull, PullLink } from "@maxhq/shared/bindings";
import { readMockChanges } from "@maxhq/shared/data/mock-changes";
import { DEVBOX_LOCAL_AGENT, OPENROUTER_AGENT } from "@maxhq/shared/data/mock-local-models";
import { SIGNED_IN } from "@maxhq/shared/data/mock-pulls";
import type { DataSource } from "@maxhq/shared/data/source";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";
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

const opened = (over: Partial<OpenedPull> = {}): OpenedPull => ({
	pull: { repo: "owner/repo", number: 146 },
	url: "https://github.com/owner/repo/pull/146",
	existing: false,
	link_problem: null,
	...over,
});

const show = (
	over: Partial<Changes> = {},
	agent = OPENROUTER_AGENT,
	pulls: readonly PullLink[] = [],
	scenario = SIGNED_IN.id
) => {
	const sample = mockSource({ now: () => NOW, tick: false, scenario });
	const sessionRun = vi.fn<DataSource["sessionRun"]>(sample.sessionRun);
	const openTerminal = vi.fn<DataSource["openTerminal"]>(sample.openTerminal);
	const readChanges = vi.fn(async (_agent: string, ask: ChangesAsk) => {
		const read = readMockChanges(ask);
		return read.kind === "files" ? { ...read, changes: { ...read.changes, ...over } } : read;
	});
	const openPull = vi.fn<DataSource["openPull"]>(async () => opened());
	const source: DataSource = {
		...sample,
		sessionRun,
		openTerminal,
		readChanges,
		openPull,
		snapshot: async () => {
			const view = await sample.snapshot();
			return {
				...view,
				entities: view.entities.map((entity) =>
					entity.entity === "agent" && entity.id === agent && pulls.length > 0
						? { ...entity, pulls: [...pulls] }
						: entity
				),
			};
		},
	};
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
	return { ran, readChanges, openPull };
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
		expect(JSON.parse(localStorage.getItem(COMMIT_KEY)!)).toMatchObject({
			[OPENROUTER_AGENT]: { message: "" },
		});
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
		expect(screen.queryByRole("button", { name: "Ask the agent to commit" })).toBeNull();
	});

	it("has the agent do it where MaxHQ can't, through your message", async () => {
		show({}, DEVBOX_LOCAL_AGENT);
		fireEvent.click(await button("Commit"));
		expect(
			await screen.findByText(/^MaxHQ runs no commands in containers yet/)
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Ask the agent to commit" }));
		expect(quoteInbox.take(DEVBOX_LOCAL_AGENT)).toEqual([
			{ text: "Commit your changes with a message that says what they do.", focus: true },
		]);
	});

	it("isn't offered when everything is committed", async () => {
		show({ files: [], files_total: 0 });
		expect(await button("Commit")).toBeDisabled();
		expect(await button("Commit")).toHaveAttribute("title", "Everything is committed.");
	});

	it("closes with Escape, and keeps the message", async () => {
		show();
		const message = await openCommit();
		expect(await screen.findByRole("button", { name: "Commit", expanded: true })).toBeVisible();
		fireEvent.change(message, { target: { value: "Keep it" } });
		fireEvent.keyDown(message, { key: "Escape" });
		expect(screen.queryByRole("textbox", { name: "Commit message" })).toBeNull();
		expect(await button("Commit")).toHaveFocus();
		expect(await openCommit()).toHaveValue("Keep it");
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

describe("Open PR", () => {
	const pushed = { ahead: 0, unpushed: 0 };
	const fill = async (name: string, value: string) =>
		fireEvent.change(await screen.findByRole("textbox", { name }), { target: { value } });

	it("opens one with what the form says", async () => {
		const { openPull, ran } = show(pushed);
		fireEvent.click(await button("Open PR"));
		expect(openPull).not.toHaveBeenCalled();
		expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue("Usage cache");
		expect(screen.getByText("Opens under your name on GitHub")).toBeInTheDocument();
		expect(screen.getByText(/^5 files aren't committed/)).toBeInTheDocument();
		await fill("Title", "Keep the answer");
		await fill("Description", "It's asked on every redraw.");
		fireEvent.change(screen.getByRole("combobox", { name: "Into which branch" }), {
			target: { value: "dev" },
		});
		fireEvent.click(screen.getByRole("checkbox", { name: "Draft" }));
		const form = screen.getByRole("region", { name: "Open PR" });
		fireEvent.click(within(form).getByRole("button", { name: "Open PR" }));
		expect(await screen.findByText(/^Opened PR #\d+\.$/)).toBeInTheDocument();
		expect(openPull).toHaveBeenCalledExactlyOnceWith(OPENROUTER_AGENT, {
			head: "usage-cache",
			base: "dev",
			title: "Keep the answer",
			body: "It's asked on every redraw.",
			draft: true,
		});
		expect(ran()).toHaveLength(0);
		expect(screen.queryByRole("region", { name: "Open PR" })).toBeNull();
	});

	it("never opens one on a plain Return, which goes from the title to the description", async () => {
		const { openPull, ran } = show(pushed);
		fireEvent.click(await button("Open PR"));
		const title = await screen.findByRole("textbox", { name: "Title" });
		expect(title).toHaveFocus();
		press("Enter", { repeat: true });
		expect(title).toHaveFocus();
		press("Enter");
		expect(screen.getByRole("textbox", { name: "Description" })).toHaveFocus();
		title.focus();
		await fill("Title", "Keep the answer");
		expect(openPull).not.toHaveBeenCalled();
		expect(ran()).toHaveLength(0);
		press("Enter", { metaKey: true });
		await waitFor(() => expect(openPull).toHaveBeenCalledOnce());
		expect(openPull.mock.calls[0]?.[1]).toMatchObject({ title: "Keep the answer" });
	});

	it("shows what the branch adds to the base you pick, and takes the focus", async () => {
		const { readChanges } = show(pushed);
		fireEvent.click(await button("Open PR"));
		expect(await screen.findByRole("textbox", { name: "Title" })).toHaveFocus();
		expect(await screen.findByText("Compared with origin/main")).toBeInTheDocument();
		fireEvent.change(screen.getByRole("combobox", { name: "Into which branch" }), {
			target: { value: "dev" },
		});
		expect(readChanges.mock.lastCall?.[1].of).toEqual({ kind: "branch", base: "origin/dev" });
		expect(screen.getByRole("combobox", { name: "Into which branch" })).toHaveValue("dev");
	});

	it("asks for a sign-in before it pushes anything", async () => {
		const { openPull, ran } = show({}, OPENROUTER_AGENT, [], "connected");
		fireEvent.click(await button("Open PR"));
		const form = await screen.findByRole("region", { name: "Open PR" });
		expect(form).toHaveTextContent("Sign in to GitHub in Settings to open pull requests here.");
		expect(within(form).queryByRole("button", { name: "Push and open PR" })).toBeNull();
		fireEvent.submit(form.querySelector("form")!);
		fireEvent.click(within(form).getByRole("button", { name: "Sign in to GitHub" }));
		expect(ran()).toHaveLength(0);
		expect(openPull).not.toHaveBeenCalled();
	});

	it("shows the one that's open for this branch in the button's place", async () => {
		const link = {
			key: { repo: "owner/repo", number: 12 },
			source: "you",
			at: NOW,
			snapshot: { title: "Keep it", state: "open", head: "usage-cache", checks: "none" },
		} as unknown as PullLink;
		show(pushed, OPENROUTER_AGENT, [link]);
		expect(
			await screen.findByRole("button", { name: /^Pull request 12, Keep it/ })
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Open PR" })).toBeNull();
	});

	it("pushes first when commits wait", async () => {
		const { openPull, ran } = show();
		fireEvent.click(await button("Open PR"));
		fireEvent.click(await button("Push and open PR"));
		await waitFor(() => expect(ran()).toHaveLength(1));
		expect(openPull).not.toHaveBeenCalled();
		await waitFor(() => expect(openPull).toHaveBeenCalledOnce(), { timeout: 8_000 });
		expect(await screen.findByText(/^Pushed\. Opened PR #\d+\.$/)).toBeInTheDocument();
	}, 15_000);

	it("shows why the forge refused, and keeps the form", async () => {
		const { openPull } = show(pushed);
		openPull.mockRejectedValue(new Error("No commits between main and usage-cache"));
		fireEvent.click(await button("Open PR"));
		await fill("Title", "Keep the answer");
		const form = screen.getByRole("region", { name: "Open PR" });
		fireEvent.click(within(form).getByRole("button", { name: "Open PR" }));
		expect(
			await screen.findByText("No commits between main and usage-cache")
		).toBeInTheDocument();
		expect(await screen.findByRole("textbox", { name: "Title" })).toHaveValue(
			"Keep the answer"
		);
	});

	it("says it's open when only the link to the agent failed", async () => {
		const { openPull } = show(pushed);
		openPull.mockResolvedValue(opened({ existing: true, link_problem: "The agent is gone." }));
		fireEvent.click(await button("Open PR"));
		const form = await screen.findByRole("region", { name: "Open PR" });
		fireEvent.click(within(form).getByRole("button", { name: "Open PR" }));
		expect(
			await screen.findByText(
				"PR #146 was open already. It isn't linked to this agent: The agent is gone."
			)
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "PR #146" })).toBeEnabled();
	});

	it("isn't offered on a branch others start from", async () => {
		show({ ...pushed, branch: "main", upstream: "origin/main" });
		await button("Commit");
		expect(screen.queryByRole("button", { name: "Open PR" })).toBeNull();
	});
});
