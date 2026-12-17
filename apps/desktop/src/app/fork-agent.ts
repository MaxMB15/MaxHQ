// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Fork from here", from a reply's button or the command palette. The new
// agent opens to the right of the one it came from, ready to type in. That
// can be a minute after the click, so it looks up where that pane is then.

import { type OpenOptions, panesOf } from "@/layout/panes";
import { paneId } from "@/layout/pane-id";
import { forkAfter } from "@maxhq/shared/agent-view/fork";
import type { AgentId, TurnId } from "@maxhq/shared/bindings";
import { quoteInbox } from "@maxhq/shared/pills/quote-inbox";

import { openAgent } from "./open-agent";
import type { Services } from "./services";

// A floating pane takes no neighbors, and a closed one has none, so the new
// one then splits from the focused pane.
const besideOf = (services: Services, agent: AgentId): OpenOptions => {
	const group = panesOf(services)
		.api()
		?.getPanel(paneId({ kind: "agent", agent }))?.group;
	return group && group.api.location.type !== "floating"
		? { at: { group: group.id, side: "right" } }
		: { split: true };
};

/** Forks an agent after a turn and opens the new one. A refusal shows by the reply. */
export const forkAgent = async (
	services: Services,
	agent: AgentId,
	turn: TurnId
): Promise<void> => {
	const { source, view } = services;
	const made = await forkAfter(source, view.getState().view, agent, turn);
	if (made === null) return;
	openAgent(services, made, besideOf(services, agent));
	quoteInbox.focus(made);
};
