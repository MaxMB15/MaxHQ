// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for finished work and its list: what's ticked, what's asked
// before anything goes, and that nothing goes by itself unasked.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import App from "@/App";
import { mockSource } from "@/data/mock-source";
import { openDeviceTab } from "@/test/settings";
import {
	CLEAN_UP_BY_ITSELF,
	CLEAN_UP_DEFAULTS,
	CLEAN_UP_SINCE,
	type Entity,
} from "@maxhq/shared/bindings";
import type { DataSource } from "@maxhq/shared/data/source";
import { FixedNow } from "@maxhq/shared/lib/clock";
import { NOW } from "@maxhq/shared/test/build";
import { createUiStore } from "@maxhq/shared/ui/store";

const NAME = "Finished work on Mac";

const openCard = async (wrap = (source: DataSource) => source) => {
	const source = wrap(mockSource({ now: () => NOW, tick: false }));
	const asked = vi.spyOn(source, "cleanUp");
	const save = vi.spyOn(source, "setDeviceSettings");
	render(
		<FixedNow value={NOW}>
			<App source={source} ui={createUiStore()} />
		</FixedNow>
	);
	await screen.findByRole("button", { name: "New agent in MaxHQ" });
	await openDeviceTab("Mac", "Files");
	const card = within(await screen.findByRole("region", { name: NAME }));
	const calls = () => asked.mock.calls.map(([, call]) => call).filter((c) => c.kind !== "list");
	return { card, calls, save };
};

const openList = async () => {
	const opened = await openCard();
	expect(await opened.card.findByText("4 worktrees, about 34.7 GB")).toBeInTheDocument();
	fireEvent.click(opened.card.getByRole("button", { name: "Show the list…" }));
	const list = within(await screen.findByRole("dialog", { name: NAME }));
	return { ...opened, list };
};

describe("a device's finished work", () => {
	it("saves how much goes by itself, and turns the rest off with it", async () => {
		const { card, save } = await openCard();
		fireEvent.click(card.getByRole("combobox", { name: /^Clean up finished worktrees/ }));
		const off = await screen.findByRole("option", { name: "Off" });
		fireEvent.pointerDown(off, { pointerType: "mouse" });
		fireEvent.click(off);
		await waitFor(() => expect(save).toHaveBeenCalledOnce());
		expect(save.mock.calls[0]![0].clean_up).toEqual({ ...CLEAN_UP_DEFAULTS, mode: "off" });
	});

	it("ticks what's certain, offers no box for the rest that isn't finished, and asks first", async () => {
		const { list, calls } = await openList();
		const box = (name: string) => list.queryByRole("checkbox", { name: `Remove ${name}` });
		expect(box("login-timeout")).toBeChecked();
		expect(box("billing")).not.toBeChecked();
		expect(box("dark-mode")).toBeNull();
		expect(box("sidebar-1")).toBeNull();
		expect(box("checkout-flow")).toBeNull();

		fireEvent.click(box("billing")!);
		fireEvent.click(list.getByRole("button", { name: "Remove…" }));
		const ask = within(await screen.findByRole("alertdialog", { name: /^Remove 3 worktrees/ }));
		expect(ask.getByText("billing: Only here: .env.local")).toBeInTheDocument();
		fireEvent.click(ask.getByRole("button", { name: "Cancel" }));
		expect(calls()).toEqual([]);

		fireEvent.click(list.getByRole("button", { name: "Remove…" }));
		const again = within(await screen.findByRole("alertdialog", { name: /^Remove 3/ }));
		fireEvent.click(again.getByRole("button", { name: "Remove" }));
		await waitFor(() => expect(calls()).toHaveLength(1));
		expect(await list.findByRole("button", { name: "Bring back billing" })).toBeInTheDocument();
		expect(box("login-timeout")).toBeNull();

		// They're still there, and only a second yes deletes them.
		expect(list.getByText("3 worktrees, about 28.4 GB still here")).toBeInTheDocument();
		fireEvent.click(list.getByRole("button", { name: "Delete now…" }));
		const last = within(await screen.findByRole("alertdialog", { name: /for good\?$/ }));
		expect(calls()).toHaveLength(1);
		fireEvent.click(last.getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(calls().at(-1)).toMatchObject({ kind: "delete_now" }));
		await waitFor(() =>
			expect(list.queryByRole("button", { name: "Bring back billing" })).toBeNull()
		);
	});

	it("still shows what it holds, with a way to free the disk, when it's turned off", async () => {
		const { card, calls } = await openCard((source) => {
			const removed = {
				id: "one",
				at: NOW,
				repo: "/work/app",
				path: "/work/app-fix",
				branch: "fix",
				commit: "abc",
				bytes: 2_000_000_000,
				by_itself: true,
				held: true,
				taken: false,
			};
			const list = {
				looked_at: null,
				working: null,
				confirmed: false,
				free: null,
				worktrees: [],
				branches: [],
				removed: [removed],
				stayed: [],
			};
			return {
				...source,
				cleanUp: async () => ({ status: "ok", data: { status: "listed", list } }),
				snapshot: async () => {
					const snapshot = await source.snapshot();
					const entities = snapshot.entities.map((e): Entity =>
						e.entity === "device_settings"
							? { ...e, clean_up: { ...CLEAN_UP_DEFAULTS, mode: "off" } }
							: e
					);
					return { ...snapshot, entities };
				},
			};
		});
		expect(await card.findByText(/^1 worktree, about 2 GB\. Bring one back/)).toBeVisible();
		fireEvent.click(card.getByRole("button", { name: "Delete now…" }));
		const ask = within(await screen.findByRole("alertdialog", { name: /for good\?$/ }));
		fireEvent.click(ask.getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(calls()).toEqual([{ kind: "delete_now", ids: ["one"] }]));
	});

	it.skipIf(CLEAN_UP_BY_ITSELF)(
		"offers nothing automatic while that's switched off",
		async () => {
			const { card, list } = await openList();
			expect(list.queryByRole("button", { name: "Turn on…" })).toBeNull();
			expect(list.queryByText(/go by themselves/)).toBeNull();
			fireEvent.click(list.getByRole("button", { name: "Done" }));
			const mode = card.getByRole("combobox", { name: /^Clean up finished worktrees/ });
			expect(mode).toHaveTextContent("Suggest only");
			fireEvent.click(mode);
			expect(await screen.findByRole("option", { name: "Off" })).toBeInTheDocument();
			expect(screen.queryByRole("option", { name: /Automatic/ })).toBeNull();
		}
	);

	it.runIf(CLEAN_UP_BY_ITSELF)(
		"lets worktrees go by themselves only after you agreed",
		async () => {
			const { list, calls } = await openList();
			fireEvent.click(list.getByRole("button", { name: "Turn on…" }));
			const ask = within(
				await screen.findByRole("alertdialog", {
					name: "Let finished worktrees go by themselves?",
				})
			);
			expect(calls()).toEqual([]);
			fireEvent.click(ask.getByRole("button", { name: "Turn on" }));
			await waitFor(() => expect(calls()).toMatchObject([{ kind: "confirm" }]));
			await waitFor(() =>
				expect(list.queryByRole("button", { name: "Turn on…" })).not.toBeInTheDocument()
			);
		}
	);

	it("names what clearing build folders deletes for good, and asks first", async () => {
		const { list, calls } = await openList();
		const clear = list.getByRole("button", { name: "Clear build folders…" });
		fireEvent.click(clear);
		const ask = within(
			await screen.findByRole("alertdialog", {
				name: "Clear the build folders of dark-mode?",
			})
		);
		expect(ask.getByText("node_modules")).toBeInTheDocument();
		expect(ask.getByText("target")).toBeInTheDocument();
		expect(calls()).toEqual([]);
		fireEvent.click(ask.getByRole("button", { name: "Clear" }));
		await waitFor(() => expect(calls()).toMatchObject([{ kind: "clear_builds" }]));
		await waitFor(() => expect(clear).not.toBeInTheDocument());
	});

	it("says why it couldn't look at a repository", async () => {
		const reason = "Your git is 2.34.1. MaxHQ needs 2.36 or newer to look at worktrees.";
		const { card } = await openCard((source) => ({
			...source,
			cleanUp: async (device, call) => {
				const answer = await source.cleanUp(device, call);
				if (answer.status === "ok" && answer.data.status === "listed") {
					const list = { ...answer.data.list, unread: [{ name: "git", reason }] };
					return { status: "ok", data: { status: "listed", list } };
				}
				return answer;
			},
		}));
		expect(await card.findByText("4 worktrees, about 34.7 GB")).toBeInTheDocument();
		fireEvent.click(card.getByRole("button", { name: "Show the list…" }));
		const list = within(await screen.findByRole("dialog", { name: NAME }));
		expect(list.getByText(reason)).toBeInTheDocument();
	});

	it("keeps a worktree you say to keep", async () => {
		const { list, calls } = await openList();
		fireEvent.click(list.getByRole("button", { name: "Keep login-timeout" }));
		expect(
			await list.findByRole("button", { name: "Stop keeping login-timeout" })
		).toBeInTheDocument();
		expect(list.queryByRole("checkbox", { name: "Remove login-timeout" })).toBeNull();
		expect(calls()).toMatchObject([{ kind: "keep", keep: true }]);
	});

	it("asks an older maxd nothing", async () => {
		const { card, calls } = await openCard((source) => ({
			...source,
			snapshot: async () => {
				const snapshot = await source.snapshot();
				const entities = snapshot.entities.map((e): Entity =>
					e.entity === "device_link" ? { ...e, protocol: CLEAN_UP_SINCE - 1 } : e
				);
				return { ...snapshot, entities };
			},
		}));
		expect(card.getByText(/maxd is too old for these/)).toBeInTheDocument();
		expect(card.getByRole("button", { name: "Show the list…" })).toBeDisabled();
		expect(calls()).toEqual([]);
	});
});
