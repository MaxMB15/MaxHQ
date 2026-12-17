// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The branch an agent in a container works on. It's free text, and empty
// lets `maxd` name a new branch. As you type it suggests the branches the
// project's agents work on, its open PRs' heads and the repo's other
// branches, and it says when another agent in the container has the
// branch, since they'll share its folder. A device that can't list the
// repo's branches leaves the field with what the app already knows.

import { useMemo } from "react";

import { useView } from "@/app/services";
import { useBranches, usePulls } from "@/pulls/queries";
import type { ProjectId, WorkspaceId } from "@maxhq/shared/bindings";
import {
	agentsOnBranch,
	branchProblem,
	branchSuggestions,
	folderClash,
	SHARED_BRANCH_NOTE,
} from "@maxhq/shared/new-agent/branch";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { SuggestField } from "./suggest-field";

/** The branch field, with what it suggests and its note. */
export const BranchField = ({
	project,
	workspace,
	value,
	onChange,
}: {
	project: ProjectId;
	workspace: WorkspaceId;
	value: string;
	onChange: (value: string) => void;
}) => {
	useI18n();
	const view = useView((s) => s.view);
	const pulls = usePulls(project, "open");
	const repo = useBranches(project);
	const suggestions = useMemo(
		() => branchSuggestions(view, project, pulls.data ?? [], repo.data),
		[view, project, pulls.data, repo.data]
	);
	const name = value.trim();
	const bad =
		name !== "" &&
		(branchProblem(name) !== null || folderClash(view, workspace, name) !== null);
	const shared = name !== "" && !bad && agentsOnBranch(view, workspace, name).length > 0;
	return (
		<SuggestField
			label={translate("Branch")}
			value={value}
			onChange={onChange}
			suggestions={suggestions}
			placeholder={translate("A new maxhq/ branch")}
			bad={bad}
			note={shared ? SHARED_BRANCH_NOTE : null}
		/>
	);
};
