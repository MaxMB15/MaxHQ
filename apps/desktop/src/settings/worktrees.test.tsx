// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The settings for agents' worktrees: a device's card and a project's.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openDeviceTab, openProjectSettings, openSettingsWindow } from "@/test/settings";
import { type Entity, WORKTREES_SINCE } from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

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
			e.entity === "device_link" ? { ...e, protocol: WORKTREES_SINCE - 1 } : e
		);
		return { ...snapshot, entities };
	},
});

describe("a device's worktree settings", () => {
	const open = async (wrap?: (source: DataSource) => DataSource) => {
		const source = await renderApp(wrap);
		await openDeviceTab("Mac", "Files");
		const card = await screen.findByRole("region", { name: "Worktrees on Mac" });
		return { source, card: within(card), save: vi.spyOn(source, "setDeviceSettings") };
	};
	const folder = (card: ReturnType<typeof within>) =>
		card.getByRole("textbox", { name: "Folder for worktrees" });

	it("keeps the folder as you typed it, and goes back to the default", async () => {
		const { card, save } = await open();
		expect(folder(card)).toHaveValue("~/.maxhq/worktrees");
		expect(card.getByRole("button", { name: "Save" })).toBeDisabled();
		expect(card.getByRole("button", { name: "Reset to default" })).toBeDisabled();

		fireEvent.change(folder(card), { target: { value: "~/trees" } });
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![0].worktrees).toEqual({
			folder: "~/trees",
			remove_settled: false,
		});
		expect(await card.findByText("Saved")).toBeInTheDocument();
		expect(folder(card)).toHaveValue("~/trees");

		fireEvent.click(card.getByRole("button", { name: "Reset to default" }));
		await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
		expect(save.mock.calls[1]![0].worktrees?.folder).toBe("~/.maxhq/worktrees");
		expect(folder(card)).toHaveValue("~/.maxhq/worktrees");
	});

	it("turns removing them on settle on", async () => {
		const { card, save } = await open();
		const remove = card.getByRole("switch", {
			name: "Remove the worktree when an agent settles",
		});
		expect(remove).not.toBeChecked();
		fireEvent.click(remove);
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![0].worktrees?.remove_settled).toBe(true);
	});

	it("turns the fetch off by itself, and leaves the others as they are", async () => {
		const { card, save } = await open();
		const fetches = card.getByRole("switch", { name: "Fetch before making a worktree" });
		expect(fetches).toBeChecked();
		fireEvent.click(fetches);
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![0]).toMatchObject({
			fetch_worktrees: false,
			worktrees: { folder: "~/.maxhq/worktrees", remove_settled: false },
		});
		expect(await card.findByText("Saved")).toBeInTheDocument();
	});

	it("can't fetch on a maxd from before it", async () => {
		const { card } = await open((source) => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity => {
					if (e.entity !== "device_settings") return e;
					const older = { ...e };
					delete older.fetch_worktrees;
					return older;
				});
				return { ...snapshot, entities };
			},
		}));
		const fetches = card.getByRole("switch", { name: "Fetch before making a worktree" });
		expect(fetches).toHaveAttribute("aria-disabled", "true");
		expect(fetches).not.toBeChecked();
		expect(
			card.getByText("Mac's maxd is too old for this. Update it first.")
		).toBeInTheDocument();
		expect(folder(card)).toBeEnabled();
	});

	it("can't change on a maxd too old for them", async () => {
		const { card } = await open(oldMaxd);
		expect(
			card.getByText("Mac's maxd is too old for these. Update it first.")
		).toBeInTheDocument();
		expect(folder(card)).toBeDisabled();
	});

	it("turns up in a search of the settings, with the projects that have worktrees", async () => {
		await renderApp();
		const { dialog, nav } = await openSettingsWindow();
		const field = within(nav).getByRole("searchbox");
		fireEvent.change(field, { target: { value: "worktree settles" } });
		fireEvent.click(within(nav).getByRole("button", { name: /^Worktrees/ }));
		expect(
			await within(dialog).findByRole("region", { name: "Worktrees on Mac" })
		).toBeInTheDocument();
		fireEvent.change(field, { target: { value: "setup command" } });
		expect(await within(nav).findByRole("button", { name: /^MaxHQ/ })).toBeInTheDocument();
		// Its only checkouts are containers.
		expect(within(nav).queryByRole("button", { name: /^AtlasMaps/ })).toBeNull();
	});
});

describe("a project's worktree settings", () => {
	const open = async (wrap?: (source: DataSource) => DataSource) => {
		const source = await renderApp(wrap);
		const dialog = await openProjectSettings("MaxHQ");
		const card = within(dialog).getByRole("region", { name: "MaxHQ worktrees on Mac" });
		return { source, card: within(card), save: vi.spyOn(source, "setProjectWorktrees") };
	};
	const files = (card: ReturnType<typeof within>) =>
		card.getByRole("textbox", { name: "Ignored files that come along" });
	const setup = (card: ReturnType<typeof within>) =>
		card.getByRole("textbox", { name: "Setup command" });

	it("saves the files that come along and the command, apart from the rest", async () => {
		const { source, card, save } = await open();
		const others = vi.spyOn(source, "setProjectSettings");
		expect(files(card)).toHaveValue(".env\n.env.*\n.envrc\n.dev.vars");
		expect(card.getByText(/runs as you, outside the agent's sandbox/)).toBeInTheDocument();
		fireEvent.change(files(card), { target: { value: ".env\n\n*.pem\n" } });
		fireEvent.change(setup(card), { target: { value: " pnpm install " } });
		const along = card.getByRole("switch", { name: "Take them along when an agent moves" });
		expect(along).not.toBeChecked();
		expect(card.getByText(/They often hold keys and passwords/)).toBeInTheDocument();
		fireEvent.click(along);
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		expect(await card.findByText("Saved")).toBeInTheDocument();
		expect(save).toHaveBeenCalledExactlyOnceWith("dev-mac", "proj-maxhq", {
			copy: [".env", "*.pem"],
			setup: "pnpm install",
			move_along: true,
		});
		expect(others).not.toHaveBeenCalled();
		expect(files(card)).toHaveValue(".env\n*.pem");

		fireEvent.click(card.getByRole("button", { name: "Reset to default" }));
		expect(files(card)).toHaveValue(".env\n.env.*\n.envrc\n.dev.vars");
		expect(setup(card)).toHaveValue("");
		expect(along).not.toBeChecked();
		expect(card.getByRole("button", { name: "Save" })).toBeEnabled();
	});

	it("shows in words what maxd won't keep", async () => {
		const { card, save } = await open();
		const reason = "That setup command is too long.";
		save.mockResolvedValue({ status: "ok", data: { status: "refused", reason } });
		fireEvent.change(setup(card), { target: { value: "x" } });
		fireEvent.click(card.getByRole("button", { name: "Save" }));
		expect(await card.findByText(reason)).toBeInTheDocument();
		expect(setup(card)).toHaveValue("x");
	});

	it("can't change on a maxd too old for them", async () => {
		const { card } = await open(oldMaxd);
		expect(
			card.getByText("Mac's maxd is too old for these. Update it first.")
		).toBeInTheDocument();
		expect(setup(card)).toBeDisabled();
	});
});
