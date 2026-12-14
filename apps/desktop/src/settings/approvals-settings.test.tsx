// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ServicesProvider } from "@/app/services";
import { installBrowserFakes } from "@/composer/testing";
import { mockSource } from "@/data/mock-source";
import { watch, withEntities } from "@/sidebar/run-gate-testing";
import type { Entity, RunGateWatch } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { DEVBOX, MAC } from "@maxhq/shared/data/mock-view";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

import { ApprovalsSettings } from "./approvals-settings";

beforeAll(installBrowserFakes);
afterEach(cleanup);

/** The card over the mock devices, with these watches; saves change the view. */
const show = (watches: RunGateWatch[] = []) => {
	const base = withEntities(
		mockSource({ now: () => NOW, tick: false }),
		watches.map((each): Entity => ({ entity: "run_gate_watch", ...each }))
	);
	const setDeviceSettings = vi.fn<DataSource["setDeviceSettings"]>(base.setDeviceSettings);
	const source: DataSource = { ...base, setDeviceSettings };
	render(
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<ApprovalsSettings />
			</FixedNow>
		</ServicesProvider>
	);
	return { setDeviceSettings };
};

/** What each save sent for its device's runs that wait, in order. */
const sent = (setDeviceSettings: ReturnType<typeof show>["setDeviceSettings"]) =>
	setDeviceSettings.mock.calls.map(([settings]) => [settings.device, settings.run_gates]);

const choose = async (combobox: HTMLElement, text: string) => {
	fireEvent.click(combobox);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent?.includes(text));
	if (!found) throw new Error(`No option "${text}"`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};

const picker = () => screen.findByRole("combobox", { name: /^Watching device,/ });

describe("the Approvals card", () => {
	it("picks the device that watches, turning the others off, and goes back to Automatic", async () => {
		const { setDeviceSettings } = show([
			watch({ device: DEVBOX, state: "off", repos: [] }),
			watch({ device: MAC, state: "no_sign_in", repos: [] }),
		]);
		const pick = await picker();
		expect(pick).toHaveTextContent("Automatic");
		fireEvent.click(pick);
		const options = await screen.findAllByRole("option");
		expect(options.map((option) => option.textContent)).toEqual([
			expect.stringContaining("Automatic"),
			expect.stringContaining("devbox"),
			expect.stringContaining("Mac"),
		]);
		expect(options[1]).toHaveTextContent("Not watching");
		expect(options[2]).toHaveTextContent("Sign in to GitHub on this device to watch");
		fireEvent.keyDown(options[0]!, { key: "Escape" });

		await choose(await picker(), "devbox");
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(2));
		expect(sent(setDeviceSettings)).toEqual([
			[DEVBOX, { watch: true, every_seconds: 60, muted: [] }],
			[MAC, { watch: false, every_seconds: 60, muted: [] }],
		]);
		await waitFor(async () => expect(await picker()).toHaveTextContent("devbox"));

		setDeviceSettings.mockClear();
		await choose(await picker(), "Automatic");
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(2));
		expect(sent(setDeviceSettings)).toEqual([
			[DEVBOX, { every_seconds: 60, muted: [] }],
			[MAC, { every_seconds: 60, muted: [] }],
		]);
	});

	it("mutes a repository, sets how often to check, and resets both on the watching device", async () => {
		const { setDeviceSettings } = show([watch({ device: DEVBOX })]);
		const repos = await screen.findByRole("region", { name: "Repositories" });
		expect(within(repos).getByText("octo/app")).toBeInTheDocument();
		expect(within(repos).getByText("Environments: macos-signing")).toBeInTheDocument();
		fireEvent.click(within(repos).getByRole("switch", { name: "Mute octo/app" }));
		await waitFor(() =>
			expect(sent(setDeviceSettings)).toEqual([
				[DEVBOX, { every_seconds: 60, muted: ["github.com/octo/app"] }],
			])
		);
		await waitFor(() =>
			expect(within(repos).getByRole("switch", { name: "Mute octo/app" })).toBeChecked()
		);

		await choose(screen.getByRole("combobox", { name: /^Check every,/ }), "5 minutes");
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{ every_seconds: 300, muted: ["github.com/octo/app"] },
			])
		);

		const reset = await screen.findByRole("button", { name: "Reset to default" });
		await waitFor(() => expect(reset).toBeEnabled());
		await act(async () => {
			fireEvent.click(reset);
		});
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{ every_seconds: 60, muted: [] },
			])
		);
	});

	it("says what the GitHub App lacks, and where to add it", async () => {
		show([watch({ device: DEVBOX, state: "no_actions", repos: [] })]);
		const pick = await screen.findByRole("region", { name: "Watching device" });
		expect(pick).toHaveTextContent("The GitHub App needs Actions: Read");
		expect(within(pick).getByRole("link", { name: "Open your GitHub Apps" })).toHaveAttribute(
			"href",
			"https://github.com/settings/apps"
		);
		cleanup();

		show([watch({ device: DEVBOX, not_granted: ["acme"] })]);
		const again = await screen.findByRole("region", { name: "Watching device" });
		expect(again).toHaveTextContent("acme hasn't accepted Actions: Read");
		expect(
			within(again).getByRole("link", { name: "Open installed GitHub Apps" })
		).toHaveAttribute("href", "https://github.com/settings/installations");
	});

	it("warns when more than one device watches", async () => {
		show([watch({ device: DEVBOX }), watch({ device: MAC })]);
		expect(
			await screen.findByText(
				"More than one device watches, so each pushes the same runs. Pick one to watch."
			)
		).toBeInTheDocument();
	});

	it("has nothing to set while no device watches", async () => {
		show();
		expect(
			await screen.findByText(/No device watches yet, so there's nothing to set this on/)
		).toBeInTheDocument();
		expect(screen.getByRole("combobox", { name: /^Check every,/ })).toHaveAttribute(
			"data-disabled"
		);
		expect(
			screen.getByText("No repository the App reaches has an environment that names you yet.")
		).toBeInTheDocument();
	});
});
