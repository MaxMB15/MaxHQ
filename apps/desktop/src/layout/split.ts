// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Splitting by key or from the command palette. The focused group's tab
// moves to a split of its own. A lone tab has nothing to split off, so the
// agent you were on before opens beside it.

import { openAgent } from "@/app/open-agent";
import type { Services } from "@/app/services";
import { loadRecent } from "@/palette/recent";
import { noticesOf } from "@/sidebar/notices";
import type { AgentId } from "@maxhq/shared/bindings";
import { t } from "@maxhq/shared/i18n";
import { showFailure } from "@maxhq/shared/ui/inbox-notice";

import { canSplit, type SplitDirection, splitGroup } from "./commands";
import { paneId } from "./pane-id";
import { panesOf } from "./panes";
import { hasRoom } from "./room";

/** The agent you opened last that has no pane now. */
const lastClosed = (services: Services): AgentId | undefined => {
	const api = panesOf(services).api();
	const { agent } = services.view.getState().view.tables;
	return loadRecent().find(
		(id) => agent.has(id) && !api?.getPanel(paneId({ kind: "agent", agent: id }))
	);
};

/** Whether `splitPane` has anything to split off or put beside, and the room for it. */
export const canSplitPane = (services: Services, direction: SplitDirection): boolean => {
	const api = panesOf(services).api();
	const group = api?.activeGroup;
	if (!api || !group || group.api.location.type === "floating") return false;
	return (
		(canSplit(group) || lastClosed(services) !== undefined) && hasRoom(api, group, direction)
	);
};

/**
 * Splits the focused group and returns whether there was anything to do.
 * With no room for another pane it says so under the sidebar's list.
 */
export const splitPane = (services: Services, direction: SplitDirection): boolean => {
	const api = panesOf(services).api();
	const group = api?.activeGroup;
	if (!api || !group || group.api.location.type === "floating") return false;
	const closed = canSplit(group) ? undefined : lastClosed(services);
	if (!canSplit(group) && closed === undefined) return false;
	if (closed === undefined && splitGroup(api, group, direction)) return true;
	if (closed === undefined || !hasRoom(api, group, direction)) {
		showFailure(noticesOf(services), t("No room for another pane here."));
		return false;
	}
	const side = direction === "right" ? "right" : "bottom";
	openAgent(services, closed, { at: { group: group.id, side } });
	return true;
};
