// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import { agent, entities, project, workspace } from "../test/build";

import { applySnapshot } from "./replica";
import { projectChoices, projectPath, projectsNamed } from "./project-choices";

const MAC = "dev-mac";

const view = applySnapshot({
	seq: 1,
	entities: entities({
		projects: [
			project("p1", "Comet"),
			{ ...project("p2", "My App"), repo: "https://github.com/octocat/app.git" },
			{ ...project("p3", "My App"), repo: "https://github.com/hubot/app.git" },
		],
		workspaces: [
			workspace({ id: "w1", project: "p1", device: MAC }),
			workspace({ id: "w2", project: "p2", device: "dev-devbox" }),
		],
		agents: [
			agent({ id: "old", workspace: "w1", last_activity_at: 1 }),
			agent({ id: "new", workspace: "w1", last_activity_at: 2 }),
			agent({ id: "sub", workspace: "w1", parent: "new", last_activity_at: 3 }),
			agent({ id: "far", workspace: "w2", last_activity_at: 4 }),
		],
	}),
});
const choices = projectChoices(view, MAC);

describe("the projects a request can name", () => {
	it("go by name, with the repo where two share one", () => {
		expect(choices.map((choice) => choice.mention)).toEqual([
			"Comet",
			"My App (hubot/app)",
			"My App (octocat/app)",
		]);
		expect(projectsNamed(choices, "my-a").map((choice) => choice.project)).toEqual([
			"p3",
			"p2",
		]);
	});

	it("find files through the agent on the device that was active last", () => {
		expect(choices.map((choice) => choice.agent)).toEqual(["new", null, null]);
		expect(projectPath(choices, "comet/src/ma")).toEqual({
			handle: "Comet",
			path: "src/ma",
			agent: "new",
		});
		expect(projectPath(choices, "comet")).toBeNull();
		expect(projectPath(choices, "my-app/src")).toBeNull();
	});
});
