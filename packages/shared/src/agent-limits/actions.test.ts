// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT_LIMITS_SINCE, type UsageProcess } from "../bindings";
import type { ActionResult, ProcessesResult } from "../data/source";
import { setLanguageChoice } from "../i18n";
import { agent, agentProcess, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	canStopProcess,
	findProcess,
	hasAgentLimits,
	letProcessRunFor,
	processDetail,
	restartCli,
	restartCliFor,
	startNowFor,
	stopProcessFor,
	stopQuestion,
	waitsForMemory,
} from "./actions";
import { GIB } from "./usage";

const proc = (over: Partial<UsageProcess> & { pid: number }): UsageProcess => ({
	name: "node",
	start: over.pid * 10,
	cpu: null,
	memory: 0,
	...over,
});

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const view = applySnapshot({
	seq: 1,
	entities: entities({
		devices: [device({ id: "dev-new" }), device({ id: "dev-old" })],
		links: [
			link({ id: "new", protocol: AGENT_LIMITS_SINCE }),
			link({ id: "old", protocol: AGENT_LIMITS_SINCE - 1 }),
		],
		workspaces: [
			workspace({ id: "w-new", device: "dev-new" }),
			workspace({ id: "w-old", device: "dev-old" }),
		],
	}),
});

afterEach(() => setLanguageChoice("en"));

describe("hasAgentLimits", () => {
	it("offers them on a lead agent MaxHQ holds on a maxd that keeps them", () => {
		expect(hasAgentLimits(view, agent({ id: "a", workspace: "w-new", control: "held" }))).toBe(
			true
		);
	});

	it("leaves out subagents, watched agents and older devices", () => {
		expect(
			hasAgentLimits(
				view,
				agent({ id: "a", workspace: "w-new", control: "held", parent: "lead" })
			)
		).toBe(false);
		expect(hasAgentLimits(view, agent({ id: "a", workspace: "w-new" }))).toBe(false);
		expect(hasAgentLimits(view, agent({ id: "a", workspace: "w-old", control: "held" }))).toBe(
			false
		);
		expect(hasAgentLimits(view, agent({ id: "a", workspace: "w-gone", control: "held" }))).toBe(
			false
		);
	});
});

describe("processDetail", () => {
	it("says the memory alone when the CPU isn't known", () => {
		expect(processDetail(proc({ pid: 1, memory: 1.2 * GIB }))).toBe("1.2 GB");
	});

	it("says the CPU and memory, and when it outlived the turn", () => {
		expect(processDetail(proc({ pid: 1, cpu: 120, memory: 2 * GIB }))).toBe("120% CPU, 2 GB");
		expect(
			processDetail(proc({ pid: 1, cpu: 95.4, memory: 0.5 * GIB, after_turn: true }))
		).toBe("95% CPU, 0.5 GB, after the turn");
	});

	it("says what an agent uses all told", () => {
		expect(processDetail({ cpu: 380, memory: 1.4 * GIB })).toBe("380% CPU, 1.4 GB");
	});
});

describe("waitsForMemory", () => {
	it("tells a message held for memory from one held for the turn", () => {
		expect(waitsForMemory({ id: "maxhq-memory-1f2e" })).toBe(true);
		expect(waitsForMemory({ id: "queued-1" })).toBe(false);
		expect(waitsForMemory({ id: "m-maxhq-memory-1" })).toBe(false);
	});
});

describe("canStopProcess", () => {
	it("stops anything but the agent's CLI", () => {
		expect(canStopProcess(proc({ pid: 1 }))).toBe(true);
		expect(canStopProcess(proc({ pid: 1, cli: false }))).toBe(true);
		expect(canStopProcess(proc({ pid: 1, cli: true }))).toBe(false);
	});
});

describe("stopQuestion", () => {
	it("names the process, its pid and the agent that goes on", () => {
		const question = stopQuestion("Release", proc({ pid: 48213, name: "vitest" }));
		expect(question.title).toBe("Stop vitest?");
		expect(question.action).toBe("Stop vitest");
		expect(question.detail).toContain("vitest (process 48213) gets 5 seconds to quit");
		expect(question.detail).toContain("Release and its conversation keep going.");
	});

	it("says a process left after the turn takes what it serves with it", () => {
		const question = stopQuestion("Release", proc({ pid: 7, name: "vite", after_turn: true }));
		expect(question.detail).toContain("kept running after Release's turn ended");
		expect(question.detail).toContain("such as a dev server");
	});

	it("asks in the reader's language", () => {
		setLanguageChoice("nl");
		expect(stopQuestion("Release", proc({ pid: 7, name: "vite" })).title).toBe("vite stoppen?");
	});
});

describe("stopProcessFor", () => {
	it("sends the process's pid and start and says nothing when it's done", async () => {
		const stopProcess = vi.fn(async () => DONE);
		await expect(stopProcessFor({ stopProcess }, "a", proc({ pid: 5 }))).resolves.toBeNull();
		expect(stopProcess).toHaveBeenCalledWith("a", 5, 50);
	});

	it("shows maxd's refusal as it comes", async () => {
		const stopProcess = vi.fn(async (): Promise<ActionResult> => ({
			status: "ok",
			data: { status: "refused", reason: "That's the agent's CLI. Stop the agent instead." },
		}));
		await expect(stopProcessFor({ stopProcess }, "a", proc({ pid: 5 }))).resolves.toBe(
			"That's the agent's CLI. Stop the agent instead."
		);
	});

	it("says when MaxHQ lost the agent or the call failed", async () => {
		await expect(
			stopProcessFor(
				{ stopProcess: async () => ({ status: "ok", data: { status: "unknown_agent" } }) },
				"a",
				proc({ pid: 5 })
			)
		).resolves.toBe("MaxHQ no longer knows this agent.");
		await expect(
			stopProcessFor(
				{
					stopProcess: async () => {
						throw new Error("socket closed");
					},
				},
				"a",
				proc({ pid: 5 })
			)
		).resolves.toBe("Couldn't stop that process: socket closed");
	});
});

describe("letProcessRunFor and startNowFor", () => {
	it("send what they name and pass refusals on", async () => {
		const letProcessRun = vi.fn(async () => DONE);
		await expect(
			letProcessRunFor({ letProcessRun }, "a", proc({ pid: 9 }))
		).resolves.toBeNull();
		expect(letProcessRun).toHaveBeenCalledWith("a", 9, 90);
		await expect(
			startNowFor(
				{
					startNow: async () => ({
						status: "ok",
						data: { status: "refused", reason: "That agent isn't waiting for memory." },
					}),
				},
				"a"
			)
		).resolves.toBe("That agent isn't waiting for memory.");
	});
});

describe("findProcess", () => {
	const listed = (processes: ReturnType<typeof agentProcess>[]) =>
		vi.fn(async (): Promise<ProcessesResult> => ({
			status: "ok",
			data: { status: "listed", processes },
		}));

	it("takes the process from the agent's usage first", async () => {
		const listProcesses = listed([]);
		const held = agent({
			id: "a",
			usage: { memory: 0, cli: 0, cpu: null, top: [proc({ pid: 3, name: "vite" })] },
		});
		await expect(findProcess({ listProcesses }, held, 3)).resolves.toMatchObject({
			name: "vite",
			start: 30,
		});
		expect(listProcesses).not.toHaveBeenCalled();
	});

	it("looks it up in the agent's processes, CLI included", async () => {
		const listProcesses = listed([
			agentProcess({ pid: 100, start: 7, name: "claude", cli: true }),
			agentProcess({ pid: 101, start: 8, name: "cargo" }),
		]);
		await expect(findProcess({ listProcesses }, agent({ id: "a" }), 100)).resolves.toEqual({
			name: "claude",
			pid: 100,
			start: 7,
			cli: true,
		});
		await expect(findProcess({ listProcesses }, agent({ id: "a" }), 101)).resolves.toEqual({
			name: "cargo",
			pid: 101,
			start: 8,
			cli: false,
		});
		await expect(findProcess({ listProcesses }, agent({ id: "a" }), 999)).resolves.toBeNull();
	});
});

describe("restartCli", () => {
	const held = { id: "a", control: "held", session: "s1" } as const;

	it("restarts a held CLI between turns", () => {
		expect(restartCli(agent({ ...held })).off).toBeNull();
		expect(restartCli(agent({ ...held })).label).toBe("Restart CLI now");
	});

	it("waits out a turn, a prompt and a CLI that isn't running", () => {
		expect(restartCli(agent({ ...held, activity: { state: "busy" } as never })).off).toBe(
			"Not while a turn runs."
		);
		expect(
			restartCli(agent({ ...held, activity: { state: "needs_input" } as never })).off
		).toBe("Not while a turn runs.");
		expect(restartCli(agent({ ...held, session: null })).off).toBe("Its CLI isn't running.");
		expect(restartCli(agent({ ...held, asleep: true })).off).toBe("Its CLI isn't running.");
		expect(restartCli(agent({ ...held, link: { state: "down" } as never })).off).toBe(
			"Its CLI isn't running."
		);
	});
});

describe("restartCliFor", () => {
	it("ends the agent's CLI and names what failed", async () => {
		const stopAgent = vi.fn(async () => DONE);
		await expect(restartCliFor({ stopAgent }, "a")).resolves.toBeNull();
		expect(stopAgent).toHaveBeenCalledWith("a");
		await expect(
			restartCliFor(
				{
					stopAgent: async () => ({
						status: "error",
						error: { kind: "not_connected", device: "dev-mac" },
					}),
				},
				"a"
			)
		).resolves.toBe("Couldn't restart its CLI. The device isn't connected, so nothing changed");
		await expect(
			restartCliFor(
				{
					stopAgent: async () => {
						throw new Error("socket closed");
					},
				},
				"a"
			)
		).resolves.toBe("Couldn't restart its CLI. socket closed");
	});
});
