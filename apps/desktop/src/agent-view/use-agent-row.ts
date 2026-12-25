// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the cards and rows of a listed agent's timeline share, whether they
// show in its own view or, as a prompt does, in the one of its lead.

import { useCallback, useMemo } from "react";

import { useServices, useUi, useView } from "@/app/services";
import { isRemoteDevice } from "@/ports";
import type { RowContext } from "@maxhq/shared/agent-view/context";
import type {
	Agent,
	AgentId,
	AttentionAnswer,
	AttentionId,
	InlineRef,
} from "@maxhq/shared/bindings";
import { agentKind, agentKindName } from "@maxhq/shared/status/agent-kind";
import type { TimelineStore } from "@maxhq/shared/timeline/store";
import { slideLead, spotOf } from "@maxhq/shared/ui/store";

/** The values for a `RowProvider` over `agent`'s rows. */
export const useAgentRow = (agent: Agent, timeline: TimelineStore): RowContext => {
	const { source, ui } = useServices();
	const remote = useView((s) => {
		const device = s.view.tables.workspace.get(agent.workspace)?.device;
		return device ? isRemoteDevice(s.view, device) : false;
	});
	const kind = useView((s) => agentKind(agent, s.view.tables.account));
	const name = useView((s) =>
		agentKindName(agent, s.view.tables.account, s.view.tables.model_server)
	);
	const subAgentsShown = useUi((s) => slideLead(s) === agent.id);
	const shownSubAgent = useUi((s) => spotOf(s, agent.id));

	// Each answer names the agent, so one to a card whose request closed, as
	// Done anyway, still finds its device.
	const answer = useCallback(
		(attention: AttentionId, value: AttentionAnswer, refs?: readonly InlineRef[]) =>
			source.answer(attention, value, refs, agent.id),
		[source, agent.id]
	);
	const toggleSubAgents = useCallback(
		(subAgent: AgentId) => {
			const state = ui.getState();
			if (spotOf(state, agent.id) === subAgent) state.closeSubAgents();
			else state.showSubAgent(agent.id, subAgent);
		},
		[ui, agent.id]
	);
	return useMemo<RowContext>(
		() => ({
			agent: agent.id,
			vendor: agent.vendor,
			kind,
			name,
			timeline,
			readOnly: agent.control === "observed",
			remote,
			answer,
			subAgentsShown,
			shownSubAgent,
			toggleSubAgents,
		}),
		[
			agent.id,
			agent.vendor,
			agent.control,
			kind,
			name,
			timeline,
			remote,
			answer,
			subAgentsShown,
			shownSubAgent,
			toggleSubAgents,
		]
	);
};
