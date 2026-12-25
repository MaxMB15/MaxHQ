// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, within } from "@testing-library/react";
import { Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import {
	Menu,
	MENU_POPUP,
	MenuCheckboxItem,
	MenuItem,
	MenuPopup,
	MenuRadioGroup,
	MenuRadioItem,
	MenuSubmenu,
	MenuTrigger,
	RightClickMenu,
} from "./menu";

const open = (lines: ReactNode) => {
	render(
		<Menu>
			<MenuTrigger>More</MenuTrigger>
			<MenuPopup>{lines}</MenuPopup>
		</Menu>
	);
	fireEvent.click(screen.getByRole("button", { name: "More" }));
	return screen.getByRole("menu");
};

describe("a menu", () => {
	it("stops at the window's edge and scrolls, wherever its look is used", () => {
		for (const look of [open(<MenuItem label="Rename" />).className, MENU_POPUP]) {
			expect(look).toContain("max-h-(--available-height)");
			expect(look).toContain("overflow-y-auto");
		}
	});

	it("shows a line's detail, value and shortcut, and keeps the shortcut out of its name", () => {
		const run = vi.fn();
		open(
			<MenuItem
				icon={Pencil}
				label="Rename"
				detail="Only here"
				end={3}
				keys="⌘R"
				onClick={run}
			/>
		);
		const item = screen.getByRole("menuitem", { name: /^Rename.*3$/ });
		expect(within(item).getByText("⌘R")).toBeInTheDocument();
		fireEvent.click(item);
		expect(run).toHaveBeenCalledOnce();
	});

	it("colors a line that throws something away", () => {
		open(<MenuItem label="Delete" danger />);
		expect(screen.getByText("Delete")).toHaveClass("text-status-error-text", "text-control");
	});

	it("ticks what's on", () => {
		const change = vi.fn();
		open(
			<>
				<MenuCheckboxItem label="Full speed" checked onCheckedChange={change} />
				<MenuRadioGroup value="b">
					<MenuRadioItem value="a" label="First" />
					<MenuRadioItem value="b" label="Second" />
				</MenuRadioGroup>
			</>
		);
		const ticked = (name: string, role: "menuitemcheckbox" | "menuitemradio") =>
			screen.getByRole(role, { name }).querySelector("svg") !== null;
		expect(ticked("Full speed", "menuitemcheckbox")).toBe(true);
		expect(ticked("First", "menuitemradio")).toBe(false);
		expect(ticked("Second", "menuitemradio")).toBe(true);
		fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Full speed" }));
		expect(change.mock.calls[0]?.[0]).toBe(false);
	});

	it("opens a submenu beside its line", async () => {
		open(
			<MenuSubmenu label="Copy">
				<MenuItem label="Branch" />
			</MenuSubmenu>
		);
		fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
		expect(await screen.findByRole("menuitem", { name: "Branch" })).toBeInTheDocument();
	});
});

describe("RightClickMenu", () => {
	it("opens its items from a right-click", () => {
		render(
			<RightClickMenu items={<MenuItem label="Rename" />}>
				<div>Row</div>
			</RightClickMenu>
		);
		fireEvent.contextMenu(screen.getByText("Row"));
		expect(screen.getByRole("menuitem", { name: "Rename" })).toBeInTheDocument();
	});

	it("leaves the right-click alone without items", () => {
		render(
			<RightClickMenu items={null}>
				<div>Row</div>
			</RightClickMenu>
		);
		fireEvent.contextMenu(screen.getByText("Row"));
		expect(screen.queryByRole("menu")).not.toBeInTheDocument();
	});
});
