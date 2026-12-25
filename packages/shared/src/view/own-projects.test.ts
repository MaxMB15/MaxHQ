// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Agent, AgentNotify, AttentionEvent, OwnProject, Workspace } from "../bindings";
import {
	emptyChoices,
	IN_WORKTREE,
	projectOptions,
	resolve,
	runsOnPick,
	runsOnValue,
	workspaceOptions,
	worktreeOptions,
} from "../new-agent/spec";
import {
	account,
	agent,
	attention,
	entities,
	link,
	MIN,
	NOW,
	project,
	workspace,
} from "../test/build";
import { addedLine } from "../ui/hide-project";

import { badgeItems, BADGE_REASONS } from "./badge";
import { ADDED_FOR_DAYS, keepsProjects, listedProjects, ownProjects } from "./own-projects";
import { applySnapshot } from "./replica";
import { inboxSections, needsYou, sidebarGroups, workingIn } from "./select";

const MAC = "dev-mac";
const REPO = "/Users/you/code/comet";
const TREE = `${REPO}/.claude/worktrees/fix`;

const folder = (id: string, path: string, of: string | null, over: Partial<Workspace> = {}) =>
	workspace({
		id,
		project: of,
		device: MAC,
		location: { type: "folder", path },
		...over,
	});

const PLACES = [
	folder("w-tree", TREE, "p-comet", { main: { path: REPO, worktree: true } }),
	folder("w-inner", `${REPO}/apps/web`, "p-comet", { main: { path: REPO, worktree: false } }),
	folder("w-comet", REPO, "p-comet"),
	folder("w-lab", "/Users/you/lab", "p-lab"),
	folder("w-tmp", "/private/tmp/x/scratchpad", null),
];

// A Mac whose maxd says which projects are yours, or keeps no list with null.
const viewOf = (parts: {
	own?: readonly OwnProject[] | null;
	hidden?: string[];
	agents?: Agent[];
	attention?: AttentionEvent[];
	places?: Workspace[];
}) => {
	const own = parts.own === undefined ? [{ project: "p-comet", at: NOW }] : parts.own;
	return applySnapshot({
		seq: 1,
		entities: [
			...entities({
				links: [link({ id: "mac", device: MAC, route: { type: "local" } })],
				accounts: [account({ id: "a", device: MAC })],
				projects: [project("p-comet", "Comet"), project("p-lab", "Lab")],
				workspaces: parts.places ?? PLACES,
				agents: parts.agents ?? [],
				attention: parts.attention ?? [],
			}),
			{
				entity: "hidden_projects" as const,
				device: MAC,
				projects: parts.hidden ?? [],
				...(own ? { own: [...own] } : {}),
			},
		],
	});
};

const keys = (groups: readonly { readonly key: string }[]) => groups.map((g) => g.key);

const AGENTS = [
	agent({ id: "mine", workspace: "w-tree", control: "held" }),
	agent({ id: "lab", workspace: "w-lab", activity: { state: "busy" } }),
	agent({ id: "probe", workspace: "w-tmp" }),
];

describe("your projects", () => {
	it("are the ones a device names, and the rest gather under other places", () => {
		const view = viewOf({ agents: AGENTS });
		expect([...ownProjects(view)]).toEqual(["p-comet"]);
		const { groups, others } = sidebarGroups(view, NOW);
		expect(keys(groups)).toEqual(["p-comet"]);
		expect(keys(others)).toEqual(["p-lab", "elsewhere"]);
		expect(others[1]?.name).toBe("Temporary folders");
		expect(workingIn(others)).toBe(1);
	});

	it("are every project of a device that keeps no list, as before", () => {
		const view = viewOf({ own: null, agents: AGENTS });
		expect(keepsProjects(view)).toBe(false);
		const { groups, others } = sidebarGroups(view, NOW);
		expect(keys(groups)).toEqual(["p-comet", "p-lab", "none"]);
		expect(others).toEqual([]);
	});

	it("leave out one that's only being cloned", () => {
		const clone = { state: { state: "failed" as const, reason: "fatal: no" } };
		const places = [
			folder("w-comet", REPO, "p-comet"),
			folder("w-lab", "/Users/you/lab", "p-lab", { clone }),
		];
		expect([...ownProjects(viewOf({ own: null, places }))]).toEqual(["p-comet"]);
	});

	it("take in a container MaxHQ made", () => {
		const container = workspace({
			id: "w-box",
			project: "p-lab",
			device: MAC,
			location: { type: "container", instance: "mhq-lab", path: "/home/agent/work/lab" },
			managed: {} as Workspace["managed"],
		});
		expect(ownProjects(viewOf({ places: [...PLACES, container] })).has("p-lab")).toBe(true);
	});

	it("keep an agent you started in a temporary folder in the list", () => {
		const view = viewOf({ agents: [agent({ id: "t", workspace: "w-tmp", control: "held" })] });
		const { groups, others } = sidebarGroups(view, NOW);
		expect(keys(groups)).toEqual(["none"]);
		expect(others).toEqual([]);
	});

	it("are every project while none is yours yet, for a list to pick from", () => {
		expect(listedProjects(viewOf({ own: [] })).map((p) => p.name)).toEqual(["Comet", "Lab"]);
		expect(listedProjects(viewOf({})).map((p) => p.name)).toEqual(["Comet"]);
		expect(projectOptions(viewOf({})).map((o) => o.value)).toEqual(["p-comet"]);
	});

	it("leave room for another place you start an agent in", () => {
		const view = viewOf({});
		expect(resolve(view, emptyChoices("p-lab")).project).toBe("p-lab");
		expect(projectOptions(view, "p-lab").map((o) => o.value)).toEqual(["p-comet", "p-lab"]);
	});
});

describe("other places", () => {
	const asks = agent({
		id: "asks",
		workspace: "w-lab",
		activity: { state: "needs_input", attention: "q" },
	});
	const question = attention({ id: "q", agent: "asks" });

	it("never hide an agent that needs you, ignored or not", () => {
		const shown = viewOf({ agents: [asks], attention: [question] });
		expect(needsYou(shown, NOW).map((item) => item.agent.id)).toEqual(["asks"]);
		expect(badgeItems(shown, NOW, BADGE_REASONS).map((i) => i.agent.id)).toEqual(["asks"]);
		const ignored = viewOf({ agents: [asks], attention: [question], hidden: ["p-lab"] });
		expect(needsYou(ignored, NOW).map((item) => item.agent.id)).toEqual(["asks"]);
	});

	it("stay out once ignored, even while an agent there works", () => {
		const view = viewOf({ agents: AGENTS, hidden: ["p-lab"] });
		const { groups, others } = sidebarGroups(view, NOW);
		expect(keys(groups)).toEqual(["p-comet"]);
		expect(keys(others)).toEqual(["elsewhere"]);
	});

	it("add nothing to the badge for a turn that only finished, unless you want them to", () => {
		const done = { activity: { state: "done_unread" } } as const;
		// As their device settles it: every notification, unless it says less.
		const counted = (notify?: AgentNotify) =>
			badgeItems(
				viewOf({
					agents: [
						agent({ id: "here", workspace: "w-comet", ...done }),
						agent({ id: "there", workspace: "w-lab", notify, ...done }),
					],
				}),
				NOW,
				BADGE_REASONS
			).map((item) => item.agent.id);
		expect(counted({ level: "needs_you", by: "elsewhere" })).toEqual(["here"]);
		expect(counted()).toEqual(["here", "there"]);
	});

	it("keep their busy agents off the Working shelf", () => {
		const view = viewOf({ agents: AGENTS });
		const shelf = { workingShelf: true };
		expect(inboxSections(view, NOW, shelf).working).toEqual([]);
		expect(keys(sidebarGroups(view, NOW, shelf).others)).toContain("p-lab");
	});
});

describe("a project an agent added", () => {
	const by = { kind: "agent", agent: "builder" } as const;
	const agents = [agent({ id: "builder", title: "Release checklist", workspace: "w-comet" })];
	const added = (own: OwnProject[], now = NOW) =>
		addedLine(viewOf({ own, agents }), "p-comet", now);

	it("says who, until a week passes or you keep it", () => {
		expect(added([{ project: "p-comet", by, at: NOW }])).toBe("Added by Release checklist");
		const later = NOW + ADDED_FOR_DAYS * 24 * 60 * MIN;
		expect(added([{ project: "p-comet", by, at: NOW }], later)).toBeNull();
		expect(added([{ project: "p-comet", at: NOW }])).toBeNull();
	});
});

describe("Runs on", () => {
	it("lists the main folder, with the worktrees behind one entry", () => {
		const view = viewOf({});
		expect(workspaceOptions(view, "p-comet").map((o) => o.value)).toEqual([
			"w-comet",
			IN_WORKTREE,
		]);
		expect(workspaceOptions(view, "p-lab").map((o) => o.value)).toEqual(["w-lab"]);
		// The main folder is the default, whatever order the folders came in.
		expect(resolve(view, emptyChoices("p-comet")).workspace?.id).toBe("w-comet");
	});

	it("opens on the worktree an agent last ran in", () => {
		const view = viewOf({
			agents: [
				agent({ id: "old", workspace: "w-inner", last_activity_at: NOW - 60 * MIN }),
				agent({ id: "new", workspace: "w-tree", last_activity_at: NOW }),
			],
		});
		expect(worktreeOptions(view, "p-comet").map((o) => o.label)).toEqual(["fix", "web"]);
		const picked = runsOnPick(view, "p-comet", IN_WORKTREE);
		expect(picked).toBe("w-tree");
		const r = resolve(view, { ...emptyChoices("p-comet"), workspace: picked });
		expect(runsOnValue(view, r.workspace)).toBe(IN_WORKTREE);
		expect(runsOnPick(view, "p-comet", "w-comet")).toBe("w-comet");
	});
});
