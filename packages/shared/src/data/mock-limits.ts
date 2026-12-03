// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the sample agents use of the Mac's memory and CPU, as its `maxd`
// reports it. "Release checklist" runs a test suite that has grown past
// 3 GB while memory is short, "Weekly report page" builds on more than three
// cores, "Tidy old claude.ai pages" left a dev server busy after its turn,
// and "Seek bar thumbnails" waits for memory before its CLI starts. devbox
// can't apply caps, as its service has no cgroup delegation. Stop, Let it
// run, Start now, Restart CLI now and clearing a runaway answer the way
// `maxd` does and change the readings.

import type { Agent, AgentId, AgentUsage, DeviceLimits, Timestamp } from "../bindings";
import { isWorking } from "../status/activity";
import type { Entity } from "../fleet/wire";
import type { ActionResult, DataSource } from "./source";
import { DEVBOX, MAC } from "./mock-view";

const MIN = 60_000;
const MB = 1024 * 1024;
const GB = 1024 * MB;

/** The id of the sample message that waits for memory, as `maxd` names them. */
export const MOCK_MEMORY_MESSAGE = "maxhq-memory-sample";

/** The agent whose message waits for memory. */
export const MOCK_WAITING_AGENT = "agent-cursor-seek";

/** `maxd`'s refusals, word for word. */
export const NOT_ITS = "That process isn't one of this agent's.";
export const ITS_CLI = "That's the agent's CLI. Stop the agent instead.";
export const NOT_WAITING = "That agent isn't waiting for memory.";
export const MID_TURN = "Not while a turn runs. Try again once it ends.";
export const NOT_RUNNING = "Its CLI isn't running.";

/** The calls on an agent's memory and CPU. */
export type LimitCalls = Pick<
	DataSource,
	"stopProcess" | "letProcessRun" | "startNow" | "restartCli" | "clearRunaway"
>;

const USAGE = (now: Timestamp): Partial<Record<AgentId, AgentUsage>> => {
	const vitest = {
		name: "vitest",
		pid: 50_912,
		start: now - 14 * MIN,
		cpu: 96,
		memory: 3.1 * GB,
	};
	const vite = {
		name: "vite",
		pid: 50_988,
		start: now - 31 * MIN,
		cpu: 42,
		memory: 0.4 * GB,
		after_turn: true,
	};
	return {
		"agent-release": {
			memory: 4.3 * GB,
			cli: 0.9 * GB,
			cpu: 104,
			growing: true,
			top: [
				vitest,
				{
					name: "claude",
					pid: 50_877,
					start: now - 62 * MIN,
					cpu: 6,
					memory: 0.9 * GB,
					cli: true,
				},
				{ name: "esbuild", pid: 50_930, start: now - 9 * MIN, cpu: 2, memory: 0.3 * GB },
			],
			runaways: [{ kind: "memory", process: vitest, since: now - 3 * MIN, cpu: 96 }],
		},
		"agent-weekly-report": {
			memory: 1.6 * GB,
			cli: 0.5 * GB,
			cpu: 362,
			cpu_busy: true,
			top: [
				{ name: "cargo", pid: 50_961, start: now - 4 * MIN, cpu: 341, memory: 0.9 * GB },
				{
					name: "claude",
					pid: 50_934,
					start: now - 58 * MIN,
					cpu: 4,
					memory: 0.5 * GB,
					cli: true,
				},
			],
		},
		"agent-tidy-pages": {
			memory: 0.8 * GB,
			cli: 0.4 * GB,
			cpu: 44,
			top: [
				vite,
				{
					name: "claude",
					pid: 50_951,
					start: now - 55 * MIN,
					cpu: 1,
					memory: 0.4 * GB,
					cli: true,
				},
			],
			runaways: [{ kind: "leftover", process: vite, since: now - 12 * MIN, cpu: 42 }],
		},
		[MOCK_WAITING_AGENT]: {
			memory: 0,
			cli: 0,
			cpu: null,
			waiting: { place: 2, frees: 1.2 * GB },
		},
		// devbox's agents, small and quiet.
		"agent-gtfs": { memory: 0.7 * GB, cli: 0.5 * GB, cpu: 12 },
		"agent-df-chaos": { memory: 0.4 * GB, cli: 0.4 * GB, cpu: 3 },
	};
};

const LIMITS: Partial<Record<string, DeviceLimits>> = {
	[MAC]: {
		pressure: "warning",
		total: 36 * GB,
		maxd: 0.3 * GB,
		agents: 6.7 * GB,
		waiting: 2,
		cores: 14,
	},
	[DEVBOX]: {
		pressure: "normal",
		total: 64 * GB,
		maxd: 0.2 * GB,
		agents: 1.1 * GB,
		caps_unavailable: "maxd's service needs cgroup delegation.",
		cores: 12,
	},
};

/** The sample view with what agents and devices use. */
export const withMockLimits = (entities: Entity[], now: Timestamp): Entity[] => {
	const usage = USAGE(now);
	return entities.map((e): Entity => {
		if (e.entity === "agent") {
			const used = usage[e.id];
			return used ? { ...e, usage: used } : e;
		}
		if (e.entity === "device") {
			const limits = LIMITS[e.id];
			return limits ? { ...e, limits } : e;
		}
		return e;
	});
};

const DONE: ActionResult = { status: "ok", data: { status: "done" } };

const refused = (reason: string): ActionResult => ({
	status: "ok",
	data: { status: "refused", reason },
});

const UNKNOWN: ActionResult = { status: "ok", data: { status: "unknown_agent" } };

type AgentEntity = Agent & { entity: "agent" };

/**
 * Stop, Let it run, Start now, Restart CLI now and clearing a runaway on
 * the sample readings. `agent` finds an agent as the view has it, and
 * `change` rewrites its usage and the device's.
 */
export const mockLimitCalls = (
	agent: (id: AgentId) => AgentEntity | undefined,
	change: (id: AgentId, usage: AgentUsage, device: (limits: DeviceLimits) => DeviceLimits) => void
): LimitCalls => {
	const held = (id: AgentId) => {
		const found = agent(id);
		return found?.control === "held" ? found : undefined;
	};
	return {
		stopProcess: async (id, pid, start) => {
			const found = held(id);
			if (!found) return UNKNOWN;
			const usage = found.usage;
			const process = usage?.top?.find((p) => p.pid === pid && p.start === start);
			if (!usage || !process) return refused(NOT_ITS);
			if (process.cli) return refused(ITS_CLI);
			const memory = Math.max(usage.cli, usage.memory - process.memory);
			change(
				id,
				{
					...usage,
					memory,
					cpu: usage.cpu === null ? null : Math.max(0, usage.cpu - (process.cpu ?? 0)),
					growing: false,
					cpu_busy: false,
					top: usage.top?.filter((p) => p !== process),
					runaways: usage.runaways?.filter(
						(r) => r.process.pid !== pid || r.process.start !== start
					),
				},
				(limits) => ({ ...limits, agents: Math.max(0, limits.agents - process.memory) })
			);
			return DONE;
		},
		letProcessRun: async (id, pid, start) => {
			const found = held(id);
			if (!found) return UNKNOWN;
			const usage = found.usage;
			const owned = usage?.top?.some((p) => p.pid === pid && p.start === start);
			if (!usage || !owned) return refused(NOT_ITS);
			change(
				id,
				{
					...usage,
					runaways: usage.runaways?.filter(
						(r) => r.process.pid !== pid || r.process.start !== start
					),
				},
				(limits) => limits
			);
			return DONE;
		},
		startNow: async (id) => {
			const found = held(id);
			if (!found) return UNKNOWN;
			const usage = found.usage;
			if (!usage?.waiting) return refused(NOT_WAITING);
			change(id, { ...usage, waiting: null }, (limits) => ({
				...limits,
				waiting: Math.max(0, (limits.waiting ?? 1) - 1),
			}));
			return DONE;
		},
		restartCli: async (id) => {
			const found = held(id);
			if (!found) return UNKNOWN;
			if (isWorking(found.activity) || found.activity.state === "needs_input")
				return refused(MID_TURN);
			if (found.session === null || found.asleep === true) return refused(NOT_RUNNING);
			const usage = found.usage;
			if (usage) {
				// A fresh CLI holds what it needs to start, and nothing it grew to.
				const freed = Math.max(0, usage.cli - usage.cli / 4);
				change(
					id,
					{ ...usage, memory: Math.max(0, usage.memory - freed), cli: usage.cli / 4 },
					(limits) => ({ ...limits, agents: Math.max(0, limits.agents - freed) })
				);
			}
			return DONE;
		},
		clearRunaway: async (id, kind, pid, start) => {
			const found = held(id);
			if (!found) return UNKNOWN;
			const usage = found.usage;
			if (!usage) return DONE;
			change(
				id,
				{
					...usage,
					runaways: usage.runaways?.map((r) =>
						r.kind === kind && r.process.pid === pid && r.process.start === start
							? { ...r, cleared: true }
							: r
					),
				},
				(limits) => limits
			);
			return DONE;
		},
	};
};
