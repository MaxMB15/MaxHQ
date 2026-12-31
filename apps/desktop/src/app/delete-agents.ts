// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Deleting agents from the sidebar's menus or an agent's header. It asks
// first, naming what still runs in their terminals, and deletes them one
// after another. Then it unpicks them, opens the next agent in the project
// in place of the one you were looking at, and closes the panes of the
// agents that went. Before that it asks about files of theirs you changed and
// didn't save. One agent's worktree goes along when you tick its box,
// and the sidebar says why one stayed.

import { t } from "@maxhq/shared/i18n";

import { requestTicked } from "@/components/confirm";
import { closeDeleted, keepAsking, mayDelete } from "@/editor/closing";
import { paneParams } from "@/layout/pane-id";
import { panesOf } from "@/layout/panes";
import { noticesOf } from "@/sidebar/notices";
import type { Agent, AgentId } from "@maxhq/shared/bindings";
import { runningCommands } from "@maxhq/shared/terminal/drawer";
import {
	agentAfterDelete,
	deleteAgents,
	deleteQuestion,
	watchGone,
} from "@maxhq/shared/ui/delete-agents";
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
	// A file one of them has open can't be saved once it's gone.
	const going = withSubAgents(before, new Set(agents.map((agent) => agent.id)));
	if (!(await mayDelete(services, new Set(going.map((agent) => agent.id))))) return [];
	// The answer waits for the worktree, and the agent goes before that.
	const stop = yes.ticked
		? watchGone(services.view, agents, (gone) => leaveDeleted(services, before, gone))
		: () => {};
	const { deleted, kept, failures } = await deleteAgents(services.source, agents, yes.ticked);
	stop();
	if (deleted.size > 0) leaveDeleted(services, before, deleted);
	const stayed = agents.map((agent) => agent.id).filter((id) => !deleted.has(id));
	keepAsking(services, new Set(withSubAgents(before, new Set(stayed)).map(({ id }) => id)));
	showKept(noticesOf(services), kept);
	return failures;
};

/** These agents with their sub-agents, which go along. */
const withSubAgents = (view: ViewState, ids: ReadonlySet<AgentId>): Agent[] =>
	all(view, "agent").filter(
		(agent) => ids.has(agent.id) || (agent.parent !== null && ids.has(agent.parent))
	);

/**
 * Leaves agents that are gone, given the view from before: unpicks them,
 * opens the next one in place of the one you were looking at, and closes
 * every pane of theirs, their changes, files and terminals too.
 */
export const leaveDeleted = (
	services: Services,
	before: ViewState,
	deleted: ReadonlySet<AgentId>
): void => {
	const { ui } = services;
	const now = services.view.getState().view;
	ui.getState().unpickDeleted(deleted, (agent) => now.tables.agent.has(agent));
	const gone = withSubAgents(before, deleted);
	const selected = gone.find((agent) => agent.id === ui.getState().selectedAgent);
	if (selected) {
		const next = agentAfterDelete(before, selected.parent ?? selected.id, deleted);
		if (next !== null && now.tables.agent.has(next)) openAgent(services, next);
		else ui.setState({ selectedAgent: null, slideOut: null });
	}
	const ids = new Set(gone.map((agent) => agent.id));
	for (const panel of [...(panesOf(services).api()?.panels ?? [])]) {
		const params = paneParams(panel.id);
		if ("agent" in params && ids.has(params.agent)) panel.api.close();
	}
	closeDeleted(services, ids);
};
