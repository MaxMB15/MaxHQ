// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Deleting agents from the sidebar's menus or an agent's header. It asks
// first, naming what still runs in their terminals, and deletes them one
// after another. Then it unpicks them, opens the next agent in the project
// in place of the one you were looking at, and closes the panes of the
// agents that went. One agent's worktree goes along when you tick its box,
// and the sidebar says why one stayed.

import { t } from "@maxhq/shared/i18n";

import { requestTicked } from "@/components/confirm";
import { paneId } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { noticesOf } from "@/sidebar/notices";
import type { Agent, AgentId } from "@maxhq/shared/bindings";
import { runningCommands } from "@maxhq/shared/terminal/drawer";
import { agentAfterDelete, deleteAgents, deleteQuestion } from "@maxhq/shared/ui/delete-agents";
import { showKept } from "@maxhq/shared/ui/inbox-notice";
import { all, type ViewState } from "@maxhq/shared/view/replica";

import { openAgent } from "./open-agent";
import type { Services } from "./services";

/**
 * Asks, then deletes the agents. Resolves with what went wrong, one
 * sentence for each reason, for the caller to show.
 */
export const confirmAndDelete = async (
	services: Services,
	agents: readonly Agent[]
): Promise<readonly string[]> => {
	if (agents.length === 0) return [];
	const running = runningCommands(
		services.view.getState().view,
		new Set(agents.map((agent) => agent.id))
	);
	const { title, detail, worktree } = deleteQuestion(agents, running);
	const yes = await requestTicked(services, {
		title,
		detail,
		action: t("Delete"),
		...(worktree ? { box: worktree } : {}),
	});
	if (!yes) return [];
	const before = services.view.getState().view;
	// The answer waits for the worktree, and the agent goes before that.
	const stop = yes.ticked ? leaveOnceGone(services, before, agents) : () => {};
	const { deleted, kept, failures } = await deleteAgents(services.source, agents, yes.ticked);
	stop();
	if (deleted.size > 0) leave(services, before, deleted);
	showKept(noticesOf(services), kept);
	return failures;
};

/** Leaves each agent's pane as soon as the view loses it. Returns a call that stops. */
const leaveOnceGone = (
	services: Services,
	before: ViewState,
	agents: readonly Agent[]
): (() => void) => {
	const left = new Set(agents.map((agent) => agent.id));
	return services.view.subscribe(({ view }) => {
		const gone = [...left].filter((id) => !view.tables.agent.has(id));
		for (const id of gone) left.delete(id);
		if (gone.length > 0) leave(services, before, new Set(gone));
	});
};

const leave = (services: Services, before: ViewState, deleted: ReadonlySet<AgentId>) => {
	const { ui } = services;
	const now = services.view.getState().view;
	ui.getState().unpickDeleted(deleted, (agent) => now.tables.agent.has(agent));
	// Their sub-agents went with them.
	const gone = all(before, "agent").filter(
		(agent) => deleted.has(agent.id) || (agent.parent !== null && deleted.has(agent.parent))
	);
	const selected = gone.find((agent) => agent.id === ui.getState().selectedAgent);
	if (selected) {
		const next = agentAfterDelete(before, selected.parent ?? selected.id, deleted);
		if (next !== null && now.tables.agent.has(next)) openAgent(services, next);
		else ui.setState({ selectedAgent: null, slideOut: null });
	}
	const api = panesOf(services).api();
	for (const agent of gone)
		api?.getPanel(paneId({ kind: "agent", agent: agent.id }))?.api.close();
};
