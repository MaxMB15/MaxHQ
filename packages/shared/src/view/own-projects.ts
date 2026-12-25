// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Which projects are yours. The sidebar and every list that offers a
// project show those, and the other places an agent ran in gather under
// Other places. Each device's `maxd` keeps the ones you started an agent in
// or added there, and a project any device names is yours everywhere. A
// device that keeps no list, as an older `maxd` or one set to list every
// folder, has all of its projects as yours, as does a container MaxHQ made.

import type { Actor, Agent, DeviceId, Project, ProjectId, Timestamp, Workspace } from "../bindings";

import { all, type ViewState } from "./replica";

/** The devices whose `maxd` says which projects are yours. */
const listing = (view: ViewState): ReadonlySet<string> =>
	new Set(all(view, "hidden_projects").flatMap((list) => (list.own ? [list.device] : [])));

/** Whether a device keeps your projects, so one can be added or taken out. */
export const keepsProjects = (view: ViewState): boolean => listing(view).size > 0;

/** The devices that name `project` as yours, which taking it out changes. */
export const namedBy = (view: ViewState, project: ProjectId): DeviceId[] =>
	all(view, "hidden_projects")
		.filter((list) => list.own?.some((one) => one.project === project))
		.map((list) => list.device);

/** The projects that are yours. One no folder is in, as with only notes left, is too. */
export const ownProjects = (view: ViewState): ReadonlySet<ProjectId> => {
	const lists = listing(view);
	const own = new Set<ProjectId>(
		all(view, "hidden_projects").flatMap((list) => list.own?.map((one) => one.project) ?? [])
	);
	const somewhere = new Set<ProjectId>();
	for (const workspace of view.tables.workspace.values()) {
		if (workspace.project === null) continue;
		somewhere.add(workspace.project);
		// One that's still being cloned is yours once it's there.
		if (workspace.clone) continue;
		if (workspace.managed || !lists.has(workspace.device)) own.add(workspace.project);
	}
	for (const project of view.tables.project.keys()) {
		if (!somewhere.has(project)) own.add(project);
	}
	return own;
};

/**
 * The workspaces of your projects. A folder in no project counts where the
 * device keeps no list, as it can't say that it's only a temporary one.
 */
export const ownPlaces = (view: ViewState): Workspace[] => {
	const lists = listing(view);
	const own = ownProjects(view);
	return all(view, "workspace").filter((w) =>
		w.project === null ? !lists.has(w.device) : own.has(w.project)
	);
};

/**
 * The projects a list offers, by name: yours, with `picked` as well, or
 * every one while none is yours yet, so a new install has something to pick.
 */
export const listedProjects = (view: ViewState, picked: ProjectId | null = null): Project[] => {
	const own = ownProjects(view);
	const every = all(view, "project");
	const some = every.some((project) => own.has(project.id));
	const listed = every.filter(({ id }) => !some || own.has(id) || id === picked);
	return listed.sort((a, b) =>
		a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })
	);
};

/**
 * Whether an agent runs in one of the other places: a project that isn't
 * yours, or, for a session you didn't start in MaxHQ, a folder in no
 * project at all, such as a temporary one.
 */
export const elsewhereCheck = (view: ViewState): ((agent: Agent) => boolean) => {
	const lists = listing(view);
	if (lists.size === 0) return () => false;
	const own = ownProjects(view);
	return (agent) => {
		const workspace = view.tables.workspace.get(agent.workspace);
		if (!workspace) return false;
		return workspace.project === null
			? agent.control === "observed" && lists.has(workspace.device)
			: !own.has(workspace.project);
	};
};

/** How long a project an agent added says so, in days. */
export const ADDED_FOR_DAYS = 7;

/**
 * Who added a project for you, while that's news: an agent, a task or an
 * access key, until you keep the project, start an agent in it yourself, or
 * a week passes.
 */
export const addedBy = (view: ViewState, project: ProjectId, now: Timestamp): Actor | null => {
	const rows = all(view, "hidden_projects").flatMap(
		(list) => list.own?.filter((one) => one.project === project) ?? []
	);
	const first = rows[0];
	if (!first || rows.some((row) => !row.by)) return null;
	return now - first.at < ADDED_FOR_DAYS * 24 * 60 * 60 * 1000 ? (first.by ?? null) : null;
};
