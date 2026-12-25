// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The names you're likely to say to an agent: its project, its branch and
// the files it changed or read last.

import type { Agent, TimelineItem } from "../bindings";
import type { ViewState } from "../view/replica";

/** The most files, the latest first. The words developers say need room too. */
const MOST_FILES = 60;

/** The names around `agent`. `items` are its conversation, oldest first. */
export const namesAround = (
	view: ViewState,
	agent: Pick<Agent, "workspace" | "branch">,
	items: readonly TimelineItem[]
): string[] => {
	const project = view.tables.workspace.get(agent.workspace)?.project;
	const name = project ? view.tables.project.get(project)?.name : undefined;
	const files = new Set<string>();
	for (let at = items.length - 1; at >= 0 && files.size < MOST_FILES; at -= 1) {
		const item = items[at];
		if (item?.kind === "file_change") {
			for (const change of item.changes) files.add(change.path);
		} else if (item?.kind === "file_read") {
			files.add(item.path);
		}
	}
	return [name, agent.branch, ...files].filter((each): each is string => !!each);
};
