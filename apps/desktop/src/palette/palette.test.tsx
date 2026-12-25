// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { stopClock } from "@/test/keys";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

import { RECENT_KEY } from "./recent";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

const start = async () => {
	const ui = createUiStore();
	const source = mockSource({ now: () => NOW, tick: false });
	const setInbox = vi.spyOn(source, "setInbox");
	const search = vi.spyOn(source, "searchConversations");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	await screen.findByRole("option", { name: /Sidebar sort order/ });
	return { ui, source, setInbox, search };
};

const commandK = (target: Element = document.body) =>
	act(() => {
		fireEvent.keyDown(target, { key: "k", code: "KeyK", metaKey: true });
	});

const open = async () => {
	commandK();
	await screen.findByRole("dialog", { name: "Command palette" });
	await waitFor(() => expect(field()).toHaveFocus());
};

const field = () => screen.getByRole("combobox", { name: /^Search agents/ });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const press = (key: string, over = {}) => fireEvent.keyDown(field(), { key, ...over });
const list = () => within(screen.getByRole("dialog", { name: "Command palette" }));
const lines = (group: string) =>
	within(list().getByRole("group", { name: group }))
		.getAllByRole("option")
		.map((line) => line.textContent);
// The line the field points at, which Enter runs.
const active = () => document.getElementById(field().getAttribute("aria-activedescendant")!);
const gone = () =>
	waitFor(() => expect(screen.queryByRole("dialog", { name: "Command palette" })).toBeNull());

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(MAC);
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("the command palette", () => {
	it("opens on Command K with who needs you, and gives focus back when it closes", async () => {
		await start();
		const before = screen.getByRole("searchbox", { name: /^Filter/ });
		before.focus();
		await open();
		expect(field()).toHaveAttribute("aria-expanded", "true");
		expect(lines("Needs you")[0]).toMatch(/Subtitle sync drift/);
		expect(lines("Commands")[0]).toMatch(/New agent/);
		expect(active()).toHaveTextContent("Subtitle sync drift");

		press("Escape");
		await gone();
		await waitFor(() => expect(before).toHaveFocus());

		await open();
		commandK(field());
		await gone();
	});

	it("takes focus out of the composer it was in when the agent it opens has none", async () => {
		const { ui } = await start();
		const box = screen.getByRole("searchbox", { name: /^Filter/ });
		box.focus();
		await open();
		type("sidebar sort");
		press("Enter");
		await waitFor(() => expect(ui.getState().selectedAgent).toBe("agent-sidebar-sort"));
		expect(box).not.toHaveFocus();
	});

	it("opens its first line on a quick Return, however long it took to draw", async () => {
		const { ui } = await start();
		const pass = stopClock();
		commandK();
		// The window is busy between the key and the focus.
		pass(2000);
		await waitFor(() => expect(field()).toHaveFocus());
		const first = list().getAllByRole("option")[0]!;
		expect(first).toHaveTextContent("Subtitle sync drift");
		press("Enter");
		await gone();
		await waitFor(() => expect(ui.getState().selectedAgent).toBe("agent-sync-drift"));
	});

	it("moves with the arrows, going round, and opens the line on Enter", async () => {
		const { ui } = await start();
		await open();
		type("seek bar");
		expect(lines("Agents")).toHaveLength(1);
		expect(list().getByRole("status")).toHaveTextContent("1 result");
		press("Enter");
		await gone();
		await waitFor(() => expect(ui.getState().selectedAgent).toBe("agent-cursor-seek"));

		await open();
		type(">");
		const commands = lines("Commands");
		press("ArrowUp");
		expect(active()).toHaveTextContent(commands.at(-1)!);
		press("ArrowDown");
		expect(active()).toHaveTextContent(commands[0]!);
		expect(active()).toHaveAttribute("aria-selected", "true");
	});

	it("says so when nothing matches, and Enter does nothing", async () => {
		await start();
		await open();
		type("zzzz");
		expect(list().queryAllByRole("option")).toHaveLength(0);
		expect(field()).toHaveAttribute("aria-expanded", "false");
		// The devices look through the conversations before it's nothing.
		expect(list().getByRole("status")).toHaveTextContent("Searching conversations…");
		await waitFor(() =>
			expect(list().getByRole("status")).toHaveTextContent("Nothing matches")
		);
		press("Enter");
		expect(field()).toHaveFocus();
	});

	it("lists the messages the devices find last, and opens the agent at the one you pick", async () => {
		const { ui } = await start();
		await open();
		type("thumbnails");
		expect(lines("Agents")).toHaveLength(1);
		const messages = await list().findByRole("group", { name: "Conversations" });
		expect(list().getAllByRole("group").at(-1)).toBe(messages);
		// A late answer leaves the line you're on alone.
		expect(active()).toHaveTextContent("Seek bar thumbnails");
		expect(active()?.closest("[role=group]")).not.toBe(messages);
		const hit = within(messages).getAllByRole("option")[0]!;
		expect(hit).toHaveTextContent(/You: Show a strip of thumbnails above the seek bar/);
		// In the agent's title and in the message.
		expect(within(hit).getAllByText("thumbnails", { selector: "mark" })).toHaveLength(2);
		fireEvent.click(hit);
		await gone();
		await waitFor(() => expect(ui.getState().selectedAgent).toBe("agent-cursor-seek"));
	});

	it("searches no conversation for a command or a word that's too short", async () => {
		const { search } = await start();
		await open();
		type("th");
		type("> thumbnails");
		await act(() => new Promise((done) => setTimeout(done, 300)));
		expect(search).not.toHaveBeenCalled();
	});

	it("says which devices couldn't search", async () => {
		const { search } = await start();
		search.mockRejectedValue(new Error("no"));
		await open();
		type("thumbnails");
		expect(await list().findByText(/Couldn't search conversations: /)).toBeInTheDocument();
		expect(lines("Agents")).toHaveLength(1);
	});

	it("names the agent a command acts on, and leaves its commands out with none in view", async () => {
		const { ui, setInbox } = await start();
		await open();
		type("> settle");
		expect(list().queryAllByRole("option")).toHaveLength(0);
		press("Escape");
		await gone();

		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		type("> settle");
		expect(active()).toHaveTextContent("Settle");
		expect(active()).toHaveTextContent("Seek bar thumbnails");
		press("Enter");
		await waitFor(() =>
			expect(setInbox).toHaveBeenCalledWith(["agent-cursor-seek"], { change: "settle" })
		);
	});

	it("opens the changes of the agent you're looking at", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		type("> show changes");
		expect(active()).toHaveTextContent("Seek bar thumbnails");
		press("Enter");
		expect(await screen.findByRole("tab", { name: /Changes, Seek bar/ })).toBeInTheDocument();
	});

	it("forks the agent you're looking at from its last reply, and leaves it out for Cursor", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-launch", false));
		await open();
		type("> fork from");
		await waitFor(() => expect(active()).toHaveTextContent("Fork from here"));
		press("Enter");
		expect(await screen.findByRole("tab", { name: /^Fork of/ })).toBeInTheDocument();
		// Ready to type in, in its own pane.
		await waitFor(() =>
			expect(document.activeElement?.closest("[data-agent-pane]")).toHaveAttribute(
				"aria-label",
				"Fork of Prepare the launch"
			)
		);

		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		type("> fork from");
		expect(list().queryAllByRole("option")).toHaveLength(0);
	});

	it("asks about editing from your last message, and leaves it out while the agent works", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-launch", false));
		await open();
		type("> edit from here");
		await waitFor(() => expect(active()).toHaveTextContent("Edit from your last message"));
		press("Enter");
		const dialog = await screen.findByRole("dialog", { name: "Edit from here?" });
		expect(await within(dialog).findByText(/1 reply leaves the conversation/)).toBeVisible();
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

		act(() => ui.getState().selectAgent("agent-signed-bundle", false));
		await open();
		type("> edit from here");
		expect(list().queryAllByRole("option")).toHaveLength(0);
	});

	it("offers nothing that ends or deletes an agent", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		for (const word of ["> stop agent", "> delete", "> end"]) {
			type(word);
			const found = list()
				.queryAllByRole("option")
				.map((line) => line.textContent);
			expect(found.filter((text) => /^(stop agent|delete|end)\b/i.test(text ?? ""))).toEqual(
				[]
			);
		}
	});

	it("stops the turn of the agent you're looking at, and offers none in a terminal", async () => {
		const { ui, source } = await start();
		const interrupt = vi.spyOn(source, "interrupt");
		act(() => ui.getState().selectAgent("agent-m1-lead", false));
		await open();
		type("> stop turn");
		expect(list().queryAllByRole("option")).toHaveLength(0);
		press("Escape");
		await gone();

		act(() => ui.getState().selectAgent("agent-release", false));
		await open();
		type("> stop turn");
		expect(active()).toHaveTextContent("Stop the agent's turn");
		expect(active()).toHaveTextContent("⌘.");
		press("Enter");
		await waitFor(() => expect(interrupt).toHaveBeenCalledWith("agent-release"));
	});

	it("splits with one tab open too, putting the agent you were on before beside it", async () => {
		const { ui } = await start();
		localStorage.setItem(RECENT_KEY, JSON.stringify(["agent-release"]));
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
		await open();
		type("> split right");
		expect(active()).toHaveTextContent("Split right");
		press("Enter");
		await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(2));
		expect(ui.getState().selectedAgent).toBe("agent-release");
	});

	it("offers a note in each project, a task, the dispatcher and the tab", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		for (const [word, title] of [
			["> new note", "New note"],
			["> scheduled", "New scheduled task"],
			["> dispatcher", "Ask the dispatcher"],
			["> close tab", "Close the tab"],
			["> copy markdown", "Copy as Markdown"],
		]) {
			type(word!);
			expect(active()).toHaveTextContent(title!);
		}
	});

	it("turns the title in the agent's header into a field", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		await open();
		type("> rename");
		press("Enter");
		const name = await screen.findByRole("textbox", { name: "Agent name" });
		expect(name).toHaveValue("Seek bar thumbnails");
		expect(name).toHaveFocus();
	});

	it("opens a setting at its card by a word on it", async () => {
		await start();
		await open();
		type("correct spelling");
		expect(active()).toHaveTextContent("Composer");
		expect(active()).toHaveTextContent("Correct spelling automatically");
		press("Enter");
		expect(await screen.findByRole("dialog", { name: "Settings" })).toBeInTheDocument();
	});

	it("starts an agent in a project, and shows a device's page", async () => {
		const { ui } = await start();
		await open();
		type("atlasmaps");
		const project = within(list().getByRole("group", { name: "Projects" }));
		fireEvent.click(project.getByRole("option"));
		const form = await screen.findByRole("dialog", { name: /New agent/ });
		expect(within(form).getByRole("combobox", { name: "Project, AtlasMaps" })).toBeVisible();
		fireEvent.keyDown(form, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

		await open();
		type("devbox");
		const device = within(list().getByRole("group", { name: "Devices" }));
		fireEvent.click(device.getByRole("option"));
		await waitFor(() => expect(ui.getState().mode).toBe("devices"));
	});

	it("keeps the agents you open for the next time", async () => {
		const { ui } = await start();
		act(() => ui.getState().selectAgent("agent-cursor-seek", false));
		act(() => ui.getState().selectAgent("agent-gtfs", false));
		expect(JSON.parse(localStorage.getItem(RECENT_KEY)!)).toEqual([
			"agent-gtfs",
			"agent-cursor-seek",
		]);
		await open();
		// The one in view is left out, so the first is the one before it.
		expect(lines("Opened last")).toHaveLength(1);
		expect(lines("Opened last")[0]).toMatch(/Seek bar thumbnails/);
	});
});

describe("the palette's key off a Mac", () => {
	it("leaves Control K to a program that holds your keys, and takes Shift there", async () => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue(WINDOWS);
		await start();
		const card = document.createElement("div");
		card.dataset.keys = "held";
		card.tabIndex = 0;
		document.body.append(card);
		card.focus();
		fireEvent.keyDown(card, { key: "k", code: "KeyK", ctrlKey: true });
		expect(screen.queryByRole("dialog")).toBeNull();
		fireEvent.keyDown(card, { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true });
		expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
		card.remove();
	});
});
