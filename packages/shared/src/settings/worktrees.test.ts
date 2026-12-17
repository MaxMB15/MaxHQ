// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { entities, device, link, project, workspace } from "../test/build";
import { applySnapshot } from "../view/replica";

import { sameKit, worktreeDevices, worktreeDraftOf, worktreeKitOf } from "./worktrees";

describe("a project's worktree settings", () => {
	it("go into the form a kind of file on each line, and back without blanks", () => {
		const kit = { copy: [".env", "config/*.local.json"], setup: "pnpm install" };
		const draft = worktreeDraftOf(kit);
		expect(draft).toEqual({ copy: ".env\nconfig/*.local.json", setup: "pnpm install" });
		expect(worktreeKitOf(draft)).toEqual(kit);
		expect(worktreeKitOf({ copy: " .env \n\n", setup: "  " })).toEqual({
			copy: [".env"],
			setup: null,
		});
		expect(worktreeDraftOf({ copy: [], setup: null })).toEqual({ copy: "", setup: "" });
	});

	it("say the same only with the same files in the same order and the same command", () => {
		const kit = { copy: [".env", ".envrc"], setup: null };
		expect(sameKit(kit, { copy: [".env", ".envrc"], setup: null })).toBe(true);
		expect(sameKit(kit, { copy: [".env"], setup: null })).toBe(false);
		expect(sameKit(kit, { ...kit, setup: "make" })).toBe(false);
	});

	it("show for each device with a checkout in a folder that isn't a worktree itself", () => {
		const view = applySnapshot({
			seq: 1,
			entities: entities({
				devices: [
					device({ id: "dev-mac" }),
					device({ id: "dev-box" }),
					device({ id: "dev-pi" }),
				],
				links: [link({ id: "mac", name: "Mac" }), link({ id: "box" }), link({ id: "pi" })],
				projects: [project("p1", "App")],
				workspaces: [
					workspace({ id: "w1", project: "p1" }),
					workspace({ id: "w2", project: "p1" }),
					workspace({ id: "w3", project: "p1", device: "dev-box" }),
					workspace({
						id: "w4",
						project: "p1",
						device: "dev-pi",
						location: { type: "folder", path: "/home/me/.maxhq/worktrees/App/fix" },
					}),
				],
			}),
		});
		expect(worktreeDevices(view, "p1")).toEqual(["dev-box", "dev-mac"]);
		expect(worktreeDevices(view, "p2")).toEqual([]);
	});
});
