// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// What the phone's PR screens pick: the projects the Pulls screen offers,
// those whose device reads their pull or merge requests, by name, the
// device an agent's PRs are read on, what a PR chip's menu offers, in the
// desktop's order, what Merge asks first, and each forge's words for the
// screens' titles and lines.

import { formatNumber, t } from "@maxhq/shared/i18n";

import type {
	Agent,
	DeviceId,
	Forge,
	MergeMethod,
	Project,
	PullDetail,
	PullKey,
	PullLink,
	PullListState,
	Timestamp,
} from "@maxhq/shared/bindings";
import { projectForge } from "@maxhq/shared/forge/sign-ins";
import { forgeTerms, termsFor } from "@maxhq/shared/forge/terms";
import { pullsReach } from "@maxhq/shared/pulls/app";
import { type PullPrompt, pullPrompts } from "@maxhq/shared/pulls/chip";
import { MERGE_METHODS } from "@maxhq/shared/pulls/merge";
import { all, type ViewState } from "@maxhq/shared/view/replica";

/** The projects with a Pulls page, as the desktop's project menu offers them, by name. */
export const pullProjects = (view: ViewState, now: Timestamp): Project[] =>
	all(view, "project")
		.filter((project) => pullsReach(view, project, now))
		.sort((a, b) => a.name.localeCompare(b.name));

/**
 * What a list of several projects' changes is called: the one forge's
 * list when they share it, GitHub's when there are none, else both kinds.
 */
export const pullsTitle = (forges: readonly Forge[]): string => {
	const kinds = [...new Set(forges)];
	if (kinds.length > 1) return t("Pull and merge requests");
	return forgeTerms(kinds[0] ?? "github").list;
};

/**
 * What the agent list's menu calls the Pulls screen: "Merge requests" when
 * every project it offers is on a GitLab, "Pull requests" when they're all
 * on GitHub, and both when they're mixed.
 */
export const pullsEntryTitle = (view: ViewState, now: Timestamp): string =>
	pullsTitle(pullProjects(view, now).map((project) => projectForge(view, project) ?? "github"));

/** What a project's own entry is called: its forge's list. */
export const projectPullsTitle = (view: ViewState, project: Project): string =>
	forgeTerms(projectForge(view, project)).list;

/** The device an agent runs on, which reads its PRs. */
export const agentDevice = (
	view: ViewState,
	agent: Pick<Agent, "workspace">
): DeviceId | undefined => view.tables.workspace.get(agent.workspace)?.device;

/**
 * The forge an agent's PRs are on: its project's, else that of a PR linked
 * to it, so linking one by its number says "merge request" on a GitLab.
 */
export const agentForge = (
	view: ViewState,
	agent: Pick<Agent, "workspace" | "pulls">
): Forge | null => {
	const id = view.tables.workspace.get(agent.workspace)?.project;
	const project = id ? view.tables.project.get(id) : undefined;
	return (project ? projectForge(view, project) : null) ?? agent.pulls?.[0]?.key.forge ?? null;
};

/**
 * A PR as one string, for list keys and reads: its host, for any but
 * github.com, its repository and its number. Repositories compare in lower
 * case.
 */
export const pullId = (key: PullKey): string =>
	`${key.host ? `${key.host.toLowerCase()}/` : ""}${key.repo.toLowerCase()}#${key.number}`;

/** One thing a PR chip's menu does. */
export type ChipAction =
	| { readonly kind: "open" }
	| { readonly kind: "prompt"; readonly prompt: PullPrompt }
	| { readonly kind: "unlink" }
	| { readonly kind: "link" };

/**
 * What a PR chip's menu offers: the PR on its forge, the messages about
 * it, unlinking it and linking another. Only an agent MaxHQ holds takes
 * messages.
 */
export const chipActions = (agent: Pick<Agent, "control">, link: PullLink): ChipAction[] => [
	{ kind: "open" },
	...(agent.control === "observed" ? [] : pullPrompts(link)).map((prompt) => ({
		kind: "prompt" as const,
		prompt,
	})),
	{ kind: "unlink" },
	{ kind: "link" },
];

/**
 * What Merge asks first on the phone, which gets more stray taps than a
 * mouse: the PR, where it goes and how, since a merge can't be undone.
 * Its button is the method, as the Merge button is.
 */
export const mergeQuestion = (
	pr: PullDetail,
	method: MergeMethod
): { readonly title: string; readonly detail: string; readonly action: string } => {
	const { key, pull } = pr.summary;
	const action = MERGE_METHODS[method].title;
	const number = formatNumber(key.number, { useGrouping: false });
	return {
		title:
			key.forge === "gitlab"
				? t("Merge MR !{{number}}?", { number })
				: t("Merge pull request #{{number}}?", { number }),
		detail: t("{{method}}: {{title}}, into {{base}} in {{repo}}. You can't undo a merge.", {
			method: action,
			title: pull.title,
			base: pull.base,
			repo: key.repo,
		}),
		action,
	};
};

/** A PR's number as its forge writes it, such as "#12" or "!12". */
export const pullMark = (key: Pick<PullKey, "number" | "forge">): string =>
	termsFor(key).mark(key.number);

/**
 * The words the PR screens use, in the forge's own: "pull request" on
 * GitHub, "merge request" on GitLab. Each is its own sentence, so each
 * language words it whole.
 */
export const pullWords = (forge: Forge | null | undefined) =>
	forge === "gitlab"
		? {
				one: (number: string) => t("Merge request !{{number}}", { number }),
				reading: () => t("Reading the merge request"),
				readFailed: (message: string) =>
					t("Couldn't read the merge request. {{message}}", { message }),
				listReading: () => t("Reading the merge requests"),
				listFailed: (message: string) =>
					t("Couldn't read the merge requests. {{message}}", { message }),
				none: (state: PullListState) =>
					state === "open" ? t("No open merge requests") : t("No closed merge requests"),
				noChecks: () => t("No checks on this merge request"),
				noDiff: () => t("GitLab shows no diff for this file."),
				reply: () => t("Reply on GitLab"),
				more: (number: string) => t("More for merge request {{number}}", { number }),
				link: () => t("Link another MR"),
				unlink: () => t("unlink the MR"),
			}
		: {
				one: (number: string) => t("Pull request #{{number}}", { number }),
				reading: () => t("Reading the pull request"),
				readFailed: (message: string) =>
					t("Couldn't read the pull request. {{message}}", { message }),
				listReading: () => t("Reading the pull requests"),
				listFailed: (message: string) =>
					t("Couldn't read the pull requests. {{message}}", { message }),
				none: (state: PullListState) =>
					state === "open" ? t("No open pull requests") : t("No closed pull requests"),
				noChecks: () => t("No checks on this pull request"),
				noDiff: () => t("GitHub shows no diff for this file."),
				reply: () => t("Reply on GitHub"),
				more: (number: string) => t("More for pull request {{number}}", { number }),
				link: () => t("Link another PR"),
				unlink: () => t("unlink the PR"),
			};
