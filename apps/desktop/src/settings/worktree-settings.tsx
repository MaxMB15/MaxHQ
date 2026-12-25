// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Worktrees card on a device's tab: the folder that holds the git
// worktrees maxd makes for agents, saved with its own button since it's
// typed, whether what a worktree starts from is fetched first, and whether
// settling an agent removes its worktree. Each has a default to go back to.

import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { PathField } from "@/paths/path-field";

import {
	DEFAULT_WORKTREES_FOLDER,
	type DeviceId,
	type WorktreeSettings,
} from "@maxhq/shared/bindings";
import { t as translate, useI18n } from "@maxhq/shared/i18n";
import type { SettingBlock } from "@maxhq/shared/settings/device-settings";
import type { PartSave } from "@maxhq/shared/settings/use-device-save";
import { FETCH_WORDS } from "@maxhq/shared/settings/fetch-worktrees";
import { useWorktreesFolder } from "@maxhq/shared/settings/use-worktrees";

import { FIELD, PRIMARY, Row, SECONDARY, Section, StatusNote } from "./controls";
import { deviceCardId } from "./store";

/** The card's headings and labels, for the settings search and the guide. */
export const worktreeTerms = (): [string, ...string[]] => [
	translate("Worktrees"),
	translate("Folder for worktrees"),
	FETCH_WORDS.label,
	translate("Remove the worktree when an agent settles"),
];

/** The Worktrees card of a device's tab. */
export const WorktreesCard = ({
	device,
	name,
	shown,
	why,
	saver,
	fetches,
}: {
	device: DeviceId;
	/** The device's name, as the sidebar shows it. */
	name: string;
	/** The device's settings for worktrees, with the defaults filled in. */
	shown: Required<WorktreeSettings>;
	/** Whether they can't change now, and why. */
	why: SettingBlock;
	saver: PartSave<"worktrees">;
	/** Whether what they start from is fetched first, a setting of its own. */
	fetches: {
		readonly on: boolean;
		/** Whether it can't change now, and why, as for a maxd from before it. */
		readonly why: SettingBlock;
		readonly saver: PartSave<"fetch_worktrees">;
	};
}) => {
	useI18n();
	const off = why.off;
	const field = useWorktreesFolder(shown, (next) => saver.save(next, "folder"));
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
					if (!off) field.save();
				}}
				className="flex flex-col gap-2 px-4 pt-1.5 pb-3"
			>
				<PathField
					device={device}
					value={field.folder}
					onChange={field.type}
					label={translate("Folder for worktrees")}
					title={translate("Choose the folder for worktrees")}
					placeholder={DEFAULT_WORKTREES_FOLDER}
					keepsHome
					disabled={off}
					className={cn(FIELD, "text-xs")}
				/>
				<p className="selectable text-xs text-muted-foreground">
					{why.reason ??
						translate(
							"Agents you start in their own worktree get a folder in here, under their project and named after their branch. Ones made before stay where they are. Pick a folder outside your repositories."
						)}
				</p>
				<div className="flex items-center justify-end gap-2.5">
					<StatusNote note={saver.noteFor("folder")} />
					<button
						type="button"
						className={SECONDARY}
						disabled={off || !field.resets}
						onClick={field.reset}
					>
						{translate("Reset to default")}
					</button>
					<button type="submit" className={PRIMARY} disabled={off || !field.changed}>
						{translate("Save")}
					</button>
				</div>
			</form>
			<Row
				title={FETCH_WORDS.label}
				sub={off ? FETCH_WORDS.sub : (fetches.why.reason ?? FETCH_WORDS.sub)}
				note={fetches.saver.noteFor()}
			>
				<Switch
					aria-label={FETCH_WORDS.label}
					checked={fetches.why.reason === null && fetches.on}
					disabled={fetches.why.off}
					onCheckedChange={(on) => fetches.saver.save(on)}
				/>
			</Row>
			<Row
				title={translate("Remove the worktree when an agent settles")}
				sub={translate(
					"Only when everything in it is committed and pushed and nothing else uses it. MaxHQ keeps it whole for some days before it's deleted for good, and a message to the agent brings it back. Its branch stays."
				)}
				note={saver.noteFor("remove_settled")}
			>
				<Switch
					aria-label={translate("Remove the worktree when an agent settles")}
					checked={shown.remove_settled}
					disabled={off}
					onCheckedChange={(on) =>
						saver.save({ ...shown, remove_settled: on }, "remove_settled")
					}
				/>
			</Row>
		</Section>
	);
};
