// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for the files a device saves around turns, and a project's
// switch for it.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openDeviceTab, openProjectSettings, openSettingsWindow } from "@/test/settings";
import { type Entity, SAVED_FILES_SINCE } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const CARD = "Files saved for rewinding on Mac";

const renderApp = async (wrap = (source: DataSource) => source) => {
	const source = wrap(mockSource({ now: () => NOW, tick: false }));
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await screen.findByRole("button", { name: "New agent in MaxHQ" });
	return source;
};

const oldMaxd = (source: DataSource): DataSource => ({
	...source,
	snapshot: async () => {
		const snapshot = await source.snapshot();
		const entities = snapshot.entities.map((e): Entity =>
			e.entity === "device_link" ? { ...e, protocol: SAVED_FILES_SINCE - 1 } : e
		);
		return { ...snapshot, entities };
	},
});

const openCard = async (wrap?: (source: DataSource) => DataSource) => {
	const source = await renderApp(wrap);
	await openDeviceTab("Mac", "Files");
	const card = within(await screen.findByRole("region", { name: CARD }));
	return { source, card, save: vi.spyOn(source, "setDeviceSettings") };
};

describe("a device's saved files", () => {
	it("says what's kept, where and what isn't, and turns off", async () => {
		const { card, save } = await openCard();
		expect(card.getByText(/on Mac and never leave that device/)).toBeInTheDocument();
		expect(
			card.getByText(/Files git ignores, files that look like secrets/)
		).toBeInTheDocument();
		const on = card.getByRole("switch", { name: "Save files around each turn" });
		expect(on).toBeChecked();
		fireEvent.click(on);
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![0].saved_files).toEqual({
			on: false,
			max_files: 50_000,
			keep_days: 30,
			max_mib: 2048,
		});
		expect(await card.findByText("Saved")).toBeInTheDocument();
		expect(card.getByRole("combobox", { name: /^Keep them for,/ })).toBeDisabled();
	});

	it("deletes everything once you agree, and then has nothing to delete", async () => {
		const { source, card } = await openCard();
		const remove = vi.spyOn(source, "deleteSavedFiles");
		expect(await card.findByText("413 MB for 14 agents")).toBeInTheDocument();
		const button = card.getByRole("button", { name: "Delete everything saved" });
		fireEvent.click(button);
		const ask = within(
			await screen.findByRole("alertdialog", { name: "Delete the files saved on Mac?" })
		);
		fireEvent.click(ask.getByRole("button", { name: "Cancel" }));
		expect(remove).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

		fireEvent.click(button);
		// The next question comes a moment after the one before it closed.
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
		await waitFor(() => expect(remove).toHaveBeenCalledExactlyOnceWith("dev-mac"));
		expect(await card.findByText("Nothing is saved.")).toBeInTheDocument();
		expect(button).toBeDisabled();
	});

	it("can't change on a maxd too old for it, which is asked nothing", async () => {
		const asked = vi.fn();
		const { card } = await openCard((source) => ({
			...oldMaxd(source),
			readSavedFiles: asked,
		}));
		expect(
			card.getByText("Mac's maxd is too old for these. Update it first.")
		).toBeInTheDocument();
		expect(card.getByRole("switch")).toHaveAttribute("aria-disabled", "true");
		expect(card.getByRole("button", { name: "Delete everything saved" })).toBeDisabled();
		expect(asked).not.toHaveBeenCalled();
	});

	it("turns up in a search of the settings", async () => {
		await renderApp();
		const { dialog, nav } = await openSettingsWindow();
		fireEvent.change(within(nav).getByRole("searchbox"), { target: { value: "rewinding" } });
		fireEvent.click(within(nav).getByRole("button", { name: /rewinding/ }));
		expect(await within(dialog).findByRole("region", { name: CARD })).toBeInTheDocument();
	});
});

describe("a project's switch for saved files", () => {
	const open = async (wrap?: (source: DataSource) => DataSource) => {
		const source = await renderApp(wrap);
		const dialog = await openProjectSettings("MaxHQ");
		return { source, dialog: within(dialog) };
	};

	it("saves a project whatever its size", async () => {
		const { source, dialog } = await open();
		const save = vi.spyOn(source, "setProjectSaving");
		const card = within(dialog.getByRole("region", { name: CARD }));
		expect(card.getByText(/checkouts with up to 50,000 files/)).toBeInTheDocument();
		const large = card.getByRole("switch", { name: "Save this project whatever its size" });
		expect(large).not.toBeChecked();
		fireEvent.click(large);
		await waitFor(() =>
			expect(save).toHaveBeenCalledExactlyOnceWith("dev-mac", "proj-maxhq", true)
		);
		expect(await card.findByText("Saved")).toBeInTheDocument();
		expect(large).toBeChecked();
	});

	it("goes back when the device refuses", async () => {
		const { source, dialog } = await open();
		const reason = "These settings belong to another device.";
		vi.spyOn(source, "setProjectSaving").mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason },
		});
		const card = within(dialog.getByRole("region", { name: CARD }));
		fireEvent.click(card.getByRole("switch"));
		expect(await card.findByText(reason)).toBeInTheDocument();
		expect(card.getByRole("switch")).not.toBeChecked();
	});

	it("isn't there for a maxd that saves no files", async () => {
		const { dialog } = await open(oldMaxd);
		expect(dialog.queryByRole("region", { name: CARD })).toBeNull();
	});
});
