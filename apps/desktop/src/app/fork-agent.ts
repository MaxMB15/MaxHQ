// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// "Fork from here", from a reply's button or the command palette, and
// "Open what was here before", from the line where you took an agent back.
// The new agent opens to the right of the one it came from, ready to type
// in. That can be a minute after the click, so it looks up where that pane
// is then.

import { type OpenOptions, panesOf } from "@/layout/panes";
import { paneId } from "@/layout/pane-id";
import { forkAfter } from "@maxhq/shared/agent-view/fork";
import { openRewound } from "@maxhq/shared/agent-view/rewind";
import type { AgentId, ItemId, TurnId } from "@maxhq/shared/bindings";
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

const openBeside = (services: Services, from: AgentId, made: AgentId) => {
	openAgent(services, made, besideOf(services, from));
	quoteInbox.focus(made);
};

/** Forks an agent after a turn and opens the new one. A refusal shows by the reply. */
export const forkAgent = async (
	services: Services,
	agent: AgentId,
	turn: TurnId
): Promise<void> => {
	const { source, view } = services;
	const made = await forkAfter(source, view.getState().view, agent, turn);
	if (made !== null) openBeside(services, agent, made);
};

/**
 * Opens what an agent left at the line `marker` when you took it back, as
 * a new agent. A refusal shows by the line.
 */
export const openLeft = async (
	services: Services,
	agent: AgentId,
	marker: ItemId
): Promise<void> => {
	const { source, view } = services;
	const made = await openRewound(source, view.getState().view, agent, marker);
	if (made !== null) openBeside(services, agent, made);
};
