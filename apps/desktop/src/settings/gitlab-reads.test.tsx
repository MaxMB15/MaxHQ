// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { deviceCard, openDeviceTab } from "@/test/settings";
import { MAC } from "@maxhq/shared/data/mock-view";
import { DEFAULT_GITLAB_SETTINGS } from "@maxhq/shared/forge/gitlab-settings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

/** This Mac's tab in Settings, after it signs in to gitlab.com, unless `signIn` is false. */
const renderMac = async (signIn = true) => {
	const source = mockSource({ now: () => NOW, tick: false });
	if (signIn)
		await source.setForgeToken(MAC, "gitlab", "gitlab.com", "test-not-a-real-token", {});
	const ui = createUiStore();
	ui.getState().setMode("devices");
	ui.getState().selectLink("link-mac");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={ui} />
		</FixedNow>
	);
	fireEvent.click(await screen.findByRole("button", { name: /^Settings for / }));
	await screen.findByRole("dialog", { name: "Settings" });
	return { source };
};

const card = () => deviceCard("Network", "GitLab settings for Mac");

const choose = async (combobox: HTMLElement, text: string) => {
	fireEvent.click(combobox);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent === text);
	if (!found) throw new Error(`No option "${text}"`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};

describe("the GitLab card on a device's tab", () => {
	it("shows only on a device signed in to a GitLab", async () => {
		await renderMac(false);
		await openDeviceTab("Mac", "Network");
		expect(screen.queryByRole("region", { name: "GitLab settings for Mac" })).toBeNull();
	});

	it("starts at the defaults, saves a preset and puts them back with Reset to default", async () => {
		const { source } = await renderMac();
		const save = vi.spyOn(source, "setDeviceSettings");
		const gitlab = await card();
		expect(
			within(gitlab).getByRole("combobox", {
				name: "Read a quiet merge request every, 10 minutes",
			})
		).toBeInTheDocument();
		expect(
			within(gitlab).getByRole("combobox", {
				name: "Leave for you each hour, 1,000 requests",
			})
		).toBeInTheDocument();
		const reset = within(gitlab).getByRole("button", { name: "Reset to default" });
		expect(reset).toBeDisabled();

		await choose(
			within(gitlab).getByRole("combobox", { name: /^Read a quiet merge request every,/ }),
			"30 minutes"
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({
					device: MAC,
					gitlab: { ...DEFAULT_GITLAB_SETTINGS, quiet_minutes: 30 },
				})
			)
		);
		await waitFor(() => expect(reset).toBeEnabled());
		fireEvent.click(reset);
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(
				expect.objectContaining({ gitlab: DEFAULT_GITLAB_SETTINGS })
			)
		);
	});

	it("sets how often GitLab events tasks check, without a webhook and behind one", async () => {
		const { source } = await renderMac();
		const save = vi.spyOn(source, "setDeviceSettings");
		const gitlab = await card();
		expect(
			within(gitlab).getByRole("combobox", { name: "Check for events every, 2 minutes" })
		).toBeInTheDocument();
		await choose(
			within(gitlab).getByRole("combobox", { name: /^Check behind a webhook every,/ }),
			"30 minutes"
		);
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({
					gitlab: { ...DEFAULT_GITLAB_SETTINGS, backstop_minutes: 30 },
				})
			)
		);
	});

	it("takes a value you type after Custom…, within what maxd keeps", async () => {
		const { source } = await renderMac();
		const save = vi.spyOn(source, "setDeviceSettings");
		const gitlab = await card();
		await choose(
			within(gitlab).getByRole("combobox", { name: /^Leave for you each minute,/ }),
			"Custom…"
		);
		const field = within(gitlab).getByRole("textbox", { name: "Leave for you each minute" });
		fireEvent.change(field, { target: { value: "500" } });
		fireEvent.keyDown(field, { key: "Enter" });
		expect(within(gitlab).getByRole("alert")).toHaveTextContent(
			"A whole number from 0 to 100."
		);
		fireEvent.change(field, { target: { value: "35" } });
		fireEvent.keyDown(field, { key: "Enter" });
		await waitFor(() =>
			expect(save).toHaveBeenCalledWith(
				expect.objectContaining({
					gitlab: { ...DEFAULT_GITLAB_SETTINGS, reserve_minute: 35 },
				})
			)
		);
	});
});
