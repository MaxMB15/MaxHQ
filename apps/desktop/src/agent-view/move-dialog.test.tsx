// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import {
	FOLDERS_SINCE,
	MOVE_AGENT_SINCE,
	MOVE_MAKES_SINCE,
	type MoveWork,
} from "@maxhq/shared/bindings";
import { DEVBOX, DEVBOX_CLAUDE, MAC, MHQ_WORKSPACE } from "@maxhq/shared/data/mock-view";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

// The app on the sample source, with every device's maxd speaking `protocol`
// and the workspace `without` and its agents left out.
const renderApp = (protocol: number = MOVE_AGENT_SINCE, without?: string) => {
	const source = mockSource({ now: () => NOW, tick: false });
	const snapshot = source.snapshot;
	const speaking: DataSource["snapshot"] = async () => {
		const state = await snapshot();
		return {
			...state,
			entities: state.entities
				.filter((e) => !(e.entity === "workspace" && e.id === without))
				.filter((e) => !(e.entity === "agent" && e.workspace === without))
				.map((e) => (e.entity === "device_link" ? { ...e, protocol } : e)),
		};
	};
	Object.assign(source, { snapshot: speaking });
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	return source;
};

const openAgent = async (project: string, title: RegExp) => {
	const nav = screen.getByRole("navigation", { name: "Agents" });
	const region = await within(nav).findByRole("region", { name: project });
	fireEvent.click(within(region).getByRole("option", { name: title }));
	await screen.findByRole("heading", { level: 1, name: title });
};

const moveItem = async () => {
	fireEvent.click(screen.getByRole("button", { name: "More" }));
	return screen.findByRole("menuitem", { name: /Move to…/ });
};

const openMove = async (title: string) => {
	fireEvent.click(await moveItem());
	return within(await screen.findByRole("dialog", { name: `Move ${title} to another device` }));
};

/** Picks Another folder… in the move form, and gives its path field. */
const anotherFolder = async (dialog: ReturnType<typeof within>) => {
	fireEvent.click(dialog.getByRole("combobox", { name: /^Folder,/ }));
	const options = await screen.findAllByRole("option");
	const another = options.find((o) => o.textContent?.includes("Another folder…"));
	if (!another) throw new Error("No Another folder… option");
	fireEvent.pointerDown(another, { pointerType: "mouse" });
	fireEvent.click(another);
	return dialog.findByRole("textbox", { name: "Folder" });
};

describe("moving an agent", () => {
	it("makes a place for a project the device lacks, and Stop calls it off", async () => {
		// devbox has nothing of Comet without its container there.
		const source = renderApp(MOVE_MAKES_SINCE, "ws-bravo");
		const look = vi.spyOn(source, "lookAtMake");
		const work = vi.spyOn(source, "lookAtMove");
		const move = vi.spyOn(source, "moveAgent");
		const stop = vi.spyOn(source, "stopMaking");
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		const makes = within(
			await dialog.findByRole("region", { name: "What MaxHQ makes there first" })
		);
		expect(look).toHaveBeenCalledTimes(1);
		expect(makes.getByText(/doesn't have this project yet/)).toBeInTheDocument();
		expect(makes.getByText("Disk it takes")).toBeInTheDocument();
		// What it could make says what becomes of the work, so nobody asks about
		// a place that isn't there.
		work.mockClear();
		const inside =
			/^Lands in a worktree of its own on devbox: \/home\/agent\/work\/\.worktrees\//;
		expect(dialog.getByText(inside)).toBeInTheDocument();
		fireEvent.click(dialog.getByRole("button", { name: "Make it and move" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const made = move.mock.calls[0]?.[6];
		expect(made).toBeTruthy();
		const lands = { path: expect.stringContaining("/home/agent/work/.worktrees/") };
		expect(move.mock.calls[0]?.[5]).toMatchObject({ lands });
		expect(work).not.toHaveBeenCalled();
		expect(move.mock.calls[0]?.[3].place).toEqual({
			type: "workspace",
			workspace: made?.workspace,
		});
		// The agent's view says how it goes until you stop it.
		const line = await screen.findByRole("region", { name: /^Making / });
		expect(within(line).getByRole("status")).toHaveTextContent(/^Step 1 of 6: /);
		fireEvent.click(within(line).getByRole("button", { name: "Stop" }));
		await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(screen.queryByRole("region", { name: /^Making / })).toBeNull());
	});

	it("offers the accounts there, and a way to sign in to a vendor that isn't", async () => {
		renderApp();
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		expect(dialog.getByRole("combobox", { name: "Device, devbox" })).toBeInTheDocument();
		expect(dialog.getByRole("combobox", { name: /^Account, Claude/ })).toBeInTheDocument();
		// devbox checks out Comet too.
		expect(dialog.getByRole("combobox", { name: "Folder, Comet" })).toBeInTheDocument();
		expect(dialog.getByText("Not signed in on devbox")).toBeInTheDocument();
		expect(dialog.getByText("It goes on with Claude on devbox.")).toBeInTheDocument();
		// It isn't in a turn, so nothing stops first. It waits for what both
		// devices say of its work.
		await waitFor(() => expect(dialog.getByRole("button", { name: "Move" })).toBeEnabled());

		fireEvent.click(dialog.getByRole("button", { name: "Sign in to Cursor" }));
		const settings = await screen.findByRole("dialog", { name: "Settings" });
		expect(
			within(settings).getByRole("heading", { level: 2, name: "Cursor in workspaces" })
		).toBeInTheDocument();
	});

	it("stops a turn, moves it to the same repository there, and links both agents", async () => {
		const source = renderApp();
		const move = vi.spyOn(source, "moveAgent");
		await openAgent("MaxHQ", /Release checklist/);
		const dialog = await openMove("Release checklist");
		expect(dialog.getByRole("combobox", { name: "Folder, MaxHQ" })).toBeInTheDocument();
		expect(dialog.getByText("Its current turn stops.")).toBeInTheDocument();
		expect(dialog.getByText("2 automations will follow it.")).toBeInTheDocument();
		await waitFor(() =>
			expect(dialog.getByRole("button", { name: "Stop and move" })).toBeEnabled()
		);
		fireEvent.click(dialog.getByRole("button", { name: "Stop and move" }));

		await waitFor(() =>
			expect(move).toHaveBeenCalledWith(
				MAC,
				"agent-release",
				MAC,
				{
					device: DEVBOX,
					account: DEVBOX_CLAUDE,
					model: null,
					place: { type: "workspace", workspace: MHQ_WORKSPACE },
					mode: "auto",
				},
				true,
				expect.objectContaining({ commits: 2, files: 5 })
			)
		);
		// The new agent opens, and leads back to the old one.
		const from = await screen.findByRole("note", { name: "Moved from Mac" });
		expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
		fireEvent.click(within(from).getByRole("button", { name: "Open the old agent" }));
		const banner = await screen.findByRole("region", { name: "Moved to devbox" });
		expect(screen.queryByRole("button", { name: "Resume" })).not.toBeInTheDocument();
		fireEvent.click(within(banner).getByRole("button", { name: "Open" }));
		expect(await screen.findByRole("note", { name: "Moved from Mac" })).toBeInTheDocument();
	});

	it("runs it in the lower mode unless you pick the higher one", async () => {
		const source = renderApp();
		const move = vi.spyOn(source, "moveAgent");
		await openAgent("MaxHQ", /Release checklist/);
		const dialog = await openMove("Release checklist");
		// Auto on the Mac, Full access by default on devbox.
		fireEvent.click(dialog.getByRole("combobox", { name: "Runs in, Auto" }));
		const options = await screen.findAllByRole("option");
		const full = options.find((o) => o.textContent?.includes("Full access"));
		if (!full) throw new Error("No Full access option");
		expect(full).toHaveTextContent("devbox's default");
		fireEvent.pointerDown(full, { pointerType: "mouse" });
		fireEvent.click(full);
		await waitFor(() =>
			expect(dialog.getByRole("button", { name: "Stop and move" })).toBeEnabled()
		);
		fireEvent.click(dialog.getByRole("button", { name: "Stop and move" }));
		await waitFor(() =>
			expect(move).toHaveBeenCalledWith(
				MAC,
				"agent-release",
				MAC,
				expect.objectContaining({ mode: "full_access" }),
				true,
				expect.anything()
			)
		);
	});

	it("says what becomes of the agent's work before it lets you move it", async () => {
		const source = renderApp();
		let answer: (work: MoveWork) => void = () => {};
		const look = vi
			.spyOn(source, "lookAtMove")
			.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
		const move = vi.spyOn(source, "moveAgent").mockReturnValue(new Promise(() => {}));
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		expect(await dialog.findByText("Looking at the work in its folder…")).toBeInTheDocument();
		expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();
		await waitFor(() => expect(look).toHaveBeenCalled());
		const work: MoveWork = {
			commits: 1,
			files: 2,
			ignored: 1,
			ignored_names: [".env"],
			bytes: 1_200_000,
			lands: { path: "/trees/comet/seek", branch: "seek" },
			warnings: [{ about: "shared_folder", agents: 2 }],
		};
		await act(async () => answer(work));
		expect(
			dialog.getByText(
				"Goes along: 1 unpushed commit and 2 changed files, about 1.2 MB, straight from Mac to devbox."
			)
		).toBeInTheDocument();
		expect(dialog.getByText(/\/trees\/comet\/seek, on branch seek\./)).toBeInTheDocument();
		expect(dialog.getByText(/stays on Mac: \.env/)).toBeInTheDocument();
		expect(dialog.getByText(/2 other agents work in the same folder/)).toBeInTheDocument();

		fireEvent.click(dialog.getByRole("button", { name: "Move" }));
		expect(move.mock.lastCall?.[5]).toEqual(work);
		expect(await dialog.findByText(/Its work is on the way/)).toBeInTheDocument();
		expect(dialog.getByRole("button", { name: "Close" })).toBeEnabled();
	});

	it("says why it couldn't look, and moves nothing until it could", async () => {
		const source = renderApp();
		const look = vi
			.spyOn(source, "lookAtMove")
			.mockRejectedValueOnce(new Error("devbox didn't answer."))
			.mockResolvedValue(null);
		const move = vi.spyOn(source, "moveAgent");
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		expect(await dialog.findByRole("alert")).toHaveTextContent("devbox didn't answer.");
		expect(dialog.getByRole("button", { name: "Move" })).toBeDisabled();
		fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
		// The Mac's maxd turns out to be too old, so the work stays.
		await waitFor(() => expect(dialog.getByRole("button", { name: "Move" })).toBeEnabled());
		expect(look).toHaveBeenCalledTimes(2);
		expect(dialog.getByText(/Files and uncommitted changes in .* stay on Mac\./)).toBeVisible();
		fireEvent.click(dialog.getByRole("button", { name: "Move" }));
		expect(move.mock.lastCall?.[5]).toBeNull();
	});

	it("suggests folders on the device it moves to, and browses them", async () => {
		renderApp(FOLDERS_SINCE);
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		const field = await anotherFolder(dialog);
		act(() => field.focus());
		fireEvent.change(field, { target: { value: "~/code/m" } });
		const list = await dialog.findByRole("listbox", { name: "Suggestions" });
		expect(within(list).getByRole("option")).toHaveTextContent("~/code/Mosaicgit · main");
		fireEvent.click(dialog.getByRole("button", { name: "Browse…" }));
		expect(
			await screen.findByRole("dialog", { name: "Choose a folder on devbox" })
		).toBeInTheDocument();
	});

	it("can't browse a device whose maxd doesn't list folders", async () => {
		renderApp(FOLDERS_SINCE - 1);
		await openAgent("Comet", /Seek bar thumbnails/);
		const dialog = await openMove("Seek bar thumbnails");
		await anotherFolder(dialog);
		const browse = dialog.getByRole("button", { name: "Browse…" });
		expect(browse).toHaveAttribute("aria-disabled", "true");
		fireEvent.click(browse);
		expect(screen.queryByRole("dialog", { name: /Choose a folder/ })).toBeNull();
	});

	it("says a maxd too old to move it needs updating", async () => {
		renderApp(MOVE_AGENT_SINCE - 1);
		await openAgent("MaxHQ", /Release checklist/);
		const item = await moveItem();
		expect(item).toHaveAttribute("aria-disabled", "true");
		expect(item).toHaveTextContent("Moving needs a newer maxd on Mac.");
	});
});
