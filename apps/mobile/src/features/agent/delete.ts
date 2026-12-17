// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Deleting agents from the agent list or an agent's More: the card that
// asks first, with a box for the worktree of one agent that has its own,
// then the deletes. An agent whose worktree goes along is gone before maxd
// is done with the worktree, so its screen hears of that apart from how it
// all went.

import { t } from "@maxhq/shared/i18n";

import type { Agent } from "@maxhq/shared/bindings";
import {
	deleteAgents,
	type DeleteOutcome,
	deleteQuestion,
	watchGone,
} from "@maxhq/shared/ui/delete-agents";

import type { Services } from "../../services";
import { confirm } from "../../ui/choose";

/**
 * Asks, then deletes the agents and hands `done` how it went. `gone` runs
 * once, as soon as none of them is left.
 */
export const confirmDelete = (
	{ source, view }: Pick<Services, "source" | "view">,
	agents: readonly Agent[],
	done: (outcome: DeleteOutcome) => void,
	gone: () => void = () => {}
): void => {
	const { title, detail, worktree } = deleteQuestion(agents);
	const remove = async (worktrees: boolean) => {
		const left = new Set(agents.map((agent) => agent.id));
		const leave = (ids: Iterable<Agent["id"]>) => {
			if (left.size === 0) return;
			for (const id of ids) left.delete(id);
			if (left.size === 0) gone();
		};
		const stop = watchGone(view, agents, leave);
		const outcome = await deleteAgents(source, agents, worktrees);
		stop();
		leave(outcome.deleted);
		done(outcome);
	};
	confirm(
		{ title, detail, icon: "delete", box: worktree },
		t("Delete"),
		(ticked) => void remove(ticked)
	);
};
