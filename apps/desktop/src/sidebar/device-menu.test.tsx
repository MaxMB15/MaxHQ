// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const show = async (name: string) => {
	const source = mockSource({ now: () => NOW, tick: false, scenario: "connected" });
	const ui = createUiStore();
	ui.getState().setMode("devices");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	// The row's own name starts with its dot's word, so find it by its text.
	const row = (await screen.findAllByText(name))
		.map((text) => text.closest("button"))
		.find((button) => button !== null);
	fireEvent.contextMenu(row!);
	return { source, menu: within(await screen.findByRole("menu")) };
};

describe("a device's right-click menu", () => {
	it("renames the device in its row", async () => {
		const { source, menu } = await show("devbox");
		const rename = vi.spyOn(source, "renameDevice");
		fireEvent.click(menu.getByRole("menuitem", { name: "Rename" }));
		const field = await screen.findByRole("textbox", { name: "Name of devbox" });
		await waitFor(() => expect(field).toHaveFocus());
		fireEvent.change(field, { target: { value: "build server" } });
		fireEvent.keyDown(field, { key: "Enter" });
		expect(rename).toHaveBeenCalledExactlyOnceWith("link-devbox", "build server");
	});

	it("asks before it removes a device, and never offers that for this Mac", async () => {
		const { source, menu } = await show("devbox");
		const remove = vi.spyOn(source, "removeDevice");
		fireEvent.click(menu.getByRole("menuitem", { name: "Remove device…" }));
		const ask = await screen.findByRole("alertdialog");
		expect(remove).not.toHaveBeenCalled();
		fireEvent.click(within(ask).getByRole("button", { name: "Remove device" }));
		await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith("link-devbox"));
	});

	it("leaves Remove out for this Mac", async () => {
		const { menu } = await show("Mac");
		expect(menu.getByRole("menuitem", { name: "Restart maxd" })).toBeInTheDocument();
		expect(menu.queryByRole("menuitem", { name: "Remove device…" })).toBeNull();
	});
});
