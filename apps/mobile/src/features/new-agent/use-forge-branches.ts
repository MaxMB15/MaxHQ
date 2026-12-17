// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What a project's forge knows of its branches, for the branch fields: its
// open PRs and the repo's branches. A device that can't list either leaves
// the suggestions to what the phone already knows.

import type { ProjectId } from "@maxhq/shared/bindings";
import { readOf } from "@maxhq/shared/pulls/read";

import { useServices } from "../../services";
import { useRead } from "../pulls/read";

/** The project's open PRs and its repo's branches, each undefined until it comes. */
export const useForgeBranches = (project: ProjectId | null) => {
	const { source } = useServices();
	const pulls = useRead(project && `${project}\nopen`, async () =>
		project === null
			? undefined
			: readOf(await source.listPulls(project, "open"), "pulls").pulls
	);
	const repo = useRead(project, async () =>
		project === null ? undefined : readOf(await source.listBranches(project), "branches")
	);
	return { pulls: pulls.data, repo: repo.data };
};
