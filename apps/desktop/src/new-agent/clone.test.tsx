// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { settingsCard } from "@/test/settings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const form = () => screen.getByRole("dialog", { name: "New agent" });
const picker = (label: string) =>
	within(form()).getByRole("combobox", { name: new RegExp(`^${label},`) });
const field = (label: string) => within(form()).getByRole("textbox", { name: label });
const address = () => within(form()).getByRole("combobox", { name: "Repository" });
const type = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } });

const renderApp = () => {
	const source = mockSource({ now: () => NOW, tick: false, stepMs: 5 });
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	return source;
};

/** The form, on the fields that clone a repository. */
const openFields = async () => {
	const source = renderApp();
	fireEvent.click(await screen.findByRole("button", { name: "New agent in MaxHQ" }));
	fireEvent.click(picker("Project"));
	const entry = await screen.findByRole("option", { name: /Clone a repository/ });
	fireEvent.pointerDown(entry, { pointerType: "mouse" });
	fireEvent.click(entry);
	await waitFor(() => expect(address()).toBeInTheDocument());
	return source;
};

const cloneButton = () => within(form()).getByRole("button", { name: /^Clone/ });

describe("cloning a repository in the New agent form", () => {
	it("clones what a page's address names, then carries on in it", async () => {
		const source = await openFields();
		const clone = vi.spyOn(source, "cloneUrl");
		expect(cloneButton()).toBeDisabled();
		type(address(), "https://user:hunter2@github.com/owner/comet/pull/12");
		expect(within(form()).getByText("Clones https://github.com/owner/comet.git")).toBeVisible();
		expect(within(form()).getByText(/left the sign-in out of the address/)).toBeVisible();
		expect(field("Folder name")).toHaveValue("comet");
		fireEvent.click(cloneButton());

		await waitFor(() => expect(picker("Project")).toHaveTextContent("comet"));
		expect(clone).toHaveBeenCalledWith(
			expect.any(String),
			"https://github.com/owner/comet.git",
			expect.any(String),
			"comet"
		);
		// It's an agent's place once the clone is done.
		await waitFor(() =>
			expect(within(form()).getByRole("button", { name: /Start agent/ })).toBeEnabled()
		);
		expect(within(form()).queryByRole("region", { name: "Clone" })).not.toBeInTheDocument();
	});

	it("says what a failed clone needs, and Remove goes back to the address", async () => {
		await openFields();
		type(address(), "owner/private-app");
		fireEvent.click(cloneButton());
		const banner = await within(form()).findByRole("region", { name: "Clone" });
		await within(banner).findByText("Clone failed");
		expect(banner).toHaveTextContent(/has no sign-in that can read it/);
		expect(within(banner).getByLabelText("Command")).toHaveTextContent("gh auth login");
		expect(within(form()).getByText("The clone has to finish first")).toBeInTheDocument();

		fireEvent.click(within(banner).getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(address()).toHaveValue("owner/private-app"));
		expect(cloneButton()).toBeEnabled();
	});
});

describe("cloning a repository from Settings", () => {
	it("clones it without an agent, and lists it with the projects", async () => {
		renderApp();
		await screen.findByRole("button", { name: "New agent in MaxHQ" });
		const card = within(await settingsCard("Projects"));
		fireEvent.click(card.getByRole("button", { name: "Clone…" }));
		type(card.getByRole("combobox", { name: "Repository" }), "owner/comet");
		fireEvent.click(card.getByRole("button", { name: "Clone" }));

		expect(await card.findByRole("button", { name: "Open comet" })).toBeInTheDocument();
		await waitFor(() =>
			expect(card.queryByRole("region", { name: "Clone" })).not.toBeInTheDocument()
		);
		expect(card.getByRole("button", { name: "Clone…" })).toBeInTheDocument();
	});
});
