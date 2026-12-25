// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The projects a request to the dispatcher can name from the `@` menu, and
// their files. A project goes in by its name, which is how the dispatcher
// knows it. Its files are found and staged through an agent of the project
// on the dispatcher's device, as that agent's own composer would, so a
// container's files work too. A project with no agent there has none to
// find. A path starts with the project's handle: its name as one word.

import type { Agent, AgentId, DeviceId, ProjectId } from "../bindings";

import { repoOf } from "../forge/forges";

import { listedProjects } from "./own-projects";
import { all, type ViewState } from "./replica";
import { dispatcherHomes, hiddenProjects } from "./select";

/** A project the `@` menu names. */
export type ProjectChoice = {
	readonly project: ProjectId;
	/** What a pick types: its name, with its repo when another has the same one. */
	readonly mention: string;
	/** Its name as one word, which starts the path of a file in it. */
	readonly handle: string;
	/** The agent whose folder holds its files, or null when there's none on the device. */
	readonly agent: AgentId | null;
};

/** A name as one word, so it can start a path in the `@` menu. */
const handleOf = (name: string): string => name.trim().replace(/[\s/]+/g, "-");

/** The agent each project's files are looked for through: the one on `device` active last. */
const seers = (view: ViewState, device: DeviceId | null): Map<ProjectId, AgentId> => {
	const homes = dispatcherHomes(view);
	const last = new Map<ProjectId, Agent>();
	for (const agent of all(view, "agent")) {
		const workspace = view.tables.workspace.get(agent.workspace);
		const project = workspace?.project ?? null;
		if (project === null || workspace?.device !== device) continue;
		if (homes.has(agent.workspace) || agent.parent !== null) continue;
		const before = last.get(project);
		if (!before || before.last_activity_at < agent.last_activity_at) last.set(project, agent);
	}
	return new Map([...last].map(([project, agent]) => [project, agent.id]));
};

/** Your projects but the hidden ones, by name, with who sees their files on `device`. */
export const projectChoices = (view: ViewState, device: DeviceId | null): ProjectChoice[] => {
	const hidden = hiddenProjects(view);
	const shown = listedProjects(view).filter((project) => !hidden.has(project.id));
	const agents = seers(view, device);
	const named = new Map<string, number>();
	for (const { name } of shown) named.set(name, (named.get(name) ?? 0) + 1);
	return shown
		.map((project): ProjectChoice => {
			const { id, name } = project;
			const repo = (named.get(name) ?? 0) > 1 ? repoOf(project.repo)?.path : undefined;
			return {
				project: id,
				mention: repo === undefined ? name : `${name} (${repo})`,
				handle: handleOf(name),
				agent: agents.get(id) ?? null,
			};
		})
		.sort((a, b) =>
			a.mention.localeCompare(b.mention, undefined, { numeric: true, sensitivity: "base" })
		);
};

/** The projects whose name holds `wanted`, in lowercase. */
export const projectsNamed = (
	projects: readonly ProjectChoice[],
	wanted: string
): ProjectChoice[] =>
	projects.filter(
		({ mention, handle }) =>
			mention.toLowerCase().includes(wanted) || handle.toLowerCase().includes(wanted)
	);

/**
 * The project `typed` starts with, such as `comet/src/main`, the path in it
 * and the agent that sees it, or null when it names no project with one.
 */
export const projectPath = (
	projects: readonly ProjectChoice[],
	typed: string
): { readonly handle: string; readonly path: string; readonly agent: AgentId } | null => {
	const slash = typed.indexOf("/");
	if (slash < 0) return null;
	const named = typed.slice(0, slash).toLowerCase();
	const found = projects.find(
		({ handle, agent }) => agent !== null && handle.toLowerCase() === named
	);
	return found && found.agent !== null
		? { handle: found.handle, path: typed.slice(slash + 1), agent: found.agent }
		: null;
};
