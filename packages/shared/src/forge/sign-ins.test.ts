// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

import { describe, expect, it } from "vitest";

import type { Entity } from "../bindings";
import { project } from "../test/build";
import { githubUser, gitlabUser } from "../test/pulls";
import { applySnapshot } from "../view/replica";

import {
	canActAsYou,
	devicesSignedInTo,
	gitlabHosts,
	gitlabSignIns,
	projectForge,
	projectRepoRef,
} from "./sign-ins";

const viewOf = (entities: Entity[]) => applySnapshot({ seq: 1, entities });

const MR = { repo: "group/app", number: 4, host: "gitlab.com", forge: "gitlab" } as const;

describe("GitLab sign-ins", () => {
	const view = viewOf([
		gitlabUser("dev-box", "gitlab.com"),
		gitlabUser("dev-mac", "gitlab.com", { read_only: true, method: "glab" }),
		gitlabUser("dev-mac", "code.example.test", {
			url: "https://code.example.test/gitlab",
			method: "device_flow",
			client_id: "abc",
			custom_ca: true,
		}),
		githubUser("dev-mac"),
	]);

	it("lists each device's sign-in to each host", () => {
		const signIns = gitlabSignIns(view);
		expect(signIns.map((signIn) => [signIn.host, signIn.device, signIn.method])).toEqual([
			["code.example.test", "dev-mac", "device_flow"],
			["gitlab.com", "dev-box", "token"],
			["gitlab.com", "dev-mac", "glab"],
		]);
		expect(signIns[0]).toMatchObject({ clientId: "abc", customCa: true, readOnly: false });
		expect(devicesSignedInTo(view, "GitLab.com")).toEqual(["dev-box", "dev-mac"]);
	});

	it("knows each host they name, under its path", () => {
		expect(gitlabHosts(view)).toEqual([
			{ forge: "gitlab", host: "code.example.test", base: "gitlab" },
			{ forge: "gitlab", host: "gitlab.com", base: "" },
		]);
	});

	it("acts as you only through one that doesn't only read", () => {
		expect(canActAsYou(view, MR)).toBe(true);
		expect(canActAsYou(view, { repo: "owner/repo", number: 1 })).toBe(true);
		const reader = viewOf([gitlabUser("dev-mac", "gitlab.com", { read_only: true })]);
		expect(canActAsYou(reader, MR)).toBe(false);
		expect(canActAsYou(reader, { repo: "owner/repo", number: 1 })).toBe(false);
	});

	it("reads a project's forge as its device said, else from its remote", () => {
		const own = { ...project("p", "app"), repo: "git@code.example.test:team/app.git" };
		expect(projectForge(viewOf([]), own)).toBeNull();
		expect(projectForge(view, own)).toBe("gitlab");
		expect(projectRepoRef(view, own)?.path).toBe("team/app");
		expect(projectForge(viewOf([]), { ...own, forge: "gitlab" })).toBe("gitlab");
		const github = { ...project("q", "maxhq"), repo: "https://github.com/owner/repo.git" };
		expect(projectForge(viewOf([]), github)).toBe("github");
	});
});
