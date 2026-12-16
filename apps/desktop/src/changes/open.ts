// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Opens the Changes pane for the agent you're on, for its shortcut.

import type { Services } from "@/app/services";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";

/**
 * Opens the changes of the agent the active pane is for: the agent itself,
 * one of its files or its terminal. Another kind of pane, such as a note,
 * takes the agent you last picked.
 */
export const openChosenChanges = (services: Services): void => {
	const panes = panesOf(services);
	const active = panes.api()?.activePanel;
	const params = active ? paneParams(active.id) : null;
	const agent = params && "agent" in params ? params.agent : services.ui.getState().selectedAgent;
	if (agent !== null) panes.openChanges(agent);
};
