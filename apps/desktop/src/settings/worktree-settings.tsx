// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Worktrees card on a device's tab: the folder that holds the git
// worktrees maxd makes for agents, saved with its own button since it's
// typed, and whether settling an agent removes its worktree. Both have a
// default to go back to.

import { useState } from "react";

import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";
import {
	DEFAULT_WORKTREES_FOLDER,
	type DeviceId,
	type WorktreeSettings,
} from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";

import { FIELD, PRIMARY, Row, SECONDARY, Section, StatusNote } from "./controls";
import type { Note } from "./result";
import { deviceCardId } from "./store";

/** The card's headings and labels, for the settings search and the guide. */
export const worktreeTerms = (): string[] => [
	translate("Worktrees"),
	translate("Folder for worktrees"),
	translate("Remove the worktree when an agent settles"),
];

/** The Worktrees card of a device's tab. */
export const WorktreesCard = ({
	device,
	name,
	shown,
	why,
	note,
	onSave,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The device's settings for worktrees, with the defaults filled in. */
	shown: Required<WorktreeSettings>;
	/** Why they can't change now, such as the device being offline. */
	why: string | null;
	note: Note | null;
	onSave: (worktrees: Required<WorktreeSettings>) => void;
}) => {
	useI18n();
	const off = why !== null;
	// What you typed, dropped once the device reports another folder.
	const [typed, setTyped] = useState<{ text: string; from: string } | null>(null);
	const folder = typed && typed.from === shown.folder ? typed.text : shown.folder;
	const changed = folder.trim() !== shown.folder;
	const saveFolder = (next: string) => {
		setTyped(null);
		onSave({ ...shown, folder: next });
	};
	return (
		<Section
			title={translate("Worktrees")}
			id={deviceCardId("worktrees")}
			label={translate("Worktrees on {{name}}", { name })}
			// The folder's suggestions hang out of the card.
			className="overflow-visible"
		>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (!off && changed) saveFolder(folder.trim() || DEFAULT_WORKTREES_FOLDER);
				}}
				className="flex flex-col gap-2 px-4 pt-1.5 pb-3"
			>
				<PathField
					device={device}
					value={folder}
					onChange={(text) => setTyped({ text, from: shown.folder })}
					label={translate("Folder for worktrees")}
					title={translate("Choose the folder for worktrees")}
					placeholder={DEFAULT_WORKTREES_FOLDER}
					keepsHome
					disabled={off}
					className={cn(FIELD, "text-xs")}
				/>
				<p className="selectable text-xs text-muted-foreground">
					{why ??
						translate(
							"Agents you start in their own worktree get a folder in here, under their project and named after their branch. Ones made before stay where they are. Pick a folder outside your repositories."
						)}
				</p>
				<div className="flex items-center justify-end gap-2.5">
					<StatusNote note={note} />
					<button
						type="button"
						className={SECONDARY}
						disabled={off || (shown.folder === DEFAULT_WORKTREES_FOLDER && !changed)}
						onClick={() =>
							shown.folder === DEFAULT_WORKTREES_FOLDER
								? setTyped(null)
								: saveFolder(DEFAULT_WORKTREES_FOLDER)
						}
					>
						{translate("Reset to default")}
					</button>
					<button type="submit" className={PRIMARY} disabled={off || !changed}>
						{translate("Save")}
					</button>
				</div>
			</form>
			<Row
				title={translate("Remove the worktree when an agent settles")}
				sub={translate(
					"Only when everything in it is committed and pushed and nothing else uses it. Its branch stays, and a message to the agent makes the worktree again."
				)}
			>
				<Switch
					aria-label={translate("Remove the worktree when an agent settles")}
					checked={shown.remove_settled}
					disabled={off}
					onCheckedChange={(on) => onSave({ ...shown, remove_settled: on })}
				/>
			</Row>
		</Section>
	);
};
