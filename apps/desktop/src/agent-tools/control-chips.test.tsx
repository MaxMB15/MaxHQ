// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import type { ControlUntil } from "@maxhq/shared/bindings";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { formatClock } from "@maxhq/shared/status/format";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const MAC = "dev-mac";
const HOLDER = "agent-release";
const TARGET = "agent-weekly-report";

/** The app on the sample data, where Release checklist already controls Weekly report page. */
const renderControlled = async (until: ControlUntil = "revoked") => {
	const source = mockSource({ now: () => NOW, tick: false });
	const takeBackControl = vi.spyOn(source, "takeBackControl");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await act(() => source.grantControl(HOLDER, MAC, TARGET, MAC, until, null));
	return { source, takeBackControl };
};

const openAgent = async (title: RegExp) => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const maxhq = await within(nav).findByRole("region", { name: "MaxHQ" });
	fireEvent.click(within(maxhq).getByRole("option", { name: title }));
	await screen.findByRole("heading", { level: 1, name: title });
};

/** The popover a chip opened. */
const popover = () =>
	waitFor(() => {
		const found = document.querySelector<HTMLElement>('[data-slot="popover-popup"]');
		expect(found).not.toBeNull();
		return within(found!);
	});

describe("the control chips", () => {
	it("shows Controls on the holder, with since when and until when, and takes it back", async () => {
		const { takeBackControl } = await renderControlled();
		await openAgent(/Release checklist/);
		fireEvent.click(await screen.findByRole("button", { name: "Controls Weekly report page" }));
		const pop = await popover();
		expect(
			pop.getByText(`Since your message at ${formatClock(NOW)} · until you take it back`)
		).toBeInTheDocument();
		expect(pop.queryByRole("button", { name: "Who can reach this agent" })).toBeNull();
		fireEvent.click(pop.getByRole("button", { name: "Take back control" }));

		await waitFor(() =>
			expect(screen.queryByRole("button", { name: "Controls Weekly report page" })).toBeNull()
		);
		expect(takeBackControl).toHaveBeenCalledWith(HOLDER, MAC, TARGET, MAC);
	});

	it("shows Controlled by on the target, until the reply ends, and opens the holder", async () => {
		await renderControlled("reply_ends");
		await openAgent(/Weekly report page/);
		fireEvent.click(
			await screen.findByRole("button", { name: "Controlled by Release checklist" })
		);
		const pop = await popover();
		expect(
			pop.getByText(
				`Since your message at ${formatClock(NOW)} · until Release checklist finishes this reply`
			)
		).toBeInTheDocument();
		fireEvent.click(pop.getByRole("button", { name: "Open Release checklist" }));
		expect(
			await screen.findByRole("heading", { level: 1, name: /Release checklist/ })
		).toBeInTheDocument();
	});

	it("opens who can reach the target, where its pill's control can be taken back", async () => {
		const { takeBackControl } = await renderControlled();
		await openAgent(/Weekly report page/);
		fireEvent.click(
			await screen.findByRole("button", { name: "Controlled by Release checklist" })
		);
		fireEvent.click(
			(await popover()).getByRole("button", { name: "Who can reach this agent" })
		);

		const sheet = within(
			await screen.findByRole("dialog", { name: "Who can reach Weekly report page" })
		);
		const row = sheet
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes("from your message"))!;
		expect(row).toHaveTextContent(/^Release checklistCan control · from your message/);
		fireEvent.click(within(row).getByRole("button", { name: "Take back" }));
		await waitFor(() => expect(takeBackControl).toHaveBeenCalledWith(HOLDER, MAC, TARGET, MAC));
		await waitFor(() =>
			expect(
				screen.queryByRole("button", { name: "Controlled by Release checklist" })
			).toBeNull()
		);
	});

	it("takes a pill's control back from the holder's Agent access sheet", async () => {
		const { takeBackControl } = await renderControlled();
		await openAgent(/Release checklist/);
		fireEvent.click(screen.getByRole("button", { name: "More" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: /Agent access/ }));
		const sheet = within(await screen.findByRole("dialog", { name: "Agent access" }));
		const row = sheet
			.getAllByRole("listitem")
			.find((item) => item.textContent?.includes("from your message"))!;
		expect(row).toHaveTextContent(/^Weekly report page/);
		fireEvent.click(within(row).getByRole("button", { name: "Take back" }));
		await waitFor(() => expect(takeBackControl).toHaveBeenCalledWith(HOLDER, MAC, TARGET, MAC));
	});
});
