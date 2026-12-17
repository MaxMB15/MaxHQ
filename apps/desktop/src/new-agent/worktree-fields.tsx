// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The form's switch for an agent in a git worktree of its own, which shows
// for a folder in a git checkout. Turned on, it has the worktree's branch
// and what a new one starts from, and says where the worktree goes and
// what comes along. Empty fields leave both to `maxd`, and what it would
// start from shows once an agent in the same folder has read its changes.

import { type ReactNode, useEffect, useMemo } from "react";
import { useStore } from "zustand";

import { useView } from "@/app/services";
import { useAgentChanges } from "@/changes/state";
import { Switch } from "@/components/ui/switch";
import { useBranches, usePulls } from "@/pulls/queries";
import type { AgentId, Workspace } from "@maxhq/shared/bindings";
import type { FolderAt } from "@maxhq/shared/folders/checkout";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import { baseProblem, branchProblem } from "@maxhq/shared/new-agent/branch";
import type { Choices } from "@maxhq/shared/new-agent/spec";
import {
	changesAgent,
	worktreeBranches,
	worktreeNote,
	type WorktreeSwitch,
} from "@maxhq/shared/new-agent/worktree";
import { worktreeKitOn, worktreesFolder } from "@maxhq/shared/workspaces/worktrees";

import { SuggestField } from "./suggest-field";

const NO_BASES: readonly string[] = [];

/** Reads what an agent in the folder can compare its changes with, the likeliest first. */
const WithBases = ({
	agent,
	children,
}: {
	agent: AgentId;
	children: (bases: readonly string[]) => ReactNode;
}) => {
	const reader = useAgentChanges(agent);
	const bases = useStore(reader.store, ({ shown }) =>
		shown?.kind === "files" ? shown.changes.bases : NO_BASES
	);
	useEffect(() => {
		if (reader.store.getState().shown === null) reader.refresh();
	}, [reader]);
	return children(bases);
};

/** The branch and what it starts from, side by side while there's room. */
const Branches = ({
	at,
	workspace,
	choices,
	bases,
	onPick,
}: {
	at: FolderAt;
	workspace: Workspace | undefined;
	choices: Choices;
	bases: readonly string[];
	onPick: (patch: Partial<Choices>) => void;
}) => {
	useI18n();
	const view = useView((s) => s.view);
	const project = workspace?.project ?? null;
	const pulls = usePulls(project ?? undefined, "open");
	const repo = useBranches(project ?? undefined);
	const known = useMemo(
		() => worktreeBranches(view, project, at.device, pulls.data ?? [], repo.data, bases),
		[view, project, at.device, pulls.data, repo.data, bases]
	);
	const branch = choices.branch.trim();
	const base = choices.base.trim();
	const there = branch !== "" && known.there(branch);
	// A branch that's there starts nothing new, and sending a start for one
	// that only the remote has would make another under its name. So does
	// one the checkout never fetched, since maxd doesn't fetch, and the list
	// comes from the forge, which can't tell.
	const drops = there && base !== "";
	useEffect(() => {
		if (drops) onPick({ base: "" });
	}, [drops, onPick]);
	return (
		<div className="flex flex-col gap-3 min-[560px]:flex-row">
			<SuggestField
				label={translate("Branch")}
				value={choices.branch}
				onChange={(next) => onPick({ branch: next })}
				suggestions={known.branches}
				placeholder={translate("A new maxhq/ branch")}
				bad={branch !== "" && branchProblem(branch) !== null}
				note={
					known.taken(branch)
						? translate(
								"Another agent has this branch checked out, and git allows that in one folder at a time."
							)
						: there
							? translate(
									"If this checkout hasn't fetched it yet, a new branch starts under its name."
								)
							: null
				}
			/>
			<SuggestField
				label={translate("Starts from")}
				value={there ? "" : choices.base}
				onChange={(next) => onPick({ base: next })}
				suggestions={known.bases}
				placeholder={
					there
						? translate("That branch, as it is")
						: (bases[0] ?? translate("The branch this checkout left"))
				}
				bad={base !== "" && baseProblem(base) !== null}
				disabled={there}
			/>
		</div>
	);
};

/** The switch, and its fields while it's on. */
export const WorktreeFields = ({
	at,
	workspace,
	look,
	choices,
	onPick,
}: {
	/** The folder the worktree is made from. */
	at: FolderAt;
	/** That folder's workspace, when the app knows it. */
	workspace: Workspace | undefined;
	look: Exclude<WorktreeSwitch, { kind: "none" }>;
	choices: Choices;
	/** Keeps its identity, so a change to the branch reaches it once. */
	onPick: (patch: Partial<Choices>) => void;
}) => {
	useI18n();
	const view = useView((s) => s.view);
	const on = look.kind === "ready" && choices.worktree;
	const agent = workspace ? changesAgent(view, workspace.id) : null;
	const fields = (bases: readonly string[]) => (
		<Branches at={at} workspace={workspace} choices={choices} bases={bases} onPick={onPick} />
	);
	return (
		<div
			role="group"
			aria-label={translate("Worktree")}
			className="flex flex-col gap-3 rounded-[9px] border border-border px-3 py-2.5"
		>
			<div className="flex items-center gap-4">
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-[12.5px] text-foreground">
						{translate("In its own worktree")}
					</span>
					<span className="text-[11.5px] text-muted-foreground">
						{look.kind === "off"
							? look.why
							: translate(
									"The agent gets a folder and a branch of its own, apart from this checkout."
								)}
					</span>
				</div>
				<Switch
					aria-label={translate("In its own worktree")}
					checked={on}
					disabled={look.kind === "off"}
					onCheckedChange={(next) => onPick({ worktree: next })}
				/>
			</div>
			{on ? (
				<>
					{agent ? (
						<WithBases key={agent} agent={agent}>
							{fields}
						</WithBases>
					) : (
						fields(NO_BASES)
					)}
					<p className="text-[11.5px] text-muted-foreground">
						{worktreeNote(
							worktreesFolder(view, at.device),
							worktreeKitOn(view, workspace?.project ?? null, at.device)
						)}
					</p>
				</>
			) : null}
		</div>
	);
};
