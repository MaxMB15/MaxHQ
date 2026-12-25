// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The Worktrees card of a device's settings, as the desktop's: the folder
// that holds the git worktrees maxd makes for agents, saved with its own
// button since it's typed, whether what a worktree starts from is fetched
// first, and whether settling an agent removes its worktree. Each has a
// default to go back to.

import { useI18n } from "@maxhq/shared/i18n";

import { DEFAULT_WORKTREES_FOLDER } from "@maxhq/shared/bindings";
import { filledWorktreeSettings } from "@maxhq/shared/settings/device-settings";
import { FETCH_WORDS } from "@maxhq/shared/settings/fetch-worktrees";
import { useWorktreesFolder } from "@maxhq/shared/settings/use-worktrees";

import { font, size } from "../../theme";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Buttons } from "../devices/section";
import { type CardProps, isOff, PartNote, SwitchRow } from "./device-parts";
import { Box, Setting } from "./project-fields";

export const WorktreesCard = ({ name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { save, noteFor } = saver;
	const shown = filledWorktreeSettings(saver.shown.worktrees);
	const off = isOff(why.worktrees, lets);
	const field = useWorktreesFolder(shown, (worktrees) => void save("worktrees", { worktrees }));
	return (
		<Card title={t("Worktrees")} label={t("Worktrees on {{name}}", { name })}>
			<Setting
				label={t("Folder for worktrees")}
				note={
					why.worktrees ??
					t(
						"Agents you start in their own worktree get a folder in here, under their project and named after their branch. Ones made before stay where they are. Pick a folder outside your repositories."
					)
				}
			>
				<Box
					accessibilityLabel={t("Folder for worktrees")}
					value={field.folder}
					onChangeText={field.type}
					placeholder={DEFAULT_WORKTREES_FOLDER}
					returnKeyType="done"
					onSubmitEditing={field.save}
					editable={!off}
					style={{ fontFamily: font.mono, fontSize: size.meta }}
				/>
				<Buttons>
					<Button
						label={t("Save")}
						tone="primary"
						small
						disabled={off || !field.changed}
						onPress={field.save}
					/>
					<Button
						label={t("Reset to default")}
						small
						disabled={off || !field.resets}
						onPress={field.reset}
					/>
				</Buttons>
			</Setting>
			<SwitchRow
				label={FETCH_WORDS.label}
				sub={off ? FETCH_WORDS.sub : (why.fetchWorktrees ?? FETCH_WORDS.sub)}
				value={why.fetchWorktrees === null && saver.shown.fetch_worktrees}
				off={off || isOff(why.fetchWorktrees, lets)}
				onChange={(on) => void save("worktrees", { fetch_worktrees: on })}
			/>
			<SwitchRow
				label={t("Remove the worktree when an agent settles")}
				sub={t(
					"Only when everything in it is committed and pushed and nothing else uses it. MaxHQ keeps it whole for some days before it's deleted for good, and a message to the agent brings it back. Its branch stays."
				)}
				value={shown.remove_settled}
				off={off}
				onChange={(on) =>
					void save("worktrees", { worktrees: { ...shown, remove_settled: on } })
				}
			/>
			<PartNote note={noteFor("worktrees")} />
		</Card>
	);
};
