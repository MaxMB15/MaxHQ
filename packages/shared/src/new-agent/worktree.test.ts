// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { WORKTREES_SINCE } from "../bindings";
import { account, agent, device, entities, link, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { type Choices, emptyChoices, resolve } from "./spec";
import {
	changesAgent,
	folderOf,
	hasRemote,
	workspaceAt,
	worktreeBranches,
	worktreeFieldsLook,
	worktreeNote,
	worktreeSwitch,
} from "./worktree";

const view = applySnapshot({
	seq: 1,
	entities: entities({
		devices: [device({ id: "dev-mac" }), device({ id: "dev-old" })],
		links: [
			link({ id: "mac", protocol: WORKTREES_SINCE }),
			link({ id: "old", name: "oldbox", protocol: WORKTREES_SINCE - 1 }),
		],
		accounts: [account({ id: "a-claude" })],
		projects: [
			{ ...project("p1", "App"), repo: "github.com/example/app" },
			project("p2", "Notes"),
		],
		workspaces: [
			workspace({ id: "w-app", project: "p1" }),
			workspace({ id: "w-tree", project: "p1" }),
			workspace({ id: "w-notes", project: "p2" }),
			workspace({
				id: "w-box",
				project: "p1",
				location: { type: "container", instance: "app", path: "/work/app" },
			}),
		],
		agents: [
			agent({ id: "a1", workspace: "w-app", branch: "main" }),
			agent({ id: "a2", workspace: "w-tree", branch: "fix-login" }),
			agent({ id: "a3", workspace: "w-box", branch: "in-a-box" }),
		],
	}),
});

const resolved = (over: Partial<Choices>) => resolve(view, { ...emptyChoices("p1"), ...over });
const APP = { device: "dev-mac", path: "/work/w-app" };

describe("the folder a worktree is made from", () => {
	it("is the project's checkout or the one you typed, and none in a container", () => {
		expect(folderOf(resolved({ workspace: "w-app" }))).toEqual(APP);
		expect(folderOf(resolved({ workspace: "w-box" }))).toBeNull();
		const typed = { place: "folder", device: "dev-mac" } as const;
		expect(folderOf(resolved({ ...typed, path: "/work/w-app/" }))).toEqual(APP);
		expect(folderOf(resolved({ ...typed, path: " " }))).toBeNull();
	});

	it("has its newest lead to ask about its branches", () => {
		expect(changesAgent(view, "w-app")).toBe("a1");
		expect(changesAgent(view, "w-notes")).toBeNull();
	});

	it("is known as a checkout when its project has a remote", () => {
		expect(hasRemote(view, workspaceAt(view, APP))).toBe(true);
		const notes = workspaceAt(view, { device: "dev-mac", path: "/work/w-notes" });
		expect(notes?.id).toBe("w-notes");
		expect(hasRemote(view, notes)).toBe(false);
		expect(workspaceAt(view, { device: "dev-mac", path: "/elsewhere" })).toBeUndefined();
	});
});

describe("the switch", () => {
	it("shows for a git checkout, and off with why on a maxd too old", () => {
		expect(worktreeSwitch(view, APP, true, false)).toEqual({ kind: "ready" });
		expect(worktreeSwitch(view, APP, false, false)).toEqual({ kind: "none" });
		expect(worktreeSwitch(view, null, true, true)).toEqual({ kind: "none" });
		expect(worktreeSwitch(view, { device: "dev-old", path: "/x" }, true, false)).toEqual({
			kind: "off",
			why: "oldbox's maxd is too old for this. Update it first.",
		});
	});

	it("waits for the answer, unless it's on already", () => {
		expect(worktreeSwitch(view, APP, null, false)).toEqual({ kind: "none" });
		expect(worktreeSwitch(view, APP, null, true)).toEqual({ kind: "ready" });
	});
});

describe("the branches", () => {
	const repo = { branches: ["main", "dev", "fix-login", "old-work"], default_branch: "main" };
	const known = worktreeBranches(view, "p1", "dev-mac", [], repo, ["origin/main", "origin/dev"]);
	const names = (list: readonly { name: string }[]) => list.map((one) => one.name);

	it("leave out any that a folder on the device has checked out", () => {
		expect(names(known.branches)).toEqual(["in-a-box", "dev", "old-work"]);
		expect(known.taken("fix-login")).toBe(true);
		expect(known.taken("in-a-box")).toBe(false);
	});

	it("say which the repository has, where nothing new starts", () => {
		expect(known.there("old-work")).toBe(true);
		expect(known.there("main")).toBe(true);
		expect(known.there("brand-new")).toBe(false);
	});

	it("can start from what the checkout compares with first, then the rest as its remote has them", () => {
		expect(names(known.bases)).toEqual([
			"origin/main",
			"origin/dev",
			"origin/fix-login",
			"origin/old-work",
		]);
		const fork = worktreeBranches(view, "p1", "dev-mac", [], repo, ["upstream/main"]);
		expect(names(fork.bases)).toContain("upstream/old-work");
	});

	it("are none for a folder no project has", () => {
		const none = worktreeBranches(view, null, "dev-mac", [], undefined, []);
		expect(none.branches).toEqual([]);
		expect(none.bases).toEqual([]);
		expect(none.taken("main")).toBe(false);
	});
});

describe("the line about it", () => {
	it("names the folder, what comes along and what runs first", () => {
		expect(worktreeNote("~/trees", { copy: [".env", ".envrc"], setup: null })).toBe(
			"The worktree goes in ~/trees. Files git ignores stay behind, but for .env and .envrc."
		);
		expect(worktreeNote("~/trees", { copy: [], setup: "pnpm install" })).toBe(
			"The worktree goes in ~/trees. Files git ignores stay behind. pnpm install runs in it before the agent starts."
		);
	});

	it("counts the kinds of file once there are many", () => {
		const copy = Array.from({ length: 9 }, (_, i) => `*.${i}`);
		expect(worktreeNote("~/trees", { copy, setup: null })).toContain(
			"but for the 9 kinds in the project's settings."
		);
	});
});

describe("the branch fields", () => {
	const known = {
		there: (name: string) => name === "dev" || name === "fix-login",
		taken: (name: string) => name === "fix-login",
	};
	const look = (branch: string, base = "", bases: string[] = ["origin/main"]) =>
		worktreeFieldsLook(known, { branch, base }, bases);

	it("say what a new branch starts from until you pick something", () => {
		expect(look("")).toEqual({
			there: false,
			badBranch: false,
			badBase: false,
			note: null,
			from: "origin/main",
		});
		expect(look("fix/cache", "", []).from).toBe("The branch this checkout left");
	});

	it("have nothing to start from for a branch that's there", () => {
		expect(look(" dev ")).toMatchObject({
			there: true,
			note: "If this checkout hasn't fetched it yet, a new branch starts under its name.",
			from: "That branch, as it is",
		});
	});

	it("say when another agent has the branch checked out", () => {
		expect(look("fix-login").note).toBe(
			"Another agent has this branch checked out, and git allows that in one folder at a time."
		);
	});

	it("mark what git would refuse", () => {
		expect(look("a b", "x y")).toMatchObject({ badBranch: true, badBase: true });
		expect(look("a", "main~2")).toMatchObject({ badBranch: false, badBase: false });
	});
});
