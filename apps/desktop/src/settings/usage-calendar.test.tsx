// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { Shell } from "@/App";
import { ServicesProvider } from "@/app/services";
import { mockSource } from "@/data/mock-source";
import { openSettingsWindow } from "@/test/settings";
import type { DeviceId, Timestamp, UsageDayList } from "@maxhq/shared/bindings";
import type { Result } from "@maxhq/shared/data/request-source";
import { DEVBOX, MAC } from "@maxhq/shared/data/mock-view";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

type Answer = (device: DeviceId, bounds: readonly Timestamp[]) => Promise<Result<UsageDayList>>;

// The Mac started 42 turns with 7 agents today, the sample's 25 October,
// and the devbox's maxd is too old to count.
const today: Answer = async (device, bounds) =>
	device === MAC
		? {
				status: "ok",
				data: {
					status: "listed",
					days: bounds
						.slice(1)
						.map((_, i) =>
							i === bounds.length - 2
								? { turns: 42, agents: 7 }
								: { turns: 0, agents: 0 }
						),
				},
			}
		: { status: "ok", data: { status: "too_old" } };

/** The Settings page over the sample source, with the turns `answer` counts. */
const openSettings = async (answer: Answer = today) => {
	const sample = mockSource({ now: () => NOW, tick: false });
	const source = { ...sample, usageDays: vi.fn(answer) };
	render(
		<FixedNow value={NOW}>
			<ServicesProvider source={source} ui={createUiStore()}>
				<Shell />
			</ServicesProvider>
		</FixedNow>
	);
	await screen.findAllByRole("button", { name: /devbox/ });
	const { dialog, nav } = await openSettingsWindow();
	const calendar = within(dialog).getByRole("region", { name: "Activity" });
	return { source, dialog, nav, calendar };
};

// The names of two squares. The tests find them by label, since a role query
// over 371 squares is slow in jsdom.
const BUSY = "42 turns on Sunday, October 25, 2026 · 7 agents";
const QUIET = "No turns on Saturday, October 24, 2026";

describe("the usage calendar", () => {
	it("shows the year at the top of Settings, each day with its turns", async () => {
		const { source, calendar } = await openSettings();

		expect(await within(calendar).findByLabelText(BUSY)).toHaveAttribute("role", "gridcell");
		expect(within(calendar).getByLabelText(QUIET)).toBeInTheDocument();
		expect(
			within(calendar).getByText(
				"42 turns in the last year · Longest streak: 1 day · Current streak: 1 day"
			)
		).toBeInTheDocument();
		expect(
			within(calendar).getByText("Not counted until maxd is updated: devbox.")
		).toBeInTheDocument();
		// One request to each device, for 53 weeks of days through today.
		expect(source.usageDays).toHaveBeenCalledTimes(2);
		const [device, bounds] = source.usageDays.mock.calls[0] ?? [];
		expect([device, source.usageDays.mock.calls[1]?.[0]]).toEqual([MAC, DEVBOX]);
		expect(bounds?.length).toBeGreaterThan(52 * 7);
		expect(bounds?.at(-2)).toBe(new Date(NOW).setHours(0, 0, 0, 0));
	});

	it("says a day over its square as you point, and draws none of the squares for it", async () => {
		const { calendar } = await openSettings();
		const busy = await within(calendar).findByLabelText(BUSY);
		const quiet = within(calendar).getByLabelText(QUIET);
		expect(busy).not.toHaveAttribute("title");
		const formats: { format: unknown } = Intl.DateTimeFormat.prototype;
		const dates = vi.spyOn(formats, "format", "get");

		fireEvent.pointerOver(busy);
		expect(await screen.findByText(BUSY)).toBeInTheDocument();
		fireEvent.pointerOver(quiet);
		expect(await screen.findByText(QUIET)).toBeInTheDocument();
		expect(screen.queryByText(BUSY)).toBeNull();
		// A name between the squares isn't a day.
		fireEvent.pointerOver(within(calendar).getByText("Wed"));
		await waitFor(() => expect(screen.queryByText(QUIET)).toBeNull());
		fireEvent.pointerOver(busy);
		expect(await screen.findByText(BUSY)).toBeInTheDocument();
		fireEvent.pointerLeave(busy.closest('[role="grid"]')!);
		await waitFor(() => expect(screen.queryByText(BUSY)).toBeNull());

		// Drawing the squares once would write a date for each.
		const squares = calendar.querySelectorAll("[data-day]").length;
		expect(dates.mock.calls.length).toBeLessThan(squares);
		dates.mockRestore();
	});

	it("is one stop for Tab, with today first, and goes from day to day by arrow", async () => {
		const { dialog, calendar } = await openSettings();
		const busy = await within(calendar).findByLabelText(BUSY);
		const quiet = within(calendar).getByLabelText(QUIET);
		const stops = () => [...calendar.querySelectorAll('[tabindex="0"]')];
		expect(stops()).toEqual([busy]);

		act(() => busy.focus());
		expect(await screen.findByText(BUSY)).toBeInTheDocument();
		expect(fireEvent.keyDown(busy, { key: "ArrowUp" })).toBe(false);
		expect(quiet).toHaveFocus();
		expect(stops()).toEqual([quiet]);
		expect(await screen.findByText(QUIET)).toBeInTheDocument();
		fireEvent.keyDown(quiet, { key: "ArrowLeft" });
		expect(document.activeElement).toHaveAccessibleName(
			"No turns on Saturday, October 17, 2026"
		);

		// Esc closes Settings, as it does without a tooltip.
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
		await waitFor(() => expect(dialog).not.toBeInTheDocument());
	});

	it("names the months over the weeks and every other weekday", async () => {
		const { calendar } = await openSettings();

		await within(calendar).findByLabelText(BUSY);
		for (const name of ["Nov", "Jan", "Oct", "Mon", "Wed", "Fri", "Less", "More"])
			expect(within(calendar).getByText(name)).toBeInTheDocument();
	});

	it("keeps the count when Settings opens again soon after", async () => {
		const { source, dialog, calendar } = await openSettings();

		await within(calendar).findByLabelText(BUSY);
		fireEvent.keyDown(dialog, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
		const again = await openSettingsWindow();
		const reopened = within(again.dialog).getByRole("region", { name: "Activity" });
		expect(await within(reopened).findByLabelText(BUSY)).toBeInTheDocument();
		expect(source.usageDays).toHaveBeenCalledTimes(2);
	});

	it("names a device it couldn't reach instead of failing", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { calendar } = await openSettings(async () => {
			throw new Error("the link dropped");
		});

		expect(
			await within(calendar).findByText("Couldn't count: Mac and devbox.")
		).toBeInTheDocument();
		expect(
			within(calendar).getByText(
				"0 turns in the last year · Longest streak: 0 days · Current streak: 0 days"
			)
		).toBeInTheDocument();
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it("steps aside while searching", async () => {
		const { nav, dialog } = await openSettings();

		const field = within(nav).getByRole("searchbox", { name: "Search settings" });
		fireEvent.change(field, { target: { value: "sidebar" } });
		expect(await within(dialog).findAllByText(/sidebar/i)).not.toHaveLength(0);
		expect(within(dialog).queryByRole("region", { name: "Activity" })).toBeNull();
	});
});
