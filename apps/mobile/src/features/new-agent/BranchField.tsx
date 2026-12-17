// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The branch a new agent in a container works on, as the desktop's field:
// free text, where empty lets maxd name a new branch. Under it sit a few
// branches that match what you typed: the ones the project's agents work
// on, its open PRs' heads and the repo's other branches. It says when
// another agent in the container has the branch, since they'll share its
// folder.

import { useI18n } from "@maxhq/shared/i18n";

import { useMemo } from "react";

import type { ProjectId, WorkspaceId } from "@maxhq/shared/bindings";
import {
	agentsOnBranch,
	branchProblem,
	branchSuggestions,
	folderClash,
	SHARED_BRANCH_NOTE,
} from "@maxhq/shared/new-agent/branch";

import { useView } from "../../services";
import { SuggestField } from "./SuggestField";
import { useForgeBranches } from "./use-forge-branches";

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
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const { pulls, repo } = useForgeBranches(project);
	const suggestions = useMemo(
		() => branchSuggestions(view, project, pulls ?? [], repo),
		[view, project, pulls, repo]
	);
	const name = value.trim();
	const bad =
		name !== "" &&
		(branchProblem(name) !== null || folderClash(view, workspace, name) !== null);
	const shared = name !== "" && !bad && agentsOnBranch(view, workspace, name).length > 0;

	return (
		<SuggestField
			label={t("Branch")}
			value={value}
			onChange={onChange}
			suggestions={suggestions}
			placeholder={t("A new maxhq/ branch")}
			note={shared ? t(SHARED_BRANCH_NOTE) : null}
		/>
	);
};
