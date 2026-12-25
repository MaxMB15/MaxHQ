// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openSettingsWindow } from "@/test/settings";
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

describe("the settings page", () => {
	it("lists the seven groups, then the views of their own, and opens on General", async () => {
		const { nav, dialog } = await openSettings();
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"General",
			"Chat and agents",
			"Notifications",
			"Accounts",
			"Devices and phones",
			"Permissions",
			"Projects",
		]);
		const views = within(nav).getByRole("group", { name: "Their own views" });
		expect(
			within(views)
				.getAllByRole("button")
				.map((button) => button.querySelector("span")?.textContent)
		).toEqual(["Skills", "Scheduled tasks", "Local models", "Keyboard shortcuts"]);
		expect(within(nav).getByRole("button", { name: "General" })).toHaveAttribute(
			"aria-current",
			"location"
		);
		expect(within(dialog).getByRole("heading", { level: 2, name: "General" })).toBeVisible();
		expect(within(dialog).getByRole("region", { name: "Appearance" })).toBeInTheDocument();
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
		await within(dialog).findByRole("region", { name: "Logins" });
	};

	it("holds on the page, with each device's tab and the Phones tab", async () => {
		const { dialog } = await openSettings();
		sweep(dialog, "page");
		const tabs = within(dialog).getByRole("tablist", { name: "Device" });
		for (const tab of within(tabs).getAllByRole("tab")) {
			fireEvent.click(tab);
			sweep(dialog, tab.textContent ?? "");
		}
	});

	it("holds on each login's page", async () => {
		const { dialog } = await openSettings();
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
		const { dialog } = await openSettings();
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
		const views = within(nav).getByRole("group", { name: "Their own views" });
		for (const name of ["Skills", "Scheduled tasks", "Local models"]) {
			const open = within(views).getByRole("button", { name: new RegExp(`^${name}`) });
			await visit(dialog, open, name);
		}
	});
});

describe("the settings search", () => {
	it("keeps the cards that have the words, and marks them", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "split");
		expect(groupButtons(nav)).toEqual([]);
		const views = within(nav).getByRole("group", { name: "Their own views" });
		const [hit, ...rest] = within(views).getAllByRole("button");
		expect(rest).toEqual([]);
		expect(hit).toHaveTextContent(/^Keyboard shortcutsSplit down$/);
		expect(marks(hit!)).toEqual(["Split"]);
		// The page leads there too.
		expect(
			within(dialog).getByRole("heading", { level: 2, name: "Their own views" })
		).toBeVisible();
		expect(within(dialog).queryByRole("region", { name: "Appearance" })).toBeNull();
	});

	it("matches every word, across the title and a label, and opens the first hit on Enter", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "phones pairing");
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"Devices and phones",
			"PhonesPairing code",
		]);
		const hit = within(nav).getByRole("button", { name: /^Phones/ });
		expect(marks(hit)).toEqual(["Phones", "Pairing"]);

		fireEvent.keyDown(field, { key: "Enter" });
		const tabs = within(dialog).getByRole("tablist", { name: "Device" });
		expect(within(tabs).getByRole("tab", { name: "Phones" })).toHaveAttribute(
			"aria-selected",
			"true"
		);
		expect(within(dialog).getByRole("region", { name: "Add phone" })).toBeInTheDocument();
	});

	it("finds the dispatcher's pause before a new chat", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "chat pause");
		const hit = within(nav).getByRole("button", { name: /^Dispatcher/ });
		expect(hit).toHaveTextContent("DispatcherNew chat after a pause");
		expect(groupButtons(nav).map((button) => button.textContent)).toEqual([
			"Chat and agents",
			"DispatcherNew chat after a pause",
		]);

		fireEvent.click(hit);
		expect(
			within(dialog).getByRole("combobox", { name: /^New chat after a pause/ })
		).toBeInTheDocument();
		expect(within(dialog).queryByRole("region", { name: "Composer" })).toBeNull();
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

	it("finds a device's own settings, and shows its tab at the card", async () => {
		const { nav, dialog, field } = await openSettings();
		search(field, "stop idle");
		const hits = groupButtons(nav).map((button) => button.textContent);
		expect(hits).toEqual([
			"Devices and phones",
			"MacStop idle CLIs after",
			"devboxStop idle CLIs after",
		]);
		const hit = within(nav).getByRole("button", { name: /^devbox/ });
		expect(marks(hit)).toEqual(["Stop", "idle"]);

		fireEvent.click(hit);
		const tabs = within(dialog).getByRole("tablist", { name: "Device" });
		expect(within(tabs).getByRole("tab", { name: "devbox" })).toHaveAttribute(
			"aria-selected",
			"true"
		);
		const card = within(dialog).getByRole("region", { name: "Resources" });
		expect(card.id).toBe("device-card-resources");
		expect(within(card).getByRole("region", { name: "Idle agents on devbox" })).toBeVisible();
		expect(screen.getByRole("dialog", { name: "Settings" })).toBeInTheDocument();
	});

	it("goes to the setting itself and lights its row up", async () => {
		const lit = vi.fn<(this: Element) => Animation>();
		Element.prototype.animate = lit;
		const { field } = await openSettings();
		search(field, "disk for a moved agent");
		fireEvent.keyDown(field, { key: "Enter" });
		await waitFor(() => expect(lit).toHaveBeenCalledOnce());
		expect(lit.mock.contexts[0]).toHaveAttribute("data-setting", "Disk for a moved agent");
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
