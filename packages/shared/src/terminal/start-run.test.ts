// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { expect, it, vi } from "vitest";

import type { DataSource } from "../data/source";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot, type ViewState } from "../view/replica";
import { startApart } from "./start-run";

const SIZE = { cols: 80, rows: 24 };

const view = (protocol: number) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			devices: [device({ id: "d1", name: "Mac" })],
			links: [
				link({
					id: "l1",
					name: "Mac",
					device: "d1",
					protocol,
					capabilities: { terminals: true } as never,
				}),
			],
			workspaces: [workspace({ id: "w1", device: "d1" })],
			agents: [agent({ id: "a1", workspace: "w1" })],
		}),
	} as never) as ViewState;

const calls = () => {
	const opened = async () =>
		({ status: "ok", data: { status: "terminal_opened", terminal: "t1" } }) as const;
	return {
		sessionRun: vi.fn<DataSource["sessionRun"]>(opened),
		openTerminal: vi.fn<DataSource["openTerminal"]>(opened),
	};
};

it("runs in a fresh shell, kept from the agent", async () => {
	const source = calls();
	expect(await startApart(source, view(94), "a1", "git status", SIZE)).toEqual({
		terminal: "t1",
	});
	expect(source.sessionRun).toHaveBeenCalledExactlyOnceWith("a1", "git status", {
		private: true,
		fresh: true,
		size: SIZE,
	});
	expect(source.openTerminal).not.toHaveBeenCalled();
});

it("opens a terminal of its own on a device from before sessions", async () => {
	const source = calls();
	await startApart(source, view(45), "a1", "git status", SIZE);
	expect(source.openTerminal).toHaveBeenCalledExactlyOnceWith(
		"a1",
		{ type: "run", command: "git status", private: true },
		SIZE
	);
});

it("says why it didn't start", async () => {
	const source = calls();
	source.sessionRun.mockResolvedValue({
		status: "ok",
		data: { status: "refused", reason: "A phone can't run commands" },
	});
	expect(await startApart(source, view(94), "a1", "git status", SIZE)).toEqual({
		error: "Couldn't run the command. A phone can't run commands.",
	});
	source.sessionRun.mockRejectedValue(new Error("The link broke"));
	expect((await startApart(source, view(94), "a1", "git status", SIZE)).error).toMatch(
		/The link broke/
	);
});
