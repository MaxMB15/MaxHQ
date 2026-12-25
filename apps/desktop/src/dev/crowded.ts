// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What puts cards over the ends of an agent's conversation in the sample
// data: a process that uses too much memory at its bottom and a port that
// started listening at its top.

import type { Agent, AgentUsage, ListeningPort } from "@maxhq/shared/bindings";

const MB = 1024 * 1024;
const MINUTE = 60_000;

/** An agent's usage with a process that runs away. */
export const runawayUsage = (now: number): AgentUsage => {
	const process = {
		name: "vitest",
		pid: 50_912,
		start: now - 14 * MINUTE,
		cpu: 96,
		memory: 3200 * MB,
	};
	return {
		memory: 4400 * MB,
		cli: 900 * MB,
		cpu: 104,
		top: [process],
		runaways: [{ kind: "memory", process, since: now - 3 * MINUTE, cpu: 96 }],
	};
};

/** A port one of `agent`'s processes listens on. */
export const listening = (now: number, agent: Pick<Agent, "id" | "workspace">): ListeningPort => ({
	id: `port-${agent.id}`,
	workspace: agent.workspace,
	agent: agent.id,
	port: 5173,
	bind: { type: "loopback" },
	process: { pid: 2214, name: "node", command: "vite" },
	url_hint: null,
	first_seen: now - 4 * MINUTE,
	gone_since: null,
});
