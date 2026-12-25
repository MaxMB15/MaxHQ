// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for how long a device keeps the files in old conversations.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { choose, openDeviceTab } from "@/test/settings";
import { ATTACHMENT_DAYS_SINCE, type Entity } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const openCard = async (wrap = (source: DataSource) => source) => {
	const source = wrap(mockSource({ now: () => NOW, tick: false }));
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await screen.findByRole("button", { name: "New agent in MaxHQ" });
	await openDeviceTab("Mac", "Files");
	const card = within(
		await screen.findByRole("region", { name: "Files in conversations on Mac" })
	);
	return { card, save: vi.spyOn(source, "setDeviceSettings") };
};

const keep = (card: ReturnType<typeof within>) =>
	card.getByRole("combobox", { name: /^Keep them for,/ });

describe("how long a device keeps files in conversations", () => {
	it("is 90 days, and can be forever or a time of your own", async () => {
		const { card, save } = await openCard();
		expect(card.getByText(/Agents in your sidebar always keep theirs/)).toBeInTheDocument();
		expect(card.getByRole("button", { name: "Reset to default" })).toBeDisabled();
		await choose(keep(card), "Forever");
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ attachment_days: 0 }))
		);

		await choose(keep(card), "Custom…");
		const typed = card.getByRole("textbox", { name: "Keep them for" });
		fireEvent.change(typed, { target: { value: "45" } });
		fireEvent.keyDown(typed, { key: "Enter" });
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ attachment_days: 45 }))
		);

		await waitFor(() =>
			expect(card.getByRole("button", { name: "Reset to default" })).toBeEnabled()
		);
		fireEvent.click(card.getByRole("button", { name: "Reset to default" }));
		await waitFor(() =>
			expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ attachment_days: 90 }))
		);
	});

	it("says a device whose maxd keeps every file needs an update", async () => {
		const { card } = await openCard((source) => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity =>
					e.entity === "device_link" ? { ...e, protocol: ATTACHMENT_DAYS_SINCE - 1 } : e
				);
				return { ...snapshot, entities };
			},
		}));
		expect(
			card.getByText("Mac's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
		expect(keep(card)).toBeDisabled();
	});
});
