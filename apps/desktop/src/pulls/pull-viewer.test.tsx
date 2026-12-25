// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import type { PullFile } from "@maxhq/shared/bindings";
import { MOCK_REPO, SIGN_IN_MS, SIGNED_IN } from "@maxhq/shared/data/mock-pulls";
import { MAC } from "@maxhq/shared/data/mock-view";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore, shownPullOf } from "@maxhq/shared/ui/store";

import { withHeaders } from "./tabs";
import { DEFAULT_WIDTH, PULL_WIDTH_KEY, pullWidth } from "./width";

afterEach(() => {
	vi.useRealTimers();
	localStorage.clear();
	pullWidth.setState({ width: null });
});

const renderApp = ({ scenario, agent }: { scenario?: string; agent?: string } = {}) => {
	const source = mockSource({
		now: () => NOW,
		tick: false,
		...(scenario ? { scenario } : {}),
	});
	const ui = createUiStore(agent ? { selectedAgent: agent } : {});
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { source, ui };
};

/** Opens PR `number` from the MaxHQ project's Pulls page, and gives its panel. */
const openPull = async (number: number) => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const maxhq = await within(nav).findByRole("region", { name: "MaxHQ" });
	fireEvent.click(await within(maxhq).findByRole("button", { name: /^Pull requests/ }));
	fireEvent.click(await screen.findByRole("button", { name: new RegExp(`^#${number}(?!\\d)`) }));
	return screen.findByRole("complementary", { name: `Pull request #${number}` });
};

const tab = (panel: HTMLElement, name: string) =>
	fireEvent.click(within(panel).getByRole("tab", { name }));

describe("the PR viewer", () => {
	it("lies over a narrow main area, but stays beside an agent that waits for you", async () => {
		const { ui } = renderApp({ agent: "agent-usage-popover" });
		const pull = { key: { repo: MOCK_REPO, number: 142 }, device: MAC };
		act(() => ui.getState().openPull(pull));
		const over = "@max-[680px]/main:absolute";
		const panel = () => screen.findByRole("complementary", { name: "Pull request #142" });
		expect(await panel()).toHaveClass(over);
		act(() => {
			ui.getState().selectAgent("agent-release", false);
			ui.getState().openPull(pull);
		});
		expect(await panel()).not.toHaveClass(over);
	});

	it("shows the PR, and sends you to GitHub until you sign in", async () => {
		renderApp();
		const panel = await openPull(141);
		expect(
			await within(panel).findByRole("heading", {
				name: /Show the week under the 5-hour bar/,
			})
		).toBeInTheDocument();
		expect(within(panel).getByText("sam-reviewer")).toBeInTheDocument();
		expect(within(panel).getByText("usage-week into main")).toBeInTheDocument();
		expect(within(panel).getAllByRole("link", { name: /Open on GitHub/ })[0]).toHaveAttribute(
			"href",
			`https://github.com/${MOCK_REPO}/pull/141`
		);

		const reviews = await within(panel).findByRole("list", { name: "Reviews" });
		expect(within(reviews).getByText("alex-maintainer").parentElement).toHaveTextContent(
			"Approved"
		);
		expect(within(panel).getByText("No conflicts with main.")).toBeInTheDocument();
		expect(
			within(panel).getByText("Sign in to GitHub in Settings to merge here.")
		).toBeInTheDocument();
		expect(within(panel).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
	});

	it("merges the PR at its head after you sign in, with the method you pick", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { source } = renderApp();
		const merge = vi.spyOn(source, "pullAction");
		const panel = await openPull(141);
		await within(panel).findByText("Sign in to GitHub in Settings to merge here.");

		await act(async () => {
			await source.beginGithubSignIn(MAC, null);
			await vi.advanceTimersByTimeAsync(SIGN_IN_MS);
		});
		const approve = await within(panel).findByRole("button", { name: "Approve" });
		expect(approve).toBeEnabled();

		fireEvent.click(within(panel).getByRole("button", { name: "Merge method" }));
		fireEvent.click(
			await screen.findByRole("menuitemradio", { name: /Create a merge commit/ })
		);
		fireEvent.click(
			await within(panel).findByRole("button", { name: "Create a merge commit" })
		);
		expect(await within(panel).findByText("Merged.")).toBeInTheDocument();
		expect(merge).toHaveBeenCalledWith(
			MOCK_REPO,
			141,
			{ action: "merge", method: "merge" },
			expect.any(String)
		);
	});

	it("names what speaks against a merge, and asks before it goes ahead", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const merge = vi.spyOn(source, "pullAction");
		const panel = await openPull(142);
		const merging = await within(panel).findByRole("region", { name: "Merging" });
		expect(merging).toHaveTextContent("2 of 4 checks failing");
		expect(merging).toHaveTextContent("alex-maintainer");
		expect(merging).toHaveTextContent("Asked for changes");

		const button = within(merging).getByRole("button", { name: "Squash and merge" });
		fireEvent.click(button);
		const dialog = await screen.findByRole("alertdialog", {
			name: "Merge pull request #142?",
		});
		expect(dialog).toHaveTextContent(
			"2 of 4 checks are failing. alex-maintainer asked for changes."
		);
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(merge).not.toHaveBeenCalled();

		fireEvent.click(button);
		fireEvent.click(
			within(await screen.findByRole("alertdialog")).getByRole("button", {
				name: "Squash and merge",
			})
		);
		expect(await within(panel).findByText("Merged.")).toBeInTheDocument();
		expect(merge).toHaveBeenCalledOnce();
	});

	it("merges one that's ready with one click", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const merge = vi.spyOn(source, "pullAction");
		const panel = await openPull(141);
		fireEvent.click(await within(panel).findByRole("button", { name: "Squash and merge" }));
		expect(await within(panel).findByText("Merged.")).toBeInTheDocument();
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(merge).toHaveBeenCalledOnce();
	});

	it("keeps what it read, and the method you picked, when a later read fails", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const panel = await openPull(141);
		fireEvent.click(await within(panel).findByRole("button", { name: "Merge method" }));
		fireEvent.click(
			await screen.findByRole("menuitemradio", { name: /Create a merge commit/ })
		);
		const read = vi.spyOn(source, "getPull").mockRejectedValue(new Error("Mac is asleep."));
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		expect(read).toHaveBeenCalled();
		expect(await within(panel).findByRole("alert")).toHaveTextContent(
			"Couldn't read the pull request. Mac is asleep."
		);
		expect(within(panel).getByRole("list", { name: "Reviews" })).toBeInTheDocument();
		expect(
			within(panel).getByRole("button", { name: "Create a merge commit" })
		).toBeInTheDocument();
		read.mockRestore();
		await act(() => vi.advanceTimersByTimeAsync(60_000));
		await waitFor(() => expect(within(panel).queryByRole("alert")).toBeNull());
	});

	it("goes from the checks in the Summary to their tab", async () => {
		renderApp();
		const panel = await openPull(142);
		fireEvent.click(await within(panel).findByRole("button", { name: "Show checks" }));
		expect(await within(panel).findByRole("region", { name: "Failing" })).toBeInTheDocument();
	});

	it("says why a draft can't merge", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { source } = renderApp();
		const panel = await openPull(143);
		await act(async () => {
			await source.beginGithubSignIn(MAC, null);
			await vi.advanceTimersByTimeAsync(SIGN_IN_MS);
		});
		expect(
			await within(panel).findByText("Mark this draft ready for review before merging.")
		).toBeInTheDocument();
		expect(within(panel).getByRole("button", { name: "Squash and merge" })).toBeDisabled();
	});

	it("pages through the files", async () => {
		renderApp();
		const panel = await openPull(145);
		tab(panel, "Files");
		const files = await within(panel).findByRole("list", { name: "Files" });
		expect(within(files).getAllByRole("listitem")).toHaveLength(3);
		fireEvent.click(within(panel).getByRole("button", { name: "Show more files" }));
		expect(await within(panel).findByTitle("crates/daemon/Cargo.toml")).toBeInTheDocument();
		expect(within(files).getAllByRole("listitem")).toHaveLength(5);
		expect(within(panel).getAllByText("GitHub shows no diff for this file.")).toHaveLength(2);
		expect(
			within(panel).queryByRole("button", { name: "Show more files" })
		).not.toBeInTheDocument();
	});

	it("groups the checks by how each stands", async () => {
		renderApp();
		const panel = await openPull(142);
		tab(panel, "Checks");
		const failing = await within(panel).findByRole("region", { name: "Failing" });
		expect(failing).toHaveTextContent("Unit tests");
		expect(within(panel).getByRole("region", { name: "Passing" })).toHaveTextContent("Lint");
		expect(within(panel).queryByRole("region", { name: "Pending" })).not.toBeInTheDocument();
	});

	it("shows the conversation, oldest first", async () => {
		renderApp();
		const panel = await openPull(141);
		tab(panel, "Conversation");
		const comments = await within(panel).findByRole("list", { name: "Comments" });
		const rows = within(comments).getAllByRole("listitem");
		expect(rows).toHaveLength(3);
		expect(rows[0]).toHaveTextContent("Should the week bar hide on Cursor?");
		expect(within(panel).getByRole("link", { name: /Reply on GitHub/ })).toBeInTheDocument();
	});

	const composer = () => document.querySelector("[data-agent-pane] .composer-editor");

	it("puts a failing check and a comment in the message of the PR's agent, as pills", async () => {
		const { source, ui } = renderApp();
		const send = vi.spyOn(source, "sendInput");
		const panel = await openPull(142);
		tab(panel, "Checks");
		const failing = await within(panel).findByRole("region", { name: "Failing" });
		expect(within(failing).getByRole("button", { name: "Add all to message" })).toBeVisible();
		const row = within(failing).getByText("Unit tests").closest("li")!;
		fireEvent.click(within(row).getByRole("button", { name: "Add to message" }));
		await waitFor(() => expect(composer()).toHaveTextContent("Unit tests failed on #142"));
		// It went to the agent, and the PR came along.
		expect(ui.getState()).toMatchObject({
			pullsOf: null,
			selectedAgent: "agent-weekly-report",
		});

		const beside = screen.getByRole("complementary", { name: "Pull request #142" });
		tab(beside, "Conversation");
		const comments = await within(beside).findByRole("list", { name: "Comments" });
		const [line] = within(comments).getAllByRole("listitem");
		fireEvent.click(within(line!).getByRole("button", { name: "Add to message" }));
		await waitFor(() => expect(composer()).toHaveTextContent("alex-maintainer on reset.ts:4"));
		expect(composer()).not.toHaveTextContent("fails when the clock");
		expect(send).not.toHaveBeenCalled();
	});

	it("asks which agent when several are linked", async () => {
		const { ui } = renderApp();
		const panel = await openPull(145);
		tab(panel, "Conversation");
		fireEvent.click(await within(panel).findByRole("button", { name: "Add to message" }));
		const menu = await screen.findByRole("menu");
		expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
		fireEvent.click(within(menu).getByRole("menuitem", { name: "Release checklist" }));
		expect(ui.getState().selectedAgent).toBe("agent-release");
		expect(shownPullOf(ui.getState())?.key.number).toBe(145);
	});

	it("stays beside the agent it was opened from", async () => {
		const { ui } = renderApp({ agent: "agent-usage-popover" });
		const chips = await screen.findByRole("group", { name: "Pull requests" });
		fireEvent.click(within(chips).getByRole("button", { name: /^Pull request 142,/ }));
		await screen.findByRole("complementary", { name: "Pull request #142" });
		act(() => ui.getState().selectAgent("agent-release", false));
		expect(screen.queryByRole("complementary", { name: "Pull request #142" })).toBeNull();
		act(() => ui.getState().selectAgent("agent-usage-popover", false));
		expect(
			screen.getByRole("complementary", { name: "Pull request #142" })
		).toBeInTheDocument();
	});

	it("gets wider by its edge, and keeps that", async () => {
		renderApp();
		const panel = await openPull(141);
		const edge = within(panel).getByRole("separator", { name: "Resize the pull request" });
		expect(edge).toHaveAttribute("aria-valuenow", String(DEFAULT_WIDTH));
		fireEvent.pointerDown(edge, { button: 0, pointerId: 1, clientX: 600 });
		fireEvent.pointerMove(window, { pointerId: 1, clientX: 500 });
		fireEvent.pointerUp(window, { pointerId: 1, clientX: 500 });
		expect(edge).toHaveAttribute("aria-valuenow", String(DEFAULT_WIDTH + 100));
		expect(localStorage.getItem(PULL_WIDTH_KEY)).toBe(String(DEFAULT_WIDTH + 100));
		fireEvent.keyDown(edge, { key: "ArrowRight" });
		expect(edge).toHaveAttribute("aria-valuenow", String(DEFAULT_WIDTH + 84));
		fireEvent.doubleClick(edge);
		expect(edge).toHaveAttribute("aria-valuenow", String(DEFAULT_WIDTH));
		expect(localStorage.getItem(PULL_WIDTH_KEY)).toBeNull();
	});

	it("closes with its button and with Escape", async () => {
		const { ui } = renderApp();
		const panel = await openPull(141);
		fireEvent.click(within(panel).getByRole("button", { name: "Close the pull request" }));
		expect(shownPullOf(ui.getState())).toBeNull();
		expect(panel).not.toBeInTheDocument();

		fireEvent.click(await screen.findByRole("button", { name: /^#142(?!\d)/ }));
		await screen.findByRole("complementary", { name: "Pull request #142" });
		fireEvent.keyDown(window, { key: "Escape" });
		expect(shownPullOf(ui.getState())).toBeNull();
	});
});

describe("withHeaders", () => {
	const file = (status: PullFile["status"]): PullFile & { patch: string } => ({
		path: "src/a.ts",
		status,
		additions: 1,
		deletions: 0,
		patch: "@@ -0,0 +1 @@\n+a",
	});

	it("names the file on both sides, or /dev/null for an added or deleted one", () => {
		expect(withHeaders(file("modified"))).toBe(
			"--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1 @@\n+a"
		);
		expect(withHeaders(file("added")).split("\n")[0]).toBe("--- /dev/null");
		expect(withHeaders(file("removed")).split("\n")[1]).toBe("+++ /dev/null");
	});
});
