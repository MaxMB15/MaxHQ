// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it, vi } from "vitest";

import type { Services } from "@/app/services";
import type { DataSource } from "@maxhq/shared/data/source";
import { agent, entities, project, workspace } from "@maxhq/shared/test/build";
import { gitlabUser } from "@maxhq/shared/test/pulls";
import { applySnapshot, type ViewState } from "@maxhq/shared/view/replica";

import { agentGitFinder } from "./git-pills";

/** An agent in a project on `repo`, with the view `extra` adds to. */
const servicesFor = (repo: string, extra: ReturnType<typeof gitlabUser>[] = []) => {
	const view: ViewState = applySnapshot({
		seq: 1,
		entities: [
			...entities({
				projects: [{ ...project("p", "P"), repo }],
				workspaces: [workspace({ id: "w", project: "p" })],
				agents: [agent({ id: "a1", workspace: "w" })],
			}),
			...extra,
		],
	});
	const findGitItems = vi.fn<DataSource["findGitItems"]>(async () => ({
		repo: null,
		items: [],
		unavailable: null,
	}));
	const services = {
		source: { findGitItems } as unknown as DataSource,
		view: { getState: () => ({ view }) } as unknown as Services["view"],
	};
	return { services, findGitItems };
};

describe("agentGitFinder", () => {
	it("looks a project path typed in a GitLab project up on its host", async () => {
		const { services, findGitItems } = servicesFor("git@gitlab.com:group/sub/app.git");
		await agentGitFinder(services, "a1")({ repo: "group/other", number: 12 });
		expect(findGitItems).toHaveBeenCalledWith("a1", "12", "group/other", "gitlab.com");
	});

	it("knows a GitLab of your own once a device is signed in to it", async () => {
		const { services, findGitItems } = servicesFor("https://code.example.test/group/app", [
			gitlabUser("dev-mac", "code.example.test"),
		]);
		await agentGitFinder(services, "a1")({ repo: "group/sub/app", number: 3 });
		expect(findGitItems).toHaveBeenCalledWith("a1", "3", "group/sub/app", "code.example.test");
	});

	it("keeps a GitHub project's owner/repo on GitHub and asks nothing for a deeper path", async () => {
		const { services, findGitItems } = servicesFor("https://github.com/owner/repo");
		await agentGitFinder(services, "a1")({ repo: "owner/other", number: 4 });
		expect(findGitItems).toHaveBeenCalledWith("a1", "4", "owner/other");
		expect(await agentGitFinder(services, "a1")({ repo: "a/b/c", number: 4 })).toBeNull();
		expect(findGitItems).toHaveBeenCalledTimes(1);
	});
});
