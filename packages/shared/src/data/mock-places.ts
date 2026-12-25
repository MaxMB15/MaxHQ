// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// A Mac that agents ran all over, for the scenarios that show it: a dozen
// worktrees of one project, test fixtures' scratch folders, a repository
// opened once in a terminal, and a project an agent added. One scenario has
// a `maxd` that keeps your projects, and the other an older one, which
// lists every place as a project.

import type { Agent, Entity, OwnProject, Project, Timestamp, Workspace } from "../bindings";

import { MAC } from "./mock-view";
import type { Scenario } from "./source";

const LISTED = "places";
const UNLISTED = "places_old";

/** The setups that show many places. */
export const PLACE_SCENARIOS: readonly Scenario[] = [
	{ id: LISTED, label: "Worktrees and scratch folders" },
	{ id: UNLISTED, label: "The same, with an older maxd" },
];

const isPlaceScenario = (scenario: string): boolean =>
	PLACE_SCENARIOS.some((s) => s.id === scenario);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// What every ID here starts with, so the next scenario can clear them.
const MARK = "place-";

const project = (name: string): Project => ({
	id: `${MARK}proj-${name}`,
	name,
	repo: null,
	default_vendor: null,
	default_account: null,
	default_workspace: null,
});

const folder = (
	name: string,
	path: string,
	of: string | null,
	main?: Workspace["main"]
): Workspace => ({
	id: `${MARK}ws-${name}`,
	project: of,
	device: MAC,
	location: { type: "folder", path },
	...(main ? { main } : {}),
});

const agent = (
	at: Timestamp,
	name: string,
	title: string,
	workspace: string,
	over: Partial<Agent> = {}
): Agent => ({
	id: `${MARK}agent-${name}`,
	workspace,
	branch: null,
	parent: null,
	vendor: "claude",
	account: null,
	model: null,
	permission: null,
	session: null,
	vendor_session_id: null,
	control: "observed",
	pid: null,
	link: { state: "live" },
	title,
	activity: { state: "idle" },
	context: null,
	started_at: at - HOUR,
	last_activity_at: at,
	...over,
});

const MAIN = "/Users/me/Code/Github/Multi/MaxAIManager";
const TREES = [
	"login-flow",
	"usage-bars",
	"fix-scroll",
	"phone-dialogs",
	"notes-sync",
	"queue-model",
	"spell-check",
	"move-container",
	"release-notes",
	"dark-theme",
	"search-index",
	"keyboard",
	"ios-build",
	"pull-flow",
];
const SCRATCH = ["scratchpad", "probe", "claude", "codex", "repo", "fixture", "box"];

// What the scenario adds. An older `maxd` makes each scratch folder a
// project and says nothing of main folders.
const placesOf = (now: Timestamp, listed: boolean): Entity[] => {
	const orbit = project("orbit");
	const recipes = project("recipes");
	const scratch = SCRATCH.map((name) => ({ name, path: `/private/tmp/run-41/${name}` }));
	const projects = [orbit, recipes, ...(listed ? [] : scratch.map((one) => project(one.name)))];
	const workspaces = [
		...TREES.map((name) =>
			folder(
				name,
				`${MAIN}/.claude/worktrees/${name}`,
				"proj-maxhq",
				listed ? { path: MAIN, worktree: true } : undefined
			)
		),
		folder("orbit", "/Users/me/Code/Github/Multi/orbit", orbit.id),
		folder("recipes", "/Users/me/Downloads/recipes", recipes.id),
		...scratch.map(({ name, path }) =>
			folder(name, path, listed ? null : `${MARK}proj-${name}`)
		),
	];
	const agents = [
		...TREES.slice(0, 3).map((name, i) =>
			agent(now - i * HOUR, name, `Build ${name.replace("-", " ")}`, `${MARK}ws-${name}`)
		),
		agent(now - 3 * MIN, "orbit", "Set up orbit", `${MARK}ws-orbit`, { control: "held" }),
		agent(now - MIN, "recipes", "Sort my recipes", `${MARK}ws-recipes`, {
			activity: { state: "busy" },
		}),
		...SCRATCH.map((name, i) =>
			agent(now - (i + 1) * 20 * MIN, name, `${name}-${i + 3}f`, `${MARK}ws-${name}`)
		),
	];
	return [
		...projects.map((v) => ({ entity: "project" as const, ...v })),
		...workspaces.map((v) => ({ entity: "workspace" as const, ...v })),
		...agents.map((v) => ({ entity: "agent" as const, ...v })),
	];
};

/**
 * `base` in a scenario: with its places and your projects on the lists, or
 * without any once another scenario takes over.
 */
export const withPlaces = (base: readonly Entity[], scenario: string, now: Timestamp): Entity[] => {
	const plain = base
		.filter((e) => !("id" in e && typeof e.id === "string" && e.id.startsWith(MARK)))
		.map((e): Entity => (e.entity === "hidden_projects" ? { ...e, own: null } : e));
	if (!isPlaceScenario(scenario)) return plain;
	const listed = scenario === LISTED;
	const own: OwnProject[] = [
		...plain.flatMap((e) =>
			e.entity === "project" ? [{ project: e.id, at: now - 30 * DAY }] : []
		),
		{
			project: `${MARK}proj-orbit`,
			by: { kind: "agent", agent: `${MARK}agent-login-flow` },
			at: now - 3 * MIN,
		},
	];
	return [
		...plain.map((e) => (listed && e.entity === "hidden_projects" ? { ...e, own } : e)),
		...placesOf(now, listed),
	];
};

/** The setup of the fleet a scenario shows. These leave it as it is. */
export const fleetScenario = (scenario: string): string =>
	isPlaceScenario(scenario) ? "connected" : scenario;
