// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What agents use of their device's memory and CPU, as `maxd` reports it on
// each agent and device, in words both apps show: the sidebar chip, the
// stacked bar in Settings, the strip on a message waiting for memory, and
// the card for a runaway process. Sizes count 1 GB as 1024 MB, as Activity
// Monitor does.

import type {
	AgentId,
	AgentUsage,
	DeviceLimits,
	MemoryWait,
	Pressure,
	Runaway,
	UsageProcess,
} from "../bindings";
import { formatNumber, t } from "../i18n";
import { plural } from "../status/format";
import type { ViewState } from "../view/replica";

const MIB = 1024 * 1024;
/** A gigabyte, as the app counts it. */
export const GIB = 1024 * MIB;

/** The memory past which an agent shows a chip. */
export const CHIP_MEMORY = GIB;

/** The agents the stacked bar names one by one; the rest share a part. */
export const TOP_AGENTS = 4;

/** A size such as "1.4 GB", "36 GB" for a whole number, or "85 MB" under 0.1 GB. */
export const formatGb = (bytes: number): string => {
	if (bytes < GIB / 10)
		return t("{{value}} MB", { value: formatNumber(Math.round(Math.max(0, bytes) / MIB)) });
	const gib = bytes / GIB;
	const digits = Number.isInteger(gib) ? 0 : 1;
	return t("{{value}} GB", {
		value: formatNumber(gib, { minimumFractionDigits: digits, maximumFractionDigits: digits }),
	});
};

/** CPU in percent of one core, as Activity Monitor shows it, such as "380% CPU". */
export const formatCpu = (percent: number | null | undefined): string =>
	t("{{value}}% CPU", { value: formatNumber(Math.round(Math.max(0, percent ?? 0))) });

/** The chip an agent's row shows, when it shows one. */
export type UsageChip =
	| { readonly kind: "cpu"; readonly text: string }
	| { readonly kind: "memory"; readonly text: string; readonly growing: boolean };

/**
 * The sidebar chip: CPU once the agent used more than one core for a
 * minute, which `maxd` flags, else memory past 1 GB or that keeps growing.
 * Nothing otherwise, which is most of the time.
 */
export const usageChip = (usage: AgentUsage | null | undefined): UsageChip | null => {
	if (!usage) return null;
	if (usage.cpu_busy) return { kind: "cpu", text: formatCpu(usage.cpu) };
	const growing = usage.growing === true;
	if (usage.memory > CHIP_MEMORY || growing)
		return { kind: "memory", text: formatGb(usage.memory), growing };
	return null;
};

/** How an agent's memory splits, such as "CLI 0.5 GB, tools it started 0.9 GB". */
export const memorySplit = (usage: AgentUsage): string => {
	const tools = Math.max(0, usage.memory - usage.cli);
	return tools < GIB / 10
		? t("CLI {{cli}}", { cli: formatGb(usage.cli) })
		: t("CLI {{cli}}, tools it started {{tools}}", {
				cli: formatGb(usage.cli),
				tools: formatGb(tools),
			});
};

/** One agent's usage with what the bar calls it. */
export type UsageOf = {
	readonly agent: AgentId;
	readonly title: string;
	readonly usage: AgentUsage;
};

/** One part of the stacked bar. `share` is its part of the device's memory. */
export type BarSegment =
	| {
			readonly kind: "agent";
			readonly agent: AgentId;
			readonly label: string;
			readonly bytes: number;
			readonly share: number;
			readonly growing: boolean;
	  }
	| {
			readonly kind: "others";
			readonly count: number;
			readonly label: string;
			readonly bytes: number;
			readonly share: number;
	  }
	| {
			readonly kind: "maxd";
			readonly label: string;
			readonly bytes: number;
			readonly share: number;
	  };

/** The stacked bar for a device, drawn to the scale of its memory. */
export type MemoryBar = {
	readonly segments: readonly BarSegment[];
	/** Where the agent cap sits, as a part of the device's memory, when one is set. */
	readonly cap: { readonly share: number; readonly label: string } | null;
	/** Such as "Agents use 9.7 GB of 36 GB". */
	readonly summary: string;
};

const shareOf = (bytes: number, total: number): number =>
	total > 0 ? Math.min(1, Math.max(0, bytes / total)) : 0;

/**
 * The stacked bar: the agents that use the most, then "N other agents"
 * for the rest, then `maxd` itself. `cap` is the agent cap in bytes.
 */
export const memoryBar = (
	device: DeviceLimits,
	agents: readonly UsageOf[],
	cap: number | null = null,
	top: number = TOP_AGENTS
): MemoryBar => {
	const using = agents
		.filter((agent) => agent.usage.memory > 0)
		.sort((a, b) => b.usage.memory - a.usage.memory || a.title.localeCompare(b.title));
	const named = using.slice(0, top);
	const rest = using.slice(top);
	const segments: BarSegment[] = named.map(({ agent, title, usage }) => ({
		kind: "agent",
		agent,
		label: title,
		bytes: usage.memory,
		share: shareOf(usage.memory, device.total),
		growing: usage.growing === true,
	}));
	if (rest.length > 0) {
		const namedBytes = named.reduce((sum, agent) => sum + agent.usage.memory, 0);
		const restBytes = rest.reduce((sum, agent) => sum + agent.usage.memory, 0);
		// The device's own total, so the parts add up to what the summary says.
		const bytes = Math.max(restBytes, device.agents - namedBytes);
		segments.push({
			kind: "others",
			count: rest.length,
			label: plural(rest.length, "other agent"),
			bytes,
			share: shareOf(bytes, device.total),
		});
	}
	if (device.maxd > 0)
		segments.push({
			kind: "maxd",
			label: "maxd",
			bytes: device.maxd,
			share: shareOf(device.maxd, device.total),
		});
	return {
		segments,
		cap:
			cap !== null && cap > 0
				? { share: shareOf(cap, device.total), label: formatGb(cap) }
				: null,
		summary: t("Agents use {{used}} of {{total}}", {
			used: formatGb(device.agents),
			total: formatGb(device.total),
		}),
	};
};

/** How short of memory a device is, in a word. */
export const pressureText = (pressure: Pressure): string =>
	pressure === "critical" ? t("Critical") : pressure === "warning" ? t("Warning") : t("Normal");

/**
 * The strip on a message waiting for memory, such as "Waiting for memory.
 * 2nd in line, starts when about 1.2 GB frees up."
 */
export const waitingText = (wait: MemoryWait): string => {
	const size = wait.frees != null && wait.frees > 0 ? formatGb(wait.frees) : null;
	if (wait.place <= 1)
		return size
			? t("Waiting for memory. Next in line, starts when about {{size}} frees up.", { size })
			: t("Waiting for memory. Next in line.");
	return size
		? t("Waiting for memory. {{count}} in line, starts when about {{size}} frees up.", {
				count: wait.place,
				ordinal: true,
				size,
			})
		: t("Waiting for memory. {{count}} in line.", { count: wait.place, ordinal: true });
};

/** What a runaway card and its bell row say. */
export type RunawayText = { readonly title: string; readonly body: string };

const minutesSince = (since: number, now: number): number =>
	Math.max(1, Math.round((now - since) / 60_000));

/**
 * The words for a runaway of the agent called `agent`. `now` is the wall
 * clock in milliseconds, and `othersWait` whether turns wait for memory on
 * its device.
 */
export const runawayText = (
	agent: string,
	usage: AgentUsage,
	runaway: Runaway,
	now: number,
	othersWait = false
): RunawayText => {
	const { name } = runaway.process;
	const minutes = minutesSince(runaway.since, now);
	switch (runaway.kind) {
		case "memory":
			return {
				title: t("{{agent}} is using {{memory}}", {
					agent,
					memory: formatGb(usage.memory),
				}),
				body: [
					t("Most of it is {{name}} ({{size}}).", {
						name,
						size: formatGb(runaway.process.memory),
					}),
					othersWait
						? t("Memory is short and other agents are waiting.")
						: t("Memory is short."),
				].join(" "),
			};
		case "cpu":
			return {
				title: t("{{agent}} is using {{cpu}}", { agent, cpu: formatCpu(runaway.cpu) }),
				body: t(
					"It has used more than 4 cores for {{count}} minutes. The busiest process is {{name}}.",
					{ count: minutes, name }
				),
			};
		case "leftover":
			return {
				title: t("{{agent}} left {{name}} running", { agent, name }),
				body: t(
					"Its turn ended {{count}} minutes ago and {{name}} has used {{cpu}} since.",
					{
						count: minutes,
						name,
						cpu: formatCpu(runaway.cpu),
					}
				),
			};
	}
};

/** One runaway open on an agent that nobody cleared, for the bell. */
export type OpenRunaway = {
	/** Stable while the same process stays a runaway of the same kind. */
	readonly key: string;
	readonly agent: AgentId;
	readonly runaway: Runaway;
};

/** Names a process to Stop it and Let it run. */
export const processKey = (process: Pick<UsageProcess, "pid" | "start">): string =>
	`${process.pid}:${process.start}`;

/**
 * Every runaway the agents in view report that nobody cleared from the
 * bell on any device, newest first. The agent's card shows a cleared one
 * still.
 */
export const openRunaways = (view: ViewState): OpenRunaway[] =>
	[...view.tables.agent.values()]
		.flatMap((agent) =>
			(agent.usage?.runaways ?? [])
				.filter((runaway) => runaway.cleared !== true)
				.map((runaway) => ({
					key: `${agent.id}:${runaway.kind}:${processKey(runaway.process)}`,
					agent: agent.id,
					runaway,
				}))
		)
		.sort((a, b) => b.runaway.since - a.runaway.since || a.key.localeCompare(b.key));
