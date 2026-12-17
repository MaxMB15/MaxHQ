// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The card for the files a device saves around its agents' turns, as the
// desktop's: whether it does, what it leaves out, how large a checkout, how
// long and how much, what they take now, and the button that deletes them
// all. A project's switch is in its settings.

import { useI18n } from "@maxhq/shared/i18n";

import type { DeviceId, ProjectId, Timestamp } from "@maxhq/shared/bindings";
import {
	deleteSavedQuestion,
	filledSavedFiles,
	SAVED_FILES_WORDS,
	saveLargeHint,
	savedFilesHint,
	savedFilesOf,
	savedFilesRows,
	savedSpaceText,
} from "@maxhq/shared/settings/saved-files";
import { useProjectSaving, useSavedSpace } from "@maxhq/shared/settings/use-saved-files";
import type { ViewState } from "@maxhq/shared/view/replica";
import { deviceName } from "@maxhq/shared/view/select";
import { isLive } from "@maxhq/shared/workspaces/state";

import { useServices } from "../../services";
import { Button } from "../../ui/Button";
import { Card, CardRow } from "../../ui/Card";
import { confirm } from "../../ui/choose";
import { Buttons, CardBody, NoteLine } from "../devices/section";
import { NeedsSwitch, useLetsPhone } from "../phone/everything";
import { type CardProps, isOff, PartNote, PickRow, SwitchRow } from "./device-parts";

export const SavedFilesCard = ({ view, device, name, lets, why, saver }: CardProps) => {
	const { t } = useI18n();
	const { source } = useServices();
	const { save, noteFor } = saver;
	const shown = filledSavedFiles(saver.shown.saved_files);
	const off = isOff(why.savedFiles, lets);
	// Reading what they take needs no switch.
	const { space, busy, note, remove } = useSavedSpace(source, device, why.savedFiles === null);
	const ask = () => {
		const question = deleteSavedQuestion(name);
		confirm(question, question.action, () => void remove());
	};
	return (
		<Card
			title={SAVED_FILES_WORDS.title}
			note={t("On by default")}
			label={t("Files saved for rewinding on {{name}}", { name })}
		>
			<SwitchRow
				label={SAVED_FILES_WORDS.on}
				sub={
					why.savedFiles ??
					savedFilesHint(name, view.tables.device.get(device)?.os ?? null)
				}
				value={shown.on && why.savedFiles === null}
				off={off}
				onChange={(on) => void save("savedFiles", { saved_files: { ...shown, on } })}
			/>
			<PartNote note={noteFor("savedFiles")} />
			<CardRow label={SAVED_FILES_WORDS.left} note={SAVED_FILES_WORDS.leftSub} />
			{savedFilesRows(shown).map((row) => (
				<PickRow
					key={row.key}
					label={row.label}
					sub={row.sub}
					value={String(shown[row.key])}
					options={row.options}
					off={off || !shown.on}
					onPick={(value) =>
						void save("savedFiles", {
							saved_files: { ...shown, [row.key]: Number(value) },
						})
					}
				/>
			))}
			<CardRow
				label={SAVED_FILES_WORDS.space}
				note={
					space
						? savedSpaceText(space)
						: why.savedFiles === null
							? t("Counting")
							: undefined
				}
			/>
			<CardBody>
				<Buttons>
					<Button
						label={SAVED_FILES_WORDS.remove}
						tone="danger"
						small
						disabled={off || busy || !space || space.bytes === 0}
						onPress={ask}
					/>
				</Buttons>
				<NoteLine note={note} />
			</CardBody>
		</Card>
	);
};

/** The project's switch on one device, or nothing while its `maxd` saves no files. */
export const ProjectSavedFiles = ({
	project,
	device,
	view,
	now,
}: {
	project: ProjectId;
	device: DeviceId;
	view: ViewState;
	now: Timestamp;
}) => {
	const { t } = useI18n();
	const { source } = useServices();
	const lets = useLetsPhone(device);
	const saving = useProjectSaving(source, view, project, device);
	if (!saving.knows) return null;
	const name = deviceName(view, device);
	const live = isLive(view, device, now);
	return (
		<Card
			title={t("Files saved for rewinding on {{name}}", { name })}
			note={live ? t("Kept on the device") : t("Connect to {{name}} to change it", { name })}
		>
			<SwitchRow
				label={SAVED_FILES_WORDS.large}
				sub={saveLargeHint(view, device, name)}
				value={saving.large}
				off={!live || !lets || !savedFilesOf(view, device).on}
				onChange={(on) => void saving.set(on)}
			/>
			<PartNote note={saving.note} />
			{lets ? null : (
				<CardBody>
					<NeedsSwitch />
				</CardBody>
			)}
		</Card>
	);
};
