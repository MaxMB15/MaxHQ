// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { DEVBOX, DEVBOX_LINK } from "@maxhq/shared/data/mock-view";
import { DEFAULT_CONTAINER_TOKENS } from "@maxhq/shared/forge/container-tokens";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

/** devbox's tab in Settings, the device that makes workspaces. */
const renderDevbox = async () => {
	const source = mockSource({ now: () => NOW, tick: false });
	const ui = createUiStore();
	ui.getState().setMode("devices");
	ui.getState().selectLink(DEVBOX_LINK);
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	fireEvent.click(await screen.findByRole("button", { name: /^Settings for / }));
	await screen.findByRole("dialog", { name: "Settings" });
	await screen.findByRole("region", { name: "Settings for devbox" });
	return { source };
};

const card = () => screen.findByRole("region", { name: "GitLab containers on devbox" });

const choose = async (combobox: HTMLElement, text: string) => {
	fireEvent.click(combobox);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent === text);
	if (!found) throw new Error(`No option "${text}"`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};

describe("the GitLab containers card on a device's tab", () => {
	it("starts at a day and six hours with the API, saves a pick and puts them back", async () => {
		const { source } = await renderDevbox();
		const save = vi.spyOn(source, "setDeviceSettings");
		const containers = await card();
		expect(
			within(containers).getByRole("combobox", { name: "Each token lasts, 1 day" })
		).toBeInTheDocument();
		expect(
			within(containers).getByRole("combobox", { name: "Make the next one, 6 hours" })
		).toBeInTheDocument();
		const api = within(containers).getByRole("switch", { name: "Let agents use GitLab's API" });
		expect(api).toBeChecked();
		const reset = within(containers).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeDisabled();

		await choose(
			within(containers).getByRole("combobox", { name: /^Each token lasts,/ }),
			"7 days"
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({
					device: DEVBOX,
					gitlab_containers: { ...DEFAULT_CONTAINER_TOKENS, token_days: 7 },
				})
			)
		);
		fireEvent.click(api);
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({
					gitlab_containers: { ...DEFAULT_CONTAINER_TOKENS, token_days: 7, api: false },
				})
			)
		);
		await waitFor(() => expect(reset).toBeEnabled());
		fireEvent.click(reset);
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ gitlab_containers: DEFAULT_CONTAINER_TOKENS })
			)
		);
	});

	it("gives the device a token for one project, shows it and forgets it", async () => {
		const { source } = await renderDevbox();
		const give = vi.spyOn(source, "setForgeProjectToken");
		const forget = vi.spyOn(source, "forgetCredential");
		const containers = await card();
		expect(
			within(containers).getByText(
				"No tokens yet. A container makes its own when it first clones."
			)
		).toBeInTheDocument();

		const form = within(containers).getByRole("form", { name: "Give a token for a project" });
		fireEvent.change(within(form).getByRole("textbox", { name: "Project" }), {
			target: { value: "app" },
		});
		expect(
			within(form).getByText("Give the project's full path, such as group/app.")
		).toBeInTheDocument();
		fireEvent.change(within(form).getByRole("textbox", { name: "Project" }), {
			target: { value: "group/app" },
		});
		const field = within(form).getByLabelText("Token");
		fireEvent.input(field, { target: { value: "test-not-a-real-token" } });
		fireEvent.click(within(form).getByRole("button", { name: "Send" }));
		await waitFor(() =>
			expect(give).toHaveBeenCalledWith(
				DEVBOX,
				"gitlab",
				"gitlab.com",
				"group/app",
				"test-not-a-real-token",
				{ read_only: false }
			)
		);
		// The field never keeps it.
		expect((field as HTMLInputElement).value).toBe("");

		const row = await within(containers).findByRole("group", {
			name: "group/app on gitlab.com",
		});
		expect(within(row).getByText("Given by you")).toBeInTheDocument();
		fireEvent.click(within(row).getByRole("button", { name: "Forget" }));
		fireEvent.click(await within(row).findByRole("button", { name: "Forget" }));
		await waitFor(() => expect(forget).toHaveBeenCalled());
		await waitFor(() =>
			expect(
				within(containers).queryByRole("group", { name: "group/app on gitlab.com" })
			).toBeNull()
		);
	});
});
