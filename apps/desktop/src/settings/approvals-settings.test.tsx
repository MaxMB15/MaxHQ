// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { APPROVAL_PREFS_KEY, DEFAULT_APPROVAL_PREFS, setApprovalPrefs } from "@/app/approval-prefs";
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
afterEach(() => {
	cleanup();
	setApprovalPrefs(DEFAULT_APPROVAL_PREFS);
});

/** What GitLab's settings are at their defaults. */
const GITLAB = { manual_jobs: "blocking", pipeline_days: 7, start_approved: true };

/** What the settings about answers are at their defaults, GitLab's with them. */
const ANSWERS = { phones_approve: true, finished_minutes: 60, ...GITLAB };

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
			[DEVBOX, { watch: true, every_seconds: 60, muted: [], ...ANSWERS }],
			[MAC, { watch: false, every_seconds: 60, muted: [], ...ANSWERS }],
		]);
		await waitFor(async () => expect(await picker()).toHaveTextContent("devbox"));

		setDeviceSettings.mockClear();
		await choose(await picker(), "Automatic");
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(2));
		expect(sent(setDeviceSettings)).toEqual([
			[DEVBOX, { every_seconds: 60, muted: [], ...ANSWERS }],
			[MAC, { every_seconds: 60, muted: [], ...ANSWERS }],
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
				[DEVBOX, { every_seconds: 60, muted: ["github.com/octo/app"], ...ANSWERS }],
			])
		);
		await waitFor(() =>
			expect(within(repos).getByRole("switch", { name: "Mute octo/app" })).toBeChecked()
		);

		await choose(screen.getByRole("combobox", { name: /^Check every,/ }), "5 minutes");
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{ every_seconds: 300, muted: ["github.com/octo/app"], ...ANSWERS },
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
				{ every_seconds: 60, muted: [], ...ANSWERS },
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

	it("sets whether this Mac asks first, whether phones approve and how long a finished run stays", async () => {
		const { setDeviceSettings } = show([watch({ device: DEVBOX })]);
		const part = await screen.findByRole("region", { name: "Approve and Reject" });
		const confirm = within(part).getByRole("switch", { name: "Confirm before answering" });
		expect(confirm).toBeChecked();
		fireEvent.click(confirm);
		await waitFor(() => expect(confirm).not.toBeChecked());
		expect(localStorage.getItem(APPROVAL_PREFS_KEY)).toBe(JSON.stringify({ confirm: false }));
		expect(setDeviceSettings).not.toHaveBeenCalled();

		const phones = within(part).getByRole("switch", { name: "Phones may approve" });
		expect(phones).toBeChecked();
		expect(part).toHaveTextContent("On devbox.");
		fireEvent.click(phones);
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{
					every_seconds: 60,
					muted: [],
					phones_approve: false,
					finished_minutes: 60,
					...GITLAB,
				},
			])
		);

		await choose(
			within(part).getByRole("combobox", { name: /^Keep a finished run's card,/ }),
			"24 hours"
		);
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{
					every_seconds: 60,
					muted: [],
					phones_approve: false,
					finished_minutes: 1440,
					...GITLAB,
				},
			])
		);

		// Reset puts all three back.
		const reset = await screen.findByRole("button", { name: "Reset to default" });
		await act(async () => {
			fireEvent.click(reset);
		});
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				DEVBOX,
				{ every_seconds: 60, muted: [], ...ANSWERS },
			])
		);
		await waitFor(() => expect(confirm).toBeChecked());
	});

	it("shows the GitLabs each device watches and sets GitLab's choices on those devices", async () => {
		const gitlab = {
			forge: "gitlab" as const,
			host: "gitlab.com",
			state: "watching" as const,
			login: "octo",
			read_only: false,
			checked_at: NOW,
			problem: null,
		};
		const { setDeviceSettings } = show([
			watch({
				device: DEVBOX,
				state: "no_app",
				hosts: [gitlab],
				repos: [
					{
						forge: "gitlab",
						host: "gitlab.com",
						repo: "group/app",
						environments: [],
						muted: false,
						manual_jobs: true,
					},
				],
			}),
			watch({ device: MAC, state: "watching", hosts: [gitlab] }),
		]);
		const part = await screen.findByRole("region", { name: "GitLab" });
		expect(part).toHaveTextContent("Watched on devbox as octo");
		expect(part).toHaveTextContent(/More than one device watches gitlab\.com/);
		const repos = screen.getByRole("region", { name: "Repositories" });
		expect(
			within(repos).getByText("Deployments held for approval, and manual jobs")
		).toBeInTheDocument();

		await choose(
			within(part).getByRole("combobox", { name: /^Manual jobs,/ }),
			"Every manual job"
		);
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(2));
		expect(sent(setDeviceSettings).map(([device, run_gates]) => [device, run_gates])).toEqual([
			[DEVBOX, { every_seconds: 60, muted: [], ...ANSWERS, manual_jobs: "all" }],
			[MAC, { every_seconds: 60, muted: [], ...ANSWERS, manual_jobs: "all" }],
		]);

		fireEvent.click(
			within(part).getByRole("switch", { name: "Start a deployment once approved" })
		);
		await waitFor(() =>
			expect(sent(setDeviceSettings).at(-1)).toEqual([
				MAC,
				{
					every_seconds: 60,
					muted: [],
					...ANSWERS,
					manual_jobs: "all",
					start_approved: false,
				},
			])
		);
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
