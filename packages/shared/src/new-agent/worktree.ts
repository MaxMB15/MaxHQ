// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agent form's part for an agent in a git worktree of its own:
// whether the switch shows and why it's off, the branches it suggests and
// what they can start from, the line that says where the worktree goes, and
// the question about a repository whose own git settings name programs.

import type {
	AgentId,
	DeviceId,
	ProjectId,
	PullSummary,
	Workspace,
	WorkspaceId,
} from "../bindings";
import type { FolderAt } from "../folders/checkout";
import { trimSeparators } from "../folders/path";
import { formatList, formatNumber, t } from "../i18n";
import { all, type ViewState } from "../view/replica";
import { deviceName } from "../view/select";
import { makesWorktrees, type WorktreeKit } from "../workspaces/worktrees";

import {
	baseProblem,
	branchProblem,
	type BranchSuggestion,
	branchSuggestions,
	type RepoBranches,
} from "./branch";
import { type Choices, inContainer, type Resolved } from "./spec";

/** The folder a new agent would run in, or null for a container or before there is one. */
export const folderOf = (r: Resolved): FolderAt | null => {
	if (r.device === null) return null;
	if (r.place === "folder") {
		const path = trimSeparators(r.path);
		return path === "" ? null : { device: r.device, path };
	}
	return r.workspace && !inContainer(r.workspace)
		? { device: r.device, path: r.workspace.location.path }
		: null;
};

/** The workspace the app knows a folder as, also one you typed. */
export const workspaceAt = (view: ViewState, at: FolderAt | null): Workspace | undefined =>
	at === null
		? undefined
		: all(view, "workspace").find(
				(w) =>
					w.device === at.device &&
					w.location.type === "folder" &&
					w.location.path === at.path
			);

/** Whether a folder's project has a remote, which only a git checkout's has. */
export const hasRemote = (view: ViewState, workspace: Workspace | undefined): boolean =>
	workspace?.project != null && view.tables.project.get(workspace.project)?.repo != null;

/** The switch "In its own worktree": not there, there, or there and off with why. */
export type WorktreeSwitch =
	| { readonly kind: "none" }
	| { readonly kind: "off"; readonly why: string }
	| { readonly kind: "ready" };

/**
 * How the switch shows for an agent in the folder `at`. `inside` says
 * whether that's in a git checkout, null while that isn't known. A switch
 * that's `on` stays until the folder turns out not to be in one, so what
 * you asked for never goes by itself.
 */
export const worktreeSwitch = (
	view: ViewState,
	at: FolderAt | null,
	inside: boolean | null,
	on: boolean
): WorktreeSwitch => {
	if (at === null || !(inside ?? on)) return { kind: "none" };
	if (makesWorktrees(view, at.device)) return { kind: "ready" };
	const name = deviceName(view, at.device);
	return {
		kind: "off",
		why: t("{{name}}'s maxd is too old for this. Update it first.", { name }),
	};
};

/**
 * The agent to ask which branches its checkout can compare with, which say
 * what a new worktree from that folder starts from: the newest lead there.
 */
export const changesAgent = (view: ViewState, workspace: WorkspaceId): AgentId | null =>
	all(view, "agent")
		.filter((agent) => agent.workspace === workspace && agent.parent === null)
		.sort((a, b) => b.started_at - a.started_at || a.id.localeCompare(b.id))[0]?.id ?? null;

/** The branches the project's agents have checked out in the device's folders. */
const checkedOut = (view: ViewState, project: ProjectId, device: DeviceId): Set<string> =>
	new Set(
		all(view, "agent").flatMap((agent) => {
			const w = view.tables.workspace.get(agent.workspace);
			const here = w?.project === project && w.device === device && !inContainer(w);
			return here && agent.parent === null && agent.branch !== null ? [agent.branch] : [];
		})
	);

/** What the form knows about a worktree's branches. */
export type WorktreeBranches = {
	/** The ones to suggest: any that no folder on the device has checked out. */
	readonly branches: readonly BranchSuggestion[];
	/** What a new one can start from, the one `maxd` picks first when it's known. */
	readonly bases: readonly BranchSuggestion[];
	/** Whether the repository has the branch, so nothing new starts. */
	readonly there: (name: string) => boolean;
	/** Whether an agent has the branch checked out, which git allows in one folder. */
	readonly taken: (name: string) => boolean;
};

/**
 * The branches for a worktree of a project's checkout on a device. `pulls`
 * and `repo` are what its forge listed, and `bases` the branches the
 * Changes view of an agent in that folder can compare with, the one `maxd`
 * picks first.
 */
export const worktreeBranches = (
	view: ViewState,
	project: ProjectId | null,
	device: DeviceId,
	pulls: readonly PullSummary[],
	repo: RepoBranches | undefined,
	bases: readonly string[]
): WorktreeBranches => {
	const used = project === null ? new Set<string>() : checkedOut(view, project, device);
	const known = project === null ? [] : branchSuggestions(view, project, pulls, repo);
	const names = new Set([...known.map((one) => one.name), ...(repo?.branches ?? [])]);
	// The forge names its branches without the remote, as a checkout has them.
	const remote = bases.find((base) => base.includes("/"))?.split("/")[0] ?? "origin";
	const starts = new Set([...bases, ...(repo?.branches ?? []).map((one) => `${remote}/${one}`)]);
	return {
		branches: known.filter((one) => !used.has(one.name)),
		bases: [...starts].map((name) => ({ name, pull: null, current: false })),
		there: (name) => names.has(name),
		taken: (name) => used.has(name),
	};
};

/** How the form's Branch and Starts from fields show. */
export type WorktreeFieldsLook = {
	/** Whether the branch is there already, so nothing starts from anything. */
	readonly there: boolean;
	/** Whether git would refuse each as it is, which the form says why. */
	readonly badBranch: boolean;
	readonly badBase: boolean;
	/** The line under the branch, or null. */
	readonly note: string | null;
	/** What an empty Starts from says. */
	readonly from: string;
};

/** How the fields show for what's typed. `bases` are the checkout's own, the likeliest first. */
export const worktreeFieldsLook = (
	known: Pick<WorktreeBranches, "there" | "taken">,
	choices: Pick<Choices, "branch" | "base">,
	bases: readonly string[]
): WorktreeFieldsLook => {
	const branch = choices.branch.trim();
	const base = choices.base.trim();
	const there = branch !== "" && known.there(branch);
	return {
		there,
		badBranch: branch !== "" && branchProblem(branch) !== null,
		badBase: base !== "" && baseProblem(base) !== null,
		note: known.taken(branch)
			? t(
					"Another agent has this branch checked out, and git allows that in one folder at a time."
				)
			: there
				? t("If this checkout hasn't fetched it yet, a new branch starts under its name.")
				: null,
		from: there ? t("That branch, as it is") : (bases[0] ?? t("The branch this checkout left")),
	};
};

/** The most kinds of file the form names before it counts them. */
const NAMED_KINDS = 6;

/**
 * The line that says where the worktree goes, which of the files git
 * ignores come along and which command runs in it first.
 */
export const worktreeNote = (
	folder: string,
	{ copy, setup }: Pick<WorktreeKit, "copy" | "setup">
): string => {
	const goes =
		copy.length === 0
			? t("The worktree goes in {{folder}}. Files git ignores stay behind.", { folder })
			: t(
					"The worktree goes in {{folder}}. Files git ignores stay behind, but for {{files}}.",
					{
						folder,
						files:
							copy.length <= NAMED_KINDS
								? formatList(copy)
								: t("the {{number}} kinds in the project's settings", {
										number: formatNumber(copy.length),
									}),
					}
				);
	return setup === null
		? goes
		: `${goes} ${t("{{command}} runs in it before the agent starts.", { command: setup })}`;
};

/** A question about a repository's own git settings, before git runs what they name. */
export type TrustQuestion = {
	readonly title: string;
	readonly detail: string;
	/** What the list of settings is called. */
	readonly settings: string;
	/** When it asks again. */
	readonly again: string;
	readonly action: string;
};

/** The question before making a worktree runs programs on `device`. */
export const worktreeTrustQuestion = (device: string): TrustQuestion => ({
	title: t("Making the worktree can run programs"),
	detail: t(
		"This repository's own git settings name programs or places that git uses to write its files. They would run on {{device}} as you, outside the agent's sandbox, and an agent can write these settings. Start it only if you know them.",
		{ device }
	),
	settings: t("Git settings"),
	again: t("Asks again when one of these settings changes."),
	action: t("Start anyway"),
});
