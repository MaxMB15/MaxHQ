// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import {
	type Agent,
	type DeviceLink,
	type Entity,
	REWIND_SINCE,
	type RewindPlan,
	type Rewound,
	type RewoundFiles,
} from "../bindings";
import type { DataSource } from "../data/source";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";
import {
	canRewind,
	dismissRewoundNews,
	finishRewind,
	goBack,
	openRewound,
	readRewind,
	rewindBlocked,
	undoRewind,
	rewoundNews,
} from "./rewind";

const viewOf = (over: Partial<Agent> = {}, to: Partial<DeviceLink> = {}, ...more: Entity[]) =>
	applySnapshot({
		seq: 1,
		entities: [
			...entities({
				agents: [agent({ id: "a1", control: "held", ...over })],
				devices: [device({ id: "dev-box" })],
				links: [link({ id: "box", name: "devbox", device: "dev-box", ...to })],
				workspaces: [workspace({ id: "w1", device: "dev-box" })],
			}),
			...more,
		],
	});

const sourceOf = (calls: Partial<DataSource>) => calls as unknown as DataSource;

const OLD = "Update maxd on devbox to edit from here.";

const FILES: RewoundFiles = { state: "done", put: 3, waiting: 0, left: { count: 0, files: [] } };
const LEFT = { count: 1, files: [{ path: "README.md", why: { kind: "changed" as const } }] };

describe("which agents go back to a message", () => {
	it("is any lead MaxHQ runs, whatever its vendor", () => {
		for (const vendor of ["claude", "codex", "cursor", "acp"] as const)
			expect(canRewind(viewOf({ vendor }), "a1")).toBe(true);
	});

	it("leaves out a sub-agent, one in a terminal, one that moved and the dispatcher", () => {
		expect(canRewind(viewOf({ parent: "lead" }), "a1")).toBe(false);
		expect(canRewind(viewOf({ control: "observed" }), "a1")).toBe(false);
		const to = { agent: "a2", device: "dev-mac" };
		expect(canRewind(viewOf({ moved: { to } } as Partial<Agent>), "a1")).toBe(false);
		expect(canRewind(viewOf(), "gone")).toBe(false);
		const dispatcher = { entity: "dispatcher", device: "dev-box", workspace: "w1" };
		expect(canRewind(viewOf({}, {}, dispatcher as unknown as Entity), "a1")).toBe(false);
	});

	it("is blocked while the agent works or waits for you, with the reason", () => {
		for (const state of ["busy", "busy_in_subagents", "starting"] as const)
			expect(rewindBlocked(viewOf({ activity: { state } }), "a1")).toMatch(/is working/);
		const asks: Agent["activity"] = { state: "needs_input", attention: "ask" };
		expect(rewindBlocked(viewOf({ activity: asks }), "a1")).toMatch(/waits for you/);
		expect(rewindBlocked(viewOf({ activity: { state: "idle" } }), "a1")).toBeNull();
	});

	it("is blocked on a device whose maxd is too old, and not while its version isn't known", () => {
		expect(rewindBlocked(viewOf({}, { protocol: REWIND_SINCE - 1 }), "a1")).toBe(OLD);
		expect(rewindBlocked(viewOf({}, { protocol: REWIND_SINCE }), "a1")).toBeNull();
		expect(rewindBlocked(viewOf({}, { protocol: null }), "a1")).toBeNull();
	});
});

describe("asking maxd", () => {
	it("gives the plan, a refusal's words, or that maxd is too old", async () => {
		const plan = { text: "Fix it" } as RewindPlan;
		const read = (readRewind_: DataSource["readRewind"]) =>
			readRewind(sourceOf({ readRewind: readRewind_ }), viewOf(), "a1", "t1");
		await expect(read(async () => plan)).resolves.toEqual({ plan });
		await expect(read(async () => null)).resolves.toEqual({ refused: OLD });
		await expect(
			read(async () => {
				throw new Error("That message joined a turn.");
			})
		).resolves.toEqual({ refused: "That message joined a turn." });
	});

	it("goes back with the files you picked, or says why it couldn't", async () => {
		const rewindAgent = vi.fn<DataSource["rewindAgent"]>(async () => ({ files: null }));
		const go = (pick?: { list: string; back: boolean }) =>
			goBack(sourceOf({ rewindAgent }), viewOf(), "a1", "t1", pick);
		await expect(go()).resolves.toEqual({ files: null });
		expect(rewindAgent).toHaveBeenLastCalledWith("a1", "t1");
		const pick = { list: "l1", back: true };
		rewindAgent.mockResolvedValueOnce({ files: FILES });
		await expect(go(pick)).resolves.toEqual({ files: FILES });
		expect(rewindAgent).toHaveBeenLastCalledWith("a1", "t1", pick);
		rewindAgent.mockResolvedValueOnce(null);
		await expect(go()).resolves.toEqual({ refused: OLD });
		rewindAgent.mockRejectedValueOnce(new Error("This agent is working."));
		await expect(go()).resolves.toEqual({ refused: "This agent is working." });
	});

	it("keeps what came of the files when some stayed, for the app to name them", async () => {
		const source = sourceOf({
			rewindAgent: async () => ({ files: FILES }),
			undoRewind: async () => ({ files: { ...FILES, left: LEFT } }),
			finishRewind: async () => ({ files: { ...FILES, state: "cut_short" as const } }),
		});
		await goBack(source, viewOf(), "a1", "t1", { list: "l1", back: true });
		expect(rewoundNews(source)).toBeNull();
		await expect(undoRewind(source, viewOf(), "a1", "line")).resolves.toEqual({
			files: { ...FILES, left: LEFT },
		});
		expect(rewoundNews(source, "a1")).toMatchObject({ how: "undo", files: { left: LEFT } });
		expect(rewoundNews(source, "a2")).toBeNull();
		await finishRewind(source, viewOf(), "a1", "line");
		expect(rewoundNews(source)?.how).toBe("finish");
		dismissRewoundNews(source);
		expect(rewoundNews(source)).toBeNull();
	});

	it("undoes, finishes and opens one at a time for each line", async () => {
		let done: (undone: Rewound | null) => void = () => {};
		const undo = vi.fn(() => new Promise<Rewound | null>((resolve) => (done = resolve)));
		const open = vi.fn(async () => "a2");
		const finish = vi.fn(async () => ({ files: FILES }));
		const source = sourceOf({ undoRewind: undo, openRewound: open, finishRewind: finish });
		const first = undoRewind(source, viewOf(), "a1", "line");
		await expect(openRewound(source, viewOf(), "a1", "line")).resolves.toBeNull();
		await expect(finishRewind(source, viewOf(), "a1", "line")).resolves.toBeNull();
		expect(open).not.toHaveBeenCalled();
		expect(finish).not.toHaveBeenCalled();
		await expect(openRewound(source, viewOf(), "a1", "another")).resolves.toBe("a2");
		done({ files: null });
		await expect(first).resolves.toEqual({ files: null });
		await expect(finishRewind(source, viewOf(), "a1", "line")).resolves.toEqual({
			files: FILES,
		});
	});
});
