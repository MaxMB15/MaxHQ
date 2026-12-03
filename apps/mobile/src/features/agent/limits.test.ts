// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import {
	AGENT_LIMITS_SINCE,
	type Agent,
	type AgentUsage,
	type UsageProcess,
} from "@maxhq/shared/bindings";
import type { ActionResult, DataSource } from "@maxhq/shared/data/source";
import { agent, agentProcess, entities, link, workspace } from "@maxhq/shared/test/build";
import { DEFAULT_INBOX } from "@maxhq/shared/view/inbox";
import { applySnapshot } from "@maxhq/shared/view/replica";

import {
	busyRows,
	chipLook,
	commandName,
	loadStop,
	pendingPicks,
	pickOf,
	setLimit,
	showsLimits,
	shownLimits,
	stopFromLoad,
	stopProcess,
	stopProcessQuestion,
} from "./limits";

const GB = 1024 * 1024 * 1024;
const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const proc = (over: Partial<UsageProcess> & { pid: number }): UsageProcess => ({
	name: "node",
	start: over.pid * 10,
	cpu: 12,
	memory: GB / 2,
	...over,
});

const usage = (over: Partial<AgentUsage> = {}): AgentUsage => ({
	memory: GB / 2,
	cli: GB / 4,
	cpu: 5,
	...over,
});

const lead = agent({
	id: "lead",
	title: "Fix the flaky test",
	control: "held",
	pid: 100,
	usage: usage({ top: [proc({ pid: 100, cli: true }), proc({ pid: 210, name: "vitest" })] }),
});

// The agents on a Mac whose maxd speaks `protocol`.
const viewAt = (protocol: number, agents: Agent[] = [lead]) =>
	applySnapshot({
		seq: 1,
		entities: entities({
			agents,
			workspaces: [workspace({ id: "w1" })],
			links: [link({ id: "local", device: "dev-mac", protocol })],
		}),
	});

describe("where the limits show", () => {
	it("offers them for a lead MaxHQ holds on a maxd that takes them", () => {
		const sub = agent({ id: "sub", parent: "lead", control: "held" });
		const watched = agent({ id: "watched", control: "observed" });
		const view = viewAt(AGENT_LIMITS_SINCE, [lead, sub, watched]);
		expect(showsLimits(view, lead)).toBe(true);
		expect(showsLimits(view, sub)).toBe(false);
		expect(showsLimits(view, watched)).toBe(false);
		expect(showsLimits(viewAt(AGENT_LIMITS_SINCE - 1), lead)).toBe(false);
	});
});

describe("the row chip", () => {
	it("shows CPU and growing memory hot, plain memory quiet, and nothing small", () => {
		expect(chipLook(usage({ cpu: 350, cpu_busy: true }))).toEqual({
			text: "350% CPU",
			hot: true,
			spoken: "350% CPU",
		});
		expect(chipLook(usage({ memory: 1.4 * GB, growing: true }))).toEqual({
			text: "1.4 GB ↗",
			hot: true,
			spoken: "1.4 GB and growing",
		});
		expect(chipLook(usage({ memory: 2 * GB }))).toEqual({
			text: "2 GB",
			hot: false,
			spoken: "2 GB",
		});
		expect(chipLook(usage())).toBeNull();
		expect(chipLook(null)).toBeNull();
	});
});

describe("the busiest processes", () => {
	it("lists them with CPU and memory, keeping Stop off the CLI", () => {
		const rows = busyRows(
			usage({
				top: [
					proc({ pid: 100, name: "claude", cli: true, cpu: 3, memory: GB / 4 }),
					proc({
						pid: 210,
						name: "vitest",
						cpu: 340,
						memory: 1.2 * GB,
						after_turn: true,
					}),
				],
			})
		);
		expect(rows.map(({ key, meta, after, stops }) => ({ key, meta, after, stops }))).toEqual([
			{ key: "100:1000", meta: "3% CPU  0.3 GB", after: false, stops: false },
			{ key: "210:2100", meta: "340% CPU  1.2 GB", after: true, stops: true },
		]);
		expect(busyRows(null)).toEqual([]);
	});

	it("asks before Stop, naming the process and what goes with it", () => {
		const question = stopProcessQuestion("vitest");
		expect(question.title).toBe("Stop vitest");
		expect(question.detail).toContain("Processes it started may stop with it");
		expect(question.detail).toContain("The agent keeps running.");
		expect(question.detail).not.toMatch(/—/);
	});

	it("shows the device's refusal as a sentence", async () => {
		const refuse = {
			stopProcess: async (): Promise<ActionResult> => ({
				status: "ok",
				data: {
					status: "refused",
					reason: "That's the agent's CLI. Stop the agent instead.",
				},
			}),
		};
		expect(await stopProcess(refuse, lead, proc({ pid: 100 }))).toBe(
			"That's the agent's CLI. Stop the agent instead."
		);
		const calls: unknown[] = [];
		const accept = {
			stopProcess: async (...args: unknown[]) => {
				calls.push(args);
				return DONE;
			},
		};
		expect(await stopProcess(accept, lead, proc({ pid: 210 }))).toBeNull();
		expect(calls).toEqual([["lead", 210, 2100]]);
	});
});

describe("Stop on the Load page", () => {
	const use = (pid: number, agentId: string | null, command = "/usr/bin/node vitest run") => ({
		agent: agentId,
		pid,
		command,
	});

	it("names the program a command runs", () => {
		expect(commandName("/usr/local/bin/node server.js")).toBe("node");
		expect(commandName("C:\\Tools\\cargo.exe build")).toBe("cargo.exe");
		expect(commandName("vitest")).toBe("vitest");
	});

	it("offers Stop on an agent's processes but not its CLI, nobody's or an old maxd's", () => {
		const view = viewAt(AGENT_LIMITS_SINCE);
		expect(loadStop(view, "dev-mac", use(210, "lead"))).toMatchObject({
			agent: { id: "lead" },
			pid: 210,
			name: "node",
		});
		expect(loadStop(view, "dev-mac", use(100, "lead"))).toBeNull();
		expect(loadStop(view, "dev-mac", use(90, "lead", "/opt/maxhq/maxhq-hold s1"))).toBeNull();
		expect(loadStop(view, "dev-mac", use(300, null))).toBeNull();
		expect(loadStop(view, "dev-mac", use(300, "gone"))).toBeNull();
		expect(loadStop(view, "dev-mac", undefined)).toBeNull();
		expect(loadStop(viewAt(AGENT_LIMITS_SINCE - 1), "dev-mac", use(210, "lead"))).toBeNull();
	});

	const sourceWith = (listed: Awaited<ReturnType<DataSource["listProcesses"]>>) => {
		const stopped: unknown[] = [];
		return {
			stopped,
			source: {
				listProcesses: async () => listed,
				stopProcess: async (...args: unknown[]) => {
					stopped.push(args);
					return DONE;
				},
			},
		};
	};

	it("takes the start from the agent's usage, else from its process list", async () => {
		const empty = sourceWith({ status: "ok", data: { status: "listed", processes: [] } });
		expect(
			await stopFromLoad(empty.source, { agent: lead, pid: 210, name: "node" })
		).toBeNull();
		expect(empty.stopped).toEqual([["lead", 210, 2100]]);

		const listed = sourceWith({
			status: "ok",
			data: { status: "listed", processes: [agentProcess({ pid: 400, start: 777 })] },
		});
		expect(
			await stopFromLoad(listed.source, { agent: lead, pid: 400, name: "cargo" })
		).toBeNull();
		expect(listed.stopped).toEqual([["lead", 400, 777]]);
	});

	it("says a process in neither has ended, and passes on a failed list", async () => {
		const empty = sourceWith({ status: "ok", data: { status: "listed", processes: [] } });
		expect(await stopFromLoad(empty.source, { agent: lead, pid: 999, name: "sh" })).toBe(
			"That process already ended."
		);
		expect(empty.stopped).toEqual([]);

		const old = sourceWith({ status: "ok", data: { status: "too_old" } });
		expect(await stopFromLoad(old.source, { agent: lead, pid: 999, name: "sh" })).toBe(
			"This device's maxd is too old to list processes."
		);
	});
});

describe("the agent's own limits", () => {
	it("shows a pick until the inbox shows it back", () => {
		const inbox = { ...DEFAULT_INBOX, keep_loaded: true };
		const picks = { memory_limit: { kind: "gib" as const, gib: 4 }, keep_loaded: true };
		expect(shownLimits(inbox, picks)).toEqual({
			memory_limit: { kind: "gib", gib: 4 },
			keep_loaded: true,
			full_speed: false,
		});
		expect(pendingPicks(inbox, picks)).toEqual({ memory_limit: { kind: "gib", gib: 4 } });
		expect(pendingPicks({ ...inbox, memory_limit: { kind: "gib", gib: 4 } }, picks)).toEqual(
			{}
		);
		expect(shownLimits(DEFAULT_INBOX, {})).toEqual({
			memory_limit: { kind: "auto" },
			keep_loaded: false,
			full_speed: false,
		});
	});

	it("turns a change into the pick it stands for", () => {
		expect(pickOf({ change: "full_speed", on: true })).toEqual({ full_speed: true });
		expect(pickOf({ change: "memory_limit", limit: { kind: "no_limit" } })).toEqual({
			memory_limit: { kind: "no_limit" },
		});
	});

	it("names what didn't change and why", async () => {
		const offline = {
			setInbox: async (): Promise<ActionResult[]> => [
				{ status: "error", error: { kind: "not_connected", device: "Devbox" } },
			],
		};
		expect(await setLimit(offline, lead, { change: "keep_loaded", on: true })).toBe(
			"Couldn't change Keep loaded for Fix the flaky test. Devbox isn't connected."
		);
		const thrown = {
			setInbox: async (): Promise<ActionResult[]> => {
				throw new Error("socket closed");
			},
		};
		expect(await setLimit(thrown, lead, { change: "full_speed", on: true })).toBe(
			"Couldn't change Full speed for Fix the flaky test. Socket closed."
		);
		const fine = { setInbox: async (): Promise<ActionResult[]> => [DONE] };
		expect(
			await setLimit(fine, lead, { change: "memory_limit", limit: { kind: "auto" } })
		).toBeNull();
	});
});
