// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// An agent in a git worktree of its own, from the form to its deletion.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { TRUST_KEY, WORKTREE_TRUST_KEY } from "@/changes/state";
import { mockSource } from "@/data/mock-source";
import { AUTO_CONSENT_KEY } from "@/settings/auto-consent";
import { type Entity, type ProjectWorktrees, WORKTREES_SINCE } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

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

const SWITCH = "In its own worktree";

const renderApp = (wrap = (source: DataSource) => source) => {
	localStorage.setItem(AUTO_CONSENT_KEY, "confirmed");
	const source = wrap(mockSource({ now: () => NOW, tick: false, stepMs: 1 }));
	const ui = createUiStore();
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	return { source, ui, start: vi.spyOn(source, "startAgent") };
};

const form = () => screen.getByRole("dialog", { name: "New agent" });
const openForm = async (project: string) => {
	fireEvent.click(await screen.findByRole("button", { name: `New agent in ${project}` }));
	return form();
};
const toggle = () => within(form()).findByRole("switch", { name: SWITCH });
const field = (name: string) => within(form()).getByRole("combobox", { name });
// Types in a field, then closes its suggestions, which hide the rest of
// the form from screen readers while they show.
const type = async (name: string, value: string) => {
	const input = field(name);
	fireEvent.input(input, { target: { value }, inputType: "insertText" });
	await waitFor(() => {
		if (input.getAttribute("aria-expanded") === "true")
			fireEvent.keyDown(input, { key: "Escape" });
		field("Starts from");
	});
};
const submit = () => fireEvent.click(within(form()).getByRole("button", { name: /Start agent/ }));
const press = (element: HTMLElement) => {
	fireEvent.pointerDown(element, { pointerType: "mouse" });
	fireEvent.click(element);
};
const pick = async (label: string, text: string) => {
	fireEvent.click(within(form()).getByRole("combobox", { name: new RegExp(`^${label},`) }));
	const options = await screen.findAllByRole("option");
	press(options.find((option) => option.textContent?.includes(text))!);
};

/** Starts "Fix the login" in a worktree of MaxHQ's checkout on the Mac, and waits for its pane. */
const startInWorktree = async (source: DataSource, setup: string | null, first = "Go") => {
	const kit: ProjectWorktrees = { copy: [], setup };
	await source.setProjectWorktrees("dev-mac", "proj-maxhq", kit);
	await openForm("MaxHQ");
	fireEvent.click(await toggle());
	fireEvent.change(within(form()).getByRole("textbox", { name: "Title" }), {
		target: { value: "Fix the login" },
	});
	fireEvent.change(within(form()).getByRole("textbox", { name: "First message" }), {
		target: { value: first },
	});
	submit();
	await screen.findByRole("heading", { level: 1, name: "Fix the login" });
};

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("the form's worktree switch", () => {
	it("is off until you turn it on, then says what it starts from and where it goes", async () => {
		const { start } = renderApp();
		await openForm("MaxHQ");
		expect(await toggle()).not.toBeChecked();
		expect(within(form()).queryByRole("combobox", { name: "Branch" })).toBeNull();

		fireEvent.click(await toggle());
		expect(field("Branch")).toHaveAttribute("placeholder", "A new maxhq/ branch");
		// An agent in the folder knows what its branch left.
		await waitFor(() =>
			expect(field("Starts from")).toHaveAttribute("placeholder", "origin/main")
		);
		expect(
			within(form()).getByText(
				"The worktree goes in ~/.maxhq/worktrees. Files git ignores stay behind, but for .env, .env.*, .envrc and .dev.vars."
			)
		).toBeInTheDocument();

		await type("Branch", "fix/login");
		await type("Starts from", "origin/dev");
		submit();
		await waitFor(() => expect(start).toHaveBeenCalledOnce());
		expect(start.mock.calls[0]![0]).toMatchObject({
			place: { type: "workspace", workspace: "ws-mac-maxhq" },
			branch: null,
			worktree: { branch: "fix/login", base: "origin/dev", trusted: null },
		});
	});

	it("starts nothing new from a branch that's there", async () => {
		const { start } = renderApp();
		await openForm("MaxHQ");
		fireEvent.click(await toggle());
		await waitFor(() =>
			expect(field("Starts from")).toHaveAttribute("placeholder", "origin/main")
		);
		await type("Starts from", "v1.0");
		await type("Branch", "usage-week");
		await waitFor(() => expect(field("Starts from")).toBeDisabled());
		expect(field("Starts from")).toHaveAttribute("placeholder", "That branch, as it is");
		expect(within(form()).getByText(/hasn't fetched it yet/)).toBeInTheDocument();
		submit();
		await waitFor(() => expect(start).toHaveBeenCalledOnce());
		expect(start.mock.calls[0]![0].worktree).toEqual({
			branch: "usage-week",
			base: null,
			trusted: null,
		});
	});

	it("says what's wrong with what it starts from", async () => {
		renderApp();
		await openForm("MaxHQ");
		fireEvent.click(await toggle());
		await type("Starts from", "a b");
		expect(within(form()).getByRole("status")).toHaveTextContent(
			"a b can't be a branch, a tag or a commit."
		);
		expect(field("Starts from")).toHaveAttribute("aria-invalid", "true");
	});

	it("shows for a folder in a git checkout, and not for another or a container", async () => {
		const { start } = renderApp();
		await openForm("MaxHQ");
		await toggle();
		await pick("Runs on", "mhq-maxhq container");
		expect(within(form()).queryByRole("switch", { name: SWITCH })).toBeNull();

		await pick("Project", "Use a local folder");
		const folder = within(form()).getByRole("textbox", { name: "Folder" });
		const checkout = "/Users/me/Code/Github/Multi/Comet/src";
		fireEvent.change(folder, { target: { value: checkout } });
		fireEvent.click(await toggle());
		fireEvent.change(folder, { target: { value: "/Users/me/Code/scratch" } });
		await waitFor(() =>
			expect(within(form()).queryByRole("switch", { name: SWITCH })).toBeNull()
		);
		submit();
		await waitFor(() => expect(start).toHaveBeenCalledOnce());
		expect(start.mock.calls[0]![0].worktree).toBeUndefined();
	});

	it("is grayed out on a maxd too old to make one, with why", async () => {
		renderApp((source) => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity =>
					e.entity === "device_link" ? { ...e, protocol: WORKTREES_SINCE - 1 } : e
				);
				return { ...snapshot, entities };
			},
		}));
		await openForm("MaxHQ");
		expect(await toggle()).toHaveAttribute("data-disabled");
		expect(
			within(form()).getByText("Mac's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
	});
});

describe("a repository whose own git settings name programs", () => {
	const question = () => screen.findByRole("alertdialog");

	it("shows them and starts nothing until you say so, then remembers it", async () => {
		const changes = JSON.stringify({ w1: "yes to showing changes" });
		localStorage.setItem(TRUST_KEY, changes);
		const { start } = renderApp();
		await openForm("Comet");
		fireEvent.click(await toggle());
		submit();
		const asked = await question();
		expect(asked).toHaveTextContent("Making the worktree can run programs");
		expect(asked).toHaveTextContent("outside the agent's sandbox");
		const settings = within(asked).getByRole("list", { name: "Git settings" });
		expect(within(settings).getAllByRole("listitem")[0]).toHaveTextContent(
			"filter.assets.smudge = ./scripts/assets.sh fetch %f"
		);
		fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
		expect(form()).toBeInTheDocument();
		expect(start).toHaveBeenCalledOnce();

		submit();
		fireEvent.click(within(await question()).getByRole("button", { name: "Start anyway" }));
		await waitFor(() => expect(start).toHaveBeenCalledTimes(3));
		const token = start.mock.calls[2]![0].worktree!.trusted;
		expect(token).not.toBeNull();
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "New agent" })).toBeNull());

		// The next one from that checkout starts in a worktree again, and
		// sends your yes along.
		await openForm("Comet");
		expect(await toggle()).toBeChecked();
		submit();
		await waitFor(() => expect(start).toHaveBeenCalledTimes(4));
		expect(start.mock.calls[3]![0].worktree!.trusted).toBe(token);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		// The Changes pane asks about other settings, and keeps its own yes.
		expect(localStorage.getItem(TRUST_KEY)).toBe(changes);
		expect(Object.values(JSON.parse(localStorage.getItem(WORKTREE_TRUST_KEY)!))).toEqual([
			token,
		]);
	});
});

describe("the worktree's setup command", () => {
	const line = () => document.querySelector("[data-worktree-setup]");

	it("shows while it runs, with the messages that wait, and lets the agent go ahead", async () => {
		const { source } = renderApp();
		const startNow = vi.spyOn(source, "startNow");
		await startInWorktree(source, "pnpm dev", "Fix the redirect");
		expect(
			await screen.findByText(
				"Setting up the worktree with pnpm dev. The agent starts after."
			)
		).toBeInTheDocument();
		const queue = await screen.findByRole("list", { name: "Queued messages" });
		expect(queue).toHaveTextContent("Fix the redirect");
		expect(queue).toHaveTextContent("Waits for the worktree's setup command");
		expect(queue).not.toHaveTextContent("memory");
		expect(await screen.findByRole("button", { name: "Show output" })).toBeEnabled();

		fireEvent.click(screen.getByRole("button", { name: "Start now" }));
		await waitFor(() => expect(line()).toBeNull());
		expect(startNow).toHaveBeenCalledOnce();
		await waitFor(() =>
			expect(screen.queryByRole("list", { name: "Queued messages" })).toBeNull()
		);
	});

	it("says quietly that it failed, until you dismiss it", async () => {
		const { source } = renderApp();
		await startInWorktree(source, "no-such-command");
		const failed = "The worktree's setup command failed: no-such-command";
		expect(await screen.findByText(failed)).toBeInTheDocument();
		const shown = line() as HTMLElement;
		expect(within(shown).getByRole("button", { name: "Show output" })).toBeEnabled();
		expect(within(shown).queryByRole("button", { name: "Start now" })).toBeNull();
		fireEvent.click(within(shown).getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByText(failed)).toBeNull();
	});
});

describe("an agent in a worktree", () => {
	const deleteIt = async (tick: boolean) => {
		fireEvent.contextMenu(
			await within(screen.getByRole("navigation", { name: "Agents" })).findByRole("option", {
				name: /Fix the login/,
			})
		);
		fireEvent.click(
			within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Delete" })
		);
		const asked = await screen.findByRole("alertdialog");
		const box = within(asked).getByRole("checkbox", { name: "Delete its worktree too" });
		expect(box).not.toBeChecked();
		if (tick) fireEvent.click(box);
		fireEvent.click(within(asked).getByRole("button", { name: "Delete" }));
		await waitFor(() =>
			expect(screen.queryByRole("heading", { name: "Fix the login" })).toBeNull()
		);
	};

	it("shows the worktree's folder and what it was made from", async () => {
		const { source } = renderApp();
		await startInWorktree(source, null);
		expect(
			screen.getByTitle(
				/^~\/\.maxhq\/worktrees\/MaxAIManager\/.+, a worktree of \/Users\/me\/Code\/Github\/Multi\/MaxAIManager$/
			)
		).toBeInTheDocument();
	});

	it("keeps its worktree when you delete it, unless you tick the box", async () => {
		const { source } = renderApp();
		const remove = vi.spyOn(source, "deleteAgent");
		await startInWorktree(source, null);
		await deleteIt(false);
		expect(remove.mock.calls[0]).toHaveLength(1);
		expect(screen.queryByText(/its worktree stays/)).toBeNull();
	});

	it("says why a worktree stayed and where it is, once the agent is gone", async () => {
		const { source } = renderApp();
		const remove = vi.spyOn(source, "deleteAgent");
		await startInWorktree(source, null);
		await deleteIt(true);
		expect(remove.mock.calls[0]).toEqual([expect.any(String), true]);
		const kept = await screen.findByText(
			'Deleted "Fix the login", but its worktree stays. It has changes or commits that aren\'t pushed.'
		);
		expect(screen.getByText(/^~\/\.maxhq\/worktrees\/MaxAIManager\//)).toBeInTheDocument();
		const notice = kept.closest<HTMLElement>("[role=status]")!;
		fireEvent.click(within(notice).getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByText(/its worktree stays/)).toBeNull();
	});

	it("closes its pane as soon as it's gone, while its worktree still goes", async () => {
		let answer = () => {};
		const { source } = renderApp((mock) => ({
			...mock,
			deleteAgent: async (agent, worktree) => {
				const result = await mock.deleteAgent(agent, worktree);
				await new Promise<void>((resolve) => (answer = resolve));
				return result;
			},
		}));
		await startInWorktree(source, null);
		await deleteIt(true);
		expect(screen.queryByText(/This agent isn't here/)).toBeNull();
		expect(screen.queryByText(/its worktree stays/)).toBeNull();
		answer();
		expect(await screen.findByText(/its worktree stays/)).toBeInTheDocument();
	});
});
