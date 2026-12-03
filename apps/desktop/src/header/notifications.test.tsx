// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { setBadgePrefs } from "@/native/dock-badge";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { DEFAULT_BADGE_PREFS } from "@maxhq/shared/view/badge";

import { NotificationBell } from "./notifications";

beforeEach(() => {
	localStorage.clear();
	setBadgePrefs(DEFAULT_BADGE_PREFS);
});

/** The bell over the sample agents, once it counts the ones that need you. */
const renderBell = async () => {
	await act(async () => {
		render(
			<FixedNow value={NOW}>
				<ServicesProvider
					source={mockSource({ now: () => NOW, tick: false })}
					ui={createUiStore()}
				>
					<NotificationBell />
				</ServicesProvider>
			</FixedNow>
		);
	});
	return screen.findByRole("button", { name: /^\d+ agents? needs? you$/ });
};

describe("the bell", () => {
	it("shows its count only while Show the badge is on, and opens either way", async () => {
		const bell = await renderBell();
		const count = bell.textContent!;
		expect(count).toMatch(/^\d+$/);

		act(() => setBadgePrefs({ show: false }));
		expect(bell).toHaveTextContent(/^$/);
		expect(bell).toHaveAccessibleName("Notifications");

		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		expect(within(now).getAllByRole("listitem")).toHaveLength(Number(count));

		act(() => setBadgePrefs({ show: true }));
		expect(bell).toHaveTextContent(count);
		expect(bell).toHaveAccessibleName(/^\d+ agents? needs? you$/);
	});

	it("lets one row go with its Dismiss, and the count follows", async () => {
		const bell = await renderBell();
		const count = Number(bell.textContent);
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const dismiss = within(now).getAllByRole("button", { name: "Dismiss" });
		expect(dismiss).toHaveLength(count);
		await act(async () => {
			fireEvent.click(dismiss[0]!);
		});
		expect(within(now).getAllByRole("listitem")).toHaveLength(count - 1);
		expect(bell).toHaveTextContent(String(count - 1));
	});

	it("takes every row out with Mark all as read, waiting and failed ones too", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		const now = await screen.findByRole("region", { name: "Now" });
		const reasons = within(now)
			.getAllByRole("listitem")
			.map((row) => row.textContent);
		// The sample has a prompt waiting and an agent that failed.
		expect(reasons.some((text) => text?.includes("Asking for permission"))).toBe(true);
		expect(reasons.some((text) => text?.includes("Stopped with an error"))).toBe(true);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
		});
		expect(within(now).queryAllByRole("listitem")).toEqual([]);
		expect(within(now).getByText("Nothing needs you right now")).toBeInTheDocument();
		expect(bell).toHaveAccessibleName("No agent needs you");
	});
});
