// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whose shell runs a command you start for an agent, or what keeps one from
// running. The same for the git commands of a Changes view and the commands
// a project keeps.

import type { Agent, AgentId, Workspace } from "../bindings";
import type { ViewState } from "../view/replica";
import { linkForDevice } from "../view/select";

import { supportsTerminals } from "./select";

/** The agent whose shell runs it and where that is, or why none can. */
export type Runner =
	| { readonly agent: Agent; readonly workspace: Workspace; readonly blocked?: undefined }
	| {
			/**
			 * `gone` before the agent shows here, `terminal` for one that runs in a
			 * terminal of yours, `container` for one in a container, `away` while
			 * its device isn't connected and `old` when its `maxd` has no
			 * terminals.
			 */
			readonly blocked: "gone" | "terminal" | "container";
	  }
	| { readonly blocked: "away" | "old"; readonly workspace: Workspace };

/** Who runs an agent's commands: itself, or for a sub-agent its lead, whose folder it works in. */
export const runnerOf = (view: ViewState, id: AgentId): Runner => {
	let agent = view.tables.agent.get(id);
	for (let up = agent; up; up = up.parent ? view.tables.agent.get(up.parent) : undefined)
		agent = up;
	const workspace = agent && view.tables.workspace.get(agent.workspace);
	if (!agent || !workspace) return { blocked: "gone" };
	if (agent.control === "observed") return { blocked: "terminal" };
	if (workspace.location.type === "container") return { blocked: "container" };
	if (supportsTerminals(view, workspace.device)) return { agent, workspace };
	const away = linkForDevice(view, workspace.device)?.protocol == null;
	return { blocked: away ? "away" : "old", workspace };
};
