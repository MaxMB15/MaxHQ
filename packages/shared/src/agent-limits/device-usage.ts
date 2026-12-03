// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What one device's agents use, for the Memory part of its settings in both
// apps: the readings its `maxd` sends, the pill for how short of memory it
// is, and the agents that use the most with how their memory splits.

import type { AgentId, DeviceId, DeviceLimits, Pressure } from "../bindings";
import { t } from "../i18n";
import type { ViewState } from "../view/replica";

import { type MemoryBar, type UsageOf, memorySplit, pressureText } from "./usage";

/** The agents on `device` that report what they use, as the stacked bar takes them. */
export const usageOnDevice = (view: ViewState, device: DeviceId): UsageOf[] => {
	const here = new Set(
		[...view.tables.workspace.values()]
			.filter((workspace) => workspace.device === device)
			.map((workspace) => workspace.id)
	);
	return [...view.tables.agent.values()].flatMap((agent) =>
		agent.usage && here.has(agent.workspace)
			? [{ agent: agent.id, title: agent.title, usage: agent.usage }]
			: []
	);
};

/** What `device`'s `maxd` says of its memory, or null from one that says nothing. */
export const deviceLimitsOf = (view: ViewState, device: DeviceId): DeviceLimits | null =>
	view.tables.device.get(device)?.limits ?? null;

/** The pill beside the summary, such as "Mac memory: Warning". */
export const pressurePill = (name: string, pressure: Pressure): string =>
	t("{{name}} memory: {{pressure}}", { name, pressure: pressureText(pressure) });

/** One of the agents that use the most, under the bar. */
export type TopAgent = {
	readonly agent: AgentId;
	readonly title: string;
	readonly bytes: number;
	/** How its memory splits, or null while it keeps growing. */
	readonly split: string | null;
	readonly growing: boolean;
};

/** The agents the bar names, biggest first, with how their memory splits. */
export const topAgents = (bar: MemoryBar, agents: readonly UsageOf[]): TopAgent[] =>
	bar.segments.flatMap((segment) => {
		if (segment.kind !== "agent") return [];
		const usage = agents.find((agent) => agent.agent === segment.agent)?.usage;
		return [
			{
				agent: segment.agent,
				title: segment.label,
				bytes: segment.bytes,
				split: usage && !segment.growing ? memorySplit(usage) : null,
				growing: segment.growing,
			},
		];
	});
