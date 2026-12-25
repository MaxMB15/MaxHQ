// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Splitting by key or from the command palette. The focused group's tab
// moves to a split of its own. A lone tab has nothing to split off, so the
// agent you were on before opens beside it.

import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { loadRecent } from "@/palette/recent";
import type { AgentId } from "@maxhq/shared/bindings";

import { canSplit, type SplitDirection, splitGroup } from "./commands";
import { paneId } from "./pane-id";
import { panesOf } from "./panes";

/** The agent you opened last that has no pane now. */
const lastClosed = (services: Services): AgentId | undefined => {
	const api = panesOf(services).api();
	const { agent } = services.view.getState().view.tables;
	return loadRecent().find(
		(id) => agent.has(id) && !api?.getPanel(paneId({ kind: "agent", agent: id }))
	);
};

/** Whether `splitPane` has anything to split off or put beside. */
export const canSplitPane = (services: Services): boolean => {
	const group = panesOf(services).api()?.activeGroup;
	if (!group || group.api.location.type === "floating") return false;
	return canSplit(group) || lastClosed(services) !== undefined;
};

/** Splits the focused group and returns whether there was anything to do. */
export const splitPane = (services: Services, direction: SplitDirection): boolean => {
	const api = panesOf(services).api();
	const group = api?.activeGroup;
	if (!api || !group || !canSplitPane(services)) return false;
	if (splitGroup(api, group, direction)) return true;
	const side = direction === "right" ? "right" : "bottom";
	openAgent(services, lastClosed(services)!, { at: { group: group.id, side } });
	return true;
};
