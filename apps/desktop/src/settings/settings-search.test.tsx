// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openGroup, openSettingsWindow } from "@/test/settings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

afterEach(() => {
	vi.restoreAllMocks();
});

const openSettings = async () => {
	render(
		<FixedNow value={NOW}>
			<App
				source={mockSource({ now: () => NOW, tick: false, scenario: "connected" })}
				ui={createUiStore()}
			/>
		</FixedNow>
	);
	await screen.findAllByRole("button", { name: /devbox/ });
	const { dialog, nav } = await openSettingsWindow();
	const field = within(nav).getByRole("searchbox", { name: "Search settings" });
	return { nav, dialog, field };
};

const search = (field: HTMLElement, text: string) =>
	fireEvent.change(field, { target: { value: text } });

const marks = (element: HTMLElement) =>
	Array.from(element.querySelectorAll("mark"), (mark) => mark.textContent);

// The left column's group buttons, outside the views of their own.
const groupButtons = (nav: HTMLElement) =>
	within(nav)
		.getAllByRole("button")
		.filter((button) => button.closest("[role=group]") === null);

describe("the settings window", () => {
	it("lists the nine groups, then the views of their own, and opens on General", async () => {
		const { nav, dialog } = await openSettings();
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"General",
			"Chat",
			"Notifications",
			"Actions and approvals",
			"Accounts",
			"Devices",
			"Phones",
			"Permissions",
			"Projects",
		]);
		const views = within(nav).getByRole("group", { name: "More" });
		expect(
			within(views)
				.getAllByRole("button")
				.map((button) => button.querySelector("span")?.textContent)
		).toEqual([
			"Skills",
			"Scheduled tasks",
			"Local models",
			"Agent CLIs",
			"Keyboard shortcuts",
		]);
		expect(within(nav).getByRole("button", { name: "General" })).toHaveAttribute(
			"aria-current",
			"page"
		);
		expect(within(dialog).getByRole("heading", { level: 2, name: "General" })).toBeVisible();
		expect(within(dialog).getByRole("region", { name: "Appearance" })).toBeInTheDocument();
	});

	it("shows one group at a time", async () => {
		const { nav, dialog } = await openSettings();
		fireEvent.click(within(nav).getByRole("button", { name: "Permissions" }));
		expect(within(nav).getByRole("button", { name: "Permissions" })).toHaveAttribute(
			"aria-current",
			"page"
		);
		expect(within(dialog).getByRole("region", { name: "Other agents" })).toBeInTheDocument();
		expect(within(dialog).queryByRole("region", { name: "Appearance" })).toBeNull();
	});

	it("keeps a device's tab as you go to another device", async () => {
		const { dialog } = await openSettings();
		await openGroup("Devices");
		const tab = (name: string) => within(dialog).getByRole("tab", { name });
		expect(tab("Overview")).toHaveAttribute("aria-selected", "true");
		fireEvent.click(tab("Resources"));
		const devices = within(dialog).getByRole("group", { name: "Device" });
		fireEvent.click(within(devices).getByRole("button", { name: "devbox" }));
		expect(tab("Resources")).toHaveAttribute("aria-selected", "true");
		expect(
			within(dialog).getByRole("region", { name: "Idle agents on devbox" })
		).toBeInTheDocument();
	});

	it("goes to another device from the table of them all", async () => {
		const { dialog } = await openSettings();
		await openGroup("Devices");
		const all = within(within(dialog).getByRole("region", { name: "All devices" }));
		expect(await all.findByRole("row", { name: /^Mac \d+% .+ of / })).toBeInTheDocument();
		fireEvent.click(all.getByRole("button", { name: "devbox" }));
		expect(
			within(dialog).getByRole("region", { name: "Status of devbox" })
		).toBeInTheDocument();
	});
});

describe("what selects in the settings", () => {
	const CHROME = "h1, h2, h3, label, legend, button, summary, [role=option], [role=switch]";

	// Values select, but never a heading, a label, a button or a hidden secret.
	const sweep = (dialog: HTMLElement, name: string) => {
		// One class marks a value, so selection looks the same everywhere.
		const other = dialog.querySelectorAll(".select-text, .select-all");
		expect(
			Array.from(other, (element) => element.textContent),
			name
		).toEqual([]);
		const values = Array.from(dialog.querySelectorAll(".selectable"));
		const inChrome = values.filter((value) => value.closest(CHROME) !== null);
		expect(
			inChrome.map((value) => value.textContent),
			name
		).toEqual([]);
		// Dots stand in for a secret, and stay out of a selection.
		const masked = Array.from(dialog.querySelectorAll("*")).filter(
			(element) =>
				element.children.length === 0 &&
				element.textContent?.includes("•") &&
				element.closest(".selectable, .select-none")?.classList.contains("selectable")
		);
		expect(
			masked.map((element) => element.textContent),
			name
		).toEqual([]);
	};

	/** Opens a page of its own, sweeps it and what `inside` opens there, and goes back. */
	const visit = async (
		dialog: HTMLElement,
		open: HTMLElement,
		name: string,
		inside: () => void = () => {}
	) => {
		fireEvent.click(open);
		await within(dialog).findByRole("button", { name: "Back" });
		sweep(dialog, name);
		inside();
		fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
		await waitFor(() =>
			expect(within(dialog).queryByRole("button", { name: "Back" })).toBeNull()
		);
	};

	/** Opens every fold that shows. */
	const unfold = (dialog: HTMLElement) => {
		for (const fold of within(dialog).queryAllByRole("button", { expanded: false }))
			if (fold.getAttribute("aria-haspopup") === null) fireEvent.click(fold);
	};

	it("holds on each group", async () => {
		const { nav, dialog } = await openSettings();
		const names = groupButtons(nav).map((button) => button.textContent!);
		for (const name of names) {
			await openGroup(name);
			unfold(dialog);
			sweep(dialog, name);
		}
	});

	it("holds on each tab of each device", async () => {
		const { dialog } = await openSettings();
		await openGroup("Devices");
		const devices = within(within(dialog).getByRole("group", { name: "Device" }));
		for (const device of devices.getAllByRole("button")) {
			fireEvent.click(device);
			for (const tab of within(dialog).getAllByRole("tab")) {
				fireEvent.click(tab);
				unfold(dialog);
				sweep(dialog, `${device.textContent}, ${tab.textContent}`);
			}
		}
	});

	it("holds on each login's page", async () => {
		await openSettings();
		const dialog = await openGroup("Accounts");
		const rows = () =>
			within(within(dialog).getByRole("region", { name: "Logins" })).getAllByRole(
				"rowheader"
			);
		const count = rows().length;
		for (let at = 0; at < count; at++) {
			const row = rows()[at]!.closest("tr")!;
			const name = row.querySelector("th")?.textContent ?? "";
			await visit(dialog, within(row).getAllByRole("button")[0]!, name);
		}
	});

	it("holds on each project's page and its tabs", async () => {
		await openSettings();
		const dialog = await openGroup("Projects");
		const projects = within(dialog)
			.getAllByRole("button", { name: /^Open / })
			.map((button) => button.getAttribute("aria-label")!);
		expect(projects.length).toBeGreaterThan(0);
		for (const project of projects) {
			const open = within(dialog).getByRole("button", { name: project });
			await visit(dialog, open, project, () => {
				for (const tab of within(dialog).queryAllByRole("tab")) {
					fireEvent.click(tab);
					sweep(dialog, `${project}, ${tab.textContent}`);
				}
			});
		}
	});

	// The keyboard shortcuts show over any view, so they have no page.
	it("holds on the views of their own", async () => {
		const { nav, dialog } = await openSettings();
		const views = within(nav).getByRole("group", { name: "More" });
		for (const name of ["Skills", "Scheduled tasks", "Local models", "Agent CLIs"]) {
			const open = within(views).getByRole("button", { name: new RegExp(`^${name}`) });
			await visit(dialog, open, name);
		}
	});
});

describe("the settings search", () => {
	it("lists what has the words, marked, and leaves the group you're in", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "split");
		expect(groupButtons(nav)).toEqual([]);
		const views = within(nav).getByRole("group", { name: "More" });
		const [hit, ...rest] = within(views).getAllByRole("button");
		expect(rest).toEqual([]);
		expect(hit).toHaveTextContent(/^Keyboard shortcutsSplit down$/);
		expect(marks(hit!)).toEqual(["Split"]);
		expect(within(dialog).getByRole("region", { name: "Appearance" })).toBeInTheDocument();
	});

	it("matches every word, across the title and a label, and opens the first hit on Enter", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "phones pairing");
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"Phones",
			"PhonesPairing code",
		]);
		const hit = within(nav).getByRole("button", { name: /^Phones ?Pairing/ });
		expect(marks(hit)).toEqual(["Phones", "Pairing"]);

		fireEvent.keyDown(field, { key: "Enter" });
		expect(within(dialog).getByRole("heading", { level: 2, name: "Phones" })).toBeVisible();
		expect(
			await within(dialog).findByRole("region", { name: "Add phone" })
		).toBeInTheDocument();
	});

	it("goes through the hits with the arrow keys", async () => {
		const { nav, field } = await openSettings();
		act(() => field.focus());
		search(field, "spelling");
		const [, first] = groupButtons(nav);
		fireEvent.keyDown(field, { key: "ArrowDown" });
		expect(first).toHaveFocus();
		fireEvent.keyDown(first!, { key: "ArrowUp" });
		expect(field).toHaveFocus();
	});

	it("finds the dispatcher's pause before a new chat", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "chat pause");
		const hit = within(nav).getByRole("button", { name: /^Dispatcher/ });
		expect(hit).toHaveTextContent("DispatcherNew chat after a pause");

		fireEvent.click(hit);
		expect(
			within(dialog).getByRole("combobox", { name: /^New chat after a pause/ })
		).toBeInTheDocument();
	});

	it("opens a project on its Skills tab when only that tab has the words", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "proposals");
		const hit = within(nav).getByRole("button", { name: /^MaxHQ/ });
		expect(hit).toHaveTextContent("MaxHQProposals");

		fireEvent.click(hit);
		expect(await within(dialog).findByRole("tab", { name: "Skills" })).toHaveAttribute(
			"aria-selected",
			"true"
		);
		expect(within(dialog).getByRole("button", { name: "Back" })).toBeInTheDocument();
	});

	it("says when nothing matches, and Esc clears the search before it closes the settings", async () => {
		const { nav, field } = await openSettings();
		search(field, "nothing has this");
		expect(within(nav).getByRole("status")).toHaveTextContent("No settings match");
		expect(within(nav).getAllByRole("button")).toEqual([
			within(nav).getByRole("button", { name: /^Search everything/ }),
		]);

		fireEvent.keyDown(field, { key: "Escape" });
		expect(field).toHaveValue("");
		expect(within(nav).getByRole("button", { name: "Accounts" })).toBeInTheDocument();
		expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();

		fireEvent.keyDown(field, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("finds a device's own settings, and shows the tab it's on", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "stop idle");
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"Devices",
			"Idle agentsStop idle CLIs after",
		]);
		const hit = within(nav).getByRole("button", { name: /^Idle agents/ });
		expect(marks(hit)).toEqual(["Idle", "Stop", "idle"]);

		fireEvent.click(hit);
		expect(within(dialog).getByRole("tab", { name: "Resources" })).toHaveAttribute(
			"aria-selected",
			"true"
		);
		expect(within(dialog).getByRole("region", { name: "Idle agents on Mac" }).id).toBe(
			"device-card-idle"
		);
		expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
	});

	it("goes to the setting itself, opens the fold it's in and lights its row up", async () => {
		const lit = vi.fn<(this: Element) => Animation>();
		Element.prototype.animate = lit;
		const { dialog, field } = await openSettings();
		search(field, "disk for a moved agent");
		fireEvent.keyDown(field, { key: "Enter" });
		await waitFor(() => expect(lit).toHaveBeenCalledOnce());
		expect(lit.mock.contexts[0]).toHaveAttribute("data-setting", "Disk for a moved agent");
		expect(within(dialog).getByRole("button", { name: /^Advanced/ })).toHaveAttribute(
			"aria-expanded",
			"true"
		);
	});

	it("finds a card by words that aren't on it", async () => {
		const { nav, field } = await openSettings();
		search(field, "dark mode");
		expect(within(nav).getByRole("button", { name: /^Appearance/ })).toHaveTextContent(
			"AppearanceDark mode, light mode"
		);
	});

	it("finds OpenRouter in Accounts, and opens its page", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "openrouter");
		const hit = within(nav).getByRole("button", { name: /^OpenRouter/ });
		expect(marks(hit)).toContain("OpenRouter");
		expect(within(nav).getByRole("button", { name: /^Logins/ })).toBeInTheDocument();

		fireEvent.click(hit);
		expect(
			await within(dialog).findByRole("region", { name: "OpenRouter on Mac" })
		).toBeInTheDocument();
		expect(within(dialog).getByRole("button", { name: "Back" })).toBeInTheDocument();
	});

	it("takes Command-F to the field while the settings are open", async () => {
		vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
			"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
		);
		const { nav, field } = await openSettings();
		const group = within(nav).getByRole("button", { name: "General" });
		act(() => group.focus());
		let passed = true;
		act(() => {
			passed = fireEvent.keyDown(group, { key: "f", code: "KeyF", metaKey: true });
		});
		expect(passed).toBe(false);
		expect(field).toHaveFocus();
	});
});
