// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The commands a project keeps, in its settings.

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openProjectSettings } from "@/test/settings";
import { type Entity, PROJECT_COMMANDS_SINCE } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const open = async (wrap = (source: DataSource) => source) => {
	const source = wrap(mockSource({ now: () => NOW, tick: false }));
	const save = vi.spyOn(source, "setProjectCommands");
	const run = vi.spyOn(source, "sessionRun");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await openProjectSettings("MaxHQ");
	const card = within(await screen.findByRole("region", { name: "MaxHQ commands on Mac" }));
	return { source, save, run, card };
};

const oldMaxd = (source: DataSource): DataSource => ({
	...source,
	snapshot: async () => {
		const snapshot = await source.snapshot();
		const entities = snapshot.entities.map((e): Entity =>
			e.entity === "device_link" ? { ...e, protocol: PROJECT_COMMANDS_SINCE - 1 } : e
		);
		return { ...snapshot, entities };
	},
});

const key = (code: string, held: object) =>
	act(() => {
		fireEvent.keyDown(window, { code, key: code.slice(3).toLowerCase(), ...held });
	});

beforeEach(() => {
	vi.spyOn(navigator, "userAgent", "get").mockReturnValue(
		"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"
	);
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.clear();
});

describe("a project's commands in its settings", () => {
	it("offers what the folder has with its text, and keeps none before Save", async () => {
		const { card, save, run } = await open();
		const offers = await card.findByRole("list", { name: "Found for this project" });
		expect(within(offers).getByText("vite --port 5173")).toBeInTheDocument();
		// Only the Makefile's rule can run more than its text.
		const note = within(offers).getByText(/^It can run more than this shows/);
		expect(note).toHaveTextContent("Read Makefile before you add it.");
		expect(note.closest("li")).toHaveTextContent("make lint");
		fireEvent.click(card.getByRole("button", { name: "Add Dev: pnpm dev" }));
		fireEvent.click(card.getByRole("button", { name: "Add Test: pnpm test" }));
		expect(card.getByRole("textbox", { name: "What Dev runs" })).toHaveValue("pnpm dev");
		expect(card.getByRole("switch", { name: "Dev keeps running" })).toBeChecked();
		expect(card.queryByRole("button", { name: "Add Dev: pnpm dev" })).toBeNull();
		expect(save).not.toHaveBeenCalled();

		fireEvent.click(card.getByRole("button", { name: "Move Test up" }));
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(save).toHaveBeenCalledExactlyOnceWith("dev-mac", "proj-maxhq", [
				{ name: "Test", command: "pnpm test" },
				{ name: "Dev", command: "pnpm dev", keeps_running: true },
			])
		);
		expect(await card.findByText("Saved")).toBeInTheDocument();
		expect(card.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(run).not.toHaveBeenCalled();
	});

	it("takes one you type, with a key, and one out again", async () => {
		const { card, save } = await open();
		fireEvent.click(card.getByRole("button", { name: "Add a command" }));
		fireEvent.change(card.getByRole("textbox", { name: "Name of command 1" }), {
			target: { value: "Lint" },
		});
		fireEvent.change(card.getByRole("textbox", { name: "What Lint runs" }), {
			target: { value: "pnpm lint" },
		});
		fireEvent.click(card.getByRole("button", { name: /^Change the key for Run Lint/ }));
		key("KeyL", { ctrlKey: true, altKey: true });
		expect(card.getByText("⌃⌥L")).toBeInTheDocument();
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![2]).toEqual([
			{
				name: "Lint",
				command: "pnpm lint",
				key: { code: "KeyL", control: true, alt: true, shift: false, meta: false },
			},
		]);
		await waitFor(() => expect(card.getByRole("button", { name: "Save" })).toBeDisabled());
		fireEvent.click(card.getByRole("button", { name: "Remove Lint" }));
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(save).toHaveBeenLastCalledWith("dev-mac", "proj-maxhq", []));
	});

	it("says what a key does already, in the app and in the list", async () => {
		const { card } = await open();
		await card.findByRole("list", { name: "Found for this project" });
		fireEvent.click(card.getByRole("button", { name: "Add Dev: pnpm dev" }));
		fireEvent.click(card.getByRole("button", { name: "Add Test: pnpm test" }));
		const record = (name: string, code: string, held: object) => {
			fireEvent.click(
				card.getByRole("button", { name: new RegExp(`^Change the key for Run ${name}`) })
			);
			key(code, held);
		};
		record("Dev", "KeyK", { metaKey: true });
		const note = card.getByRole("note");
		expect(note).toHaveTextContent("Open the command palette");
		expect(note).toHaveTextContent("That comes first, so pick another key.");
		record("Dev", "KeyL", { ctrlKey: true, altKey: true });
		expect(card.queryByRole("note")).toBeNull();
		record("Test", "KeyL", { ctrlKey: true, altKey: true });
		expect(card.getAllByRole("note").map((one) => one.textContent)).toEqual([
			expect.stringContaining("Test"),
			expect.stringContaining("Dev"),
		]);
	});

	it("says why the device won't keep one", async () => {
		const { card, save } = await open();
		save.mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason: "Two commands are named Test." },
		});
		fireEvent.click(await card.findByRole("button", { name: "Add Test: pnpm test" }));
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		expect(await card.findByText(/Two commands are named Test/)).toBeInTheDocument();
	});

	it("can't change on a maxd too old for them", async () => {
		const { card } = await open(oldMaxd);
		expect(
			card.getByText("Mac's maxd is too old for these. Update it first.")
		).toBeInTheDocument();
		expect(card.getByRole("button", { name: "Add a command" })).toBeDisabled();
		expect(card.queryByRole("list", { name: "Found for this project" })).toBeNull();
	});
});
