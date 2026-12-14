// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The GitHub App a device reads PRs through: whether it reaches a
// project's repository, which decides whether the project gets a Pulls
// entry, and where you accept the App's new permissions when its checks
// read as unknown. A project on a GitLab host gets its entry from a
// sign-in there instead.

import type { CredentialKind, DeviceId, Project, Timestamp } from "../bindings";
import { repoOf, sameRepo } from "../forge/forges";
import { devicesSignedInTo, projectForge, projectRepoRef } from "../forge/sign-ins";
import { all, type ViewState } from "../view/replica";
import { pullsDevice } from "./devices";

/** A GitHub App credential. */
export type GithubApp = Extract<CredentialKind, { type: "github_app" }>;

/** A project's repository as "owner/name", or null when it isn't on GitHub. */
export const projectRepo = (project: Project): string | null => {
	const repo = repoOf(project.repo);
	return repo?.forge === "github" ? repo.path : null;
};

/** The GitHub App a device holds, if it holds one. */
export const githubAppOn = (view: ViewState, device: DeviceId): GithubApp | undefined => {
	for (const credential of all(view, "credential")) {
		if (credential.device === device && credential.kind.type === "github_app") {
			return credential.kind;
		}
	}
	return undefined;
};

/** Whether the device that reads a project's PRs holds an App reaching its repository. */
export const appReaches = (view: ViewState, project: Project, now: Timestamp): boolean => {
	const repo = projectRepo(project);
	const device = pullsDevice(view, project.id, now);
	const app = device ? githubAppOn(view, device) : undefined;
	return repo !== null && app !== undefined && app.repos.some((one) => sameRepo(one, repo));
};

/**
 * Whether the device that reads a project's PRs can read them, which
 * decides whether the project gets a Pulls entry: for a project on a
 * GitLab host, that device is signed in there, and for one on GitHub its
 * App reaches the repository.
 */
export const pullsReach = (view: ViewState, project: Project, now: Timestamp): boolean => {
	if (projectForge(view, project) !== "gitlab") return appReaches(view, project, now);
	const repo = projectRepoRef(view, project);
	const device = pullsDevice(view, project.id, now);
	return (
		repo?.forge === "gitlab" &&
		device !== undefined &&
		devicesSignedInTo(view, repo.host).includes(device)
	);
};

/** Where you accept an App's new permissions, or null when GitHub hasn't said its slug. */
export const appInstallUrl = (app: GithubApp | undefined): string | null =>
	app?.slug ? `https://github.com/apps/${app.slug}/installations/new` : null;
