// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { setBadgePrefs } from "@/native/dock-badge";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";
import { DEFAULT_BADGE_PREFS } from "@maxhq/shared/view/badge";

import { NotificationBell } from "./notifications";
import { RUNAWAYS_CLEARED_KEY } from "./runaway-rows";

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

describe("runaway rows", () => {
	const RELEASE = "Release checklist is using 4.3 GB";
	const TIDY = "Tidy old claude.ai pages left vite running";

	/** The Now rows' text, top to bottom. */
	const nowTexts = async () => {
		const now = await screen.findByRole("region", { name: "Now" });
		return within(now)
			.getAllByRole("listitem")
			.map((row) => row.textContent ?? "");
	};

	/** The Now row whose text has `text`. */
	const rowWith = async (text: string) => {
		const now = await screen.findByRole("region", { name: "Now" });
		const row = within(now)
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes(text));
		if (!row) throw new Error(`No Now row with ${text}`);
		return row;
	};

	/** The runaway rows cleared on this Mac, as saved. */
	const saved = (): unknown => JSON.parse(localStorage.getItem(RUNAWAYS_CLEARED_KEY) ?? "null");

	it("lists each runaway at the top of Now, newest first, and counts it", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		const texts = await nowTexts();
		expect(texts[0]).toContain(RELEASE);
		expect(texts[1]).toContain(TIDY);
		expect(Number(bell.textContent)).toBe(texts.length);
	});

	it("lets a runaway row go with its Dismiss, and keeps it gone on this Mac", async () => {
		const bell = await renderBell();
		const count = Number(bell.textContent);
		fireEvent.click(bell);
		const row = await rowWith(TIDY);
		await act(async () => {
			fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
		});
		const texts = await nowTexts();
		expect(texts.some((text) => text.includes(TIDY))).toBe(false);
		expect(texts.some((text) => text.includes(RELEASE))).toBe(true);
		expect(bell).toHaveTextContent(String(count - 1));
		expect(saved()).toEqual([expect.stringMatching(/^runaway:agent-tidy-pages:leftover:/)]);

		cleanup();
		const again = await renderBell();
		expect(again).toHaveTextContent(String(count - 1));
		fireEvent.click(again);
		expect((await nowTexts()).some((text) => text.includes(TIDY))).toBe(false);
	});

	it("takes the runaway rows out with Mark all as read", async () => {
		const bell = await renderBell();
		fireEvent.click(bell);
		await rowWith(RELEASE);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Mark all as read" }));
		});
		const now = screen.getByRole("region", { name: "Now" });
		expect(within(now).queryByText(RELEASE)).toBeNull();
		expect(within(now).queryByText(TIDY)).toBeNull();
		expect(saved()).toHaveLength(2);
	});
});
