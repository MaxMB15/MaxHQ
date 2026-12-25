// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { STEPS_KEY } from "@/agent-view/steps-pref";
import { ServicesProvider } from "@/app/services";
import { fakeSource, heldAgent, installBrowserFakes } from "@/composer/testing";

import { ConversationSection } from "./conversation-settings";

beforeAll(installBrowserFakes);
afterEach(() => localStorage.clear());

const show = async () => {
	render(
		<ServicesProvider source={fakeSource({ agent: heldAgent() }).source}>
			<ConversationSection />
		</ServicesProvider>
	);
	await act(async () => {});
	return within(screen.getByRole("radiogroup", { name: "Steps of a finished turn" }));
};

describe("steps of a finished turn", () => {
	it("all show until you pick another, which this computer keeps", async () => {
		const choices = await show();
		expect(choices.getAllByRole("radio")).toHaveLength(3);
		const all = choices.getByRole("radio", { name: "Show all steps" });
		expect(all).toBeChecked();
		expect(all).toHaveAccessibleDescription("Every step stays where it is.");

		fireEvent.click(choices.getByRole("radio", { name: "Only the answer" }));
		expect(choices.getByRole("radio", { name: "Only the answer" })).toBeChecked();
		expect(localStorage.getItem(STEPS_KEY)).toBe("answer");
	});

	it("have an example of each", async () => {
		const choices = await show();
		expect(choices.getAllByText("Fixed. It stays on one line now.")).toHaveLength(3);
		expect(choices.getAllByText("It wraps in a small window.")).toHaveLength(2);
		expect(choices.getByText("Worked for 6 min · 2 steps")).toBeInTheDocument();
		expect(choices.getByText("Worked for 6 min · 3 steps")).toBeInTheDocument();
	});

	it("takes up what another window picks", async () => {
		const choices = await show();
		act(() => {
			window.dispatchEvent(
				new StorageEvent("storage", { key: STEPS_KEY, newValue: "messages" })
			);
		});
		expect(choices.getByRole("radio", { name: "Fold steps" })).toBeChecked();
	});
});
