// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Deleting agents, from a menu or an agent's header: which of them a
// delete takes, what the confirmation asks, the deletes one after another
// for the agents you selected, and the agent to open in place of the one
// you were looking at. Deleting one agent that runs in a worktree of its
// own can take the worktree along, which `maxd` leaves when something in it
// would be lost.

import { formatList, t } from "../i18n";

import type { Agent, AgentId } from "../bindings";
import { whyNot } from "../data/failure";
import type { DataSource } from "../data/source";
import { plural, sentence } from "../status/format";
import { type Failed, inboxTargets, triedLines } from "../view/inbox-actions";
import { all, type ViewState } from "../view/replica";
import { byRank } from "../view/select";
import type { ViewStore } from "../view/store";

/**
 * The agents of these a delete takes: the leads MaxHQ holds. A sub-agent
 * goes with its lead, and one you started in a terminal stays.
 */
export const deletableAgents = (view: ViewState, ids: Iterable<AgentId>): Agent[] =>
	inboxTargets(view, ids).filter((agent) => agent.control === "held");

/** What the confirmation asks before deleting these agents, and what it means. */
export type DeleteQuestion = {
	readonly title: string;
	readonly detail: string;
	/** The box that takes the agent's worktree along, when it has one. */
	readonly worktree?: { readonly label: string; readonly detail: string };
};

/**
 * The confirmation for deleting these agents, naming the agent when there's
 * one, and the commands still running in their terminals, which stop too.
 * Only one agent's offers its worktree: several could each keep theirs for
 * a reason of its own.
 */
export const deleteQuestion = (
	agents: readonly Agent[],
	running: readonly string[] = []
): DeleteQuestion => {
	const stops =
		running.length > 0
			? ` ${t("Deleting also stops what still runs in a terminal: {{commands}}.", {
					commands: formatList(running),
				})}`
			: "";
	return agents.length === 1
		? {
				title: t('Delete agent "{{agents_0___title}}"?', {
					agents_0___title: agents[0]!.title,
				}),
				detail:
					t(
						"MaxHQ stops it and won't show it again. Its folder and its CLI's transcript stay."
					) + stops,
				...(agents[0]!.worktree
					? {
							worktree: {
								label: t("Delete its worktree too"),
								detail: t(
									"It goes only when everything in it is committed and pushed and nothing else uses it. Its branch stays."
								),
							},
						}
					: {}),
			}
		: {
				title: t("Delete {{plural_agents_length___agent}}?", {
					plural_agents_length___agent: plural(agents.length, "agent"),
				}),
				detail:
					t(
						"MaxHQ stops them and won't show them again. Their folders and their CLIs' transcripts stay."
					) + stops,
			};
};

/** A worktree that stayed when its agent went. */
export type KeptWorktree = {
	/** What happened and why, in words. */
	readonly text: string;
	/** Its folder. */
	readonly path: string;
};

/** How a delete went. */
export type DeleteOutcome = {
	/** The agents it deleted. */
	readonly deleted: ReadonlySet<AgentId>;
	/** The worktrees you asked to delete that stayed. */
	readonly kept: readonly KeptWorktree[];
	/** What went wrong for the rest, one sentence for each reason. */
	readonly failures: readonly string[];
};

/**
 * Deletes the agents one after another, so each device gets one request
 * at a time, and keeps going past a failure. With `worktrees`, each takes
 * its worktree along.
 */
export const deleteAgents = async (
	source: Pick<DataSource, "deleteAgent">,
	agents: readonly Agent[],
	worktrees = false
): Promise<DeleteOutcome> => {
	const deleted = new Set<AgentId>();
	const kept: KeptWorktree[] = [];
	const failed: Failed[] = [];
	for (const agent of agents) {
		let reason: string | null;
		try {
			const result = await (worktrees
				? source.deleteAgent(agent.id, true)
				: source.deleteAgent(agent.id));
			reason = whyNot(result);
			if (result.status === "ok" && result.data.status === "worktree_kept")
				kept.push({
					text: t('Deleted "{{title}}", but its worktree stays. {{reason}}', {
						title: agent.title,
						reason: result.data.reason,
					}),
					path: result.data.path,
				});
		} catch (error) {
			reason = sentence(error instanceof Error ? error.message : String(error));
		}
		if (reason === null) deleted.add(agent.id);
		else failed.push({ agent, reason });
	}
	return { deleted, kept, failures: triedLines("delete", failed) };
};

/**
 * Hands `gone` the agents as the view loses them, which is before a
 * worktree that goes along is done. Returns a call that stops.
 */
export const watchGone = (
	view: ViewStore,
	agents: readonly Agent[],
	gone: (agents: ReadonlySet<AgentId>) => void
): (() => void) => {
	const left = new Set(agents.map((agent) => agent.id));
	return view.subscribe(({ view }) => {
		const lost = [...left].filter((id) => !view.tables.agent.has(id));
		for (const id of lost) left.delete(id);
		if (lost.length > 0) gone(new Set(lost));
	});
};

/**
 * The agent to open in place of a deleted one: the first lead left in its
 * project, in the order the sidebar sorts them. Null when none is left. `view` is from before the delete.
 */
export const agentAfterDelete = (
	view: ViewState,
	agent: AgentId,
	deleted: ReadonlySet<AgentId>
): AgentId | null => {
	const projectOf = (one: Agent) => view.tables.workspace.get(one.workspace)?.project;
	const gone = view.tables.agent.get(agent);
	if (!gone) return null;
	const project = projectOf(gone);
	const left = all(view, "agent").filter(
		(other) =>
			other.parent === null &&
			other.id !== agent &&
			!deleted.has(other.id) &&
			projectOf(other) === project
	);
	return left.sort(byRank)[0]?.id ?? null;
};
