// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { CredentialKind, Entity, Project } from "@maxhq/shared/bindings";
import { agent, device, entities, link, NOW, project, workspace } from "@maxhq/shared/test/build";
import { credential, detail, gitlabUser, pullLink, snapshot } from "@maxhq/shared/test/pulls";
import { applySnapshot } from "@maxhq/shared/view/replica";

import {
	agentDevice,
	agentForge,
	chipActions,
	mergeQuestion,
	pullId,
	pullMark,
	pullProjects,
	pullsEntryTitle,
	pullWords,
} from "./pulls";

const APP: CredentialKind = {
	type: "github_app",
	app_id: 1,
	slug: null,
	key_sha256: "00",
	repos: ["owner/web", "owner/api"],
};

const withRepo = (id: string, name: string, repo: string | null): Project => ({
	...project(id, name),
	repo,
});

const base: Entity[] = [
	...entities({
		devices: [device({ id: "dev-box", name: "devbox" })],
		links: [link({ id: "box", name: "devbox" })],
		projects: [
			withRepo("p-web", "Web", "github.com/owner/web"),
			withRepo("p-api", "API", "git@github.com:owner/api.git"),
			withRepo("p-other", "Other", "github.com/owner/other"),
			withRepo("p-none", "None", null),
			withRepo("p-lab", "Lab", "git@gitlab.com:group/sub/lab.git"),
		],
		workspaces: [
			workspace({ id: "w-web", project: "p-web", device: "dev-box" }),
			workspace({ id: "w-api", project: "p-api", device: "dev-box" }),
			workspace({ id: "w-other", project: "p-other", device: "dev-box" }),
			workspace({ id: "w-lab", project: "p-lab", device: "dev-box" }),
		],
		agents: [agent({ id: "a-lab", workspace: "w-lab" })],
	}),
	credential("dev-box", APP),
];

const view = applySnapshot({ seq: 1, entities: base });

/** The same, with the device signed in to gitlab.com. */
const signedIn = applySnapshot({
	seq: 1,
	entities: [...base, gitlabUser("dev-box", "gitlab.com")],
});

describe("pullProjects", () => {
	it("offers the projects the device's App reaches, by name", () => {
		expect(pullProjects(view, NOW).map((p) => p.id)).toEqual(["p-api", "p-web"]);
	});

	it("offers a GitLab project once its device is signed in to the host", () => {
		expect(pullProjects(signedIn, NOW).map((p) => p.id)).toEqual(["p-api", "p-lab", "p-web"]);
	});
});

describe("pullsEntryTitle", () => {
	it("names the list by the forges of the projects it offers", () => {
		expect(pullsEntryTitle(view, NOW)).toBe("Pull requests");
		expect(pullsEntryTitle(signedIn, NOW)).toBe("Pull and merge requests");
	});
});

describe("agentForge", () => {
	it("is the forge of the agent's project", () => {
		expect(agentForge(view, { workspace: "w-lab", pulls: [] })).toBe("gitlab");
		expect(agentForge(view, { workspace: "w-web", pulls: [] })).toBe("github");
		expect(agentForge(view, { workspace: "gone", pulls: [] })).toBeNull();
	});
});

describe("agentDevice", () => {
	it("is the device of the agent's workspace", () => {
		expect(agentDevice(view, { workspace: "w-web" })).toBe("dev-box");
		expect(agentDevice(view, { workspace: "gone" })).toBeUndefined();
	});
});

describe("pullId", () => {
	it("is the same for two spellings of one repository", () => {
		expect(pullId({ repo: "Owner/Repo", number: 7 })).toBe(
			pullId({ repo: "owner/repo", number: 7 })
		);
		expect(pullId({ repo: "owner/repo", number: 7 })).not.toBe(
			pullId({ repo: "owner/repo", number: 8 })
		);
	});
});

describe("chipActions", () => {
	const held = agent({ id: "a1", control: "held" });
	const failing = { ...pullLink(7), snapshot: snapshot({ checks: "failing" }) };

	it("offers the forge, the messages, Unlink and Link another, in the desktop's order", () => {
		expect(chipActions(held, failing).map((a) => a.kind)).toEqual([
			"open",
			"prompt",
			"prompt",
			"unlink",
			"link",
		]);
	});

	it("offers no messages to an agent MaxHQ only watches", () => {
		expect(chipActions({ control: "observed" }, failing).map((a) => a.kind)).toEqual([
			"open",
			"unlink",
			"link",
		]);
	});
});

describe("mergeQuestion", () => {
	it("names the PR, where it goes and the method, which its button says too", () => {
		const pr = detail(1234, { title: "Fix the header", base: "main" });
		expect(mergeQuestion(pr, "squash")).toEqual({
			title: "Merge pull request #1234?",
			detail: "Squash and merge: Fix the header, into main in owner/repo. You can't undo a merge.",
			action: "Squash and merge",
		});
		expect(mergeQuestion(pr, "merge").action).toBe("Create a merge commit");
	});

	it("names a merge request by its number as GitLab writes it", () => {
		const pr = detail(12, { title: "Fix the header", base: "main" });
		const key = { repo: "group/app", number: 12, host: "gitlab.com", forge: "gitlab" } as const;
		expect(mergeQuestion({ ...pr, summary: { ...pr.summary, key } }, "squash")).toMatchObject({
			title: "Merge MR !12?",
			detail: "Squash and merge: Fix the header, into main in group/app. You can't undo a merge.",
		});
	});
});

describe("pullMark and pullWords", () => {
	it("write the number and the lines in each forge's words", () => {
		expect(pullMark({ number: 12 })).toBe("#12");
		expect(pullMark({ number: 12, forge: "gitlab" })).toBe("!12");
		expect(pullWords("gitlab").one("12")).toBe("Merge request !12");
		expect(pullWords(null).one("12")).toBe("Pull request #12");
		expect(pullWords("gitlab").none("closed")).toBe("No closed merge requests");
		expect(pullWords("github").none("open")).toBe("No open pull requests");
		expect(pullWords("gitlab").reply()).toBe("Reply on GitLab");
	});
});
