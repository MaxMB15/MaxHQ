// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { promptPrefs, setPromptPrefs } from "@/app/prompt-prefs";
import { ServicesProvider } from "@/app/services";
import { installBrowserFakes } from "@/composer/testing";
import { mockSource } from "@/data/mock-source";
import {
	DEFAULT_ACTION_SETTINGS,
	DEFAULT_PROMPT_PREFS,
	PROMPT_PREFS_KEY,
} from "@maxhq/shared/actions/settings";
import type { Entity } from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";

import { ActionTimingCard, NeedsYouCard } from "./action-settings";
import { ColorsCard } from "./color-settings";

beforeAll(installBrowserFakes);
afterEach(() => {
	cleanup();
	setPromptPrefs(DEFAULT_PROMPT_PREFS);
	localStorage.clear();
});

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

/**
 * The mock source, with every device's maxd speaking `protocol` when given.
 * A field stands before the card, as the composer does behind Settings.
 */
const show = (protocol?: number) => {
	const base = mockSource({ now: () => NOW, tick: false });
	const setDeviceSettings = vi.fn<DataSource["setDeviceSettings"]>(async () => DONE);
	const source: DataSource = {
		...base,
		setDeviceSettings,
		snapshot: async () => {
			const snapshot = await base.snapshot();
			if (protocol === undefined) return snapshot;
			const entities = snapshot.entities.map((e): Entity =>
				e.entity === "device_link" ? { ...e, protocol } : e
			);
			return { ...snapshot, entities };
		},
	};
	render(
		<ServicesProvider source={source}>
			<FixedNow value={NOW}>
				<input aria-label="Behind" />
				<ColorsCard />
				<NeedsYouCard />
				<ActionTimingCard />
			</FixedNow>
		</ServicesProvider>
	);
	return { setDeviceSettings };
};

const choose = async (combobox: HTMLElement, text: string) => {
	fireEvent.click(combobox);
	const found = (await screen.findAllByRole("option")).find((o) => o.textContent?.includes(text));
	if (!found) throw new Error(`No option "${text}"`);
	fireEvent.pointerDown(found, { pointerType: "mouse" });
	fireEvent.click(found);
};

/** Lets a closed list give the focus back, which it does a moment later. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

/** Types into whatever has the focus, as a keyboard does, and presses Enter. */
const type = (text: string) => {
	const at = document.activeElement as HTMLInputElement;
	fireEvent.change(at, { target: { value: text } });
	fireEvent.keyDown(at, { key: "Enter" });
};

const part = (name: string) => screen.getByRole("region", { name });

describe("the settings for what waits on you", () => {
	it("picks each prompt's color, keeps it and paints it, and resets both", () => {
		show();
		const colors = part("Colors");
		const questions = within(colors).getByRole("radiogroup", { name: "Questions" });
		expect(within(questions).getByRole("radio", { name: "Green" })).toBeChecked();
		fireEvent.click(within(questions).getByRole("radio", { name: "Blue" }));
		expect(promptPrefs().question).toBe("blue");
		expect(JSON.parse(localStorage.getItem(PROMPT_PREFS_KEY) ?? "{}")).toMatchObject({
			question: "blue",
			action: "orange",
		});
		const root = document.documentElement.style;
		expect(root.getPropertyValue("--pick-question-dark")).toBe("#4692f6");
		expect(root.getPropertyValue("--pick-question-light")).toBe("#0b67d6");
		expect(root.getPropertyValue("--pick-action-dark")).toBe("");

		const actions = within(colors).getByRole("radiogroup", { name: "Actions" });
		fireEvent.change(within(actions).getByLabelText("Actions, Custom…"), {
			target: { value: "#AA33CC" },
		});
		expect(promptPrefs().action).toBe("#aa33cc");
		expect(root.getPropertyValue("--pick-action-light")).toBe("#aa33cc");

		// Both cards show in each theme.
		const preview = within(colors).getByRole("group", { name: "Preview" });
		expect(within(preview).getAllByText("A question for you")).toHaveLength(2);
		expect(within(preview).getAllByText("Plug your iPhone into this Mac")).toHaveLength(2);

		fireEvent.click(within(colors).getByRole("button", { name: "Reset to default" }));
		expect(promptPrefs()).toEqual(DEFAULT_PROMPT_PREFS);
		expect(root.getPropertyValue("--pick-question-dark")).toBe("");
		expect(within(colors).getByRole("button", { name: "Reset to default" })).toBeDisabled();
	});

	it("sets how long a row pulses, with a custom value, and what Later offers", async () => {
		show();
		const needs = part("Needs you");
		await choose(
			within(needs).getByRole("combobox", { name: /^Pulse a new action for,/ }),
			"Custom…"
		);
		const field = within(needs).getByRole("textbox", { name: "Pulse a new action for" });
		fireEvent.change(field, { target: { value: "2000" } });
		fireEvent.keyDown(field, { key: "Enter" });
		expect(within(needs).getByRole("alert")).toHaveTextContent(
			"A whole number from 0 to 1,440."
		);
		fireEvent.change(field, { target: { value: "45" } });
		fireEvent.keyDown(field, { key: "Enter" });
		expect(promptPrefs().pulseMinutes).toBe(45);

		const later = within(needs).getByRole("group", { name: "Later offers" });
		fireEvent.click(within(later).getByRole("button", { name: "Remove 15 minutes" }));
		expect(promptPrefs().laterMinutes).toEqual([60, 180]);
		fireEvent.click(within(later).getByRole("button", { name: /^Add/ }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "30 minutes" }));
		expect(promptPrefs().laterMinutes).toEqual([30, 60, 180]);
	});

	it("gives Custom… the keyboard, not the field used before the list opened", async () => {
		show();
		const behind = screen.getByRole<HTMLInputElement>("textbox", { name: "Behind" });
		behind.focus();
		const needs = part("Needs you");
		const pulse = within(needs).getByRole("combobox", { name: /^Pulse a new action for,/ });
		await choose(pulse, "Custom…");
		await settle();
		expect(
			within(needs).getByRole("textbox", { name: "Pulse a new action for" })
		).toHaveFocus();
		type("45");
		expect(promptPrefs().pulseMinutes).toBe(45);
		expect(
			within(needs).getByRole("combobox", { name: "Pulse a new action for, 45 minutes" })
		).toHaveFocus();

		behind.focus();
		const later = within(needs).getByRole("group", { name: "Later offers" });
		fireEvent.click(within(later).getByRole("button", { name: /^Add/ }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Custom…" }));
		await settle();
		expect(within(later).getByRole("textbox", { name: "Later offers" })).toHaveFocus();
		type("25");
		expect(promptPrefs().laterMinutes).toContain(25);
		expect(behind).toHaveValue("");
	});

	it("saves a device's action timing with its other settings, and resets it", async () => {
		const { setDeviceSettings } = show();
		const timing = part("Action timing");
		await choose(
			await within(timing).findByRole("combobox", { name: /^Optional actions wait,/ }),
			"1 hour"
		);
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledOnce());
		const sent = setDeviceSettings.mock.calls[0]![0];
		expect(sent.device).toBe("dev-mac");
		expect(sent.actions).toEqual({ ...DEFAULT_ACTION_SETTINGS, fallback_minutes: 60 });
		// The device's other settings go as it keeps them.
		expect(sent.idle_release_minutes).toBeDefined();

		const reminders = within(timing).getByRole("group", { name: "Remind me" });
		fireEvent.click(within(reminders).getByRole("button", { name: "Remove 30 minutes" }));
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(2));
		expect(setDeviceSettings.mock.calls[1]![0].actions?.reminders).toEqual([240]);
		fireEvent.click(within(timing).getByRole("switch", { name: "Remind me" }));
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(3));
		expect(setDeviceSettings.mock.calls[2]![0].actions?.reminders).toEqual([]);

		fireEvent.click(within(timing).getByRole("button", { name: "Reset to default" }));
		await waitFor(() => expect(setDeviceSettings).toHaveBeenCalledTimes(4));
		expect(setDeviceSettings.mock.calls[3]![0].actions).toEqual(DEFAULT_ACTION_SETTINGS);
	});

	it("says to update a maxd from before actions, and changes nothing there", async () => {
		const { setDeviceSettings } = show(88);
		const timing = part("Action timing");
		expect(
			await within(timing).findByText("Mac's maxd is too old for these. Update it first.")
		).toBeInTheDocument();
		expect(
			within(timing).getByRole("combobox", { name: /^Optional actions wait,/ })
		).toBeDisabled();
		expect(within(timing).getByRole("switch", { name: "Remind me" })).toHaveAttribute(
			"data-disabled"
		);
		expect(setDeviceSettings).not.toHaveBeenCalled();
	});
});
