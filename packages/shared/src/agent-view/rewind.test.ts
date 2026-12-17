// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { Agent, DeviceLink, Entity, RewindPlan } from "../bindings";
import type { DataSource } from "../data/source";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";
import {
	canRewind,
	goBack,
	openRewound,
	readRewind,
	REWIND_SINCE,
	rewindBlocked,
	undoRewind,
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

	it("goes by the protocol maxd added it in", () => {
		const path = "../../../../crates/protocol/src/message.rs";
		const source = readFileSync(new URL(path, import.meta.url), "utf8");
		const since = /pub const REWIND_SINCE: u32 = (\d+);/.exec(source)?.[1];
		expect(Number(since)).toBe(REWIND_SINCE);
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

	it("goes back, or says why it couldn't", async () => {
		const go = (rewindAgent: DataSource["rewindAgent"]) =>
			goBack(sourceOf({ rewindAgent }), viewOf(), "a1", "t1");
		await expect(go(async () => true)).resolves.toBeNull();
		await expect(go(async () => false)).resolves.toBe(OLD);
		await expect(
			go(async () => {
				throw new Error("This agent is working.");
			})
		).resolves.toBe("This agent is working.");
	});

	it("undoes and opens one at a time for each line", async () => {
		let done: (undone: boolean) => void = () => {};
		const undo = vi.fn(() => new Promise<boolean>((resolve) => (done = resolve)));
		const open = vi.fn(async () => "a2");
		const source = sourceOf({ undoRewind: undo, openRewound: open });
		const first = undoRewind(source, viewOf(), "a1", "line");
		await expect(openRewound(source, viewOf(), "a1", "line")).resolves.toBeNull();
		expect(open).not.toHaveBeenCalled();
		await expect(openRewound(source, viewOf(), "a1", "another")).resolves.toBe("a2");
		done(true);
		await expect(first).resolves.toBe(true);
	});
});
