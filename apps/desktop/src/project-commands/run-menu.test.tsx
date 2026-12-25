// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A project's commands from the header, the palette and a key, over the
// sample data.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import type { FakeView } from "@/test/fake-term-view";
import type { ProjectCommand } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

// jsdom can't draw a terminal, so each one gets a view that keeps what it printed.
const views = vi.hoisted((): FakeView[] => []);
vi.mock("@/terminal/term-view-xterm", async () => {
	const { fakeView } = await import("@/test/fake-term-view");
	return {
		FONT_SIZE: 12,
		LINE_HEIGHT: 1.25,
		monoFamily: () => "monospace",
		keyForApp: () => false,
		xtermView: () => {
			const view = fakeView();
			views.push(view);
			return view;
		},
	};
});

const chord = (code: string, over = {}) => ({
	code,
	control: true,
	alt: true,
	shift: false,
	meta: false,
	...over,
});
const DEV: ProjectCommand = {
	name: "Dev",
	command: "pnpm dev",
	keeps_running: true,
	key: chord("KeyD"),
};
const TEST: ProjectCommand = { name: "Test", command: "pnpm test" };

const start = async (commands: ProjectCommand[] = [DEV, TEST]) => {
	const source = mockSource({ now: () => NOW, tick: false });
	if (commands.length > 0) await source.setProjectCommands("dev-mac", "proj-maxhq", commands);
	const run = vi.spyOn(source, "sessionRun");
	const stop = vi.spyOn(source, "interruptTerminal");
	const ui = createUiStore();
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	const nav = screen.getByRole("navigation", { name: "Agents" });
	fireEvent.click(await within(nav).findByRole("option", { name: /Release checklist/ }));
	await screen.findAllByRole("region", { name: "Release checklist" });
	return { source, run, stop, ui };
};

const button = () => screen.findByRole("button", { name: /^Run a command/ });
const openMenu = async () => {
	fireEvent.click(await button());
	return within(await screen.findByRole("menu"));
};
const tabs = async () =>
	within(await screen.findByRole("tablist", { name: "Terminals" }))
		.getAllByRole("tab")
		.map((tab) => tab.textContent);

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	views.length = 0;
	localStorage.clear();
});

describe("Run in the header", () => {
	it("runs one in the agent's folder, shows its tab, and then shows that one again", async () => {
		const { run } = await start();
		const menu = await openMenu();
		expect(menu.getByText("pnpm dev")).toBeInTheDocument();
		expect(menu.getByText("⌃⌥D")).toBeInTheDocument();
		fireEvent.click(menu.getByRole("menuitem", { name: "Run Dev" }));
		await waitFor(async () => expect(await tabs()).toEqual([expect.stringContaining("Dev")]));
		expect(run).toHaveBeenCalledExactlyOnceWith(
			"agent-release",
			"pnpm dev",
			expect.objectContaining({ private: true, fresh: true })
		);
		// The button has the server's name while it runs.
		expect(await button()).toHaveAccessibleName("Run a command. Running now: Dev");
		expect(await button()).toHaveTextContent("Dev");

		const again = await openMenu();
		fireEvent.click(again.getByRole("menuitem", { name: /^Dev is running/ }));
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(run).toHaveBeenCalledOnce();
	});

	it("stops one that runs", async () => {
		const { stop } = await start();
		fireEvent.click((await openMenu()).getByRole("menuitem", { name: "Run Dev" }));
		await waitFor(async () => expect(await button()).toHaveAccessibleName(/Running now: Dev$/));
		fireEvent.click((await openMenu()).getByRole("menuitem", { name: "Stop Dev" }));
		await waitFor(() => expect(stop).toHaveBeenCalledOnce());
		await waitFor(async () => expect(await button()).toHaveAccessibleName("Run a command"));
		const menu = await openMenu();
		expect(menu.getByRole("menuitem", { name: "Run Dev" })).toHaveTextContent("Stopped");
	});

	it("isn't there before the first command, and More leads to it", async () => {
		await start([]);
		expect(screen.queryByRole("button", { name: /^Run a command/ })).toBeNull();
		const [pane] = screen.getAllByRole("region", { name: "Release checklist" });
		fireEvent.click(within(pane!).getAllByRole("button", { name: "More" })[0]!);
		fireEvent.click(await screen.findByRole("menuitem", { name: /^Add commands…/ }));
		expect(
			await screen.findByRole("region", { name: "MaxHQ commands on Mac" })
		).toBeInTheDocument();
	});
});

describe("a command's key", () => {
	const press = (code: string, held = {}) =>
		act(() => {
			fireEvent.keyDown(document.body, {
				code,
				key: code.slice(3).toLowerCase(),
				ctrlKey: true,
				altKey: true,
				...held,
			});
		});

	it("runs it for the agent you're looking at", async () => {
		const { run } = await start();
		press("KeyD");
		await waitFor(() => expect(run).toHaveBeenCalledOnce());
		press("KeyX");
		expect(run).toHaveBeenCalledOnce();
	});

	it("does nothing in another project", async () => {
		const { run } = await start();
		const nav = screen.getByRole("navigation", { name: "Agents" });
		fireEvent.click(within(nav).getByRole("option", { name: /Seek bar thumbnails/ }));
		press("KeyD");
		expect(run).not.toHaveBeenCalled();
	});

	it("leaves a key the app has to the app", async () => {
		const palette = chord("KeyK", { control: false, alt: false, meta: true });
		const { run } = await start([{ ...DEV, key: palette }]);
		press("KeyK", { ctrlKey: false, altKey: false, metaKey: true });
		expect(await screen.findByRole("dialog", { name: "Command palette" })).toBeInTheDocument();
		expect(run).not.toHaveBeenCalled();
	});
});

describe("the palette", () => {
	it("runs one for the agent's project", async () => {
		const { run } = await start();
		act(() => {
			fireEvent.keyDown(document.body, { key: "k", code: "KeyK", metaKey: true });
		});
		const field = await screen.findByRole("combobox", { name: /^Search agents/ });
		fireEvent.change(field, { target: { value: "run test" } });
		const line = await screen.findByRole("option", { name: /Run Test in MaxHQ/ });
		expect(line).toHaveTextContent("pnpm test");
		fireEvent.click(line);
		await waitFor(() =>
			expect(run).toHaveBeenCalledExactlyOnceWith(
				"agent-release",
				"pnpm test",
				expect.anything()
			)
		);
	});
});
