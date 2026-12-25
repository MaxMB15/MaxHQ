// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { DEFAULT_COPIED, type Entity, WORKTREES_SINCE } from "../bindings";
import { agent, device, entities, link, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import {
	isAgentWorktree,
	mainFolders,
	mainFoldersFirst,
	makesWorktrees,
	worktreeKitOn,
	worktreesFolder,
} from "./worktrees";

const settings = (id: string, folder: string): Entity => ({
	entity: "device_settings",
	device: id,
	default_permission: "ask",
	workspace_network: null,
	workspace_pool: null,
	worktrees: { folder, remove_settled: false },
});

const folder = (id: string, path: string, on = "dev-mac") =>
	workspace({ id, device: on, location: { type: "folder", path } });

const plain = folder("plain", "/Users/me/code/app");
const named = folder("named", "/Volumes/odd/place");
const left = folder("left", "/Users/me/.maxhq/worktrees/app/fix");
const onPc = folder("pc", "D:\\trees\\app\\fix", "dev-pc");
const near = folder("near", "D:\\trees-old\\app", "dev-pc");

const view = applySnapshot({
	seq: 1,
	entities: [
		...entities({
			devices: [device({ id: "dev-mac" }), device({ id: "dev-pc" })],
			links: [
				link({ id: "mac", protocol: WORKTREES_SINCE }),
				link({ id: "pc", protocol: WORKTREES_SINCE - 1 }),
			],
			workspaces: [plain, named, left, onPc, near],
			agents: [
				agent({
					id: "a1",
					workspace: "named",
					worktree: {
						path: "/Volumes/odd/place",
						repo: "/Users/me/code/app",
						setup: null,
					},
				}),
			],
		}),
		settings("dev-pc", "D:\\trees\\"),
		{
			entity: "project_settings",
			project: "p1",
			device: "dev-mac",
			resume_on_restart: true,
			ignored_ports: [],
			git_author: null,
			worktrees: { copy: [], setup: "pnpm install" },
		},
	],
});

describe("worktrees", () => {
	it("are made by a maxd that knows them", () => {
		expect(makesWorktrees(view, "dev-mac")).toBe(true);
		expect(makesWorktrees(view, "dev-pc")).toBe(false);
		expect(makesWorktrees(view, "dev-gone")).toBe(false);
	});

	it("go where the device says, with the default until it does", () => {
		expect(worktreesFolder(view, "dev-mac")).toBe("~/.maxhq/worktrees");
		expect(worktreesFolder(view, "dev-pc")).toBe("D:\\trees\\");
	});

	it("get what the project says, with the default until it does", () => {
		expect(worktreeKitOn(view, "p1", "dev-mac")).toEqual({
			copy: [],
			setup: "pnpm install",
			move_along: false,
		});
		expect(worktreeKitOn(view, "p1", "dev-pc")).toEqual({
			copy: [...DEFAULT_COPIED],
			setup: null,
			move_along: false,
		});
		expect(worktreeKitOn(view, null, "dev-mac").setup).toBeNull();
	});

	it("are known by their agent, or by where they are once it's gone", () => {
		const trees = [plain, named, left, onPc, near].filter((one) => isAgentWorktree(view, one));
		expect(trees.map((one) => one.id)).toEqual(["named", "left", "pc"]);
		const sorted = mainFoldersFirst(view, [named, plain, left, near]);
		expect(sorted.map((one) => one.id)).toEqual(["plain", "near", "named", "left"]);
	});

	it("and inner folders come after the main folder that maxd names", () => {
		const part = (id: string, worktree: boolean) => ({
			...folder(id, `/Users/me/code/app/${id}`),
			project: "p1",
			main: { path: "/Users/me/code/app", worktree },
		});
		const main = { ...plain, project: "p1" };
		const all = [part("tree", true), part("inner", false), main];
		expect(mainFoldersFirst(view, all)[0]).toBe(main);
		expect(mainFolders(view, all)).toEqual([main]);
		// With no main folder shown, what there is stands in for it.
		expect(mainFolders(view, all.slice(0, 1))).toHaveLength(1);
	});
});
