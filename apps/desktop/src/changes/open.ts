// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opens the Changes pane for the agent you're on, for its shortcut, and asks
// the pane to open one of its forms, for the list of an agent's actions.

import { createAsks } from "@/agent-view/asks";
import type { Services } from "@/app/services";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";

/** Asks an agent's Changes pane for its commit form, or the one that opens a pull request. */
export const changesAsks = createAsks<"commit" | "pull">();

/**
 * Opens the changes of the agent the active pane is for: the agent itself,
 * one of its files or its terminal. Another kind of pane, such as a note,
 * takes the agent you last picked. Returns whether there was one, for the
 * pane to take your keys.
 */
export const openChosenChanges = (services: Services): boolean => {
	const panes = panesOf(services);
	const active = panes.api()?.activePanel;
	const params = active ? paneParams(active.id) : null;
	const agent = params && "agent" in params ? params.agent : services.ui.getState().selectedAgent;
	if (agent === null) return false;
	panes.openChanges(agent);
	return true;
};
