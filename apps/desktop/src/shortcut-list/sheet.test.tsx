// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { resetBindings } from "@/keys/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const onMac = () =>
	vi
		.spyOn(navigator, "userAgent", "get")
		.mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");

const slash = (target: Element) =>
	act(() => {
		fireEvent.keyDown(target, { code: "Slash", key: "/", metaKey: true });
	});

afterEach(() => {
	resetBindings();
	vi.restoreAllMocks();
});

describe("the keyboard shortcuts sheet", () => {
	it("opens on Command slash, lists the keys by group, and closes on it again", async () => {
		onMac();
		render(
			<FixedNow value={NOW}>
				<App source={mockSource({ now: () => NOW, tick: false })} ui={createUiStore()} />
			</FixedNow>
		);
		await screen.findAllByRole("navigation");
		slash(document.body);
		const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });

		const panes = within(sheet).getByRole("region", { name: "Panes" });
		expect(within(panes).getByText("Split down")).toBeInTheDocument();
		expect(within(panes).getByText("⇧⌘D")).toBeInTheDocument();
		// Reopening works in either mode, so only it carries no mark of its own.
		expect(within(panes).getAllByText("Projects only")).toHaveLength(
			within(panes).getAllByRole("listitem").length - 1
		);
		const composer = within(sheet).getByRole("region", { name: "Composer" });
		expect(within(composer).getByText("⌘U")).toBeInTheDocument();
		expect(within(composer).queryByText("Projects only")).toBeNull();
		const sidebar = within(sheet).getByRole("region", { name: "Sidebar" });
		expect(within(sidebar).getByText("⌘B")).toBeInTheDocument();
		expect(within(sidebar).getByText("⌥⌘F")).toBeInTheDocument();
		const find = within(sheet).getByRole("region", { name: "Find" });
		// A group that works only in projects mode says so once, by its name.
		expect(within(find).getAllByText("Projects only")).toHaveLength(1);

		slash(sheet);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("gives a shortcut another key, says what that did, and hears it from then on", async () => {
		onMac();
		const ui = createUiStore();
		render(
			<FixedNow value={NOW}>
				<App source={mockSource({ now: () => NOW, tick: false })} ui={ui} />
			</FixedNow>
		);
		await screen.findAllByRole("navigation");
		slash(document.body);
		const sheet = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
		const keyOf = (what: string) =>
			within(sheet).getByRole("button", { name: new RegExp(`^Change the key for ${what}`) });
		const record = (what: string, init: KeyboardEventInit) => {
			fireEvent.click(keyOf(what));
			act(() => {
				fireEvent.keyDown(window, init);
			});
		};

		record("Open the next agent waiting on you", { key: "g", code: "KeyG", metaKey: true });
		expect(keyOf("Open the next agent waiting on you")).toHaveTextContent("⌘G");
		expect(within(sheet).queryByRole("note")).toBeNull();

		// A key something has names it, and does only the new one's work.
		record("Pin or unpin the chosen agents", { key: "b", code: "KeyB", metaKey: true });
		expect(within(sheet).getByRole("note")).toHaveTextContent("Show or hide the sidebar");
		fireEvent.click(
			within(sheet).getByRole("button", {
				name: "Reset the key for Pin or unpin the chosen agents",
			})
		);
		expect(keyOf("Pin or unpin the chosen agents")).toHaveTextContent("⇧⌘P");
		expect(within(sheet).queryByRole("note")).toBeNull();

		record("Maximize or restore the pane", { key: "Backspace", code: "Backspace" });
		expect(keyOf("Maximize or restore the pane")).toHaveTextContent("No key");

		slash(sheet);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const press = (key: string, code: string) =>
			act(() => {
				fireEvent.keyDown(document.body, { key, code, metaKey: true });
			});
		press("j", "KeyJ");
		expect(ui.getState().selectedAgent).toBeNull();
		press("g", "KeyG");
		expect(ui.getState().selectedAgent).not.toBeNull();
	});
});
