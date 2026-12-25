// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEV, type FakeDevice, fakeDevice, TEST } from "../test/project-commands";
import { createCommandRunner, runFor, STOP_WAIT } from "./runs";

const runner = (device: FakeDevice, tabs = true) => {
	const closed: string[] = [];
	return {
		...createCommandRunner({
			source: device.source,
			view: device.view,
			size: () => ({ cols: 80, rows: 24 }),
			tabs,
			closed: (id) => closed.push(id),
		}),
		closed,
	};
};
const at = (device: FakeDevice, agent: string, command = DEV) =>
	runFor(device.view.getState().view, agent, command);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("running a project's command", () => {
	it("goes the way !! does, as a tab named after it", async () => {
		const device = fakeDevice();
		expect(await runner(device).run("main", DEV)).toEqual({
			terminal: "t1",
			agent: "main",
			already: false,
		});
		expect(device.asked).toEqual(["run main pnpm dev", "move t1", "name t1 Dev"]);
		expect(at(device, "main")).toMatchObject({ running: true, terminal: { id: "t1" } });
	});

	it("stays a card where there are no tabs", async () => {
		const device = fakeDevice();
		await runner(device, false).run("main", DEV);
		expect(device.asked).toEqual(["run main pnpm dev"]);
	});

	it("runs once in a folder, whichever of its agents asks", async () => {
		const device = fakeDevice();
		const { run } = runner(device);
		await run("main", DEV);
		expect(await run("main", DEV)).toMatchObject({ terminal: "t1", already: true });
		expect(await run("beside", DEV)).toEqual({ terminal: "t1", agent: "main", already: true });
		// A sub-agent works in its lead's folder, with its lead's shell.
		expect(await run("sub", DEV)).toMatchObject({ terminal: "t1", already: true });
		expect(device.terminals()).toHaveLength(1);
	});

	it("runs in the worktree beside the one in the main checkout", async () => {
		const device = fakeDevice();
		const { run, stop } = runner(device);
		await run("main", DEV);
		expect(at(device, "tree")).toBeNull();
		expect(await run("tree", DEV)).toEqual({ terminal: "t2", agent: "tree", already: false });
		expect(device.asked).toContain("run tree pnpm dev");
		await stop("tree", DEV);
		expect(at(device, "tree")?.running).toBe(false);
		expect(at(device, "main")?.running).toBe(true);
	});

	it("starts one for two clicks at once", async () => {
		const device = fakeDevice();
		const { run } = runner(device);
		const [first, second] = await Promise.all([run("main", DEV), run("beside", DEV)]);
		expect(first).toMatchObject({ terminal: "t1", already: false });
		expect(second).toMatchObject({ terminal: "t1", already: true });
		expect(device.terminals()).toHaveLength(1);
	});

	it("finds one you typed yourself, and makes a tab of it", async () => {
		const device = fakeDevice();
		device.hold({
			id: "typed",
			agent: "beside",
			kind: { type: "run", command: "pnpm dev", private: false },
		});
		expect(await runner(device).run("main", DEV)).toMatchObject({
			terminal: "typed",
			agent: "beside",
			already: true,
		});
		expect(device.asked).toEqual(["move typed", "name typed Dev"]);
	});

	it("finds one that runs in your shell, and leaves the shell as it is", async () => {
		const device = fakeDevice();
		device.hold({ id: "s1", agent: "main", kind: { type: "session" }, title: "pnpm dev" });
		expect(at(device, "main")).toBeNull();
		device.hold({
			id: "s2",
			agent: "main",
			kind: { type: "session" },
			title: "pnpm dev",
			busy: true,
		});
		const { run, stop } = runner(device);
		expect(await run("main", DEV)).toMatchObject({ terminal: "s2", already: true });
		expect(await stop("main", DEV)).toBe(true);
		expect(device.asked).toEqual(["stop s2"]);
	});

	it("takes the tab of the last run", async () => {
		const device = fakeDevice();
		const { run, closed } = runner(device);
		await run("main", TEST);
		device.end("t1", 1);
		expect(at(device, "main", TEST)).toMatchObject({
			running: false,
			terminal: { id: "t1", status: { state: "exited", code: 1 } },
		});
		expect(await run("main", TEST)).toMatchObject({ terminal: "t2", already: false });
		expect(device.terminals().map(({ id }) => id)).toEqual(["t2"]);
		expect(closed).toEqual(["t1"]);
	});

	it("says why it can't, and asks the device nothing", async () => {
		const device = fakeDevice();
		const { run } = runner(device);
		expect(await run("boxed", DEV)).toEqual({
			error: "MaxHQ runs no commands in containers yet.",
		});
		expect(await run("yours", DEV)).toEqual({
			error: "This agent is in a terminal, so run its commands there.",
		});
		expect(await run("gone", DEV)).toEqual({
			error: "This agent isn't here. It may still be starting.",
		});
		expect(device.asked).toEqual([]);
	});

	it("passes on what the device says no with", async () => {
		const device = fakeDevice();
		vi.spyOn(device.source, "sessionRun").mockResolvedValue({
			status: "ok",
			data: { status: "refused", reason: "A phone can't run commands" },
		});
		expect(await runner(device).run("main", DEV)).toEqual({
			error: "Couldn't run the command. A phone can't run commands.",
		});
	});
});

describe("stopping one", () => {
	it("stops it and runs it again in its place", async () => {
		const device = fakeDevice();
		const { run, again } = runner(device);
		await run("main", DEV);
		expect(await again("main", DEV)).toMatchObject({ terminal: "t2", already: false });
		// The old one ended before the new one started, so its port is free.
		expect(device.asked).toEqual([
			"run main pnpm dev",
			"move t1",
			"name t1 Dev",
			"stop t1",
			"run main pnpm dev",
			"move t2",
			"name t2 Dev",
			"close t1",
		]);
	});

	it("ends one that ignores Stop only when asked to, or to run it again", async () => {
		const device = fakeDevice(false);
		const { run, stop, kill, again } = runner(device);
		await run("main", DEV);
		const stopped = stop("main", DEV);
		await vi.advanceTimersByTimeAsync(STOP_WAIT);
		expect(await stopped).toBe(false);
		expect(at(device, "main")?.running).toBe(true);
		expect(await kill("main", DEV)).toBe(true);
		expect(device.terminals()).toEqual([]);

		await run("main", DEV);
		const restarted = again("main", DEV);
		await vi.advanceTimersByTimeAsync(STOP_WAIT);
		expect(await restarted).toMatchObject({ already: false });
		expect(device.terminals()).toHaveLength(1);
	});

	it("has nothing to do for one that doesn't run", async () => {
		const device = fakeDevice();
		expect(await runner(device).stop("main", DEV)).toBe(true);
		expect(device.asked).toEqual([]);
	});
});
