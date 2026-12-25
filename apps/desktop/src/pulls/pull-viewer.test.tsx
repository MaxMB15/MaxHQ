// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DiffComments } from "@/agent-view/diff-view";
import App from "@/App";
import { mockSource } from "@/data/mock-source";
import type { PullFile } from "@maxhq/shared/bindings";
import { MOCK_REPO, SIGN_IN_MS, SIGNED_IN } from "@maxhq/shared/data/mock-pulls";
import { MAC } from "@maxhq/shared/data/mock-view";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore, shownPullOf } from "@maxhq/shared/ui/store";

import { REVIEW_KEY } from "./line-notes";
import { withHeaders } from "./tabs";
import { DEFAULT_WIDTH, PULL_WIDTH_KEY, pullWidth } from "./width";

// The highlighted diff needs a worker, so a button stands in for its lines.
vi.mock("@/agent-view/pierre-diff", () => ({
	default: ({ comments }: { comments?: DiffComments }) =>
		comments ? (
			<div>
				<button
					type="button"
					onClick={() =>
						comments.onSelect({ side: "new", line: 4 }, { side: "new", line: 3 })
					}
				>
					Pick lines
				</button>
				{comments.notes.map(({ key }) => (
					<div key={key}>{comments.renderNote(key)}</div>
				))}
			</div>
		) : null,
}));

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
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

	it("has the forge wait for checks when only they stand in the way", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(145);
		fireEvent.click(
			await within(panel).findByRole("button", {
				name: "Merge these commits when checks pass",
			})
		);
		expect(await within(panel).findByText(/^On, once its checks pass: /)).toHaveTextContent(
			"Squash and merge, set by example-user"
		);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		fireEvent.click(within(panel).getByRole("button", { name: "Turn off" }));
		expect(
			await within(panel).findByRole("button", {
				name: "Merge these commits when checks pass",
			})
		).toBeEnabled();
		expect(act.mock.calls.map(([, , action]) => action)).toEqual([
			{ action: "auto_merge", method: "squash" },
			{ action: "auto_merge", method: null },
		]);
	});

	it("says when new commits turned a merge off, until you turn it on for them", async () => {
		renderApp({ scenario: SIGNED_IN.id });
		const panel = await openPull(145);
		const off = "New commits arrived, so MaxHQ turned merging off. Turn it on again?";
		expect(await within(panel).findByText(off)).toBeInTheDocument();
		const again = "Merge these commits when checks pass";
		expect(
			within(panel).getByText(/^New commits turn it off, usually within 10 seconds/)
		).toBeInTheDocument();
		fireEvent.click(within(panel).getByRole("button", { name: again }));
		expect(await within(panel).findByText(/^On, once its checks pass: /)).toBeInTheDocument();
		expect(within(panel).queryByText(off)).toBeNull();
		expect(
			within(panel).getByText(/^New commits turn it off, usually within 10 seconds/)
		).toBeInTheDocument();
	});

	it("still merges now when you ask it to, after a question", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(145);
		await within(panel).findByRole("button", { name: "Merge these commits when checks pass" });
		fireEvent.click(within(panel).getByRole("button", { name: "Merge method" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Merge now instead…" }));
		expect(await screen.findByRole("alertdialog")).toHaveTextContent(
			"2 of 4 checks are still running."
		);
		expect(act).not.toHaveBeenCalled();
	});

	it("runs one failed check again, or all of them", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(142);
		tab(panel, "Checks");
		fireEvent.click(await within(panel).findByRole("button", { name: "Run Unit tests again" }));
		expect(
			await within(panel).findByText("Started again. It can take a moment to show here.")
		).toBeInTheDocument();
		expect(await within(panel).findByRole("region", { name: "Pending" })).toHaveTextContent(
			"Unit tests"
		);
		fireEvent.click(within(panel).getByRole("button", { name: "Re-run failed" }));
		await waitFor(() =>
			expect(within(panel).queryByRole("region", { name: "Failing" })).toBeNull()
		);
		expect(act.mock.calls.map(([, , action]) => action)).toEqual([
			{ action: "rerun", check: "job/9201" },
			{ action: "rerun", check: null },
		]);
	});

	it("says what the GitHub App lacks to run a check again", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const read = source.pullChecks;
		vi.spyOn(source, "pullChecks").mockImplementation(async (...asked) => {
			const answer = await read(...asked);
			if (answer.status !== "ok" || answer.data.status !== "pull_checks") return answer;
			const checks = answer.data.checks.map((check) =>
				check.rerun ? { ...check, rerun: { state: "needs_permission" as const } } : check
			);
			return { status: "ok", data: { ...answer.data, checks } };
		});
		const panel = await openPull(142);
		tab(panel, "Checks");
		expect(
			await within(panel).findByText(/set Actions to Read and write on your GitHub App/)
		).toBeInTheDocument();
		expect(within(panel).queryByRole("button", { name: /again$/ })).toBeNull();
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

	it("links to its page on GitHub once, and to its files there from Files", async () => {
		renderApp();
		const panel = await openPull(141);
		const links = () => within(panel).getAllByRole("link", { name: "Open on GitHub" });
		expect(links()[0]!.getAttribute("href")).toMatch(/\/pull\/141$/);
		tab(panel, "Files");
		await within(panel).findByRole("list", { name: "Files" });
		expect(links()).toHaveLength(1);
		expect(links()[0]!.getAttribute("href")).toMatch(/\/pull\/141\/files$/);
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

	it("replies in a thread and resolves it as you", async () => {
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(142);
		tab(panel, "Conversation");
		const where = "apps/desktop/src/usage/reset.ts:4";
		const thread = within((await within(panel).findByTitle(where)).closest("li")!);
		fireEvent.click(await thread.findByRole("button", { name: "Reply" }));
		const field = thread.getByRole("textbox", { name: "Your reply" });
		expect(thread.getByRole("button", { name: "Send" })).toBeDisabled();
		fireEvent.change(field, { target: { value: "Fixed." } });
		fireEvent.click(thread.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(thread.queryByRole("textbox")).toBeNull());
		expect(thread.getByText("Fixed.")).toBeInTheDocument();

		fireEvent.click(thread.getByRole("button", { name: "Resolve" }));
		expect(await thread.findByText("Resolved")).toBeInTheDocument();
		await waitFor(() => expect(thread.queryByText("Fixed.")).toBeNull());
		fireEvent.click(thread.getByRole("button", { name: where }));
		expect(thread.getByRole("button", { name: "Open again" })).toBeInTheDocument();
		expect(act.mock.calls.map(([, , action]) => action)).toEqual([
			{ action: "comment", thread: "thread-7101", body: "Fixed." },
			{ action: "resolve", thread: "thread-7101", resolved: true },
		]);
	});

	it("sends a review with a comment on lines, and drops it once it went", async () => {
		vi.stubGlobal("Worker", class {});
		const { source } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(142);
		tab(panel, "Files");
		const path = "apps/desktop/src/usage/reset.ts";
		const file = within((await within(panel).findByTitle(path)).closest("li")!);
		fireEvent.click(await file.findByRole("button", { name: "Pick lines" }));
		fireEvent.change(file.getByRole("textbox", { name: "Comment on lines 3 to 4" }), {
			target: { value: "Say why." },
		});
		fireEvent.click(file.getByRole("button", { name: "Comment" }));
		expect(localStorage.getItem(REVIEW_KEY)).toContain("Say why.");

		const bar = within(within(panel).getByRole("region", { name: "Review" }));
		expect(bar.getByText("1 comment on a line")).toBeInTheDocument();
		fireEvent.click(bar.getByRole("button", { name: "Finish the review" }));
		// It's your own PR, which GitHub lets you only comment on.
		expect(bar.getByRole("button", { name: "Approve" })).toBeDisabled();
		expect(bar.getByRole("button", { name: "Request changes" })).toBeDisabled();
		fireEvent.click(bar.getByRole("button", { name: "Send" }));
		expect(await bar.findByText("Review sent.")).toBeInTheDocument();
		expect(file.queryByText("Say why.")).toBeNull();
		expect(localStorage.getItem(REVIEW_KEY)).not.toContain("Say why.");
		expect(act.mock.calls.map(([, , action]) => action)).toEqual([
			{
				action: "review",
				verdict: "comment",
				body: "",
				lines: [
					{
						path,
						start: { side: "new", line: 3 },
						end: { side: "new", line: 4 },
						body: "Say why.",
					},
				],
			},
		]);
	});

	it("asks for changes in words, and keeps them while you look elsewhere", async () => {
		const { source, ui } = renderApp({ scenario: SIGNED_IN.id });
		const act = vi.spyOn(source, "pullAction");
		const panel = await openPull(141);
		const bar = within(await within(panel).findByRole("region", { name: "Review" }));
		fireEvent.click(bar.getByRole("button", { name: "Comment or review" }));
		const field = () => bar.getByRole("textbox", { name: "Your review" });
		fireEvent.change(field(), { target: { value: "Not yet." } });
		fireEvent.keyDown(field(), { key: "Escape" });
		// Esc closed the form and not the PR.
		expect(shownPullOf(ui.getState())?.key.number).toBe(141);
		fireEvent.click(bar.getByRole("button", { name: "Finish the review" }));
		expect(field()).toHaveValue("Not yet.");
		fireEvent.click(bar.getByRole("button", { name: "Request changes" }));
		fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
		expect(await bar.findByText("Review sent.")).toBeInTheDocument();
		expect(within(panel).getByRole("region", { name: "Merging" })).toHaveTextContent(
			"Asked for changes"
		);
		expect(act.mock.calls.map(([, , action]) => action)).toEqual([
			{ action: "review", verdict: "request_changes", body: "Not yet.", lines: [] },
		]);
	});

	it("takes no review without a sign-in", async () => {
		renderApp();
		const panel = await openPull(142);
		await within(panel).findByRole("region", { name: "Merging" });
		expect(within(panel).queryByRole("region", { name: "Review" })).toBeNull();
		tab(panel, "Conversation");
		await within(panel).findByRole("list", { name: "Comments" });
		expect(within(panel).queryByRole("button", { name: "Reply" })).toBeNull();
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

	it("takes the room a wide window has, and says how wide it shows", async () => {
		const shown = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(690);
		renderApp();
		const panel = await openPull(141);
		const edge = within(panel).getByRole("separator", { name: "Resize the pull request" });
		expect(edge).toHaveAttribute("aria-valuenow", "690");
		expect(panel.style.getPropertyValue("--beside")).toBe("min(760px, 46%)");
		shown.mockRestore();
	});

	it("gets wider by its edge, and keeps that", async () => {
		vi.stubGlobal("innerWidth", 1600);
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
