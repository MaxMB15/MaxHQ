// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The form's switch for an agent in a git worktree of its own, which shows
// for a folder in a git checkout. Turned on, it has the worktree's branch
// and what a new one starts from, and says where the worktree goes and
// what comes along. Empty fields leave both to `maxd`, and what it would
// start from shows once an agent in the same folder has read its changes.

import type { ReactNode } from "react";

import { useSteadyView } from "@/app/services";
import { useAgentChanges } from "@/changes/state";
import { Switch } from "@/components/ui/switch";
import { useBranches, usePulls } from "@/pulls/queries";
import type { AgentId, Workspace } from "@maxhq/shared/bindings";
import { useBases } from "@maxhq/shared/changes/shared";
import type { FolderAt } from "@maxhq/shared/folders/checkout";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { Choices } from "@maxhq/shared/new-agent/spec";
import { useWorktreeFields } from "@maxhq/shared/new-agent/use-worktree";
import { changesAgent, worktreeNote, type WorktreeSwitch } from "@maxhq/shared/new-agent/worktree";
import { worktreeKitOn, worktreesFolder } from "@maxhq/shared/workspaces/worktrees";

import { SuggestField } from "./suggest-field";

const NO_BASES: readonly string[] = [];

/** Hands on what an agent in the folder can compare its changes with. */
const WithBases = ({
	agent,
	children,
}: {
	agent: AgentId;
	children: (bases: readonly string[]) => ReactNode;
}) => children(useBases(useAgentChanges(agent)));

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
	const view = useSteadyView();
	const project = workspace?.project ?? null;
	const pulls = usePulls(project ?? undefined, "open");
	const repo = useBranches(project ?? undefined);
	const { known, look } = useWorktreeFields(
		view,
		at,
		workspace,
		{ pulls: pulls.data, repo: repo.data, bases },
		choices,
		onPick
	);
	return (
		<div className="flex flex-col gap-3 min-[560px]:flex-row">
			<SuggestField
				label={translate("Branch")}
				value={choices.branch}
				onChange={(next) => onPick({ branch: next })}
				suggestions={known.branches}
				placeholder={translate("A new maxhq/ branch")}
				bad={look.badBranch}
				note={look.note}
			/>
			<SuggestField
				label={translate("Starts from")}
				value={look.there ? "" : choices.base}
				onChange={(next) => onPick({ base: next })}
				suggestions={known.bases}
				placeholder={look.from}
				bad={look.badBase}
				disabled={look.there}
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
	const view = useSteadyView();
	const on = look.kind === "ready" && choices.worktree === true;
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
