// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	AGENT_LIMITS_SINCE,
	type Agent,
	type ProcessUse,
	QUEUED_SWITCH_SINCE,
	type UsageProcess,
} from "../bindings";
import type { ActionResult } from "../data/source";
import { setLanguageChoice } from "../i18n";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	canStopProcess,
	clearRunawaysFor,
	commandName,
	hasAgentLimits,
	letProcessRunFor,
	loadStop,
	processDetail,
	queuedText,
	restartCli,
	restartCliFor,
	startNowFor,
	stopProcessFor,
	stopQuestion,
	waitsForMemory,
} from "./actions";
import { GIB, type OpenRunaway } from "./usage";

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

describe("queuedText", () => {
	it("says what a queued message waits for", () => {
		expect(queuedText({ id: "maxhq-memory-1f2e" }, {})).toBe("Waits for memory");
		expect(queuedText({ id: "queued-1" }, {})).toBe("Queued, sends when this turn ends");
		expect(queuedText({ id: "queued-1" }, { takes_messages: true })).toBe(
			"It reads this at its next step"
		);
	});
});

describe("commandName", () => {
	it("names a command by its program", () => {
		expect(commandName("/usr/local/bin/node server.js --port 3000")).toBe("node");
		expect(commandName("vitest run")).toBe("vitest");
		expect(commandName("C:\\Tools\\cargo.exe build")).toBe("cargo.exe");
		expect(commandName("  ")).toBe("  ");
	});
});

describe("loadStop", () => {
	const held: Partial<Agent> = {
		workspace: "w-new",
		control: "held",
		pid: 100,
		usage: {
			memory: 0,
			cli: 0,
			cpu: null,
			top: [
				proc({ pid: 101, name: "claude", cli: true }),
				proc({ pid: 300, name: "vite", start: 3000, after_turn: true }),
			],
		},
	};
	const load = applySnapshot({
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
			agents: [
				agent({ id: "a", ...held }),
				agent({ id: "watched", workspace: "w-new" }),
				agent({ id: "older", ...held, workspace: "w-old" }),
			],
		}),
	});
	const row = (over: Partial<ProcessUse>): ProcessUse => ({
		pid: 200,
		agent: "a",
		workspace: null,
		command: "/opt/bin/vitest run",
		cpu_now: 0,
		cpu_avg: 0,
		cpu_max: 0,
		rss_now: 0,
		rss_max: 0,
		start: 2000,
		holder: false,
		...over,
	});

	it("stops an agent's tool by its program, pid and start", () => {
		const stop = loadStop(load, row({}));
		expect(stop?.agent.id).toBe("a");
		expect(stop?.process).toEqual({ name: "vitest", pid: 200, start: 2000 });
	});

	it("says a process outlived the turn when the agent's reading says so", () => {
		expect(loadStop(load, row({ pid: 300, start: 3000, command: "vite" }))?.process).toEqual({
			name: "vite",
			pid: 300,
			start: 3000,
			after_turn: true,
		});
		// The same pid started again is another process.
		expect(
			loadStop(load, row({ pid: 300, start: 3100, command: "vite" }))?.process.after_turn
		).toBeUndefined();
	});

	it("leaves out the CLI, the holder and rows it can't name", () => {
		expect(loadStop(load, row({ pid: 100 }))).toBeNull();
		expect(loadStop(load, row({ pid: 101 }))).toBeNull();
		expect(loadStop(load, row({ holder: true }))).toBeNull();
		expect(loadStop(load, row({ start: null }))).toBeNull();
		expect(loadStop(load, row({ start: undefined }))).toBeNull();
	});

	it("leaves out rows of no agent, a gone one or one without limits", () => {
		expect(loadStop(load, row({ agent: null }))).toBeNull();
		expect(loadStop(load, row({ agent: "gone" }))).toBeNull();
		expect(loadStop(load, row({ agent: "watched" }))).toBeNull();
		expect(loadStop(load, row({ agent: "older" }))).toBeNull();
	});
});

describe("clearRunawaysFor", () => {
	const open = (agentId: string, pid: number): OpenRunaway => ({
		key: `${agentId}:memory:${pid}:${pid * 10}`,
		agent: agentId,
		runaway: {
			kind: "memory",
			process: proc({ pid }),
			since: 0,
			cpu: null,
		},
	});

	it("clears each runaway by its kind, pid and start", async () => {
		const clearRunaway = vi.fn(async () => DONE);
		await expect(
			clearRunawaysFor({ clearRunaway }, [open("a", 1), open("b", 2)])
		).resolves.toBeNull();
		expect(clearRunaway).toHaveBeenCalledWith("a", "memory", 1, 10);
		expect(clearRunaway).toHaveBeenCalledWith("b", "memory", 2, 20);
	});

	it("says why one didn't clear", async () => {
		await expect(
			clearRunawaysFor(
				{
					clearRunaway: async (agentId) =>
						agentId === "b"
							? { status: "ok", data: { status: "unknown_agent" } }
							: DONE,
				},
				[open("a", 1), open("b", 2)]
			)
		).resolves.toBe("MaxHQ no longer knows this agent.");
		await expect(
			clearRunawaysFor(
				{
					clearRunaway: async () => {
						throw new Error("");
					},
				},
				[open("a", 1)]
			)
		).resolves.toBe("Couldn't reach it. Try again.");
	});

	it("does nothing for none", async () => {
		const clearRunaway = vi.fn(async () => DONE);
		await expect(clearRunawaysFor({ clearRunaway }, [])).resolves.toBeNull();
		expect(clearRunaway).not.toHaveBeenCalled();
	});
});

describe("restartCli", () => {
	const held = { id: "a", control: "held", session: "s1", workspace: "w-new" } as const;
	const offers = (over: Partial<Agent> = {}) => restartCli(view, agent({ ...held, ...over }));
	const busy = { state: "busy" } as const;

	it("restarts a held CLI between turns", () => {
		expect(offers()).toMatchObject({ label: "Restart CLI now", off: null, ask: null });
	});

	it("needs a CLI that runs", () => {
		for (const over of [
			{ session: null },
			{ asleep: true },
			{ link: { state: "down" } as never },
		])
			expect(offers(over).off).toBe("Its CLI isn't running.");
	});

	it("waits out a turn and a prompt, or is off where maxd can't", () => {
		for (const activity of [busy, { state: "needs_input" } as never])
			expect(offers({ activity }).off).toBe("Not while a turn runs.");
		const queues = applySnapshot({
			seq: 1,
			entities: entities({
				devices: [device({ id: "dev-new" })],
				links: [link({ id: "new", protocol: QUEUED_SWITCH_SINCE })],
				workspaces: [workspace({ id: "w-new", device: "dev-new" })],
			}),
		});
		expect(restartCli(queues, agent({ ...held, activity: busy }))).toMatchObject({
			label: "Restart CLI after this turn",
			off: null,
			ask: { ask: "queue", change: { change: "restart", on: true } },
		});
		const queued_switch = { restart: true, stage: { stage: "turn" } } as const;
		expect(restartCli(queues, agent({ ...held, activity: busy, queued_switch }))).toMatchObject(
			{
				label: "Don't restart CLI after this turn",
				ask: { ask: "queue", change: { change: "restart", on: false } },
			}
		);
	});
});

describe("restartCliFor", () => {
	it("restarts the agent's CLI in place and names what failed", async () => {
		const restartCli = vi.fn(async () => DONE);
		const switchAgent = vi.fn(async () => DONE);
		await expect(restartCliFor({ restartCli, switchAgent }, "a", null)).resolves.toBeNull();
		expect(restartCli).toHaveBeenCalledWith("a");
		const ask = { ask: "queue", change: { change: "restart", on: true } } as const;
		await expect(restartCliFor({ restartCli, switchAgent }, "a", ask)).resolves.toBeNull();
		expect(switchAgent).toHaveBeenCalledWith("a", ask);
		await expect(
			restartCliFor(
				{
					switchAgent,
					restartCli: async () => ({
						status: "ok",
						data: {
							status: "refused",
							reason: "Not while a turn runs. Try again once it ends.",
						},
					}),
				},
				"a",
				null
			)
		).resolves.toBe("Couldn't restart its CLI. Not while a turn runs. Try again once it ends.");
		await expect(
			restartCliFor(
				{
					switchAgent,
					restartCli: async () => ({
						status: "error",
						error: { kind: "not_connected", device: "dev-mac" },
					}),
				},
				"a",
				null
			)
		).resolves.toBe("Couldn't restart its CLI. The device isn't connected, so nothing changed");
		await expect(
			restartCliFor(
				{
					switchAgent,
					restartCli: async () => {
						throw new Error("socket closed");
					},
				},
				"a",
				null
			)
		).resolves.toBe("Couldn't restart its CLI. socket closed");
	});
});
