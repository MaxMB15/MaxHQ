// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a device's Memory card shows of its agents: the stacked bar of who
// uses its memory, drawn in the mockup's blues with `maxd` in violet, its
// legend and "Agents use X of Y", how short of memory the device is, the
// agents that use the most with "Growing" on one that keeps growing, and
// why the caps don't apply there when they can't. The rules are the shared
// ones; this only picks colors and lines.

import { t } from "@maxhq/shared/i18n";

import { agentLimitsOf } from "@maxhq/shared/agent-limits/settings";
import {
	type BarSegment,
	formatGb,
	GIB,
	type MemoryBar,
	memoryBar,
	memorySplit,
	pressureText,
	TOP_AGENTS,
	type UsageOf,
} from "@maxhq/shared/agent-limits/usage";
import { agentDevice } from "@maxhq/shared/agent-view/move-agent";
import type { DeviceId, Pressure } from "@maxhq/shared/bindings";
import { sentence } from "@maxhq/shared/status/format";
import type { ViewState } from "@maxhq/shared/view/replica";

/** The named agents' colors, in the bar's order. */
export const AGENT_COLORS = ["#4692f6", "#2f6fc4", "#7fb4ff", "#24508c"] as const;
/** The part the other agents share. */
export const OTHERS_COLOR = "#3a424e";
/** What `maxd` uses itself, in the app's color for it. */
export const MAXD_COLOR = "#a07cf0";

/** A part of the bar's color: the named agents in turn, then the others, then `maxd`. */
export const segmentColor = (segment: BarSegment, index: number): string =>
	segment.kind === "maxd"
		? MAXD_COLOR
		: segment.kind === "others"
			? OTHERS_COLOR
			: (AGENT_COLORS[index % AGENT_COLORS.length] ?? OTHERS_COLOR);

/** Each agent on `device` that reports what it uses. */
export const usagesOn = (view: ViewState, device: DeviceId): UsageOf[] =>
	[...view.tables.agent.values()].flatMap((agent) =>
		agent.usage && agentDevice(view, agent) === device
			? [{ agent: agent.id, title: agent.title, usage: agent.usage }]
			: []
	);

/** One of the agents that use the most. */
export type TopAgent = {
	readonly key: string;
	readonly title: string;
	readonly memory: string;
	/** "Growing", or how its memory splits between its CLI and its tools. */
	readonly note: string;
	readonly growing: boolean;
};

/** The agents that use the most, most first. */
export const topAgents = (agents: readonly UsageOf[], count: number = TOP_AGENTS): TopAgent[] =>
	agents
		.filter((agent) => agent.usage.memory > 0)
		.sort((a, b) => b.usage.memory - a.usage.memory || a.title.localeCompare(b.title))
		.slice(0, count)
		.map(({ agent, title, usage }) => ({
			key: agent,
			title,
			memory: formatGb(usage.memory),
			note: usage.growing ? t("Growing") : memorySplit(usage),
			growing: usage.growing === true,
		}));

/** The pill for how short of memory the device is. */
export type PressureLook = { readonly text: string; readonly tone: "plain" | "warn" | "error" };

export const pressureLook = (pressure: Pressure): PressureLook => ({
	text: t("Memory: {{level}}", { level: pressureText(pressure) }),
	tone: pressure === "critical" ? "error" : pressure === "warning" ? "warn" : "plain",
});

/** One entry of the bar's legend. */
export type LegendItem = { readonly key: string; readonly label: string; readonly color: string };

/** Everything the card shows of the agents' memory on a device. */
export type MemoryPanel = {
	readonly bar: MemoryBar;
	readonly colors: readonly string[];
	readonly legend: readonly LegendItem[];
	readonly pressure: PressureLook;
	readonly top: readonly TopAgent[];
	/** Why the caps don't apply, when a cap is set and they can't. */
	readonly caps: string | null;
};

/** Why the caps don't apply on `name`, such as "Caps don't apply on devbox. maxd's service needs cgroup delegation." */
export const capsNote = (reason: string | null | undefined, name: string): string | null =>
	reason
		? t("Caps don't apply on {{name}}. {{reason}}.", { name, reason: sentence(reason) })
		: null;

/** The panel for `device`, or null while its `maxd` reports no memory. */
export const memoryPanel = (
	view: ViewState,
	device: DeviceId,
	name: string
): MemoryPanel | null => {
	const limits = view.tables.device.get(device)?.limits;
	if (!limits) return null;
	const agents = usagesOn(view, device);
	const cap = agentLimitsOf(view, device).memory_cap_gib;
	const bar = memoryBar(limits, agents, cap ? cap * GIB : null);
	const colors = bar.segments.map(segmentColor);
	return {
		bar,
		colors,
		legend: bar.segments.map((segment, index) => ({
			key: segment.kind === "agent" ? segment.agent : segment.kind,
			label: segment.label,
			color: colors[index] ?? OTHERS_COLOR,
		})),
		pressure: pressureLook(limits.pressure),
		top: topAgents(agents),
		caps: capsNote(limits.caps_unavailable, name),
	};
};
