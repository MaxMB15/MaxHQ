// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The New agent form's switch for an agent in a git worktree of its own,
// as the desktop's, which shows for a folder in a git checkout. Turned on,
// it has the worktree's branch and what a new one starts from, and says
// where the worktree goes and what comes along. Empty fields leave both to
// maxd, and what it would start from shows once an agent in the same folder
// has read its changes.

import { useI18n } from "@maxhq/shared/i18n";

import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import type { AgentId, Workspace } from "@maxhq/shared/bindings";
import { useBases } from "@maxhq/shared/changes/shared";
import type { FolderAt } from "@maxhq/shared/folders/checkout";
import type { Choices } from "@maxhq/shared/new-agent/spec";
import { useWorktreeFields } from "@maxhq/shared/new-agent/use-worktree";
import { changesAgent, worktreeNote, type WorktreeSwitch } from "@maxhq/shared/new-agent/worktree";
import { worktreeKitOn, worktreesFolder } from "@maxhq/shared/workspaces/worktrees";

import { useView } from "../../services";
import { Card, CardRow } from "../../ui/Card";
import { useAgentChanges } from "../changes";
import { Hint } from "../tasks/fields";
import { GatedToggle } from "../test-hosts/parts";
import { SuggestField } from "./SuggestField";
import { useForgeBranches } from "./use-forge-branches";

const NO_BASES: readonly string[] = [];

type Pick = (patch: Partial<Choices>) => void;

/** Hands on what an agent in the folder can compare its changes with. */
const WithBases = ({
	agent,
	children,
}: {
	agent: AgentId;
	children: (bases: readonly string[]) => ReactNode;
}) => children(useBases(useAgentChanges(agent)));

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
	onPick: Pick;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const forge = useForgeBranches(workspace?.project ?? null);
	const { known, look } = useWorktreeFields(
		view,
		at,
		workspace,
		{ ...forge, bases },
		choices,
		onPick
	);
	return (
		<>
			<SuggestField
				label={t("Branch")}
				value={choices.branch}
				onChange={(branch) => onPick({ branch })}
				suggestions={known.branches}
				placeholder={t("A new maxhq/ branch")}
				note={look.note}
			/>
			<SuggestField
				label={t("Starts from")}
				value={look.there ? "" : choices.base}
				onChange={(base) => onPick({ base })}
				suggestions={known.bases}
				placeholder={look.from}
				disabled={look.there}
			/>
		</>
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
	onPick: Pick;
}) => {
	const { t } = useI18n();
	const view = useView((s) => s.view);
	const on = look.kind === "ready" && choices.worktree === true;
	const agent = workspace ? changesAgent(view, workspace.id) : null;
	const fields = (bases: readonly string[]) => (
		<Branches at={at} workspace={workspace} choices={choices} bases={bases} onPick={onPick} />
	);
	return (
		<Card label={t("Worktree")}>
			<CardRow
				first
				label={t("In its own worktree")}
				note={
					look.kind === "off"
						? look.why
						: t(
								"The agent gets a folder and a branch of its own, apart from this checkout."
							)
				}
			>
				<GatedToggle
					label={t("In its own worktree")}
					value={on}
					disabled={look.kind === "off"}
					onChange={(worktree) => onPick({ worktree })}
				/>
			</CardRow>
			{on ? (
				<View style={styles.fields}>
					{agent ? (
						<WithBases key={agent} agent={agent}>
							{fields}
						</WithBases>
					) : (
						fields(NO_BASES)
					)}
					<Hint>
						{worktreeNote(
							worktreesFolder(view, at.device),
							worktreeKitOn(view, workspace?.project ?? null, at.device)
						)}
					</Hint>
				</View>
			) : null}
		</Card>
	);
};

const styles = StyleSheet.create({
	fields: { gap: 14, paddingHorizontal: 14, paddingBottom: 14 },
});
