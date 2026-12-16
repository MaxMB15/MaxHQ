// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The agents you opened last, newest first, as the command palette lists
// them. Each app keeps the list where it keeps its other settings.

import type { AgentId } from "../bindings";
import type { ViewState } from "../view/replica";

/** How many the list keeps. Some of them may be deleted by the time it shows. */
export const RECENT_KEPT = 20;

/** The list once you open `agent`. Opening a sub-agent counts as opening its lead. */
export const opened = (
	recent: readonly AgentId[],
	view: ViewState,
	agent: AgentId
): readonly AgentId[] => {
	const id = view.tables.agent.get(agent)?.parent ?? agent;
	return [id, ...recent.filter((other) => other !== id)].slice(0, RECENT_KEPT);
};

/** Reads a saved list, or none when it holds anything else. */
export const readRecent = (raw: string | null): readonly AgentId[] => {
	if (raw === null) return [];
	try {
		const saved: unknown = JSON.parse(raw);
		if (Array.isArray(saved)) return saved.filter((id) => typeof id === "string");
	} catch {}
	return [];
};
