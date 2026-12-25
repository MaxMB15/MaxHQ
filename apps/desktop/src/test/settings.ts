// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opens Settings the way a person does, for tests that render the whole
// app: the header's gear, then a group from the left column, a card in it,
// a tab of a device's settings, a login's Manage, a project's Open or a
// view of its own.

import { fireEvent, screen, within } from "@testing-library/react";

import { GROUPS, PAGE } from "@/settings/page/cards";
import { groupOf } from "@maxhq/shared/guide/settings-link";

/** Clicks the header's gear, unless the window is open already, and waits for it. */
export const openSettingsWindow = async (): Promise<{
	readonly dialog: HTMLElement;
	readonly nav: HTMLElement;
}> => {
	const open = screen.queryByRole("dialog", { name: "Settings" });
	if (!open) fireEvent.click(screen.getByRole("button", { name: "Settings" }));
	const dialog = open ?? (await screen.findByRole("dialog", { name: "Settings" }));
	return { dialog, nav: within(dialog).getByRole("navigation", { name: "Settings" }) };
};

/** Picks a group in the left column, by its name, and gives the window. */
export const openGroup = async (name: string): Promise<HTMLElement> => {
	const { dialog, nav } = await openSettingsWindow();
	fireEvent.click(within(nav).getByRole("button", { name }));
	return dialog;
};

/** A group's card, by its title. */
export const settingsCard = async (title: string): Promise<HTMLElement> => {
	const entry = PAGE.find((each) => each.title === title);
	if (!entry) throw new Error(`No card "${title}"`);
	const group = GROUPS.find((each) => each.group === groupOf(entry.card))!;
	const dialog = await openGroup(group.label);
	return within(dialog).getByRole("region", { name: title });
};

/** Picks a device in the Devices group, when there's a pick, and one of its tabs. */
export const openDeviceTab = async (device: string, tab: string): Promise<HTMLElement> => {
	const dialog = await openGroup("Devices");
	const devices = within(dialog).queryByRole("group", { name: "Device" });
	if (devices) fireEvent.click(within(devices).getByRole("button", { name: device }));
	fireEvent.click(within(dialog).getByRole("tab", { name: tab }));
	return dialog;
};

/**
 * A card of the device that shows, or a part of one, by its name, on the
 * tab it's on, behind Advanced too.
 */
export const deviceCard = async (tab: string, name: string): Promise<HTMLElement> => {
	const dialog = within(await screen.findByRole("dialog", { name: "Settings" }));
	const at = dialog.getByRole("tab", { name: tab });
	if (at.getAttribute("aria-selected") !== "true") fireEvent.click(at);
	const fold = dialog.queryByRole("button", { name: /^Advanced/ });
	if (fold?.getAttribute("aria-expanded") === "false") fireEvent.click(fold);
	return dialog.findByRole("region", { name });
};

/** Opens a view of its own from the left column, by its title. */
export const openOwnView = async (name: string): Promise<HTMLElement> => {
	const { dialog, nav } = await openSettingsWindow();
	const views = within(nav).getByRole("group", { name: "More" });
	fireEvent.click(within(views).getByRole("button", { name: new RegExp(`^${name}`) }));
	await within(dialog).findByRole("button", { name: "Back" });
	return dialog;
};

/**
 * Opens a login's view from the accounts table, by the row's name, with
 * the first button that row shows: Manage, or Sign in on a device.
 */
export const openLogin = async (
	name: string,
	button: string | RegExp = /^(Manage|Sign in on)/
): Promise<HTMLElement> => {
	const dialog = await openGroup("Accounts");
	const table = within(dialog).getByRole("region", { name: "Logins" });
	const row = within(table)
		.getByRole("rowheader", { name: new RegExp(`^${name}`) })
		.closest("tr")!;
	fireEvent.click(within(row).getAllByRole("button", { name: button })[0]!);
	await within(dialog).findByRole("button", { name: "Back" });
	return dialog;
};

/** Opens a project's settings from the Projects card, by its name. */
export const openProjectSettings = async (name: string): Promise<HTMLElement> => {
	const dialog = await openGroup("Projects");
	// The list fills once the view has the project.
	fireEvent.click(await within(dialog).findByRole("button", { name: `Open ${name}` }));
	await within(dialog).findByRole("button", { name: "Back" });
	return dialog;
};

/** Picks the option of a picker whose words have `text` in them. */
export const choose = async (combobox: HTMLElement, text: string) => {
	fireEvent.click(combobox);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent?.includes(text));
	if (!found) throw new Error(`No option "${text}"`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};
